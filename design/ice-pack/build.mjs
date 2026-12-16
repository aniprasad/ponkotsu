#!/usr/bin/env node
/*
 * Ponkotsu - "Ice Pack" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/ice-pack/ (the bundled default
 * skin, format in docs/skins.md), the icon SVGs into design/icon/ and
 * design/ice-pack/preview.html. With --render it also exports the icon PNGs and
 * design/ice-pack/preview.png using headless Edge (or Chrome via BROWSER=<path>).
 *
 *   node design/ice-pack/build.mjs [--render]
 *
 * After changing the icons, refresh the app's copies:
 *   npm run tauri icon design/icon/icon-1024.png      (src-tauri/icons/*)
 *   copy design/icon/tray-64.png to src-tauri/icons/tray.png (64x64, compiled in)
 *
 * Every pose shares one 220x240 canvas with the feet resting on y=228
 * (anchor [110, 228]). Pupils are left out of idle/walk/talk/confused: the
 * engine draws them at eyes.positions so they can follow the cursor.
 * No shadows or effects ("?", Zzz, sweat, pain lines) are baked in.
 */
import { writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'ice-pack');
const SKIN_FROM_PREVIEW = '../../skins/ice-pack'; // SKIN_DIR relative to preview.html
const ICON_DIR = join(HERE, '..', 'icon');

const W = 220, H = 240;
const ANCHOR = [110, 228];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 6, EYE_RANGE = 5; // engine-drawn pupils (image px): skin.json "eyes"

const C = {
  ink: '#33240F',
  yellow: '#FFD84D', yellowLine: '#D39500', belly: '#FFEFAE', cheek: '#FFAE9E',
  orange: '#FFA22E', orangeDark: '#E2780A', orangeLine: '#BD6200', mouth: '#8A3B12',
  ice: '#8FD0F8', iceLine: '#2E7FC0', cap: '#C9D2DB', capLine: '#6B7785',
};

// ---------------------------------------------------------------- SVG writer
const n = (v) => String(Math.round(v * 100) / 100);
const indent = (lines, depth = 1) => lines.map((l) => '  '.repeat(depth) + l);
const attrs = (o = {}) =>
  Object.entries(o).map(([k, v]) => ` ${k}="${typeof v === 'number' ? n(v) : v}"`).join('');
const E = (cx, cy, rx, ry, a) =>
  `<ellipse ${cx || cy ? `cx="${n(cx)}" cy="${n(cy)}" ` : ''}rx="${n(rx)}" ry="${n(ry)}"${attrs(a)}/>`;
const O = (cx, cy, r, a) => `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}"${attrs(a)}/>`;
const R = (x, y, w, h, rx, a) =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(rx)}"${attrs(a)}/>`;
const at = (x, y, deg = 0) => `translate(${n(x)} ${n(y)})` + (deg ? ` rotate(${n(deg)})` : '');
const stroke = (d, color, width, extra) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"${attrs(extra)}/>`;
const group = (transform, lines) => [`<g transform="${transform}">`, ...indent(lines), '</g>'];

// Thick stroke underneath + fill on top = one clean outline around the union of the shapes.
function outlined(note, shapes, fill, line, w) {
  return [
    `<!-- ${note} -->`,
    `<g fill="${line}" stroke="${line}" stroke-width="${n(w * 2)}" stroke-linejoin="round">`,
    ...indent(shapes),
    '</g>',
    `<g fill="${fill}">`,
    ...indent(shapes),
    '</g>',
  ];
}

function svgDoc(title, lines, { width = W, height = H, viewBox = `0 0 ${W} ${H}` } = {}) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">`,
    `  <!-- ${title} -->`,
    ...indent(lines),
    '</svg>',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- body parts
// Coordinates are for the standing pose (head centre 110,106; feet on y=228).

