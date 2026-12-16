#!/usr/bin/env node
/*
 * Ponkotsu - "Tree Frog" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/tree-frog/ (format in
 * docs/skins.md) and design/tree-frog/preview.html. With --render it also
 * screenshots design/tree-frog/preview.png with headless Edge (or Chrome via
 * BROWSER=<path>).
 *
 *   node design/tree-frog/build.mjs [--render]
 *
 * A chubby, cheerful lime tree frog, seen from the front, wearing a cool wet
 * leaf like a dripping cap. Every pose shares one 240x240 canvas with the feet
 * resting on y=228 (anchor [120, 228]), the same scale as the ducks. Pupils are
 * left out of idle/walk/talk/confused/held: the engine draws them at
 * eyes.positions so they can follow the cursor. Each one sits in a big gold
 * iris and stays inside it whichever way it looks (checkIrises() proves it),
 * and nothing else is drawn over the gold in those poses.
 * No shadows or effects ("?", Zzz, sweat, pain lines) are baked in; the drips
 * belong to the leaf.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'tree-frog');
const SKIN_FROM_PREVIEW = '../../skins/tree-frog'; // SKIN_DIR relative to preview.html

const W = 240, H = 240;
const GROUND = 228;
const ANCHOR = [120, GROUND];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 6.5, EYE_RANGE = 5; // engine-drawn pupils (image px): skin.json "eyes"
const IRIS_R = 13; // the gold of each eye; a pupil never leaves it (checkIrises)

const C = {
  line: '#3F7A2C',                      // outlines, nostrils
  skin: '#86C95A',                      // lime
  belly: '#F4EDB8', freckle: '#6AAE45', blush: '#FF9C86',
  face: '#2C4A1E',                      // mouth lines, closed eyes, brows
  ink: '#24301A',                       // pupils (eyes.color)
  iris: '#F6C443',
  pad: '#FFB36B', padLine: '#C46A1E',   // sticky toe pads
  mouth: '#8A3A2E', tongue: '#F08A7E',
  leaf: '#4DB38F', leafLine: '#23735A', vein: '#2F8A68',
  drop: '#A9DDF7', dropLine: '#3A8DC4', shine: '#FFFFFF',
};

// ---------------------------------------------------------------- SVG writer
const n = (v) => String(Math.round(v * 100) / 100);
const indent = (lines, depth = 1) => lines.map((l) => '  '.repeat(depth) + l);
const attrs = (o = {}) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => ` ${k}="${typeof v === 'number' ? n(v) : v}"`)
    .join('');
const E = (cx, cy, rx, ry, a) =>
  `<ellipse ${cx || cy ? `cx="${n(cx)}" cy="${n(cy)}" ` : ''}rx="${n(rx)}" ry="${n(ry)}"${attrs(a)}/>`;
const O = (cx, cy, r, a) => `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}"${attrs(a)}/>`;
const P = (d, a) => `<path d="${d}"${attrs(a)}/>`;
// Path data with every interpolated number rounded: D`M${x} ${y}`.
const D = (parts, ...values) => parts.reduce((s, part, i) => s + part + (i < values.length ? n(values[i]) : ''), '');
const at = (x, y, deg = 0) => `translate(${n(x)} ${n(y)})` + (deg ? ` rotate(${n(deg)})` : '');
const stroke = (d, color, width, extra) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"${attrs(extra)}/>`;
const group = (transform, lines) => (transform ? [`<g transform="${transform}">`, ...indent(lines), '</g>'] : lines);
// Shapes moved together inside one outlined() layer (one line of SVG).
const moved = (transform, shapes) => (transform ? `<g transform="${transform}">${shapes.join('')}</g>` : shapes.join(''));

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

function svgDoc(title, lines) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `  <!-- ${title} -->`,
    ...indent(lines),
    '</svg>',
    '',
  ].join('\n');
}

// Cubic Bezier p = [p0, p1, p2, p3]: point and unit direction at t.
const bez = (p, t) => {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * p[0][k] + 3 * u * u * t * p[1][k] + 3 * u * t * t * p[2][k] + t * t * t * p[3][k]);
};
const bezDir = (p, t) => {
  const u = 1 - t;
  const d = [0, 1].map((k) => 3 * u * u * (p[1][k] - p[0][k]) + 6 * u * t * (p[2][k] - p[1][k]) + 3 * t * t * (p[3][k] - p[2][k]));
  const len = Math.hypot(d[0], d[1]) || 1;
  return [d[0] / len, d[1] / len];
};
// A limb along a cubic Bezier, w0 wide at the start and w1 at the end, with round ends.
function tube(p, w0, w1, steps = 24) {
  const left = [], right = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, [x, y] = bez(p, t), [dx, dy] = bezDir(p, t), h = (w0 + (w1 - w0) * t) / 2;
    left.push([x - dy * h, y + dx * h]);
    right.push([x + dy * h, y - dx * h]);
  }
  const pt = ([x, y]) => `${n(x)} ${n(y)}`;
  return `M${pt(left[0])}` + left.slice(1).map((q) => `L${pt(q)}`).join('') +
    `A${n(w1 / 2)} ${n(w1 / 2)} 0 0 0 ${pt(right[steps])}` +
    right.slice(0, steps).reverse().map((q) => `L${pt(q)}`).join('') +
    `A${n(w0 / 2)} ${n(w0 / 2)} 0 0 0 ${pt(left[0])}Z`;
}

// Where a pose puts the head: rotate `deg` around (px, py), then move by (dx, dy).
// `svg` is the transform attribute, `map` moves points (the engine's pupil centres).
function placement({ dx = 0, dy = 0, deg = 0, px = 120, py = 150 } = {}) {
  const a = (deg * Math.PI) / 180;
  return {
    svg: [dx || dy ? `translate(${n(dx)} ${n(dy)})` : '', deg ? `rotate(${n(deg)} ${n(px)} ${n(py)})` : '']
      .filter(Boolean)
      .join(' '),
    map: ([x, y]) =>
      [px + (x - px) * Math.cos(a) - (y - py) * Math.sin(a) + dx, py + (x - px) * Math.sin(a) + (y - py) * Math.cos(a) + dy]
        .map((v) => Math.round(v * 10) / 10),
  };
}

// ---------------------------------------------------------------- body parts
// A chubby tree frog sitting up, seen from the front: haunches and webbed hind feet at the
// sides, a round body with a cream tummy, front legs planted in front of it and a wide head
// with an eye dome on each side. Head coordinates are those of the sitting pose (dome tops
// y=52, chin y=160); poses that move the head wrap its parts in a placement(). `s` is -1 for
// the image-left side and 1 for the right.
const HEAD = [E(120, 112, 68, 48), O(82, 74, 22), O(158, 74, 22)]; // head and eye domes
const BODY = [120, 172, 54, 44];
const haunch = (s, { x = 52, y = 194, rx = 24, ry = 20, deg = 25 } = {}) =>
  E(0, 0, rx, ry, { transform: at(120 + x * s, y, deg * s) });

// Head, eye domes, body and haunches outlined as one shape.
function silhouette({ headT, bodyT, body = BODY, haunches = {}, noHaunches = false } = {}) {
  const lower = moved(bodyT, [E(...body), ...(noHaunches ? [] : [haunch(-1, haunches), haunch(1, haunches)])]);
  return outlined('body, haunches, head and eye domes', [lower, moved(headT, HEAD)], C.skin, C.line, 4);
}
const belly = (b = [120, 180, 36, 30], transform) => ['<!-- tummy -->', E(...b, { fill: C.belly, transform })];

const HEAD_FRECKLES = [[104, 70, 2.5], [136, 68, 2], [120, 77, 1.8]];
const BODY_FRECKLES = [[78, 160, 2.5], [164, 164, 2.2], [60, 190, 2.5], [181, 192, 2.2]];
const freckles = (list, note, transform) => [
  `<!-- ${note} -->`,
  `<g fill="${C.freckle}"${transform ? ` transform="${transform}"` : ''}>`,
  ...indent(list.map(([x, y, r]) => O(x, y, r))),
  '</g>',
];

// Standing hind feet: flat webbed feet splayed sideways with the toe pads at the outer end.
// [s, lift, deg, dx]: unlifted, the outline's lowest point is on the ground line.
const HIND_FOOT_Y = GROUND - 3 - 6.5;
const hindPads = (s) => [[13 * s, -1], [7 * s, 3], [-2 * s, 4]];
function hindFeet(list, note = 'hind feet') {
  const feet = list.map(([s, lift = 0, deg = 0, dx = 0]) =>
    ({ s, transform: at(120 + (66 + dx) * s, HIND_FOOT_Y - lift, deg * s) }));
  return [
    ...outlined(note, feet.map(({ transform }) => E(0, 0, 17, 6.5, { transform })), C.skin, C.line, 3),
    ...outlined(`${note}: toe pads`, feet.flatMap(({ s, transform }) => hindPads(s).map(([x, y]) => O(x, y, 4.2, { transform }))),
      C.pad, C.padLine, 1.25),
  ];
}

// Front legs planted in front of the tummy, toe pads splayed on the floor. [s, lift, deg, dx]:
// unlifted, the middle pad's outline touches the ground line.
const FRONT_LEG_Y = GROUND - 34.25;
const frontPads = (s) => [[7.5 * s, 27.2], [-1.9 * s, 28.2], [-10.1 * s, 23.4]];
function frontLegs(list, note = 'front legs') {
  const legs = list.map(([s, lift = 0, deg = 0, dx = 0]) =>
    ({ s, transform: at(120 + (32 + dx) * s, FRONT_LEG_Y - lift, -(12 + deg) * s) }));
  return [
    ...outlined(note, legs.map(({ transform }) => E(0, 0, 10, 22, { transform })), C.skin, C.line, 3),
    ...outlined(`${note}: toe pads`, legs.flatMap(({ s, transform }) => frontPads(s).map(([x, y]) => O(x, y, 5, { transform }))),
      C.pad, C.padLine, 1.25),
  ];
}

// Legs that leave the floor (pressing its head, flung wide, scratching): tubes along a
// Bezier, toe pads fanned around the far end.
function limbPads(p, { reach = 9.5, spread = 42, r = 4.5 } = {}) {
  const [x, y] = p[3], [dx, dy] = bezDir(p, 1), a = Math.atan2(dy, dx);
  return [-spread, 0, spread].map((deg) => {
    const b = a + (deg * Math.PI) / 180;
    return O(x + reach * Math.cos(b), y + reach * Math.sin(b), r);
  });
}
function limbs(note, list) { // list of { p, w0, w1, pads }
  return [
    ...outlined(note, list.map(({ p, w0, w1 }) => P(tube(p, w0, w1))), C.skin, C.line, 3),
    ...outlined(`${note}: toe pads`, list.flatMap(({ p, pads }) => limbPads(p, pads)), C.pad, C.padLine, 1.25),
  ];
}

// ---------------------------------------------------------------- face (head coordinates)
const IRISES = [[82, 76], [158, 76]];
const EYES = [[82, 77], [158, 77]]; // engine pupil centres on the sitting head, a hair below the iris centres
const nostrils = () => ['<!-- nostrils -->', `<g fill="${C.line}">`, ...indent([O(112, 104, 1.8), O(128, 104, 1.8)]), '</g>'];
const blush = () => ['<!-- blush -->', `<g fill="${C.blush}" opacity=".6">`, ...indent([E(68, 128, 10, 6), E(172, 128, 10, 6)]), '</g>'];
const openEyes = () =>
  outlined('gold eyes (the engine draws the pupils)', IRISES.map(([x, y]) => O(x, y, IRIS_R)), C.iris, C.line, 1.5);
const closedEyes = (note, sag = 4.5) =>
  [`<!-- ${note} -->`, stroke(IRISES.map(([x, y]) => D`M${x - 11} ${y}Q${x} ${y + 2 * sag} ${x + 11} ${y}`).join(''), C.face, 4)];
const squeezedEyes = () =>
  ['<!-- eyes squeezed shut -->', stroke('M76.5 66L91.5 74L76.5 82M163.5 66L148.5 74L163.5 82', C.face, 4.5)];
// Brows sit on the eye domes, above the gold (and clear of the leaf): the left one level, the
// right one arched up.
const QUIZZICAL_BROWS = 'M70 58L84 60M148 59Q158 52 168 59';

function mouth(kind = 'smile') {
  switch (kind) {
    case 'talk':
      return [...outlined('open mouth', [P('M94 126Q120 138 146 126Q142 148 120 149Q98 148 94 126Z')], C.mouth, C.face, 1.6),
        E(120, 144, 10, 4, { fill: C.tongue })];
    case 'grin':
      return [...outlined('big open grin', [P('M93 124Q120 136 147 124Q144 150 120 152Q96 150 93 124Z')], C.mouth, C.face, 1.6),
        E(120, 146, 11, 4.5, { fill: C.tongue })];
    case 'wince':
      return outlined('wincing mouth', [E(120, 132, 11, 7)], C.mouth, C.face, 1.5);
    case 'hmm':
      return ['<!-- mouth (hmm) -->', stroke('M98 129Q108 125 118 130Q128 135 138 128', C.face, 3.2)];
    case 'content':
      return ['<!-- mouth (content) -->', stroke('M103 129Q120 138 137 129', C.face, 3)];
    default:
      return ['<!-- smile -->', stroke('M92 126Q120 142 148 126', C.face, 3.2)];
  }
}
const face = ({ mouthKind = 'smile', eyes = openEyes(), brows } = {}) => [
  ...freckles(HEAD_FRECKLES, 'freckles (head)'),
  ...nostrils(),
  ...blush(),
  ...eyes,
  ...(brows ? ['<!-- brows -->', stroke(brows, C.face, 3.2)] : []),
  ...mouth(mouthKind),
];

// ---------------------------------------------------------------- the wet leaf
// A broad leaf worn flat on the crown like a cap, stem up, a bead of dew on top. Its drips
// land on the forehead.
const LEAF_D = 'M-30 0C-20 -13 16 -15 30 0C16 12 -20 12 -30 0Z';
const LEAF_HOME = [120, 56, -8]; // [x, y, deg]: across the crown, between the eye domes
const DRIP_HOME = [127, 75, 3]; // [x, y, size]
const dropD = (x, y, s) =>
  D`M${x} ${y - s * 1.5}C${x + s * 0.45} ${y - s * 0.8} ${x + s} ${y - s * 0.2} ${x + s} ${y + s * 0.2}` +
  D`A${s} ${s} 0 0 1 ${x - s} ${y + s * 0.2}C${x - s} ${y - s * 0.2} ${x - s * 0.45} ${y - s * 0.8} ${x} ${y - s * 1.5}Z`;
function drops(note, list) { // list of [x, y, size]
  return [
    ...outlined(note, list.map(([x, y, s]) => P(dropD(x, y, s))), C.drop, C.dropLine, 1.5),
    `<g fill="${C.shine}" opacity=".9">`,
    ...indent(list.map(([x, y, s]) => E(0, 0, s * 0.2, s * 0.36, { transform: at(x - s * 0.38, y - s * 0.05, 20) }))),
    '</g>',
  ];
}
function leaf([x, y, deg], note = 'wet leaf') {
  return [
    `<!-- ${note} -->`,
    ...group(at(x, y, deg), [
      '<!-- stem -->',
      stroke('M30 0Q38 -4 42 -12', C.leafLine, 2.6),
      ...outlined('leaf', [P(LEAF_D)], C.leaf, C.leafLine, 2),
      '<!-- veins -->',
      stroke('M-27 0Q0 -2 27 0', C.vein, 1.6),
      stroke('M-14 -1L-8 -8M-14 0L-8 7M0 -1L6 -9M0 0L6 8M13 -1L18 -6M13 0L18 5', C.vein, 1.3, { opacity: '.8' }),
      ...drops('a bead of dew', [[-9, -4, 2.6]]),
    ]),
  ];
}
const headTop = (leafAt = LEAF_HOME, note = 'wet leaf', drips = [DRIP_HOME]) =>
  [...leaf(leafAt, note), ...(drips.length ? drops('drips from the leaf', drips) : [])];

// ---------------------------------------------------------------- poses
// Drawing order: limbs behind the body, hind feet, the outlined silhouette, tummy and
// freckles, the face, the front legs, then the leaf on top.
function sitting({ mouthKind, eyes } = {}) {
  return [
    ...hindFeet([[-1], [1]]),
    ...silhouette(),
    ...belly(),
    ...freckles(BODY_FRECKLES, 'freckles (body)'),
    ...face({ mouthKind, eyes }),
    ...frontLegs([[-1], [1]]),
    ...headTop(),
  ];
}

// Walking: the hind foot and the front foot on one side step together while the body rocks
// up on that side; the head (and the leaf) stay put. The engine leans frame 1 to the right,
// so frame 1 lifts the image-left feet (s = -1).
function walk(s) {
  const bodyT = `rotate(${-3 * s} 120 172)`;
  return [
    ...hindFeet([[s, 9, 15, -2], [-s]], 'hind feet (one stepping)'),
    ...silhouette({ bodyT }),
    ...belly(undefined, bodyT),
    ...freckles(BODY_FRECKLES, 'freckles (body)', bodyT),
    ...face(),
    ...frontLegs([[s, 7, 6, -2], [-s]], 'front legs (one stepping)'),
    ...headTop(),
  ];
}

// Confused: the head tilts around the neck (the leaf tilting with it) with one brow arched
// and a wavy mouth, and the right front leg reaches up behind the head to scratch it.
const TILT = placement({ deg: -9, px: 120, py: 150 });
const SCRATCH = { p: [[150, 160], [198, 152], [206, 104], [186, 80]], w0: 18, w1: 18, pads: { reach: 9.5, spread: 42 } };
function confused() {
  return [
    ...limbs('right front leg (up behind its head, scratching it)', [SCRATCH]),
    ...hindFeet([[-1], [1]]),
    ...silhouette({ headT: TILT.svg }),
    ...belly(),
    ...freckles(BODY_FRECKLES, 'freckles (body)'),
    '<!-- head tilted around the neck; everything on it turns with it -->',
    ...group(TILT.svg, face({ mouthKind: 'hmm', brows: QUIZZICAL_BROWS })),
    ...frontLegs([[-1]], 'left front leg'),
    ...group(TILT.svg, headTop([120, 54, -8], 'wet leaf (tilting with its head)')),
  ];
}

// Headache: eyes squeezed shut, front legs pressing the sides of its head, and the leaf
// wobbling on its crown: tipped left, hopping up, tipped right (played 1-2-3-2).
const HEADACHE = {
  1: { leaf: [115, 57, -13], note: 'tipped left', hands: [[59, 104], [181, 104]] },
  2: { leaf: [120, 51, 3], note: 'hopping', hands: [[61, 100], [179, 100]] },
  3: { leaf: [125, 57, 12], note: 'tipped right', hands: [[59, 104], [181, 104]] },
};
const HEADACHE_DRIPS = [[120, 84, 3], [131, 76, 2.4]];
const pressing = ([x, y], s) => ({
  p: [[120 + 44 * s, 165], [120 + 68 * s, 160], [120 + 70 * s, 128], [x, y]], w0: 18, w1: 21,
  pads: { reach: 10, spread: 40, r: 4.6 },
});
function headache(frame) {
  const f = HEADACHE[frame];
  return [
    ...hindFeet([[-1], [1]]),
    ...silhouette(),
    ...belly(),
    ...freckles(BODY_FRECKLES, 'freckles (body)'),
    ...face({ mouthKind: 'wince', eyes: squeezedEyes() }),
    ...limbs('front legs pressing the sides of its head', f.hands.map((hand, i) => pressing(hand, i ? 1 : -1))),
    ...headTop(f.leaf, `wet leaf (${f.note})`, HEADACHE_DRIPS),
  ];
}

// Held by the scruff: the head is lifted so the engine's grab point (anchor x, 38.5px down)
// pinches the top of its head between the eye domes. It loves being up high: front legs
// flung wide, long hind legs dangling, a big grin and its eyes on you. The leaf has slid
// onto one dome.
const LIFT = placement({ dy: -22 });
const FLUNG = (s) => ({
  p: [[120 + 30 * s, 150], [120 + 46 * s, 152], [120 + 62 * s, 146], [120 + 76 * s, 134]], w0: 16, w1: 15,
  pads: { reach: 9.5, spread: 45, r: 4.5 },
});
const DANGLE = (s) => ({ p: [[120 + 20 * s, 178], [120 + 38 * s, 194], [120 + 36 * s, 206], [120 + 32 * s, 214]], w0: 24, w1: 13 });
function dangling() {
  const sides = [-1, 1];
  return [
    ...outlined('hind legs (dangling)', [
      ...sides.map((s) => { const { p, w0, w1 } = DANGLE(s); return P(tube(p, w0, w1)); }),
      ...sides.map((s) => E(120 + 32 * s, 219, 7.5, 10)),
    ], C.skin, C.line, 3),
    ...outlined('hind legs: toe pads',
      sides.flatMap((s) => [O(120 + 26.5 * s, 228, 4), O(120 + 32 * s, 230, 4), O(120 + 37.5 * s, 228, 4)]), C.pad, C.padLine, 1.25),
  ];
}
function held() {
  return [
    ...dangling(),
    ...silhouette({ headT: LIFT.svg, body: [120, 150, 46, 42], noHaunches: true }),
    ...belly([120, 160, 30, 28]),
    ...freckles([[84, 138, 2.5], [156, 172, 2.2]], 'freckles (body)'),
    ...group(LIFT.svg, face({ mouthKind: 'grin' })),
    ...limbs('front legs (flung wide)', [FLUNG(-1), FLUNG(1)]),
    ...group(LIFT.svg, headTop([168, 48, 28], 'wet leaf (slid onto a dome)', [])),
  ];
}

// Asleep, sitting low: tummy on the floor, front toes tucked in, head lowered and tilted a
// touch, and the leaf drooping to one side like a slipped cap.
const DOZE = placement({ dy: 16, deg: 4, py: 190 });
function tuckedToes() {
  const toes = [-1, 1].map((s) => [120 + 20 * s, GROUND - 3 - 6]); // outlines resting on the ground line
  return [
    ...outlined('front toes (tucked in)', toes.map(([x, y]) => E(x, y, 13, 6)), C.skin, C.line, 3),
    ...outlined('front toes: pads', toes.flatMap(([x, y]) => [O(x - 8, y + 2, 3.4), O(x, y + 3, 3.4), O(x + 8, y + 2, 3.4)]),
      C.pad, C.padLine, 1.25),
  ];
}
function sleep() {
  return [
    ...hindFeet([[-1], [1]]),
    ...silhouette({ headT: DOZE.svg, body: [120, 186, 60, 38], haunches: { x: 54, y: 204, rx: 24, ry: 18, deg: 22 } }),
    ...belly([120, 198, 40, 24]),
    ...freckles([[70, 178, 2.5], [172, 182, 2.2], [56, 206, 2.4], [186, 208, 2.2]], 'freckles (body)'),
    ...group(DOZE.svg, face({ mouthKind: 'content', eyes: closedEyes('eyes closed', 3.5) })),
    ...tuckedToes(),
    ...group(DOZE.svg, headTop([102, 56, -22], 'wet leaf (drooping like a slipped cap)', [])),
  ];
}

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates. Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'sitting up, cheerful, pupils drawn by the engine', draw: () => sitting(), pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => sitting({ eyes: closedEyes('eyes closed') }) },
  { name: 'walk-1', state: 'walk', note: 'left feet stepping, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'right feet stepping, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'mouth open, pupils drawn by the engine', draw: () => sitting({ mouthKind: 'talk' }), pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilt, one brow up, scratching its head, pupils drawn by the engine',
    draw: confused, pupils: EYES.map(TILT.map) },
  { name: 'headache-1', state: 'headache', note: 'eyes squeezed shut, pressing its head, leaf tipped left', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'eyes squeezed shut, pressing its head, leaf hopping', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'eyes squeezed shut, pressing its head, leaf tipped right', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'dangling, delighted to be up high, pupils drawn by the engine', draw: held,
    pupils: EYES.map(LIFT.map) },
  { name: 'sleep', state: 'sleep', note: 'asleep sitting low, leaf drooping', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 6, headache: 6 };

// Looking anywhere (up to EYE_RANGE from its centre), each pupil stays inside its gold iris.
function checkIrises() {
  const sets = [
    ['idle/walk/talk', EYES, IRISES],
    ['confused', EYES.map(TILT.map), IRISES.map(TILT.map)],
    ['held', EYES.map(LIFT.map), IRISES.map(LIFT.map)],
  ];
  for (const [label, pupils, irises] of sets) {
    pupils.forEach(([x, y], i) => {
      const room = IRIS_R - Math.hypot(x - irises[i][0], y - irises[i][1]) - EYE_RANGE - EYE_RADIUS;
      console.log(`iris check, ${label}, ${i ? 'right' : 'left'} eye: looking anywhere, the pupil stays ${n(room)}px inside the gold (must be > 0)`);
      if (!(room > 0)) throw new Error(`a pupil can leave its iris (${label})`);
    });
  }
}

// skin.json in the format of docs/skins.md (field order as in its example).
function skinJson() {
  const states = {}, positions = {};
  for (const p of POSES) {
    (states[p.state] ??= []).push(`${p.name}.svg`);
    if (p.pupils) positions[p.state] = p.pupils;
  }
  for (const [state, names] of Object.entries(SEQUENCES)) states[state] = names.map((name) => `${name}.svg`);
  const fmt = (v) => JSON.stringify(v).replace(/,/g, ', ').replace(/":/g, '": ');
  return [
    '{',
    '  "name": "Tree Frog",',
    '  "author": "Ponkotsu",',
    `  "height": ${SCREEN_HEIGHT},`,
    `  "anchor": ${fmt(ANCHOR)},`,
    '  "facing": "front",',
    '  "shadow": true,',
    '  "states": {',
    Object.entries(states).map(([k, v]) => `    "${k}": ${fmt(v.length > 1 ? v : v[0])}`).join(',\n'),
    '  },',
    `  "fps": ${fmt(FPS).replace(/^\{/, '{ ').replace(/\}$/, ' }')},`,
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
// What the engine derives from this skin (src/engine/metrics.ts, view.ts), in CSS px at
// real size. The preview uses it to mock up the engine's effects around the poses.
const K = SCREEN_HEIGHT / H; // CSS px per image px
const ENGINE = (() => {
  const head = [0, 1].map((j) => (EYES.reduce((s, p) => s + p[j], 0) / EYES.length) * K);
  const width = W * K, shadow = width * 0.7 * 0.85;
  return {
    head,
    r: width * 0.28,
    top: Math.max(0, head[1] - H * K * 0.36),
    grab: [ANCHOR[0] * K, Math.max(2, Math.min(H * K * 0.17, head[1] * 0.5))],
    shadow: [shadow, Math.max(4, shadow * 0.16)],
  };
})();

const PAGE = { w: 1604, h: 0 };

function previewHtml() {
  const M = 32, GAP = 20, COLS = 6;
  const parts = [];
  const put = (cls, x, y, html, style = '') =>
    parts.push(`<div class="${cls}" style="left:${n(x)}px;top:${n(y)}px;${style}">${html}</div>`);
  const pupils = (pts, [dx, dy] = [0, 0], opacity = 1) => (pts || [])
    .map(([x, y]) => `<circle cx="${n(x + dx)}" cy="${n(y + dy)}" r="${EYE_RADIUS}" fill="${C.ink}" opacity="${opacity}"/>`).join('');
  const svg = (inner, style = '') => `<svg viewBox="0 0 ${W} ${H}"${style ? ` style="${style}"` : ''}>${inner}</svg>`;
  const img = (name, style = '') => `<img src="${SKIN_FROM_PREVIEW}/${name}.svg" alt=""${style ? ` style="${style}"` : ''}>`;
  const sprite = (p, x, y, scale = 1, { over = '', look = [0, 0], opacity = 1 } = {}) =>
    put('sprite', x, y, img(p.name) + svg(pupils(p.pupils, look) + over),
      `width:${n(W * scale)}px;height:${n(H * scale)}px;opacity:${opacity}`);
  const ground = `<line x1="0" x2="${W}" y1="${ANCHOR[1]}" y2="${ANCHOR[1]}" class="g"/>` +
    `<line x1="${ANCHOR[0]}" x2="${ANCHOR[0]}" y1="${ANCHOR[1] - 8}" y2="${ANCHOR[1] + 8}" class="g"/>`;
  const rings = (pts) => (pts || []).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${EYE_RADIUS + EYE_RANGE}" class="r"/>`).join('');
  const pose = Object.fromEntries(POSES.map((p) => [p.name, p]));
  const cell = (x, y, w = W, h = H) => put('cell', x, y, '', `width:${n(w)}px;height:${n(h)}px`);
  const label = (x, y, text, w = W) => put('label', x, y, text, `width:${n(w)}px`);
  const shadowDiv = (x, floorY, cls = 'shadow') => {
    const [sw, sh] = ENGINE.shadow;
    return `<div class="${cls}" style="left:${n(x - sw / 2)}px;top:${n(floorY - sh)}px;width:${n(sw)}px;height:${n(sh)}px"></div>`;
  };

  let y = 22;
  put('h1', M, y, 'Ponkotsu &middot; Tree Frog skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    'Each pupil stays inside its gold iris wherever it looks, and nothing else is drawn over the gold.', `width:${PAGE.w - 2 * M}px`);
  y += 84;

  put('h2', M, y, 'Poses at full size');
  y += 26;
  POSES.forEach((p, i) => {
    const x = M + (i % COLS) * (W + GAP), top = y + Math.floor(i / COLS) * (H + 34);
    cell(x, top);
    sprite(p, x, top, 1, { over: ground + rings(p.pupils) });
    label(x, top + H + 6, `${p.name}.svg${p.pupils ? ' &middot; pupils by engine' : ''}`);
  });
  y += Math.ceil(POSES.length / COLS) * (H + 34) + 8;

  put('h2', M, y, `Real size (${SCREEN_HEIGHT}px tall) on a light and a dark taskbar, with the engine's floor shadow &middot; ` +
    'same order, plus idle looking left / up / right / down (full range)');
  y += 26;
  const desk = 104, bar = 34, step = 100;
  for (const theme of ['light', 'dark']) {
    put(`strip ${theme}`, M, y, `<div class="bar" style="top:${desk}px;height:${bar}px"></div>`,
      `width:${PAGE.w - 2 * M}px;height:${desk + bar}px`);
    const looks = [[-EYE_RANGE, 0], [0, -EYE_RANGE], [EYE_RANGE, 0], [0, EYE_RANGE]];
    const list = [...POSES.map((p) => [p, [0, 0]]), ...looks.map((look) => [pose.idle, look])];
    list.forEach(([p, look], i) => {
      const x = M + 24 + i * step;
      put('', 0, 0, shadowDiv(x + ANCHOR[0] * K, y + desk));
      sprite(p, x, y + desk - ANCHOR[1] * K, K, { look });
    });
    y += desk + bar + 14;
  }
  y += 12;

  put('h2', M, y, 'Alignment checks (frames overlaid)');
  y += 26;
  const overlays = [
    ['idle + walk-1 + walk-2', ['idle', 'walk-1', 'walk-2'], 0.45],
    ['headache-1 + headache-2 + headache-3', ['headache-1', 'headache-2', 'headache-3'], 0.4],
    ['idle + blink + talk', ['idle', 'blink', 'talk'], 0.45],
    ['idle + held', ['idle', 'held'], 0.5],
    ['idle + sleep', ['idle', 'sleep'], 0.5],
    ['all poses', POSES.map((p) => p.name), 0.14],
  ];
  overlays.forEach(([text, names, opacity], i) => {
    const x = M + i * (W + GAP);
    cell(x, y);
    names.forEach((name) => sprite({ name }, x, y, 1, { opacity }));
    put('sprite', x, y, svg(ground), `width:${W}px;height:${H}px`);
    label(x, y + H + 6, text);
  });
  y += H + 34 + 8;

  // Close-ups of single eyes for nine look directions at full range: the pupil must stay
  // inside the gold, never touching the outline or anything drawn over it.
  const Z = 4, tile = [36, 34];
  put('h2', M, y, `Eyes at ${Z}&times; for nine look directions at full range (${EYE_RANGE}px): ` +
    'up-left, up, up-right, left, centre, right, down-left, down, down-right');
  y += 26;
  const dirs = [[-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  const closeups = [
    ['idle', 'idle / walk / talk, right eye', EYES[1]],
    ['confused', 'confused, left eye', pose.confused.pupils[0]],
    ['confused', 'confused, right eye', pose.confused.pupils[1]],
    ['held', 'held, right eye', pose.held.pupils[1]],
  ];
  for (const [name, text, [ex, ey]] of closeups) {
    const p = pose[name], [x0, y0] = [ex - tile[0] / 2, ey - 17];
    label(M, y + (tile[1] * Z) / 2 - 8, text, 150);
    dirs.forEach(([dx, dy], i) => {
      const len = Math.hypot(dx, dy) || 1, look = [(dx / len) * EYE_RANGE, (dy / len) * EYE_RANGE];
      put('crop', M + 160 + i * (tile[0] * Z + 8), y,
        `<div style="position:absolute;left:${n(-x0 * Z)}px;top:${n(-y0 * Z)}px;width:${W * Z}px;height:${H * Z}px">` +
        img(name, 'position:absolute;width:100%;height:100%') +
        svg(pupils(p.pupils, look), 'position:absolute;left:0;top:0;width:100%;height:100%') + '</div>',
        `width:${tile[0] * Z}px;height:${tile[1] * Z}px`);
    });
    y += tile[1] * Z + 8;
  }
  y += 18;

  // The engine's effects, placed the way src/engine/view.ts places them.
  const FZ = 2, [hx, hy] = ENGINE.head, r = ENGINE.r, top = ENGINE.top;
  put('h2', M, y, `Engine effects mock-up at ${FZ}&times; real size, placed from the engine's own metrics ` +
    '(head = idle pupils, head radius = 28% of the width): floor shadow, sweat + throb, Zzz, "?" mark, speech bubble, grab point');
  y += 26 + 46 * FZ; // room for the bubbles above the canvas
  const drop = (x, yy) => `<div class="drop" style="left:${n(x)}px;top:${n(yy)}px;transform:translateY(1px) rotate(45deg);opacity:.85"></div>`;
  const zs = [0, 1, 2].map((i) => {
    const p = (0.1 + i / 3) % 1, o = p < 0.15 ? p / 0.15 : p > 0.7 ? (1 - p) / 0.3 : 1;
    return `<span style="transform:translate(${n(p * 12 + i)}px, ${n(-p * 24)}px) scale(${n(0.6 + 0.6 * p)});opacity:${n(o)}">z</span>`;
  }).join('');
  const sayW = 64, sayH = 28;
  const heldLook = () => { // the cursor sits on the grab point; the engine aims from the idle eyes
    const dx = ENGINE.grab[0] - hx, dy = ENGINE.grab[1] - hy, d = Math.hypot(dx, dy);
    const reach = (Math.min(1, d / 36) * EYE_RANGE) / (d || 1);
    return [dx * reach, dy * reach];
  };
  const effects = [
    ['idle', 'idle + floor shadow', ''],
    ['headache-1', 'headache: sweat + throb', drop(hx - r * 1.05, hy - r * 0.5) + drop(hx + r * 0.95, hy - r * 0.7) +
      `<div class="throb" style="left:${n(hx - r * 0.95)}px;top:${n(hy - r)}px">` +
      [-165, -125, -85].map((d) => `<i style="transform:rotate(${d}deg) translateX(3px)"></i>`).join('') + '</div>'],
    ['sleep', 'sleep: Zzz', `<div class="zzz" style="left:${n(hx + r * 0.7)}px;top:${n(top + r * 0.5)}px">${zs}</div>`],
    ['confused', 'confused: "?" mark', `<div class="bubble mark" style="left:${n(hx + r * 0.45)}px;top:${n(top - 24 * 0.75)}px">?</div>`],
    ['talk', 'talk: speech bubble',
      `<div class="bubble say" style="left:${n(hx - sayW * 0.3)}px;top:${n(top - sayH - 10)}px;width:${sayW}px;--tail-x:${n(sayW * 0.3 + 4)}px">hello</div>`],
    ['held', 'held: hangs from the grab point (red ring), eyes on it', `<div class="grab" style="left:${n(ENGINE.grab[0])}px;top:${n(ENGINE.grab[1])}px"></div>`],
  ];
  effects.forEach(([name, text, extra], i) => {
    const x = M + i * (W * K * FZ + 30), p = pose[name], box = `left:0;top:0;width:${n(W * K)}px;height:${n(H * K)}px`;
    put('fx', x, y,
      `<div class="floor" style="top:${n(ANCHOR[1] * K)}px"></div>` +
      (name === 'held' ? '' : shadowDiv(ANCHOR[0] * K, ANCHOR[1] * K)) +
      img(name, box) + svg(pupils(p.pupils, name === 'held' ? heldLook() : [0, 0]), box) + extra,
      `width:${n(W * K)}px;height:${n(H * K)}px;transform:scale(${FZ});transform-origin:0 0`);
    label(x, y + H * K * FZ + 6, text, W * K * FZ);
  });
  y += H * K * FZ + 34;
  PAGE.h = Math.ceil(y);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ponkotsu - Tree Frog skin preview</title>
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
  .crop { overflow: hidden; background: #fff; outline: 1px dashed #D9D2C7; }
  .fx > * { position: absolute; }
  .fx .floor { left: -14px; right: -14px; height: 0; border-top: 1px solid rgba(224, 83, 61, .55); }
  .grab { width: 7px; height: 7px; margin: -5px 0 0 -5px; border: 1.5px solid #E0533D; border-radius: 50%; }
  /* The engine's own effect styles (src/engine/engine.css). */
  .shadow { position: absolute; border-radius: 50%; background: radial-gradient(closest-side, rgba(40, 25, 0, .3), rgba(40, 25, 0, 0)); }
  .drop { width: 6px; height: 6px; margin: -3px 0 0 -3px; border: 1.5px solid #2e7fc0; border-radius: 0 50% 50% 50%; background: linear-gradient(135deg, #e6f7ff, #78c8f2); }
  .throb i { position: absolute; left: 0; top: 0; width: 7px; height: 2.5px; margin-top: -1.25px; border-radius: 2px; background: #e5533d; transform-origin: 0 50%; }
  .zzz span { position: absolute; left: 0; bottom: 0; font: 800 14px/1 "Segoe UI", system-ui, sans-serif; color: #5b74b8;
    text-shadow: -1.5px -1.5px 0 #fff, 1.5px -1.5px 0 #fff, -1.5px 1.5px 0 #fff, 1.5px 1.5px 0 #fff, 0 0 3px #fff; }
  .bubble { box-sizing: border-box; color: #33240f; text-align: center; }
  .bubble.say { padding: 4px 9px 5px; border: 2px solid #33240f; border-radius: 12px; background: #fffdf5; font: 600 12px/1.25 "Segoe UI", system-ui, sans-serif; box-shadow: 0 1px 3px rgba(0, 0, 0, .18); }
  .bubble.say::after { content: ""; position: absolute; left: var(--tail-x, 50%); top: calc(100% + 1px); width: 9px; height: 9px; border-right: 2px solid #33240f; border-bottom: 2px solid #33240f; background: #fffdf5; transform: translate(-50%, -50%) rotate(45deg); }
  .bubble.mark { font: 900 24px/1 "Segoe UI", system-ui, sans-serif; text-shadow: -2px -2px 0 #fff, 2px -2px 0 #fff, -2px 2px 0 #fff, 2px 2px 0 #fff, 0 0 4px #fff; }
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
// A profile of our own (other skins may be rendering at the same time), removed afterwards.
const PROFILE = join(tmpdir(), `ponkotsu-render-tree-frog-${process.pid}`);

function screenshot(html, png, width, height) {
  if (existsSync(png)) rmSync(png);
  try {
    execFileSync(BROWSER, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', `--user-data-dir=${PROFILE}`,
      `--screenshot=${png}`, `--window-size=${width},${height}`, pathToFileURL(html).href,
    ], { encoding: 'utf8', timeout: 120000, stdio: 'ignore' });
  } finally {
    rmSync(PROFILE, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  if (!existsSync(png)) throw new Error(`could not render ${png}`);
  console.log('wrote', png);
}

// ---------------------------------------------------------------- main
const write = (file, text) => { writeFileSync(file, text); console.log('wrote', file); };
checkIrises();
mkdirSync(SKIN_DIR, { recursive: true });
for (const p of POSES) {
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Tree Frog skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
