#!/usr/bin/env node
/*
 * Ponkotsu - "Mallard" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/mallard/ (format in docs/skins.md)
 * and design/mallard/preview.html. With --render it also exports
 * design/mallard/preview.png using headless Edge (or Chrome via BROWSER=<path>).
 *
 *   node design/mallard/build.mjs [--render]
 *
 * A round, front-facing mallard drake: glossy green head, white neck ring,
 * chestnut chest, grey-brown body and wings (with the blue wing patch), yellow
 * bill and orange webbed feet. Its headache prop is a cross of sticking
 * plasters on its crown; one end peels up and flaps in the headache frames.
 *
 * Every pose shares one 220x240 canvas with the feet resting on y=228
 * (anchor [110, 228]), the same frame as the Ice Pack duck, so the engine's
 * effects (sweat, pain lines, Zzz, bubbles) land in the same places.
 * Pupils are left out of idle/walk/talk/confused: the engine draws them at
 * eyes.positions so they can follow the cursor. No shadows or effects are baked in.
 */
import { writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'mallard');
const SKIN_FROM_PREVIEW = '../../skins/mallard'; // SKIN_DIR relative to preview.html
const FAMILY_DIR = join(HERE, '..', '..', 'skins', 'ice-pack'); // shown next to it in the preview, read-only
const FAMILY_FROM_PREVIEW = '../../skins/ice-pack';

const W = 220, H = 240;
const ANCHOR = [110, 228];
const GROUND = ANCHOR[1];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 6, EYE_RANGE = 5; // engine-drawn pupils (image px): skin.json "eyes"

const C = {
  ink: '#1D150C', // pupils, closed eyes
  brow: '#173B26',
  green: '#3AA864', greenLine: '#17502F', greenHi: '#93E2A9', glint: '#F3FFF6',
  ring: '#FFFFFF', ringLine: '#98A29C',
  chest: '#A9583A',
  body: '#C9C3B8', bodyLine: '#665C51', belly: '#EEEAE3',
  wing: '#9A8A78', wingTip: '#706255', wingLine: '#574A3E', speculum: '#3D5BD6', specEdge: '#FFFFFF',
  bill: '#F8CB47', billDark: '#DFA62B', billLine: '#A3760B', nostril: '#8F690B', mouth: '#7B2A17', tongue: '#E5775E',
  foot: '#FF8F2E', footLine: '#BF570A',
  plaster: '#F1BF8B', plasterLine: '#9F683A', pad: '#FCE6C9', holes: '#D19B66',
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
const P = (d, a) => `<path d="${d}"${attrs(a)}/>`;
const at = (x, y, deg = 0) => `translate(${n(x)} ${n(y)})` + (deg ? ` rotate(${n(deg)})` : '');
const stroke = (d, color, width, extra) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"${attrs(extra)}/>`;
const group = (transform, lines) => [`<g transform="${transform}">`, ...indent(lines), '</g>'];
const pathFrom = (pts, close = true) =>
  pts.map(([x, y], i) => `${i ? 'L' : 'M'}${n(x)} ${n(y)}`).join(' ') + (close ? ' Z' : '');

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

// Clip paths used by the pose being drawn (reset per file). userSpaceOnUse, so a clip
// path drawn in a part's own coordinates follows that part's transforms.
let defs = new Map();
function clipped(id, shapes, lines) {
  if (!defs.has(id)) defs.set(id, [`<clipPath id="${id}">`, ...indent(shapes), '</clipPath>']);
  return [`<g clip-path="url(#${id})">`, ...indent(lines), '</g>'];
}

function svgDoc(title, lines) {
  const d = [...defs.values()].flat();
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `  <!-- ${title} -->`,
    ...(d.length ? indent(['<defs>', ...indent(d), '</defs>']) : []),
    ...indent(lines),
    '</svg>',
    '',
  ].join('\n');
}

