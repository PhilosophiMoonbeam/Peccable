"""Exercise the installed measurement expression in a disposable Chromium profile."""

from html.parser import HTMLParser
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


MEASURE = Path(__file__).resolve().parents[1] / "skills/peccable/scripts/measure.js"

FIXTURE = r"""<!doctype html>
<meta charset="utf-8">
<pre id="evidence"></pre>
<script>
const source = __EXPRESSION__;

function frame(width, height, markup, doctype = "<!doctype html>") {
  const node = document.body.appendChild(document.createElement("iframe"));
  node.style.cssText = `width:${width}px;height:${height}px;border:0;display:block`;
  const doc = node.contentDocument;
  doc.open();
  doc.write(doctype + markup);
  doc.close();
  return node;
}

function observe(node, ...args) {
  const argumentsSource = args.map(arg => arg === undefined ? "undefined" : JSON.stringify(arg));
  return node.contentWindow.eval(`(${source})(${argumentsSource.join(",")})`);
}

function collect() {
  const layout = frame(480, 280, `
    <title>private-fixture-title</title>
    <style>
      html { font-size: 18px; scrollbar-width: none }
      html::-webkit-scrollbar, section::-webkit-scrollbar { display: none }
      body { margin: 0 }
      #spacer { position: absolute; width: calc(100% + 140px); height: 900px }
      section {
        position: absolute; left: 20px; top: 70px; width: 120px; height: 64px;
        transform: translate(0.25px, 0.5px) scale(1.25); transform-origin: 0 0;
        overflow: auto; scrollbar-width: none; font-size: 15.5px; opacity: .75;
      }
      section > div { width: 270px; height: 104px }
      input { position: fixed; top: 5px; left: 5px }
      #hidden, #zero { position: absolute; top: 0; left: 0 }
      #hidden { width: 40px; height: 20px; visibility: hidden }
      #none { display: none }
      #zero { width: 0; height: 0 }
    </style>
    <div id="spacer"></div>
    <section id="private-fixture-panel" data-note="private-fixture-attribute">
      <div>private-fixture-text</div>
    </section>
    <input value="private-fixture-default">
    <div class="duplicate" id="hidden"></div><div class="duplicate" id="none"></div>
    <div id="zero"></div><div style="display:none" id="long"></div>
  `);
  const win = layout.contentWindow;
  const doc = layout.contentDocument;
  const panel = doc.querySelector("section");
  const field = doc.querySelector("input");
  const maxSelector = "#_" + "a".repeat(126);
  doc.getElementById("long").id = maxSelector.slice(1);
  field.focus({preventScroll: true});
  field.value = "private-fixture-live-value";
  field.setSelectionRange(2, 6);
  win.scrollTo(0, 96);
  panel.scrollTo(23, 11);

  const snapshot = () => [
    win.scrollX, win.scrollY, panel.scrollLeft, panel.scrollTop,
    field.value, field.selectionStart, field.selectionEnd,
  ];
  const before = snapshot();
  const markup = doc.documentElement.outerHTML;
  const focused = doc.activeElement;
  const mutations = new win.MutationObserver(() => {});
  mutations.observe(doc, {subtree: true, childList: true, attributes: true, characterData: true});
  const geometry = observe(layout, "#private-fixture-panel");
  const page = observe(layout);
  const explicitUndefined = observe(layout, undefined);
  const targets = {
    tag: observe(layout, "section").target,
    hidden: observe(layout, "#hidden").target,
    none: observe(layout, "#none").target,
    zero: observe(layout, "#zero").target,
    missing: observe(layout, "#missing").target,
    duplicate: observe(layout, ".duplicate").target,
    maxLength: observe(layout, maxSelector).target,
  };
  const invalid = {
    blank: observe(layout, ""),
    whitespace: observe(layout, " "),
    trailingNewline: observe(layout, "#private-fixture-panel\n"),
    null: observe(layout, null),
    compound: observe(layout, "section > div"),
    nonAscii: observe(layout, ".caf\u00e9"),
    leadingDigit: observe(layout, "#1zero"),
    tooLong: observe(layout, maxSelector + "a"),
    extraArguments: observe(layout, "section", undefined),
  };
  const state = {
    wasFocused: focused === field,
    scrollBefore: before.slice(0, 4),
    focusUnchanged: doc.activeElement === focused,
    scrollAndFieldUnchanged: JSON.stringify(snapshot()) === JSON.stringify(before),
    markupUnchanged: doc.documentElement.outerHTML === markup,
    mutationCount: mutations.takeRecords().length,
  };
  mutations.disconnect();

  const capped = frame(240, 120, "<body></body>");
  const cappedDoc = capped.contentDocument;
  const children = cappedDoc.createDocumentFragment();
  for (let i = 0; i < 4093; i++) children.appendChild(cappedDoc.createElement("i"));
  children.firstChild.className = children.children[1].className = "early-duplicate";
  children.lastChild.className = "tail";
  cappedDoc.body.appendChild(children);
  const exactCap = {
    count: cappedDoc.querySelectorAll("*").length,
    tail: observe(capped, ".tail").target,
    root: observe(capped, "html").target,
    absent: observe(capped, ".absent").target,
  };
  cappedDoc.body.appendChild(cappedDoc.createElement("i")).className = "tail beyond";
  const overCap = {
    count: cappedDoc.querySelectorAll("*").length,
    tail: observe(capped, ".tail").target,
    beyond: observe(capped, ".beyond").target,
    absent: observe(capped, ".absent").target,
    duplicate: observe(capped, ".early-duplicate").target,
    page: observe(capped),
  };

  const responsive = frame(600, 220, `
    <style>
      body { margin: 0 }
      main { width: 50%; height: 64px }
      @media (max-width: 400px) { main { width: 100% } }
    </style>
    <main>Fits at both widths</main>
  `);
  const wide = observe(responsive, "main");
  responsive.style.width = "320px";
  const narrow = observe(responsive, "main");

  const quirks = frame(200, 120, "<body></body>", "");
  return {geometry, page, explicitUndefined, targets, invalid, state, exactCap, overCap,
          wide, narrow, quirks: observe(quirks), invalidInQuirks: observe(quirks, null)};
}

try {
  document.getElementById("evidence").textContent = JSON.stringify(collect());
} catch (error) {
  document.getElementById("evidence").textContent = JSON.stringify({fixtureError: String(error.stack)});
}
</script>
"""


class EvidenceParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_evidence = False
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag == "pre" and ("id", "evidence") in attrs:
            self.in_evidence = True

    def handle_endtag(self, tag):
        if tag == "pre":
            self.in_evidence = False

    def handle_data(self, data):
        if self.in_evidence:
            self.parts.append(data)


class MeasureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        names = (
            "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        )
        browser = next((path for name in names if (path := shutil.which(name))), None)
        if browser is None:
            raise unittest.SkipTest("Chrome or Chromium executable not found")

        with tempfile.TemporaryDirectory(prefix="peccable-measure-") as temp:
            base = Path(temp)
            copied = base / "installed" / "scripts" / MEASURE.name
            copied.parent.mkdir(parents=True)
            shutil.copyfile(MEASURE, copied)
            expression = json.dumps(copied.read_bytes().decode("utf-8")).replace("<", r"\u003c")
            fixture = base / "fixture.html"
            fixture.write_text(FIXTURE.replace("__EXPRESSION__", expression), encoding="utf-8")
            run = subprocess.run(
                [browser, "--headless", "--dump-dom", f"--user-data-dir={base / 'profile'}",
                 "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
                 "--disable-component-update", "--host-resolver-rules=MAP * ~NOTFOUND",
                 fixture.as_uri()],
                capture_output=True, encoding="utf-8", errors="replace", timeout=15,
            )
            if run.returncode != 0:
                if any(":FATAL:content/browser/zygote_host/zygote_host_impl_linux.cc:" in line
                       and "] No usable sandbox!" in line for line in run.stderr.splitlines()):
                    raise unittest.SkipTest("Chromium could not start with its sandbox enabled on this host")
                raise AssertionError(f"Chromium exited with {run.returncode}:\n{run.stderr}")

        parser = EvidenceParser()
        parser.feed(run.stdout)
        if not parser.parts:
            raise AssertionError(f"Chromium did not emit measurement evidence:\n{run.stderr}")
        cls.evidence = json.loads("".join(parser.parts))
        if "fixtureError" in cls.evidence:
            raise AssertionError(f"Browser fixture failed:\n{cls.evidence['fixtureError']}")

    def test_reports_transformed_geometry_and_distinguishes_scroll_extents(self):
        observed = self.evidence["geometry"]
        self.assertEqual((observed["version"], observed["status"]), (1, "observed"))
        viewport = observed["viewport"]
        self.assertEqual((viewport["width"], viewport["height"]), (480, 280))
        self.assertEqual((viewport["scrollX"], viewport["scrollY"]), (0, 96))
        if viewport["visual"] is not None:
            self.assertEqual(viewport["visual"], {
                "width": 480, "height": 280, "offsetLeft": 0, "offsetTop": 0, "scale": 1,
            })
        self.assertEqual(observed["page"], {
            "scrollWidth": 620, "scrollHeight": 900, "extraX": 140,
            "rootFontPx": 18, "direction": "ltr",
        })
        self.assertEqual(observed["target"], {
            "status": "observed",
            "rect": {"x": 20.25, "y": -25.5, "width": 150, "height": 80},
            "clientWidth": 120, "clientHeight": 64, "scrollWidth": 270, "scrollHeight": 104,
            "extraX": 150, "extraY": 40, "overflowX": "auto", "overflowY": "auto",
            "fontPx": 15.5, "visibility": "visible", "opacity": 0.75,
        })
        self.assertEqual(self.evidence["targets"]["tag"], observed["target"])
        self.assertEqual(observed["unmeasured"], ["contrast", "hit-area", "occlusion", "text-scale"])
        self.assertEqual(self.evidence["page"], {**observed, "target": None})
        self.assertEqual(self.evidence["explicitUndefined"], self.evidence["page"])

    def test_distinguishes_hidden_and_zero_sized_boxes_from_no_box(self):
        targets = self.evidence["targets"]
        hidden = targets["hidden"]
        self.assertEqual((hidden["status"], hidden["visibility"]), ("observed", "hidden"))
        self.assertEqual((hidden["rect"]["width"], hidden["rect"]["height"]), (40, 20))
        self.assertEqual(targets["none"], {"status": "no-box"})
        self.assertEqual(targets["maxLength"], {"status": "no-box"})
        zero = targets["zero"]
        self.assertEqual(zero["status"], "observed")
        self.assertEqual(zero["rect"], {"x": 0, "y": -96, "width": 0, "height": 0})
        self.assertEqual(targets["missing"], {"status": "missing"})
        self.assertEqual(targets["duplicate"], {"status": "ambiguous"})

    def test_rejects_invalid_requests_even_on_unavailable_page(self):
        expected = {"version": 1, "status": "invalid-input"}
        for name, result in self.evidence["invalid"].items():
            with self.subTest(name=name):
                self.assertEqual(result, expected)
        self.assertEqual(self.evidence["invalidInQuirks"], expected)
        self.assertEqual(self.evidence["quirks"], {
            "version": 1, "status": "unavailable", "reason": "quirks-mode",
        })

    def test_only_reports_unique_or_absent_when_scan_is_complete(self):
        exact = self.evidence["exactCap"]
        self.assertEqual(exact["count"], 4096)
        self.assertEqual(exact["tail"]["status"], "observed")
        self.assertEqual(exact["root"]["status"], "observed")
        self.assertEqual(exact["absent"], {"status": "missing"})
        over = self.evidence["overCap"]
        self.assertEqual(over["count"], 4097)
        for name in ("tail", "beyond", "absent"):
            with self.subTest(name=name):
                self.assertEqual(over[name], {"status": "scan-limit"})
        self.assertEqual(over["duplicate"], {"status": "ambiguous"})
        self.assertEqual(over["page"]["status"], "observed")
        self.assertIsNone(over["page"]["target"])

    def test_preserves_document_state_and_does_not_expose_private_strings(self):
        self.assertEqual(self.evidence["state"], {
            "wasFocused": True, "scrollBefore": [0, 96, 23, 11], "focusUnchanged": True,
            "scrollAndFieldUnchanged": True, "markupUnchanged": True, "mutationCount": 0,
        })
        self.assertNotIn("private-fixture-", json.dumps(self.evidence))
        self.assertEqual(set(self.evidence["geometry"]), {
            "version", "status", "viewport", "page", "target", "unmeasured",
        })

    def test_observes_responsive_layout_without_page_overflow(self):
        for name, width, target_width in (("wide", 600, 300), ("narrow", 320, 320)):
            with self.subTest(name=name):
                observed = self.evidence[name]
                self.assertEqual(observed["status"], "observed")
                self.assertEqual(observed["viewport"]["width"], width)
                self.assertEqual(observed["page"]["scrollWidth"], width)
                self.assertEqual(observed["page"]["extraX"], 0)
                target = observed["target"]
                self.assertEqual(target["status"], "observed")
                self.assertEqual(target["rect"], {"x": 0, "y": 0, "width": target_width, "height": 64})
                self.assertEqual((target["extraX"], target["extraY"]), (0, 0))


if __name__ == "__main__":
    unittest.main()
