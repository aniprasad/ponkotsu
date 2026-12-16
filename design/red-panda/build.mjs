#!/usr/bin/env node
/*
 * Ponkotsu - "Red Panda" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/red-panda/ (format in
 * docs/skins.md) and design/red-panda/preview.html. With --render it also
 * screenshots design/red-panda/preview.png with headless Edge (or Chrome via
 * BROWSER=<path>).
 *
 *   node design/red-panda/build.mjs [--render]
 *
 * A curious, clumsy rust-red cub sitting up, seen from the front: natural white
 * cheek, brow and muzzle markings, russet tear marks, dark legs and belly and a
 * big ringed tail. It holds a frosty green apple, which goes on its head when
 * its head aches. No clothes, no swirls. Every pose shares one 240x240 canvas
 * with the feet resting on y=228 (anchor [120, 228]), the same scale as the
 * ducks. Pupils are left out of idle/walk/talk/confused/held: the engine draws
 * them at eyes.positions so they can follow the cursor, and nothing but the
 * plain fur of its face is ever under them, wherever they look (checkEyes()
 * proves it). Raised legs keep the shape of the resting ones.
 * No shadows or effects ("?", Zzz, sweat, pain lines) are baked in.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'red-panda');
const SKIN_FROM_PREVIEW = '../../skins/red-panda'; // SKIN_DIR relative to preview.html

const W = 240, H = 240;
const GROUND = 228;
const ANCHOR = [120, GROUND];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 6, EYE_RANGE = 5; // engine-drawn pupils (image px): skin.json "eyes"

const C = {
  line: '#7A3A1A',                       // outlines
  fur: '#D8723E',                        // rust red
  dark: '#5A3326', darkLine: '#3A2018',  // legs and belly; their outlines, mouth lines, closed eyes
  white: '#FFF6EA',                      // cheeks, brow spots, muzzle, inside the ears
  earIn: '#8A3F1F', tear: '#A84E24', ring: '#F2B07A',
  nose: '#2E1A12', blush: '#F48C7C', mouth: '#6E2A2A', tongue: '#E98A7E',
  apple: '#9ED36A', appleLine: '#4E8A2A', appleHi: '#E9F7C8', stem: '#6B4A2A', appleLeaf: '#5DAA4A', frost: '#FFFFFF',
  ink: '#2A1810',                        // pupils (eyes.color)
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
// An ellipse turned `deg` around its own centre.
const oval = (x, y, rx, ry, deg = 0) => E(0, 0, rx, ry, { transform: at(x, y, deg) });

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
// Sitting up, seen from the front: the ringed tail curling up behind it on the right, dark
// hind feet, a round body with a dark belly, a wide head with big pointed ears, and short dark
// front legs holding the apple to its chest. Head coordinates are those of the sitting pose;
// poses that move the head wrap it in a placement(). Lists of two are [left, right].
const EAR = ['M66 78Q58 44 74 34Q90 30 104 52Z', 'M174 78Q182 44 166 34Q150 30 136 52Z'];
const EAR_WHITE = ['M72 70Q67 48 78 41Q89 39 97 53Z', 'M168 70Q173 48 162 41Q151 39 143 53Z'];
const EAR_DARK = ['M78 63Q75 50 82 46Q88 45 92 54Z', 'M162 63Q165 50 158 46Q152 45 148 54Z'];
const EAR_BASE = [[85, 60], [155, 60]]; // an ear turns around its base
const HEAD = [120, 100, 62, 52];
const BODY = [120, 166, 50, 46];
const BELLY = [120, 190, 30, 20];

// The big ringed tail: a tapering tube with three pale rings across it (clipped to it).
function tail(p, w0, w1, note = 'ringed tail') {
  const d = tube(p, w0, w1);
  const rings = [0.3, 0.55, 0.8].map((t) => {
    const [x, y] = bez(p, t), [dx, dy] = bezDir(p, t);
    return D`M${x - dy * 26} ${y + dx * 26}L${x + dy * 26} ${y - dx * 26}`;
  }).join('');
  return [
    ...outlined(note, [P(d)], C.fur, C.line, 3.5),
    `<clipPath id="tail"><path d="${d}"/></clipPath>`,
    `<!-- ${note}: pale rings -->`,
    '<g clip-path="url(#tail)">',
    ...indent([stroke(rings, C.ring, 9)]),
    '</g>',
  ];
}
const TAIL = [[146, 204], [198, 214], [220, 170], [196, 138]]; // curling up behind it (30 -> 22 wide)
const TAIL_UP = [[148, 200], [206, 206], [228, 150], [196, 122]]; // headache: raised (34 -> 24)
const TAIL_HELD = [[148, 190], [190, 196], [210, 208], [214, 222]]; // held: hanging (28 -> 20)
const TAIL_SLEEP = [[150, 206], [204, 214], [224, 180], [200, 160]]; // asleep: curled behind (28 -> 21)

// Dark hind feet, flat on the floor (outline on the ground line). [s, lift].
const hindFeet = (list = [[-1], [1]], note = 'hind feet') =>
  outlined(note, list.map(([s, lift = 0]) => E(120 + 22 * s, GROUND - 3 - 9 - lift, 16, 9)), C.dark, C.darkLine, 3);
function body({ b = BODY, belly = BELLY, bodyT } = {}) {
  return [
    ...outlined('body', [E(...b, { transform: bodyT })], C.fur, C.line, 4),
    ...(belly ? ['<!-- dark belly -->', E(...belly, { fill: C.dark, transform: bodyT })] : []),
  ];
}
// Front legs are short dark ovals; every pose uses the same shape, holding the apple, pressing
// its cheeks or dangling.
const legs = (shapes, note) => outlined(note, shapes, C.dark, C.darkLine, 3);
const HOLDING = (dy = 0) => [oval(93, 160 + dy, 10, 18, -40), oval(147, 160 + dy, 10, 18, 40)];

// ---------------------------------------------------------------- face (head coordinates)
// The white markings sit a touch further from the eyes than in the concept (cheeks lower and
// wider apart, brow spots higher, tear marks starting lower, muzzle lower), so a pupil looking
// anywhere only ever covers fur.
const EYES = [[96, 98], [144, 98]]; // engine pupil centres on the sitting head
const CHEEKS = [[74, 116, 15, 17], [166, 116, 15, 17]];
const BROW_SPOTS = [[95, 78, 9, 6], [145, 78, 9, 6]];
const MUZZLE = [120, 124, 26, 20];
const TEARS = [[[100, 112], [102, 121], [105, 129]], [[140, 112], [138, 121], [135, 129]]]; // quadratics, 5 wide
const BLUSH = [[74, 123, 8, 5], [166, 123, 8, 5]];
const quad = ([a, b, c]) => D`M${a[0]} ${a[1]}Q${b[0]} ${b[1]} ${c[0]} ${c[1]}`;

function head({ ears = [0, 0] } = {}) {
  const earT = (i) => (ears[i] ? `rotate(${n(ears[i])} ${EAR_BASE[i].join(' ')})` : undefined);
  return [
    ...outlined('ears and head', [P(EAR[0], { transform: earT(0) }), P(EAR[1], { transform: earT(1) }), E(...HEAD)], C.fur, C.line, 4),
    '<!-- inside the ears -->',
    `<g fill="${C.white}">`,
    ...indent(EAR_WHITE.map((d, i) => P(d, { transform: earT(i) }))),
    '</g>',
    `<g fill="${C.earIn}">`,
    ...indent(EAR_DARK.map((d, i) => P(d, { transform: earT(i) }))),
    '</g>',
    '<!-- white cheeks, brow spots and muzzle -->',
    `<g fill="${C.white}">`,
    ...indent([...CHEEKS, ...BROW_SPOTS, MUZZLE].map((e) => E(...e))),
    '</g>',
    '<!-- russet tear marks -->',
    stroke(TEARS.map(quad).join(''), C.tear, 5),
    '<!-- blush -->',
    `<g fill="${C.blush}" opacity=".55">`,
    ...indent(BLUSH.map((b) => E(...b))),
    '</g>',
    '<!-- nose -->',
    E(120, 116, 7, 5, { fill: C.nose }),
    O(117.6, 114.4, 1.6, { fill: '#FFFFFF', opacity: '.85' }),
  ];
}
const closedEyes = (note = 'eyes closed', sag = 5) =>
  [`<!-- ${note} -->`, stroke(EYES.map(([x, y]) => D`M${x - 7.5} ${y}Q${x} ${y + sag} ${x + 7.5} ${y}`).join(''), C.darkLine, 3.2)];
// ">" for the left eye (dir 1) and "<" for the right one (dir -1).
const shut = ([x, y], dir, w = 7.5, h = 8) => D`M${x - dir * w} ${y - h}L${x + dir * w} ${y}L${x - dir * w} ${y + h}`;
const squeezedEyes = () => ['<!-- eyes squeezed shut -->', stroke(shut(EYES[0], 1) + shut(EYES[1], -1), C.darkLine, 4.5)];
function mouth(kind = 'smile') {
  switch (kind) {
    case 'talk':
      return [...outlined('open mouth', [P('M113.5 124Q120 122.5 126.5 124Q125.5 134 120 135Q114.5 134 113.5 124Z')], C.mouth, C.darkLine, 1.2),
        E(120, 131.6, 4, 2, { fill: C.tongue })];
    case 'oh': // pained
      return outlined('mouth (open, pained)', [E(120, 130, 7, 5.5)], C.mouth, C.darkLine, 1.25);
    case 'ooh': // curious
      return outlined('mouth (a curious little "o")', [E(120, 129, 4.2, 3.8)], C.mouth, C.darkLine, 1.2);
    case 'hmm':
      return ['<!-- mouth (hmm) -->', stroke('M113 126Q116.5 122.5 120 125Q123.5 128 127 124.5', C.darkLine, 2.4)];
    default:
      return ['<!-- mouth -->', stroke('M114 124Q117 128 120 124Q123 128 126 124', C.darkLine, 2.4)];
  }
}

// ---------------------------------------------------------------- the frosty green apple
// [x, y, deg]: its middle. Two frost glints sit on its skin.
const sparkle = (x, y, r) =>
  D`M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z`;
const APPLE_HOME = [120, 168, 0]; // held to its chest
function apple([x, y, deg], note = 'frosty green apple') {
  return [
    `<!-- ${note} -->`,
    ...group(at(x, y, deg), [
      stroke('M0 -11Q1 -16 3 -20', C.stem, 2.6),
      ...outlined('stem leaf', [oval(8, -18, 6, 3, -30)], C.appleLeaf, C.appleLine, 1),
      ...outlined('apple', [P('M0 -11C6 -17 18 -14 17 0C16 12 8 18 0 15C-8 18 -16 12 -17 0C-18 -14 -6 -17 0 -11Z')], C.apple, C.appleLine, 2),
      oval(-7, -4, 3.5, 5.5, 20).replace('/>', ` fill="${C.appleHi}"/>`),
      `<g fill="${C.frost}">`,
      ...indent([P(sparkle(10, -6, 3.2)), P(sparkle(-11, 8, 2.6))]),
      '</g>',
    ]),
  ];
}

// ---------------------------------------------------------------- poses
// Drawing order: tail, hind feet, body and belly, head and face, the apple, then the front legs.
function sitting({ eyes = [], mouthKind } = {}) {
  return [
    ...tail(TAIL, 30, 22),
    ...hindFeet(),
    ...body(),
    ...head(),
    ...eyes,
    ...mouth(mouthKind),
    ...apple(APPLE_HOME),
    ...legs(HOLDING(), 'front legs (holding the apple)'),
  ];
}

// Walking: one hind foot steps while the body rocks up on that side (the apple and the front
// legs rock with it); the head stays put and the tail sways. The engine leans frame 1 to the
// right, so frame 1 lifts the image-left foot (s = -1).
function walk(s) {
  const bodyT = `rotate(${-3 * s} 120 166)`;
  return [
    ...tail(swing(TAIL, 5 * s), 30, 22, 'ringed tail (swaying)'),
    ...hindFeet([[s, 6], [-s]], 'hind feet (one stepping)'),
    ...body({ bodyT }),
    ...head(),
    ...mouth(),
    ...group(bodyT, [...apple(APPLE_HOME), ...legs(HOLDING(), 'front legs (holding the apple)')]),
  ];
}

// Confused: the head tilts around the neck with one ear turned out and a wavy mouth, and it
// turns the apple in its paws, as if the apple might know.
const TILT = placement({ deg: -9, px: 120, py: 152 });
function confused() {
  return [
    ...tail(TAIL, 30, 22),
    ...hindFeet(),
    ...body(),
    '<!-- head tilted around the neck; everything on it turns with it -->',
    ...group(TILT.svg, [...head({ ears: [0, 14] }), ...mouth('hmm')]),
    ...apple([120, 166, -14], 'frosty green apple (turned to look at it)'),
    ...legs(HOLDING(-2), 'front legs (holding the apple)'),
  ];
}

// Headache: ears flattened back, eyes squeezed shut, mouth open, the cold apple balanced on its
// head and both paws pressed to its cheeks (the same short ovals as when they hold the apple,
// just raised from the shoulders); the tail goes up. The apple wobbles and the tail lashes
// (frames 1, 2, 3; played 1-2-3-2).
const HEADACHE = {
  1: { apple: [121, 41, -8], lash: -5, note: 'tipped left' },
  2: { apple: [124, 37, 4], lash: 0, note: 'hopping' },
  3: { apple: [127, 41, 14], lash: 5, note: 'tipped right' },
};
const CHEEK_PAWS = [oval(75, 134, 10, 20, -25), oval(165, 134, 10, 20, 25)];
function headache(frame) {
  const f = HEADACHE[frame];
  return [
    ...tail(swing(TAIL_UP, f.lash), 34, 24, 'ringed tail (raised)'),
    ...hindFeet(),
    ...body(),
    ...head({ ears: [-22, 22] }),
    ...squeezedEyes(),
    ...mouth('oh'),
    ...apple(f.apple, `frosty green apple, balanced on its head (${f.note})`),
    ...legs(CHEEK_PAWS, 'front legs up, paws pressed to its cheeks'),
  ];
}

// Picked up: the head lifts a little so the engine's grab point (anchor x, 40.8px down) pinches
// the top of its head. It hugs the apple, ears perked and mouth a curious little "o", hind legs
// and tail dangling: it's a climber, so being up high is interesting, not scary.
const LIFT = placement({ dy: -5 });
function held() {
  return [
    ...tail(TAIL_HELD, 28, 20, 'ringed tail (hanging)'),
    ...legs([oval(102, 212, 9, 15, 10), oval(138, 212, 9, 15, -10)], 'hind legs (dangling)'),
    ...body({ b: [120, 160, 46, 46], belly: [120, 184, 28, 19] }),
    ...group(LIFT.svg, [...head({ ears: [6, -6] }), ...mouth('ooh')]),
    ...apple([120, 158, 0], 'frosty green apple (hugged tight)'),
    ...legs(HOLDING(-10), 'front legs (hugging the apple)'),
  ];
}

// Asleep on its tummy with its chin on the apple and its front legs round it, head lowered and
// tilted a touch, ears relaxed, the tail curled up behind it.
const DOZE = placement({ dy: 36, deg: 4, py: 200 });
function sleep() {
  return [
    ...tail(TAIL_SLEEP, 28, 21, 'ringed tail (curled up behind it)'),
    ...body({ b: [120, 199, 74, 25], belly: null }),
    ...group(DOZE.svg, [...head({ ears: [-8, 8] }), ...closedEyes(), ...mouth()]),
    ...apple([120, 210, 0], 'frosty green apple (a pillow)'),
    ...legs([oval(98, 210, 9, 15, -70), oval(142, 210, 9, 15, 70)], 'front legs (hugging the apple)'),
  ];
}

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates. Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'sitting, holding its apple, pupils drawn by the engine', draw: () => sitting(), pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => sitting({ eyes: closedEyes() }) },
  { name: 'walk-1', state: 'walk', note: 'left foot stepping, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'right foot stepping, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'mouth open, pupils drawn by the engine', draw: () => sitting({ mouthKind: 'talk' }), pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilt, one ear out, turning the apple, pupils drawn by the engine',
    draw: confused, pupils: EYES.map(TILT.map) },
  { name: 'headache-1', state: 'headache', note: 'eyes squeezed shut, paws on its cheeks, apple on its head tipped left', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'eyes squeezed shut, paws on its cheeks, apple on its head hopping', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'eyes squeezed shut, paws on its cheeks, apple on its head tipped right', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'dangling, hugging its apple, curious, pupils drawn by the engine', draw: held,
    pupils: EYES.map(LIFT.map) },
  { name: 'sleep', state: 'sleep', note: 'asleep on its tummy, chin on the apple', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 6, headache: 6 };

// Looking anywhere (up to EYE_RANGE from its centre), a pupil only ever covers fur: the edges of
// the white markings (sampled every degree, the pupil's centre outside each) and the tear marks
// all stay more than EYE_RADIUS + EYE_RANGE away, and so does the edge of the head. Checked in
// head coordinates, where every pose with pupils has them at EYES, with the same face.
function checkEyes() {
  const edge = ([cx, cy, rx, ry]) => Array.from({ length: 360 }, (_, k) =>
    [cx + rx * Math.cos((k * Math.PI) / 180), cy + ry * Math.sin((k * Math.PI) / 180), 0]);
  const inside = ([cx, cy, rx, ry], [x, y]) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1;
  const marks = [...CHEEKS, ...BROW_SPOTS, MUZZLE];
  const tears = TEARS.flatMap(([a, b, c]) => Array.from({ length: 41 }, (_, k) => {
    const t = k / 40, u = 1 - t;
    return [u * u * a[0] + 2 * u * t * b[0] + t * t * c[0], u * u * a[1] + 2 * u * t * b[1] + t * t * c[1], 2.5];
  }));
  const keepOut = [...marks.flatMap(edge), ...tears, ...edge(HEAD)];
  const rooms = EYES.map((e) => (marks.some((m) => inside(m, e)) || !inside(HEAD, e) ? -Infinity
    : Math.min(...keepOut.map(([x, y, r]) => Math.hypot(x - e[0], y - e[1]) - r)) - EYE_RADIUS - EYE_RANGE));
  console.log(`eye check: looking anywhere, the pupils stay ${rooms.map(n).join(' / ')}px clear of every marking (must be > 0)`);
  if (!rooms.every((room) => room > 0)) throw new Error('a pupil can run onto a marking');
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
    '  "name": "Red Panda",',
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
  put('h1', M, y, 'Ponkotsu &middot; Red Panda skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    'Nothing but the plain fur of the face is ever inside a ring (the white markings and tear marks stay outside), so wherever a pupil looks it sits on fur.', `width:${PAGE.w - 2 * M}px`);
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
  // cover the fur of the face, never the white markings, the tear marks or the edge of the head.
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
<title>Ponkotsu - Red Panda skin preview</title>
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
const PROFILE = join(tmpdir(), `ponkotsu-render-red-panda-${process.pid}`);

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
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Red Panda skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
