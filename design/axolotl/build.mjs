#!/usr/bin/env node
/*
 * Ponkotsu - "Axolotl" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/axolotl/ (format in
 * docs/skins.md) and design/axolotl/preview.html. With --render it also
 * screenshots design/axolotl/preview.png with headless Edge (or Chrome via
 * BROWSER=<path>).
 *
 *   node design/axolotl/build.mjs [--render]
 *
 * A soft coral-pink axolotl (not blue), seen from the front: calm and cheerful,
 * your "drink some water" buddy. A wide head with three feathery gill fronds a
 * side, wide-set eyes, a gentle smile (no big open grin), freckles, and a water
 * droplet it cuddles; in a headache the droplet goes on its head. Every pose
 * shares one 240x240 canvas with the feet resting on y=228 (anchor [120, 228]),
 * the same scale as the ducks. Pupils are left out of idle/walk/talk/confused/
 * held: the engine draws them at eyes.positions so they can follow the cursor.
 * They sit right on the pink face and, wherever they look, stay clear of the
 * cheeks, mouth and arms (checkEyes() proves it for the face).
 * No shadows or effects ("?", Zzz, sweat, sparkles) are baked in; the drips
 * belong to the droplet.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'axolotl');
const SKIN_FROM_PREVIEW = '../../skins/axolotl'; // SKIN_DIR relative to preview.html

const W = 240, H = 240;
const GROUND = 228;
const ANCHOR = [120, GROUND];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 5.5, EYE_RANGE = 4; // engine-drawn pupils (image px): skin.json "eyes"

const C = {
  line: '#B4566C',                      // outlines
  body: '#F7B8C4', belly: '#FFE0E6',    // soft coral pink
  gill: '#EE7F9A', gillLine: '#A84462',
  freckle: '#E79AAB', blush: '#F28AA0',
  ink: '#2E1A22',                       // pupils (eyes.color)
  mouth: '#8A3550', tongue: '#F590A6',  // mouth lines, closed eyes
  water: '#A9DDF7', waterLine: '#3A8DC4', shine: '#FFFFFF',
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
// A soft axolotl standing up, seen from the front: a wide head over a round body (one outline),
// a paler tummy, little arms and feet, three feathery gill fronds a side and a tail curling up
// beside it. Head coordinates are those of the standing pose (crown y=48, eyes y=102); poses
// that move the head wrap its parts in a placement(). `s` is -1 for the image-left side and 1
// for the right.
const HEAD = [120, 104, 66, 56];
const BODY = [120, 170, 50, 46];
function silhouette({ headT, bodyT, body = BODY } = {}) {
  return outlined('head and body', [moved(bodyT, [E(...body)]), moved(headT, [E(...HEAD)])], C.body, C.line, 4);
}
const BELLY = [120, 180, 32, 28];
const belly = (b = BELLY, transform) => ['<!-- tummy -->', E(...b, { fill: C.belly, transform })];
const BODY_FRECKLES = [[98, 198, 2], [146, 200, 2]];
const HEAD_FRECKLES = [[108, 68, 1.8], [120, 64, 1.8], [132, 68, 1.8]];
const freckles = (list, transform) => [
  '<!-- freckles -->',
  `<g fill="${C.freckle}"${transform ? ` transform="${transform}"` : ''}>`,
  ...indent(list.map(([x, y, r]) => O(x, y, r))),
  '</g>',
];

// Little feet. [s, lift, deg, dx]: unlifted, the outline's lowest point is on the ground line.
const FOOT_Y = GROUND - 2.5 - 6;
function feet(list, note = 'feet', { x = 20, y = FOOT_Y, rx = 13, ry = 6 } = {}) {
  return outlined(note, list.map(([s, lift = 0, deg = 0, dx = 0]) =>
    E(0, 0, rx, ry, { transform: at(120 + (x + dx) * s, y - lift, deg * s) })), C.body, C.line, 2.5);
}

// Little arms: the concept's cuddling ovals (32px long); raised, the same oval from the
// shoulder (root) to the hand (tip).
const HUG = (s, { x = 27, y = 166, deg = 40, rx = 9, ry = 16 } = {}) =>
  E(0, 0, rx, ry, { transform: at(120 + x * s, y, deg * s) });
function arm(root, tip, rx = 9) {
  const [dx, dy] = [tip[0] - root[0], tip[1] - root[1]];
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI - 90; // the oval's own +y points at the hand
  return E(0, 0, rx, Math.hypot(dx, dy) / 2, { transform: at((root[0] + tip[0]) / 2, (root[1] + tip[1]) / 2, deg) });
}
const arms = (note, shapes) => outlined(note, shapes, C.body, C.line, 3);

// The tail: a tapering tube curling up beside it (swaying when it walks, hanging when held,
// curled on the floor when it sleeps).
const TAILS = {
  idle: [[100, 198], [56, 212], [34, 188], [44, 166]],
  up: [[100, 198], [58, 208], [36, 180], [48, 160]],
  down: [[100, 198], [54, 214], [32, 194], [40, 172]],
  hang: [[106, 196], [88, 214], [76, 222], [66, 226]],
  rest: [[104, 204], [68, 218], [40, 210], [42, 190]],
};
const tail = (p, note = 'tail') => outlined(note, [P(tube(p, 26, 12))], C.body, C.line, 3.5);

// Three feathery gill fronds a side (tubes with little frills), turned around a pivot behind
// each side of the head: a positive droop turns them down, a negative one perks them up.
const FRONDS = [
  [[70, 84], [58, 74], [46, 66], [36, 58]],
  [[66, 98], [52, 96], [40, 94], [28, 92]],
  [[68, 112], [56, 116], [44, 120], [34, 124]],
];
function frond(p) {
  const frills = [0.35, 0.6, 0.85].flatMap((t, i) => {
    const [x, y] = bez(p, t), [dx, dy] = bezDir(p, t), k = i % 2 ? 1 : -1;
    return [O(x - dy * 5 * k, y + dx * 5 * k, 4.2), O(x + dy * 4 * k, y - dx * 4 * k, 3.4)];
  });
  return [P(tube(p, 11, 7)), ...frills];
}
const mirrorX = (p) => p.map(([x, y]) => [W - x, y]);
const gills = ([left, right] = [0, 0], note = 'gill fronds') => outlined(note, [
  moved(left ? `rotate(${n(-left)} 68 98)` : '', FRONDS.flatMap(frond)),
  moved(right ? `rotate(${n(right)} 172 98)` : '', FRONDS.map(mirrorX).flatMap(frond)),
], C.gill, C.gillLine, 2.5);

// ---------------------------------------------------------------- face (head coordinates)
// Curves are lists of quadratic pieces [[x0, y0], [cx, cy], [x1, y1]], drawn with quadD() and
// sampled with qpt() (the eye check).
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

const EYES = [[92, 102], [148, 102]]; // engine pupil centres, wide-set on the pink face
const BLUSH = [[78, 116], [162, 116]];
const closedEyes = (note, sag = 2.5) =>
  [`<!-- ${note} -->`, stroke(EYES.map(([x, y]) => D`M${x - 7} ${y - 1}Q${x} ${y - 1 + 2 * sag} ${x + 7} ${y - 1}`).join(''), C.mouth, 3.2)];
const shutD = ([x, y], dir, w = 7.5, h = 8) => D`M${x - dir * w} ${y - h}L${x + dir * w} ${y}L${x - dir * w} ${y + h}`;
const squeezedEyes = () => ['<!-- eyes squeezed shut -->', stroke(shutD(EYES[0], 1) + shutD(EYES[1], -1), C.mouth, 4.2)];

// Mouths: a gentle smile (never a big open grin), a small open mouth to talk, a wavy "hmm", a
// wobbly wince and a content little curve for sleep.
const MOUTHS = {
  smile: [[[98, 124], [120, 136], [142, 124]]],
  talk: [[[108, 126], [120, 132], [132, 126]], [[132, 126], [129, 137], [120, 137]], [[120, 137], [111, 137], [108, 126]]],
  hmm: [[[104, 128], [111, 123], [118, 128]], [[118, 128], [125, 133], [132, 128]], [[132, 128], [136, 125], [139, 127]]],
  wince: [[[102, 128], [109, 122], [116, 128]], [[116, 128], [123, 134], [130, 128]], [[130, 128], [135, 124], [138, 127]]],
  content: [[[106, 126], [120, 134], [134, 126]]],
};
const mouth = (kind = 'smile') => (kind === 'talk'
  ? [...outlined('small open mouth', [P(quadD(MOUTHS.talk, true))], C.mouth, C.mouth, 1), E(120, 134, 5, 2.2, { fill: C.tongue })]
  : [`<!-- mouth (${kind}) -->`, stroke(quadD(MOUTHS[kind]), C.mouth, kind === 'wince' ? 2.8 : 3)]);

const face = ({ eyes = [], mouthKind = 'smile' } = {}) => [
  ...freckles(HEAD_FRECKLES),
  '<!-- cheeks -->',
  `<g fill="${C.blush}" opacity=".6">`,
  ...indent(BLUSH.map(([x, y]) => E(x, y, 9, 5.5))),
  '</g>',
  ...eyes,
  ...mouth(mouthKind),
];

// ---------------------------------------------------------------- the droplet
// The water droplet it cuddles (size 14, pointing up, with a shine), [x, y, deg]. Its drips
// are smaller drops.
const dropD = (x, y, s) =>
  D`M${x} ${y - s * 1.5}C${x + s * 0.45} ${y - s * 0.8} ${x + s} ${y - s * 0.2} ${x + s} ${y + s * 0.2}` +
  D`A${s} ${s} 0 0 1 ${x - s} ${y + s * 0.2}C${x - s} ${y - s * 0.2} ${x - s * 0.45} ${y - s * 0.8} ${x} ${y - s * 1.5}Z`;
const DROP = 14;
const droplet = ([x, y, deg = 0], note = 'water droplet') => [
  `<!-- ${note} -->`,
  ...group(at(x, y, deg), [
    ...outlined('droplet', [P(dropD(0, 0, DROP))], C.water, C.waterLine, 2),
    '<!-- shine -->',
    E(0, 0, DROP * 0.2, DROP * 0.36, { fill: C.shine, opacity: '.9', transform: at(-DROP * 0.38, -DROP * 0.05, 20) }),
  ]),
];
const drips = (list) => outlined('drips from the droplet', list.map(([x, y, s]) => P(dropD(x, y, s))), C.water, C.waterLine, 1.2);

// ---------------------------------------------------------------- poses
// Drawing order: the tail, feet and gill fronds behind the body, the outlined silhouette, the
// tummy and freckles, the face, then the droplet and the arms around it.
const DROP_HOME = [120, 170];
const cuddling = () => arms('arms (cuddling its droplet)', [HUG(-1), HUG(1)]);
function standing({ eyes, mouthKind } = {}) {
  return [
    ...tail(TAILS.idle),
    ...feet([[-1], [1]]),
    ...gills(),
    ...silhouette(),
    ...belly(),
    ...freckles(BODY_FRECKLES),
    ...face({ eyes, mouthKind }),
    ...droplet(DROP_HOME),
    ...cuddling(),
  ];
}

// Pottering along: one foot steps up while the body rocks over the other one, the tail sways
// and the gill fronds bob; the head stays put. The engine leans frame 1 to the right, so frame
// 1 lifts the image-left foot (s = -1).
function walk(s) {
  const bodyT = `rotate(${-3 * s} 120 175)`;
  return [
    ...tail(s < 0 ? TAILS.up : TAILS.down, `tail (swaying ${s < 0 ? 'up' : 'down'})`),
    ...feet([[s, 7, -12, 3], [-s]], 'feet (one stepping)'),
    ...gills([4 * s, -4 * s], 'gill fronds (bobbing)'),
    ...silhouette({ bodyT }),
    ...belly(BELLY, bodyT),
    ...freckles(BODY_FRECKLES, bodyT),
    ...face(),
    ...group(bodyT, [...droplet(DROP_HOME), ...cuddling()]),
  ];
}

// Confused: the head tilts, the mouth goes wavy and one side's gill fronds perk up while the
// left hand scratches its cheek; the right arm keeps hold of the droplet.
const TILT = placement({ deg: -8, px: 120, py: 150 });
function confused() {
  return [
    ...tail(TAILS.idle),
    ...feet([[-1], [1]]),
    ...group(TILT.svg, gills([-12, 10], 'gill fronds (one side perked up)')),
    ...silhouette({ headT: TILT.svg }),
    ...belly(),
    ...freckles(BODY_FRECKLES),
    '<!-- head tilted; everything on it turns with it -->',
    ...group(TILT.svg, face({ mouthKind: 'hmm' })),
    ...droplet([122, 172, 10], 'water droplet (held in one arm)'),
    ...arms('arms (the left one scratching its cheek)', [arm([82, 150], TILT.map([62, 114])), HUG(1)]),
  ];
}

// Headache: eyes squeezed shut, a wobbly mouth, gill fronds drooping, hands on its cheeks and
// the droplet balanced on its head, dripping: tipped left, hopping, tipped right (1-2-3-2).
const HEADACHE = {
  1: { drop: [114, 40, -12], note: 'tipped left', hands: [[58, 112], [182, 112]] },
  2: { drop: [120, 36, 3], note: 'hopping', hands: [[60, 108], [180, 108]] },
  3: { drop: [126, 40, 12], note: 'tipped right', hands: [[58, 112], [182, 112]] },
};
const HEADACHE_DRIPS = [[100, 66, 2.6], [141, 64, 2.4]];
const SHOULDERS = [[78, 140], [162, 140]];
function headache(frame) {
  const f = HEADACHE[frame];
  return [
    ...tail(TAILS.idle),
    ...feet([[-1], [1]]),
    ...gills([30, 30], 'gill fronds (drooping)'),
    ...silhouette(),
    ...belly(),
    ...freckles(BODY_FRECKLES),
    ...face({ eyes: squeezedEyes(), mouthKind: 'wince' }),
    ...droplet(f.drop, `water droplet on its head (${f.note})`),
    ...drips(HEADACHE_DRIPS),
    ...arms('arms (hands on its cheeks)', f.hands.map((hand, i) => arm(SHOULDERS[i], hand))),
  ];
}

// Held by the scruff: the head is lifted so the engine's grab point (anchor x, 40.8px down)
// pinches its crown. Calm and happy about it: gill fronds perked up, a gentle smile, eyes on
// you, still cuddling its droplet, feet dangling and the tail hanging down.
const LIFT = placement({ dy: -8 });
function held() {
  return [
    ...tail(TAILS.hang, 'tail (hanging down)'),
    ...feet([[-1, 0, -8], [1, 0, -8]], 'feet (dangling)', { x: 16, y: 222, rx: 6.5, ry: 10 }),
    ...group(LIFT.svg, gills([-14, -14], 'gill fronds (perked up)')),
    ...silhouette({ headT: LIFT.svg, body: [120, 172, 46, 46] }),
    ...belly([120, 182, 30, 27]),
    ...freckles(BODY_FRECKLES),
    ...group(LIFT.svg, face()),
    ...droplet([120, 172], 'water droplet (cuddled close)'),
    ...arms('arms (cuddling its droplet)', [HUG(-1, { y: 168 }), HUG(1, { y: 168 })]),
  ];
}

// Asleep, sitting low: head lowered and tilted, eyes closed, gill fronds relaxed, the tail
// curled on the floor, feet poking out in front and the droplet cuddled like a pillow.
const DOZE = placement({ dy: 16, deg: 5, py: 190 });
function sleep() {
  return [
    ...tail(TAILS.rest, 'tail (curled on the floor)'),
    ...group(DOZE.svg, gills([18, 18], 'gill fronds (relaxed)')),
    ...silhouette({ headT: DOZE.svg, body: [120, 186, 56, 38] }),
    ...belly([120, 196, 36, 24]),
    ...freckles([[90, 206, 2], [152, 208, 2]]),
    ...group(DOZE.svg, face({ eyes: closedEyes('eyes closed', 2), mouthKind: 'content' })),
    ...feet([[-1], [1]], 'feet (poking out in front)', { x: 22, rx: 12 }),
    ...droplet([120, 200, -4], 'water droplet (cuddled like a pillow)'),
    ...arms('arms (cuddling its droplet)', [-1, 1].map((s) => HUG(s, { x: 28, y: 198, deg: 50, ry: 15 }))),
  ];
}

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates. Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'standing, cuddling its droplet, pupils drawn by the engine', draw: () => standing(), pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => standing({ eyes: closedEyes('eyes closed') }) },
  { name: 'walk-1', state: 'walk', note: 'pottering, left foot up, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'pottering, right foot up, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'small open mouth, pupils drawn by the engine', draw: () => standing({ mouthKind: 'talk' }), pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilt, wavy mouth, scratching its cheek, pupils drawn by the engine',
    draw: confused, pupils: EYES.map(TILT.map) },
  { name: 'headache-1', state: 'headache', note: 'eyes squeezed shut, hands on its cheeks, droplet on its head tipped left', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'eyes squeezed shut, hands on its cheeks, droplet on its head hopping', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'eyes squeezed shut, hands on its cheeks, droplet on its head tipped right', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'dangling calmly, gills perked up, cuddling its droplet, pupils drawn by the engine', draw: held,
    pupils: EYES.map(LIFT.map) },
  { name: 'sleep', state: 'sleep', note: 'asleep sitting low, droplet for a pillow', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 6, headache: 6 };

// Looking anywhere (up to EYE_RANGE from its centre), each pupil stays on the pink face, clear
// of the cheeks and the mouth, inside the head outline. All of those move with the head, so
// this checks head coordinates, once for each mouth the engine draws pupils with. (The raised
// arm in confused is checked on the rendered pose.)
function checkEyes() {
  const R = EYE_RADIUS + EYE_RANGE;
  const ring = ([cx, cy, rx, ry]) => Array.from({ length: 160 }, (_, i) =>
    [cx + rx * Math.cos((i * Math.PI) / 80), cy + ry * Math.sin((i * Math.PI) / 80)]);
  const curve = (pieces) => pieces.flatMap((q) => Array.from({ length: 41 }, (_, i) => qpt(q, i / 40)));
  const cheeks = BLUSH.flatMap(([x, y]) => ring([x, y, 9, 5.5]));
  for (const [label, kind] of [['idle/walk/held', 'smile'], ['talk', 'talk'], ['confused', 'hmm']]) {
    const keepOut = [['head outline', ring(HEAD), 4], ['cheeks', cheeks, 0], ['mouth', curve(MOUTHS[kind]), 1.5]];
    EYES.forEach(([x, y], i) => {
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
    '  "name": "Axolotl",',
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
  put('h1', M, y, 'Ponkotsu &middot; Axolotl skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    'Each pupil sits right on the pink face and stays clear of the cheeks, mouth and arms wherever it looks.', `width:${PAGE.w - 2 * M}px`);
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
  // on the pink face, never touching the cheeks, mouth or arms.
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
<title>Ponkotsu - Axolotl skin preview</title>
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
const PROFILE = join(tmpdir(), `ponkotsu-render-axolotl-${process.pid}`);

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
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Axolotl skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
