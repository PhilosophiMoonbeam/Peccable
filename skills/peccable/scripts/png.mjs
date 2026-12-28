import { crc32, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const IHDR = 0x49484452;
const PLTE = 0x504c5445;
const IDAT = 0x49444154;
const IEND = 0x49454e44;

function invalid() {
  throw new Error('Invalid screenshot PNG.');
}

// Browser metadata supported by this sample decoder. Reject other chunks,
// including keyed transparency, animation and compressed profiles.
function metadata(name, bytes, channels, palette) {
  if (palette && name !== 'pHYs') invalid();
  switch (name) {
    case 'sRGB':
      if (bytes.length !== 1 || bytes[0] > 3) invalid();
      break;
    case 'gAMA':
      if (bytes.length !== 4 || bytes.readInt32BE(0) <= 0) invalid();
      break;
    case 'cHRM':
      if (bytes.length !== 32) invalid();
      for (let i = 0; i < 32; i += 4) {
        if (bytes.readInt32BE(i) < 0) invalid();
      }
      break;
    case 'sBIT':
      if (bytes.length !== channels || bytes.some(bits => bits < 1 || bits > 8)) invalid();
      break;
    case 'pHYs':
      if (bytes.length !== 9 || bytes.readInt32BE(0) < 0 || bytes.readInt32BE(4) < 0 || bytes[8] > 1) invalid();
      break;
    default:
      invalid();
  }
}

// The caller has bounded the file and supplied the normalized viewport size.
export function decodePng(png, width, height) {
  if (!png.subarray(0, SIGNATURE.length).equals(SIGNATURE)) invalid();

  let channels = 0;
  let palette = false;
  const seen = new Set();
  let dataStart = -1;
  let dataEnd = -1;
  let dataLength = 0;
  let ended = false;

  for (let at = SIGNATURE.length; at < png.length;) {
    if (png.length - at < 12) invalid();
    const length = png.readUInt32BE(at);
    const data = at + 8;
    const end = data + length;
    if (end > png.length - 4) invalid();
    if (crc32(png.subarray(at + 4, end)) !== png.readUInt32BE(end)) invalid();
    const type = png.readUInt32BE(at + 4);
    if (at === SIGNATURE.length && type !== IHDR) invalid();

    switch (type) {
      case IHDR:
        if (at !== SIGNATURE.length || length !== 13 ||
            png.readUInt32BE(data) !== width || png.readUInt32BE(data + 4) !== height ||
            png[data + 8] !== 8 || (png[data + 9] !== 2 && png[data + 9] !== 6) ||
            png[data + 10] !== 0 || png[data + 11] !== 0 || png[data + 12] !== 0) invalid();
        channels = png[data + 9] === 2 ? 3 : 4;
        break;
      case PLTE:
        if (palette || dataStart !== -1 || length < 3 || length > 768 || length % 3 !== 0) invalid();
        palette = true;
        break;
      case IDAT:
        if (dataStart === -1) dataStart = at;
        else if (at !== dataEnd) invalid();
        dataEnd = end + 4;
        dataLength += length;
        break;
      case IEND:
        if (length !== 0 || dataLength === 0 || end + 4 !== png.length) invalid();
        ended = true;
        break;
      default:
        if (dataStart !== -1 || seen.has(type)) invalid();
        metadata(png.toString('latin1', at + 4, data), png.subarray(data, end), channels, palette);
        seen.add(type);
    }
    at = end + 4;
  }
  if (!ended) invalid();

  // Single-chunk images can use the original buffer. Fragmented data is copied once.
  let compressed;
  if (dataEnd - dataStart === dataLength + 12) {
    compressed = png.subarray(dataStart + 8, dataEnd - 4);
  } else {
    compressed = Buffer.allocUnsafe(dataLength);
    let offset = 0;
    for (let at = dataStart; at < dataEnd;) {
      const length = png.readUInt32BE(at);
      png.copy(compressed, offset, at + 8, at + 8 + length);
      offset += length;
      at += length + 12;
    }
  }

  const stride = width * channels + 1;
  const expected = stride * height;
  const { buffer: samples, engine } = inflateSync(compressed, { maxOutputLength: expected, info: true });
  if (samples.length !== expected || engine.bytesWritten !== compressed.length) invalid();

  // Reverse filters in place; neutralize the filter bytes for the exact-equality fast path.
  for (let row = 0; row < samples.length; row += stride) {
    const filter = samples[row];
    if (filter > 4) invalid();
    if (filter === 0) continue;
    samples[row] = 0;
    const start = row + 1;
    for (let j = 0; j < stride - 1; j += 1) {
      const i = start + j;
      const left = j < channels ? 0 : samples[i - channels];
      const above = row === 0 ? 0 : samples[i - stride];
      const upperLeft = row === 0 || j < channels ? 0 : samples[i - stride - channels];
      let predicted;
      switch (filter) {
        case 1: predicted = left; break;
        case 2: predicted = above; break;
        case 3: predicted = (left + above) >>> 1; break;
        case 4: predicted = paeth(left, above, upperLeft); break;
      }
      samples[i] += predicted;
    }
  }
  return { width, height, channels, stride, samples };
}

function paeth(left, above, upperLeft) {
  const fromLeft = Math.abs(above - upperLeft);
  const fromAbove = Math.abs(left - upperLeft);
  const fromUpperLeft = Math.abs(left + above - 2 * upperLeft);
  if (fromLeft <= fromAbove && fromLeft <= fromUpperLeft) return left;
  return fromAbove <= fromUpperLeft ? above : upperLeft;
}

export function comparePng(before, after) {
  const { width, height } = before;
  if (width !== after.width || height !== after.height) return { status: 'dimensions-changed' };

  const totalPixels = width * height;
  const a = before.samples;
  const b = after.samples;
  let changedPixels = 0;
  let xMin = width;
  let xMax = -1;
  let yMin = height;
  let yMax = -1;

  // Compare stored samples, not color-managed or background-composited pixels.
  // RGB has implicit alpha 255; even transparent RGBA retains its RGB samples.
  if (before.channels !== after.channels || !a.equals(b)) {
    for (let y = 0; y < height; y += 1) {
      let ai = y * before.stride + 1;
      let bi = y * after.stride + 1;
      for (let x = 0; x < width; x += 1, ai += before.channels, bi += after.channels) {
        if (a[ai] === b[bi] && a[ai + 1] === b[bi + 1] && a[ai + 2] === b[bi + 2] &&
            (before.channels === 3 ? 255 : a[ai + 3]) === (after.channels === 3 ? 255 : b[bi + 3])) continue;
        changedPixels += 1;
        xMin = Math.min(xMin, x);
        xMax = Math.max(xMax, x);
        yMin = Math.min(yMin, y);
        yMax = y;
      }
    }
  }
  const bounds = changedPixels === 0 ? null : { x: xMin, y: yMin, width: xMax - xMin + 1, height: yMax - yMin + 1 };
  return { status: changedPixels === 0 ? 'identical' : 'changed', width, height, changedPixels, totalPixels, bounds };
}
