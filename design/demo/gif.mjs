/*
 * A small GIF89a encoder for the demo recorder, plus a decoder to check what it wrote. One
 * palette for the whole animation; each frame stores only the rectangle that changed, with the
 * pixels inside it that didn't change left transparent, LZW-compressed. No dependencies.
 */

/** Palette index kept for "unchanged" pixels; colours use 0-254. */
export const TRANSPARENT = 255;

// ------------------------------------------------------------- colour

const LINEAR = new Float64Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** sRGB (0xRRGGBB) to OKLab, written to `out` at `at`. */
function toLab(rgb, out, at) {
  const r = LINEAR[(rgb >> 16) & 255];
  const g = LINEAR[(rgb >> 8) & 255];
  const b = LINEAR[rgb & 255];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  out[at] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[at + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[at + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

function fromLab(L, A, B) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const encode = (c) => {
    const v = Math.min(1, Math.max(0, c));
    return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  };
  return (
    (encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) << 16) |
    (encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) << 8) |
    encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  );
}

/** Distance between two colours in OKLab, x100 (about 1 = just noticeable). */
export function colourDistance(a, b) {
  const x = new Float64Array(6);
  toLab(a, x, 0);
  toLab(b, x, 3);
  return 100 * Math.hypot(x[0] - x[3], x[1] - x[4], x[2] - x[5]);
}

/**
 * Up to `size` colours for a histogram (Map 0xRRGGBB -> pixel count): a weighted median cut
 * in OKLab, refined by k-means. Colours are weighted by the square root of their pixel count,
 * so small details (pupils, text, sweat drops) get colours of their own next to the big flat
 * areas, and a cluster mostly made of one colour gets exactly that colour, so flat fills stay
 * exact. Deterministic.
 */
export function buildPalette(counts, size = 255) {
  const n = counts.size;
  const rgb = new Int32Array(n);
  const pixels = new Float64Array(n);
  const weight = new Float64Array(n);
  const lab = new Float64Array(3 * n);
  let k = 0;
  for (const [colour, count] of [...counts].sort((a, b) => a[0] - b[0])) {
    rgb[k] = colour;
    pixels[k] = count;
    weight[k] = Math.sqrt(count);
    toLab(colour, lab, 3 * k);
    k++;
  }
  if (n <= size) return Array.from(rgb);

  // Median cut: split the box with the largest weighted squared error along its widest axis.
  const boxOf = (members) => {
    let w = 0;
    const sum = [0, 0, 0];
    const sq = [0, 0, 0];
    for (const i of members) {
      w += weight[i];
      for (let a = 0; a < 3; a++) {
        const v = lab[3 * i + a];
        sum[a] += weight[i] * v;
        sq[a] += weight[i] * v * v;
      }
    }
    const spread = sq.map((s, a) => s - (sum[a] * sum[a]) / w);
    return { members, spread, error: spread[0] + spread[1] + spread[2] };
  };
  const boxes = [boxOf(Int32Array.from({ length: n }, (_, i) => i))];
  while (boxes.length < size) {
    let at = -1;
    for (let b = 0; b < boxes.length; b++) {
      if (boxes[b].members.length > 1 && (at < 0 || boxes[b].error > boxes[at].error)) at = b;
    }
    if (at < 0) break;
    const { members, spread } = boxes[at];
    const axis = spread.indexOf(Math.max(...spread));
    const sorted = [...members].sort((i, j) => lab[3 * i + axis] - lab[3 * j + axis] || i - j);
    const total = sorted.reduce((s, i) => s + weight[i], 0);
    let cut = 1;
    for (let acc = 0; cut < sorted.length - 1; cut++) {
      acc += weight[sorted[cut - 1]];
      if (acc >= total / 2) break;
    }
    boxes.splice(at, 1, boxOf(Int32Array.from(sorted.slice(0, cut))), boxOf(Int32Array.from(sorted.slice(cut))));
  }

  // K-means (Lloyd), starting from the boxes' weighted means.
  const m = boxes.length;
  const centre = new Float64Array(3 * m);
  const assign = new Int32Array(n);
  boxes.forEach((box, b) => {
    for (const i of box.members) assign[i] = b;
  });
  for (let round = 0; round < 12; round++) {
    const acc = new Float64Array(4 * m);
    for (let i = 0; i < n; i++) {
      const b = assign[i];
      acc[4 * b] += weight[i];
      for (let a = 0; a < 3; a++) acc[4 * b + 1 + a] += weight[i] * lab[3 * i + a];
    }
    for (let b = 0; b < m; b++) {
      if (acc[4 * b] > 0) for (let a = 0; a < 3; a++) centre[3 * b + a] = acc[4 * b + 1 + a] / acc[4 * b];
    }
    let moved = 0;
    for (let i = 0; i < n; i++) {
      const best = nearest(centre, m, lab[3 * i], lab[3 * i + 1], lab[3 * i + 2]);
      if (best !== assign[i]) {
        assign[i] = best;
        moved++;
      }
    }
    if (moved === 0) break;
  }

  // Each cluster's colour: its main member if that covers most of it, else its centre.
  const total = new Float64Array(m);
  const top = new Int32Array(m).fill(-1);
  for (let i = 0; i < n; i++) {
    const b = assign[i];
    total[b] += pixels[i];
    if (top[b] < 0 || pixels[i] > pixels[top[b]]) top[b] = i;
  }
  const palette = new Set();
  for (let b = 0; b < m; b++) {
    if (top[b] < 0) continue;
    palette.add(pixels[top[b]] >= 0.5 * total[b] ? rgb[top[b]] : fromLab(centre[3 * b], centre[3 * b + 1], centre[3 * b + 2]));
  }
  return [...palette];
}

