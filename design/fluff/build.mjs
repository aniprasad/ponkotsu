#!/usr/bin/env node
/*
 * Ponkotsu - "Fluff" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/fluff/ (format in docs/skins.md) and
 * design/fluff/preview.html.
 *
 *   node design/fluff/build.mjs [--render] [--check]
 *
 *   --render  also exports design/fluff/preview.png with headless Edge (or Chrome via BROWSER=<path>).
 *   --check   validates skins/fluff/ with the app's own parseManifest (src/skins/manifest.ts,
 *             transpiled with the repo's TypeScript), checks that every state is drawn (2+ walk and
 *             headache frames), that every image exists and has the idle canvas size, and measures
 *             where each pose touches the ground.
 *
 * Every pose shares one 220x240 canvas with the feet resting on y=228 (anchor [110, 228]).
 * The big sparkly eyes are part of the art (engine-drawn pupils are plain discs and would cover
 * the sparkles), so skin.json has no "eyes". Without them the engine puts the head at 42% of the
 * canvas height (110, 100.8) and the grab point at (110, 40.8), where the tuft meets the head;
 * the head is drawn around those points. No shadows or effects are baked in.
 */
import { writeFileSync, readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const SKIN_DIR = join(ROOT, 'skins', 'fluff');
const SKIN_FROM_PREVIEW = '../../skins/fluff'; // SKIN_DIR relative to preview.html

const W = 220, H = 240;
const ANCHOR = [110, 228];
const GROUND = ANCHOR[1];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const FPS = { walk: 6, headache: 5 };

const C = {
  ink: '#33240F', white: '#FFFFFF', glint: '#7A5C34',
  yellow: '#FFE45C', yellowLine: '#D29C00', belly: '#FFF5C2', cheek: '#FFA898',
  orange: '#FF9A1F', orangeDark: '#E87A10', orangeLine: '#BF5F00', mouth: '#8A3B12', tongue: '#F2806E',
};
// Outline widths (the part outside each shape).
const LINE = { fluff: 4, feet: 3, bill: 3, mouth: 2.5 };

// ---------------------------------------------------------------- SVG writer
const n = (v) => String(Math.round(v * 100) / 100);
const indent = (lines, depth = 1) => lines.map((l) => '  '.repeat(depth) + l);
const attrs = (o = {}) =>
  Object.entries(o).map(([k, v]) => ` ${k}="${typeof v === 'number' ? n(v) : v}"`).join('');
const E = (cx, cy, rx, ry, a) => `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(rx)}" ry="${n(ry)}"${attrs(a)}/>`;
const O = (cx, cy, r, a) => `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}"${attrs(a)}/>`;
const path = (d, a) => `<path d="${d}"${attrs(a)}/>`;
const at = (x, y, deg = 0) => `translate(${n(x)} ${n(y)})` + (deg ? ` rotate(${n(deg)})` : '');
const turn = (deg, [cx, cy]) => `rotate(${n(deg)} ${n(cx)} ${n(cy)})`;
const stroke = (d, color, width, extra) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"${attrs(extra)}/>`;
const group = (transform, lines) => [`<g transform="${transform}">`, ...indent(lines), '</g>'];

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

// ---------------------------------------------------------------- geometry
const rad = (deg) => (deg * Math.PI) / 180;
const xy = ([x, y]) => `${n(x)} ${n(y)}`;
function rotated([x, y], deg, [cx, cy] = [0, 0]) {
  const a = rad(deg), dx = x - cx, dy = y - cy;
  return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)];
}

