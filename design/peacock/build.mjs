#!/usr/bin/env node
/*
 * Ponkotsu - "Peacock" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/peacock/ (format in
 * docs/skins.md) and design/peacock/preview.html. With --render it also
 * screenshots design/peacock/preview.png with headless Edge (or Chrome via
 * BROWSER=<path>).
 *
 *   node design/peacock/build.mjs [--render]
 *
 * A chubby sapphire peacock, seen from the front: a dramatic show-off with
 * lashes, heavy smug lids, a three-feather crest and a jewelled sleep mask
 * pushed up on its forehead. Its green eye-spot tail stays folded into a train
 * in every standing pose and fans out only when it's picked up. In a headache
 * the mask comes down over its eyes and it swoons, theatrically. Every pose
 * shares one 240x240 canvas with the feet resting on y=228 (anchor [120, 228]),
 * the same scale as the ducks. Pupils are left out of idle/walk/talk/confused/
 * held: the engine draws them at eyes.positions so they can follow the cursor.
 * Each one sits on a pale eye patch under a heavy lid and, wherever it looks,
 * stays on the patch, below the lid (checkEyes() proves it).
 * No shadows or effects ("?", Zzz, sweat, sparkles) are baked in.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'peacock');
const SKIN_FROM_PREVIEW = '../../skins/peacock'; // SKIN_DIR relative to preview.html

const W = 240, H = 240;
const GROUND = 228;
const ANCHOR = [120, GROUND];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 5.5, EYE_RANGE = 3; // engine-drawn pupils (image px): skin.json "eyes"

const C = {
  line: '#234C86',                      // outlines, crest stems
  body: '#4F8EDB', belly: '#79AEEA',    // sapphire
  patch: '#E6F0FF', blush: '#F59AB8',   // pale eye patches, cheeks
  ink: '#1C2440',                       // pupils (eyes.color)
  lash: '#1F2E52',                      // lids and lashes
  beak: '#F1D4A2', beakLine: '#A8834A', mouth: '#5A2440',
  wing: '#3FAE96', wingLine: '#1F6B5C',
  tail: '#5DBB86', tailLine: '#25704D', gold: '#EBC55E', teal: '#2EA3B8', navy: '#23407F',
  crest: '#33B39A',
  feet: '#C9B49A', feetLine: '#7F6A50',
  mask: '#B4579E', maskLine: '#6E2C60', trim: '#F4C95D', gem1: '#FF86AC', gem2: '#7FE3EA', shine: '#FFFFFF',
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
// A chubby peacock standing up, seen from the front: one outline around its head and body, a
// paler chest, small feet, folded teal wings and the green tail trailing behind it as a train.
// Head coordinates are those of the standing pose (crown y=44, eyes y=103); poses that move
// the head wrap its parts in a placement(). `s` is -1 for the image-left side and 1 for the right.
const HEAD = [120, 96, 52];
const BODY = [120, 164, 56, 52];
function silhouette({ headT, bodyT, body = BODY } = {}) {
  return outlined('head and body', [moved(bodyT, [E(...body)]), moved(headT, [O(...HEAD)])], C.body, C.line, 4);
}
const BELLY = [120, 178, 34, 30];
const belly = (b = BELLY, transform) => ['<!-- chest -->', E(...b, { fill: C.belly, transform })];

// Small feet. [s, lift, deg, dx]: unlifted, the outline's lowest point is on the ground line.
const FOOT_Y = GROUND - 2 - 6;
function feet(list, note = 'feet', { x = 18, y = FOOT_Y, rx = 12, ry = 6 } = {}) {
  return outlined(note, list.map(([s, lift = 0, deg = 0, dx = 0]) =>
    E(0, 0, rx, ry, { transform: at(120 + (x + dx) * s, y - lift, deg * s) })), C.feet, C.feetLine, 2);
}

// Wings: folded ovals at its sides (64px long). Raised, a wing keeps that shape language: a
// teardrop, widest where it joins the shoulder (root) and tapering to a soft point (tip), with
// three small feather scallops along one edge at the tip (`side`, 1 or -1, picks the edge).
const WING = (s, { x = 52, y = 166, deg = 10, rx = 15, ry = 32 } = {}) =>
  E(0, 0, rx, ry, { transform: at(120 + x * s, y, deg * s) });
const wingD = (L, w) =>
  D`M0 0C${w * 0.6} 0 ${w} ${w * 0.45} ${w} ${w}C${w} ${L * 0.45} ${w * 0.45} ${L * 0.8} 0 ${L}` +
  D`C${-w * 0.45} ${L * 0.8} ${-w} ${L * 0.45} ${-w} ${w}C${-w} ${w * 0.45} ${-w * 0.6} 0 0 0Z`;
function raisedWing(root, tip, { w = 14, side = 1 } = {}) {
  const L = Math.hypot(tip[0] - root[0], tip[1] - root[1]);
  const deg = (Math.atan2(tip[1] - root[1], tip[0] - root[0]) * 180) / Math.PI - 90; // the wing's own +y points at the tip
  const edge = [[0, L], [side * 0.45 * w, 0.8 * L], [side * w, 0.45 * L], [side * w, w]]; // tip to the widest point
  const scallops = [[0.07, 4], [0.19, 4.5], [0.32, 5]].map(([t, r]) => O(...bez(edge, t), r));
  return moved(at(root[0], root[1], deg), [P(wingD(L, w)), ...scallops]);
}
const wings = (note, shapes) => outlined(note, shapes, C.wing, C.wingLine, 3);

// ---------------------------------------------------------------- the tail
// A gold, teal and navy eye spot on a feather, s = size, turned by deg.
const eyeSpot = (x, y, s, deg) => group(at(x, y, deg), [
  E(0, 0, s * 1.15, s * 1.4, { fill: C.gold }),
  E(0, s * 0.1, s * 0.75, s * 0.95, { fill: C.teal }),
  E(0, s * 0.2, s * 0.42, s * 0.52, { fill: C.navy }),
]);
// Folded, the tail trails behind it as a train (swaying when it walks, resting when it sleeps).
const TRAINS = {
  idle: { d: 'M134 158C172 144 216 168 222 200C225 216 212 224 192 224L142 220Z',
    lines: 'M150 172Q188 182 212 210M146 188Q176 196 196 220', spots: [[200, 184, 6.5, -30], [204, 206, 5.5, -40]] },
  up: { d: 'M134 158C172 142 218 160 224 192C227 208 214 218 194 220L142 218Z',
    lines: 'M150 170Q188 178 214 202M146 186Q176 192 198 214', spots: [[202, 178, 6.5, -30], [206, 200, 5.5, -40]] },
  down: { d: 'M134 160C170 150 214 174 220 204C222 218 210 225 190 225L142 222Z',
    lines: 'M150 174Q186 186 210 214M146 190Q174 198 194 222', spots: [[198, 190, 6.5, -30], [202, 210, 5.5, -40]] },
  rest: { d: 'M140 190C176 186 214 198 226 212C232 222 222 225 204 225L146 222Z',
    lines: 'M154 200Q190 204 216 216M150 212Q176 216 196 222', spots: [[208, 210, 6, -60], [186, 216, 5, -75]] },
};
const train = ({ d, lines, spots }, note = 'tail, folded into a train') => [
  ...outlined(note, [P(d)], C.tail, C.tailLine, 3),
  '<!-- feather lines -->',
  stroke(lines, C.tailLine, 1.6, { opacity: '.35' }),
  '<!-- eye spots -->',
  ...spots.flatMap((spot) => eyeSpot(...spot)),
];
// Fanned out (only when it's picked up): a half wheel of feathers behind it, each tipped with
// an eye spot. Natural greens and golds; no rainbow.
function fan() {
  const pt = (deg, r) => [120 + r * Math.cos((deg * Math.PI) / 180), 150 + r * Math.sin((deg * Math.PI) / 180)];
  const angles = Array.from({ length: 11 }, (_, i) => 195 + i * 15);
  const [a0, a1] = [pt(190, 98), pt(350, 98)];
  return [
    ...outlined('tail, fanned out', [P(D`M120 150L${a0[0]} ${a0[1]}A98 98 0 0 1 ${a1[0]} ${a1[1]}Z`),
      ...angles.map((a) => O(...pt(a, 100), 14))], C.tail, C.tailLine, 3),
    '<!-- feather shafts -->',
    stroke(angles.map((a) => { const [p, q] = [pt(a, 30), pt(a, 82)]; return D`M${p[0]} ${p[1]}L${q[0]} ${q[1]}`; }).join(''),
      C.tailLine, 1.6, { opacity: '.35' }),
    '<!-- eye spots -->',
    ...angles.flatMap((a) => eyeSpot(...pt(a, 97), 7.5, a + 90)),
  ];
}

// ---------------------------------------------------------------- face (head coordinates)
// Curves are lists of quadratic pieces [[x0, y0], [cx, cy], [x1, y1]], drawn with quadD() and
// sampled with qpt() (the lashes, the eye check).
const qpt = ([a, c, b], t) => [0, 1].map((k) => (1 - t) * (1 - t) * a[k] + 2 * t * (1 - t) * c[k] + t * t * b[k]);
function quadD(pieces, close = false) {
  let d = '', end = null;
  for (const [a, c, b] of pieces) {
    if (!end || end[0] !== a[0] || end[1] !== a[1]) d += D`M${a[0]} ${a[1]}`;
    d += D`Q${c[0]} ${c[1]} ${b[0]} ${b[1]}`;
    end = b;
  }
  return close ? `${d}Z` : d;
}
const side = (s, points) => points.map(([x, y]) => [s < 0 ? x : W - x, y]); // left-eye points, for side s

const EYES = [[101, 103], [139, 103]]; // engine pupil centres under the smug lids (idle/walk/talk)
const OPEN_EYES = [[101, 101], [139, 101]]; // ...under raised lids (held)
const PATCHES = [[100, 100], [140, 100]]; // pale eye patches, 15 x 13
const BLUSH = [[87, 114], [153, 114]];
// Lid lines of the left eye, outer corner to inner corner. Smug: heavy and low. Open: raised.
const LIDS = {
  smug: [[85, 98], [101, 85], [116, 97]],
  open: [[85, 95], [101, 82], [116, 94]],
};
const CLOSED = [[85, 101], [101, 109], [116, 100]];
const LASHES = [[0.1, 6, -4], [0.25, 4.2, -5.6]]; // [t on the lid, dx outward, dy]
const lashD = (q, s, flip = 1) =>
  LASHES.map(([t, lx, ly]) => { const [x, y] = qpt(q, t); return D`M${x} ${y}L${x + lx * s} ${y + ly * flip}`; }).join('');

// An open eye: the pale patch, the lid (body colour) covering it above the lid line, the lid
// line and two lashes at the outer corner. The engine draws the pupil.
function openEye(s, kind) {
  const q = side(s, LIDS[kind]), [a, c, b] = q, [px, py] = PATCHES[s < 0 ? 0 : 1];
  const cap = D`M${a[0] + s} ${a[1]}L${a[0]} ${a[1]}Q${c[0]} ${c[1]} ${b[0]} ${b[1]}L${b[0] - s} ${b[1]}` +
    D`L${b[0] - s} ${py - 16}L${a[0] + s} ${py - 16}Z`;
  return [
    `<!-- ${s < 0 ? 'left' : 'right'} eye, ${kind} lid (the engine draws the pupil) -->`,
    E(px, py, 15, 13, { fill: C.patch }),
    P(cap, { fill: C.body }),
    stroke(quadD([q]), C.lash, 3.4),
    stroke(lashD(q, s), C.lash, 2.4),
  ];
}
const closedEyes = () => [-1, 1].flatMap((s) => {
  const q = side(s, CLOSED);
  return [`<!-- ${s < 0 ? 'left' : 'right'} eye closed -->`, stroke(quadD([q]), C.lash, 3.4), stroke(lashD(q, s, -1), C.lash, 2.4)];
});

// The beak: shut, or open (talking, wailing).
const BEAK = [[[112, 110], [120, 105], [128, 110]], [[128, 110], [125, 119], [120, 123]], [[120, 123], [115, 119], [112, 110]]];
const UPPER_BEAK = [[[112, 111], [120, 106], [128, 111]], [[128, 111], [125, 119], [120, 122]], [[120, 122], [115, 119], [112, 111]]];
const LOWER_BEAK = [[[114, 127], [120, 125], [126, 127]], [[126, 127], [123, 133], [120, 134]], [[120, 134], [117, 133], [114, 127]]];
const MOUTH = [120, 124, 7, 5];
const beak = (kind = 'shut') => (kind === 'open'
  ? [
    ...outlined('open beak: lower half', [P(quadD(LOWER_BEAK, true))], C.beak, C.beakLine, 1.5),
    ...outlined('open beak: mouth', [E(...MOUTH)], C.mouth, C.beakLine, 1.25),
    ...outlined('open beak: upper half', [P(quadD(UPPER_BEAK, true))], C.beak, C.beakLine, 2),
  ]
  : outlined('beak', [P(quadD(BEAK, true))], C.beak, C.beakLine, 2));

// Eyes (unless the mask is down over them), cheeks and beak.
function face({ lids = ['smug', 'smug'], beakKind = 'shut', closed = false, maskDown = false } = {}) {
  const eyes = maskDown ? [] : closed ? closedEyes() : [-1, 1].flatMap((s, i) => openEye(s, lids[i]));
  return [
    ...eyes,
    '<!-- cheeks -->',
    `<g fill="${C.blush}" opacity=".65">`,
    ...indent(BLUSH.map(([x, y]) => E(x, y, 7, 4.5))),
    '</g>',
    ...beak(beakKind),
  ];
}

// ---------------------------------------------------------------- crest and mask
// Three crest feathers on stems; deg turns them around their base (120, 46).
const crest = (deg = 0, note = 'crest') => [
  `<!-- ${note} -->`,
  ...group(deg ? `rotate(${n(deg)} 120 46)` : '', [
    stroke('M115 46L103 20M120 45L120 14M125 46L137 20', C.line, 3),
    ...outlined('crest tips', [E(0, 0, 5, 7, { transform: at(101, 16, -24) }), E(120, 10, 5, 7), E(0, 0, 5, 7, { transform: at(139, 16, 24) })],
      C.crest, C.line, 1.5),
    `<g fill="${C.navy}">`,
    ...indent([O(101, 17, 2), O(120, 11, 2), O(139, 17, 2)]),
    '</g>',
  ]),
];
// The jewelled sleep mask: pushed up on its forehead, or pulled down over its eyes.
const MASK_D = 'M78 64Q78 50 98 50Q112 50 120 56Q128 50 142 50Q162 50 162 64Q162 78 142 78Q130 78 120 72Q110 78 98 78Q78 78 78 64Z';
const MASK_DOWN = 36;
const mask = (down = false) => [
  `<!-- jewelled sleep mask, ${down ? 'pulled down over its eyes' : 'pushed up on its forehead'} -->`,
  ...group(down ? `translate(0 ${MASK_DOWN})` : '', [
    ...outlined('mask', [P(MASK_D)], C.mask, C.maskLine, 2.5),
    '<!-- gold trim -->',
    stroke(MASK_D, C.trim, 2),
    ...outlined('pink jewels', [O(98, 63, 3.4), O(142, 63, 3.4)], C.gem1, C.maskLine, 0.8),
    ...outlined('centre jewel', [P('M120 58L124.5 64L120 70L115.5 64Z')], C.gem2, C.maskLine, 0.8),
    '<!-- glints -->',
    `<g fill="${C.shine}">`,
    ...indent([O(96.8, 61.8, 1), O(140.8, 61.8, 1), O(119, 61.5, 1)]),
    '</g>',
  ]),
];
// Everything that moves with the head.
const headParts = ({ lids, beakKind, closed, maskDown = false, crestDeg = 0 } = {}) =>
  [...face({ lids, beakKind, closed, maskDown }), ...crest(crestDeg), ...mask(maskDown)];

// ---------------------------------------------------------------- poses
// Drawing order: the tail and the feet behind the body, the outlined silhouette, the chest,
// the wings, then the head (eyes, cheeks, beak, crest, mask). Raised wings go on top.
function standing({ lids, beakKind, closed } = {}) {
  return [
    ...train(TRAINS.idle),
    ...feet([[-1], [1]]),
    ...silhouette(),
    ...belly(),
    ...wings('folded wings', [WING(-1), WING(1)]),
    ...headParts({ lids, beakKind, closed }),
  ];
}

// Strutting: one foot steps up and out while the body rocks over the other one and the train
// sways; the head stays put. The engine leans frame 1 to the right, so frame 1 lifts the
// image-left foot (s = -1).
function walk(s) {
  const bodyT = `rotate(${-3 * s} 120 168)`;
  return [
    ...train(s < 0 ? TRAINS.up : TRAINS.down, `tail, folded into a train (swaying ${s < 0 ? 'up' : 'down'})`),
    ...feet([[s, 7, -12, 3], [-s]], 'feet (one stepping)'),
    ...silhouette({ bodyT }),
    ...belly(BELLY, bodyT),
    ...group(bodyT, wings('folded wings', [WING(-1), WING(1)])),
    ...headParts(),
  ];
}

// Confused: the head tilts onto the tip of its left wing, that eye narrowed and the other one
// wide, as if to say "I beg your pardon?"
const TILT = placement({ deg: -8, px: 120, py: 150 });
const CONFUSED_LIDS = ['smug', 'open'];
const CONFUSED_EYES = [EYES[0], OPEN_EYES[1]]; // head coordinates
function confused() {
  return [
    ...train(TRAINS.idle),
    ...feet([[-1], [1]]),
    ...silhouette({ headT: TILT.svg }),
    ...belly(),
    '<!-- head tilted; everything on it turns with it -->',
    ...group(TILT.svg, headParts({ lids: CONFUSED_LIDS })),
    ...wings('wings (the left one under its chin)', [raisedWing([66, 176], TILT.map([115, 132]), { side: -1 }), WING(1)]),
  ];
}

// Headache, theatrically: the mask pulled down over its eyes, beak open in a wail and the back
// of its right wingtip laid against its brow from the side (the wing rising from the shoulder
// in front of its body), while the left wing flings out low, out and high (played 1-2-3-2) and
// the crest droops less as the flourish rises.
const SHOULDERS = [[64, 154], [176, 154]];
const HEADACHE = {
  1: { crest: -24, note: 'low', fling: [14, 194], brow: [153, 80] },
  2: { crest: -18, note: 'out', fling: [14, 114], brow: [151, 77] },
  3: { crest: -12, note: 'high', fling: [36, 86], brow: [153, 80] },
};
function headache(frame) {
  const f = HEADACHE[frame];
  return [
    ...train(TRAINS.idle),
    ...feet([[-1], [1]]),
    ...silhouette(),
    ...belly(),
    ...headParts({ beakKind: 'open', maskDown: true, crestDeg: f.crest }),
    ...wings(`wings (the right one to its brow, the left flung out ${f.note})`,
      [raisedWing(SHOULDERS[0], f.fling), raisedWing(SHOULDERS[1], f.brow, { side: -1 })]),
  ];
}

// Held by the scruff (the grab point is on its crown, between the crest stems): its moment to
// shine. The tail fans out behind it, wings spread, eyes wide, beak open, feet dangling.
function held() {
  return [
    ...fan(),
    ...feet([[-1, 0, -8], [1, 0, -8]], 'feet (dangling)', { x: 16, y: 222, rx: 6.5, ry: 10 }),
    ...silhouette(),
    ...belly(),
    ...wings('wings (spread: ta-da!)', [-1, 1].map((s) => WING(s, { x: 58, y: 158, deg: -25 }))),
    ...headParts({ lids: ['open', 'open'], beakKind: 'open' }),
  ];
}

// Asleep, sitting down for its beauty sleep: the sleep mask over its eyes, head lowered and
// tilted, crest drooping, wings folded and the train resting on the floor.
const DOZE = placement({ dy: 14, deg: 5, py: 190 });
function sleep() {
  return [
    ...train(TRAINS.rest, 'tail, folded into a train (resting on the floor)'),
    ...silhouette({ headT: DOZE.svg, body: [120, 182, 60, 42] }),
    ...belly([120, 192, 38, 26]),
    ...wings('folded wings', [-1, 1].map((s) => WING(s, { x: 54, y: 186, deg: 14, ry: 28 }))),
    ...group(DOZE.svg, headParts({ maskDown: true, crestDeg: 28 })),
  ];
}

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates. Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'standing, smug, mask on its forehead, pupils drawn by the engine', draw: () => standing(), pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => standing({ closed: true }) },
  { name: 'walk-1', state: 'walk', note: 'strutting, left foot up, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'strutting, right foot up, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'beak open, pupils drawn by the engine', draw: () => standing({ beakKind: 'open' }), pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilted onto a wingtip, one eye narrowed, pupils drawn by the engine',
    draw: confused, pupils: CONFUSED_EYES.map(TILT.map) },
  { name: 'headache-1', state: 'headache', note: 'mask over its eyes, swooning, wing flung low', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'mask over its eyes, swooning, wing flung out', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'mask over its eyes, swooning, wing flung high', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'tail fanned out, wings spread, delighted, pupils drawn by the engine', draw: held, pupils: OPEN_EYES },
  { name: 'sleep', state: 'sleep', note: 'beauty sleep, sitting, mask over its eyes', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 6, headache: 6 };

// Looking anywhere (up to EYE_RANGE from its centre), each pupil stays on its pale patch, below
// the lid line and clear of the cheeks and beak. All of those move with the head, so this
// checks head coordinates, once for each face the engine draws pupils on.
function checkEyes() {
  const R = EYE_RADIUS + EYE_RANGE;
  const ring = ([cx, cy, rx, ry]) => Array.from({ length: 120 }, (_, i) =>
    [cx + rx * Math.cos((i * Math.PI) / 60), cy + ry * Math.sin((i * Math.PI) / 60)]);
  const curve = (pieces) => pieces.flatMap((q) => Array.from({ length: 41 }, (_, i) => qpt(q, i / 40)));
  const cheeks = BLUSH.flatMap(([x, y]) => ring([x, y, 7, 4.5]));
  const beaks = { shut: [[curve(BEAK), 2]], open: [[curve(UPPER_BEAK), 2], [curve(LOWER_BEAK), 1.5], [ring(MOUTH), 1.25]] };
  const sets = [
    ['idle/walk/talk', ['smug', 'smug'], EYES, ['shut', 'open']],
    ['confused', CONFUSED_LIDS, CONFUSED_EYES, ['shut']],
    ['held', ['open', 'open'], OPEN_EYES, ['open']],
  ];
  for (const [label, lids, pupils, beakKinds] of sets) {
    pupils.forEach(([x, y], i) => {
      const s = i ? 1 : -1;
      const keepOut = [
        ['eye patch edge', ring([...PATCHES[i], 15, 13]), 0],
        ['lid', curve([side(s, LIDS[lids[i]])]), 1.7],
        ['cheek', cheeks, 0],
        ...beakKinds.flatMap((k) => beaks[k].map(([pts, pad]) => ['beak', pts, pad])),
      ];
      const [what, room] = keepOut
        .map(([name, pts, pad]) => [name, Math.min(...pts.map(([px, py]) => Math.hypot(px - x, py - y))) - pad - R])
        .reduce((a, b) => (b[1] < a[1] ? b : a));
      console.log(`eye check, ${label}, ${i ? 'right' : 'left'} eye: looking anywhere, the pupil stays ${n(room)}px clear (nearest: ${what}; must be > 0)`);
      if (!(room > 0)) throw new Error(`a pupil can touch the ${what} (${label})`);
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
    '  "name": "Peacock",',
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
  put('h1', M, y, 'Ponkotsu &middot; Peacock skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    'Each pupil stays on its pale eye patch wherever it looks, below the heavy lid and clear of the cheeks and beak.', `width:${PAGE.w - 2 * M}px`);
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
  // on its pale eye patch, never touching the lid or anything else.
  const Z = 4, tile = [36, 34];
  put('h2', M, y, `Eyes at ${Z}&times; for nine look directions at full range (${EYE_RANGE}px): ` +
    'up-left, up, up-right, left, centre, right, down-left, down, down-right');
  y += 26;
  const dirs = [[-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  const closeups = [
    ['idle', 'idle / walk, left eye', EYES[0]],
    ['talk', 'talk, right eye', EYES[1]],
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
<title>Ponkotsu - Peacock skin preview</title>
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
const PROFILE = join(tmpdir(), `ponkotsu-render-peacock-${process.pid}`);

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
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Peacock skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