function nearest(centres, count, L, A, B) {
  let best = 0;
  let bestDistance = Infinity;
  for (let c = 0; c < count; c++) {
    const dl = centres[3 * c] - L;
    const da = centres[3 * c + 1] - A;
    const db = centres[3 * c + 2] - B;
    const d = dl * dl + da * da + db * db;
    if (d < bestDistance) {
      bestDistance = d;
      best = c;
    }
  }
  return best;
}

/**
 * Maps RGBA pixels to palette indices, remembering each colour's answer. Without dithering,
 * each colour gets its nearest palette colour (in OKLab). With it, pattern dithering (Knoll):
 * each colour gets a few palette colours that average out to it, and an 8x8 Bayer matrix picks
 * one per pixel. A colour that's in the palette stays flat, gradients stop banding, and the
 * pattern is fixed to the screen, so what doesn't move doesn't change between frames.
 */
export class Quantizer {
  constructor(palette, { dither = false } = {}) {
    this.palette = palette;
    this.dither = dither;
    this.lab = new Float64Array(3 * palette.length);
    palette.forEach((colour, i) => toLab(colour, this.lab, 3 * i));
    this.nearest = new Map();
    this.plans = new Map();
    this.scratch = new Float64Array(3);
  }

  index(colour) {
    let index = this.nearest.get(colour);
    if (index === undefined) {
      toLab(colour, this.scratch, 0);
      index = nearest(this.lab, this.palette.length, this.scratch[0], this.scratch[1], this.scratch[2]);
      this.nearest.set(colour, index);
    }
    return index;
  }

  /** The palette colours that dither to `colour`, darkest first. */
  plan(colour) {
    let plan = this.plans.get(colour);
    if (plan === undefined) {
      const lab = this.scratch;
      toLab(colour, lab, 0);
      const error = [0, 0, 0];
      const picks = [];
      for (let i = 0; i < PLAN; i++) {
        const pick = nearest(this.lab, this.palette.length, lab[0] + error[0] * 0.8, lab[1] + error[1] * 0.8, lab[2] + error[2] * 0.8);
        picks.push(pick);
        for (let a = 0; a < 3; a++) error[a] += lab[a] - this.lab[3 * pick + a];
      }
      plan = Uint8Array.from(picks.sort((a, b) => this.lab[3 * a] - this.lab[3 * b]));
      this.plans.set(colour, plan);
    }
    return plan;
  }

  /** RGBA bytes (`width` wide) -> one palette index per pixel. */
  map(rgba, width) {
    const out = new Uint8Array(rgba.length / 4);
    for (let p = 0, q = 0; q < out.length; p += 4, q++) {
      const colour = (rgba[p] << 16) | (rgba[p + 1] << 8) | rgba[p + 2];
      if (!this.dither) {
        out[q] = this.index(colour);
        continue;
      }
      const x = q % width;
      const y = (q - x) / width;
      out[q] = this.plan(colour)[BAYER[((y & 7) << 3) | (x & 7)]];
    }
    return out;
  }
}

/** Palette colours per dithered colour, and the 8x8 Bayer matrix scaled to pick one of them. */
const PLAN = 8;
const BAYER = (() => {
  let m = [[0]];
  while (m.length < 8) {
    const s = m.length;
    const next = Array.from({ length: 2 * s }, () => new Array(2 * s));
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const v = 4 * m[y][x];
        next[y][x] = v;
        next[y][x + s] = v + 2;
        next[y + s][x] = v + 3;
        next[y + s][x + s] = v + 1;
      }
    }
    m = next;
  }
  return Uint8Array.from(m.flat(), (v) => Math.floor((v * PLAN) / 64));
})();