// Small seeded PRNG (mulberry32): the hand-made unevenness is identical in every pose.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Smooth path through points: a Catmull-Rom spline written as cubic Beziers.
function smooth(points, closed) {
  const N = points.length;
  const get = (i) => (closed ? points[(i + N) % N] : points[Math.max(0, Math.min(N - 1, i))]);
  let d = `M${xy(points[0])}`;
  for (let i = 0; i < (closed ? N : N - 1); i++) {
    const [p0, p1, p2, p3] = [get(i - 1), get(i), get(i + 1), get(i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${xy(c1)} ${xy(c2)} ${xy(p2)}`;
  }
  return closed ? `${d} Z` : d;
}

// Scalloped ellipse: `bumps` round bulges about `depth` px deep. `wobble` varies their size and
// spacing a little (seeded), so the fluff looks hand-made rather than stamped. `egg` widens the
// +y end (or the -y end when negative), like a mitten.
function fluff({ cx = 0, cy = 0, rx, ry, bumps, depth, phase = 0, wobble = 0.5, seed = 1, egg = 0 }) {
  const rnd = random(seed), step = (2 * Math.PI) / bumps;
  const angles = Array.from({ length: bumps }, (_, i) => phase + (i + (rnd() - 0.5) * 0.4 * wobble) * step);
  const depths = angles.map(() => depth * (1 + (rnd() - 0.5) * 0.7 * wobble));
  const p = (a, k = 0) => xy([cx + (rx + k) * Math.cos(a) * (1 + egg * Math.sin(a)), cy + (ry + k) * Math.sin(a)]);
  let d = `M${p(angles[0])}`;
  for (let i = 0; i < bumps; i++) {
    const a0 = angles[i], a1 = i + 1 < bumps ? angles[i + 1] : angles[0] + 2 * Math.PI;
    d += ` Q${p((a0 + a1) / 2, depths[i])} ${p(a1)}`;
  }
  return `${d} Z`;
}

// The tuft: a tapered brush stroke leaving the head at `base`, heading `angle` degrees
// (-90 = straight up) and turning by `bend` degrees on the way to its tip (+ = clockwise).
// `ease` > 1 saves the bend for the end, so it curls; `taper` < 1 keeps it thick for longer.
function tuft({ base, angle, bend, length, width = 24, tip = 3, ease = 1.6, taper = 0.65 }) {
  const steps = 32, ds = length / steps, spine = [];
  let [x, y] = base;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps, h = rad(angle + bend * u ** ease);
    spine.push({ x, y, h, half: (tip + (width - tip) * (1 - u) ** taper) / 2 });
    x += Math.cos(h) * ds;
    y += Math.sin(h) * ds;
  }
  const side = (s) => spine.map(({ x, y, h, half }) => [x + s * Math.sin(h) * half, y - s * Math.cos(h) * half]);
  const end = spine[steps], cap = [];
  for (let i = 1; i < 6; i++) {
    const a = end.h - Math.PI / 2 + (i / 6) * Math.PI;
    cap.push([end.x + Math.cos(a) * end.half, end.y + Math.sin(a) * end.half]);
  }
  return smooth([...side(1), ...cap, ...side(-1).reverse()], true);
}

// Dizzy eye: a spiral from the centre out to radius r, mirrored with dir = -1, turned by `spin`.
function spiral([cx, cy], r, spin, dir, turns = 1.85) {
  const total = turns * 2 * Math.PI, steps = Math.round(turns * 16), pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * total, rr = 1.6 + (r - 1.6) * (t / total), a = dir * t + rad(spin);
    pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
  }
  return smooth(pts, false);
}

// Feet: unions of ellipses { cx, cy, rx, ry } in local coordinates (toes at the bottom), so
// they can be put on the ground exactly whatever their angle.
const ell = (cx, cy, rx, ry = rx) => ({ cx, cy, rx, ry });
const FOOT_SCALE = 1.2;
const STAND_FOOT = [ell(0, -12, 18, 9), ell(-13.5, -6, 6), ell(0, -6.5, 6.5), ell(13.5, -6, 6)];
const DANGLE_FOOT = [ell(0, -1, 5, 8), ell(0, 12, 10, 9), ell(-8, 19.5, 4.6), ell(0, 22, 5), ell(8, 19.5, 4.6)];

// Lowest point of the shapes after turning them by `deg` about the local origin.
function lowest(shapes, deg) {
  const a = rad(deg);
  return Math.max(...shapes.map((s) => rotated([s.cx, s.cy], deg)[1] + Math.hypot(s.rx * Math.sin(a), s.ry * Math.cos(a))));
}

// One foot at x, turned by `deg`, with its outline's bottom `lift` px above the ground line.
function foot(shapes, x, { deg = 0, lift = 0, scale = FOOT_SCALE } = {}) {
  const list = shapes.map((s) => ell(s.cx * scale, s.cy * scale, s.rx * scale, s.ry * scale));
  const y = GROUND - LINE.feet - lift - lowest(list, deg);
  const inner = list.map((s) => (s.rx === s.ry ? O(s.cx, s.cy, s.rx) : E(s.cx, s.cy, s.rx, s.ry))).join('');
  return `<g transform="${at(x, y, deg)}">${inner}</g>`;
}

// ---------------------------------------------------------------- body parts
// Coordinates are for the standing pose: head centre (110, 98), feet on y=228.
const HEAD = { cx: 110, cy: 98, rx: 60, ry: 55, bumps: 22, depth: 9, phase: 0.2, seed: 7 };
const BODY = { cx: 110, cy: 166, rx: 57, ry: 43, bumps: 18, depth: 9, phase: 0.1, seed: 3 };
const BELLY = { cx: 110, cy: 180, rx: 32, ry: 21, bumps: 13, depth: 4, phase: 0.3, seed: 5, wobble: 0.3 };
const WING = { rx: 13, ry: 24, bumps: 9, depth: 7, phase: 0.35, seed: 9 };

const feet = (list, note = 'feet') => outlined(note, list, C.orange, C.orangeLine, LINE.feet);
const STAND_FEET = () => [foot(STAND_FOOT, 83), foot(STAND_FOOT, 137)];

// [x, y, deg, width, length, egg]: a fluffy wing centred at x, y (sizes relative to WING).
const wing = ([x, y, deg, kx = 1, ky = kx, egg = 0]) =>
  path(fluff({ ...WING, rx: WING.rx * kx, ry: WING.ry * ky, egg }), { transform: at(x, y, deg) });
const wings = (note, list) => outlined(note, list.map(wing), C.yellow, C.yellowLine, LINE.fluff);
const IDLE_WINGS = [[54, 164, 30, 1.05], [166, 164, -30, 1.05]];

const body = ({ shape = BODY, transform } = {}) =>
  outlined('body', [path(fluff(shape), transform && { transform })], C.yellow, C.yellowLine, LINE.fluff);
const belly = ({ shape = BELLY, transform } = {}) =>
  ['<!-- belly -->', path(fluff(shape), { fill: C.belly, ...(transform && { transform }) })];

// The head and its tuft share one outline. `dy` lowers the head (sleep).
const head = (t, dy = 0) =>
  outlined('head + tuft', [path(tuft(t)), path(fluff({ ...HEAD, cy: HEAD.cy + dy }))], C.yellow, C.yellowLine, LINE.fluff);

const EYES = [[85, 96], [135, 96]];
const cheeks = (y = 117) => [
  '<!-- cheeks -->',
  `<g fill="${C.cheek}" opacity=".7">`,
  ...indent([E(70, y, 10.5, 6.5), E(150, y, 10.5, 6.5)]),
  '</g>',
];

// Big glossy eye: a dark oval, a soft glint along its bottom and two white sparkles.
function eye([x, y], { rx = 11.5, ry = 13 } = {}) {
  return [
    E(x, y, rx, ry, { fill: C.ink }),
    stroke(`M${xy([x - rx * 0.5, y + ry * 0.6])} Q${xy([x, y + ry * 0.9])} ${xy([x + rx * 0.5, y + ry * 0.6])}`, C.glint, 2),
    O(x - rx * 0.33, y - ry * 0.34, rx * 0.38, { fill: C.white }),
    O(x + rx * 0.4, y + ry * 0.3, rx * 0.16, { fill: C.white }),
  ];
}
const eyes = (pts, opts = {}, note = 'eyes (sparkly)') => [`<!-- ${note} -->`, ...pts.flatMap((p) => eye(p, opts))];
const closedEyes = (d, note = 'eyes closed') => [`<!-- ${note} -->`, stroke(d, C.ink, 4)];

// Bill seen from the front: what shows under the upper bill first, then the upper bill.
// Open mouths list [dy, rx, ry] for the lower bill (jaw), the dark inside and the tongue.
const MOUTHS = {
  talk: { jaw: [16, 11.5, 7], open: [10, 10.5, 7.5], tongue: [14, 6, 3] },
  wince: { jaw: [16.5, 11, 7.5], open: [10.5, 9.5, 8] },
  gasp: { jaw: [16, 9, 7.5], open: [10.5, 8, 8] },
  huh: { jaw: [13.5, 8.5, 5.5], open: [9.5, 6.5, 5] },
};
function beak({ x = 110, y = 112, mouth = 'closed' } = {}) {
  const w = 17, m = MOUTHS[mouth], lines = [];
  if (!m) {
    lines.push(...outlined('lower bill', [E(x, y + 10, 10, 4.5)], C.orangeDark, C.orangeLine, LINE.mouth));
  } else {
    const [jy, jx, jh] = m.jaw, [oy, ox, oh] = m.open;
    lines.push(...outlined('lower bill (open)', [E(x, y + jy, jx, jh)], C.orangeDark, C.orangeLine, LINE.mouth));
    lines.push('<!-- inside of the mouth -->', E(x, y + oy, ox, oh, { fill: C.mouth }));
    if (m.tongue) lines.push(E(x, y + m.tongue[0], m.tongue[1], m.tongue[2], { fill: C.tongue }));
  }
  const upper = `M${xy([x - w, y])} Q${xy([x, y - 11])} ${xy([x + w, y])} Q${xy([x + w - 3, y + 10])} ${xy([x, y + 11])} ` +
    `Q${xy([x - w + 3, y + 10])} ${xy([x - w, y])} Z`;
  lines.push(...outlined('upper bill', [path(upper)], C.orange, C.orangeLine, LINE.bill));
  return lines;
}

// ---------------------------------------------------------------- poses
const TUFT = {
  idle: { base: [112, 58], angle: -104, bend: 118, length: 58 },
  confused: { base: [112, 58], angle: -100, bend: 200, length: 62, width: 22, ease: 1.5 },
  held: { base: [112, 58], angle: -92, bend: 40, length: 47, width: 22, ease: 2.4 },
  sleep: { base: [108, 72], angle: -115, bend: -125, length: 54, width: 22, ease: 1.3 },
};
const BLINK = 'M74 95 Q85 104 96 95 M124 95 Q135 104 146 95';

const standing = (t = TUFT.idle) => [...feet(STAND_FEET()), ...wings('wings', IDLE_WINGS), ...body(), ...belly(), ...head(t)];
const face = (mouth = 'closed') => [...cheeks(), ...eyes(EYES), ...beak({ mouth })];

// Front-facing waddle (side -1: image-left foot up, +1: image-right foot up). The head stays
// put; the body rocks over the planted foot, the lifted side's wing swings out and the tuft
// lags behind the engine's sway (it leans the sprite toward the planted foot).
function walk(s) {
  const rock = turn(4 * s, [110, 118]);
  const planted = foot(STAND_FOOT, 110 - 25 * s);
  const lifted = foot(STAND_FOOT, 110 + 31 * s, { deg: -14 * s, lift: 9 });
  const out = [110 + 55 * s, 158, -48 * s], tuck = [110 - 54 * s, 166, 12 * s];
  return [
    ...feet(s < 0 ? [lifted, planted] : [planted, lifted]),
    ...wings('wings', s < 0 ? [out, tuck] : [tuck, out]),
    ...body({ transform: rock }),
    ...belly({ transform: rock }),
    ...head({ ...TUFT.idle, angle: TUFT.idle.angle + 8 * s }),
    ...face(),
  ];
}

// Confused: the head and everything on it tilts around the neck; one wing goes up to the
// cheek ("hmm?").
const TILT = { deg: -11, about: [110, 152] };
function confused() {
  return [
    ...feet(STAND_FEET()),
    ...wings('left wing', [IDLE_WINGS[0]]),
    ...body(),
    ...belly(),
    `<!-- head tilted ${-TILT.deg}deg around the neck; everything on it turns with it -->`,
    ...group(turn(TILT.deg, TILT.about), [
      ...head(TUFT.confused),
      ...cheeks(),
      '<!-- eyes: one small, one wide -->',
      ...eye([86, 98], { rx: 9.5, ry: 11 }),
      ...eye([135, 95], { rx: 13, ry: 15 }),
      ...beak({ mouth: 'huh' }),
    ]),
    ...wings('right wing raised to its cheek', [[168, 112, -8, 1.05, 1.45, -0.2]]),
  ];
}

// Headache: dizzy spirals that turn a quarter per frame, wings reaching up from the body to
// press the sides of the head, and the tuft wilting from side to side (left, swinging right,
// right, swinging back).
const HEADACHE = [
  { note: 'tuft flopped left', t: { base: [112, 58], angle: -124, bend: -92, length: 52, width: 22, ease: 1.2 }, spin: 0, press: 1 },
  { note: 'tuft swinging right', t: { base: [112, 58], angle: -100, bend: -78, length: 50, width: 22, ease: 1.5 }, spin: 90, press: 0.5 },
  { note: 'tuft flopped right', t: { base: [112, 58], angle: -60, bend: 92, length: 52, width: 22, ease: 1.2 }, spin: 180, press: 0 },
  { note: 'tuft swinging back', t: { base: [112, 58], angle: -80, bend: 78, length: 50, width: 22, ease: 1.5 }, spin: 270, press: 0.5 },
];
const DIZZY = [[88, 97], [132, 97]];
function headache(i) {
  const { t, spin, press } = HEADACHE[i];
  const arm = (s) => [110 + s * (62 - 3 * press), 134, -s * (20 + 4 * press), 1.05, 1.38, -0.28];
  return [
    ...feet(STAND_FEET()),
    ...body(),
    ...belly(),
    ...head(t),
    ...cheeks(),
    '<!-- dizzy spiral eyes -->',
    stroke(spiral(DIZZY[0], 12, spin, -1), C.ink, 3.4),
    stroke(spiral(DIZZY[1], 12, -spin, 1), C.ink, 3.4),
    ...beak({ mouth: 'wince' }),
    ...wings('wings clutching the head', [arm(-1), arm(1)]),
  ];
}

// Held: dangling from the grab point at the base of the tuft, which is pulled straight up.
const HELD_BODY = { ...BODY, cy: 164, rx: 53, ry: 45 };
const HELD_BELLY = { ...BELLY, cy: 178, rx: 30, ry: 22 };
function held() {
  return [
    ...wings('wings flung up', [[42, 112, -34], [178, 112, 34]]),
    ...feet([foot(DANGLE_FOOT, 94, { deg: 10 }), foot(DANGLE_FOOT, 126, { deg: -10 })], 'feet (dangling)'),
    ...body({ shape: HELD_BODY }),
    ...belly({ shape: HELD_BELLY }),
    ...head(TUFT.held),
    ...cheeks(),
    ...eyes(EYES, { rx: 12.5, ry: 14.5 }, 'eyes (wide open)'),
    ...beak({ mouth: 'gasp' }),
  ];
}

// Sleep: sitting down, toes poking out in front, head nodding to the side, tuft wilted.
const SLEEP_BODY = { ...BODY, cy: 179, rx: 63, ry: 40 };
const SLEEP_BELLY = { ...BELLY, cy: 192, rx: 36, ry: 20 };
const SLEEP_TILT = { deg: -8, about: [110, 170], dy: 14 };
function sleep() {
  const dy = SLEEP_TILT.dy, ey = EYES[0][1] + dy;
  return [
    ...wings('wings (drooping)', [[50, 192, 60], [170, 192, -60]]),
    ...body({ shape: SLEEP_BODY }),
    ...belly({ shape: SLEEP_BELLY }),
    ...feet([foot(STAND_FOOT, 80, { deg: 14 }), foot(STAND_FOOT, 140, { deg: -14 })], 'feet (sitting, toes poking out in front)'),
    `<!-- head nodding: lowered ${dy}px and tilted ${-SLEEP_TILT.deg}deg -->`,
    ...group(turn(SLEEP_TILT.deg, SLEEP_TILT.about), [
      ...head(TUFT.sleep, dy),
      ...cheeks(117 + dy),
      ...closedEyes(`M73 ${ey - 2} Q85 ${ey + 7} 97 ${ey - 2} M123 ${ey - 2} Q135 ${ey + 7} 147 ${ey - 2}`),
      ...beak({ y: 112 + dy }),
    ]),
  ];
}

// Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'blank sparkly stare', draw: () => [...standing(), ...face()] },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => [...standing(), ...cheeks(), ...closedEyes(BLINK), ...beak()] },
  { name: 'walk-1', state: 'walk', note: 'waddle, left foot up', draw: () => walk(-1) },
  { name: 'walk-2', state: 'walk', note: 'waddle, right foot up', draw: () => walk(1) },
  { name: 'talk', state: 'talk', note: 'bill open (alternates with idle while chatting)', draw: () => [...standing(), ...face('talk')] },
  { name: 'confused', state: 'confused', note: 'head tilt, uneven eyes, wing raised to its cheek', draw: confused },
  ...HEADACHE.map((h, i) => ({ name: `headache-${i + 1}`, state: 'headache', note: `dizzy, clutching its head, ${h.note}`, draw: () => headache(i) })),
  { name: 'held', state: 'held', note: 'dangling by the tuft, startled', draw: held },
  { name: 'sleep', state: 'sleep', note: 'nodding off sitting down, tuft wilted', draw: sleep },
];

// skin.json in the format of docs/skins.md (field order as in its example).
function skinJson() {
  const states = {};
  for (const p of POSES) (states[p.state] ??= []).push(`${p.name}.svg`);
  const fmt = (v) => JSON.stringify(v).replace(/,/g, ', ');
  return [
    '{',
    '  "name": "Fluff",',
    '  "author": "Ponkotsu",',
    `  "height": ${SCREEN_HEIGHT},`,
    `  "anchor": ${fmt(ANCHOR)},`,
    '  "facing": "front",',
    '  "shadow": true,',
    '  "states": {',
    Object.entries(states).map(([k, v]) => `    "${k}": ${fmt(v.length > 1 ? v : v[0])}`).join(',\n'),
    '  },',
    `  "fps": { ${Object.entries(FPS).map(([k, v]) => `"${k}": ${v}`).join(', ')} }`,
    '}',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- preview sheet
const k = SCREEN_HEIGHT / H; // CSS px per image px on screen

// Where the engine puts things for this skin (src/engine/metrics.ts and view.ts), in image px.
// Without "eyes" it assumes the head is at 42% of the canvas height.
const ENGINE = (() => {
  const head = [ANCHOR[0], 0.42 * H], r = 0.28 * W, top = Math.max(0, head[1] - 0.36 * H);
  return {
    head, r, top,
    grab: [ANCHOR[0], Math.max(2 / k, Math.min(0.17 * H, head[1] * 0.5))],
    drops: [[head[0] - r * 1.05, head[1] - r * 0.5], [head[0] + r * 0.95, head[1] - r * 0.7]],
    throb: [head[0] - r * 0.95, head[1] - r],
    zzz: [head[0] + r * 0.7, top + r * 0.5],
    shadowWidth: 0.7 * W * 0.85,
  };
})();

// A real-size scene with the effects the engine draws over this skin, mirroring engine.css and
// view.ts: sweat and pain lines, "Zzz", a "?" mark, a speech bubble, floor shadows and a duck
// held up by the cursor. Returns its height on the page.
function effectsStrip(put, x0, y0, width) {
  const Z = 2, w = width / Z, floor = 118, bar = 16;
  const items = [
    { name: 'idle' },
    { name: 'headache-1', fx: ['sweat', 'throb'] },
    { name: 'sleep', fx: ['zzz'] },
    { name: 'confused', fx: ['mark'] },
    { name: 'talk', fx: ['say'] },
    { name: 'held', lift: 34 },
  ];
  const slot = w / items.length;
  const html = [`<div class="bar" style="top:${floor}px;height:${bar}px"></div>`];
  items.forEach(({ name, fx = [], lift = 0 }, i) => {
    const cx = slot * (i + 0.5), left = cx - ANCHOR[0] * k, top = floor - GROUND * k - lift;
    const place = ([x, y]) => [left + x * k, top + y * k];
    const sw = ENGINE.shadowWidth * k, sh = Math.max(4, sw * 0.16), lifted = Math.min(1, lift / 260);
    html.push(`<div class="fx-shadow" style="left:${n(cx - sw / 2)}px;top:${n(floor - sh)}px;width:${n(sw)}px;height:${n(sh)}px;` +
      `transform:scale(${n(1 - 0.45 * lifted)});opacity:${n(1 - 0.7 * lifted)}"></div>`);
    html.push(`<img src="${SKIN_FROM_PREVIEW}/${name}.svg" style="left:${n(left)}px;top:${n(top)}px;width:${n(W * k)}px;height:${n(H * k)}px" alt="">`);
    if (fx.includes('sweat')) {
      ENGINE.drops.forEach((d, j) => {
        const [x, y] = place(d);
        html.push(`<div class="fx-drop" style="left:${n(x)}px;top:${n(y)}px;transform:translate(0px, ${j ? 5 : 1}px) rotate(45deg) scale(${j ? 0.9 : 1});opacity:${j ? 0.6 : 0.95}"></div>`);
      });
    }
    if (fx.includes('throb')) {
      const [x, y] = place(ENGINE.throb);
      html.push(`<div class="fx-throb" style="left:${n(x)}px;top:${n(y)}px;transform:scale(1.1)"><i></i><i></i><i></i></div>`);
    }
    if (fx.includes('zzz')) {
      const [x, y] = place(ENGINE.zzz);
      const zs = [0, 1, 2].map((j) => {
        const q = (0.2 + j / 3) % 1, o = q < 0.15 ? q / 0.15 : q > 0.7 ? (1 - q) / 0.3 : 1;
        return `<span style="transform:translate(${n(q * 12 + j)}px, ${n(-q * 24)}px) scale(${n(0.6 + 0.6 * q)});opacity:${n(o)}">z</span>`;
      });
      html.push(`<div class="fx-zzz" style="left:${n(x)}px;top:${n(y)}px">${zs.join('')}</div>`);
    }
    const [hx, topY] = place([ENGINE.head[0], ENGINE.top]), r = ENGINE.r * k;
    if (fx.includes('mark')) html.push(`<div class="fx-mark" style="left:${n(hx + r * 0.45)}px;top:${n(topY - 18)}px">?</div>`);
    if (fx.includes('say')) html.push(`<div class="fx-say" style="left:${n(hx - 25)}px;top:${n(topY - 38)}px">my head...</div>`);
    if (lift) {
      const [x, y] = place(ENGINE.grab);
      html.push(`<svg style="left:${n(x - 1)}px;top:${n(y - 1)}px" width="12" height="18" viewBox="0 0 12 18">` +
        '<path d="M1 1 V15 L4.5 11.5 L7 17 L9.5 16 L7 10.5 H11.5 Z" fill="#fff" stroke="#000" stroke-width="1" stroke-linejoin="round"/></svg>');
    }
  });
  put('', x0, y0, `<div class="fx-strip" style="width:${n(w)}px;height:${floor + bar}px;zoom:${Z}">${html.join('')}</div>`);
  return (floor + bar) * Z;
}

