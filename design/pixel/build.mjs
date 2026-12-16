#!/usr/bin/env node
/*
 * Ponkotsu - "Pixel" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/pixel/ (format in docs/skins.md)
 * and design/pixel/preview.html. With --render it also screenshots
 * design/pixel/preview.png with headless Edge (or Chrome via BROWSER=<path>).
 * --ascii prints every pose as a character grid (one letter per palette colour).
 *
 *   node design/pixel/build.mjs [--render] [--ascii]
 *
 * A retro pixel-art duck. Every pose is drawn on one 32x32 grid and written as
 * <rect>s with shape-rendering="crispEdges", shown 96px tall on screen (3 screen
 * px per art pixel) so it stays sharp. skin.json sets "pixelArt": true, so the
 * engine keeps it sharp in motion too: no rotation or squash, whole-pixel
 * positions and no smoothing. The feet's lowest row is y=31, so the
 * floor line between the feet (the anchor) is [16, 32], and row 0 stays empty
 * as a margin. The eyes are part of the art: skin.json has no "eyes", so the
 * engine doesn't draw round pupils. No shadows or effects ("?", Zzz, sweat,
 * pain lines) are baked in.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'pixel');
const SKIN_FROM_PREVIEW = '../../skins/pixel'; // SKIN_DIR relative to preview.html

const W = 32, H = 32; // the pixel grid is the canvas (image px)
const ANCHOR = [16, 32];
const SCREEN_HEIGHT = 96; // on-screen height of the canvas (CSS px): 3 per art pixel
const FPS = { walk: 6, headache: 4 };

// One letter per colour; '.' is transparent.
const PAL = {
  o: '#3D2A0C', // outline
  y: '#FFD43B', // feathers
  h: '#FFF0A0', // feathers, lit / belly
  s: '#F0AE22', // feathers, shaded
  b: '#FF9A1F', // bill and feet
  l: '#FFC352', // bill, lit
  d: '#C85A06', // bill and feet, shaded
  k: '#2A1B0C', // eyes
  p: '#FF9E8F', // cheeks
  m: '#7A2E0E', // inside the bill
  i: '#D8F0FF', // ice bag, lit
  c: '#7CC4F4', // ice bag
  C: '#3D8BD0', // ice bag, shaded
  g: '#E3E8EE', // ice bag cap
  G: '#9AA6B4', // ice bag cap, shaded
};

// ---------------------------------------------------------------- pixel grid helpers
const blank = () => Array.from({ length: H }, () => Array(W).fill('.'));
const inGrid = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
// A shape symmetric about x=16, given as half-widths per row from row y0.
const spans = (y0, halfWidths, cx = 16) => (x, y) => {
  const hw = halfWidths[y - y0];
  return hw !== undefined && x >= cx - hw && x < cx + hw;
};
const shift = (f, dx, dy) => (x, y) => f(x - dx, y - dy);
const or = (...fs) => (x, y) => fs.some((f) => f(x, y));
const and = (...fs) => (x, y) => fs.every((f) => f(x, y));
const not = (f) => (x, y) => !f(x, y);
const mirror = (art) => art.map((row) => [...row].reverse().join(''));

// Fill a mask, then outline it: every empty pixel beside it (4-neighbours, so no corner pixels).
function paint(G, mask, fill) {
  const M = (x, y) => inGrid(x, y) && mask(x, y);
  const edits = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (M(x, y)) edits.push([x, y, typeof fill === 'function' ? fill(x, y) : fill]);
      else if (M(x - 1, y) || M(x + 1, y) || M(x, y - 1) || M(x, y + 1)) edits.push([x, y, 'o']);
    }
  }
  for (const [x, y, c] of edits) G[y][x] = c;
}

// Pixel art: '.' keeps what is there, any other letter is a colour.
function stamp(G, [x0, y0, art]) {
  art.forEach((row, j) => [...row].forEach((c, i) => {
    if (c !== '.' && inGrid(x0 + i, y0 + j)) G[y0 + j][x0 + i] = c;
  }));
}
// The same part on the other side of the duck.
const mirrored = ([x0, y0, art]) => [W - x0 - art[0].length, y0, mirror(art)];
const pair = (G, part) => { stamp(G, part); stamp(G, mirrored(part)); };
const moved = ([x0, y0, art], dx, dy) => [x0 + dx, y0 + dy, art];

// ---------------------------------------------------------------- the duck
// Standing: head rows 5-21 (18 wide), body rows 18-29 (20 wide), feet rows 28-31.
const HEAD = spans(5, [3, 5, 6, 7, 8, 8, 9, 9, 9, 9, 9, 8, 8, 7, 6, 5, 3]);
const BODY = spans(18, [7, 8, 9, 10, 10, 10, 10, 10, 10, 9, 8, 6]);
const BELLY = spans(22, [3, 5, 5, 6, 6, 5, 3]);

// Head and body share one outline. Light comes from the top left: a lit rim on the
// head's upper left, a shaded rim down the right side and along the bottom.
function duck(G, { head = HEAD, body = BODY, belly = BELLY, dy = 0 } = {}) {
  const all = or(head, body);
  const lit = and(head, not(shift(head, 1, 1)));
  const shaded = and(all, or(not(shift(all, -1, 0)), not(shift(all, -1, -1))));
  paint(G, all, (x, y) => {
    if (belly(x, y)) return 'h';
    if (lit(x, y) && y < 13 + dy && x < 16) return 'h';
    if (shaded(x, y) && ((body(x, y) && !head(x, y)) || x > 19)) return 's';
    return 'y';
  });
}

const TUFT = {
  idle: [15, 1, ['....oo', '...oho', '..ohyo', '.ohyo.']],
  tilted: [11, 1, ['oo....', 'oho...', 'ohyo..', '.ohyo.']], // confused: leans with the head tilt
  held: [15, 1, ['...oo.', '..oho.', '..ohyo', '.ohyo.']],
  sleep: [14, 3, ['.......', '..ooo..', '.ohyyo.', '.ohooyo', '.....o.']], // wilted over to one side
};

// Left-side parts as [x, y, art]; the right side is mirrored.
const WING = {
  rest: [3, 20, ['..oo.', '.oyyo', 'oyyso', 'oyyso', 'oyso.', '.oo..']],
  clutch: [4, 12, ['.oo...', 'oyyo..', 'oyyyo.', 'oyyyso', 'oyyyso', '.oyyso', '..oyo.', '...o..']], // pressed to the face
  up: [1, 7, ['.oo...', 'oyyo..', 'oyyyo.', '.oyyso', '.oysso', '..osso', '...oo.']],
  sleep: [3, 22, ['..oo.', '.oyyo', 'oyyso', 'oysso', '.ooo.']],
};
WING.swing = moved(WING.rest, -1, -2); // walking: flapped out on the side of the lifted foot
WING.scratch = moved(WING.clutch, 1, -3); // confused: (mirrored) tip on the side of the head

const FOOT = {
  stand: [8, 28, ['.oooo.', 'obbbbo', 'obbbbo', '.oooo.']],
  dangle: [9, 27, ['.ooo.', 'obbbo', 'obbbo', '.obo.', '..o..']], // hanging limp, toes down
  sit: [8, 28, ['.ooooo.', 'obbbbbo', 'obdbdbo', '.ooooo.']], // poking out in front, toes showing
};
FOOT.step = moved(FOOT.stand, -1, -2); // walking: lifted and stepping out

const EYE = {
  open: [11, 10, ['kk', 'kk', 'kk']],
  shut: [11, 12, ['kk']],
  squeeze: [10, 10, ['kk.', '..k', 'kk.']],
};
const SLEEPY_EYE = ['k..k', '.kk.'];
const CHEEK = [9, 14, ['pp']];
const BROW = [11, 8, ['oo']]; // raised in surprise

const BILL = {
  closed: ['..oooo..', '.ollllo.', 'obbbbbbo', '.oddddo.', '..oooo..'],
  open: ['..oooo..', '.ollllo.', 'obbbbbbo', 'ommmmmmo', '.oddddo.', '..oooo..'],
  gasp: ['..oooo..', '.ollllo.', 'obbbbbbo', '.ommmmo.', '.oddddo.', '..oooo..'],
};

function face(G, { eyes = 'open', bill = 'closed' } = {}) {
  pair(G, CHEEK);
  pair(G, EYE[eyes]);
  stamp(G, [12, 13, BILL[bill]]);
}

// The headache prop: a soft ice bag see-sawing on the head, its stopper at the right end.
// `cols` lists the bag's inside rows per column as [x, top, bottom]; `cap` is where the stopper goes.
const STOPPER = ['.oo.', 'oggo', 'Gggo', 'GGGo', 'ooo.']; // cap with a dark neck on its left
const ICE_BAG = [
  { // tipped up to the right
    cols: [[9, 5, 6], [10, 4, 7], [11, 3, 7], [12, 3, 7], [13, 2, 6], [14, 2, 6], [15, 1, 5], [16, 1, 4], [17, 2, 4], [18, 3, 4]],
    cap: [19, 1],
  },
  { // rocked back the other way
    cols: [[9, 4, 5], [10, 3, 5], [11, 2, 6], [12, 2, 6], [13, 2, 6], [14, 3, 7], [15, 3, 7], [16, 4, 7], [17, 4, 7], [18, 5, 6]],
    cap: [19, 3],
  },
];
function iceBag(G, { cols, cap }) {
  const rows = Object.fromEntries(cols.map(([x, top, bottom]) => [x, [top, bottom]]));
  const bag = (x, y) => rows[x] !== undefined && y >= rows[x][0] && y <= rows[x][1];
  const left = cols[0][0];
  // Shaded underside, and a short shine near the left end (an all-white top would read as a stripe).
  const shine = (x, y) => (y === rows[x][0] && x - left >= 1 && x - left <= 3) || (y === rows[x][0] + 1 && x - left === 1);
  paint(G, bag, (x, y) => (!bag(x, y + 1) ? 'C' : shine(x, y) ? 'i' : 'c'));
  stamp(G, [...cap, STOPPER]);
}

// ---------------------------------------------------------------- poses
function standing({ wings = ['rest', 'rest'], feet = ['stand', 'stand'], tuft = 'idle' } = {}) {
  const G = blank();
  duck(G);
  if (tuft) stamp(G, TUFT[tuft]);
  if (wings[0]) stamp(G, WING[wings[0]]);
  if (wings[1]) stamp(G, mirrored(WING[wings[1]]));
  stamp(G, FOOT[feet[0]]);
  stamp(G, mirrored(FOOT[feet[1]]));
  return G;
}

function idle(bill = 'closed', eyes = 'open') {
  const G = standing();
  face(G, { eyes, bill });
  return G;
}

// walk-1 lifts the image-left foot while the engine leans the duck right; walk-2 mirrors it.
function walk(side) {
  const G = standing({
    wings: side < 0 ? ['swing', 'rest'] : ['rest', 'swing'],
    feet: side < 0 ? ['step', 'stand'] : ['stand', 'step'],
  });
  face(G);
  return G;
}

// Head tilted (eyes, cheeks and tuft lean), bill hanging open, scratching its head.
function confused() {
  const G = standing({ wings: ['rest', null], tuft: 'tilted' });
  stamp(G, [9, 15, ['pp']]);
  stamp(G, [21, 13, ['pp']]);
  stamp(G, [11, 11, EYE.open[2]]);
  stamp(G, [19, 9, EYE.open[2]]);
  stamp(G, [12, 13, BILL.gasp]);
  stamp(G, mirrored(WING.scratch));
  return G;
}

// The wings press a pixel higher in frame 2 while the ice bag rocks the other way.
function headache(frame) {
  const G = standing({ wings: [null, null], tuft: null });
  face(G, { eyes: 'squeeze', bill: 'open' });
  pair(G, moved(WING.clutch, 0, frame === 2 ? -1 : 0));
  iceBag(G, ICE_BAG[frame - 1]);
  return G;
}

// Dangling from the top of its head: body hanging a little slimmer, wings flung up.
function held() {
  const G = blank();
  duck(G, { body: spans(18, [7, 8, 9, 9, 9, 9, 9, 9, 9, 8, 7, 5]), belly: spans(22, [3, 4, 5, 5, 5, 4, 2]) });
  stamp(G, TUFT.held);
  pair(G, WING.up);
  pair(G, FOOT.dangle);
  face(G, { bill: 'gasp' });
  pair(G, BROW);
  return G;
}

// Sitting, dozing: head drooped two pixels and tilted, eyes shut in sleepy curves.
function sleep() {
  const G = blank();
  duck(G, {
    head: shift(HEAD, 0, 2),
    body: spans(20, [8, 9, 10, 11, 11, 11, 11, 11, 10, 9, 7]),
    belly: spans(24, [4, 5, 6, 6, 6, 4]),
    dy: 2,
  });
  stamp(G, TUFT.sleep);
  pair(G, WING.sleep);
  pair(G, FOOT.sit);
  stamp(G, [9, 17, ['pp']]);
  stamp(G, [21, 16, ['pp']]);
  stamp(G, [10, 14, SLEEPY_EYE]);
  stamp(G, [18, 13, SLEEPY_EYE]);
  stamp(G, [12, 15, BILL.closed]);
  return G;
}

// Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'blank stare', draw: () => idle() },
  { name: 'blink', state: 'blink', note: 'eyes shut', draw: () => idle('closed', 'shut') },
  { name: 'walk-1', state: 'walk', note: 'waddle, left foot up', draw: () => walk(-1) },
  { name: 'walk-2', state: 'walk', note: 'waddle, right foot up', draw: () => walk(1) },
  { name: 'talk', state: 'talk', note: 'bill open', draw: () => idle('open') },
  { name: 'confused', state: 'confused', note: 'head tilted, scratching its head', draw: confused },
  { name: 'headache-1', state: 'headache', note: 'clutching its face, ice bag tipped up', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'wings press, ice bag rocked back', draw: () => headache(2) },
  { name: 'held', state: 'held', note: 'dangling while picked up', draw: held },
  { name: 'sleep', state: 'sleep', note: 'sitting, dozing', draw: sleep },
];

// ---------------------------------------------------------------- SVG writer
// One <rect> per run of same-coloured pixels (runs of equal width stacked in
// consecutive rows are merged), grouped by colour.
function svgDoc(G, title) {
  const rects = new Map();
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W;) {
      const c = G[y][x];
      if (c === '.') { x++; continue; }
      if (!PAL[c]) throw new Error(`${title}: unknown colour "${c}" at ${x},${y}`);
      let end = x;
      while (end + 1 < W && G[y][end + 1] === c) end++;
      const list = rects.get(c) ?? rects.set(c, []).get(c);
      const above = list.find((r) => r.x === x && r.w === end - x + 1 && r.y + r.h === y);
      if (above) above.h++;
      else list.push({ x, y, w: end - x + 1, h: 1 });
      x = end + 1;
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" shape-rendering="crispEdges">`,
    `  <!-- ${title} -->`,
    ...[...rects].flatMap(([c, list]) => [
      `  <g fill="${PAL[c]}">`,
      ...list.map((r) => `    <rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/>`),
      '  </g>',
    ]),
    '</svg>',
    '',
  ].join('\n');
}

// skin.json in the format of docs/skins.md (field order as in its example).
function skinJson() {
  const states = {};
  for (const p of POSES) (states[p.state] ??= []).push(`${p.name}.svg`);
  const fmt = (v) => JSON.stringify(v).replace(/,/g, ', ');
  return [
    '{',
    '  "name": "Pixel",',
    '  "author": "Ponkotsu",',
    `  "height": ${SCREEN_HEIGHT},`,
    `  "anchor": ${fmt(ANCHOR)},`,
    '  "facing": "front",',
    '  "shadow": true,',
    '  "pixelArt": true,',
    '  "states": {',
    Object.entries(states).map(([k, v]) => `    "${k}": ${fmt(v.length > 1 ? v : v[0])}`).join(',\n'),
    '  },',
    `  "fps": ${fmt(FPS).replace(/[{]/, '{ ').replace(/[}]$/, ' }').replace(/:/g, ': ')}`,
    '}',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- preview sheet
const PAGE = { w: 1316, h: 0 };

function previewHtml(grids) {
  const M = 32, GAP = 24, Z = 7, CELL = W * Z, k = SCREEN_HEIGHT / H;
  const parts = [];
  const put = (cls, x, y, html, style = '') =>
    parts.push(`<div class="${cls}" style="left:${x}px;top:${y}px;${style}">${html}</div>`);
  const img = (name, size, extra = '') => `<img src="${SKIN_FROM_PREVIEW}/${name}.svg" width="${size}" height="${size}" alt=""${extra}>`;
  const ground = `<line x1="0" x2="${W}" y1="${ANCHOR[1]}" y2="${ANCHOR[1]}" class="g"/>` +
    `<line x1="${ANCHOR[0]}" x2="${ANCHOR[0]}" y1="${ANCHOR[1] - 1.5}" y2="${ANCHOR[1] + 1}" class="g"/>`;
  const overlay = (svg) => `<svg viewBox="0 0 ${W} ${H}" width="${CELL}" height="${CELL}">${svg}</svg>`;
  const cell = (x, y, inner, label) => {
    put('cell', x, y, inner, `width:${CELL}px;height:${CELL}px`);
    put('label', x, y + CELL + 5, label, `width:${CELL}px`);
  };

  let y = 22;
  put('h1', M, y, 'Ponkotsu &middot; Pixel skin');
  put('sub', M, y + 38, `Every pose is one ${W}&times;${H} pixel grid drawn as crisp &lt;rect&gt;s, shown ${SCREEN_HEIGHT}px tall in the app ` +
    `(${k} screen px per art pixel). Red line = floor, tick = anchor [${ANCHOR.join(', ')}]. The eyes are part of the art (no engine pupils).`,
    `width:${PAGE.w - 2 * M}px`);
  y += 84;

  put('h2', M, y, `Poses at ${Z}&times; (one square = one art pixel)`);
  y += 26;
  const pitch = CELL + 46; // room for two-line labels
  POSES.forEach((p, i) => {
    const x = M + (i % 5) * (CELL + GAP), top = y + Math.floor(i / 5) * pitch;
    cell(x, top, img(p.name, CELL) + overlay(ground), `${p.name}.svg &middot; ${p.note}`);
  });
  y += Math.ceil(POSES.length / 5) * pitch + 4;

  put('h2', M, y, `Real size (${SCREEN_HEIGHT}px tall) on a light and a dark taskbar, with the engine's floor shadow`);
  y += 26;
  const desk = 112, bar = 32, step = 104;
  const shadowW = W * k * 0.7 * 0.85, shadowH = Math.max(4, shadowW * 0.16);
  for (const theme of ['light', 'dark']) {
    put(`strip ${theme}`, M, y, `<div class="bar" style="top:${desk}px;height:${bar}px"></div>`,
      `width:${PAGE.w - 2 * M}px;height:${desk + bar}px`);
    POSES.forEach((p, i) => {
      const left = M + 20 + i * step, floor = y + desk;
      put('shadow', left + ANCHOR[0] * k - shadowW / 2, floor - shadowH, '', `width:${shadowW}px;height:${shadowH}px`);
      put('', left, floor - ANCHOR[1] * k, img(p.name, SCREEN_HEIGHT));
    });
    y += desk + bar + 14;
  }
  y += 12;

  put('h2', M, y, 'Alignment checks (frames overlaid) and where the engine puts its effects');
  y += 26;
  const overlays = [
    ['idle + walk-1 + walk-2', ['idle', 'walk-1', 'walk-2'], 0.45],
    ['headache-1 + headache-2', ['headache-1', 'headache-2'], 0.5],
    ['idle + blink + talk', ['idle', 'blink', 'talk'], 0.45],
    ['all poses', POSES.map((p) => p.name), 0.17],
  ];
  overlays.forEach(([label, names, opacity], i) => {
    const x = M + i * (CELL + GAP);
    cell(x, y, names.map((name) => img(name, CELL, ` class="stack" style="opacity:${opacity}"`)).join('') + overlay(ground), label);
  });
  {
    // Engine metrics for a skin without eyes (src/engine/metrics.ts, view.ts), in art pixels.
    const head = [ANCHOR[0], H * 0.42], r = W * 0.28, grab = [ANCHOR[0], H * 0.17], top = Math.max(0, head[1] - H * 0.36);
    const marks = [
      [head[0] - r * 1.05, head[1] - r * 0.5, 'sweat'], [head[0] + r * 0.95, head[1] - r * 0.7, 'sweat'],
      [head[0] - r * 0.95, head[1] - r, 'throb'], [head[0] + r * 0.7, top + r * 0.5, 'Zzz'], [grab[0], grab[1], 'grab'],
    ];
    const svg = `<circle cx="${head[0]}" cy="${head[1]}" r="${r}" class="r"/>` +
      marks.map(([mx, my, name]) => `<circle cx="${mx}" cy="${my}" r="0.7" class="m"/><text x="${mx + 1}" y="${my - 0.8}" class="t">${name}</text>`).join('');
    const x = M + 4 * (CELL + GAP);
    cell(x, y, img('headache-1', CELL, ' class="stack" style="opacity:.55"') + overlay(ground + svg), 'engine effect anchors (on headache-1)');
  }
  y += CELL + 32 + 8;

  put('h2', M, y, 'Changed pixels between frames that play together (red = differs)');
  y += 26;
  const diffs = [['idle', 'blink'], ['idle', 'talk'], ['walk-1', 'walk-2'], ['headache-1', 'headache-2'], ['idle', 'walk-1']];
  diffs.forEach(([a, b], i) => {
    const x = M + i * (CELL + GAP);
    let rects = '';
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
      if (grids[a][py][px] !== grids[b][py][px]) rects += `<rect x="${px}" y="${py}" width="1" height="1" class="d"/>`;
    }
    cell(x, y, img(b, CELL, ' class="stack" style="opacity:.35"') + overlay(rects + ground), `${a} &rarr; ${b}`);
  });
  y += CELL + 32 + M - 8;
  PAGE.h = y;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ponkotsu - Pixel skin preview</title>
<!-- Generated by build.mjs. Open in a browser, or run "node build.mjs --render" to refresh preview.png. -->
<style>
  html, body { margin: 0; }
  body { position: relative; width: ${PAGE.w}px; height: ${PAGE.h}px; background: #F4F1EA; color: #2B2620; font-family: "Segoe UI", system-ui, sans-serif; }
  body > div { position: absolute; }
  img, svg { display: block; }
  .h1 { font-size: 26px; font-weight: 700; letter-spacing: -.01em; }
  .h2 { font-size: 15px; font-weight: 600; color: #4A4238; }
  .sub { font-size: 13px; line-height: 1.45; color: #6B6257; }
  .label { font-size: 12px; text-align: center; color: #7A7064; }
  .cell { background: #fff; outline: 1px dashed #D9D2C7;
    background-image: linear-gradient(#0000000d 1px, transparent 1px), linear-gradient(90deg, #0000000d 1px, transparent 1px);
    background-size: ${Z}px ${Z}px; }
  .cell img, .cell svg { position: absolute; left: 0; top: 0; overflow: visible; }
  .g { stroke: #E0533D; stroke-width: ${1 / Z}; }
  .r { fill: none; stroke: #2E7FC0; stroke-width: ${1 / Z}; stroke-dasharray: .3 .3; }
  .m { fill: #2E7FC0; }
  .t { font: 600 1.6px "Segoe UI", sans-serif; fill: #2E7FC0; }
  .d { fill: #E0533D; opacity: .8; }
  .strip { border-radius: 10px; overflow: hidden; }
  .strip .bar { position: absolute; left: 0; right: 0; }
  .strip.light { background: linear-gradient(#DCE9F5, #C6DBEF); }
  .strip.light .bar { background: #EEF0F3; box-shadow: inset 0 1px #D2D7DE; }
  .strip.dark { background: linear-gradient(#2E3D52, #1D2938); }
  .strip.dark .bar { background: #1C1C1C; box-shadow: inset 0 1px #3A3A3A; }
  .shadow { border-radius: 50%; background: radial-gradient(closest-side, rgba(40, 25, 0, .3), rgba(40, 25, 0, 0)); }
</style>
</head>
<body>
${parts.join('\n')}
</body>
</html>
`;
}

// ---------------------------------------------------------------- render (headless Edge/Chrome)
const BROWSER = process.env.BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Headless Edge sometimes writes the screenshot and then never exits, so wait for the
// file to settle and stop the browser ourselves. The profile is per run and deleted after.
async function screenshot(html, png, width, height) {
  const profile = join(tmpdir(), `ponkotsu-render-pixel-${process.pid}`);
  if (existsSync(png)) rmSync(png);
  const browser = spawn(BROWSER, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run',
    `--user-data-dir=${profile}`, `--screenshot=${png}`, `--window-size=${width},${height}`, pathToFileURL(html).href,
  ], { stdio: 'ignore' });
  let size = -1;
  for (let i = 0; i < 240 && browser.exitCode === null; i++) {
    await sleepMs(250);
    if (existsSync(png) && statSync(png).size > 0) {
      if (statSync(png).size === size) break;
      size = statSync(png).size;
    }
  }
  if (browser.exitCode === null) browser.kill();
  for (let i = 0; i < 40; i++) {
    try { rmSync(profile, { recursive: true, force: true }); break; } catch { await sleepMs(250); }
  }
  if (!existsSync(png)) throw new Error(`could not render ${png}`);
  console.log('wrote', png);
}

// ---------------------------------------------------------------- main
const write = (file, text) => { writeFileSync(file, text); console.log('wrote', file); };

async function main() {
  mkdirSync(SKIN_DIR, { recursive: true });
  const grids = {};
  for (const p of POSES) {
    grids[p.name] = p.draw();
    write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(grids[p.name], `Ponkotsu - Pixel skin - ${p.name}: ${p.note}`));
  }
  write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
  write(join(HERE, 'preview.html'), previewHtml(grids));
  if (process.argv.includes('--ascii')) {
    for (const p of POSES) console.log(`\n${p.name}\n${grids[p.name].map((row) => row.join('')).join('\n')}`);
  }
  if (process.argv.includes('--render')) await screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
}

await main();