// Points along an absolute M/L/Q/C/Z path (the only commands used for shapes that need measuring).
function samplePath(d, steps = 24) {
  const tokens = d.match(/[MLQCZ]|-?\d*\.?\d+/g);
  const pts = [];
  let i = 0, cmd = '', cur = [0, 0], start = [0, 0];
  const num = () => parseFloat(tokens[i++]);
  const pt = () => [num(), num()];
  while (i < tokens.length) {
    if (/[MLQCZ]/.test(tokens[i])) cmd = tokens[i++];
    if (cmd === 'Z') { cur = start; continue; }
    if (cmd === 'M') { cur = start = pt(); pts.push(cur); cmd = 'L'; continue; }
    if (cmd === 'L') { cur = pt(); pts.push(cur); continue; }
    const ctrl = cmd === 'Q' ? [pt()] : [pt(), pt()];
    const end = pt();
    const ps = [cur, ...ctrl, end];
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      let q = ps;
      while (q.length > 1) q = q.slice(1).map((p, k) => [q[k][0] + (p[0] - q[k][0]) * t, q[k][1] + (p[1] - q[k][1]) * t]);
      pts.push(q[0]);
    }
    cur = end;
  }
  return pts;
}

// ---------------------------------------------------------------- body parts
// Coordinates are for the standing pose (head centre 110,100; feet on y=228).
const HEAD = { cx: 110, cy: 100, rx: 60, ry: 56 };
const BODY = { cx: 110, top: 126, bottom: 213, w: 68 };

const headShape = (h) => E(h.cx, h.cy, h.rx, h.ry);

// Head with a glossy rim highlight and a glint on the upper left.
function head(h = HEAD) {
  const pt = (deg, k) => [h.cx + k * h.rx * Math.cos((deg * Math.PI) / 180), h.cy + k * h.ry * Math.sin((deg * Math.PI) / 180)];
  const [x1, y1] = pt(198, 0.8), [x2, y2] = pt(238, 0.8), [gx, gy] = pt(250, 0.8);
  return [
    ...outlined('glossy green head', [headShape(h)], C.green, C.greenLine, 4),
    '<!-- gloss -->',
    stroke(`M${n(x1)} ${n(y1)} A${n(0.8 * h.rx)} ${n(0.8 * h.ry)} 0 0 1 ${n(x2)} ${n(y2)}`, C.greenHi, 7),
    O(gx, gy, 3.6, { fill: C.glint }),
  ];
}

// Plump, slightly pear-shaped body (its top is hidden behind the head).
function bodyPath({ cx, top: t, bottom: b, w }) {
  const h = b - t;
  return [
    `M${n(cx)} ${n(t)}`,
    `C${n(cx + 0.45 * w)} ${n(t)} ${n(cx + 0.85 * w)} ${n(t + 0.18 * h)} ${n(cx + 0.97 * w)} ${n(t + 0.45 * h)}`,
    `C${n(cx + 1.08 * w)} ${n(t + 0.75 * h)} ${n(cx + 0.85 * w)} ${n(b)} ${n(cx)} ${n(b)}`,
    `C${n(cx - 0.85 * w)} ${n(b)} ${n(cx - 1.08 * w)} ${n(t + 0.75 * h)} ${n(cx - 0.97 * w)} ${n(t + 0.45 * h)}`,
    `C${n(cx - 0.85 * w)} ${n(t + 0.18 * h)} ${n(cx - 0.45 * w)} ${n(t)} ${n(cx)} ${n(t)} Z`,
  ].join(' ');
}

// Body with its pale belly, chestnut chest and the white neck ring just under the head.
function torso({ body = BODY, head: h = HEAD, transform } = {}) {
  const shape = P(bodyPath(body));
  const lines = [
    ...outlined('grey body', [shape], C.body, C.bodyLine, 4),
    ...clipped('body-clip', [shape], [
      '<!-- pale belly -->',
      E(body.cx, body.bottom - 4, body.w * 0.62, 22, { fill: C.belly }),
      '<!-- chestnut chest -->',
      E(body.cx, h.cy + h.ry + 8, body.w * 0.68, 28, { fill: C.chest }),
      '<!-- white neck ring -->',
      E(h.cx, h.cy + 7, h.rx + 3, h.ry + 5, { fill: C.ring, stroke: C.ringLine, 'stroke-width': 2.5 }),
    ]),
  ];
  return transform ? group(transform, lines) : lines;
}

