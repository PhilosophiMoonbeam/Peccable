import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { MAX_CAPTURE_BYTES, MAX_MANIFEST_BYTES, MAX_PNG_BYTES, normalizePlan, readRegular } from './evidence-input.mjs';
import { comparePng, decodePng } from './png.mjs';

function check(valid) {
  if (!valid) throw new Error('Invalid capture evidence.');
}

function fields(value, ...keys) {
  check(value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)));
}

function text(value, limit) {
  return typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function measurementNumber(value) {
  return value === null || Number.isFinite(value);
}

export function validateMeasurement(measurement, targets, observe) {
  fields(measurement, 'version', 'status', 'viewport', 'page', 'target', 'unmeasured');
  check(measurement.version === 1 && measurement.status === 'observed' && measurement.target === null &&
    isDeepStrictEqual(measurement.unmeasured, ['contrast', 'hit-area', 'occlusion', 'text-scale']));
  const { viewport, page } = measurement;
  fields(viewport, 'width', 'height', 'scrollX', 'scrollY', 'visual');
  check(count(viewport.width) && viewport.width > 0 && count(viewport.height) && viewport.height > 0 &&
    measurementNumber(viewport.scrollX) && measurementNumber(viewport.scrollY));
  if (viewport.visual !== null) {
    fields(viewport.visual, 'width', 'height', 'offsetLeft', 'offsetTop', 'scale');
    check(Object.values(viewport.visual).every(Number.isFinite));
  }
  fields(page, 'scrollWidth', 'scrollHeight', 'extraX', 'rootFontPx', 'direction');
  check(count(page.scrollWidth) && count(page.scrollHeight) && count(page.extraX) &&
    measurementNumber(page.rootFontPx) && [null, 'ltr', 'rtl'].includes(page.direction));
  check(Array.isArray(targets) && targets.length === observe.length);
  for (let i = 0; i < observe.length; i += 1) validateTarget(targets[i], observe[i]);
}

const OVERFLOW = [null, 'visible', 'hidden', 'clip', 'auto', 'scroll'];

function validateTarget(target, selector) {
  fields(target, 'selector', 'observation');
  check(target.selector === selector);
  const t = target.observation;
  if (t.status !== 'observed') {
    fields(t, 'status');
    check(['missing', 'ambiguous', 'scan-limit', 'no-box'].includes(t.status));
    return;
  }
  fields(t, 'status', 'rect', 'clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight',
    'extraX', 'extraY', 'overflowX', 'overflowY', 'fontPx', 'visibility', 'opacity');
  fields(t.rect, 'x', 'y', 'width', 'height');
  check(Object.values(t.rect).every(measurementNumber) &&
    count(t.clientWidth) && count(t.clientHeight) && count(t.scrollWidth) && count(t.scrollHeight) &&
    t.extraX === Math.max(0, t.scrollWidth - t.clientWidth) && t.extraY === Math.max(0, t.scrollHeight - t.clientHeight) &&
    OVERFLOW.includes(t.overflowX) && OVERFLOW.includes(t.overflowY) && measurementNumber(t.fontPx) &&
    [null, 'visible', 'hidden', 'collapse'].includes(t.visibility) && measurementNumber(t.opacity));
}

function validateCase(row, settings) {
  check(count(row.blockedRequests));
  if (row.status === 'unavailable') {
    fields(row, 'id', 'status', 'error', 'blockedRequests');
    fields(row.error, 'code', 'message');
    check(text(row.error.code, 64) && text(row.error.message, 512));
    return;
  }
  fields(row, 'id', 'status', 'httpStatus', 'blockedRequests', 'environment', 'measurement', 'targets', 'image');
  check(row.status === 'observed' && Number.isInteger(row.httpStatus) && row.httpStatus >= 200 && row.httpStatus < 300);
  const { environment, targets, image } = row;
  fields(environment, 'dpr', 'media', 'colorScheme', 'reducedMotion', 'forcedColors');
  check(environment.dpr === 1 && environment.media === settings.media &&
    environment.colorScheme === settings.colorScheme && environment.reducedMotion === settings.reducedMotion &&
    environment.forcedColors === settings.forcedColors);
  validateMeasurement(row.measurement, targets, settings.observe);
  fields(image, 'file', 'width', 'height', 'bytes', 'sha256');
  check(image.file === `${settings.id}.png` && image.width === settings.viewport.width &&
    image.height === settings.viewport.height && count(image.bytes) && image.bytes > 0 && image.bytes <= MAX_PNG_BYTES &&
    typeof image.sha256 === 'string' && image.sha256.length === 64 && /^[0-9a-f]+$/.test(image.sha256));
}

async function artifact(directory, filename, limit) {
  const path = join(directory, filename);
  const stat = await lstat(path);
  check(stat.isFile() && stat.nlink === 1);
  return readRegular(path, limit, { noFollow: true });
}

async function readManifest(path) {
  // Resolve symlinks and '..' in filesystem order, leaving the leaf for lstat.
  const directory = join(await realpath(dirname(path)), basename(path));
  check((await lstat(directory)).isDirectory());
  const bytes = await artifact(directory, 'manifest.json', MAX_MANIFEST_BYTES);
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  fields(manifest, 'version', 'command', 'status', 'plan', 'runtime', 'cases');
  check(manifest.version === 1 && manifest.command === 'capture');
  const plan = normalizePlan(manifest.plan);
  check(isDeepStrictEqual(manifest.plan, plan));
  const { runtime, cases } = manifest;
  fields(runtime, 'browserVersion', 'playwrightVersion', 'platform', 'arch');
  check(Object.values(runtime).every(value => text(value, 128)));
  check(Array.isArray(cases) && cases.length === plan.cases.length);
  const entries = new Map();
  let total = 0;
  for (const settings of plan.cases) {
    const row = cases.find(candidate => candidate.id === settings.id);
    check(row !== undefined);
    validateCase(row, settings);
    if (row.status === 'observed') {
      total += row.image.bytes;
      check(total <= MAX_CAPTURE_BYTES);
    }
    entries.set(settings.id, { settings, row, directory });
  }
  check(manifest.status === (cases.every(row => row.status === 'observed') ? 'ok' : 'partial'));
  return { runtime, entries };
}

async function readImage(entry) {
  if (entry?.row.status !== 'observed') return null;
  const { settings, row, directory } = entry;
  const png = await artifact(directory, `${settings.id}.png`, row.image.bytes);
  check(png.length === row.image.bytes && createHash('sha256').update(png).digest('hex') === row.image.sha256);
  return decodePng(png, settings.viewport.width, settings.viewport.height);
}

function mismatch(before, after, sameRuntime) {
  if (!before) return 'missing-before';
  if (!after) return 'missing-after';
  if (before.row.status === 'unavailable') return after.row.status === 'unavailable' ? 'unavailable-both' : 'unavailable-before';
  if (after.row.status === 'unavailable') return 'unavailable-after';
  if (!sameRuntime) return 'runtime-mismatch';
  if (!isDeepStrictEqual(before.settings, after.settings)) return 'settings-mismatch';
  const a = before.row.measurement.viewport;
  const b = after.row.measurement.viewport;
  if (a.scrollX === null || a.scrollY === null || b.scrollX === null || b.scrollY === null) return 'scroll-unknown';
  if (a.scrollX !== b.scrollX || a.scrollY !== b.scrollY) return 'scroll-mismatch';
  return null;
}

// Only walk validated probe objects. A null is unknown, even opposite another null.
function differences(changes, prefix, before, after) {
  for (const key of Object.keys(before ?? after)) {
    const field = prefix + key;
    const a = before?.[key] ?? null;
    const b = after?.[key] ?? null;
    if (a !== null && a === b) continue;
    if ((a !== null && typeof a === 'object') || (b !== null && typeof b === 'object')) {
      differences(changes, `${field}.`, a, b);
    } else {
      const change = { field, before: a, after: b };
      if (typeof a === 'number' && typeof b === 'number') {
        change.delta = b - a;
        check(Number.isFinite(change.delta));
      }
      changes.push(change);
    }
  }
}

function geometry(before, after) {
  const page = [];
  differences(page, 'viewport.', before.measurement.viewport, after.measurement.viewport);
  differences(page, 'page.', before.measurement.page, after.measurement.page);
  const targets = before.targets.map(({ selector, observation: a }, i) => {
    const b = after.targets[i].observation;
    const changes = [];
    if (a.status === 'observed' && b.status === 'observed') differences(changes, '', a, b);
    return { selector, beforeStatus: a.status, afterStatus: b.status, changes };
  });
  return { page, targets };
}

async function compareCase(id, before, after, sameRuntime) {
  // Validate even unmatched and incompatible images. Keep only one pair in memory.
  const a = await readImage(before);
  const b = await readImage(after);
  const reason = mismatch(before, after, sameRuntime);
  if (reason) return { id, status: 'not-comparable', reason };
  return {
    id,
    status: 'compared',
    geometry: geometry(before.row, after.row),
    image: comparePng(a, b),
    coverage: { beforeBlockedRequests: before.row.blockedRequests, afterBlockedRequests: after.row.blockedRequests },
  };
}

export async function compareBundles(beforeDir, afterDir) {
  try {
    const before = await readManifest(beforeDir);
    const after = await readManifest(afterDir);
    const sameRuntime = isDeepStrictEqual(before.runtime, after.runtime);
    const ids = new Set([...before.entries.keys(), ...after.entries.keys()]);
    const cases = [];
    for (const id of ids) {
      cases.push(await compareCase(id, before.entries.get(id), after.entries.get(id), sameRuntime));
    }
    const status = cases.every(row => row.status === 'compared') ? 'ok' : 'partial';
    return { version: 1, command: 'compare', status, cases };
  } catch {
    // Do not echo paths, manifest contents, or parser/decoder diagnostics.
    throw Object.assign(new Error('Invalid or unreadable capture bundle.'), { code: 'invalid-bundle' });
  }
}