// Rotated foot ellipse whose outline bottom sits exactly on the ground line.
function groundFoot(x, rx, ry, deg = 0) {
  const a = (deg * Math.PI) / 180;
  const half = Math.sqrt((rx * Math.sin(a)) ** 2 + (ry * Math.cos(a)) ** 2);
  return E(0, 0, rx, ry, { transform: at(x, ANCHOR[1] - 3 - half, deg) });
}
const feet = (shapes, note = 'feet') => outlined(note, shapes, C.orange, C.orangeLine, 3);
const STAND_FEET = [E(86, 216, 20, 9), E(134, 216, 20, 9)];

const wing = ([x, y, deg, rx = 14, ry = 30]) => E(0, 0, rx, ry, { transform: at(x, y, deg) });
const wings = (note, list) => outlined(note, list.map(wing), C.yellow, C.yellowLine, 4);
const IDLE_WINGS = [[50, 166, 22], [170, 166, -22]];

function bodyHead({ body = [110, 166, 64, 50], head = [110, 106, 62], bodyT, headT } = {}) {
  const shapes = [E(...body, bodyT && { transform: bodyT }), O(...head, headT && { transform: headT })];
  return outlined('body + head', shapes, C.yellow, C.yellowLine, 4);
}
const belly = ([cx, cy, rx, ry] = [110, 180, 40, 27], transform) =>
  ['<!-- belly -->', E(cx, cy, rx, ry, { fill: C.belly, ...(transform && { transform }) })];

const cheeks = (y = 124) => [
  '<!-- cheeks -->',
  `<g fill="${C.cheek}" opacity=".7">`,
  ...indent([E(74, y, 10, 6), E(146, y, 10, 6)]),
  '</g>',
];

const brows = (d, note = 'brows') => [`<!-- ${note} -->`, stroke(d, C.ink, 3.5)];
const dotEyes = (pts, r = 6, note = 'eyes') =>
  [`<!-- ${note} -->`, `<g fill="${C.ink}">`, ...indent(pts.map(([x, y]) => O(x, y, r))), '</g>'];

// Bill: whatever shows under the upper bill first, then the bill and its nostrils.
// It sits low enough that pupils pushed toward it by the full EYE_RANGE don't touch it.
function bill({ x = 110, y = 124, mouth = 'closed' } = {}) {
  const [note, shape, fill] = {
    closed: ['lower bill', E(x, y + 8, 11, 5), C.orangeDark],
    talk: ['open bill', E(x, y + 10, 12, 8), C.mouth],
    wince: ['wincing open bill', E(x, y + 12, 13, 9), C.mouth],
    gasp: ['gasping open bill', E(x, y + 11, 9, 8.5), C.mouth],
  }[mouth];
  return [
    ...outlined(note, [shape], fill, C.orangeLine, 2.5),
    ...outlined('bill', [E(x, y, 23, 10)], C.orange, C.orangeLine, 3),
    '<!-- nostrils -->',
    `<g fill="${C.orangeLine}">`,
    ...indent([O(x - 6, y - 3, 1.6), O(x + 6, y - 3, 1.6)]),
    '</g>',
  ];
}

function icePack(x = 116, y = 46, deg = -14) {
  return [
    '<!-- ice pack -->',
    ...group(at(x, y, deg), [
      ...outlined('bag', [E(0, 0, 38, 15)], C.ice, C.iceLine, 3.5),
      stroke('M-27 -2 Q-9 7 9 -1 M-14 7 Q4 12 24 4', C.iceLine, 2, { opacity: '.5' }),
      ...outlined('cap', [R(-10, -25, 20, 13, 3)], C.cap, C.capLine, 2.5),
    ]),
  ];
}

// ---------------------------------------------------------------- poses
const EYES = [[87, 102], [133, 102]]; // pupil centres on the standing head
// Brows sit 17px above the eye centres so pupils pushed up by the full EYE_RANGE still clear them.
const CALM_BROWS = 'M79 85 L96 85 M124 85 L141 85';

