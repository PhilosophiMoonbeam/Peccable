"""End-to-end controls for the optional installed UI evidence CLI."""

import hashlib
import json
import os
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import threading
import unittest
import zlib


REPO = Path(__file__).resolve().parents[1]
SKILL = REPO / "skills" / "peccable"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
MARK = {"x": 13, "y": 27, "width": 31, "height": 17}


def local_test_env():
    # Neither the capability probe nor the installed CLI should honor a remote
    # browser endpoint, injected Node scripts, or Playwright debugging overrides.
    return {key: value for key, value in os.environ.items()
            if not key.upper().startswith(("SELENIUM_", "PLAYWRIGHT_", "PW_"))
            and key.upper() not in {"NODE_OPTIONS", "PWDEBUG", "DEBUG"}}


def case(case_id="flat", width=240, height=240, **settings):
    return {"id": case_id, "viewport": {"width": width, "height": height}, **settings}


def plan(*cases, origin="http://127.0.0.1:1", timeout=1500):
    return {"version": 1, "origin": origin, "timeoutMs": timeout, "cases": list(cases)}


def json_file(path, value):
    path.write_text(json.dumps(value), encoding="utf-8")
    return path


def image_descriptor(png, name="flat.png"):
    width, height = struct.unpack_from(">II", png, 16)
    return {"file": name, "width": width, "height": height, "bytes": len(png),
            "sha256": hashlib.sha256(png).hexdigest()}


def rgb_png(*, compression, marker=False):
    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data)))

    background = b"\xff\xff\xff"
    base_row = b"\x00" + background * 240
    x, y, width, height = (MARK[key] for key in ("x", "y", "width", "height"))
    mark_row = (b"\x00" + background * x + b"\x00\x00\x00" * width
                + background * (240 - x - width))
    raw = (base_row * y + mark_row * height + base_row * (240 - y - height)
           if marker else base_row * 240)
    return (PNG_SIGNATURE + chunk(b"IHDR", struct.pack(">2I5B", 240, 240, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, compression)) + chunk(b"IEND", b""))


def offline_bundle(directory, png, *, scroll=0, x=20.25, extent=400, color_scheme="light", unavailable=False):
    directory.mkdir()
    settings = case(path="/flat", expectPath="/flat", colorScheme=color_scheme,
                    reducedMotion="no-preference", forcedColors="none", media="screen",
                    ready=None, actions=[], observe=["#box", "#missing"], scrollY=0)
    if unavailable:
        result = {"id": "flat", "status": "unavailable", "blockedRequests": 0,
                  "error": {"code": "navigation-failed", "message": "Navigation failed."}}
    else:
        (directory / "flat.png").write_bytes(png)
        target = {"status": "observed", "rect": {"x": x, "y": 25.5, "width": 80, "height": 32},
                  "clientWidth": 80, "clientHeight": 32, "scrollWidth": 80, "scrollHeight": 32,
                  "extraX": 0, "extraY": 0, "overflowX": "visible", "overflowY": "visible",
                  "fontPx": 16, "visibility": "visible", "opacity": 1}
        visual = {"width": 240, "height": 240, "offsetLeft": 0, "offsetTop": 0, "scale": 1}
        result = {
            "id": "flat", "status": "observed", "httpStatus": 200, "blockedRequests": 0,
            "environment": {"dpr": 1, "media": "screen", "colorScheme": color_scheme,
                            "reducedMotion": "no-preference", "forcedColors": "none"},
            "measurement": {"version": 1, "status": "observed",
                            "viewport": {"width": 240, "height": 240, "scrollX": 0,
                                         "scrollY": scroll, "visual": visual},
                            "page": {"scrollWidth": 240, "scrollHeight": extent, "extraX": 0,
                                     "rootFontPx": 16, "direction": "ltr"},
                            "target": None,
                            "unmeasured": ["contrast", "hit-area", "occlusion", "text-scale"]},
            "targets": [{"selector": "#box", "observation": target},
                        {"selector": "#missing", "observation": {"status": "missing"}}],
            "image": image_descriptor(png),
        }
    manifest = {"version": 1, "command": "capture", "status": "partial" if unavailable else "ok",
                "plan": plan(settings), "runtime": {"browserVersion": "130.0.0.0",
                    "playwrightVersion": "1.51.1", "platform": "linux", "arch": "x64"},
                "cases": [result]}
    json_file(directory / "manifest.json", manifest)
    return manifest


