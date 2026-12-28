import { createHash } from "node:crypto";
import { linkSync } from "node:fs";
import { lstat, mkdir, open, realpath, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import zlib from "node:zlib";
import {
  MAX_CAPTURE_BYTES, MAX_MANIFEST_BYTES, MAX_PLAN_BYTES, MAX_PNG_BYTES, normalizePlan, readRegular,
} from "./evidence-input.mjs";

const HELP = `Peccable UI evidence — Node.js 22.2 or newer

  node "$SKILL_DIR/scripts/evidence.mjs" capture --plan FILE --out NEW_DIR [--playwright ABS_MODULE_ENTRY] [--browser ABS_EXE]
  node "$SKILL_DIR/scripts/evidence.mjs" inspect --plan FILE [--playwright ABS_MODULE_ENTRY] [--browser ABS_EXE]
  node "$SKILL_DIR/scripts/evidence.mjs" compare --before DIR --after DIR
  node "$SKILL_DIR/scripts/evidence.mjs" --help

Example plan (regular UTF-8 JSON file, at most 64 KiB):
  {"version":1,"origin":"http://127.0.0.1:3000","cases":[
    {"id":"mobile","path":"/demo","viewport":{"width":390,"height":844},
     "actions":[{"type":"click","selector":"#open"}],"ready":"#panel","observe":["#panel"]}
  ]}

Use only authorized disposable local previews and actions. GET requests and clicks can
change state. Keep secrets out of plans, previews and artifacts. No server is started
for your app. Live commands use trusted, already installed Playwright and Chrome or
Chromium; optional paths must be absolute. No download or existing browser session.

Plan fields (unknown fields rejected):
  version: 1; origin: canonical HTTP origin on 127.0.0.1, localhost (IPv4), or [::1],
  optional port and trailing slash; timeoutMs: 250–15000 per case (default 8000);
  cases: 1–12 objects, each with:
    id             unique [a-z0-9][a-z0-9_-]{0,39}
    viewport       {width: 240–1920, height: 240–1440} in integer CSS pixels
    path           canonical single-leading-slash route, up to 1024 characters (default /)
    expectPath     same syntax, include expected query and fragment (default path)
    colorScheme    light (default) or dark
    reducedMotion  no-preference (default) or reduce
    forcedColors   none (default) or active
    media          screen (default) or print
    actions        up to 4 ordered {type: click|focus|hover, selector} objects (default [])
    scrollY        integer 0–100000 after actions (default 0)
    ready          optional unique visible selector after actions and scroll (default null)
    observe        up to 8 distinct selectors (default [])
  Selectors: simple CSS tag, .class or #id; ASCII letter or underscore first, then
  letters, digits, underscores or hyphens; 128 characters maximum including prefix.

Example workflow:
  node "$SKILL_DIR/scripts/evidence.mjs" inspect --plan plan.json
  node "$SKILL_DIR/scripts/evidence.mjs" capture --plan plan.json --out before
  node "$SKILL_DIR/scripts/evidence.mjs" capture --plan plan.json --out after
  node "$SKILL_DIR/scripts/evidence.mjs" compare --before before --after after

Capture needs a new private directory under an existing writable parent. It writes
viewport PNGs (12 MiB each, 48 MiB total) and publishes manifest.json last via a
hard link. SIGINT/SIGTERM cancels live work and removes incomplete owned output;
a published bundle is retained. Inspect and offline compare write no artifacts.
Except for help, stdout is one versioned JSON result: 0 ok, 1 partial (unavailable
or not comparable), 2 error. Differences are observations, not failures.
`;

const PNG_HEADER = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const INTERRUPTED = "Operation interrupted by SIGINT or SIGTERM.";

class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function invalid(message) {
  throw new CliError("invalid-input", message);
}

function parseArgs([command, ...args]) {
  if (command === "--help" && !args.length) return { command };
  const required = {
    capture: ["--plan", "--out"],
    inspect: ["--plan"],
    compare: ["--before", "--after"],
  };
  if (!Object.hasOwn(required, command)) invalid("Expected capture, inspect, compare, or --help.");
  const optional = command === "compare" ? [] : ["--playwright", "--browser"];
  const options = Object.create(null);
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!required[command].includes(flag) && !optional.includes(flag)) invalid("Unknown argument for this command. See --help.");
    if (flag in options) invalid(`${flag} must be supplied only once.`);
    if (!value || value.startsWith("-")) invalid(`${flag} requires a path.`);
    if (optional.includes(flag) && !isAbsolute(value)) invalid(`${flag} requires an absolute path.`);
    options[flag] = value;
  }
  for (const flag of required[command]) {
    if (!(flag in options)) invalid(`Missing ${flag}. See --help.`);
  }
  return { command, options };
}