// Confused: the head and everything on it tilts around the neck.
const TILT = { deg: -10, cx: 110, cy: 160 };
const TILT_T = `rotate(${TILT.deg} ${TILT.cx} ${TILT.cy})`;
function tilted([x, y]) {
  const a = (TILT.deg * Math.PI) / 180, dx = x - TILT.cx, dy = y - TILT.cy;
  return [TILT.cx + dx * Math.cos(a) - dy * Math.sin(a), TILT.cy + dx * Math.sin(a) + dy * Math.cos(a)]
    .map((v) => Math.round(v * 10) / 10);
}

const standing = (wingList = IDLE_WINGS) =>
  [...feet(STAND_FEET), ...wings('wings', wingList), ...bodyHead(), ...belly()];
const idleFace = (mouth = 'closed') => [...cheeks(), ...brows(CALM_BROWS), ...bill({ mouth }), ...icePack()];

function blink() {
  return [
    ...standing(),
    ...cheeks(),
    ...brows(CALM_BROWS),
    '<!-- eyes closed -->',
    stroke('M80 102 Q87 104.5 94 102 M126 102 Q133 104.5 140 102', C.ink, 4),
    ...bill(),
    ...icePack(),
  ];
}

// Front-facing waddle. Head and eyes stay put; the body rocks over the planted foot
// while the other foot steps out and up and that side's wing swings out.
function walk(side) { // -1: image-left foot lifted, +1: image-right foot lifted
  const s = side;
  const rock = `rotate(${4 * s} 110 112)`;
  const lifted = E(0, 0, 19, 8.5, { transform: at(110 + 40 * s, 208, -12 * s) });
  const planted = E(110 - 24 * s, 216, 20, 9);
  const swingOut = [110 + 64 * s, 162, -38 * s];
  const tuckIn = [110 - 59 * s, 168, 16 * s];
  return [
    ...feet(s < 0 ? [lifted, planted] : [planted, lifted]),
    ...wings('wings', s < 0 ? [swingOut, tuckIn] : [tuckIn, swingOut]),
    ...bodyHead({ bodyT: rock }),
    ...belly(undefined, rock),
    ...idleFace(),
  ];
}

function confused() {
  return [
    ...feet(STAND_FEET),
    ...wings('wings (right one scratching the back of its head)', [[50, 166, 22], [166, 104, -25]]),
    ...bodyHead({ headT: TILT_T }),
    ...belly(),
    `<!-- head tilted ${-TILT.deg}deg around the neck; everything on it turns with it -->`,
    ...group(TILT_T, [
      ...cheeks(),
      ...brows('M78 85 L96 86 M124 81 Q133 74 143 80', 'brows (one raised)'),
      ...bill(),
      ...icePack(),
    ]),
  ];
}

function headache(frame) {
  const pack = frame === 1 ? [116, 46, -14] : [112, 43, -3];
  const clutch = frame === 1
    ? [[54, 112, 14, 15, 31], [166, 112, -14, 15, 31]]
    : [[56, 110, 19, 15, 31], [164, 110, -19, 15, 31]];
  return [
    ...feet(STAND_FEET),
    ...bodyHead(),
    ...belly(),
    ...cheeks(),
    '<!-- eyes squeezed shut -->',
    stroke('M79 95 L94 103 L79 111 M141 95 L126 103 L141 111', C.ink, 5),
    ...bill({ mouth: 'wince' }),
    ...icePack(...pack),
    ...wings('wings clutching the head', clutch),
  ];
}

function held() {
  return [
    ...feet([groundFoot(92, 10.5, 16, 12), groundFoot(128, 10.5, 16, -12)], 'feet (dangling)'),
    ...wings('wings thrown up', [[38, 118, -32], [182, 118, 32]]),
    ...bodyHead({ body: [110, 154, 60, 48], head: [110, 96, 62] }),
    ...belly([110, 167, 38, 26]),
    ...cheeks(114),
    ...brows('M77 75 Q87 68 97 74 M123 74 Q133 68 143 75', 'brows (raised)'),
    ...dotEyes([[87, 92], [133, 92]], 6.5, 'eyes (wide open)'),
    ...bill({ y: 114, mouth: 'gasp' }),
    ...icePack(118, 36, -24),
  ];
}