class InstalledCLI:
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.node = shutil.which("node")
        if not cls.node:
            raise unittest.SkipTest("Node >=22.2 is not installed")
        version = subprocess.run([cls.node, "--version"], capture_output=True, text=True,
                                 env=local_test_env(), check=True, timeout=3).stdout.strip()
        if tuple(map(int, version.lstrip("v").split(".")[:2])) < (22, 2):
            raise unittest.SkipTest(f"Node >=22.2 is required; found {version}")
        temp = tempfile.TemporaryDirectory(prefix="peccable evidence ")
        cls.addClassCleanup(temp.cleanup)
        sandbox = Path(temp.name)
        installed = sandbox / "installed skill" / "peccable"
        shutil.copytree(SKILL, installed)
        cls.cli = installed / "scripts" / "evidence.mjs"
        cls.cwd = sandbox / "outside working directory"
        cls.cwd.mkdir()

    def setUp(self):
        super().setUp()
        temp = tempfile.TemporaryDirectory(dir=self.cwd)
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)

    def run_cli(self, *args):
        return subprocess.run([self.node, self.cli, *args], cwd=self.work, capture_output=True,
                              env=local_test_env(), text=True, encoding="utf-8", timeout=15)

    def json_cli(self, expected_exit, *args):
        run = self.run_cli(*args)
        self.assertEqual(run.returncode, expected_exit, (args, run.stdout, run.stderr))
        self.assertNotIn("private-fixture-token", run.stderr)
        result = json.loads(run.stdout)
        self.assertEqual(result["version"], 1)
        return result, run.stdout

    def assert_error(self, *args, code=None):
        result, stdout = self.json_cli(2, *args)
        self.assertEqual(result["status"], "error")
        self.assertTrue(result["error"]["message"])
        if code is not None:
            self.assertEqual(result["error"]["code"], code)
        self.assertNotIn("private-fixture-token", stdout)

    def compare(self, before, after, expected_exit=0):
        result, _ = self.json_cli(expected_exit, "compare", "--before", before, "--after", after)
        self.assertEqual(result["command"], "compare")
        self.assertEqual(result["status"], "partial" if expected_exit else "ok")
        return result["cases"]

    def assert_marker(self, image):
        self.assertEqual(image["status"], "changed")
        self.assertEqual((image["width"], image["height"]), (240, 240))
        self.assertEqual(image["totalPixels"], 240 * 240)
        self.assertEqual(image["changedPixels"], MARK["width"] * MARK["height"])
        self.assertEqual(image["bounds"], MARK)


