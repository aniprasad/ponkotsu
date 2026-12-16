#!/usr/bin/env node
/*
 * Ponkotsu - "Capybara" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/capybara/ (format in
 * docs/skins.md) and design/capybara/preview.html. With --render it also
 * screenshots design/capybara/preview.png with headless Edge (or Chrome via
 * BROWSER=<path>).
 *
 *   node design/capybara/build.mjs [--render]
 *
 * A calm, round, front-facing capybara with a yuzu balanced on its head.
 * Every pose shares one 240x220 canvas with the feet resting on y=214
 * (anchor [120, 214]). Pupils are left out of idle/walk/talk/confused/held:
 * the engine draws them at eyes.positions so they can follow the cursor. Each
 * one hangs just under a heavy lid drawn in the pupil colour. Looking up, a
 * pupil slides into its lid but never past it (checkLids() proves it for every
 * direction), so the sleepy look holds wherever the cursor is.
 * No shadows or effects ("?", Zzz, sweat, pain lines) are baked in.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'capybara');
const SKIN_FROM_PREVIEW = '../../skins/capybara'; // SKIN_DIR relative to preview.html

const W = 240, H = 220;
// The art is drawn for a ground line at y=GROUND and moved down ART_DY px in every image,
// which leaves room above the yuzu's leaf. Image coordinates = art coordinates + ART_DY.
const GROUND = 208, ART_DY = 6;
const ANCHOR = [120, GROUND + ART_DY];
const toImage = ([x, y]) => [x, y + ART_DY];
const SCREEN_HEIGHT = 96; // on-screen height of the 220px canvas, in CSS px
const EYE_RADIUS = 5.5, EYE_RANGE = 5; // engine-drawn pupils (image px): skin.json "eyes"
// At rest a pupil's top tucks LID_TUCK px into its lid. Looking straight up takes it
// LID_TUCK + EYE_RANGE deep, so the lid is that thick (plus a hair of margin).
const LID_TUCK = 1, LID_W = LID_TUCK + EYE_RANGE + 0.6;

const C = {
  line: '#4A2914',                     // outlines
  ink: '#2A170C',                      // pupils (eyes.color), lids, nostrils
  fur: '#C4844B', furShade: '#A9693A', // body; legs
  muzzle: '#DCA56E',
  earIn: '#8A4E2E', cheek: '#F2987C',
  mouth: '#7A2C1A', tongue: '#EE8579', tooth: '#FFFAF0',
  yuzu: '#FFCE3A', yuzuShade: '#F3B023', yuzuPore: '#DD9C14', yuzuLine: '#A06D05', yuzuHi: '#FFF3BC',
  leaf: '#7DBE48', leafLine: '#3F7C25', stem: '#6E4A20',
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
const R = (x, y, w, h, rx, a) =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(rx)}"${attrs(a)}/>`;
const P = (d, a) => `<path d="${d}"${attrs(a)}/>`;
// Path data with every interpolated number rounded: D`M${x} ${y}`.
const D = (parts, ...values) => parts.reduce((s, part, i) => s + part + (i < values.length ? n(values[i]) : ''), '');
const at = (x, y, deg = 0) => `translate(${n(x)} ${n(y)})` + (deg ? ` rotate(${n(deg)})` : '');
const stroke = (d, color, width, extra) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"${attrs(extra)}/>`;
const group = (transform, lines) => (transform ? [`<g transform="${transform}">`, ...indent(lines), '</g>'] : lines);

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
    `  <g transform="translate(0 ${ART_DY})">`,
    ...indent(lines, 2),
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

// Smooth closed curve through points (Catmull-Rom as cubic Beziers).
function smoothPath(points) {
  const k = points.length, p = (i) => points[(i + k) % k];
  let d = D`M${points[0][0]} ${points[0][1]}`;
  for (let i = 0; i < k; i++) {
    const [a, b, c, e] = [p(i - 1), p(i), p(i + 1), p(i + 2)];
    d += D`C${b[0] + (c[0] - a[0]) / 6} ${b[1] + (c[1] - a[1]) / 6} ${c[0] - (e[0] - b[0]) / 6} ${c[1] - (e[1] - b[1]) / 6} ${c[0]} ${c[1]}`;
  }
  return d + 'Z';
}

// Rounded box through its top, right, bottom and left points; k is the Bezier handle
// length (0.55 = ellipse, higher = boxier). Top and bottom halves can differ.
function boxD(cx, cy, a, top, bottom, kTop = 0.55, kBottom = 0.55) {
  return (
    D`M${cx} ${cy - top}` +
    D`C${cx + kTop * a} ${cy - top} ${cx + a} ${cy - kTop * top} ${cx + a} ${cy}` +
    D`C${cx + a} ${cy + kBottom * bottom} ${cx + kBottom * a} ${cy + bottom} ${cx} ${cy + bottom}` +
    D`C${cx - kBottom * a} ${cy + bottom} ${cx - a} ${cy + kBottom * bottom} ${cx - a} ${cy}` +
    D`C${cx - a} ${cy - kTop * top} ${cx - kTop * a} ${cy - top} ${cx} ${cy - top}Z`
  );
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
// A capybara on four short legs, seen from the front: a wide loaf of a body behind a
// boxy, flat-topped head that runs into a big blunt snout. Head coordinates are those of
// the standing pose (crown y=44, chin y=174); poses that move the head wrap its parts in
// a placement().
const CRANIUM_D = boxD(120, 92, 60, 48, 40, 0.86, 0.7);
const SNOUT = [120, 140, 52, 36, 34, 0.66, 0.84]; // boxD arguments
const SNOUT_D = boxD(...SNOUT);
// The snout's upper edge only (its lower edge is the head's outline): a crease where the
// blunt snout rises out of the face.
const SNOUT_CREASE = (() => {
  const [cx, cy, a, top, , k] = SNOUT;
  return D`M${cx - a} ${cy}C${cx - a} ${cy - k * top} ${cx - k * a} ${cy - top} ${cx} ${cy - top}` +
    D`C${cx + k * a} ${cy - top} ${cx + a} ${cy - k * top} ${cx + a} ${cy}`;
})();
// Barrel body: rounded on top (it shows beside the head as shoulders, not corners), flatter underneath.
const loaf = (cy = 152, a = 86, top = 54, bottom = 44, kTop = 0.56) => boxD(120, cy, a, top, bottom, kTop, 0.8);
const EYES = [[80, 76], [160, 76]]; // pupil centres on the standing head: high and wide apart

function ears() {
  const ear = (x, deg) =>
    group(at(x, 47, deg), [...outlined('ear', [E(0, 0, 10.5, 9)], C.fur, C.line, 3.5), E(0, -2, 6, 4.5, { fill: C.earIn })]);
  return ['<!-- ears, set back on the corners of the head -->', ...ear(72, -16), ...ear(168, 16)];
}

const body = (d = loaf(), transform, note = 'body') => outlined(note, [P(d, { transform })], C.fur, C.line, 4);

// Head and snout outlined as one shape; the snout's blunt front a shade lighter.
const head = () => [
  ...outlined('head', [P(CRANIUM_D), P(SNOUT_D)], C.fur, C.line, 4),
  '<!-- snout -->',
  P(SNOUT_D, { fill: C.muzzle }),
  stroke(SNOUT_CREASE, C.line, 2.6),
];

// Short straight legs: capsules hanging from their top centre (hidden behind the body or
// head), turned by `deg` and lifted `lift` px. Unlifted, the outline's lowest point is on
// the ground line.
function legFrame([x, deg = 0, lift = 0, w = 24, h = 36]) {
  const r = w / 2;
  const top = GROUND - 3.5 - lift - r - (h - r) * Math.cos((deg * Math.PI) / 180);
  return { x, w, h, top, transform: deg ? `rotate(${n(deg)} ${n(x)} ${n(top)})` : undefined };
}
function legs(list, note) { // list of [x, deg, lift, width, length]
  const frames = list.map(legFrame);
  return [
    ...outlined(note, frames.map(({ x, w, h, top, transform }) => R(x - w / 2, top, w, h, w / 2, { transform })),
      C.furShade, C.line, 3.5),
    `<!-- ${note}: toes -->`,
    ...frames.map(({ x, h, top, transform }) => {
      const b = top + h;
      return stroke(D`M${x - 4} ${b - 1}L${x - 4} ${b - 5}M${x + 4} ${b - 1}L${x + 4} ${b - 5}`, C.line, 1.7,
        { opacity: '.5', transform });
    }),
  ];
}
const FRONT_LEGS = [[98], [142]];
const HIND_LEGS = [[62, 0, 0, 26], [178, 0, 0, 26]];

// Front legs raised off the ground (headache): capsules [x, y, deg] centred at (x, y),
// paw end up, with toes on the paw.
const paws = (note, list) => {
  const w = 20, h = 44, shape = ([x, y, deg]) => ({ x, y, transform: at(x, y, deg) });
  return [
    ...outlined(note, list.map(shape).map(({ transform }) => R(-w / 2, -h / 2, w, h, w / 2, { transform })), C.furShade, C.line, 3.5),
    ...list.map(shape).map(({ transform }) =>
      stroke(D`M${-3.8} ${-h / 2 + 1}L${-3.8} ${-h / 2 + 5}M${3.8} ${-h / 2 + 1}L${3.8} ${-h / 2 + 5}`, C.line, 1.7, { opacity: '.5', transform })),
  ];
};

// ---------------------------------------------------------------- face (head coordinates)
const cheeks = () => ['<!-- cheeks -->', `<g fill="${C.cheek}" opacity=".45">`, ...indent([E(70, 97, 7.5, 4.5), E(170, 97, 7.5, 4.5)]), '</g>'];
const WHISKER_SPOTS = [[86, 137], [80.5, 143], [88, 147]];

function snoutDetails() {
  return [
    '<!-- whisker spots -->',
    `<g fill="${C.line}" opacity=".4">`,
    ...indent(WHISKER_SPOTS.flatMap(([x, y]) => [O(x, y, 1.3), O(240 - x, y, 1.3)])),
    '</g>',
    '<!-- nostrils, high on the front of the snout -->',
    `<g fill="${C.ink}">`,
    ...indent([
      E(107, 120, 5, 2.9, { transform: 'rotate(24 107 120)' }),
      E(133, 120, 5, 2.9, { transform: 'rotate(-24 133 120)' }),
    ]),
    '</g>',
  ];
}

const philtrum = (to = 150) => D`M120 127L120 ${to}`;
const SMILE = 'M109 149Q114.5 155 120 150Q125.5 155 131 149'; // split rodent lip, low on the deep snout
function mouth(kind = 'closed') {
  const lip = (d) => ['<!-- mouth -->', stroke(d, C.line, 3)];
  switch (kind) {
    case 'talk':
      return [
        ...outlined('open mouth', [P('M111 151Q120 155 129 151Q128.5 167 120 167Q111.5 167 111 151Z')], C.mouth, C.line, 2.2),
        E(120, 163.4, 5.2, 2.6, { fill: C.tongue }),
        '<!-- front teeth -->',
        `<g fill="${C.tooth}" stroke="${C.line}" stroke-width="1">`,
        ...indent([R(116.4, 150, 3.4, 5.8, 1), R(120.2, 150, 3.4, 5.8, 1)]),
        '</g>',
        ...lip(philtrum() + SMILE),
      ];
    case 'wince':
      return lip(philtrum(152.5) + 'M109 153Q114.5 149.5 120 152.5Q125.5 155.5 131 152');
    case 'hmm':
      return lip(philtrum(151) + 'M111 153Q115.5 154.5 120 151Q124.5 153 129 151.5');
    case 'o':
      return [...lip(philtrum(150.6)), ...outlined('small round mouth', [E(120, 155, 4.2, 4.6)], C.mouth, C.line, 2)];
    default:
      return lip(philtrum() + SMILE);
  }
}
const face = (kind) => [...cheeks(), ...snoutDetails(), ...mouth(kind)];

// A heavy lid over an engine-drawn pupil centred at p (see LID_TUCK). `side`: -1 for the
// image-left eye, 1 for the right. The outer end droops a little: sleepy, not sad.
function lidSpec([x, y], side, { tuck = LID_TUCK, w = LID_W, half = 10, droop = 1.5, inner = 0.4 } = {}) {
  const c = y - EYE_RADIUS + tuck - w / 2; // centre line, over the pupil
  const to = [x + side * half, c + droop], from = [x - side * half, c + inner];
  return { p: [x, y], w, from, ctrl: [x, 2 * c - (to[1] + from[1]) / 2], to };
}
const lidPath = (s) => D`M${s.from[0]} ${s.from[1]}Q${s.ctrl[0]} ${s.ctrl[1]} ${s.to[0]} ${s.to[1]}`;
const LIDS = EYES.map((p, i) => lidSpec(p, i ? 1 : -1));
const lids = (specs = LIDS, note = 'heavy lids (the engine draws the pupils under them)') =>
  [`<!-- ${note} -->`, ...specs.map((s) => stroke(lidPath(s), C.ink, s.w))];

// Closed eyes: lids all the way down (sag > 0) or squeezed (sag < 0).
const closedEyes = (note, sag = 4, w = 5, points = EYES) => [
  `<!-- ${note} -->`,
  stroke(points.map(([x, y]) => D`M${x - 10} ${y - 1}Q${x} ${y - 1 + 2 * sag} ${x + 10} ${y - 1}`).join(''), C.ink, w),
];
const worriedBrows = (points = EYES) => [
  '<!-- worried brows -->',
  stroke(points.map(([x, y], i) => {
    const s = i ? 1 : -1;
    return D`M${x - s * 7} ${y - 15}L${x + s * 9} ${y - 11}`;
  }).join(''), C.ink, 3.6),
];

// ---------------------------------------------------------------- the yuzu
// A small, slightly flattened, bumpy citrus with a dimple at the stem.
const YUZU_D = smoothPath(
  Array.from({ length: 24 }, (_, i) => {
    const a = -Math.PI / 2 + (i / 24) * 2 * Math.PI; // clockwise from the top
    const fromTop = Math.atan2(Math.sin(a + Math.PI / 2), Math.cos(a + Math.PI / 2));
    const k = (1 - 0.1 * Math.exp(-((fromTop / 0.3) ** 2))) * (1 + 0.016 * Math.sin(7 * a + 1.3));
    return [18 * Math.cos(a) * k, 15.5 * Math.sin(a) * k];
  }),
);
const YUZU_PORES = [[-10.5, 3.5], [-5, 9.5], [2.5, 5], [8.5, 10.5], [3.5, -4.5], [11.5, -1.5], [7, -9.5], [-1.5, 11.5], [13.5, 5]];
const LEAF_D = 'M1.5 -15.5C5.5 -23 14 -25.5 22 -21.5C16 -15 8.5 -13.5 1.5 -15.5Z';
const YUZU_HOME = [121, 29, -5]; // resting on the crown

function yuzu([x, y, deg = 0], note = 'yuzu') {
  return [
    `<!-- ${note} -->`,
    ...group(at(x, y, deg), [
      ...outlined('fruit', [P(YUZU_D)], C.yuzu, C.yuzuLine, 2.8),
      P('M-13 6.5Q-2 15.5 13 8Q7 12.8 -2 13Q-9.5 12.4 -13 6.5Z', { fill: C.yuzuShade }),
      `<g fill="${C.yuzuPore}">`,
      ...indent(YUZU_PORES.map(([px, py]) => O(px, py, 0.85))),
      '</g>',
      E(-7.5, -6, 5.2, 2.6, { fill: C.yuzuHi, transform: 'rotate(-32 -7.5 -6)' }),
      R(-1.7, -18.5, 3.4, 5.5, 1.5, { fill: C.stem }),
      ...outlined('leaf', [P(LEAF_D)], C.leaf, C.leafLine, 1.5),
      stroke('M2.5 -16.4Q10.5 -19.4 18.5 -20.2', C.leafLine, 1.1),
    ]),
  ];
}

// ---------------------------------------------------------------- lid check
// For every look direction and distance up to EYE_RANGE, no part of a pupil may show
// above or beside its lid: whatever is higher than the lid's lower edge must lie inside
// the lid's stroke. Also measures the largest gap under the lid when looking down.
function checkLid(spec) {
  const curve = Array.from({ length: 201 }, (_, i) => {
    const t = i / 200, u = 1 - t;
    return [0, 1].map((j) => u * u * spec.from[j] + 2 * u * t * spec.ctrl[j] + t * t * spec.to[j]);
  }).sort((a, b) => a[0] - b[0]);
  const yAt = (x) => {
    if (x <= curve[0][0]) return curve[0][1];
    if (x >= curve.at(-1)[0]) return curve.at(-1)[1];
    const i = curve.findIndex(([cx]) => cx >= x), [x0, y0] = curve[i - 1], [x1, y1] = curve[i];
    return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  };
  const inside = ([x, y]) => Math.min(...curve.map(([cx, cy]) => Math.hypot(x - cx, y - cy))) - spec.w / 2;
  let poke = 0, gap = -Infinity;
  for (let m = 0; m <= EYE_RANGE + 1e-9; m += EYE_RANGE / 5) {
    for (let deg = 0; deg < 360; deg += 3) {
      const a = (deg * Math.PI) / 180;
      const c = [spec.p[0] + m * Math.cos(a), spec.p[1] + m * Math.sin(a)];
      for (let k = 0; k < 90; k++) {
        const b = (k / 90) * 2 * Math.PI, q = [c[0] + EYE_RADIUS * Math.cos(b), c[1] + EYE_RADIUS * Math.sin(b)];
        if (q[1] < yAt(q[0]) + spec.w / 2) poke = Math.max(poke, inside(q));
      }
      gap = Math.max(gap, c[1] - EYE_RADIUS - (yAt(c[0]) + spec.w / 2));
    }
  }
  return { poke, gap };
}

// ---------------------------------------------------------------- poses
// Front view of a quadruped: hind legs behind the loaf, front legs in front of it, and
// the head in front of everything.
const standing = ({ front = FRONT_LEGS, hind = HIND_LEGS, bodyT } = {}) =>
  [...legs(hind, 'hind legs'), ...body(loaf(), bodyT), ...legs(front, 'front legs')];
const headParts = (kind, eyes = lids(), yz = YUZU_HOME, yzNote) =>
  [...ears(), ...head(), ...face(kind), ...eyes, ...yuzu(yz, yzNote)];

const idle = (kind = 'closed', eyes = lids()) => [...standing(), ...headParts(kind, eyes)];

// Walking: diagonal pairs of legs step together, each lifted foot swinging out a little.
// The head (and the yuzu) stay put while the loaf rocks up on the stepping side. The
// engine leans frame 1 to the right, so frame 1 lifts the left front leg (s = -1).
function walk(s) {
  const front = s < 0 ? [[98, 7, 9], [142]] : [[98], [142, -7, 9]];
  const hind = s < 0 ? [[62, 0, 0, 26], [178, -6, 6, 26]] : [[62, 6, 6, 26], [178, 0, 0, 26]];
  return [...standing({ front, hind, bodyT: `rotate(${-2.5 * s} 120 150)` }), ...headParts()];
}

// Confused: the head tilts around the neck, one eye narrows and the other lid arches,
// and the yuzu has rolled a little toward the low side (turning as it rolls).
const TILT = placement({ deg: -9, px: 120, py: 170 });
const CONFUSED_LIDS = [
  lidSpec(EYES[0], -1, { tuck: 3, w: 3 + EYE_RANGE + 0.6, droop: 0.4, inner: 1.4 }), // narrowed
  lidSpec(EYES[1], 1, { tuck: 0, w: EYE_RANGE + 0.6, droop: 2.4, inner: 2.4 }), // arched
];
function confused() {
  const eyes = lids(CONFUSED_LIDS, 'lids: left eye narrowed, right one arched (the engine draws the pupils)');
  return [...standing(), ...group(TILT.svg, headParts('hmm', eyes, [104, 30, -60], 'yuzu (rolled a little)'))];
}

// Headache: eyes squeezed shut, front paws up holding its cheeks, and the yuzu wobbling
// on its crown: tipped left, hopping up, tipped right (played 1-2-3-2).
const HEADACHE = {
  1: { yuzu: [115.5, 30, -16], note: 'tipped left', paws: [[62, 146, -12], [178, 146, 12]] },
  2: { yuzu: [120, 23, 3], note: 'hopping', paws: [[64, 144, -17], [176, 144, 17]] },
  3: { yuzu: [124.5, 30, 12], note: 'tipped right', paws: [[62, 146, -12], [178, 146, 12]] },
};
function headache(frame) {
  const f = HEADACHE[frame];
  return [
    ...legs(HIND_LEGS, 'hind legs'),
    ...body(),
    ...headParts('wince', [...closedEyes('eyes squeezed shut', -3.5), ...worriedBrows()], f.yuzu, `yuzu (${f.note})`),
    ...paws('front paws holding its cheeks', f.paws),
  ];
}

// Held by the scruff: the head is lifted so the engine's grab point (anchor x, 17% of the
// canvas height) pinches the top of the head. The loaf hangs below with all four legs
// dangling, the yuzu has slid onto a corner of its head, and it looks up at you, unbothered.
const LIFT = placement({ dy: -17 });
function held() {
  return [
    ...legs([[84, 12, 0, 26], [156, -12, 0, 26]], 'hind legs (dangling)'),
    ...body(loaf(144, 66, 46, 48), undefined, 'body (hanging)'),
    ...legs([[80, 22, 30, 22, 32], [160, -22, 30, 22, 32]], 'front legs (dangling limp)'),
    ...group(LIFT.svg, headParts('o', lids(), [157, 37, 48], 'yuzu (slid onto a corner of its head)')),
  ];
}

// Asleep in a loaf: belly on the floor, front paws tucked under the chin, head lowered
// and tilted a touch. The yuzu stays balanced, of course.
const DOZE = placement({ dy: 24, deg: 3, py: 196 });
function sleep() {
  return [
    ...body(loaf(168, 94, 42, 36, 0.62), undefined, 'body (loafing)'),
    ...group(DOZE.svg, headParts('closed', closedEyes('eyes closed'), [126, 30, 10], 'yuzu (still balanced)')),
    ...outlined('front paws (tucked under the chin)', [E(97, 198.5, 13, 6.5), E(143, 198.5, 13, 6.5)], C.furShade, C.line, 3),
  ];
}

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates. Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const IDLE_PUPILS = EYES.map(toImage);
const POSES = [
  { name: 'idle', state: 'idle', note: 'standing on all fours, calm sleepy stare, pupils drawn by the engine', draw: () => idle(), pupils: IDLE_PUPILS },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => idle('closed', closedEyes('eyes closed')) },
  { name: 'walk-1', state: 'walk', note: 'left front and right hind legs stepping, pupils drawn by the engine', draw: () => walk(-1), pupils: IDLE_PUPILS },
  { name: 'walk-2', state: 'walk', note: 'right front and left hind legs stepping, pupils drawn by the engine', draw: () => walk(1), pupils: IDLE_PUPILS },
  { name: 'talk', state: 'talk', note: 'mouth open, pupils drawn by the engine', draw: () => idle('talk'), pupils: IDLE_PUPILS },
  { name: 'confused', state: 'confused', note: 'head tilt, one eye narrowed, yuzu rolled, pupils drawn by the engine',
    draw: confused, pupils: EYES.map(TILT.map).map(toImage) },
  { name: 'headache-1', state: 'headache', note: 'eyes shut, front paws holding its cheeks, yuzu tipped left', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'eyes shut, front paws holding its cheeks, yuzu hopping', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'eyes shut, front paws holding its cheeks, yuzu tipped right', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'dangling by the scruff, legs limp, unbothered, pupils drawn by the engine', draw: held,
    pupils: EYES.map(LIFT.map).map(toImage) },
  { name: 'sleep', state: 'sleep', note: 'asleep in a loaf, yuzu still balanced', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 6, headache: 6 };

function checkLids() {
  for (const [label, specs] of [['idle/walk/talk/held', LIDS], ['confused', CONFUSED_LIDS]]) {
    specs.forEach((spec, i) => {
      const { poke, gap } = checkLid(spec);
      console.log(`lid check, ${label}, ${i ? 'right' : 'left'} eye: pupil shows past the lid by ${n(poke)}px (must be 0); ` +
        `largest gap under the lid when looking down ${n(Math.max(0, gap))}px`);
      if (poke > 0.05) throw new Error(`a pupil shows past its lid (${label})`);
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
    '  "name": "Capybara",',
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
  const head = [0, 1].map((j) => (IDLE_PUPILS.reduce((s, p) => s + p[j], 0) / IDLE_PUPILS.length) * K);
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
  put('h1', M, y, 'Ponkotsu &middot; Capybara skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    'Each pupil hangs under a lid of its own colour: looking up, it slides into the lid but never past it.', `width:${PAGE.w - 2 * M}px`);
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
    ['idle + held (feet on the ground line)', ['idle', 'held'], 0.5],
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
  // tucked under (or below) its lid, never above it.
  const Z = 4, tile = [36, 28];
  put('h2', M, y, `Eyes at ${Z}&times; for nine look directions at full range (${EYE_RANGE}px): ` +
    'up-left, up, up-right, left, centre, right, down-left, down, down-right');
  y += 26;
  const dirs = [[-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  const closeups = [
    ['idle', 'idle / walk / talk / held, right eye', IDLE_PUPILS[1]],
    ['confused', 'confused, left eye (narrowed)', pose.confused.pupils[0]],
    ['confused', 'confused, right eye (arched)', pose.confused.pupils[1]],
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
<title>Ponkotsu - Capybara skin preview</title>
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
const PROFILE = join(tmpdir(), 'ponkotsu-render-capybara');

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
checkLids();
mkdirSync(SKIN_DIR, { recursive: true });
for (const p of POSES) {
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Capybara skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