function sleep() {
  return [
    ...wings('wings (drooping)', [[44, 184, 42], [176, 184, -42]]),
    ...bodyHead({ body: [110, 174, 68, 45], head: [110, 116, 62] }),
    ...belly([110, 187, 43, 26]),
    ...feet([groundFoot(80, 18, 8.5, -14), groundFoot(140, 18, 8.5, 14)], 'feet (sitting, poking out in front)'),
    ...cheeks(134),
    ...brows('M79 95 L96 95 M124 95 L141 95', 'brows (relaxed)'),
    '<!-- eyes closed -->',
    stroke('M79 112 Q87 118 95 112 M125 112 Q133 118 141 112', C.ink, 4),
    ...bill({ y: 134 }),
    ...icePack(93, 68, -34),
  ];
}

// `pupils`: where the engine draws pupils for that state (omitted from the image).
// Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'calm blank stare, pupils drawn by the engine', draw: () => [...standing(), ...idleFace()], pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: blink },
  { name: 'walk-1', state: 'walk', note: 'waddle, left foot up, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'waddle, right foot up, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'bill open, pupils drawn by the engine', draw: () => [...standing(), ...idleFace('talk')], pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilt and one raised brow, pupils drawn by the engine', draw: confused, pupils: EYES.map(tilted) },
  { name: 'headache-1', state: 'headache', note: 'clutching its head', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'clutching its head, ice pack jiggled', draw: () => headache(2) },
  { name: 'held', state: 'held', note: 'dangling while picked up, surprised', draw: held },
  { name: 'sleep', state: 'sleep', note: 'slumped asleep, ice pack slipped', draw: sleep },
];