async function readPlan(path) {
  let value;
  try {
    const bytes = await readRegular(path, MAX_PLAN_BYTES);
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    invalid("--plan must name a readable regular UTF-8 JSON file of at most 64 KiB.");
  }
  try {
    return normalizePlan(value);
  } catch (error) {
    if (error instanceof TypeError) invalid(error.message);
    throw error;
  }
}

function checkImage(png, { width, height }) {
  if (!Buffer.isBuffer(png) || png.length < 33 || !png.subarray(0, 16).equals(PNG_HEADER) ||
      png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height ||
      png[24] !== 8 || (png[25] !== 2 && png[25] !== 6) || png[26] || png[27] || png[28] ||
      png.readUInt32BE(29) !== zlib.crc32(png.subarray(12, 29))) {
    throw new CliError("image-invalid", "Expected a Chromium PNG matching the requested viewport.");
  }
}

async function createOutput(path) {
  try {
    // Resolve parent symlinks before joining filenames; never follow an existing output leaf.
    const directory = join(await realpath(dirname(path)), basename(path));
    await mkdir(directory, { mode: 0o700 });
    return directory;
  } catch (error) {
    if (error.code === "EEXIST") throw new CliError("output-exists", "--out already exists. Choose a new directory.");
    throw new CliError("output-unavailable", "Cannot create --out. Use an existing writable parent directory.");
  }
}

async function capture(directory, plan, options, signal) {
  // Keep each inode pinned until publication or cleanup: a replacement must not reuse its number.
  const owned = new Map();
  const stage = "manifest.tmp";
  let published = false;
  let total = 0;
  const identity = await lstat(directory, { bigint: true });
  if (!identity.isDirectory()) throw new CliError("output-unavailable", "The new output directory was replaced.");

  async function requireOwnedDirectory() {
    const current = await lstat(directory, { bigint: true });
    if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino) {
      throw new CliError("output-unavailable", "The new output directory was replaced.");
    }
  }

  async function writeNew(file, data) {
    await requireOwnedDirectory();
    signal.throwIfAborted();
    const handle = await open(join(directory, file), "wx", 0o600);
    const entry = { handle };
    owned.set(file, entry);
    entry.identity = await handle.stat({ bigint: true });
    await handle.writeFile(data, { signal });
  }

  async function onImage(id, png) {
    const { viewport } = plan.cases.find((entry) => entry.id === id);
    checkImage(png, viewport);
    if (png.length > MAX_PNG_BYTES || total + png.length > MAX_CAPTURE_BYTES) {
      throw new CliError("image-budget", "Screenshot exceeds the per-image or total byte limit.");
    }
    const file = `${id}.png`;
    try {
      await writeNew(file, png);
    } catch {
      signal.throwIfAborted();
      throw new CliError("image-write", "Could not store the screenshot exclusively.");
    }
    total += png.length;
    return { file, ...viewport, bytes: png.length, sha256: createHash("sha256").update(png).digest("hex") };
  }

  async function requireOwnedFile(file) {
    const expected = owned.get(file)?.identity;
    const current = expected && await lstat(join(directory, file), { bigint: true });
    if (!current?.isFile() || current.dev !== expected.dev || current.ino !== expected.ino) {
      throw new CliError("output-cleanup", "An output file was replaced. Inspect --out before retrying.");
    }
  }

  async function release(file, keep) {
    const { handle } = owned.get(file);
    try {
      if (!keep) {
        await requireOwnedDirectory();
        await requireOwnedFile(file);
        await unlink(join(directory, file));
      }
    } finally {
      owned.delete(file);
      await handle.close();
    }
  }

  try {
    const result = await live(plan, options, signal, onImage);
    const reply = jsonReply(result);
    if (Buffer.byteLength(reply.text) > MAX_MANIFEST_BYTES) {
      throw new CliError("manifest-size", "Capture manifest exceeds 512 KiB. Use fewer cases or targets.");
    }
    try {
      // A case can fail after opening a PNG. Publish only files backed by observed cases.
      const retained = new Set();
      for (const { image } of result.cases) {
        if (image) retained.add(image.file);
      }
      for (const file of owned.keys()) {
        if (!retained.has(file)) await release(file, false);
      }
      await writeNew(stage, reply.text);
      await requireOwnedDirectory();
      for (const file of retained) await requireOwnedFile(file);
      await requireOwnedFile(stage);
      signal.throwIfAborted();
      // Keep the abort check, no-overwrite publication and ownership transition in one turn.
      linkSync(join(directory, stage), join(directory, "manifest.json"));
      published = true;
    } catch (error) {
      if (error.code === "output-cleanup") throw error;
      signal.throwIfAborted();
      throw new CliError("output-write", "Cannot finish the bundle. Check free space, permissions and hard-link support.");
    }
    return reply;
  } finally {
    let cleanupFailed = false;
    // A replacement must not prevent independent owned files from being cleaned up.
    for (const file of owned.keys()) {
      try {
        await release(file, published && file !== stage);
      } catch {
        cleanupFailed = true;
      }
    }
    if (!published) {
      try {
        await requireOwnedDirectory();
        await rmdir(directory);
      } catch {
        cleanupFailed = true;
      }
    }
    if (cleanupFailed) {
      throw new CliError("output-cleanup", "Could not safely clean up output. Inspect --out before retrying.");
    }
  }
}