// Folded wing: rounded at the shoulder, pointed tip, blue patch with white edges, darker tip.
const WING_PATH = 'M0 -6 C13 -6 16 8 15.5 22 C15 36 8 47 0 56 C-8 47 -15 36 -15.5 22 C-16 8 -13 -6 0 -6 Z';
const wingT = ([x, y, deg, flip = 1]) => at(x, y, deg) + (flip < 0 ? ' scale(-1 1)' : '');
const wingMarks = () => [
  P('M-18 42 L18 37.5 L18 60 L-18 60 Z', { fill: C.wingTip }),
  P('M-18 30 L18 25.5 L18 38.5 L-18 43 Z', { fill: C.specEdge }),
  P('M-18 32.7 L18 28.2 L18 35.8 L-18 40.3 Z', { fill: C.speculum }),
];
function wings(note, list) {
  return [
    ...outlined(note, list.map((w) => P(WING_PATH, { transform: wingT(w) })), C.wing, C.wingLine, 4),
    '<!-- blue wing patches and dark wing tips -->',
    ...list.flatMap((w) => group(wingT(w), clipped('wing-clip', [P(WING_PATH)], wingMarks()))),
  ];
}
// [x, y, deg, flip]: root at the shoulder; the left wing (image left) is unflipped.
const IDLE_WINGS = [[55, 146, 14], [165, 146, -14, -1]];

// Webbed feet: a fan with three rounded toes. Origin at the ankle, toes toward +y.
const FOOT_PATH = 'M-4 -8 Q-15 -5 -20 5 C-20 12 -8 13 -6.7 8 C-5 14.5 5 14.5 6.7 8 C8 13 20 12 20 5 Q15 -5 4 -8 Z';
// Dangling (seen from the front, toes pointing down).
const FOOT_HANG_PATH = 'M-3 -2 Q-12 5 -15 17 C-16 25 -8 27 -5.4 22 C-4 30 4 30 5.4 22 C8 27 16 25 15 17 Q12 5 3 -2 Z';
const FOOT_LINE = 3;

// A foot rotated by `deg` whose outline bottom sits `lift` px above the ground line.
function foot(x, deg = 0, { lift = 0, hang = false } = {}) {
  const d = hang ? FOOT_HANG_PATH : FOOT_PATH;
  const a = (deg * Math.PI) / 180;
  const low = Math.max(...samplePath(d).map(([px, py]) => px * Math.sin(a) + py * Math.cos(a)));
  return P(d, { transform: at(x, GROUND - FOOT_LINE - low - lift, deg) });
}
const feet = (shapes, note = 'webbed feet') => outlined(note, shapes, C.foot, C.footLine, FOOT_LINE);
const STAND_FEET = [foot(88, 7), foot(132, -7)];

// Bill: whatever shows under the upper bill first, then the bill and its nostrils.
function bill({ x = 110, y = 122, mouth = 'closed' } = {}) {
  const upper = [
    `M${n(x - 25)} ${n(y - 4)} C${n(x - 25)} ${n(y - 11.5)} ${n(x + 25)} ${n(y - 11.5)} ${n(x + 25)} ${n(y - 4)}`,
    `C${n(x + 26)} ${n(y + 6)} ${n(x + 15)} ${n(y + 10)} ${n(x)} ${n(y + 10)}`,
    `C${n(x - 15)} ${n(y + 10)} ${n(x - 26)} ${n(y + 6)} ${n(x - 25)} ${n(y - 4)} Z`,
  ].join(' ');
  const open = (note, [lx, ly, lrx, lry], [mx, my, mrx, mry], tongue) => [
    ...outlined('lower bill', [E(lx, ly, lrx, lry)], C.bill, C.billLine, 2.5),
    ...outlined(note, [E(mx, my, mrx, mry)], C.mouth, C.billLine, 2.5),
    ...(tongue ? [E(...tongue, { fill: C.tongue })] : []),
  ];
  const under = {
    closed: outlined('lower bill', [E(x, y + 9, 14, 4.5)], C.billDark, C.billLine, 2.5),
    talk: open('open bill', [x, y + 18, 16, 6.5], [x, y + 11, 14, 8.5], [x, y + 16, 7.5, 3.2]),
    wince: open('wincing open bill', [x, y + 19, 18, 6], [x, y + 12, 16, 9], null),
    gasp: open('gasping open bill', [x, y + 21, 11.5, 6], [x, y + 13, 9, 10.5], null),
  }[mouth];
  return [
    ...under,
    ...outlined('yellow bill', [P(upper)], C.bill, C.billLine, 3),
    '<!-- nostrils -->',
    `<g fill="${C.nostril}">`,
    ...indent([E(x - 7, y - 5, 1.9, 1.4), E(x + 7, y - 5, 1.9, 1.4)]),
    '</g>',
  ];
}