class OfflineEvidenceTests(InstalledCLI, unittest.TestCase):
    def test_help_without_browser_and_strict_named_arguments(self):
        help_run = self.run_cli("--help")
        self.assertEqual(help_run.returncode, 0, help_run.stderr)
        for term in ("capture", "inspect", "compare", "--plan", "--out", "--before", "--after"):
            self.assertIn(term, help_run.stdout)
        candidate = json_file(self.work / "valid plan.json", plan(case()))
        for args in (("inspect",), ("inspect", "--plan", candidate, "--plan", candidate),
                     ("inspect", "--plan", candidate, "--out", "extra")):
            with self.subTest(args=args):
                self.assert_error(*args, code="invalid-input")
        self.assertEqual(set(self.work.iterdir()), {candidate})

    def test_rejects_malformed_plans_without_output_or_leaking_input(self):
        candidate = self.work / "plan.json"
        output = self.work / "must not exist"
        for name, data in {
            "bad origin": plan(case(), origin="http://127.1:8123"),
            "remote origin": plan(case(), origin="http://private-fixture-token.example"),
            "wrong version": {**plan(case()), "version": 2},
            "unknown field": plan(case(private_fixture_token="private-fixture-token")),
            "ambiguous route": plan(case(path="/a/../flat")),
            "network path": plan(case(path="//private-fixture-token.example")),
            "duplicate id": plan(case(), case()),
            "invalid id terminator": plan(case("flat\n")),
            "out-of-range viewport": plan(case(width=239)),
            "duplicate observation": plan(case(observe=["#box", "#box"])),
            "non-simple selector": plan(case(ready="main > button")),
            "unsupported action": plan(case(actions=[{"type": "type", "selector": "#box"}])),
        }.items():
            with self.subTest(name=name):
                json_file(candidate, data)
                self.assert_error("capture", "--plan", candidate, "--out", output, code="invalid-input")
                self.assertFalse(output.exists())
        for data in (b'{"private-fixture-token":', b" " * (1024 * 1024) + json.dumps(plan(case())).encode()):
            candidate.write_bytes(data)
            self.assert_error("capture", "--plan", candidate, "--out", output, code="invalid-input")
        self.assertEqual(set(self.work.iterdir()), {candidate})

    def test_fatal_capture_does_not_leave_an_incomplete_bundle(self):
        candidate = json_file(self.work / "valid plan.json", plan(case()))
        output = self.work / "failed output"
        self.assert_error("capture", "--plan", candidate, "--out", output,
                          "--playwright", self.work / "missing private-fixture-token.mjs", code="dependency")
        self.assertFalse(output.exists())
        self.assertEqual(set(self.work.iterdir()), {candidate})

    def test_compares_rendered_pixels_instead_of_png_encoding(self):
        before, equal, after = (self.work / name for name in ("before", "equal", "after"))
        first = rgb_png(compression=1)
        differently_encoded = rgb_png(compression=9)
        self.assertNotEqual(first, differently_encoded)
        offline_bundle(before, first)
        same = offline_bundle(equal, differently_encoded)
        same["plan"].update(origin="http://localhost:2", timeoutMs=250)
        json_file(equal / "manifest.json", same)
        offline_bundle(after, rgb_png(compression=9, marker=True), x=21.5, extent=375)

        snapshots = {path: path.read_bytes() for directory in (before, equal, after)
                     for path in directory.iterdir()}
        identical, = self.compare(before, equal)
        self.assertEqual((identical["id"], identical["status"], identical["image"]["status"]),
                         ("flat", "compared", "identical"))
        changed, = self.compare(before, after)
        self.assertEqual(changed["status"], "compared")
        self.assert_marker(changed["image"])
        self.assertEqual(changed["geometry"]["page"], [
            {"field": "page.scrollHeight", "before": 400, "after": 375, "delta": -25},
        ])
        observed, missing = changed["geometry"]["targets"]
        self.assertEqual((observed["selector"], observed["beforeStatus"], observed["afterStatus"]),
                         ("#box", "observed", "observed"))
        self.assertEqual(observed["changes"], [
            {"field": "rect.x", "before": 20.25, "after": 21.5, "delta": 1.25},
        ])
        self.assertEqual(missing, {"selector": "#missing", "beforeStatus": "missing",
                                   "afterStatus": "missing", "changes": []})
        for path, content in snapshots.items():
            self.assertEqual(path.read_bytes(), content)

    def test_distinguishes_incompatible_and_unavailable_pairs(self):
        before = self.work / "before"
        png = rgb_png(compression=1)
        offline_bundle(before, png)
        for name, settings in (("scheme", {"color_scheme": "dark"}),
                               ("actual-scroll", {"scroll": 1}),
                               ("unavailable", {"unavailable": True})):
            with self.subTest(name=name):
                after = self.work / name
                offline_bundle(after, png, **settings)
                result, = self.compare(before, after, expected_exit=1)
                self.assertEqual((result["id"], result["status"]), ("flat", "not-comparable"))
                self.assertTrue(result["reason"])
                self.assertNotIn("image", result)
                self.assertNotIn("geometry", result)

    def test_rejects_digest_crc_and_manifest_tampering(self):
        before, after = self.work / "before", self.work / "after"
        png = rgb_png(compression=0)
        offline_bundle(before, png)
        manifest = offline_bundle(after, png)
        file = after / "flat.png"
        args = ("compare", "--before", before, "--after", after)
        # Another well-formed PNG of the same length, but not the recorded digest.
        replacement = rgb_png(compression=0, marker=True)
        self.assertEqual(len(replacement), len(png))
        file.write_bytes(replacement)
        self.assert_error(*args, code="invalid-bundle")
        # Now the digest agrees but the IEND CRC does not.
        broken = png[:-1] + bytes([png[-1] ^ 1])
        file.write_bytes(broken)
        manifest["cases"][0]["image"] = image_descriptor(broken)
        json_file(after / "manifest.json", manifest)
        self.assert_error(*args, code="invalid-bundle")
        self.assertEqual(file.read_bytes(), broken)
        file.write_bytes(png)
        manifest["cases"][0]["image"] = image_descriptor(png)
        manifest["plan"]["cases"][0]["id"] = "another-id"
        json_file(after / "manifest.json", manifest)
        self.assert_error(*args, code="invalid-bundle")

    def test_rejects_observed_environment_that_could_not_match_capture(self):
        before = self.work / "before"
        png = rgb_png(compression=1)
        offline_bundle(before, png)
        for field, forged in (("dpr", 2), ("colorScheme", "dark")):
            with self.subTest(field=field):
                after = self.work / field
                manifest = offline_bundle(after, png)
                manifest["cases"][0]["environment"][field] = forged
                json_file(after / "manifest.json", manifest)
                self.assert_error("compare", "--before", before, "--after", after, code="invalid-bundle")

    @unittest.skipUnless(os.name == "posix", "requires POSIX symlink traversal")
    def test_bundle_parent_is_resolved_after_following_directory_symlink(self):
        before, actual = self.work / "before", self.work / "real bundle"
        offline_bundle(before, rgb_png(compression=1))
        offline_bundle(actual, rgb_png(compression=1, marker=True))
        nested = actual / "nested"
        nested.mkdir()
        link = self.work / "link"
        try:
            link.symlink_to(nested, target_is_directory=True)
        except (NotImplementedError, OSError) as error:
            self.skipTest(f"cannot create directory symlink: {error}")
        # Lexically collapsing link/.. would select self.work, not the bundle.
        compared, = self.compare(before, link / "..")
        self.assert_marker(compared["image"])

    def test_does_not_follow_screenshot_symlinks(self):
        before, after = self.work / "before", self.work / "after"
        png = rgb_png(compression=1)
        offline_bundle(before, png)
        offline_bundle(after, png)
        file = after / "flat.png"
        file.unlink()
        try:
            file.symlink_to(before / "flat.png")
        except (NotImplementedError, OSError) as error:
            self.skipTest(f"cannot create artifact symlink: {error}")
        self.assert_error("compare", "--before", before, "--after", after, code="invalid-bundle")
        self.assertTrue(file.is_symlink())