// skin.json in the format of docs/skins.md (field order as in its example).
function skinJson() {
  const states = {}, positions = {};
  for (const p of POSES) {
    (states[p.state] ??= []).push(`${p.name}.svg`);
    if (p.pupils) positions[p.state] = p.pupils;
  }
  const fmt = (v) => JSON.stringify(v).replace(/,/g, ', ');
  return [
    '{',
    '  "name": "Ice Pack",',
    '  "author": "Ponkotsu",',
    `  "height": ${SCREEN_HEIGHT},`,
    `  "anchor": ${fmt(ANCHOR)},`,
    '  "facing": "front",',
    '  "shadow": true,',
    '  "states": {',
    Object.entries(states).map(([k, v]) => `    "${k}": ${fmt(v.length > 1 ? v : v[0])}`).join(',\n'),
    '  },',
    '  "fps": { "walk": 6, "headache": 4 },',
    '  "eyes": {',
    `    "color": "${C.ink}",`,
    `    "radius": ${EYE_RADIUS},`,
    `    "range": ${EYE_RANGE},`,
    '    "positions": {',
    Object.entries(positions).map(([k, v]) => `      "${k}": ${fmt(v)}`).join(',\n'),
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- icons
// App icon: the duck's head + ice pack in the skin's own coordinates, cropped to a
// square. No brows and slightly bigger eyes so the face stays friendly and readable at 16-32px.
function appIcon() {
  return svgDoc('Ponkotsu app icon: the Ice Pack duck', [
    ...outlined('head', [O(110, 106, 62)], C.yellow, C.yellowLine, 4.5),
    ...cheeks(),
    ...dotEyes([[88, 102], [132, 102]], 7.5),
    ...bill({ y: 122 }),
    ...icePack(116, 52, -14),
  ], { width: 1024, height: 1024, viewBox: '28 15.5 164 164' });
}

// Tray icon: simplified for 16-32px, darker head outline so it holds up on light
// taskbars while the yellow face carries it on dark ones.
function trayIcon() {
  return svgDoc('Ponkotsu tray icon: simplified Ice Pack duck for 16-32px', [
    ...outlined('head', [O(16, 18.7, 11.6)], C.yellow, '#A86C00', 1.3),
    '<!-- cheeks -->',
    `<g fill="${C.cheek}">`,
    ...indent([E(9.4, 21.7, 2, 1.3), E(22.6, 21.7, 2, 1.3)]),
    '</g>',
    ...dotEyes([[12, 18.2], [20, 18.2]], 1.75),
    ...outlined('bill', [E(16, 22.6, 4.4, 2.1)], C.orange, C.orangeLine, 0.8),
    '<!-- ice pack -->',
    ...group(at(17, 7.9, -14), [
      ...outlined('bag', [E(0, 0, 8.4, 3.4)], C.ice, C.iceLine, 1.1),
      ...outlined('cap', [R(-2.1, -5.7, 4.2, 2.8, 0.7)], C.cap, C.capLine, 0.8),
    ]),
  ], { width: 32, height: 32, viewBox: '0 0 32 32' });
}

// ---------------------------------------------------------------- preview sheet
const PAGE = { w: 1260, h: 0 };

function previewHtml() {
  const M = 32, GAP = 24, k = SCREEN_HEIGHT / H;
  const parts = [];
  const put = (cls, x, y, html, style = '') =>
    parts.push(`<div class="${cls}" style="left:${n(x)}px;top:${n(y)}px;${style}">${html}</div>`);
  const pupils = (pts, [dx, dy] = [0, 0], opacity = 1) => (pts || [])
    .map(([x, y]) => `<circle cx="${n(x + dx)}" cy="${n(y + dy)}" r="${EYE_RADIUS}" fill="${C.ink}" opacity="${opacity}"/>`).join('');
  const sprite = (p, x, y, scale = 1, { extra = '', look = [0, 0], opacity = 1 } = {}) =>
    put('sprite', x, y, `<img src="${SKIN_FROM_PREVIEW}/${p.name}.svg" alt=""><svg viewBox="0 0 ${W} ${H}">${extra}${pupils(p.pupils, look)}</svg>`,
      `width:${n(W * scale)}px;height:${n(H * scale)}px;opacity:${opacity}`);
  const ground = `<line x1="0" x2="${W}" y1="${ANCHOR[1]}" y2="${ANCHOR[1]}" class="g"/>` +
    `<line x1="${ANCHOR[0]}" x2="${ANCHOR[0]}" y1="${ANCHOR[1] - 8}" y2="${ANCHOR[1] + 8}" class="g"/>`;
  const rings = (pts) => (pts || []).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${EYE_RADIUS + EYE_RANGE}" class="r"/>`).join('');
  const pose = Object.fromEntries(POSES.map((p) => [p.name, p]));

  let y = 22;
  put('h1', M, y, 'Ponkotsu &middot; Ice Pack skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine will draw them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}).`,
    `width:${PAGE.w - 2 * M}px`);
  y += 84;

  put('h2', M, y, 'Poses at full size');
  y += 26;
  POSES.forEach((p, i) => {
    const x = M + (i % 5) * (W + GAP), top = y + Math.floor(i / 5) * (H + 34);
    put('cell', x, top, '', `width:${W}px;height:${H}px`);
    sprite(p, x, top, 1, { extra: ground + rings(p.pupils) });
    put('label', x, top + H + 6, `${p.name}.svg${p.pupils ? ' &middot; pupils by engine' : ''}`, `width:${W}px`);
  });
  y += 2 * (H + 34) + 8;

  put('h2', M, y, `Real size (${SCREEN_HEIGHT}px tall) on a light and a dark taskbar &middot; same order, plus idle looking left / up / right (full range)`);
  y += 26;
  const desk = 100, bar = 32;
  for (const theme of ['light', 'dark']) {
    put(`strip ${theme}`, M, y, `<div class="bar" style="top:${desk}px;height:${bar}px"></div>`,
      `width:${PAGE.w - 2 * M}px;height:${desk + bar}px`);
    const looks = [[-EYE_RANGE, 0], [0, -EYE_RANGE], [EYE_RANGE, 0]];
    const list = [...POSES.map((p) => [p, [0, 0]]), ...looks.map((look) => [pose.idle, look])];
    list.forEach(([p, look], i) => sprite(p, M + 16 + i * 91, y + desk - ANCHOR[1] * k, k, { look }));
    y += desk + bar + 14;
  }
  y += 12;

  put('h2', M, y, 'Alignment checks (frames overlaid)');
  y += 26;
  const overlays = [
    ['idle + walk-1 + walk-2', ['idle', 'walk-1', 'walk-2'], 0.45],
    ['headache-1 + headache-2', ['headache-1', 'headache-2'], 0.5],
    ['idle + blink + talk', ['idle', 'blink', 'talk'], 0.45],
    ['all poses', POSES.map((p) => p.name), 0.16],
  ];
  overlays.forEach(([label, names, opacity], i) => {
    const x = M + i * (W + GAP);
    put('cell', x, y, '', `width:${W}px;height:${H}px`);
    names.forEach((name) => sprite(pose[name], x, y, 1, { opacity }));
    put('sprite', x, y, `<svg viewBox="0 0 ${W} ${H}">${ground}</svg>`, `width:${W}px;height:${H}px`);
    put('label', x, y + H + 6, label, `width:${W}px`);
  });
  {
    const x = M + 4 * (W + GAP), idle = pose.idle;
    const ghosts = Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)])
      .map(([cx, cy]) => pupils(idle.pupils, [cx * EYE_RANGE, cy * EYE_RANGE], 0.3)).join('');
    put('cell', x, y, '', `width:${W}px;height:${H}px`);
    put('sprite', x, y, `<img src="${SKIN_FROM_PREVIEW}/idle.svg" alt=""><svg viewBox="0 0 ${W} ${H}">${ghosts}${pupils(idle.pupils)}</svg>`,
      `width:${W}px;height:${H}px`);
    put('label', x, y + H + 6, `idle: pupil travel (range ${EYE_RANGE})`, `width:${W}px`);
  }
  y += H + 34 + 8;

  put('h2', M, y, 'App icon (icon.svg) and tray icon (tray-64.png, tray-32.png, tray-32.png shown at 16px)');
  y += 26;
  const panelW = (PAGE.w - 2 * M - GAP) / 2, panelH = 312;
  ['light', 'dark'].forEach((theme, i) => {
    const x = M + i * (panelW + GAP);
    put(`panel ${theme}`, x, y, '', `width:${panelW}px;height:${panelH}px`);
    put('', x + 22, y + 22, '<img src="../icon/icon.svg" width="256" height="256" alt="">');
    put(`label ${theme}`, x + 22, y + 284, 'app icon 256px', 'width:256px');
    const row = (top, items) => {
      let cx = x + 314;
      for (const [src, s, label] of items) {
        put('', cx, top + 64 - s, `<img src="${src}" width="${s}" height="${s}" alt="">`);
        put(`label ${theme}`, cx + s / 2 - 36, top + 72, label, 'width:72px');
        cx += Math.max(s, 40) + 34;
      }
    };
    row(y + 40, [['../icon/icon.svg', 64, '64px'], ['../icon/icon.svg', 32, '32px'], ['../icon/icon.svg', 16, '16px']]);
    row(y + 176, [['../icon/tray-64.png', 64, 'tray 64'], ['../icon/tray-32.png', 32, 'tray 32'], ['../icon/tray-32.png', 16, 'tray @16']]);
  });
  y += panelH + M;
  PAGE.h = Math.ceil(y);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ponkotsu - Ice Pack skin preview</title>