const brows = (d, note = 'brows') => [`<!-- ${note} -->`, stroke(d, C.brow, 3.5)];
const dotEyes = (pts, r = 6, note = 'eyes') =>
  [`<!-- ${note} -->`, `<g fill="${C.ink}">`, ...indent(pts.map(([x, y]) => O(x, y, r))), '</g>'];

// ---------------------------------------------------------------- sticking plasters
// Two crossed strips stuck on the right of the crown. In the headache frames the
// upper end of the top strip peels off at HINGE and sticks up (`peel` = how far it
// curls up, in degrees).
const PL = { x: 122, y: 56, deg: 32, len: 46, wid: 13 };
const HINGE = 7;

function stripLines(x0, x1, { flatEnd = false } = {}) {
  const r = PL.wid / 2;
  const shape = flatEnd
    ? P(`M${n(x1)} ${n(-r)} L${n(x0 + r)} ${n(-r)} A${n(r)} ${n(r)} 0 0 0 ${n(x0 + r)} ${n(r)} L${n(x1)} ${n(r)} Z`)
    : R(x0, -r, x1 - x0, PL.wid, r);
  const holes = [];
  for (const hx of [x0 + 5.5, x0 + 10.5, x1 - 10.5, x1 - 5.5]) {
    if (hx > -8 && hx < 8) continue;
    if (flatEnd && hx > x1 - 2) continue;
    holes.push(O(hx, -2.4, 1), O(hx, 2.4, 1));
  }
  return [
    ...outlined('strip', [shape], C.plaster, C.plasterLine, 2),
    R(-7.5, -r + 2.4, 15, PL.wid - 4.8, 2, { fill: C.pad }),
    `<g fill="${C.holes}">`,
    ...indent(holes),
    '</g>',
  ];
}

// The peeled end: a band bending up from the hinge by `peel` degrees, with a rounded tip.
function flapLines(peel) {
  const len = PL.len / 2 - HINGE, r = PL.wid / 2, k = 20;
  const turn = (-peel * Math.PI) / 180; // negative = up (away from the head)
  const centre = Array.from({ length: k + 1 }, (_, i) => {
    const s = (i / k) * len, a = (turn * i) / k;
    const p = turn === 0 ? [s, 0] : [(Math.sin(a) * len) / turn, ((1 - Math.cos(a)) * len) / turn];
    return { p, a };
  });
  const side = (sign) => centre.map(({ p, a }) => [p[0] - sign * r * Math.sin(a), p[1] + sign * r * Math.cos(a)]);
  const top = side(-1), bottom = side(1).reverse();
  const end = centre[k];
  const cap = Array.from({ length: 9 }, (_, i) => {
    const b = end.a - Math.PI / 2 + (Math.PI * i) / 8;
    return [end.p[0] + r * Math.cos(b), end.p[1] + r * Math.sin(b)];
  });
  const shape = P(pathFrom([...top, ...cap, ...bottom]));
  return group(`translate(${HINGE} 0)`, outlined('peeled end', [shape], C.plaster, C.plasterLine, 2));
}

function plaster({ x = PL.x, y = PL.y, turn = 0, peel = null } = {}) {
  const half = PL.len / 2;
  return [
    '<!-- crossed sticking plasters on the crown -->',
    ...group(at(x, y, PL.deg + turn), stripLines(-half, half)),
    ...group(at(x, y, -PL.deg + turn), peel === null
      ? stripLines(-half, half)
      : [...stripLines(-half, HINGE, { flatEnd: true }), ...flapLines(peel)]),
  ];
}