def installed_playwright(node):
    """Probe the CLI package and the project independently of evidence.mjs."""
    command = shutil.which("playwright-cli")
    cli_bin = Path(command).resolve() if command else None
    if cli_bin:
        metadata = cli_bin.with_name("package.json")
        if not metadata.is_file() or json.loads(metadata.read_text(encoding="utf-8")).get("name") != "@playwright/cli":
            cli_bin = None
    resolved = subprocess.run(
        [node, "-e", """
          const bin = process.argv[1];
          function resolve(from, name) {
            try { return from.resolve(name); }
            catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
          }
          const owned = bin && resolve(require('node:module').createRequire(bin), 'playwright');
          const entry = owned || resolve(require, 'playwright') || resolve(require, 'playwright-core');
          console.log(JSON.stringify([entry, Boolean(owned)]));
        """, str(cli_bin) if cli_bin else ""],
        cwd=REPO, env=local_test_env(), check=True, capture_output=True, text=True, timeout=3,
    )
    return json.loads(resolved.stdout)


BROWSER_PROBE = r"""
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [entry, chrome] = process.argv.slice(1);
const module = await import(pathToFileURL(entry));
const chromium = module.chromium ?? module.default?.chromium;
const cached = chromium.executablePath();
const browser = await chromium.launch({
  headless: true, chromiumSandbox: true, timeout: 4_000,
  executablePath: chrome || (existsSync(cached) ? cached : undefined),
}).catch(() => process.exit(77));
try {
  const context = await browser.newContext({ viewport: { width: 240, height: 240 } });
  const page = await context.newPage();
  await page.goto('data:text/html,<!doctype html><title>control</title>', { timeout: 2_000 });
  if (await page.title() !== 'control') throw Error('headless page did not load');
  await page.screenshot({ timeout: 2_000 });
  await context.close();
} finally {
  await browser.close();
}
"""