<!-- Generated by build.mjs. Open in a browser, or run "node build.mjs --render" to refresh preview.png. -->
<style>
  html, body { margin: 0; }
  body { position: relative; width: ${PAGE.w}px; height: ${PAGE.h}px; background: #F4F1EA; color: #2B2620; font-family: "Segoe UI", system-ui, sans-serif; }
  body > div { position: absolute; }
  img { display: block; }
  .h1 { font-size: 26px; font-weight: 700; letter-spacing: -.01em; }
  .h2 { font-size: 15px; font-weight: 600; color: #4A4238; }
  .sub { font-size: 13px; line-height: 1.45; color: #6B6257; }
  .label { font-size: 12px; text-align: center; color: #7A7064; }
  .label.dark { color: #B8B0A6; }
  .cell { background: #fff; outline: 1px dashed #D9D2C7; }
  .sprite img, .sprite svg { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible; }
  .g { stroke: #E0533D; stroke-width: 1; }
  .r { fill: none; stroke: #2E7FC0; stroke-width: 1; stroke-dasharray: 2 2; }
  .strip { border-radius: 10px; overflow: hidden; }
  .strip .bar { position: absolute; left: 0; right: 0; }
  .strip.light { background: linear-gradient(#DCE9F5, #C6DBEF); }
  .strip.light .bar { background: #EEF0F3; box-shadow: inset 0 1px #D2D7DE; }
  .strip.dark { background: linear-gradient(#2E3D52, #1D2938); }
  .strip.dark .bar { background: #1C1C1C; box-shadow: inset 0 1px #3A3A3A; }
  .panel { border-radius: 12px; }
  .panel.light { background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, .08); }
  .panel.dark { background: #202020; }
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
const browse = (args) => execFileSync(BROWSER, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
  `--user-data-dir=${join(tmpdir(), 'ponkotsu-render-profile')}`, ...args,
], { encoding: 'utf8', maxBuffer: 256 << 20, timeout: 120000 });

// Rasterise SVGs at exact sizes by drawing them onto canvases in the page and reading the
// PNGs back through --dump-dom (screenshots with a tiny --window-size hang headless Edge).
function exportPngs(jobs) {
  const html = join(tmpdir(), 'ponkotsu-export.html');
  const imgs = jobs.map(({ svg, size }, i) => {
    const text = readFileSync(svg, 'utf8').replace(/width="[\d.]+" height="[\d.]+"/, `width="${size}" height="${size}"`);
    return `<img id="i${i}" src="data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}">`;
  });
  writeFileSync(html, `<!doctype html><html><body>${imgs.join('')}<script>
addEventListener('load', () => ${JSON.stringify(jobs.map((j) => j.size))}.forEach((size, i) => {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  c.getContext('2d').drawImage(document.getElementById('i' + i), 0, 0, size, size);
  const pre = document.createElement('pre');
  pre.id = 'o' + i;
  pre.textContent = c.toDataURL('image/png');
  document.body.append(pre);
}));
</script></body></html>`);
  const dom = browse(['--virtual-time-budget=5000', '--dump-dom', pathToFileURL(html).href]);
  rmSync(html);
  jobs.forEach(({ png }, i) => {
    const m = dom.match(new RegExp(`id="o${i}">data:image/png;base64,([A-Za-z0-9+/=]+)<`));
    if (!m) throw new Error(`could not export ${png}`);
    writeFileSync(png, Buffer.from(m[1], 'base64'));
    console.log('wrote', png);
  });
}

function screenshot(html, png, width, height) {
  if (existsSync(png)) rmSync(png);
  browse([`--screenshot=${png}`, `--window-size=${width},${height}`, pathToFileURL(html).href]);
  if (!existsSync(png)) throw new Error(`could not render ${png}`);
  console.log('wrote', png);
}

// ---------------------------------------------------------------- main
const write = (file, text) => { writeFileSync(file, text); console.log('wrote', file); };
mkdirSync(SKIN_DIR, { recursive: true });
mkdirSync(ICON_DIR, { recursive: true });
for (const p of POSES) {
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Ice Pack skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(ICON_DIR, 'icon.svg'), appIcon());
write(join(ICON_DIR, 'tray.svg'), trayIcon());
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) {
  exportPngs([
    { svg: join(ICON_DIR, 'icon.svg'), png: join(ICON_DIR, 'icon-1024.png'), size: 1024 },
    { svg: join(ICON_DIR, 'tray.svg'), png: join(ICON_DIR, 'tray-32.png'), size: 32 },
    { svg: join(ICON_DIR, 'tray.svg'), png: join(ICON_DIR, 'tray-64.png'), size: 64 },
  ]);
  screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
}
