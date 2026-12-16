#!/usr/bin/env node
/*
 * Ponkotsu - "Penguin" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/penguin/ (format in
 * docs/skins.md) and design/penguin/preview.html. With --render it also
 * screenshots design/penguin/preview.png with headless Edge (or Chrome via
 * BROWSER=<path>).
 *
 *   node design/penguin/build.mjs [--render]
 *
 * A round charcoal-plum penguin (not black and white), seen from the front and
 * always cold: a mustard knitted scarf whose tail streams out in the wind, fluffy
 * pink earmuffs, rosy cheeks, and the ice cube it loves hugged at its feet with a
 * little heart. In a headache the cube goes on its head. Every pose shares one
 * 240x240 canvas with the feet resting on y=228 (anchor [120, 228]), the same
 * scale as the ducks. Pupils are left out of idle/walk/talk/confused/held: the
 * engine draws them at eyes.positions so they can follow the cursor. They sit on
 * the cream face and, wherever they look, stay on the cream, clear of the brows,
 * beak and cheeks (checkEyes() proves it).
 * No shadows or effects ("?", Zzz, sweat, shivers) are baked in.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'penguin');
const SKIN_FROM_PREVIEW = '../../skins/penguin'; // SKIN_DIR relative to preview.html

const W = 240, H = 240;
const GROUND = 228;
const ANCHOR = [120, GROUND];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 5.5, EYE_RANGE = 4; // engine-drawn pupils (image px): skin.json "eyes"

const C = {
  line: '#2C2738',                      // outlines, brows, closed eyes
  body: '#57506B',                      // charcoal-plum
  cream: '#FFF6E6', blush: '#FF8A8A',
  ink: '#1F1A2A',                       // pupils (eyes.color)
  beak: '#FFA95E', beakLine: '#C2651F', // beak and feet
  mouth: '#7A2E35', tongue: '#F2949C',
  scarf: '#F2C14E', scarfLine: '#A8742A', stripe: '#E06B57',
  muff: '#F7A6BF', muffLine: '#B85A78', band: '#E58BA6',
  cube: '#D3F0FF', cubeLine: '#5A9FCC', cubeShade: '#A9DCF5', shine: '#FFFFFF', heart: '#FF7A93',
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
// A round penguin standing up, seen from the front: one outline around its head and body, a
// cream face and tummy, short orange feet and flippers hugging its ice cube. Head coordinates
// are those of the standing pose (crown y=42, eyes y=100); poses that move the head wrap its
// parts in a placement(). `s` is -1 for the image-left side and 1 for the right.
const HEAD = [120, 96, 54];
const BODY = [120, 160, 62, 58];
function silhouette({ headT, bodyT, body = BODY } = {}) {
  return outlined('head and body', [moved(bodyT, [E(...body)]), moved(headT, [O(...HEAD)])], C.body, C.line, 4);
}
const BELLY = [120, 176, 44, 38];
const belly = (b = BELLY, transform) => ['<!-- tummy -->', E(...b, { fill: C.cream, transform })];

// Short orange feet, flat ovals. [s, lift, deg, dx]: unlifted, the outline's lowest point is
// on the ground line.
const FOOT_Y = GROUND - 2.5 - 6.5;
function feet(list, note = 'feet', { x = 22, y = FOOT_Y, rx = 17, ry = 6.5 } = {}) {
  return outlined(note, list.map(([s, lift = 0, deg = 0, dx = 0]) =>
    E(0, 0, rx, ry, { transform: at(120 + (x + dx) * s, y - lift, deg * s) })), C.beak, C.beakLine, 2.5);
}

// Flippers: the concept's hugging ovals, or tubes along a Bezier when they reach up.
const HUG = (s, { x = 33, y = 173, deg = 36.5, rx = 11, ry = 28.5 } = {}) =>
  E(0, 0, rx, ry, { transform: at(120 + x * s, y, deg * s) });
const reach = (p, w0 = 21, w1 = 15) => P(tube(p, w0, w1));
const flippers = (note, shapes) => outlined(note, shapes, C.body, C.line, 3);
const mirror = (p, s) => p.map(([x, y]) => [s < 0 ? x : W - x, y]); // a left-side path, for side s

// ---------------------------------------------------------------- face (head coordinates)
const EYES = [[104, 100], [136, 100]]; // engine pupil centres on the standing head
const FACE = [120, 104, 40, 32];
const BLUSH = [[95, 116], [145, 116]];

// Curves are lists of quadratic pieces [[x0, y0], [cx, cy], [x1, y1]], drawn with quadD() and
// sampled with qpt() (the eye check, the scarf stripes).
const qpt = ([a, c, b], t) => [0, 1].map((k) => (1 - t) * (1 - t) * a[k] + 2 * t * (1 - t) * c[k] + t * t * b[k]);
const straight = (a, b) => [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], b];
function quadD(pieces, close = false) {
  let d = '', end = null;
  for (const [a, c, b] of pieces) {
    if (!end || end[0] !== a[0] || end[1] !== a[1]) d += D`M${a[0]} ${a[1]}`;
    d += D`Q${c[0]} ${c[1]} ${b[0]} ${b[1]}`;
    end = b;
  }
  return close ? `${d}Z` : d;
}

// Grumpy brows sloping down to the middle (it's always cold). They sit 3px higher than in the
// concept, so a pupil looking up never touches them.
const BROWS = [straight([95, 84], [109, 88]), straight([131, 88], [145, 84])];
const QUIZZICAL_BROWS = [[[95, 83], [102, 76], [110, 81]], straight([131, 88], [145, 85])]; // the left one arched
const PAINED_BROWS = [straight([94, 86], [108, 91]), straight([132, 91], [146, 86])];
const brows = (pieces) => ['<!-- brows -->', stroke(quadD(pieces), C.line, 3)];

const closedEyes = (note, sag = 3.5) =>
  [`<!-- ${note} -->`, stroke(EYES.map(([x, y]) => D`M${x - 7} ${y - 1}Q${x} ${y - 1 + 2 * sag} ${x + 7} ${y - 1}`).join(''), C.line, 3.5)];
const shutD = ([x, y], dir, w = 6.5, h = 7) => D`M${x - dir * w} ${y - h}L${x + dir * w} ${y}L${x - dir * w} ${y + h}`;
const squeezedEyes = () => ['<!-- eyes squeezed shut -->', stroke(shutD(EYES[0], 1) + shutD(EYES[1], -1), C.line, 4.2)];

// The beak: shut (a rounded point), open (talking, complaining), or shut over a wincing mouth.
const BEAK = [[[110, 112], [120, 106], [130, 112]], [[130, 112], [126, 121], [120, 124]], [[120, 124], [114, 121], [110, 112]]];
const UPPER_BEAK = [[[110, 112], [120, 106], [130, 112]], [[130, 112], [126, 117], [120, 118]], [[120, 118], [114, 117], [110, 112]]];
const LOWER_BEAK = [[[112, 129], [120, 127], [128, 129]], [[128, 129], [125, 135], [120, 136]], [[120, 136], [115, 135], [112, 129]]];
const OPEN_MOUTH = [120, 123, 9.5, 8];
const WINCE = [120, 125, 8, 6];
function beak(kind = 'shut') {
  const shut = () => outlined('beak', [P(quadD(BEAK, true))], C.beak, C.beakLine, 2);
  switch (kind) {
    case 'open':
      return [
        ...outlined('open beak: mouth', [E(...OPEN_MOUTH)], C.mouth, C.beakLine, 1.5),
        E(120, 126.5, 5.5, 2.5, { fill: C.tongue }),
        ...outlined('open beak: upper and lower half', [P(quadD(UPPER_BEAK, true)), P(quadD(LOWER_BEAK, true))],
          C.beak, C.beakLine, 2),
      ];
    case 'wince':
      return [...outlined('wincing mouth', [E(...WINCE)], C.mouth, C.beakLine, 1.5), ...shut()];
    default:
      return shut();
  }
}

// ---------------------------------------------------------------- earmuffs, scarf, ice cube
const BAND_D = 'M68 92Q66 36 120 36Q174 36 172 92';
const MUFFS = [[66, 96], [174, 96]];
// A bumpy outline around an ellipse: the fluffy earmuffs.
function fluffD(cx, cy, rx, ry, count = 10, amp = 0.16) {
  let d = '';
  for (let i = 0; i <= count; i++) {
    const a = (i / count) * 2 * Math.PI, m = ((i - 0.5) / count) * 2 * Math.PI;
    const x = cx + rx * Math.cos(a), y = cy + ry * Math.sin(a);
    d += i ? D`Q${cx + rx * (1 + amp) * Math.cos(m)} ${cy + ry * (1 + amp) * Math.sin(m)} ${x} ${y}` : D`M${x} ${y}`;
  }
  return `${d}Z`;
}
const earmuffs = () => [
  '<!-- earmuff band over the crown -->',
  stroke(BAND_D, C.muffLine, 11),
  stroke(BAND_D, C.band, 6),
  ...outlined('fluffy earmuffs', MUFFS.map(([x, y]) => P(fluffD(x, y, 15, 16))), C.muff, C.muffLine, 2.5),
];

// Everything that moves with the head.
function head({ eyes = [], browList = BROWS, beakKind = 'shut' } = {}) {
  return [
    '<!-- face -->',
    E(...FACE, { fill: C.cream }),
    '<!-- rosy cold cheeks -->',
    `<g fill="${C.blush}" opacity=".75">`,
    ...indent(BLUSH.map(([x, y]) => E(x, y, 8, 5))),
    '</g>',
    ...earmuffs(),
    ...eyes,
    ...(browList ? brows(browList) : []),
    ...beak(beakKind),
  ];
}

const SCARF_D = 'M62 132Q120 156 178 132L180 148Q120 174 60 148Z';
const SCARF_STRIPES = 'M84 142L84 154M100 145L100 157M120 147L120 158M140 145L140 157M156 142L156 154';
const scarf = () => [
  ...outlined('knitted scarf, wrapped round its neck', [P(SCARF_D)], C.scarf, C.scarfLine, 2.5),
  '<!-- scarf stripes -->',
  stroke(SCARF_STRIPES, C.stripe, 5),
];

// The scarf's tail streams out behind it in the wind: a ribbon between two quadratic edges
// (root to end), two stripes across it and a short fringe off the end.
const TAILS = {
  idle: { top: [[164, 136], [188, 124], [210, 130]], bot: [[168, 152], [190, 144], [212, 146]] },
  up: { top: [[164, 136], [186, 118], [208, 116]], bot: [[168, 152], [192, 136], [211, 132]] },
  down: { top: [[164, 136], [190, 134], [210, 144]], bot: [[168, 152], [188, 156], [208, 160]] },
  hang: { top: [[176, 138], [194, 154], [192, 194]], bot: [[166, 150], [178, 164], [178, 196]] },
  droop: { top: [[180, 156], [204, 164], [206, 210]], bot: [[176, 170], [190, 180], [192, 212]] },
};
function scarfTail({ top, bot }, note = 'scarf tail (streaming in the wind)') {
  const d = quadD([top]) + D`L${bot[2][0]} ${bot[2][1]}Q${bot[1][0]} ${bot[1][1]} ${bot[0][0]} ${bot[0][1]}Z`;
  const stripes = [0.45, 0.75].map((t) => {
    const [a, b] = [qpt(top, t), qpt(bot, t)];
    return D`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`;
  }).join('');
  const dx = top[2][0] - top[1][0] + bot[2][0] - bot[1][0], dy = top[2][1] - top[1][1] + bot[2][1] - bot[1][1];
  const fringe = [0.15, 0.5, 0.85].map((f, i) => {
    const e = [top[2][0] + (bot[2][0] - top[2][0]) * f, top[2][1] + (bot[2][1] - top[2][1]) * f];
    const a = Math.atan2(dy, dx) + ((i - 1) * 10 * Math.PI) / 180, [ux, uy] = [Math.cos(a), Math.sin(a)];
    return D`M${e[0] + ux * 3.5} ${e[1] + uy * 3.5}L${e[0] + ux * 9.5} ${e[1] + uy * 9.5}`;
  }).join('');
  return [
    ...outlined(note, [P(d)], C.scarf, C.scarfLine, 2.5),
    '<!-- tail stripes and fringe -->',
    stroke(stripes, C.stripe, 4),
    stroke(fringe, C.scarfLine, 2.2),
  ];
}

// The ice cube it loves: rounded, shaded on one side, with a glint. [x, y, deg].
const iceCube = ([x, y, deg], note = 'ice cube') => [
  `<!-- ${note} -->`,
  ...group(at(x, y, deg), [
    ...outlined('cube', ['<rect x="-16" y="-15" width="32" height="30" rx="6"/>'], C.cube, C.cubeLine, 2),
    '<!-- shade and glint -->',
    P('M6 -13L10 -13Q14 -13 14 -9L14 9Q14 13 10 13L6 13Z', { fill: C.cubeShade }),
    stroke('M-10 -8L-4 -8', C.shine, 3),
    O(-10, -2, 1.6, { fill: C.shine }),
  ]),
];
const heartD = (x, y, s) =>
  D`M${x} ${y + s * 0.9}C${x - s * 1.5} ${y - s * 0.1} ${x - s * 0.7} ${y - s * 1.2} ${x} ${y - s * 0.35}` +
  D`C${x + s * 0.7} ${y - s * 1.2} ${x + s * 1.5} ${y - s * 0.1} ${x} ${y + s * 0.9}Z`;
const heart = ([x, y, s]) => ['<!-- a little heart: it loves that cube -->', P(heartD(x, y, s), { fill: C.heart })];

// ---------------------------------------------------------------- poses
// Drawing order: the scarf tail and the feet behind the body, the outlined silhouette, the
// tummy, the head (face, cheeks, earmuffs, eyes, brows, beak), the scarf, the ice cube and
// its heart, then the flippers on top.
const CUBE_HOME = [120, 195, -6];
const HEART_HOME = [120, 170, 5.6];
const hugging = () => flippers('flippers (hugging the ice cube)', [HUG(-1), HUG(1)]);
function standing({ eyes, beakKind } = {}) {
  return [
    ...scarfTail(TAILS.idle),
    ...feet([[-1], [1]]),
    ...silhouette(),
    ...belly(),
    ...head({ eyes, beakKind }),
    ...scarf(),
    ...iceCube(CUBE_HOME),
    ...heart(HEART_HOME),
    ...hugging(),
  ];
}

// Waddling: one foot steps up and out while the body rocks over the other one and the scarf
// tail flaps; the head stays put. The engine leans frame 1 to the right, so frame 1 lifts the
// image-left foot (s = -1).
function walk(s) {
  const bodyT = `rotate(${-3 * s} 120 165)`;
  return [
    ...group(bodyT, scarfTail(s < 0 ? TAILS.up : TAILS.down, `scarf tail (flapping ${s < 0 ? 'up' : 'down'})`)),
    ...feet([[s, 6, -14, 4], [-s]], 'feet (one stepping)'),
    ...silhouette({ bodyT }),
    ...belly(BELLY, bodyT),
    ...head(),
    ...group(bodyT, [...scarf(), ...iceCube(CUBE_HOME), ...heart(HEART_HOME), ...hugging()]),
  ];
}

// Confused: "eh? what?" The head tilts, the left brow goes up and the left flipper cups that
// earmuff to listen, while the right one keeps hold of the ice cube.
const TILT = placement({ deg: 8, px: 120, py: 150 });
function confused() {
  const [mx, my] = TILT.map(MUFFS[0]);
  return [
    ...scarfTail(TAILS.idle),
    ...feet([[-1], [1]]),
    ...silhouette({ headT: TILT.svg }),
    ...belly(),
    '<!-- head tilted; everything on it turns with it -->',
    ...group(TILT.svg, head({ browList: QUIZZICAL_BROWS })),
    ...scarf(),
    ...iceCube([117, 196, -10], 'ice cube (held with one flipper)'),
    ...flippers('flippers (the left one cupping its earmuff)', [
      reach([[76, 150], [50, 146], [44, 116], [mx - 12, my + 12]]),
      HUG(1),
    ]),
  ];
}

// Headache: eyes squeezed shut, a wincing mouth, flippers pressing its earmuffs to its head
// and the ice cube balanced on top: tipped left, hopping, tipped right (played 1-2-3-2).
const HEADACHE = {
  1: { cube: [113, 31, -12], note: 'tipped left', press: [58, 100] },
  2: { cube: [120, 25, 3], note: 'hopping', press: [60, 96] },
  3: { cube: [127, 31, 12], note: 'tipped right', press: [58, 100] },
};
const PRESS = (tip) => [[78, 150], [52, 148], [44, 122], tip]; // the left flipper; mirror() for the right
function headache(frame) {
  const f = HEADACHE[frame];
  return [
    ...scarfTail(TAILS.idle),
    ...feet([[-1], [1]]),
    ...silhouette(),
    ...belly(),
    ...head({ eyes: squeezedEyes(), browList: PAINED_BROWS, beakKind: 'wince' }),
    ...scarf(),
    ...iceCube(f.cube, `ice cube on its head (${f.note})`),
    ...flippers('flippers pressing its earmuffs', [-1, 1].map((s) => reach(mirror(PRESS(f.press), s)))),
  ];
}

// Held by the scruff: the engine's grab point (anchor x, 40.8px down) is on its crown, under
// the earmuff band. It dangles, feet down and scarf tail hanging, clutching its ice cube and
// complaining, with its eyes on you.
const LIFT = placement({ dy: -3 });
function held() {
  return [
    ...scarfTail(TAILS.hang, 'scarf tail (hanging down)'),
    ...feet([[-1, 0, -8], [1, 0, -8]], 'feet (dangling)', { x: 16, y: 222, rx: 7.5, ry: 11.5 }),
    ...silhouette({ headT: LIFT.svg, body: [120, 162, 54, 58] }),
    ...belly([120, 178, 38, 36]),
    ...group(LIFT.svg, head({ beakKind: 'open' })),
    ...scarf(),
    ...iceCube([120, 172, 4], 'ice cube (clutched tight)'),
    ...flippers('flippers (clutching the ice cube)', [-1, 1].map((s) => HUG(s, { x: 30, y: 167, deg: 34, rx: 10.5, ry: 27 }))),
  ];
}

// Asleep, sitting down: the body settles onto the floor, the head drops and tilts with its
// eyes closed, the scarf tail lies limp, and it hugs the ice cube like a pillow, feet poking
// out in front.
const DOZE = placement({ dy: 16, deg: 5, py: 190 });
function sleep() {
  return [
    ...scarfTail(TAILS.droop, 'scarf tail (lying limp)'),
    ...silhouette({ headT: DOZE.svg, body: [120, 182, 64, 42] }),
    ...belly([120, 194, 46, 28]),
    ...group(DOZE.svg, [...head({ eyes: closedEyes('eyes closed', 3), browList: null }), ...scarf()]),
    ...feet([[-1], [1]], 'feet (poking out in front)', { x: 23, rx: 14 }),
    ...iceCube([120, 201, -3], 'ice cube (hugged like a pillow)'),
    ...flippers('flippers (hugging the ice cube)', [-1, 1].map((s) => HUG(s, { x: 30, y: 196, deg: 50, rx: 10.5, ry: 25 }))),
  ];
}

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates. Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'standing, hugging its ice cube, pupils drawn by the engine', draw: () => standing(), pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => standing({ eyes: closedEyes('eyes closed') }) },
  { name: 'walk-1', state: 'walk', note: 'waddling, left foot up, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'waddling, right foot up, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'beak open, pupils drawn by the engine', draw: () => standing({ beakKind: 'open' }), pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilt, one brow up, a flipper cupping its earmuff, pupils drawn by the engine',
    draw: confused, pupils: EYES.map(TILT.map) },
  { name: 'headache-1', state: 'headache', note: 'eyes squeezed shut, pressing its earmuffs, ice cube on its head tipped left', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'eyes squeezed shut, pressing its earmuffs, ice cube on its head hopping', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'eyes squeezed shut, pressing its earmuffs, ice cube on its head tipped right', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'dangling, clutching its ice cube, complaining, pupils drawn by the engine', draw: held,
    pupils: EYES.map(LIFT.map) },
  { name: 'sleep', state: 'sleep', note: 'asleep sitting down, hugging its ice cube like a pillow', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 6, headache: 6 };

// Looking anywhere (up to EYE_RANGE from its centre), each pupil stays on the cream face, clear
// of the brows, beak and cheeks. All of those move with the head, so this checks head
// coordinates, once for each face the engine draws pupils on.
function checkEyes() {
  const R = EYE_RADIUS + EYE_RANGE;
  const ring = ([cx, cy, rx, ry]) => Array.from({ length: 120 }, (_, i) =>
    [cx + rx * Math.cos((i * Math.PI) / 60), cy + ry * Math.sin((i * Math.PI) / 60)]);
  const curve = (pieces) => pieces.flatMap((q) => Array.from({ length: 25 }, (_, i) => qpt(q, i / 24)));
  const cheeks = BLUSH.flatMap(([x, y]) => ring([x, y, 8, 5]));
  const faces = [
    ['idle/walk', BROWS, [[curve(BEAK), 2]]],
    ['talk/held', BROWS, [[curve(UPPER_BEAK), 2], [curve(LOWER_BEAK), 2], [ring(OPEN_MOUTH), 1.5]]],
    ['confused', QUIZZICAL_BROWS, [[curve(BEAK), 2]]],
  ];
  for (const [label, browList, beakParts] of faces) {
    const keepOut = [['face edge', ring(FACE), 0], ['cheeks', cheeks, 0], ['brows', curve(browList), 1.5],
      ...beakParts.map(([pts, pad]) => ['beak', pts, pad])];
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
    '  "name": "Penguin",',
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
  put('h1', M, y, 'Ponkotsu &middot; Penguin skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    'Each pupil stays on the cream face wherever it looks, clear of the brows, beak and cheeks.', `width:${PAGE.w - 2 * M}px`);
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
  // on the cream face, never touching the brows, beak or cheeks.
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
<title>Ponkotsu - Penguin skin preview</title>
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
const PROFILE = join(tmpdir(), `ponkotsu-render-penguin-${process.pid}`);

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
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Penguin skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