const PAGE = { w: 1504, h: 0 };

function previewHtml() {
  const M = 32, GAP = 24, COLS = 6, innerW = PAGE.w - 2 * M;
  const parts = [];
  const put = (cls, x, y, html, style = '') =>
    parts.push(`<div class="${cls}" style="left:${n(x)}px;top:${n(y)}px;${style}">${html}</div>`);
  const overlay = (svg) => (svg ? `<svg viewBox="0 0 ${W} ${H}">${svg}</svg>` : '');
  const sprite = (name, x, y, scale = 1, { extra = '', opacity = 1 } = {}) =>
    put('sprite', x, y, `<img src="${SKIN_FROM_PREVIEW}/${name}.svg" alt="">${overlay(extra)}`,
      `width:${n(W * scale)}px;height:${n(H * scale)}px;opacity:${opacity}`);
  const ground = `<line x1="0" x2="${W}" y1="${GROUND}" y2="${GROUND}" class="g"/>` +
    `<line x1="${ANCHOR[0]}" x2="${ANCHOR[0]}" y1="${GROUND - 8}" y2="${GROUND + 8}" class="g"/>`;
  const cross = ([x, y]) => `<path d="M${n(x - 9)} ${n(y)}H${n(x + 9)}M${n(x)} ${n(y - 9)}V${n(y + 9)}" class="m"/>`;
  const headacheFrames = POSES.filter((p) => p.state === 'headache').map((p) => p.name);

  let y = 22;
  put('h1', M, y, 'Ponkotsu &middot; Fluff skin');
  put('sub', M, y + 38,
    `Every pose shares one ${W}&times;${H} canvas, shown ${SCREEN_HEIGHT}px tall on screen. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    'The sparkly eyes are part of the art, so skin.json has no "eyes" (no engine pupils). ' +
    `Blue cross = where the engine holds a picked-up duck, (${ENGINE.grab.map(n).join(', ')}): the base of the tuft. ` +
    `walk: 2 frames at ${FPS.walk} fps, headache: ${headacheFrames.length} frames at ${FPS.headache} fps.`,
    `width:${innerW}px`);
  y += 84;

  put('h2', M, y, 'Poses at full size');
  y += 26;
  POSES.forEach((p, i) => {
    const x = M + (i % COLS) * (W + GAP), top = y + Math.floor(i / COLS) * (H + 34);
    put('cell', x, top, '', `width:${W}px;height:${H}px`);
    sprite(p.name, x, top, 1, { extra: ground + (p.state === 'held' ? cross(ENGINE.grab) : '') });
    put('label', x, top + H + 6, `${p.name}.svg`, `width:${W}px`);
  });
  y += Math.ceil(POSES.length / COLS) * (H + 34) + 8;

  put('h2', M, y, `Real size (${SCREEN_HEIGHT}px tall) on a light and a dark taskbar &middot; same order`);
  y += 26;
  const desk = 100, bar = 32, step = (innerW - 40) / POSES.length;
  for (const theme of ['light', 'dark']) {
    put(`strip ${theme}`, M, y, `<div class="bar" style="top:${desk}px;height:${bar}px"></div>`,
      `width:${innerW}px;height:${desk + bar}px`);
    POSES.forEach((p, i) => sprite(p.name, M + 20 + i * step, y + desk - GROUND * k, k));
    y += desk + bar + 14;
  }
  y += 12;

  put('h2', M, y, 'With the effects Ponkotsu adds on top (positions from engine.css / view.ts for this skin), real size zoomed 2&times;');
  y += 26;
  y += effectsStrip(put, M, y, innerW) + 22;

  put('h2', M, y, 'Alignment checks (frames overlaid)');
  y += 26;
  const overlays = [
    ['idle + walk-1 + walk-2', ['idle', 'walk-1', 'walk-2'], 0.45, ''],
    [`${headacheFrames[0]} to ${headacheFrames.length}`, headacheFrames, 0.3, ''],
    ['idle + blink + talk', ['idle', 'blink', 'talk'], 0.45, ''],
    ['all poses', POSES.map((p) => p.name), 0.14, ''],
    ['held + grab point', ['held'], 1, cross(ENGINE.grab)],
  ];
  overlays.forEach(([label, names, opacity, extra], i) => {
    const x = M + i * (W + GAP);
    put('cell', x, y, '', `width:${W}px;height:${H}px`);
    names.forEach((name) => sprite(name, x, y, 1, { opacity }));
    put('sprite', x, y, overlay(ground + extra), `width:${W}px;height:${H}px`);
    put('label', x, y + H + 6, label, `width:${W}px`);
  });
  y += H + 34;
  PAGE.h = Math.ceil(y + M - 8);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ponkotsu - Fluff skin preview</title>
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
  .m { fill: none; stroke: #2E7FC0; stroke-width: 2; }
  .strip { border-radius: 10px; overflow: hidden; }
  .strip .bar, .fx-strip .bar { position: absolute; left: 0; right: 0; }
  .strip.light, .fx-strip { background: linear-gradient(#DCE9F5, #C6DBEF); }
  .strip.light .bar, .fx-strip .bar { background: #EEF0F3; box-shadow: inset 0 1px #D2D7DE; }
  .strip.dark { background: linear-gradient(#2E3D52, #1D2938); }
  .strip.dark .bar { background: #1C1C1C; box-shadow: inset 0 1px #3A3A3A; }
  /* engine look-alikes (src/engine/engine.css) */
  .fx-strip { position: relative; border-radius: 5px; overflow: hidden; }
  .fx-strip > * { position: absolute; }
  .fx-shadow { border-radius: 50%; background: radial-gradient(closest-side, rgba(40, 25, 0, .3), rgba(40, 25, 0, 0)); }
  .fx-drop { width: 6px; height: 6px; margin: -3px 0 0 -3px; border: 1.5px solid #2e7fc0; border-radius: 0 50% 50% 50%; background: linear-gradient(135deg, #e6f7ff, #78c8f2); }
  .fx-throb i { position: absolute; left: 0; top: 0; width: 7px; height: 2.5px; margin-top: -1.25px; border-radius: 2px; background: #e5533d; transform-origin: 0 50%; }
  .fx-throb i:nth-child(1) { transform: rotate(-165deg) translateX(3px); }
  .fx-throb i:nth-child(2) { transform: rotate(-125deg) translateX(3px); }
  .fx-throb i:nth-child(3) { transform: rotate(-85deg) translateX(3px); }
  .fx-zzz span { position: absolute; left: 0; bottom: 0; font: 800 14px/1 "Segoe UI", system-ui, sans-serif; color: #5b74b8;
    text-shadow: -1.5px -1.5px 0 #fff, 1.5px -1.5px 0 #fff, -1.5px 1.5px 0 #fff, 1.5px 1.5px 0 #fff, 0 0 3px #fff; }
  .fx-mark { font: 900 24px/1 "Segoe UI", system-ui, sans-serif; color: #33240f;
    text-shadow: -2px -2px 0 #fff, 2px -2px 0 #fff, -2px 2px 0 #fff, 2px 2px 0 #fff, 0 0 4px #fff; }
  .fx-say { width: max-content; padding: 4px 9px 5px; border: 2px solid #33240f; border-radius: 12px; background: #fffdf5; color: #33240f;
    font: 600 12px/1.25 "Segoe UI", system-ui, sans-serif; box-shadow: 0 1px 3px rgba(0, 0, 0, .18); }
  .fx-say::after { content: ""; position: absolute; left: 26px; top: calc(100% + 1px); width: 9px; height: 9px; border-right: 2px solid #33240f;
    border-bottom: 2px solid #33240f; background: #fffdf5; transform: translate(-50%, -50%) rotate(45deg); }
</style>
</head>
<body>
${parts.join('\n')}
</body>
</html>
`;
}

// ---------------------------------------------------------------- headless browser
const BROWSER = process.env.BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
let profile = null; // throwaway browser profile under %TEMP% (other skins may render at the same time)
function browse(args) {
  profile ??= mkdtempSync(join(tmpdir(), 'ponkotsu-fluff-browser-'));
  return execFileSync(BROWSER, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
    '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, ...args,
  ], { encoding: 'utf8', maxBuffer: 256 << 20, timeout: 120000, stdio: ['ignore', 'pipe', 'ignore'] });
}
function closeBrowser() {
  if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  profile = null;
}