// ---------------------------------------------------------------- poses
const EYES = [[88, 98], [132, 98]]; // pupil centres on the standing head
// Brows sit ~16px above the eye centres so pupils pushed up by the full EYE_RANGE still clear them.
const CALM_BROWS = 'M79 83.5 Q87 80.5 96 80.5 M124 80.5 Q133 80.5 141 83.5';

// Confused: the head and everything on it tilts around the neck.
const TILT = { deg: -10, cx: 110, cy: 158 };
const TILT_T = `rotate(${TILT.deg} ${TILT.cx} ${TILT.cy})`;
function tilted([x, y]) {
  const a = (TILT.deg * Math.PI) / 180, dx = x - TILT.cx, dy = y - TILT.cy;
  return [TILT.cx + dx * Math.cos(a) - dy * Math.sin(a), TILT.cy + dx * Math.sin(a) + dy * Math.cos(a)]
    .map((v) => Math.round(v * 10) / 10);
}

const standing = (wingList = IDLE_WINGS) => [...feet(STAND_FEET), ...torso(), ...wings('wings', wingList), ...head()];
const idleFace = (mouth = 'closed') => [...brows(CALM_BROWS), ...bill({ mouth }), ...plaster()];

function blink() {
  return [
    ...standing(),
    ...brows(CALM_BROWS),
    '<!-- eyes closed -->',
    stroke('M81 98 Q88 101 95 98 M125 98 Q132 101 139 98', C.ink, 4),
    ...bill(),
    ...plaster(),
  ];
}

// Front-facing waddle. Head and eyes stay put; the body rocks over the planted foot
// while the other foot steps up in front of the belly and that side's wing swings out.
function walk(side) { // -1: image-left foot lifted, +1: image-right foot lifted
  const s = side;
  const rock = `rotate(${4 * s} 110 112)`;
  const wing = (k) => [110 + 55 * k, 146, k === s ? -40 * k : -5 * k, k < 0 ? 1 : -1];
  return [
    ...feet([foot(110 - 22 * s, -7 * s)], 'planted foot'),
    ...torso({ transform: rock }),
    ...feet([foot(110 + 36 * s, -14 * s, { lift: 11 })], 'lifted foot (stepping)'),
    ...wings('wings', [wing(-1), wing(1)]),
    ...head(),
    ...idleFace(),
  ];
}

function confused() {
  return [
    ...feet(STAND_FEET),
    ...torso(),
    ...wings('left wing', [IDLE_WINGS[0]]),
    ...wings('right wing raised, scratching the back of its head', [[167, 142, 170, -1]]),
    `<!-- head tilted ${-TILT.deg}deg around the neck; everything on it turns with it -->`,
    ...group(TILT_T, [
      ...head(),
      ...brows('M79 81.5 L96 82 M124 79 Q133 71 143 77', 'brows (one raised)'),
      ...bill(),
      ...plaster(),
    ]),
  ];
}

function headache(frame) {
  const clutch = frame === 1
    ? [[57, 150, -172], [163, 150, 172, -1]]
    : [[55, 150, -167], [165, 150, 167, -1]];
  return [
    ...feet(STAND_FEET),
    ...torso(),
    ...head(),
    ...brows('M78 84 Q86 78 96 78 M124 78 Q134 78 142 84', 'brows (pained)'),
    '<!-- eyes squeezed shut -->',
    stroke('M80 91 L95 99 L80 107 M140 91 L125 99 L140 107', C.ink, 5),
    ...bill({ mouth: 'wince' }),
    ...plaster({ peel: frame === 1 ? 24 : 66 }),
    ...wings('wings clutching the head', clutch),
  ];
}

function held() {
  const h = { ...HEAD, cy: 92 };
  return [
    ...feet([foot(95, 10, { hang: true }), foot(125, -10, { hang: true })], 'feet (dangling)'),
    ...wings('wings flung out', [[66, 140, 108], [154, 140, -108, -1]]),
    ...torso({ body: { ...BODY, top: 118, bottom: 207, w: 64 }, head: h }),
    ...head(h),
    ...brows('M78 73 Q86 66 96 64 M124 64 Q134 66 142 73', 'brows (raised, alarmed)'),
    ...dotEyes([[88, 90], [132, 90]], 7, 'eyes (wide open)'),
    ...bill({ y: 114, mouth: 'gasp' }),
    ...plaster({ y: PL.y - 8 }),
  ];
}

