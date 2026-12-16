#!/usr/bin/env node
/*
 * The README's demo GIF: docs/images/demo.gif
 *
 *   node design/demo/build.mjs                    records the scene and writes the GIF
 *   node design/demo/build.mjs --keyframes DIR    also saves a PNG of each beat (from the GIF) in DIR
 *   node design/demo/build.mjs --frames DIR       also saves every recorded frame (PNG) in DIR
 *   node design/demo/build.mjs --out FILE         writes the GIF there instead
 *
 * The real app (a Vite dev build of src/) runs in a headless Edge against a stand-in for the
 * Rust side, on a pretend desktop (stage/), on a virtual clock: scene.mjs says who is out and
 * what happens when, the recorder steps the clock one display frame at a time and takes a
 * screenshot every 1/30 s, and the frames become one looping GIF here (gif.mjs: one dithered
 * palette, only what changed per frame, identical frames merged). Runs look the same on any
 * machine with the same browser and fonts (see README.md). No dependencies beyond the
 * project's own.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { buildPalette, changedRect, colourDistance, decodeGif, encodeGif, Quantizer } from "./gif.mjs";
import { decodePng, encodePng } from "./png.mjs";
import { Director } from "./director.mjs";
import { openStage, ROOT } from "./recorder.mjs";
import { KEYFRAMES, play, SCENE, setup } from "./scene.mjs";

const OUT = join(ROOT, "docs", "images", "demo.gif");
// Setup starts this long (s) before the loop: everyone drops in, says hello and takes their place.
const SETUP = 30;

function options(argv) {
  const opts = { keyframes: null, frames: null, out: OUT };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, "");
    if (!(name in opts) || argv[i + 1] === undefined) {
      console.error(`Usage: node design/demo/build.mjs [--out FILE] [--keyframes DIR] [--frames DIR]`);
      process.exit(2);
    }
    opts[name] = resolve(argv[++i]);
  }
  return opts;
}

/** Records the loop: one PNG per 1/fps s from 0 to the loop's length (that last one is only for the seam check). */
async function record() {
  const stage = await openStage(SCENE);
  try {
    const shots = [];
    const places = [];
    const director = new Director(stage, {
      start: -SETUP,
      fps: SCENE.fps,
      onFrame: async (png, t) => {
        shots.push({ png, t });
        if (t === 0 || t === SCENE.length) places.push(await director.places());
      },
    });
    await setup(director);
    director.recording = true;
    await play(director);
    if (stage.errors.length > 0) throw new Error(`the page reported problems:\n${stage.errors.join("\n")}`);
    return { shots, log: director.log, places };
  } finally {
    await stage.close();
  }
}

const rgbOf = (data, p) => (data[p] << 16) | (data[p + 1] << 8) | data[p + 2];