async function live(plan, options, signal, onImage) {
  signal.throwIfAborted();
  const { captureCases } = await import("./capture.mjs");
  signal.throwIfAborted();
  const { runtime, cases } = await captureCases(plan, {
    screenshots: Boolean(onImage), playwrightPath: options["--playwright"], browserPath: options["--browser"],
    signal, onImage,
  });
  signal.throwIfAborted();
  const status = cases.every((entry) => entry.status === "observed") ? "ok" : "partial";
  return { version: 1, command: onImage ? "capture" : "inspect", status, plan, runtime, cases };
}

function jsonReply(result) {
  return { text: JSON.stringify(result) + "\n", exit: result.status === "ok" ? 0 : result.status === "partial" ? 1 : 2 };
}

function failure(error) {
  if (error instanceof CliError) return error;
  switch (error?.code) {
    case "dependency": return new CliError("dependency", "Playwright unavailable. Supply a trusted installed entry with --playwright.");
    case "browser-launch": return new CliError("browser-launch", "Cannot launch sandboxed Chromium. Check the installation or specify --browser.");
    case "interrupted": return new CliError("interrupted", INTERRUPTED);
    case "invalid-bundle": return new CliError("invalid-bundle", "Expected two complete, unmodified capture directories with matching PNGs and manifests.");
    default: return new CliError("runtime", "Evidence operation failed. Check the installed skill and runtime.");
  }
}

async function run(args, signal) {
  const { command, options } = parseArgs(args);
  if (command === "--help") return { text: HELP, exit: 0 };
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 2)) throw new CliError("runtime", "Use Node.js 22.2 or newer.");
  if (command === "compare") {
    const { compareBundles } = await import("./compare.mjs");
    const result = await compareBundles(options["--before"], options["--after"]);
    signal.throwIfAborted();
    return jsonReply(result);
  }
  const plan = await readPlan(options["--plan"]);
  signal.throwIfAborted();
  if (command === "inspect") return jsonReply(await live(plan, options, signal));
  const directory = await createOutput(options["--out"]);
  return capture(directory, plan, options, signal);
}

const controller = new AbortController();
const interrupt = () => controller.abort(new CliError("interrupted", INTERRUPTED));
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);
try {
  let reply;
  try {
    reply = await run(process.argv.slice(2), controller.signal);
  } catch (error) {
    const { code, message } = failure(error);
    reply = jsonReply({ version: 1, status: "error", error: { code, message } });
  }
  process.exitCode = reply.exit;
  process.stdout.write(reply.text);
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
