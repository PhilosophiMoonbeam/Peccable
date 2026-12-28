import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";

export const MAX_PLAN_BYTES = 64 * 1024;
export const MAX_PNG_BYTES = 12 * 1024 * 1024;
export const MAX_CAPTURE_BYTES = 48 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 512 * 1024;

const ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[1-9][0-9]{0,4})?\/?$/;
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const SELECTOR = /^[.#]?[A-Za-z_][A-Za-z0-9_-]*$/;
const CASE_FIELDS = [
  "id", "path", "expectPath", "viewport", "colorScheme", "reducedMotion", "forcedColors",
  "media", "ready", "actions", "observe", "scrollY",
];

export function normalizePlan(value) {
  const { version, origin, timeoutMs = 8000, cases } = record(value, "plan", [
    "version", "origin", "timeoutMs", "cases",
  ]);
  if (version !== 1) invalid("plan.version", "must be 1");
  const base = normalizeOrigin(origin);
  integer(timeoutMs, "plan.timeoutMs", 250, 15000);
  list(cases, "plan.cases", 1, 12);
  const ids = new Set();
  return {
    version: 1,
    origin: base,
    timeoutMs,
    cases: cases.map((entry, index) => normalizeCase(entry, index, base, ids)),
  };
}

function normalizeCase(value, index, origin, ids) {
  const field = `plan.cases[${index}]`;
  const {
    id, path = "/", expectPath = path, viewport, colorScheme = "light", reducedMotion = "no-preference",
    forcedColors = "none", media = "screen", ready = null, actions = [], observe = [], scrollY = 0,
  } = record(value, field, CASE_FIELDS);
  if (typeof id !== "string" || !ID.test(id)) invalid(`${field}.id`, "must be a lowercase ASCII case ID (1–40 characters)");
  if (ids.has(id)) invalid(`${field}.id`, "must be unique");
  ids.add(id);
  route(path, `${field}.path`, origin);
  route(expectPath, `${field}.expectPath`, origin);
  const { width, height } = record(viewport, `${field}.viewport`, ["width", "height"]);
  integer(width, `${field}.viewport.width`, 240, 1920);
  integer(height, `${field}.viewport.height`, 240, 1440);
  oneOf(colorScheme, `${field}.colorScheme`, ["light", "dark"]);
  oneOf(reducedMotion, `${field}.reducedMotion`, ["no-preference", "reduce"]);
  oneOf(forcedColors, `${field}.forcedColors`, ["none", "active"]);
  oneOf(media, `${field}.media`, ["screen", "print"]);
  if (ready !== null) selector(ready, `${field}.ready`);
  list(actions, `${field}.actions`, 0, 4);
  const normalizedActions = actions.map((entry, i) => {
    const actionField = `${field}.actions[${i}]`;
    const { type, selector: target } = record(entry, actionField, ["type", "selector"]);
    oneOf(type, `${actionField}.type`, ["click", "focus", "hover"]);
    selector(target, `${actionField}.selector`);
    return { type, selector: target };
  });
  list(observe, `${field}.observe`, 0, 8);
  const observed = new Set();
  for (let i = 0; i < observe.length; i++) {
    const target = observe[i];
    selector(target, `${field}.observe[${i}]`);
    if (observed.has(target)) invalid(`${field}.observe[${i}]`, "must be unique");
    observed.add(target);
  }
  integer(scrollY, `${field}.scrollY`, 0, 100000);
  return {
    id, path, expectPath, viewport: { width, height }, colorScheme, reducedMotion,
    forcedColors, media, ready, actions: normalizedActions, observe: [...observe], scrollY,
  };
}

function normalizeOrigin(value) {
  const fail = () => invalid("plan.origin", "must be a canonical HTTP origin on 127.0.0.1, localhost, or [::1]");
  if (typeof value !== "string" || !ORIGIN.test(value)) fail();
  const parsed = URL.parse(value);
  if (!parsed || (value !== parsed.origin && value !== parsed.href)) fail();
  return parsed.origin;
}

function route(value, field, origin) {
  if (typeof value === "string" && value.length <= 1024 && value.startsWith("/") && !value.startsWith("//") &&
      !/[\\\x00-\x1f\x7f]|%(?![0-9a-f]{2})/i.test(value)) {
    const parsed = URL.parse(value, origin);
    if (parsed?.href === origin + value && !/%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(parsed.pathname)) return;
  }
  invalid(field, "must be a canonical same-origin path (at most 1024 characters)");
}

function selector(value, field) {
  if (typeof value !== "string" || value.length > 128 || !SELECTOR.test(value)) {
    invalid(field, "must be a simple CSS tag, class, or ID selector (at most 128 characters)");
  }
}

function record(value, field, allowed) {
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
    invalid(field, "must be an object");
  }
  if (Object.keys(value).some((key) => !allowed.includes(key))) invalid(field, "contains an unknown field");
  return value;
}

function integer(value, field, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) invalid(field, `must be an integer from ${min} to ${max}`);
}

function list(value, field, min, max) {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(field, `must be an array with ${min}–${max} items`);
}

function oneOf(value, field, allowed) {
  if (!allowed.includes(value)) invalid(field, `must be one of: ${allowed.join(", ")}`);
}

function invalid(field, message) {
  throw new TypeError(`${field} ${message}.`);
}

export async function readRegular(path, maxBytes, { noFollow = false } = {}) {
  const noFollowFlag = noFollow ? (constants.O_NOFOLLOW ?? 0) : 0;
  // When no-follow is not available, check the final component and match it to the opened inode.
  const prior = noFollow && !noFollowFlag ? await lstat(path) : null;
  if (prior && !prior.isFile()) throw new Error("Expected a regular file.");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | noFollowFlag);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || (prior && (stat.dev !== prior.dev || stat.ino !== prior.ino))) {
      throw new Error("Expected a regular file.");
    }
    if (stat.size > maxBytes) throw new Error("File exceeds its byte limit.");
    // Read one extra byte to detect growth without ever issuing an unbounded read.
    const data = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("File size changed while reading.");
    return data.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