const LINEAR = new Float64Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** A sum of `n` linear-light RGB values, averaged, as 0xRRGGBB. */
function fromLinear(sum, n) {
  const encode = (v) => {
    const c = Math.min(1, Math.max(0, v / n));
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  return (encode(sum[0]) << 16) | (encode(sum[1]) << 8) | encode(sum[2]);
}

/** Counts colours of the first frame and of what changes after it, for the palette. */
function histogram(frames, width, height) {
  const counts = new Map();
  let prev = null;
  for (const frame of frames) {
    const { data } = frame.image;
    for (let p = 0; p < width * height * 4; p += 4) {
      if (prev && data[p] === prev[p] && data[p + 1] === prev[p + 1] && data[p + 2] === prev[p + 2]) continue;
      const c = rgbOf(data, p);
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    prev = data;
  }
  return counts;
}

function encode(shots) {
  const { width, height } = decodePng(shots[0].png);
  const cs = (t) => Math.round(t * 100);
  // The loop's frames (the shot at its very end is only for the seam check), identical ones merged.
  const frames = [];
  for (let i = 0; i < shots.length - 1; i++) {
    const last = frames[frames.length - 1];
    if (last && last.png.equals(shots[i].png)) {
      last.end = shots[i + 1].t;
      continue;
    }
    frames.push({ png: shots[i].png, start: shots[i].t, end: shots[i + 1].t });
  }
  for (const frame of frames) frame.image = decodePng(frame.png);

  const palette = buildPalette(histogram(frames, width, height), 255);
  const quantizer = new Quantizer(palette, { dither: true });
  const out = [];
  let prev = null;
  for (const frame of frames) {
    const indices = quantizer.map(frame.image.data, width);
    const rect = changedRect(prev, indices, width, height);
    if (!rect) {
      out[out.length - 1].end = frame.end;
      continue;
    }
    out.push({ rect, indices, start: frame.start, end: frame.end, image: frame.image });
    prev = indices;
  }
  for (const frame of out) frame.delay = cs(frame.end) - cs(frame.start);
  const gif = encodeGif({ width, height, palette, frames: out });
  return { gif, width, height, palette, quantizer, frames: out, shots: frames.length };
}

/** Decodes the GIF again and checks it against what was meant; measures the colour error and the seam. */
function verify(result, shots) {
  const { gif, width, height, palette, frames } = result;
  const decoded = decodeGif(gif);
  if (decoded.width !== width || decoded.height !== height) throw new Error("the GIF's size is wrong");
  if (decoded.loop !== 0) throw new Error("the GIF doesn't loop forever");
  if (decoded.frames.length !== frames.length) throw new Error(`the GIF has ${decoded.frames.length} frames, not ${frames.length}`);
  let pixelError = 0;
  let pixels = 0;
  let seenError = 0;
  let seenWorst = 0;
  let blocks = 0;
  frames.forEach((frame, k) => {
    const got = decoded.frames[k];
    if (got.delay !== frame.delay) throw new Error(`frame ${k}: delay ${got.delay}, not ${frame.delay}`);
    for (let i = 0; i < frame.indices.length; i++) {
      const c = palette[frame.indices[i]];
      const p = 4 * i;
      if (got.rgba[p] !== ((c >> 16) & 255) || got.rgba[p + 1] !== ((c >> 8) & 255) || got.rgba[p + 2] !== (c & 255)) {
        throw new Error(`frame ${k}: pixel ${i % width},${Math.floor(i / width)} decodes wrong`);
      }
    }
    // Colour error against the screenshot: per pixel (every 7th; dithering adds noise there on
    // purpose), and as seen, averaged over 4x4 blocks in linear light (every 5th frame).
    const src = frame.image.data;
    for (let i = k % 7; i < frame.indices.length; i += 7) {
      pixelError += colourDistance(rgbOf(src, 4 * i), palette[frame.indices[i]]);
      pixels++;
    }
    if (k % 5 !== 0) return;
    for (let by = 0; by + 4 <= height; by += 4) {
      for (let bx = 0; bx + 4 <= width; bx += 4) {
        const a = [0, 0, 0];
        const b = [0, 0, 0];
        for (let y = by; y < by + 4; y++) {
          for (let x = bx; x < bx + 4; x++) {
            const i = y * width + x;
            const c = palette[frame.indices[i]];
            for (let ch = 0; ch < 3; ch++) {
              a[ch] += LINEAR[src[4 * i + ch]];
              b[ch] += LINEAR[(c >> (16 - 8 * ch)) & 255];
            }
          }
        }
        const e = colourDistance(fromLinear(a, 16), fromLinear(b, 16));
        seenError += e;
        blocks++;
        if (e > seenWorst) seenWorst = e;
      }
    }
  });

  // The seam: the frame at the loop's end should look like its first.
  const first = decodePng(shots[0].png).data;
  const end = decodePng(shots[shots.length - 1].png).data;
  let seam = 0;
  const box = { x0: width, y0: height, x1: -1, y1: -1 };
  for (let i = 0; i < width * height; i++) {
    const p = 4 * i;
    if (first[p] === end[p] && first[p + 1] === end[p + 1] && first[p + 2] === end[p + 2]) continue;
    seam++;
    const x = i % width;
    const y = Math.floor(i / width);
    box.x0 = Math.min(box.x0, x);
    box.x1 = Math.max(box.x1, x);
    box.y0 = Math.min(box.y0, y);
    box.y1 = Math.max(box.y1, y);
  }
  return {
    decoded,
    pixelError: pixelError / pixels,
    seenError: seenError / blocks,
    seenWorst,
    seam: { pixels: seam, box: seam ? box : null },
  };
}

/** Saves the GIF's own frames at the scene's keyframe times as PNGs. */
function saveKeyframes(dir, result, decoded) {
  mkdirSync(dir, { recursive: true });
  const written = [];
  KEYFRAMES.forEach(({ t, name }, i) => {
    const k = result.frames.findLastIndex((frame) => frame.start <= t + 1e-6);
    const file = join(dir, `${String(i + 1).padStart(2, "0")}-${name}.png`);
    writeFileSync(file, encodePng({ width: result.width, height: result.height, data: decoded.frames[Math.max(0, k)].rgba }));
    written.push(file);
  });
  return written;
}

const opts = options(process.argv.slice(2));
const started = Date.now();
const { shots, log, places } = await record();
const recorded = Date.now();
if (opts.frames) {
  mkdirSync(opts.frames, { recursive: true });
  shots.forEach(({ png }, i) => writeFileSync(join(opts.frames, `${String(i).padStart(4, "0")}.png`), png));
}
const result = encode(shots);
const check = verify(result, shots);
mkdirSync(dirname(opts.out), { recursive: true });
writeFileSync(opts.out, result.gif);

const duration = result.frames.reduce((sum, frame) => sum + frame.delay, 0) / 100;
console.log(`scene: ${log.join(" | ")}`);
console.log(
  `wrote ${relative(process.cwd(), opts.out)}: ${result.width}x${result.height}, ${result.frames.length} frames ` +
    `(${shots.length - 1} recorded at ${SCENE.fps} fps), ${duration.toFixed(2)} s, ` +
    `${(result.frames.length / duration).toFixed(1)} frames/s on average, ` +
    `${result.gif.length} bytes (${(result.gif.length / 1048576).toFixed(2)} MB), ${result.palette.length} colours`,
);
console.log(
  `checked: decodes to the same pixels; colour error (OKLab x100, 1 = barely visible) per pixel ${check.pixelError.toFixed(2)}, ` +
    `as seen ${check.seenError.toFixed(2)} (worst ${check.seenWorst.toFixed(1)}); ` +
    `seam: ${check.seam.pixels} pixels differ${check.seam.box ? ` in ${JSON.stringify(check.seam.box)}` : ""}`,
);
// Everyone should end the loop exactly where and as they started it.
const [begin, end] = places;
for (const was of begin) {
  const now = end.find((p) => p.id === was.id);
  const moved = Math.hypot(now.x - was.x, now.y - was.y);
  if (moved > 0.001 || now.activity !== was.activity || now.surface !== was.surface) {
    console.warn(
      `seam: ${was.id} starts at ${was.x}, ${was.y} (${was.activity}, ${was.surface}) ` +
        `but ends at ${now.x}, ${now.y} (${now.activity}, ${now.surface})`,
    );
  }
}
if (opts.keyframes) {
  for (const file of saveKeyframes(opts.keyframes, result, check.decoded)) console.log(`keyframe ${file}`);
}
console.log(`took ${((recorded - started) / 1000).toFixed(1)} s to record, ${((Date.now() - recorded) / 1000).toFixed(1)} s to encode`);
