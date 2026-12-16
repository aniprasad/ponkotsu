#!/usr/bin/env node
/*
 * Ponkotsu - "Baby Elephant" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/baby-elephant/ (format in
 * docs/skins.md) and design/baby-elephant/preview.html. With --render it also
 * screenshots design/baby-elephant/preview.png with headless Edge (or Chrome
 * via BROWSER=<path>).
 *
 *   node design/baby-elephant/build.mjs [--render]
 *
 * A gentle, warm-grey elephant calf seen from the front: medium round ears,
 * pink freckles on its trunk, little toenails and no clothes. It has no prop:
 * when its head aches it lifts its trunk and sprays cool water over its own
 * head. Every pose shares one 240x240 canvas with the feet resting on y=228
 * (anchor [120, 228]), the same scale as the ducks. Pupils are left out of
 * idle/walk/talk/confused/held: the engine draws them at eyes.positions so they
 * can follow the cursor, and nothing but the plain grey of the face is ever
 * under them, wherever they look (checkEyes() proves it).
 * No shadows or effects ("?", Zzz, sweat, pain lines) are baked in; the water
 * belongs to the trunk.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'baby-elephant');
const SKIN_FROM_PREVIEW = '../../skins/baby-elephant'; // SKIN_DIR relative to preview.html

const W = 240, H = 240;
const GROUND = 228;
const ANCHOR = [120, GROUND];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 6, EYE_RANGE = 5; // engine-drawn pupils (image px): skin.json "eyes"

const C = {
  line: '#5F5550',                      // outlines, brows, closed eyes, creases
  body: '#B8AFA8', legs: '#A69D96',     // warm grey; the legs a shade darker
  inner: '#F2D3BF',                     // inside the ears
  freckle: '#E5AE9C', blush: '#F4A39B',
  nail: '#F7EEE2', nailLine: '#8E827A', // toenails
  tip: '#7D706A',                       // the end of the trunk
  mouth: '#7A3B3B', tongue: '#EE9A92',
  water: '#A9DDF7', waterLine: '#3A8DC4', shine: '#FFFFFF',
  ink: '#2A2320',                       // pupils (eyes.color)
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
// A point `off` px beside the curve at t: to the image right of a curve heading down (and to
// the image left of one heading up).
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
// Turn a point around a centre (degrees, clockwise on screen like SVG's rotate()).
const turn = ([x, y], [cx, cy], deg) => {
  const a = (deg * Math.PI) / 180;
  return [cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a)];
};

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
// Seen from the front: the back legs at the sides, a round body, the front legs planted in
// front of it, the ears behind a big round head and the trunk hanging down the middle. Head
// coordinates are those of the standing pose; poses that move the head wrap it in a
// placement(). `s` is -1 for the image-left side and 1 for the right.
const HEAD = [120, 100, 54];
const BODY = [120, 160, 76, 46];

// Legs are rounded columns with toenails along the bottom. Standing (no `bottom`), the
// outline touches the ground line, `lift` px higher for a stepping foot; `deg` turns the leg
// around the middle of its top (dangling legs).
const LEG_LINE = 3.5;
const BACK_LEG = { w: 26, h: 36, nails: [8, 18] };
const FRONT_LEG = { w: 28, h: 38, nails: [7, 14, 21] };
function leg({ x, w, h, nails, lift = 0, deg = 0, bottom = GROUND - LEG_LINE - lift }) {
  const transform = deg ? `rotate(${n(deg)} ${n(x + w / 2)} ${n(bottom - h)})` : undefined;
  return {
    shape: R(x, bottom - h, w, h, Math.min(w, h) / 2, { transform }),
    nails: nails.map((dx) => E(x + dx, bottom - 2.5, 3.6, 2.6, { transform })),
  };
}
function legs(note, list) {
  const parts = list.map(leg);
  return [
    ...outlined(note, parts.map((p) => p.shape), C.legs, C.line, LEG_LINE),
    ...outlined(`${note}: toenails`, parts.flatMap((p) => p.nails), C.nail, C.nailLine, 0.75),
  ];
}
// [left, right] values for the leg pairs.
const BACK = (lift = [0, 0]) => [50, 164].map((x, i) => ({ ...BACK_LEG, x, lift: lift[i] }));
const FRONT = (lift = [0, 0], deg = [0, 0]) => [88, 124].map((x, i) => ({ ...FRONT_LEG, x, lift: lift[i], deg: deg[i] }));
const body = (b = BODY, transform, note = 'body') => outlined(note, [E(...b, { transform })], C.body, C.line, 4);

// Medium round ears behind the head (it hides their inner halves), pink inside. `rot` tilts
// them outwards, `flare` adds to it per side [left, right].
function ears({ rot = 12, y = 104, flare = [0, 0] } = {}) {
  const t = (s, dx, dy) => at(120 + dx * s, y + dy, (rot + flare[s < 0 ? 0 : 1]) * s);
  return [
    ...outlined('ears', [-1, 1].map((s) => E(0, 0, 30, 36, { transform: t(s, 56, 0) })), C.body, C.line, 3.5),
    '<!-- inside the ears -->',
    `<g fill="${C.inner}">`,
    ...indent([-1, 1].map((s) => E(0, 0, 19, 25, { transform: t(s, 58, 2) }))),
    '</g>',
  ];
}
const head = () => outlined('head', [O(...HEAD)], C.body, C.line, 4);

// ---------------------------------------------------------------- face (head coordinates)
const EYES = [[94, 96], [146, 96]]; // engine pupil centres on the standing head
const BLUSH = [[84, 116, 9, 5.5], [156, 116, 9, 5.5]];
const blush = () => ['<!-- blush -->', `<g fill="${C.blush}" opacity=".55">`, ...indent(BLUSH.map((b) => E(...b))), '</g>'];
// Brows: [left, right], each a quadratic [from, control, to], drawn soft (2.8 wide at 70%).
const BROW_W = 2.8;
const BROWS = {
  calm: [[[84, 82], [94, 78], [104, 82]], [[136, 82], [146, 78], [156, 82]]],
  worried: [[[84, 84], [94, 88], [104, 84]], [[136, 84], [146, 88], [156, 84]]],
  quizzical: [[[84, 82], [94, 80], [104, 82]], [[136, 77], [146, 69], [156, 75]]],
  up: [[[84, 79], [94, 73], [104, 79]], [[136, 79], [146, 73], [156, 79]]],
  sleepy: [[[85, 85], [94, 83], [103, 85]], [[137, 85], [146, 83], [155, 85]]],
};
const quad = ([a, b, c]) => D`M${a[0]} ${a[1]}Q${b[0]} ${b[1]} ${c[0]} ${c[1]}`;
const brows = (list) => ['<!-- brows -->', stroke(list.map(quad).join(''), C.line, BROW_W, { opacity: '.7' })];
const closedEyes = (note = 'eyes closed', sag = 5) =>
  [`<!-- ${note} -->`, stroke(EYES.map(([x, y]) => D`M${x - 7} ${y}Q${x} ${y + sag} ${x + 7} ${y}`).join(''), C.line, 3.2)];
// ">" for the left eye (dir 1) and "<" for the right one (dir -1).
const shut = ([x, y], dir, w = 7.5, h = 8) => D`M${x - dir * w} ${y - h}L${x + dir * w} ${y}L${x - dir * w} ${y + h}`;
const squeezedEyes = () => ['<!-- eyes squeezed shut -->', stroke(shut(EYES[0], 1) + shut(EYES[1], -1), C.line, 4.5)];

// Its mouth sits under the trunk and only shows when the trunk is out of the way: beside it
// when the trunk swings aside (talking, held), below it when the trunk is up (headache).
// `disc` [x, y, r] bounds it, for checkEyes().
const MOUTHS = {
  talk: { d: 'M96 136Q105 134 113 137Q112 148 105 149Q97 148 96 136Z', tongue: [105, 145.5, 4.6, 2.4], disc: [104.5, 142, 10] },
  grin: { d: 'M98 133Q108 137 118 132Q117 148 108 149Q99 147 98 133Z', tongue: [108, 145, 5, 2.5], disc: [108, 140, 11.5] },
  oh: { ellipse: [120, 142, 8, 6], tongue: [120, 145.5, 4.5, 2], disc: [120, 142, 10] },
};
function mouth(kind) {
  const m = MOUTHS[kind];
  const shape = m.d ? P(m.d) : E(...m.ellipse);
  return [...outlined(`mouth (${kind})`, [shape], C.mouth, C.line, 1.5), E(...m.tongue, { fill: C.tongue })];
}

// ---------------------------------------------------------------- the trunk
// A tapering tube (`main`, widths `w`) ending in a tighter curl (`curl`, widths `wc`), with
// pink freckles near the top ([t, offset beside the curve, r]), soft creases across it and
// the opening at the tip. Head coordinates, except the sleeping trunk.
const FRECKLES = [[0.175, -9.6, 2], [0.24, 4.7, 1.7], [0.31, -3, 1.5], [0.1, 8.1, 1.4]];
const TRUNKS = {
  idle: { main: [[120, 112], [120, 136], [115, 152], [118, 164]], w: [26, 19], curl: [[118, 163], [121, 174], [134, 174], [138, 163]], wc: [19, 14] },
  // talking: the lower half swings a little to the right and curls up, so the mouth shows
  talk: { main: [[120, 112], [123, 134], [130, 148], [138, 156]], w: [26, 19], curl: [[137, 155], [145, 163], [158, 161], [159, 148]], wc: [19, 14] },
  // confused: the tip curls back up to rest on its chin
  chin: { main: [[120, 112], [120, 138], [116, 156], [124, 168]], w: [26, 19], curl: [[123, 167], [131, 179], [152, 176], [152, 152]], wc: [19, 14] },
  // held: swung out to the right, tip curled up
  held: { main: [[120, 112], [125, 132], [136, 145], [148, 150]], w: [26, 19], curl: [[147, 150], [160, 155], [170, 146], [166, 135]], wc: [19, 14] },
  // headache: raised over its head, the tip curling over to shower it
  up: {
    main: [[120, 124], [121, 98], [117, 74], [118, 58]], w: [26, 21], curl: [[118, 60], [119, 36], [146, 26], [156, 42]], wc: [21, 15],
    freckles: [[0.21, 8, 2], [0.26, -6, 1.7], [0.37, 1.6, 1.5]], creases: [0.48, 0.66, 0.84], span: [-0.55, 0.55],
  },
};
// The trunk swung around its base (walking: it hangs while the body rocks).
const swing = (tr, deg) => ({
  ...tr,
  main: tr.main.map((p, i) => (i ? turn(p, tr.main[0], deg) : p)),
  curl: tr.curl.map((p) => turn(p, tr.main[0], deg)),
});
function trunk(note, tr) {
  const { main, w: [w0, w1], curl, wc: [c0, c1], freckles = FRECKLES, creases = [0.37, 0.55, 0.7], span = [-0.9, 0.3] } = tr;
  const half = (t) => (w0 + (w1 - w0) * t) / 2;
  const crease = (t) => {
    const [a, b] = span.map((f) => beside(main, t, f * half(t)));
    const [mx, my] = beside(main, t, ((span[0] + span[1]) / 2) * half(t));
    return D`M${a[0]} ${a[1]}Q${mx} ${my + 2.75} ${b[0]} ${b[1]}`;
  };
  const [tx, ty] = curl[3], [dx, dy] = bezDir(curl, 1);
  return [
    ...outlined(note, [P(tube(main, w0, w1)), P(tube(curl, c0, c1))], C.body, C.line, 3),
    '<!-- pink freckles -->',
    `<g fill="${C.freckle}">`,
    ...indent(freckles.map(([t, off, r]) => O(...beside(main, t, off), r))),
    '</g>',
    '<!-- creases -->',
    stroke(creases.map(crease).join(''), C.line, 1.8, { opacity: '.5' }),
    '<!-- the tip -->',
    E(0, 0, c1 * 0.36, c1 * 0.19, { fill: C.tip, transform: at(tx + dx * 2.5, ty + dy * 2.5, (Math.atan2(dy, dx) * 180) / Math.PI + 90) }),
  ];
}

// ---------------------------------------------------------------- cool water (headache)
// The trunk's tip showers the top of its head: three jets and a scatter of drops, the whole
// fan swinging left, centre and right like a garden sprinkler (frames 1, 2, 3; played 1-2-3-2).
const NOZZLE = [157.5, 45]; // in front of the raised trunk's tip
const JETS = [[[3, 7], [6, 15]], [[-3, 7], [-7, 14]], [[8, 5], [16, 10]]]; // from, to (relative to the nozzle)
const SPRAY = [[8, 21, 3.4], [-7, 19, 3], [20, 17, 2.8], [1, 30, 2.6]]; // drops [dx, dy, size]
const dropD = (x, y, s) =>
  D`M${x} ${y - s * 1.5}C${x + s * 0.45} ${y - s * 0.8} ${x + s} ${y - s * 0.2} ${x + s} ${y + s * 0.2}` +
  D`A${s} ${s} 0 0 1 ${x - s} ${y + s * 0.2}C${x - s} ${y - s * 0.2} ${x - s * 0.45} ${y - s * 0.8} ${x} ${y - s * 1.5}Z`;
function water(sweep) {
  const p = ([dx, dy]) => turn([NOZZLE[0] + dx, NOZZLE[1] + dy], NOZZLE, sweep);
  const drops = SPRAY.map(([dx, dy, s]) => [...p([dx, dy]), s]);
  return [
    '<!-- jets of cool water -->',
    stroke(JETS.map(([a, b]) => { const [x1, y1] = p(a), [x2, y2] = p(b); return D`M${x1} ${y1}L${x2} ${y2}`; }).join(''),
      C.waterLine, 2.2, { opacity: '.8' }),
    ...outlined('drops of cool water', drops.map(([x, y, s]) => P(dropD(x, y, s))), C.water, C.waterLine, 1.5),
    `<g fill="${C.shine}" opacity=".9">`,
    ...indent(drops.map(([x, y, s]) => E(0, 0, s * 0.2, s * 0.36, { transform: at(x - s * 0.38, y - s * 0.05, 20) }))),
    '</g>',
  ];
}

// ---------------------------------------------------------------- poses
// Drawing order: back legs, body, front legs, then the head on top (ears, head, face, trunk).
// A pose's face: { ears, brows, eyes (closed ones; open ones are the engine's), mouth, trunk,
// sweep (the headache shower) }.
function headParts({ ears: e, brows: b = BROWS.calm, eyes = [], mouth: m, trunk: tr = TRUNKS.idle, sweep } = {}) {
  return [
    ...ears(e),
    ...head(),
    ...blush(),
    ...brows(b),
    ...eyes,
    ...(m ? mouth(m) : []),
    ...trunk('trunk', tr),
    ...(sweep === undefined ? [] : water(sweep)),
  ];
}
function standing({ face, bodyT, back = BACK(), front = FRONT() } = {}) {
  return [...legs('back legs', back), ...body(BODY, bodyT), ...legs('front legs', front), ...headParts(face)];
}

const FACES = {
  idle: { trunk: TRUNKS.idle },
  talk: { trunk: TRUNKS.talk, mouth: 'talk' },
  // the trunk hangs while the engine rocks the body (it leans frame 1 right), the ear on the
  // stepping side flaps out
  walk: (s) => ({ ears: { flare: s < 0 ? [5, 0] : [0, 5] }, trunk: swing(TRUNKS.idle, -3 * s) }),
  confused: { brows: BROWS.quizzical, trunk: TRUNKS.chin },
  held: { ears: { rot: 20, y: 100 }, brows: BROWS.up, mouth: 'grin', trunk: TRUNKS.held },
};

// Walking: the front and back legs on one side step together while the body rocks up on that
// side; the head stays put. The engine leans frame 1 to the right, so frame 1 lifts the
// image-left legs (s = -1).
function walk(s) {
  const side = (v) => (s < 0 ? [v, 0] : [0, v]);
  return standing({
    face: FACES.walk(s),
    bodyT: `rotate(${-3 * s} 120 160)`,
    back: BACK(side(5)),
    front: FRONT(side(8), side(-3 * s)),
  });
}

// Confused: the head tilts around the neck with one brow arched, and the trunk curls back up
// to rest its tip on its chin ("hmm").
const TILT = placement({ deg: -8, px: 120, py: 150 });
function confused() {
  return [
    ...legs('back legs', BACK()),
    ...body(),
    ...legs('front legs', FRONT()),
    '<!-- head tilted around the neck; everything on it turns with it -->',
    ...group(TILT.svg, headParts(FACES.confused)),
  ];
}

// Headache: ears flared back, brows knitted, eyes squeezed shut, mouth open, and the trunk
// raised over its head, showering it with cool water; the spray sweeps left, centre, right.
const SWEEP = { 1: 12, 2: 0, 3: -12 };
const headache = (frame) => standing({
  face: { ears: { rot: 28, y: 112 }, brows: BROWS.worried, eyes: squeezedEyes(), mouth: 'oh', trunk: TRUNKS.up, sweep: SWEEP[frame] },
});

// Held by the scruff: the head lifts a little, so the engine's grab point (anchor x, 40.8px
// down) pinches the top of its head. Its legs dangle, the ears fan out a little, the trunk
// swings out and curls up, and it beams: being carried is lovely.
const LIFT = placement({ dy: -4 });
function held() {
  return [
    ...legs('back legs (dangling)', [
      { ...BACK_LEG, x: 54, h: 34, bottom: 204, deg: 16 },
      { ...BACK_LEG, x: 160, h: 34, bottom: 204, deg: -16 },
    ]),
    ...body([120, 156, 62, 42]),
    ...legs('front legs (dangling)', [
      { ...FRONT_LEG, x: 90, bottom: 214, deg: 5 },
      { ...FRONT_LEG, x: 122, bottom: 214, deg: -5 },
    ]),
    ...group(LIFT.svg, headParts(FACES.held)),
  ];
}

// Asleep, lying down: tummy on the floor, front feet folded forward, the head lowered and
// tilted a touch with relaxed ears, and the trunk curled up on the floor between its feet.
const DOZE = placement({ dy: 24, deg: 4, py: 190 });
const SLEEP_TRUNK = (() => {
  const [x, y] = DOZE.map([120, 112]); // the trunk's base on the dozing head
  return { main: [[x, y], [x - 1, 165], [118, 195], [120, 208]], w: [26, 19], curl: [[120, 207], [121, 220], [140, 220], [142, 206]], wc: [19, 14] };
})();
function sleep() {
  return [
    ...body([120, 192, 84, 32], undefined, 'body (lying down)'),
    ...legs('front feet (folded forward)', [74, 136].map((x) => ({ x, w: 30, h: 20, nails: [8, 15, 22] }))),
    ...group(DOZE.svg, [...ears({ rot: 6, y: 110 }), ...head(), ...blush(), ...brows(BROWS.sleepy), ...closedEyes('eyes closed', 4)]),
    ...trunk('trunk (curled up on the floor)', SLEEP_TRUNK),
  ];
}

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates; `face` is what's drawn around them (checkEyes). Listed in the engine's state
// order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'standing, gentle, pupils drawn by the engine', draw: () => standing({ face: FACES.idle }),
    pupils: EYES, face: FACES.idle },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => standing({ face: { eyes: closedEyes() } }) },
  { name: 'walk-1', state: 'walk', note: 'left legs stepping, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES,
    face: FACES.walk(-1) },
  { name: 'walk-2', state: 'walk', note: 'right legs stepping, pupils drawn by the engine', draw: () => walk(1), pupils: EYES,
    face: FACES.walk(1) },
  { name: 'talk', state: 'talk', note: 'trunk swung aside, mouth open, pupils drawn by the engine', draw: () => standing({ face: FACES.talk }),
    pupils: EYES, face: FACES.talk },
  { name: 'confused', state: 'confused', note: 'head tilt, one brow up, trunk tip on its chin, pupils drawn by the engine',
    draw: confused, pupils: EYES.map(TILT.map), face: FACES.confused },
  { name: 'headache-1', state: 'headache', note: 'eyes squeezed shut, trunk raised, showering its head (spray to the left)', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'eyes squeezed shut, trunk raised, showering its head (spray straight down)', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'eyes squeezed shut, trunk raised, showering its head (spray to the right)', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'dangling, beaming, pupils drawn by the engine', draw: held, pupils: EYES.map(LIFT.map), face: FACES.held },
  { name: 'sleep', state: 'sleep', note: 'asleep lying down, trunk curled up on the floor', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 5, headache: 6 };

// Looking anywhere (up to EYE_RANGE from its centre), a pupil only ever covers the plain grey of
// the face: the brows, blush, mouth and trunk all stay more than EYE_RADIUS + EYE_RANGE from its
// centre, and so does the edge of the head. Checked in head coordinates, where every pose has
// its pupils at EYES.
const REACH = EYE_RADIUS + EYE_RANGE;
function keepOut(face) { // what's drawn on the face, as discs [x, y, r]
  const discs = [];
  const curve = (p, r, steps = 24) => { for (let i = 0; i <= steps; i++) discs.push([...bez(p, i / steps), r(i / steps)]); };
  const cubic = ([a, b, c]) => [a, [a[0] + (2 / 3) * (b[0] - a[0]), a[1] + (2 / 3) * (b[1] - a[1])],
    [c[0] + (2 / 3) * (b[0] - c[0]), c[1] + (2 / 3) * (b[1] - c[1])], c];
  for (const brow of face.brows ?? BROWS.calm) curve(cubic(brow), () => BROW_W / 2);
  const tr = face.trunk;
  curve(tr.main, (t) => (tr.w[0] + (tr.w[1] - tr.w[0]) * t) / 2 + 3);
  curve(tr.curl, (t) => (tr.wc[0] + (tr.wc[1] - tr.wc[0]) * t) / 2 + 3);
  for (const [x, y, rx, ry] of BLUSH) for (let i = 0; i <= 8; i++) discs.push([x - rx + ry + ((rx - ry) * 2 * i) / 8, y, ry]);
  if (face.mouth) discs.push(MOUTHS[face.mouth].disc);
  return discs;
}
function checkEyes() {
  for (const p of POSES.filter((q) => q.pupils)) {
    const discs = keepOut(p.face);
    const rooms = EYES.map(([x, y]) =>
      Math.min(HEAD[2] - Math.hypot(x - HEAD[0], y - HEAD[1]), ...discs.map(([cx, cy, r]) => Math.hypot(x - cx, y - cy) - r)) - REACH);
    console.log(`eye check, ${p.name}: looking anywhere, the pupils stay ${rooms.map(n).join(' / ')}px clear of everything but the face (must be > 0)`);
    if (!rooms.every((room) => room > 0)) throw new Error(`a pupil can run into something (${p.name})`);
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
    '  "name": "Baby Elephant",',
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
  put('h1', M, y, 'Ponkotsu &middot; Baby Elephant skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    'Nothing but the plain grey of the face is ever inside a ring, so wherever a pupil looks it sits on the face.', `width:${PAGE.w - 2 * M}px`);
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

  // Close-ups of single eyes for nine look directions at full range: the pupil must only ever
  // cover the grey of the face, never the brows, blush, trunk or the edge of the head.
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
<title>Ponkotsu - Baby Elephant skin preview</title>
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
const PROFILE = join(tmpdir(), `ponkotsu-render-baby-elephant-${process.pid}`);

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
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Baby Elephant skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