class FixtureServer:
    """Ephemeral IPv4 listener with synchronized request counters."""

    def __init__(self, routes):
        self.routes = routes
        self.hits = Counter()
        self.lock = threading.Lock()

    def start(self):
        fixture = self

        class Handler(BaseHTTPRequestHandler):
            def respond(self):
                with fixture.lock:
                    fixture.hits[self.command, self.path] += 1
                recipe = fixture.routes.get((self.command, self.path))
                status, headers, body = recipe() if recipe else (404, {}, b"Not found")
                self.send_response(status)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                for name, value in headers.items():
                    self.send_header(name, value)
                self.end_headers()
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass  # The CLI may deliberately abort a denied or superseded navigation.

            do_GET = do_POST = do_CONNECT = do_OPTIONS = respond

            def log_message(self, *_args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.origin = f"http://127.0.0.1:{self.server.server_port}"
        self.thread = threading.Thread(target=self.server.serve_forever,
                                       kwargs={"poll_interval": 0.02}, daemon=True)
        self.thread.start()
        return self

    def close(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()

    def requests(self):
        with self.lock:
            return self.hits.copy()


def html(content):
    return 200, {}, ("<!doctype html><meta charset=utf-8>" + content).encode()


LAYOUT = """
<style>
  html { font-size: 18px; scrollbar-width: none }
  body { margin: 0; height: 900px }
  #box { position: absolute; left: 20.25px; top: 70.5px;
         width: 150px; height: 80px; font-size: 15.5px; overflow: hidden }
  #ready { position: absolute; top: 180px }
  @media (max-width: 350px) { #box { width: 100px } }
  @media (prefers-color-scheme: dark) { #box { font-size: 17.5px } }
  @media (prefers-reduced-motion: reduce) { #box { height: 64px } }
  @media print { #box { left: 35.25px } }
</style>
<button id="focus">Focus</button><button id="hover">Hover</button>
<button id="activate">Show</button><div id="box">private-fixture-token</div>
<div id="ready" hidden>Ready</div>
<div class="twice">First</div><div class="twice">Second</div>
<script>
  const get = id => document.getElementById(id);
  let stage = 0;
  get('focus').onfocus = () => { stage = 1; };
  get('hover').onmouseenter = () => { if (stage === 1) stage = 2; };
  get('activate').onclick = () => { if (stage === 2) get('ready').hidden = false; };
</script>
"""


class BrowserEvidenceTests(InstalledCLI, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        entry = os.environ.get("PECCABLE_TEST_PLAYWRIGHT")
        cli_owned = False
        if entry:
            entry = Path(entry).resolve()
            if not entry.is_file():
                raise AssertionError("PECCABLE_TEST_PLAYWRIGHT must point to an installed module entry")
        else:
            entry, cli_owned = installed_playwright(cls.node)
            if not entry:
                raise unittest.SkipTest("no installed Playwright; set PECCABLE_TEST_PLAYWRIGHT if needed")
        explicit_chrome = os.environ.get("PECCABLE_TEST_CHROME")
        if explicit_chrome:
            chrome = Path(explicit_chrome).absolute()
            if not chrome.is_file() or not os.access(chrome, os.X_OK):
                raise AssertionError("PECCABLE_TEST_CHROME must point to an executable file")
        else:
            chrome = next((Path(found) for name in
                           ("google-chrome", "chromium", "chromium-browser", "google-chrome-stable")
                           if (found := shutil.which(name))), None)
        candidates = (chrome,) if explicit_chrome or chrome is None else (chrome, None)
        for executable in candidates:
            probe = subprocess.run(
                [cls.node, "--input-type=module", "-e", BROWSER_PROBE, str(entry),
                 str(executable) if executable is not None else ""],
                cwd=cls.cwd, env=local_test_env(), capture_output=True, text=True, timeout=10,
            )
            if probe.returncode == 0:
                # Exercise actual default CLI discovery when it owns the driver.
                cls.browser_args = [] if cli_owned else ["--playwright", entry]
                if executable is not None:
                    cls.browser_args.extend(("--browser", executable))
                return
            if probe.returncode != 77:
                raise AssertionError(f"Playwright control failed: {probe.stderr}")
        raise unittest.SkipTest("no installed Chromium could launch with sandboxed headless Playwright")

    def serve(self, routes):
        server = FixtureServer(routes).start()
        self.addCleanup(server.close)
        return server

    def inspect(self, *cases, origin, expected_exit):
        candidate = json_file(self.work / "inspect plan.json", plan(*cases, origin=origin))
        result, stdout = self.json_cli(expected_exit, "inspect", "--plan", candidate, *self.browser_args)
        self.assertEqual(result["command"], "inspect")
        self.assertEqual(result["status"], "partial" if expected_exit else "ok")
        self.assertEqual(set(self.work.iterdir()), {candidate})
        self.assertNotIn("private-fixture-token", stdout)
        return {item["id"]: item for item in result["cases"]}

    def test_inspects_real_contexts_and_confines_all_fixture_requests(self):
        outsider = self.serve({})
        routes = {
            ("GET", "/start"): lambda: (302, {"Location": "/next"}, b""),
            ("GET", "/next"): lambda: (302, {"Location": fixture.origin + "/layout"}, b""),
            ("GET", "/layout"): lambda: html(LAYOUT),
            ("GET", "/leave"): lambda: (302, {"Location": outsider.origin + "/private-fixture-token"}, b""),
        }
        fixture = self.serve(routes)
        network = """
<div id="network-ready" hidden>Settled</div>
<script>
  Promise.allSettled([
    fetch(__OUTSIDER__ + '/outside-subresource'),
    fetch('/post', { method: 'POST', body: 'fixture' }),
    new Promise(resolve => {
      const ws = new WebSocket('ws://' + location.host + '/socket');
      ws.onclose = ws.onerror = resolve;
      ws.onopen = () => { ws.close(); resolve(); };
    }),
  ]).then(() => { document.getElementById('network-ready').hidden = false; });
</script>
"""
        routes["GET", "/network"] = lambda: html(network.replace("__OUTSIDER__", json.dumps(outsider.origin)))
        selectors = ["#box", "#ready", "#missing", ".twice"]
        ordered = [{"type": action, "selector": selector} for action, selector in
                   (("focus", "#focus"), ("hover", "#hover"), ("click", "#activate"))]
        by_id = self.inspect(
            case("wide", 480, 280, path="/start", expectPath="/layout", ready="#ready",
                 actions=ordered, scrollY=96, observe=selectors),
            case("narrow-print", 320, 260, path="/layout", colorScheme="dark",
                 reducedMotion="reduce", forcedColors="active", media="print", observe=selectors),
            case("network", path="/network", ready="#network-ready"),
            case("blocked-redirect", path="/leave"),
            case("wrong-route", path="/start"),
            case("http-error", path="/not-found"),
            case("never-ready", path="/layout", ready="#ready"),
            case("ambiguous-ready", path="/layout", actions=ordered, ready=".twice"),
            origin=fixture.origin, expected_exit=1,
        )
        wide, narrow = by_id["wide"], by_id["narrow-print"]
        for item, width, height, scroll in ((wide, 480, 280, 96), (narrow, 320, 260, 0)):
            self.assertEqual((item["status"], item["httpStatus"], item["image"]), ("observed", 200, None))
            measured = item["measurement"]
            self.assertEqual(measured["status"], "observed")
            self.assertIsNone(measured["target"])
            viewport = measured["viewport"]
            self.assertEqual((viewport["width"], viewport["height"], viewport["scrollY"]),
                             (width, height, scroll))
            self.assertEqual(measured["page"]["scrollHeight"], 900)
            self.assertEqual([target["selector"] for target in item["targets"]], selectors)
        self.assertEqual(wide["environment"], {"dpr": 1, "media": "screen", "colorScheme": "light",
                                               "reducedMotion": "no-preference", "forcedColors": "none"})
        self.assertEqual(narrow["environment"], {"dpr": 1, "media": "print", "colorScheme": "dark",
                                                 "reducedMotion": "reduce", "forcedColors": "active"})
        wt = [target["observation"] for target in wide["targets"]]
        nt = [target["observation"] for target in narrow["targets"]]
        self.assertEqual(wt[0]["rect"], {"x": 20.25, "y": -25.5, "width": 150, "height": 80})
        self.assertEqual(nt[0]["rect"], {"x": 35.25, "y": 70.5, "width": 100, "height": 64})
        self.assertEqual((wt[0]["fontPx"], nt[0]["fontPx"]), (15.5, 17.5))
        self.assertEqual([target["status"] for target in wt], ["observed", "observed", "missing", "ambiguous"])
        self.assertEqual([target["status"] for target in nt], ["observed", "no-box", "missing", "ambiguous"])
        self.assertEqual(by_id["network"]["status"], "observed")
        self.assertGreaterEqual(by_id["network"]["blockedRequests"], 3)
        for name in ("blocked-redirect", "wrong-route", "http-error", "never-ready", "ambiguous-ready"):
            self.assertEqual(by_id[name]["status"], "unavailable", by_id[name])
            self.assertTrue(by_id[name]["error"]["code"])
        self.assertGreaterEqual(by_id["blocked-redirect"]["blockedRequests"], 1)
        hits = fixture.requests()
        self.assertEqual(hits["GET", "/start"], 2)
        # The deliberately mismatched redirect may be rejected before following it.
        self.assertGreaterEqual(hits["GET", "/next"], 1)
        self.assertGreaterEqual(hits["GET", "/layout"], 4)
        self.assertEqual(hits["GET", "/network"], 1)
        self.assertEqual(hits["GET", "/leave"], 1)
        self.assertEqual(hits["GET", "/not-found"], 1)
        self.assertFalse(any(path in {"/post", "/socket"} for _, path in hits), hits)
        self.assertFalse(outsider.requests())

    @unittest.skipUnless(os.name == "posix", "requires POSIX SIGTERM")
    def test_terminating_active_capture_removes_output_and_browser_profile(self):
        output, code = self.interrupt_capture()
        self.assertEqual(code, "interrupted")
        self.assertFalse(output.exists())

    @unittest.skipUnless(os.name == "posix", "requires POSIX SIGTERM")
    def test_interrupted_cleanup_preserves_replacement_of_completed_screenshot(self):
        replacement = self.work / "user file"
        contents = b"User-owned replacement, not a screenshot"
        replacement.write_bytes(contents)
        output, code = self.interrupt_capture(replacement)
        self.assertIn(code, ("interrupted", "output-cleanup"))
        self.assertEqual((output / "first.png").read_bytes(), contents)

    def interrupt_capture(self, replacement=None):
        arrived, release = threading.Event(), threading.Event()

        def stall():
            arrived.set()
            release.wait(timeout=12)
            return html("<main>Released</main>")

        fixture = self.serve({
            ("GET", "/first"): lambda: html("<main>First</main>"),
            ("GET", "/stall"): stall,
        })
        cases = [case("stall", path="/stall")]
        if replacement is not None:
            cases.insert(0, case("first", path="/first"))
        candidate = json_file(self.work / "slow.json", plan(
            *cases, origin=fixture.origin, timeout=15000,
        ))
        output = self.work / "interrupted"
        # Chrome's SingletonSocket path must fit a Unix-domain socket address.
        temp = tempfile.TemporaryDirectory(prefix="pw-")
        self.addCleanup(temp.cleanup)
        scratch = Path(temp.name)
        process = subprocess.Popen(
            [self.node, self.cli, "capture", "--plan", candidate, "--out", output, *self.browser_args],
            cwd=self.work, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            env={**local_test_env(), "TMPDIR": str(scratch)},
        )
        try:
            self.assertTrue(arrived.wait(timeout=5), "browser never reached the stalled document")
            self.assertTrue(output.is_dir())
            if replacement is not None:
                completed = output / "first.png"
                self.assertTrue(completed.read_bytes().startswith(PNG_SIGNATURE))
                os.replace(replacement, completed)
            process.terminate()
            stdout, stderr = process.communicate(timeout=5)
        finally:
            release.set()
            if process.poll() is None:
                process.kill()
                process.communicate(timeout=2)
        self.assertEqual(process.returncode, 2, (stdout, stderr))
        result = json.loads(stdout)
        self.assertEqual((result["version"], result["status"]), (1, "error"))
        self.assertFalse((output / "manifest.json").exists())
        self.assertFalse(list(scratch.rglob("*profile*")))
        self.assertFalse(list(scratch.rglob("Local State")))
        return output, result["error"]["code"]

    def test_capture_omits_moving_evidence_but_keeps_stable_sibling(self):
        box = '<div id="box" style="width:20px;height:20px;background:black"></div>'
        # A strictly increasing position avoids periodic animations landing back
        # at their initial geometry after an unknown number of screenshot frames.
        motion = """
<script>
  const box = document.getElementById('box');
  let frame = 0;
  function advance() {
    box.style.transform = `translateX(${++frame / 4}px)`;
    requestAnimationFrame(advance);
  }
  requestAnimationFrame(advance);
</script>
"""
        fixture = self.serve({
            ("GET", "/moving"): lambda: html(box + motion),
            ("GET", "/stable"): lambda: html(box),
        })
        candidate = json_file(self.work / "motion.json", plan(
            case("moving", path="/moving", ready="#box", observe=["#box"]),
            case("stable", path="/stable", ready="#box", observe=["#box"]),
            origin=fixture.origin,
        ))
        output = self.work / "motion evidence"
        result, stdout = self.json_cli(1, "capture", "--plan", candidate, "--out", output,
                                       *self.browser_args)
        self.assertEqual(result["status"], "partial")
        self.assertEqual((output / "manifest.json").read_bytes(), stdout.encode("utf-8"))
        cases = {item["id"]: item for item in result["cases"]}
        moving, stable = cases["moving"], cases["stable"]
        self.assertEqual(moving["status"], "unavailable")
        self.assertEqual(moving["error"]["code"], "unstable-evidence")
        self.assertIsNone(moving.get("image"))
        self.assertEqual(set(path.name for path in output.iterdir()), {"stable.png", "manifest.json"})
        self.assertEqual(stable["status"], "observed")
        self.assertEqual(stable["image"], image_descriptor((output / "stable.png").read_bytes(), "stable.png"))

    def test_captures_viewport_and_compares_a_real_pixel_only_change(self):
        # The mark sits lower in the document than in the expected screenshot.
        # A full-page capture or a screenshot taken before scroll cannot pass.
        fixture = self.serve({
            ("GET", "/flat"): lambda: html(f"""
                <style>
                  html {{ scrollbar-width: none }}
                  body {{ margin: 0; height: 900px; background: white }}
                  #mark {{ position: absolute; left: 13px; top: 123px;
                           width: 31px; height: 17px; background: {color} }}
                </style>
                <div id="mark"></div>
            """),
        })
        candidate = json_file(self.work / "capture plan.json", plan(
            case(path="/flat", ready="#mark", observe=["#mark"], scrollY=96), origin=fixture.origin,
        ))
        before, after = self.work / "before capture", self.work / "after capture"
        saved = {}
        for output, color in ((before, "white"), (after, "black")):
            result, stdout = self.json_cli(0, "capture", "--plan", candidate, "--out", output,
                                           *self.browser_args)
            self.assertEqual((result["command"], result["status"]), ("capture", "ok"))
            if os.name == "posix":
                self.assertEqual(output.stat().st_mode & 0o077, 0)
            self.assertEqual(set(path.name for path in output.iterdir()), {"flat.png", "manifest.json"})
            manifest = output / "manifest.json"
            actual = manifest.read_bytes()
            self.assertEqual(actual, stdout.encode("utf-8"))
            saved[manifest] = actual
            artifact = output / "flat.png"
            png = artifact.read_bytes()
            saved[artifact] = png
            (item,) = result["cases"]
            self.assertEqual(item["status"], "observed")
            self.assertTrue(png.startswith(PNG_SIGNATURE))
            self.assertEqual(image_descriptor(png), item["image"])
            self.assertEqual((item["image"]["width"], item["image"]["height"]), (240, 240))
            self.assertEqual(item["targets"][0]["observation"]["rect"], MARK)

        self.assert_error("capture", "--plan", candidate, "--out", before, *self.browser_args)
        self.assertEqual(fixture.requests()["GET", "/flat"], 2)
        unchanged, = self.compare(before, before)
        self.assertEqual(unchanged["image"]["status"], "identical")
        changed, = self.compare(before, after)
        self.assert_marker(changed["image"])
        self.assertEqual(changed["geometry"]["page"], [])
        (same_target,) = changed["geometry"]["targets"]
        self.assertEqual(same_target, {"selector": "#mark", "beforeStatus": "observed",
                                      "afterStatus": "observed", "changes": []})
        for path, content in saved.items():
            self.assertEqual(path.read_bytes(), content)


if __name__ == "__main__":
    unittest.main()
