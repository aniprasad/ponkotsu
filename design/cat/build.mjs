#!/usr/bin/env node
/*
 * Ponkotsu - "Cat" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/cat/ (format in docs/skins.md)
 * and design/cat/preview.html. With --render it also screenshots
 * design/cat/preview.png with headless Edge (or Chrome via BROWSER=<path>).
 *
 *   node design/cat/build.mjs [--render]
 *
 * An aloof cream calico cat sitting up, seen from the front: a ginger patch on
 * one ear and charcoal on the other, half-lidded, unimpressed eyes and its tail
 * wrapped round its paws, with a folded cold towel on its head. No bow.
 * Every pose shares one 240x240 canvas with the paws resting on y=228 (anchor
 * [120, 228]), the same scale as the ducks. Pupils are left out of
 * idle/walk/talk/confused/held: the engine draws them at eyes.positions. Each
 * eye is a pale green bowl under a thin, flat lid that droops at the outer
 * corner; a pupil only ever glances (range 3), and it never leaves the green
 * or touches the lid (checkEyes() proves it).
 * No shadows or effects ("?", Zzz, sweat, pain lines) are baked in.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'cat');
const SKIN_FROM_PREVIEW = '../../skins/cat'; // SKIN_DIR relative to preview.html

const W = 240, H = 240;
const GROUND = 228;
const ANCHOR = [120, GROUND];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
// Engine-drawn pupils (image px): skin.json "eyes". A small range: it glances, it doesn't stare.
const EYE_RADIUS = 5.5, EYE_RANGE = 3;

const C = {
  line: '#8A6A55',                         // outlines
  fur: '#FFF8EE',                          // cream
  ginger: '#F3A35C', charcoal: '#57525C', charcoalLine: '#35313A',
  innerEar: '#F6B9B5', blush: '#F6A6A0', muzzle: '#FFFFFF',
  nose: '#F08B98', noseLine: '#B8606C',
  mouthLine: '#6E5040', mouth: '#7A3B3B', tongue: '#F29A9A',
  lid: '#3A2E28',                          // lids, closed eyes
  socket: '#DCEBB9',                       // the pale green of its eyes
  whisker: '#B59A86',
  towel: '#BFE3F2', towelTop: '#D9EFF8', towelLine: '#4E8EAD', stripe: '#7FBCD8',
  ink: '#2C2420',                          // pupils (eyes.color)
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
const R = (x, y, w, h, rx, a) => `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(rx)}"${attrs(a)}/>`;
// Path data with every interpolated number rounded: D`M${x} ${y}`.
const D = (parts, ...values) => parts.reduce((s, part, i) => s + part + (i < values.length ? n(values[i]) : ''), '');
const at = (x, y, deg = 0) => `translate(${n(x)} ${n(y)})` + (deg ? ` rotate(${n(deg)})` : '');
const tf = (...parts) => parts.filter(Boolean).join(' ') || undefined; // transforms applied right to left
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
// A point `off` px beside the curve at t (to the image right of a curve heading down).
const beside = (p, t, off) => {
  const [x, y] = bez(p, t), [dx, dy] = bezDir(p, t);
  return [x + dy * off, y - dx * off];
};
// A tapering tube along a cubic Bezier, w0 wide at the start and w1 at the end, with round ends.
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
// Split a cubic at t (de Casteljau), so the tail's tip can be another colour.
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
function split([a, b, c, d], t) {
  const ab = lerp(a, b, t), bc = lerp(b, c, t), cd = lerp(c, d, t), abc = lerp(ab, bc, t), bcd = lerp(bc, cd, t), m = lerp(abc, bcd, t);
  return [[a, ab, abc, m], [m, bcd, cd, d]];
}
// Turn a point around a centre (degrees, clockwise on screen like SVG's rotate()).
const turn = ([x, y], [cx, cy], deg) => {
  const a = (deg * Math.PI) / 180;
  return [cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a)];
};
// A curve swung around its first point (a swaying tail).
const swing = (p, deg) => p.map((q, i) => (i ? turn(q, p[0], deg) : q));

// Where a pose puts the head: rotate `deg` around (px, py), then move by (dx, dy).
// `svg` is the transform attribute, `map` moves points (the engine's pupil centres).
function placement({ dx = 0, dy = 0, deg = 0, px = 120, py = 150 } = {}) {
  return {
    svg: [dx || dy ? `translate(${n(dx)} ${n(dy)})` : '', deg ? `rotate(${n(deg)} ${n(px)} ${n(py)})` : '']
      .filter(Boolean)
      .join(' '),
    map: (p) => turn(p, [px, py], deg).map((v, k) => Math.round((v + (k ? dy : dx)) * 10) / 10),
  };
}

// ---------------------------------------------------------------- body parts
// Sitting up, seen from the front: the ears, a wide head and a round body make one outline (no
// chin line), with the calico patches clipped to it; the front legs come straight down in front,
// small hind paws peek out at the sides, and the tail wraps round the front. Head coordinates are
// those of the sitting pose; poses that move the head pass a placement() transform. Lists of two
// are [left, right]; `s` is -1 for the image-left side and 1 for the right.
const EAR = ['M62 86Q62 50 74 32Q79 26 85 31Q100 44 112 58Z', 'M178 86Q178 50 166 32Q161 26 155 31Q140 44 128 58Z'];
const INNER_EAR = ['M72 76Q72 52 79 40Q92 50 102 60Z', 'M168 76Q168 52 161 40Q148 50 138 60Z'];
const EAR_BASE = [[87, 70], [153, 70]]; // an ear turns around its base (flattened, flicked out)
const HEAD = [120, 104, 62, 54];
const BODY = [120, 172, 52, 46];
// Calico patches [colour, [x, y, rx, ry, deg]]: ginger over the left ear, charcoal over the right one.
const HEAD_PATCHES = [[C.ginger, [70, 58, 40, 32, 25]], [C.charcoal, [174, 52, 30, 26, -20]]];
const BODY_PATCHES = [[C.ginger, [158, 190, 22, 18, 0]], [C.charcoal, [82, 198, 12, 10, 0]]];

function cat({ headT, bodyT, body = BODY, bodyPatches = BODY_PATCHES, ears = [0, 0] } = {}) {
  const earT = (i) => tf(headT, ears[i] ? `rotate(${n(ears[i])} ${EAR_BASE[i].join(' ')})` : '');
  const shapes = [P(EAR[0], { transform: earT(0) }), P(EAR[1], { transform: earT(1) }),
    E(...HEAD, { transform: headT }), E(...body, { transform: bodyT })];
  const patches = (list, t) => list.map(([fill, [x, y, rx, ry, deg]]) => E(0, 0, rx, ry, { fill, transform: tf(t, at(x, y, deg)) }));
  return [
    ...outlined('ears, head and body (one outline)', shapes, C.fur, C.line, 3.5),
    `<clipPath id="calico">${shapes.join('')}</clipPath>`,
    '<!-- calico patches, clipped to the cat -->',
    '<g clip-path="url(#calico)">',
    ...indent([...patches(HEAD_PATCHES, headT), ...patches(bodyPatches, bodyT)]),
    '</g>',
    '<!-- inside the ears -->',
    `<g fill="${C.innerEar}">`,
    ...indent(INNER_EAR.map((d, i) => P(d, { transform: earT(i) }))),
    '</g>',
  ];
}

// Hind paws peeking out at the sides, resting on the floor. [s, lift].
const HIND_Y = GROUND - 3 - 5;
const hindPaws = (list = [[-1], [1]], note = 'hind paws') =>
  outlined(note, list.map(([s, lift = 0]) => E(120 + 36 * s, HIND_Y - lift, 12, 5)), C.fur, C.line, 3);

// Legs: rounded columns with two toe lines at the bottom. { x, bottom, h, deg }: deg turns a leg
// around the middle of its top. Standing front legs [x, lift, deg] have their outline on the ground.
const PAW = { w: 18, h: 37 };
function columns(note, list) {
  const legs = list.map(({ x, bottom, h = PAW.h, deg = 0 }) =>
    ({ x, bottom, h, transform: deg ? `rotate(${n(deg)} ${n(x + PAW.w / 2)} ${n(bottom - h)})` : undefined }));
  return [
    ...outlined(note, legs.map(({ x, bottom, h, transform }) => R(x, bottom - h, PAW.w, h, PAW.w / 2, { transform })), C.fur, C.line, 3),
    `<!-- ${note}: toes -->`,
    ...legs.map(({ x, bottom, transform }) =>
      stroke(D`M${x + 6} ${bottom - 5.5}L${x + 6} ${bottom - 1.5}M${x + 12} ${bottom - 5.5}L${x + 12} ${bottom - 1.5}`, C.line, 1.3,
        { transform, opacity: '.55' })),
  ];
}
const frontLegs = (list = [[100], [122]], note = 'front legs') =>
  columns(note, list.map(([x, lift = 0, deg = 0]) => ({ x, bottom: GROUND - 3 - lift, deg })));

// ---------------------------------------------------------------- face (head coordinates)
// Each eye is a pale green bowl whose top edge is a thin, flat lid drooping at the outer corner:
// half-lidded and unimpressed, not frowning. The lid sits just above where the pupil can reach.
const EYES = [[98, 104], [142, 104]]; // engine pupil centres on the sitting head
const SIDE = [-1, 1];
const LID_W = 2.4;
const LID_Y = EYES[0][1] - EYE_RADIUS - EYE_RANGE - 0.6 - LID_W / 2;
// An eye as pieces [from, ...controls, to] (line, quadratic or cubic): the lid, then the bowl.
function eyeCurves([x], s, L = LID_Y) {
  const inner = [x - s * 14, L + 0.4], flat = [x + s * 8, L], outer = [x + s * 15, L + 4.5], low = [x - s, L + 20.5];
  return {
    lid: [[inner, flat], [flat, [x + s * 12.5, L], outer]],
    bowl: [[outer, [x + s * 15, L + 15], [x + s * 7, L + 20.5], low], [low, [x - s * 9, L + 20.5], [x - s * 14, L + 12], inner]],
  };
}
const pathD = (pieces) => pieces.map((pc, i) => (i ? '' : D`M${pc[0][0]} ${pc[0][1]}`) +
  (pc.length === 2 ? D`L${pc[1][0]} ${pc[1][1]}`
    : pc.length === 3 ? D`Q${pc[1][0]} ${pc[1][1]} ${pc[2][0]} ${pc[2][1]}`
      : D`C${pc[1][0]} ${pc[1][1]} ${pc[2][0]} ${pc[2][1]} ${pc[3][0]} ${pc[3][1]}`)).join('');
// A point on a piece at t.
const sample = (pc, t) => {
  const u = 1 - t, k = pc.length - 1;
  const w = k === 1 ? [u, t] : k === 2 ? [u * u, 2 * u * t, t * t] : [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [0, 1].map((j) => pc.reduce((sum, p, i) => sum + w[i] * p[j], 0));
};
function openEyes() {
  const eyes = EYES.map((e, i) => eyeCurves(e, SIDE[i]));
  return [
    ...outlined('pale green eyes (the engine draws the pupils)', eyes.map(({ lid, bowl }) => P(pathD([...lid, ...bowl]) + 'Z')),
      C.socket, C.line, 0.7),
    '<!-- lids: thin and flat, drooping at the outer corners -->',
    stroke(eyes.map(({ lid }) => pathD(lid)).join(''), C.lid, LID_W),
  ];
}
const closedEyes = (note = 'eyes closed') => [`<!-- ${note} -->`, stroke(EYES.map(([x], i) => {
  const s = SIDE[i];
  return D`M${x - s * 13} ${LID_Y + 8}Q${x} ${LID_Y + 14} ${x + s * 14} ${LID_Y + 10}`;
}).join(''), C.lid, 2.6)];
// ">" for the left eye (dir 1) and "<" for the right one (dir -1).
const shut = ([x, y], dir, w = 7, h = 7.5) => D`M${x - dir * w} ${y - h}L${x + dir * w} ${y}L${x - dir * w} ${y + h}`;
const squeezedEyes = () => ['<!-- eyes squeezed shut -->', stroke(shut(EYES[0], 1) + shut(EYES[1], -1), C.lid, 3.6)];

const muzzle = () => ['<!-- white muzzle -->', `<g fill="${C.muzzle}">`, ...indent([E(111, 124, 12, 9), E(129, 124, 12, 9)]), '</g>'];
const blush = () => ['<!-- blush -->', `<g fill="${C.blush}" opacity=".5">`, ...indent([E(86, 114, 8, 5), E(154, 114, 8, 5)]), '</g>'];
const nose = () => outlined('nose', [P('M114 116Q120 113 126 116Q123 122 120 123Q117 122 114 116Z')], C.nose, C.noseLine, 1);
const PHILTRUM = 'M120 123L120 127';
function mouth(kind = 'smile') {
  switch (kind) {
    case 'talk':
      return [stroke(PHILTRUM, C.mouthLine, 2.2),
        ...outlined('open mouth', [P('M112.5 128Q120 126 127.5 128Q126.5 139 120 140Q113.5 139 112.5 128Z')], C.mouth, C.mouthLine, 1.2),
        E(120, 136.6, 4.4, 2.2, { fill: C.tongue })];
    case 'oh':
      return outlined('mouth (open, pained)', [E(120, 131, 7, 5.5)], C.mouth, C.mouthLine, 1.25);
    case 'flat':
      return ['<!-- mouth (unimpressed) -->', stroke(`${PHILTRUM}M113 129.5Q120 128 127 129.5`, C.mouthLine, 2.4)];
    case 'hmm':
      return ['<!-- mouth (hmm) -->', stroke(`${PHILTRUM}M112 130Q116 127 120 129.5Q124 132 128 128.5`, C.mouthLine, 2.4)];
    default:
      return ['<!-- mouth -->', stroke(`${PHILTRUM}M112 128Q116 132 120 127Q124 132 128 128`, C.mouthLine, 2.4)];
  }
}
const WHISKERS = {
  normal: 'M84 124L64 120M84 130L66 133M156 124L176 120M156 130L174 133',
  droopy: 'M84 126L66 131M84 132L68 139M156 126L174 131M156 132L172 139',
};
const face = ({ eyes = openEyes(), mouthKind = 'smile', whiskerKind = 'normal' } = {}) => [
  ...muzzle(), ...blush(), ...nose(), ...eyes, ...mouth(mouthKind), '<!-- whiskers -->', stroke(WHISKERS[whiskerKind], C.whisker, 2.2),
];

// ---------------------------------------------------------------- the folded cold towel
// Folded flat and laid on its head, with two stripes at one end. [x, y, deg] in head coordinates.
const TOWEL_HOME = [120, 50, -6];
function towel([x, y, deg], note = 'folded cold towel') {
  return [
    `<!-- ${note} -->`,
    ...group(at(x, y, deg), [
      ...outlined('towel', [R(-28, -9, 56, 18, 5)], C.towel, C.towelLine, 2),
      R(-27, -8, 54, 7, 4, { fill: C.towelTop }),
      stroke('M-27 -1L27 -1', C.towelLine, 1.4, { opacity: '.45' }),
      stroke('M17 -7L17 7M22 -7L22 7', C.stripe, 2.2),
    ]),
  ];
}

// ---------------------------------------------------------------- the tail
// A tube along a cubic, cream with a charcoal tip (its last 22%).
function tail(p, w0, w1, note = 'tail') {
  const [main, tip] = split(p, 0.78), wm = w0 + (w1 - w0) * 0.78;
  return [
    ...outlined(note, [P(tube(main, w0, wm))], C.fur, C.line, 3),
    ...outlined(`${note}: charcoal tip`, [P(tube(tip, wm, w1))], C.charcoal, C.charcoalLine, 3),
  ];
}
// Puffed up (headache): a fatter tube with tufts of fur sticking out all along both edges.
function puffedTail(p, w0, w1, note = 'tail (puffed up)') {
  const [main, tip] = split(p, 0.78), wm = w0 + (w1 - w0) * 0.78;
  const tufts = (q, a, b, count) => [-1, 1].flatMap((side) => Array.from({ length: count }, (_, i) => {
    const t = (i + (side < 0 ? 0.3 : 0.8)) / count, w = a + (b - a) * t;
    return O(...beside(q, t, (side * w) / 2), 4.5);
  }));
  return [
    ...outlined(note, [P(tube(main, w0, wm)), ...tufts(main, w0, wm, 6)], C.fur, C.line, 3),
    ...outlined(`${note}: charcoal tip`, [P(tube(tip, wm, w1)), ...tufts(tip, wm, w1, 2)], C.charcoal, C.charcoalLine, 3),
  ];
}
const TAIL_WRAP = [[166, 198], [212, 202], [196, 226], [100, 216]]; // round the front of its paws (18 -> 12 wide)
const TAIL_FLICK = [[166, 198], [212, 202], [190, 228], [96, 206]]; // the same, tip flicked up
const TAIL_UP = [[150, 196], [204, 196], [216, 150], [194, 116]]; // walking: up behind it (16 -> 11)
const TAIL_PUFF = [[160, 198], [208, 196], [216, 150], [194, 128]]; // headache: puffed up behind it (22 -> 16)
const TAIL_HANG = [[140, 192], [164, 200], [170, 214], [164, 226]]; // held: hanging down (14 -> 10)
const TAIL_SLEEP = [[176, 200], [214, 210], [190, 226], [84, 214]]; // asleep: round the front (16 -> 11)

// ---------------------------------------------------------------- poses
// Drawing order: anything behind it (a raised tail), the cat, hind paws, the face, front legs,
// a wrapped tail, then the towel on top.
function sitting({ eyes, mouthKind } = {}) {
  return [
    ...cat(),
    ...hindPaws(),
    ...face({ eyes, mouthKind }),
    ...frontLegs(),
    ...tail(TAIL_WRAP, 18, 12, 'tail (wrapped round its paws)'),
    ...towel(TOWEL_HOME),
  ];
}

// Walking: the front leg and the hind paw on one side step together while the body rocks up on
// that side; the head and the towel stay put. Its tail goes up behind it (cats walk tail up) and
// sways. The engine leans frame 1 to the right, so frame 1 lifts the image-left paws (s = -1).
function walk(s) {
  const left = s < 0;
  return [
    ...tail(swing(TAIL_UP, 5 * s), 16, 11, 'tail (up, swaying)'),
    ...cat({ bodyT: `rotate(${-3 * s} 120 172)` }),
    ...hindPaws([[s, 4], [-s]], 'hind paws (one stepping)'),
    ...face(),
    ...frontLegs([[100, left ? 7 : 0, left ? 4 : 0], [122, left ? 0 : 7, left ? 0 : -4]], 'front legs (one stepping)'),
    ...towel(TOWEL_HOME),
  ];
}

// Confused: the head tilts around the neck (the towel tilting with it), the right ear turns out,
// the mouth goes wavy and the tip of the tail flicks up.
const TILT = placement({ deg: -9, px: 120, py: 160 });
function confused() {
  return [
    ...cat({ headT: TILT.svg, ears: [0, 16] }),
    ...hindPaws(),
    '<!-- head tilted around the neck; everything on it turns with it -->',
    ...group(TILT.svg, face({ mouthKind: 'hmm' })),
    ...frontLegs(),
    ...tail(TAIL_FLICK, 18, 12, 'tail (wrapped round its paws, tip flicked up)'),
    ...group(TILT.svg, towel(TOWEL_HOME, 'folded cold towel (tilting with its head)')),
  ];
}

// Headache: ears flattened sideways, eyes squeezed shut, mouth open and whiskers drooping, the
// tail puffed up behind it, and one front leg up, its paw holding the cold towel to its head
// (the other front leg and both hind paws stay on the floor). The towel shifts under the paw
// and the tail lashes (frames 1, 2, 3; played 1-2-3-2).
const HEADACHE = {
  1: { towel: [118, 56, -2], lash: -6, note: 'tipped left' },
  2: { towel: [119, 54, 4], lash: 0, note: 'pressed level' },
  3: { towel: [120, 56, 10], lash: 6, note: 'tipped right' },
};
function headache(frame) {
  const f = HEADACHE[frame], [tx, ty, deg] = f.towel, a = (deg * Math.PI) / 180;
  const paw = [tx - 27 * Math.cos(a), ty - 27 * Math.sin(a)]; // on the towel's left end
  const arm = [[98, 172], [54, 168], [40, 110], paw]; // up outside its head
  return [
    ...puffedTail(swing(TAIL_PUFF, f.lash), 22, 16),
    ...cat({ ears: [-28, 28] }),
    ...hindPaws(),
    ...face({ eyes: squeezedEyes(), mouthKind: 'oh', whiskerKind: 'droopy' }),
    ...frontLegs([[122]], 'right front leg'),
    ...towel(f.towel, `folded cold towel (${f.note})`),
    ...outlined('left front leg up, the paw holding the towel to its head',
      [P(tube(arm, 16, 15)), E(0, 0, 10, 12, { transform: at(paw[0] + 2, paw[1] + 1, 30) })], C.fur, C.line, 3),
  ];
}

// Held by the scruff: the head lifts so the engine's grab point (anchor x, 40.8px down) pinches
// the top of its head, the towel has slid onto its left ear, and the rest of it hangs limp: body
// stretched, legs dangling, tail hanging down. Unimpressed, obviously.
const LIFT = placement({ dy: -9 });
function held() {
  return [
    ...tail(TAIL_HANG, 14, 10, 'tail (hanging)'),
    ...columns('hind legs (dangling)', [{ x: 78, bottom: 222, h: 32, deg: 8 }, { x: 144, bottom: 222, h: 32, deg: -8 }]),
    ...cat({ headT: LIFT.svg, ears: [-8, 8], body: [120, 168, 44, 48],
      bodyPatches: [[C.ginger, [154, 186, 20, 17, 0]], [C.charcoal, [90, 198, 11, 9, 0]]] }),
    ...group(LIFT.svg, face({ mouthKind: 'flat', whiskerKind: 'droopy' })),
    ...columns('front legs (dangling)', [{ x: 100, bottom: 225, h: 39, deg: 3 }, { x: 122, bottom: 225, h: 39, deg: -3 }]),
    ...group(LIFT.svg, towel([84, 58, -36], 'folded cold towel (slid onto its ear)')),
  ];
}

// Asleep as a loaf: tummy down, head lowered and tilted a touch, ears relaxed, paws tucked under
// its chin, the tail wrapped round the front and the towel slipped to one side like a cap.
const DOZE = placement({ dy: 44, deg: 5, py: 200 });
function sleep() {
  return [
    ...cat({ headT: DOZE.svg, body: [120, 196, 70, 28.5], ears: [-8, 8],
      bodyPatches: [[C.ginger, [170, 196, 24, 16, 0]], [C.charcoal, [70, 206, 13, 10, 0]]] }),
    ...group(DOZE.svg, face({ eyes: closedEyes() })),
    ...tail(TAIL_SLEEP, 16, 11, 'tail (wrapped round the front)'),
    ...outlined('front paws (tucked under its chin)', [E(106, 210, 11, 6.5), E(136, 210, 11, 6.5)], C.fur, C.line, 3),
    ...group(DOZE.svg, towel([100, 52, -18], 'folded cold towel (slipped to one side)')),
  ];
}

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates. Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'sitting, tail round its paws, half-lidded, pupils drawn by the engine', draw: () => sitting(), pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => sitting({ eyes: closedEyes() }) },
  { name: 'walk-1', state: 'walk', note: 'left paws stepping, tail up, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'right paws stepping, tail up, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'mouth open, pupils drawn by the engine', draw: () => sitting({ mouthKind: 'talk' }), pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilt, one ear out, wavy mouth, tail tip flicked, pupils drawn by the engine',
    draw: confused, pupils: EYES.map(TILT.map) },
  { name: 'headache-1', state: 'headache', note: 'ears flat, tail puffed, a paw holding the towel (tipped left)', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'ears flat, tail puffed, a paw holding the towel (pressed level)', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'ears flat, tail puffed, a paw holding the towel (tipped right)', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'held by the scruff, limp and unimpressed, pupils drawn by the engine', draw: held,
    pupils: EYES.map(LIFT.map) },
  { name: 'sleep', state: 'sleep', note: 'asleep as a loaf, tail round the front', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 6, headache: 6 };

// Looking anywhere (up to EYE_RANGE from its centre), a pupil stays inside the green of its eye
// and clear of the lid: every point of the eye's edge (sampled densely) is further from the
// pupil's centre than EYE_RADIUS + EYE_RANGE + half the lid's width. Head coordinates, where every
// pose with pupils has them at EYES; the face is the same in all of them.
function checkEyes() {
  const reach = EYE_RADIUS + EYE_RANGE + LID_W / 2;
  EYES.forEach((e, i) => {
    const { lid, bowl } = eyeCurves(e, SIDE[i]);
    let near = Infinity;
    for (const pc of [...lid, ...bowl]) {
      for (let k = 0; k <= 80; k++) near = Math.min(near, Math.hypot(...sample(pc, k / 80).map((v, j) => v - e[j])));
    }
    console.log(`eye check, ${i ? 'right' : 'left'} eye: looking anywhere, the pupil stays ${n(near - reach)}px inside the green, clear of the lid (must be > 0)`);
    if (!(near - reach > 0)) throw new Error('a pupil can leave its eye');
  });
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
    '  "name": "Cat",',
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
  const headAt = [0, 1].map((j) => (EYES.reduce((s, p) => s + p[j], 0) / EYES.length) * K);
  const width = W * K, shadow = width * 0.7 * 0.85;
  return {
    head: headAt,
    r: width * 0.28,
    top: Math.max(0, headAt[1] - H * K * 0.36),
    grab: [ANCHOR[0] * K, Math.max(2, Math.min(H * K * 0.17, headAt[1] * 0.5))],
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
  put('h1', M, y, 'Ponkotsu &middot; Cat skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    `Each eye is a pale green bowl under a thin lid: a pupil only glances (range ${EYE_RANGE}) and stays inside the green, clear of the lid, wherever it looks.`, `width:${PAGE.w - 2 * M}px`);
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

  // Close-ups of single eyes for nine look directions at full range: the pupil must stay inside
  // the pale green, clear of the lid and the outline.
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
<title>Ponkotsu - Cat skin preview</title>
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
const PROFILE = join(tmpdir(), `ponkotsu-render-cat-${process.pid}`);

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
checkEyes();
mkdirSync(SKIN_DIR, { recursive: true });
for (const p of POSES) {
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Cat skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