function screenshot(html, png, width, height) {
  if (existsSync(png)) rmSync(png);
  browse([`--screenshot=${png}`, `--window-size=${width},${height}`, pathToFileURL(html).href]);
  if (!existsSync(png)) throw new Error(`could not render ${png}`);
  console.log('wrote', png);
}

// ---------------------------------------------------------------- check
// The app's own skin code: src/skins/manifest.ts (and types.ts) transpiled with the repo's
// TypeScript into a throwaway folder.
async function loadAppSkinCode() {
  const ts = createRequire(import.meta.url)(join(ROOT, 'node_modules', 'typescript'));
  const dir = mkdtempSync(join(tmpdir(), 'ponkotsu-fluff-manifest-'));
  try {
    for (const name of ['types', 'manifest']) {
      const source = readFileSync(join(ROOT, 'src', 'skins', `${name}.ts`), 'utf8');
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
      });
      writeFileSync(join(dir, `${name}.mjs`), outputText.replace(/(from\s+["'])\.\/types(["'])/g, '$1./types.mjs$2'));
    }
    const { parseManifest } = await import(pathToFileURL(join(dir, 'manifest.mjs')).href);
    const { STATE_NAMES } = await import(pathToFileURL(join(dir, 'types.mjs')).href);
    return { parseManifest, STATE_NAMES };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Loads every image in the browser (as the app's webview does), draws it onto a canvas and
// reports its natural size and the box around its opaque pixels.
function measure(files) {
  const dir = mkdtempSync(join(tmpdir(), 'ponkotsu-fluff-measure-'));
  try {
    const html = join(dir, 'measure.html');
    const imgs = files.map((file) =>
      `<img src="data:image/svg+xml;base64,${readFileSync(join(SKIN_DIR, file)).toString('base64')}">`);
    writeFileSync(html, `<!doctype html><html><body>${imgs.join('')}<pre id="out"></pre><script>
addEventListener('load', () => {
  const out = [...document.images].map((img) => {
    const w = img.naturalWidth, h = img.naturalHeight, c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, w, h);
    const a = g.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (a[(y * w + x) * 4 + 3] < 128) continue;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const row = [];
    for (let x = 0; x < w; x++) if (a[(maxY * w + x) * 4 + 3] >= 128) row.push(x);
    return { w, h, minX, minY, maxX, maxY, contact: [row[0], row[row.length - 1]] };
  });
  document.getElementById('out').textContent = JSON.stringify(out);
});
</script></body></html>`);
    const dom = browse(['--virtual-time-budget=5000', '--dump-dom', pathToFileURL(html).href]);
    const m = dom.match(/<pre id="out">([^<]+)<\/pre>/);
    if (!m) throw new Error('could not measure the images');
    return JSON.parse(m[1].replace(/&amp;/g, '&'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function check() {
  const problems = [];
  const { parseManifest, STATE_NAMES } = await loadAppSkinCode();
  const { manifest, errors, warnings } = parseManifest(readFileSync(join(SKIN_DIR, 'skin.json'), 'utf8'));
  console.log(`parseManifest (src/skins/manifest.ts): ${errors.length} errors, ${warnings.length} warnings`);
  for (const e of errors) problems.push(`skin.json error: ${e}`);
  for (const w of warnings) problems.push(`skin.json warning: ${w}`);
  if (!manifest) return problems;

  // The app only requires idle; this skin promises every state (missing ones would show idle).
  const count = (state) => [manifest.states[state] ?? []].flat().length;
  for (const state of STATE_NAMES) if (!count(state)) problems.push(`state "${state}" has no images`);
  for (const state of ['walk', 'headache']) if (count(state) < 2) problems.push(`state "${state}" needs at least 2 frames`);
  if (String(manifest.anchor) !== String(ANCHOR) || manifest.height !== SCREEN_HEIGHT) {
    problems.push(`skin.json anchor/height differ from build.mjs ([${ANCHOR}], ${SCREEN_HEIGHT})`);
  }
  if (manifest.eyes) problems.push('skin.json has "eyes", but the eyes are drawn in the images');

  const entries = Object.entries(manifest.states).flatMap(([state, frames]) =>
    (typeof frames === 'string' ? [frames] : frames).map((file) => ({ state, file })));
  const present = entries.filter(({ file }) => existsSync(join(SKIN_DIR, file)) || !problems.push(`${file} is missing`));
  for (const { file } of present) {
    const tag = readFileSync(join(SKIN_DIR, file), 'utf8').match(/<svg\b[^>]*>/)?.[0] ?? '';
    const attr = (name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
    if (attr('width') !== String(W) || attr('height') !== String(H) || attr('viewBox') !== `0 0 ${W} ${H}`) {
      problems.push(`${file}: <svg> needs width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"`);
    }
  }

  const boxes = measure(present.map((e) => e.file));
  const idle = boxes[present.findIndex((e) => e.state === 'idle')];
  const [ax, ay] = manifest.anchor;
  console.log(`idle canvas ${idle.w}x${idle.h}, anchor [${ax}, ${ay}], height ${manifest.height}px; opaque pixels (alpha >= 50%):`);
  present.forEach(({ state, file }, i) => {
    const b = boxes[i], bottom = b.maxY + 1;
    console.log(`  ${file.padEnd(15)} ${`${b.w}x${b.h}`.padEnd(8)} x ${b.minX}-${b.maxX}  y ${b.minY}-${b.maxY}  ` +
      `bottom edge y=${bottom} (x ${b.contact.join('-')})${state === 'held' ? '  (held: off the floor)' : ''}`);
    if (b.w !== idle.w || b.h !== idle.h) problems.push(`${file} is ${b.w}x${b.h} but idle is ${idle.w}x${idle.h}`);
    if (state !== 'held' && bottom !== ay) problems.push(`${file}: feet end at y=${bottom}, the anchor is at y=${ay}`);
    if (state !== 'held' && !(b.contact[0] <= ax + 40 && b.contact[1] >= ax - 40)) problems.push(`${file}: nothing touches the ground near the anchor`);
    if (b.minX < 2 || b.minY < 2 || b.maxX > b.w - 3 || b.maxY > b.h - 3) problems.push(`${file}: the drawing touches the canvas edge`);
  });
  return problems;
}

// ---------------------------------------------------------------- main
const write = (file, text) => { writeFileSync(file, text); console.log('wrote', file); };
mkdirSync(SKIN_DIR, { recursive: true });
for (const p of POSES) write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Fluff skin - ${p.name}: ${p.note}`, p.draw()));
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
try {
  if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
  if (process.argv.includes('--check')) {
    const problems = await check();
    if (problems.length) {
      console.error(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
      process.exitCode = 1;
    } else {
      console.log('check passed: 0 errors, 0 warnings; all 8 states drawn; every image present, same size; feet on the anchor line');
    }
  }
} finally {
  closeBrowser();
}