function sleep() {
  const h = { ...HEAD, cy: 116 };
  const doze = 'rotate(-6 110 172)';
  return [
    ...torso({ body: { ...BODY, top: 142, bottom: 219, w: 74 }, head: h }),
    ...wings('wings (resting)', [[54, 166, 24], [166, 166, -24, -1]]),
    ...feet([foot(84, 14), foot(136, -14)], 'feet (sitting, poking out in front)'),
    '<!-- head nodding slightly to one side -->',
    ...group(doze, [
      ...head(h),
      ...brows('M79 98 Q87 96 96 97 M124 97 Q133 96 141 98', 'brows (relaxed)'),
      '<!-- eyes closed -->',
      stroke('M80 112 Q88 118 96 112 M124 112 Q132 118 140 112', C.ink, 4),
      ...bill({ y: 138 }),
      ...plaster({ y: PL.y + 16, turn: 14 }),
    ]),
  ];
}

// `pupils`: where the engine draws pupils for that state (omitted from the image).
// Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'blank stare, pupils drawn by the engine', draw: () => [...standing(), ...idleFace()], pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: blink },
  { name: 'walk-1', state: 'walk', note: 'waddle, left foot up, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'waddle, right foot up, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'bill open, pupils drawn by the engine', draw: () => [...standing(), ...idleFace('talk')], pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilt, one raised brow, scratching its head; pupils drawn by the engine', draw: confused, pupils: EYES.map(tilted) },
  { name: 'headache-1', state: 'headache', note: 'clutching its head, plaster end peeling', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'clutching its head, plaster end flapping up', draw: () => headache(2) },
  { name: 'held', state: 'held', note: 'dangling while picked up, surprised', draw: held },
  { name: 'sleep', state: 'sleep', note: 'sitting asleep, plasters slipped', draw: sleep },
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
    '  "name": "Mallard",',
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

// ---------------------------------------------------------------- preview sheet
const PAGE = { w: 1260, h: 0 };

// The Ice Pack duck (read-only) for a side-by-side size check, if it is there.
function familySkin() {
  try {
    const json = JSON.parse(readFileSync(join(FAMILY_DIR, 'skin.json'), 'utf8'));
    const file = (state) => [json.states?.[state]].flat()[0];
    if (!file('idle')) return null;
    return { json, file };
  } catch {
    return null;
  }
}

function previewHtml() {
  const M = 32, GAP = 24, k = SCREEN_HEIGHT / H;
  const parts = [];
  const put = (cls, x, y, html, style = '') =>
    parts.push(`<div class="${cls}" style="left:${n(x)}px;top:${n(y)}px;${style}">${html}</div>`);
  const pupilDots = (pts, [dx, dy] = [0, 0], { r = EYE_RADIUS, color = C.ink, opacity = 1 } = {}) => (pts || [])
    .map(([x, y]) => `<circle cx="${n(x + dx)}" cy="${n(y + dy)}" r="${r}" fill="${color}" opacity="${opacity}"/>`).join('');
  const sprite = (p, x, y, scale = 1, { extra = '', look = [0, 0], opacity = 1 } = {}) =>
    put('sprite', x, y, `<img src="${SKIN_FROM_PREVIEW}/${p.name}.svg" alt=""><svg viewBox="0 0 ${W} ${H}">${extra}${pupilDots(p.pupils, look)}</svg>`,
      `width:${n(W * scale)}px;height:${n(H * scale)}px;opacity:${opacity}`);
  const ground = `<line x1="0" x2="${W}" y1="${ANCHOR[1]}" y2="${ANCHOR[1]}" class="g"/>` +
    `<line x1="${ANCHOR[0]}" x2="${ANCHOR[0]}" y1="${ANCHOR[1] - 8}" y2="${ANCHOR[1] + 8}" class="g"/>`;
  const rings = (pts) => (pts || []).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${EYE_RADIUS + EYE_RANGE}" class="r"/>`).join('');
  const pose = Object.fromEntries(POSES.map((p) => [p.name, p]));

  let y = 22;
  put('h1', M, y, 'Ponkotsu &middot; Mallard skin');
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
      .map(([cx, cy]) => pupilDots(idle.pupils, [cx * EYE_RANGE, cy * EYE_RANGE], { opacity: 0.3 })).join('');
    put('cell', x, y, '', `width:${W}px;height:${H}px`);
    put('sprite', x, y, `<img src="${SKIN_FROM_PREVIEW}/idle.svg" alt=""><svg viewBox="0 0 ${W} ${H}">${ghosts}${pupilDots(idle.pupils)}</svg>`,
      `width:${W}px;height:${H}px`);
    put('label', x, y + H + 6, `idle: pupil travel (range ${EYE_RANGE})`, `width:${W}px`);
  }
  y += H + 34 + 8;

  const family = familySkin();
  if (family) {
    const { json, file } = family;
    const fk = (json.height ?? 96) / H, fa = json.anchor ?? [W / 2, H];
    const eyes = json.eyes ?? {};
    put('h2', M, y, 'Next to the Ice Pack duck at real size (idle, headache, sleep)');
    y += 26;
    const stripW = (PAGE.w - 2 * M - GAP) / 2;
    ['light', 'dark'].forEach((theme, i) => {
      const x0 = M + i * (stripW + GAP);
      put(`strip ${theme}`, x0, y, `<div class="bar" style="top:${desk}px;height:${bar}px"></div>`,
        `width:${n(stripW)}px;height:${desk + bar}px`);
      ['idle', 'headache', 'sleep'].forEach((state, j) => {
        const fx = x0 + 24 + j * 196;
        const fpupils = eyes.positions?.[state];
        put('sprite', fx, y + desk - fa[1] * fk,
          `<img src="${FAMILY_FROM_PREVIEW}/${file(state) ?? file('idle')}" alt=""><svg viewBox="0 0 ${W} ${H}">` +
          `${pupilDots(fpupils, [0, 0], { r: eyes.radius ?? 6, color: eyes.color ?? '#222' })}</svg>`,
          `width:${n(W * fk)}px;height:${n(H * fk)}px`);
        const p = pose[state] ?? pose[`${state}-1`];
        sprite(p, fx + 86, y + desk - ANCHOR[1] * k, k);
      });
    });
    y += desk + bar + 14;
  }
  PAGE.h = Math.ceil(y + M - 14);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ponkotsu - Mallard skin preview</title>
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
</style>
</head>
<body>
${parts.join('\n')}
</body>
</html>
`;
}

// ---------------------------------------------------------------- render (headless Edge/Chrome)
// Own browser profile (other skins may be rendering at the same time), removed afterwards.
// Headless Edge sometimes hangs on exit after writing the screenshot, so this waits for
// the "bytes written" message and then ends that browser's process tree.
const BROWSER = process.env.BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

async function screenshot(html, png, width, height) {
  const profile = join(tmpdir(), `ponkotsu-render-mallard-${process.pid}`);
  if (existsSync(png)) rmSync(png);
  await new Promise((resolve) => {
    const child = spawn(BROWSER, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
      `--user-data-dir=${profile}`, `--screenshot=${png}`, `--window-size=${width},${height}`, pathToFileURL(html).href,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '', done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (child.exitCode === null) {
        if (process.platform === 'win32') {
          try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ }
        } else {
          child.kill();
        }
      }
      resolve();
    };
    const onData = (chunk) => {
      log += chunk;
      if (/bytes written to file/.test(log)) setTimeout(finish, 300);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', finish);
    child.on('exit', finish);
    const timer = setTimeout(finish, 120000);
  });
  rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  if (!existsSync(png)) throw new Error(`could not render ${png}`);
  console.log('wrote', png);
}

// ---------------------------------------------------------------- main
const write = (file, text) => { writeFileSync(file, text); console.log('wrote', file); };
mkdirSync(SKIN_DIR, { recursive: true });
for (const p of POSES) {
  defs = new Map();
  const lines = p.draw();
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Mallard skin - ${p.name}: ${p.note}`, lines));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) {
  await screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
}