// ------------------------------------------------------------ writing

/**
 * The rectangle of `next` that differs from `prev` (palette indices of the same size), with
 * the unchanged pixels inside it set to TRANSPARENT, or null if nothing changed. Without
 * `prev`, the whole frame.
 */
export function changedRect(prev, next, width, height) {
  if (!prev) return { x: 0, y: 0, width, height, pixels: next, transparent: false };
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (prev[row + x] === next[row + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  if (x1 < 0) return null;
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const pixels = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = (y0 + y) * width + x0 + x;
      pixels[y * w + x] = prev[at] === next[at] ? TRANSPARENT : next[at];
    }
  }
  return { x: x0, y: y0, width: w, height: h, pixels, transparent: true };
}

/**
 * Writes an endlessly looping GIF. `frames`: `{ rect, delay }`, `rect` from `changedRect`
 * (the first one whole), `delay` in hundredths of a second.
 */
export function encodeGif({ width, height, palette, frames }) {
  if (palette.length > 255) throw new Error("at most 255 colours (index 255 is kept for transparency)");
  const parts = [];
  const header = Buffer.alloc(13);
  header.write("GIF89a", 0, "latin1");
  header.writeUInt16LE(width, 6);
  header.writeUInt16LE(height, 8);
  header[10] = 0xf7; // a global colour table of 256 entries, 8 bits per channel
  parts.push(header);
  const table = Buffer.alloc(256 * 3);
  palette.forEach((colour, i) => {
    table[3 * i] = (colour >> 16) & 255;
    table[3 * i + 1] = (colour >> 8) & 255;
    table[3 * i + 2] = colour & 255;
  });
  parts.push(table);
  // NETSCAPE2.0: loop forever.
  parts.push(Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0", "latin1"), 0x03, 0x01, 0x00, 0x00, 0x00]));

  for (const { rect, delay } of frames) {
    const control = Buffer.from([0x21, 0xf9, 0x04, (1 << 2) | (rect.transparent ? 1 : 0), 0, 0, TRANSPARENT, 0]);
    control.writeUInt16LE(delay, 4);
    const descriptor = Buffer.alloc(10);
    descriptor[0] = 0x2c;
    descriptor.writeUInt16LE(rect.x, 1);
    descriptor.writeUInt16LE(rect.y, 3);
    descriptor.writeUInt16LE(rect.width, 5);
    descriptor.writeUInt16LE(rect.height, 7);
    parts.push(control, descriptor, Buffer.from([8]), subBlocks(lzwEncode(rect.pixels, 8)));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

// LZW code table keyed by prefix * 256 + byte, each entry stamped with a generation, so a
// clear (and the next frame) only bumps the generation.
const table = new Int32Array(4096 * 256);
let generation = 0;

/** GIF's variable-width LZW, codes packed LSB first. */
function lzwEncode(indices, minSize) {
  const clear = 1 << minSize;
  const end = clear + 1;
  generation++;
  const out = [];
  let acc = 0;
  let bits = 0;
  let size = minSize + 1;
  let next = end + 1;
  const emit = (code) => {
    acc |= code << bits;
    bits += size;
    while (bits >= 8) {
      out.push(acc & 255);
      acc >>>= 8;
      bits -= 8;
    }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const byte = indices[i];
    const key = prefix * 256 + byte;
    const entry = table[key];
    if (entry >>> 12 === generation) {
      prefix = entry & 4095;
      continue;
    }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      generation++;
      next = end + 1;
      size = minSize + 1;
    } else {
      // The decoder adds this code one step later, and widens its codes when it does.
      if (next >= 1 << size) size++;
      table[key] = (generation << 12) | next++;
    }
    prefix = byte;
  }
  emit(prefix);
  emit(end);
  if (bits > 0) out.push(acc & 255);
  return Buffer.from(out);
}

function subBlocks(data) {
  const parts = [];
  for (let at = 0; at < data.length; at += 255) {
    const block = data.subarray(at, Math.min(data.length, at + 255));
    parts.push(Buffer.from([block.length]), block);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

// ------------------------------------------------------------ reading

/**
 * Decodes a GIF into whole RGBA frames with their delays (hundredths of a second). Handles
 * what `encodeGif` writes and the common variants (local tables, disposal 0-2, interlacing).
 */
export function decodeGif(gif) {
  if (gif.toString("latin1", 0, 3) !== "GIF") throw new Error("not a GIF");
  const width = gif.readUInt16LE(6);
  const height = gif.readUInt16LE(8);
  let at = 13;
  let global = null;
  if (gif[10] & 0x80) {
    const size = 3 * (1 << ((gif[10] & 7) + 1));
    global = gif.subarray(at, at + size);
    at += size;
  }
  const canvas = new Uint8Array(width * height * 4);
  const frames = [];
  let control = { disposal: 0, transparent: -1, delay: 0 };
  let loop = null;
  while (at < gif.length) {
    const block = gif[at++];
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = gif[at++];
      const blocks = readBlocks(gif, at);
      at = blocks.end;
      if (label === 0xf9) {
        const body = blocks.data;
        control = { disposal: (body[0] >> 2) & 7, transparent: body[0] & 1 ? body[3] : -1, delay: body.readUInt16LE(1) };
      } else if (label === 0xff && blocks.first.toString("latin1") === "NETSCAPE2.0") {
        loop = blocks.data.readUInt16LE(blocks.first.length + 1);
      }
      continue;
    }
    if (block !== 0x2c) throw new Error(`unexpected block 0x${block.toString(16)} at ${at - 1}`);
    const x = gif.readUInt16LE(at);
    const y = gif.readUInt16LE(at + 2);
    const w = gif.readUInt16LE(at + 4);
    const h = gif.readUInt16LE(at + 6);
    const flags = gif[at + 8];
    at += 9;
    let colours = global;
    if (flags & 0x80) {
      const size = 3 * (1 << ((flags & 7) + 1));
      colours = gif.subarray(at, at + size);
      at += size;
    }
    const minSize = gif[at++];
    const blocks = readBlocks(gif, at);
    at = blocks.end;
    const indices = lzwDecode(blocks.data, minSize, w * h);
    const rows = flags & 0x40 ? deinterlace(h) : null;
    const before = control.disposal === 3 ? canvas.slice() : null;
    for (let row = 0; row < h; row++) {
      const cy = y + (rows ? rows[row] : row);
      for (let col = 0; col < w; col++) {
        const index = indices[row * w + col];
        if (index === control.transparent || cy >= height || x + col >= width) continue;
        const p = (cy * width + x + col) * 4;
        canvas[p] = colours[3 * index];
        canvas[p + 1] = colours[3 * index + 1];
        canvas[p + 2] = colours[3 * index + 2];
        canvas[p + 3] = 255;
      }
    }
    frames.push({ delay: control.delay, rgba: canvas.slice(), rect: { x, y, width: w, height: h } });
    if (control.disposal === 2) {
      for (let row = y; row < Math.min(height, y + h); row++) canvas.fill(0, (row * width + x) * 4, (row * width + Math.min(width, x + w)) * 4);
    } else if (before) {
      canvas.set(before);
    }
    control = { disposal: 0, transparent: -1, delay: 0 };
  }
  return { width, height, loop, frames };
}

function readBlocks(gif, at) {
  const parts = [];
  let first = null;
  for (;;) {
    const length = gif[at++];
    if (length === 0) break;
    const part = gif.subarray(at, at + length);
    if (!first) first = part;
    parts.push(part);
    at += length;
  }
  return { data: Buffer.concat(parts), first: first ?? Buffer.alloc(0), end: at };
}

function lzwDecode(data, minSize, count) {
  const clear = 1 << minSize;
  const end = clear + 1;
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  for (let c = 0; c < clear; c++) {
    suffix[c] = c;
    first[c] = c;
    prefix[c] = -1;
  }
  const out = new Uint8Array(count);
  const stack = new Uint8Array(4097);
  let written = 0;
  let size = minSize + 1;
  let next = end + 1;
  let previous = -1;
  let acc = 0;
  let bits = 0;
  for (let at = 0; at < data.length && written < count; ) {
    while (bits < size && at < data.length) {
      acc |= data[at++] << bits;
      bits += 8;
    }
    if (bits < size) break;
    const code = acc & ((1 << size) - 1);
    acc >>>= size;
    bits -= size;
    if (code === clear) {
      size = minSize + 1;
      next = end + 1;
      previous = -1;
      continue;
    }
    if (code === end) break;
    let top = 0;
    let c = code;
    if (code >= next) {
      // The code being defined right now: the previous string plus its own first byte.
      stack[top++] = first[previous];
      c = previous;
    }
    while (c >= 0) {
      stack[top++] = suffix[c];
      c = prefix[c];
    }
    const head = stack[top - 1];
    while (top > 0 && written < count) out[written++] = stack[--top];
    if (previous >= 0 && next < 4096) {
      prefix[next] = previous;
      suffix[next] = head;
      first[next] = first[previous];
      next++;
      if (next === 1 << size && size < 12) size++;
    }
    previous = code;
  }
  return out;
}

function deinterlace(h) {
  const rows = [];
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let r = start; r < h; r += step) rows.push(r);
  return rows;
}
