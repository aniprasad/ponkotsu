#!/usr/bin/env node
/*
 * Ponkotsu - "Night Owl" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/night-owl/ (format in
 * docs/skins.md) and design/night-owl/preview.html. With --render it also
 * screenshots design/night-owl/preview.png with headless Edge (or Chrome via
 * BROWSER=<path>).
 *
 *   node design/night-owl/build.mjs [--render]
 *
 * A round periwinkle owl in a rose polka-dot nightcap: chatty after dark, dozy
 * by day. Every pose shares one 240x240 canvas with the feet resting on y=228
 * (anchor [120, 228]), the same scale as the ducks. Pupils are left out of
 * idle/walk/talk/confused/held: the engine draws them at eyes.positions so they
 * can follow the cursor. Each sits in a pale socket under a thin, drooping lid
 * drawn in the pupil colour, so the eye reads as half-closed and sleepy: looking
 * up, a pupil slides into its lid but never past it, and it never leaves the
 * socket (checkEyes() proves both for every direction). Held, it's wide awake
 * and the pupils stay inside round whites.
 * No shadows or effects ("?", Zzz, sweat, pain lines) are baked in.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'night-owl');
const SKIN_FROM_PREVIEW = '../../skins/night-owl'; // SKIN_DIR relative to preview.html

const W = 240, H = 240;
const GROUND = 228;
const ANCHOR = [120, GROUND];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 6, EYE_RANGE = 3.5; // engine-drawn pupils (image px): skin.json "eyes"
// At rest a pupil's top tucks LID_TUCK px under its thin lid. Looking straight up takes it
// LID_TUCK + EYE_RANGE deep, so the lid is that thick (plus a hair of margin).
const LID_TUCK = 0.4, LID_W = LID_TUCK + EYE_RANGE + 0.1;
const SOCKET_ROOM = 2.2; // between a pupil's lowest reach and the bottom of its pale socket
const WHITE_R = 12.5; // the round whites of its wide-awake eyes (held)

const C = {
  line: '#3A3572',                                   // outlines
  body: '#7C78C4', wing: '#615CAA',                  // periwinkle feathers
  face: '#EEE6F7', belly: '#D9D3F2', speck: '#8E88CF',
  ink: '#241F3D',                                    // pupils (eyes.color), lids, closed eyes
  white: '#FFFFFF', blush: '#F59AB0',
  beak: '#F4B54A', beakLine: '#B07418',              // beak and toes
  mouth: '#6B2E3E', tongue: '#F08A9A',
  cap: '#F3B9CC', capLine: '#B0607E', capLight: '#FFF2F6',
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
// A round owl seen from the front: a big round head on a plump body, a pale heart-shaped face,
// folded wings at the sides, orange toes underneath and bed-head tufts poking out sideways from
// under its nightcap. Head coordinates are those of the standing pose (crown y=40, face y=66..142);
// poses that move the head wrap its parts in a placement(). `s` is -1 for the image-left side, 1
// for the right.
const HEAD = [P('M72 78Q54 74 46 60Q62 60 76 68Z'), P('M168 78Q186 74 194 60Q178 60 164 68Z'), O(120, 98, 58)];
const BODY = [120, 166, 60, 52];

// Head (with its tufts) and body outlined as one shape.
function silhouette({ headT, bodyT, body = BODY } = {}) {
  return outlined('body, head and bed-head tufts', [moved(bodyT, [E(...body)]), moved(headT, HEAD)], C.body, C.line, 4);
}
const SPECKS = [[106, 162], [134, 162], [120, 176], [100, 190], [140, 190], [120, 202]];
function belly({ b = [120, 178, 40, 34], transform, specks = SPECKS } = {}) {
  return [
    '<!-- belly -->',
    E(...b, { fill: C.belly, transform }),
    '<!-- chevron speckles -->',
    stroke(specks.map(([x, y]) => D`M${x - 4} ${y - 2}L${x} ${y + 2}L${x + 4} ${y - 2}`).join(''), C.speck, 2.2, { transform }),
  ];
}

// Feet: three orange toes each. [s, lift, deg, dx]: unlifted, the middle toe's outline rests on
// the ground line.
const TOES = [[12, -1, 5.5, 4.5], [20, 0, 6.5, 5], [28, -1, 5.5, 4.5]]; // [x from the middle, dy, rx, ry]
const FOOT_Y = GROUND - 2 - 5;
function feet(list, note = 'feet') {
  const shapes = list.flatMap(([s, lift = 0, deg = 0, dx = 0]) => {
    const transform = lift || deg || dx
      ? `translate(${n(dx * s)} ${n(-lift)}) rotate(${n(deg * s)} ${n(120 + 20 * s)} ${n(FOOT_Y)})` : undefined;
    return TOES.map(([x, y, rx, ry]) => E(120 + x * s, FOOT_Y + y, rx, ry, { transform }));
  });
  return outlined(note, shapes, C.beak, C.beakLine, 2);
}

// Wings: [x, y, deg, rx, ry] ellipses.
const wings = (note, list) =>
  outlined(note, list.map(([x, y, deg, rx = 16, ry = 36]) => E(0, 0, rx, ry, { transform: at(x, y, deg) })), C.wing, C.line, 3);
// The same wing turned `a` degrees around its top end (the shoulder); positive turns clockwise,
// so a hanging wing's tip moves left.
function swing([x, y, deg, rx = 16, ry = 36], a) {
  const rad = (v) => (v * Math.PI) / 180;
  const tx = x + ry * Math.sin(rad(deg)), ty = y - ry * Math.cos(rad(deg));
  const dx = x - tx, dy = y - ty, c = Math.cos(rad(a)), s = Math.sin(rad(a));
  return [tx + dx * c - dy * s, ty + dx * s + dy * c, deg + a, rx, ry];
}
const FOLDED = [[66, 168, -10], [174, 168, 10]];

// ---------------------------------------------------------------- face (head coordinates)
const FACE_D = 'M120 80C108 60 64 64 64 100C64 128 98 136 120 142C142 136 176 128 176 100C176 64 132 60 120 80Z';
const EYES = [[94, 102], [146, 102]]; // engine pupil centres on the standing head
const faceDisc = () => outlined('heart-shaped face', [P(FACE_D)], C.face, C.line, 1.5);
const blush = () => ['<!-- blush -->', `<g fill="${C.blush}" opacity=".6">`, ...indent([E(80, 120, 8, 5), E(160, 120, 8, 5)]), '</g>'];

// A half-closed, sleepy eye around an engine-drawn pupil centred at p: a thin lid in the pupil
// colour lying right on the pupil (see LID_TUCK), its inner end a little higher and its outer
// corner drooping, over a pale socket with a faint lower lid. Looking up, the pupil slides into
// the lid but never past it; anywhere else it stays inside the socket (checkEyes). `side`: -1 for
// the image-left eye, 1 for the right.
function lidSpec([x, y], side, { tuck = LID_TUCK, w = LID_W, halfIn = 11.5, halfOut = 13, rise = 0.8, droop = 2.2 } = {}) {
  const c = y - EYE_RADIUS + tuck - w / 2; // lid centre line, over the pupil
  const from = [x - side * halfIn, c - rise], to = [x + side * halfOut, c + droop]; // inner end, outer corner
  return { p: [x, y], side, w, from, ctrl: [2 * x - (from[0] + to[0]) / 2, 2 * c - (from[1] + to[1]) / 2], to };
}
const lidPath = (s) => D`M${s.from[0]} ${s.from[1]}Q${s.ctrl[0]} ${s.ctrl[1]} ${s.to[0]} ${s.to[1]}`;
// The socket's lower edge: a cubic from the outer corner down round under the pupil and back up to
// the inner end (bulging out a little at the sides), reaching SOCKET_ROOM below the pupil's lowest
// reach.
function socketCurve(s, bulge = 3) {
  const bottom = s.p[1] + EYE_RANGE + EYE_RADIUS + SOCKET_ROOM, k = (bottom - (s.from[1] + s.to[1]) / 2) / 0.75;
  return [s.to, [s.to[0] + s.side * bulge, s.to[1] + k], [s.from[0] - s.side * bulge, s.from[1] + k], s.from];
}
const socketD = (s) => {
  const [, c1, c2, end] = socketCurve(s);
  return lidPath(s) + D`C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${end[0]} ${end[1]}Z`;
};
const lowerLidD = (s) => 'M' + Array.from({ length: 13 }, (_, i) => bez(socketCurve(s), 0.2 + (0.6 * i) / 12))
  .map(([x, y]) => `${n(x)} ${n(y)}`).join('L');
// Two tiny lashes at an outer corner [x, y].
const lashD = ([x, y], side) => D`M${x} ${y}l${side * 3.6} 2.2M${x - side * 2.4} ${y - 1}l${side * 3.4} 0.2`;
const LIDS = EYES.map((p, i) => lidSpec(p, i ? 1 : -1));
const lids = (specs = LIDS, note = 'sleepy half-closed eyes (the engine draws the pupils)') => [
  `<!-- ${note} -->`,
  `<g fill="${C.white}">`,
  ...indent(specs.map((s) => P(socketD(s)))),
  '</g>',
  ...specs.map((s) => stroke(lowerLidD(s), C.speck, 1.2)),
  ...specs.map((s) => stroke(lidPath(s), C.ink, s.w)),
  stroke(specs.map((s) => lashD(s.to, s.side)).join(''), C.ink, 1.6),
];
const closedEyes = (note, sag = 4.5) => [
  `<!-- ${note} -->`,
  stroke(EYES.map(([x, y]) => D`M${x - 11} ${y - 3}Q${x} ${y - 3 + 2 * sag} ${x + 11} ${y - 3}`).join(''), C.ink, 3.6),
  stroke(EYES.map(([x, y], i) => lashD([x + (i ? 11 : -11), y - 3], i ? 1 : -1)).join(''), C.ink, 1.6),
];
const squeezedEyes = () =>
  ['<!-- eyes squeezed shut -->', stroke('M86.5 94L101.5 102L86.5 110M153.5 94L138.5 102L153.5 110', C.ink, 4.5)];
const wideEyes = () =>
  outlined('eyes wide open (the engine draws the pupils)', EYES.map(([x, y]) => O(x, y, WHITE_R)), C.white, C.line, 1.2);

const BEAK = 'M111 112Q120 107 129 112Q125 122 120 127Q115 122 111 112Z';
const SHORT_BEAK = 'M111 110Q120 105 129 110Q125 117 120 120Q115 117 111 110Z';
function beak(kind = 'closed') {
  const top = (d) => outlined('beak', [P(d)], C.beak, C.beakLine, 2);
  const open = (note, shape, tongue) => [...outlined(note, [shape], C.mouth, C.beakLine, 1.5), ...(tongue ? [tongue] : []), ...top(SHORT_BEAK)];
  switch (kind) {
    case 'talk': return open('open beak', E(120, 124, 8, 6), E(120, 127, 4.5, 2.4, { fill: C.tongue }));
    case 'wince': return open('wincing open beak', E(120, 124, 8, 6));
    case 'gasp': return open('beak open in surprise', E(120, 125, 6, 7));
    default: return top(BEAK);
  }
}

// ---------------------------------------------------------------- the nightcap
// A rose polka-dot nightcap pulled over the crown, its tip flopping to the right with a pompom;
// the cream band sits across the forehead.
function nightcap(transform, note = 'nightcap') {
  return [
    `<!-- ${note} -->`,
    ...group(transform, [
      ...outlined('cap', [P('M70 62C72 30 104 14 134 16C164 18 190 34 200 58C186 46 170 46 168 58Q120 38 70 62Z')], C.cap, C.capLine, 3),
      '<!-- polka dots -->',
      `<g fill="${C.capLight}">`,
      ...indent([O(98, 40, 3.2), O(124, 28, 3.2), O(152, 30, 3.2), O(176, 42, 3)]),
      '</g>',
      ...outlined('band', [P('M62 78Q120 52 178 78L174 62Q120 38 66 62Z')], C.capLight, C.capLine, 2.5),
      ...outlined('pompom', [O(202, 62, 11)], C.capLight, C.capLine, 2.5),
    ]),
  ];
}

// Face, eyes, beak and cap, in head coordinates.
const headParts = ({ headT, eyes = lids(), beakKind = 'closed', capT, capNote } = {}) =>
  group(headT, [...faceDisc(), ...blush(), ...eyes, ...beak(beakKind), ...nightcap(capT, capNote)]);

// ---------------------------------------------------------------- lid check
// For every look direction and distance up to EYE_RANGE, no part of a pupil may show above or
// beside its lid: whatever is higher than the lid's lower edge must lie inside the lid's stroke.
// Also measures the largest gap under the lid when looking down.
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
// Drawing order: feet, the outlined silhouette, belly, wings, then the head parts on top
// (wings that reach the head are drawn after it).
function idle({ eyes, beakKind } = {}) {
  return [...feet([[-1], [1]]), ...silhouette(), ...belly(), ...wings('folded wings', FOLDED), ...headParts({ eyes, beakKind })];
}

// Walking: a waddle. One foot steps up and out, the body rocks up on that side and that wing
// swings out; the head (and the cap) stay put. The engine leans frame 1 to the right, so frame 1
// lifts the image-left foot (s = -1).
function walk(s) {
  const bodyT = `rotate(${-3 * s} 120 166)`;
  return [
    ...feet([[s, 7, 12, 3], [-s]], 'feet (one stepping)'),
    ...silhouette({ bodyT }),
    ...belly({ transform: bodyT }),
    ...wings('wings (one swinging out)', FOLDED.map((w, i) => ((i ? 1 : -1) === s ? swing(w, -14 * s) : w))),
    ...headParts(),
  ];
}

// Confused: the head tilts around the neck with one lid narrowed and the other arched, the cap
// slips toward the low side, and the right wing reaches up behind the head to scratch under it.
const TILT = placement({ deg: -9, px: 120, py: 160 });
const CONFUSED_LIDS = [
  lidSpec(EYES[0], -1, { tuck: 1.3, w: 1.3 + EYE_RANGE + 0.1, rise: 0.2, droop: 1.6 }), // narrowed
  lidSpec(EYES[1], 1, { tuck: 0, w: EYE_RANGE + 0.1, rise: -1.2, droop: 0.4 }), // raised, wide open
];
function confused() {
  return [
    ...outlined('right wing (up behind its head, scratching)', [P(tube([[166, 150], [202, 138], [204, 96], [178, 72]], 26, 12))],
      C.wing, C.line, 3),
    ...feet([[-1], [1]]),
    ...silhouette({ headT: TILT.svg }),
    ...belly(),
    ...wings('left wing', [FOLDED[0]]),
    '<!-- head tilted around the neck; everything on it turns with it -->',
    ...headParts({
      headT: TILT.svg, eyes: lids(CONFUSED_LIDS, 'lids: left eye narrowed, right one arched (the engine draws the pupils)'),
      capT: 'translate(-3 3) rotate(-5 120 60)', capNote: 'nightcap (slipping)',
    }),
  ];
}

// Headache: eyes squeezed shut, beak open in a wince, wings clutching the sides of its head, and
// the nightcap slipping crooked: tipped left, bounced up, tipped right (played 1-2-3-2).
const HEADACHE = {
  1: { cap: 'rotate(-12 120 60) translate(0 10)', note: 'slipped left', wings: [[62, 104, 16], [178, 104, -16]] },
  2: { cap: 'translate(0 4) rotate(-3 120 60)', note: 'bounced up', wings: [[64, 101, 20], [176, 101, -20]] },
  3: { cap: 'rotate(9 120 60) translate(0 10)', note: 'slipped right', wings: [[62, 104, 16], [178, 104, -16]] },
};
function headache(frame) {
  const f = HEADACHE[frame];
  return [
    ...feet([[-1], [1]]),
    ...silhouette(),
    ...belly(),
    ...headParts({ eyes: squeezedEyes(), beakKind: 'wince', capT: f.cap, capNote: `nightcap (${f.note})` }),
    ...wings('wings clutching its head', f.wings.map(([x, y, deg]) => [x, y, deg, 15, 32])),
  ];
}

// Held (or in the air): picked up by the top of its head, nightcap and all (the engine's grab
// point, 40.8px down, is in the cap). Wide awake, beak open, it holds the cap on with both wings
// while its toes dangle.
function held() {
  return [
    ...outlined('toes (dangling)', [-1, 1].flatMap((s) =>
      [E(120 + 13 * s, 226, 4.2, 6.5), E(120 + 21 * s, 228, 4.6, 7), E(120 + 29 * s, 226, 4.2, 6.5)]), C.beak, C.beakLine, 2),
    ...silhouette({ body: [120, 168, 56, 54] }),
    ...belly({ b: [120, 182, 37, 34], specks: SPECKS.map(([x, y]) => [x, y + 6]) }),
    ...headParts({ eyes: wideEyes(), beakKind: 'gasp', capT: 'translate(0 3)', capNote: 'nightcap (held on tight)' }),
    ...wings('wings holding the cap on', [[60, 100, 12, 14, 32], [180, 100, -12, 14, 32]]),
  ];
}

// Asleep: head sunk into its fluffed-up body, eyes closed, wings wrapped round its tummy and the
// nightcap pulled down snug.
const DOZE = placement({ dy: 12, deg: 3, py: 190 });
function sleep() {
  return [
    ...feet([[-1], [1]]),
    ...silhouette({ headT: DOZE.svg, body: [120, 170, 64, 50] }),
    ...belly({ b: [120, 182, 42, 32] }),
    ...headParts({
      headT: DOZE.svg, eyes: closedEyes('eyes closed', 3.5),
      capT: 'translate(2 8) rotate(6 120 60)', capNote: 'nightcap (pulled down snug)',
    }),
    ...wings('wings wrapped round its tummy', [[82, 186, -38, 17, 36], [158, 186, 38, 17, 36]]),
  ];
}

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates. Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'standing, sleepy-lidded, pupils drawn by the engine', draw: () => idle(), pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => idle({ eyes: closedEyes('eyes closed') }) },
  { name: 'walk-1', state: 'walk', note: 'left foot stepping, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'right foot stepping, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'beak open, pupils drawn by the engine', draw: () => idle({ beakKind: 'talk' }), pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilt, one lid narrowed, scratching under its cap, pupils drawn by the engine',
    draw: confused, pupils: EYES.map(TILT.map) },
  { name: 'headache-1', state: 'headache', note: 'eyes squeezed shut, wings on its head, cap slipped left', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'eyes squeezed shut, wings on its head, cap bounced up', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'eyes squeezed shut, wings on its head, cap slipped right', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'wide awake, holding its cap on, toes dangling, pupils drawn by the engine', draw: held, pupils: EYES },
  { name: 'sleep', state: 'sleep', note: 'asleep, wings wrapped round, cap pulled down', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 6, headache: 6 };

// Below its lid's lower edge, every part of a pupil (any direction, up to EYE_RANGE) must stay
// inside its pale socket and clear of the lower-lid line. Returns the smallest clearance.
function checkSocket(spec) {
  const lid = Array.from({ length: 121 }, (_, i) => {
    const t = i / 120, u = 1 - t;
    return [0, 1].map((j) => u * u * spec.from[j] + 2 * u * t * spec.ctrl[j] + t * t * spec.to[j]);
  });
  const lower = Array.from({ length: 121 }, (_, i) => bez(socketCurve(spec), i / 120));
  const poly = [...lid, ...lower]; // inner end -> outer corner along the lid, then back along the bottom
  const inPoly = ([x, y]) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  const sorted = [...lid].sort((a, b) => a[0] - b[0]);
  const lidBottom = (x) => {
    const i = Math.max(1, sorted.findIndex(([cx]) => cx >= x)), [x0, y0] = sorted[i - 1], [x1, y1] = sorted[Math.min(i, sorted.length - 1)];
    return (x1 === x0 ? y0 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0)) + spec.w / 2;
  };
  let clearance = Infinity;
  for (let m = 0; m <= EYE_RANGE + 1e-9; m += EYE_RANGE / 5) {
    for (let deg = 0; deg < 360; deg += 3) {
      const a = (deg * Math.PI) / 180, c = [spec.p[0] + m * Math.cos(a), spec.p[1] + m * Math.sin(a)];
      for (let k = 0; k < 90; k++) {
        const b = (k / 90) * 2 * Math.PI, q = [c[0] + EYE_RADIUS * Math.cos(b), c[1] + EYE_RADIUS * Math.sin(b)];
        if (q[1] < lidBottom(q[0])) continue; // under the lid: checkLid's job
        clearance = Math.min(clearance, inPoly(q) ? Math.min(...lower.map(([x, y]) => Math.hypot(q[0] - x, q[1] - y))) : -1);
      }
    }
  }
  return clearance;
}

// Lids (idle/walk/talk and confused): a pupil never shows above or beside its lid, and never
// leaves its socket. Held: the pupil never leaves the white.
function checkEyes() {
  for (const [label, specs] of [['idle/walk/talk', LIDS], ['confused', CONFUSED_LIDS]]) {
    specs.forEach((spec, i) => {
      const { poke } = checkLid(spec), room = checkSocket(spec);
      console.log(`eye check, ${label}, ${i ? 'right' : 'left'} eye: pupil shows past the lid by ${n(poke)}px (must be 0); ` +
        `stays ${n(room)}px inside the socket's lower edge (must be > 0.8)`);
      if (poke > 0.05) throw new Error(`a pupil shows past its lid (${label})`);
      if (!(room > 0.8)) throw new Error(`a pupil can leave its socket (${label})`);
    });
  }
  const room = WHITE_R - EYE_RANGE - EYE_RADIUS;
  console.log(`white check, held: looking anywhere, the pupil stays ${n(room)}px inside the white (must be > 0)`);
  if (!(room > 0)) throw new Error('a pupil can leave its white (held)');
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
    '  "name": "Night Owl",',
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
  put('h1', M, y, 'Ponkotsu &middot; Night Owl skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    'Each pupil sits in a pale socket under a thin lid of its own colour: looking up, it slides into the lid but never past it, and it never leaves the socket. Held, it is wide awake and the pupils stay inside the whites.', `width:${PAGE.w - 2 * M}px`);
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
  // tucked under (or below) its lid, never above it, and inside the whites when held.
  const Z = 4, tile = [36, 32];
  put('h2', M, y, `Eyes at ${Z}&times; for nine look directions at full range (${EYE_RANGE}px): ` +
    'up-left, up, up-right, left, centre, right, down-left, down, down-right');
  y += 26;
  const dirs = [[-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  const closeups = [
    ['idle', 'idle / walk / talk, right eye', EYES[1]],
    ['confused', 'confused, left eye (narrowed)', pose.confused.pupils[0]],
    ['confused', 'confused, right eye (raised)', pose.confused.pupils[1]],
    ['held', 'held, right eye (wide awake)', pose.held.pupils[1]],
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
<title>Ponkotsu - Night Owl skin preview</title>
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
const PROFILE = join(tmpdir(), `ponkotsu-render-night-owl-${process.pid}`);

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
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Night Owl skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
