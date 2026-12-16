#!/usr/bin/env node
/*
 * Ponkotsu - "Gel Blob" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/gel-blob/ (format in
 * docs/skins.md) and design/gel-blob/preview.html. With --render it also
 * screenshots design/gel-blob/preview.png with headless Edge (or Chrome via
 * BROWSER=<path>).
 *
 *   node design/gel-blob/build.mjs [--render]
 *
 * A wobbly mint jelly that is its own cool pack: a round-topped gumdrop with a
 * gloss highlight, a few bubbles and a snowflake core. In a headache (a brain
 * freeze) the core frosts over and the frost spreads through the jelly. It has
 * no legs, so walking, hanging from the cursor and napping are squash-and-
 * stretch poses of the same body. Every pose shares one 240x240 canvas with
 * the base resting on y=228 (anchor [120, 228]), the same scale as the ducks.
 * The jelly itself is opaque and its translucency is faked (a lighter glow
 * inside, a deeper base, bubbles, the core and highlights), so it reads the
 * same on light and dark taskbars. Pupils are left out of idle/walk/talk/
 * confused/held: the engine draws them at eyes.positions so they can follow
 * the cursor, and nothing else is drawn within their reach (checkFace() and a
 * pixel check prove it). No shadows or effects ("?", Zzz, sweat, sparkles,
 * motion lines) are baked in; the frost is the jelly's own.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'gel-blob');
const SKIN_FROM_PREVIEW = '../../skins/gel-blob'; // SKIN_DIR relative to preview.html

const W = 240, H = 240;
const GROUND = 228;
const ANCHOR = [120, GROUND];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 6, EYE_RANGE = 5; // engine-drawn pupils (image px): skin.json "eyes"

const C = {
  jelly: '#8FE3D0', ink: '#2F8F82',        // mint jelly, teal outline
  glow: '#B9F0E3', deep: '#6FD3BD',        // light shining through it, its thicker base
  shine: '#FFFFFF', core: '#E9FBFF',       // gloss, bubbles; the glow round the snowflake
  icy: '#CDEFFF', frost: '#FFFFFF',        // frosting over (headache)
  face: '#1F5E56',                         // mouth, squeezed-shut eyes
  pupil: '#1F3F3A',                        // pupils (eyes.color), closed eyes
  blush: '#FF9FB0',
  arm: '#C9F5EA',                          // a pseudopod reaching over the body (lighter jelly)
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
// A mint jelly gumdrop seen from the front: a round top, a flat base with little foot curls at the
// corners, and two stubby nubs for arms. Its outline is a chain of cubic segments, so a pose
// squashes, stretches or leans it by moving the control points: the outline stays 8px wide and the
// base stays on the ground. Inside it, clipped to the outline, sit the faked translucency (a
// lighter glow, a deeper base, bubbles and a rim light), the snowflake core and the gloss.
// `s` is -1 for the image-left side, 1 for the right.
const both = (fn) => [fn(-1), fn(1)];
const LINE = 4;             // half the outline width
const BASE = GROUND - LINE; // the jelly's flat bottom: its outline rests on the ground

// Closed shapes { start, segs: [[c1, c2, end], ...] } of cubic segments, drawn clockwise. `rim`
// lists the stretches [segment, t0, t1] that catch the rim light (lower right, opposite the gloss).
const DOME = {
  start: [52, BASE],
  segs: [
    [[36, 224], [35, 204], [44, 188]],        // left foot curl
    [[48, 116], [78, 42], [120, 42]],         // left side, up to the round top
    [[162, 42], [192, 116], [196, 188]],      // right side
    [[205, 204], [204, 224], [188, 224]],     // right foot curl
    [[142.67, 224], [97.33, 224], [52, 224]], // the flat base
  ],
  rim: [[2, 0.72, 1], [3, 0, 0.35]],
};
// Light shining through: a lighter arch inside the jelly (the face sits on it).
const GLOW = {
  start: [62, 206],
  segs: [[[58, 150], [84, 86], [120, 80]], [[156, 86], [182, 150], [178, 206]], [[150, 213], [90, 213], [62, 206]]],
};
const BUBBLES = [[82, 176, 4], [160, 160, 3], [150, 196, 5], [96, 200, 2.5], [172, 186, 2.2]];
const GLOSS = [[82, 96, 9, 20, 30], [98, 74, 4, 4, 0]]; // [cx, cy, rx, ry, deg]
const CORE = [120, 182];
// Frost levels (0 = fine, 1-3 = a brain freeze): the core [glow radius, glow opacity, snowflake
// radius, line width], and the jelly [icy tint, frosted rim width].
const CORE_LEVELS = [[12, 0.5, 10, 2.4], [16, 0.6, 12.5, 2.6], [21, 0.7, 15, 3], [26, 0.8, 18, 3.3]];
const FROST_LEVELS = [[0, 0], [0.26, 0], [0.36, 3], [0.46, 5]];
// Frost crystals forming in the jelly round the core: [x, y, radius, from level].
const CRYSTALS = [
  [96, 170, 4, 1], [146, 168, 3.5, 1], [132, 208, 3, 1],
  [76, 160, 3.5, 2], [166, 150, 4, 2], [102, 212, 3, 2],
  [70, 192, 3.5, 3], [178, 194, 3, 3], [120, 152, 3, 3], [60, 130, 3, 3],
];

const mapShape = ({ start, segs, ...rest }, f) => ({ ...rest, start: f(start), segs: segs.map((seg) => seg.map(f)) });
const shapeD = ({ start, segs }) =>
  D`M${start[0]} ${start[1]}` + segs.map(([a, b, c]) => D`C${a[0]} ${a[1]} ${b[0]} ${b[1]} ${c[0]} ${c[1]}`).join('') + 'Z';
const cubics = ({ start, segs }) => segs.map((seg, i) => [i ? segs[i - 1][2] : start, ...seg]);

// Affine maps as SVG matrices [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f.
const ID = [1, 0, 0, 1, 0, 0];
const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const compose = (k, m) => [ // m first, then k
  k[0] * m[0] + k[2] * m[1], k[1] * m[0] + k[3] * m[1], k[0] * m[2] + k[2] * m[3], k[1] * m[2] + k[3] * m[3],
  k[0] * m[4] + k[2] * m[5] + k[4], k[1] * m[4] + k[3] * m[5] + k[5],
];
// Squash (sy < 1) or stretch about a point; a lean shears the top sideways and keeps the base still.
const scaleAbout = (sx, sy, [ox, oy] = [120, BASE]) => [sx, 0, 0, sy, ox * (1 - sx), oy * (1 - sy)];
const lean = (k, oy = BASE) => [1, 0, k, 1, -k * oy, 0]; // x' = x + k (y - oy): k > 0 leans the top left
const matrix = (m) => (m.every((v, i) => v === ID[i]) ? '' : `matrix(${m.map((v) => String(Math.round(v * 10000) / 10000)).join(' ')})`);
const moveShape = (shape, m) => mapShape(shape, (p) => apply(m, p));

// Six arms, each with a pair of little branches once it's big enough to show them.
function snowflakeD([x, y], r) {
  let d = '';
  for (let i = 0; i < 6; i++) {
    const a = ((i * 60 - 90) * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a);
    d += D`M${x} ${y}L${x + ux * r} ${y + uy * r}`;
    if (r < 12) continue;
    const bx = x + ux * r * 0.6, by = y + uy * r * 0.6, b = r * 0.32;
    for (const t of [-1, 1]) {
      const a2 = a + (t * 50 * Math.PI) / 180;
      d += D`M${bx} ${by}L${bx + Math.cos(a2) * b} ${by + Math.sin(a2) * b}`;
    }
  }
  return d;
}

// Rim light: a thin line just inside the outline, along shape.rim.
function rimD(shape, inset = 7) {
  const pts = [], list = cubics(shape);
  for (const [i, t0, t1] of shape.rim) {
    for (let j = 0; j <= 12; j++) {
      const t = t0 + ((t1 - t0) * j) / 12, [x, y] = bez(list[i], t), [dx, dy] = bezDir(list[i], t);
      pts.push([x - dy * inset, y + dx * inset]); // inward: the shapes run clockwise
    }
  }
  return 'M' + pts.map(([x, y]) => `${n(x)} ${n(y)}`).join('L');
}

// The jelly: outline and fill, then (clipped to it) what shows through. `m` places the inside
// (glow, base, bubbles, core, gloss) the way the pose squashed, stretched or leaned the body.
// `also`: shapes that join its silhouette (a pseudopod growing out of it).
function jellyBody(note, shape, m = ID, level = 0, also = []) {
  const d = shapeD(shape), [gr, go, fr, fw] = CORE_LEVELS[level], [tint, rimFrost] = FROST_LEVELS[level];
  return [
    `<defs><clipPath id="jelly"><path d="${d}"/></clipPath></defs>`,
    ...outlined(note, [P(d), ...also], C.jelly, C.ink, LINE),
    '<g clip-path="url(#jelly)">',
    ...indent([
      ...group(matrix(m), [
        '<!-- its thicker base -->',
        E(120, 258, 104, 46, { fill: C.deep, opacity: 0.5 }),
        '<!-- light shining through the jelly -->',
        P(shapeD(GLOW), { fill: C.glow, opacity: 0.55 }),
        '<!-- bubbles -->',
        `<g fill="${C.shine}" opacity=".55">`,
        ...indent(BUBBLES.map(([x, y, r]) => O(x, y, r))),
        '</g>',
      ]),
      ...(tint ? ['<!-- frosting over: icy all through -->', `<rect width="${W}" height="${H}" fill="${C.icy}" opacity="${n(tint)}"/>`] : []),
      ...group(matrix(m), [
        '<!-- the snowflake core -->',
        O(...CORE, gr, { fill: C.core, opacity: go }),
        stroke(snowflakeD(CORE, fr), C.frost, fw, { opacity: 0.95 }),
        ...(level ? ['<!-- frost crystals forming round the core -->',
          stroke(CRYSTALS.filter((c) => c[3] <= level).map(([x, y, r]) => snowflakeD([x, y], r)).join(''), C.frost, 1.4, { opacity: 0.85 })] : []),
        '<!-- gloss -->',
        `<g fill="${C.shine}" opacity=".8">`,
        ...indent(GLOSS.map(([x, y, rx, ry, deg]) => E(0, 0, rx, ry, { transform: at(x, y, deg) }))),
        '</g>',
      ]),
      '<!-- rim light -->',
      stroke(rimD(shape), C.shine, 3.5, { opacity: 0.45 }),
      ...(rimFrost ? ['<!-- frosted rim -->', P(d, { fill: 'none', stroke: C.frost, 'stroke-width': 2 * rimFrost, opacity: 0.6 })] : []),
    ]),
    '</g>',
  ];
}

// Nubs (its stubby arms): [x, y, deg, rx, ry] ellipses.
const nubs = (note, list) =>
  outlined(note, list.map(([x, y, deg, rx = 10, ry = 14]) => E(0, 0, rx, ry, { transform: at(x, y, deg) })), C.jelly, C.ink, 3);
const IDLE_NUBS = [[46, 178, -20], [194, 178, 20]];

// ---------------------------------------------------------------- face
// Built round the two eye centres (pupils by the engine, or drawn closed or squeezed here): blush
// below and outside them, the mouth below their middle. face() returns the SVG lines and `marks`,
// sampled outlines [points, half width] the pupils must keep clear of (checkFace).
const EYES = [[100, 118], [140, 118]]; // engine pupil centres (idle, walk, talk)
const MOUTHS = { // quadratic pieces [from, control, to], relative to (face centre, eye line + 16)
  smile: { quads: [[[-8, 0], [0, 6], [8, 0]]], width: 2.8 },
  talk: { quads: [[[-9, -1], [0, 3], [9, -1]], [[9, -1], [8, 12], [0, 12]], [[0, 12], [-8, 12], [-9, -1]]], fill: true },
  hmm: { quads: [[[-9, 4], [-4.5, 0], [0, 3.5]], [[0, 3.5], [4.5, 7], [9, 2]]], width: 2.8 },
  wavy: { quads: [[[-15, 4], [-10, -1], [-5, 4]], [[-5, 4], [0, 9], [5, 4]], [[5, 4], [10, -1], [15, 4]]], width: 2.6 },
  sleepy: { quads: [[[-6, 0], [0, 4], [6, 0]]], width: 2.4 },
  oh: { ellipse: [0, 3, 4.5, 5.5] },
};
const quadD = (quads) => D`M${quads[0][0][0]} ${quads[0][0][1]}` + quads.map(([, c, b]) => D`Q${c[0]} ${c[1]} ${b[0]} ${b[1]}`).join('');
function face({ at: [[x1, y1], [x2, y2]] = EYES, eyes = 'engine', mouth = 'smile' } = {}) {
  const cx = (x1 + x2) / 2, ey = (y1 + y2) / 2, hs = (x2 - x1) / 2, my = ey + 16;
  const lines = [], marks = [];
  const blush = both((s) => [cx + s * (hs + 14), ey + 14]);
  lines.push('<!-- blush -->', `<g fill="${C.blush}" opacity=".55">`, ...indent(blush.map(([x, y]) => E(x, y, 8, 5))), '</g>');
  blush.forEach(([x, y]) => marks.push([sample.ellipse(x, y, 8, 5), 0]));
  if (eyes === 'closed') {
    lines.push('<!-- eyes closed -->',
      stroke([[x1, y1], [x2, y2]].map(([x, y]) => D`M${x - 7} ${y - 1}Q${x} ${y + 5} ${x + 7} ${y - 1}`).join(''), C.pupil, 3));
  } else if (eyes === 'squeezed') {
    lines.push('<!-- eyes squeezed shut -->', stroke(D`M${x1 - 7.5} ${y1 - 8}L${x1 + 7.5} ${y1}L${x1 - 7.5} ${y1 + 8}` +
      D`M${x2 + 7.5} ${y2 - 8}L${x2 - 7.5} ${y2}L${x2 + 7.5} ${y2 + 8}`, C.face, 4.2));
  }
  const mo = MOUTHS[mouth];
  if (mo.ellipse) {
    const [dx, dy, rx, ry] = mo.ellipse;
    lines.push(`<!-- mouth (${mouth}) -->`, E(cx + dx, my + dy, rx, ry, { fill: C.face }));
    marks.push([sample.ellipse(cx + dx, my + dy, rx, ry), 0]);
  } else {
    const quads = mo.quads.map((q) => q.map(([x, y]) => [cx + x, my + y]));
    lines.push(`<!-- mouth (${mouth}) -->`, mo.fill ? P(quadD(quads) + 'Z', { fill: C.face }) : stroke(quadD(quads), C.face, mo.width));
    quads.forEach(([a, c, b]) => marks.push([sample.quad(a, c, b), mo.fill ? 0 : mo.width / 2]));
  }
  return { lines, marks };
}

// ---------------------------------------------------------------- poses
// Each pose returns its SVG lines and the marks its pupils must keep clear of. Drawing order: nubs
// behind, the jelly (and what shows through it), anything reaching over it (`over`: a pseudopod
// whose root joins the silhouette), the face, nubs in front.
function pose({ note, body = DOME, m = ID, level = 0, faceOpts = {}, faceAt = null,
  back = [], backNote = 'nubs (its stubby arms)', front = [], frontNote = 'nubs', over = null }) {
  const f = face(faceOpts);
  return {
    lines: [
      ...(back.length ? nubs(backNote, back) : []),
      ...jellyBody(note, body, m, level, over ? over.also : []),
      ...(over ? over.lines : []),
      ...(faceAt ? ['<!-- the face, tilted with the lean -->', ...group(faceAt.svg, f.lines)] : f.lines),
      ...(front.length ? nubs(frontNote, front) : []),
    ],
    marks: [
      ...bodyMarks(body, m),
      ...f.marks.map(([pts, hw]) => [faceAt ? pts.map(faceAt.map) : pts, hw]),
      ...front.map(([x, y, deg, rx = 10, ry = 14]) => [sample.ellipse(x, y, rx, ry, deg), 3]),
      ...(over ? over.marks : []),
    ],
  };
}

// Sitting pretty: the concept pose.
const standing = (faceOpts = {}) => pose({ note: 'the jelly', faceOpts, back: IDLE_NUBS });

// Walking: a little waddle. One foot curl lifts and tucks in while the other takes the weight and
// spreads a touch, and the nub on the lifted side swings up; the face and the top stay put. The
// engine leans frame 1 to the right, so frame 1 lifts the image-left curl (s = -1).
function walkShape(s, lift = 8) {
  const clamp = (v) => Math.min(1, Math.max(0, v));
  return mapShape(DOME, ([x, y]) => {
    const side = (x - 120) * s, low = clamp((y - 170) / 54);
    if (side > 0) {
      const k = low * clamp((side - 30) / 38); // only the outer end of the base and the curl
      return [x - s * 4 * k, y - lift * k];
    }
    return [x - s * 3 * low * clamp(-side / 60), y];
  });
}
const walk = (s) => pose({
  note: `the jelly (${s < 0 ? 'left' : 'right'} foot curl lifted)`, body: walkShape(s),
  back: [[120 + 76 * s, 166, 42 * s], [120 - 76 * s, 182, -14 * s]], backNote: 'nubs (swinging)',
});

// Talking: mouth open (no tongue), one nub up as it chats.
const talk = () => pose({ note: 'the jelly', faceOpts: { mouth: 'talk' }, back: [IDLE_NUBS[0], [198, 150, 48]], backNote: 'nubs (one up, chatting)' });

// Confused: the whole jelly leans (its base stays put) and the face tilts a little further; a
// pseudopod grows out of its right side and curls up to its chin, and the mouth goes "hmm".
const LEAN = 0.07;
const TILT = placement({ deg: -8, px: 120, py: 128, dx: LEAN * (128 - BASE) });
// The pseudopod: a tapered arm along a curve from its root (inside the body, so it joins the
// silhouette as a bump on the right side) out, up and over to a little hand at the chin. It shades
// from the jelly's colour at the root to a lighter jelly, and gets an outline of its own only past
// ARM_CUT, where it crosses in front of the body.
const ARM = [[180, 186], [208, 176], [194, 138], [148, 148]];
const ARM_W = [26, 12];                 // width at the root and at the tip
const ARM_HAND = [147, 148, 8, 7, -10]; // [cx, cy, rx, ry, deg]
const ARM_CUT = 0.62;
function pseudopod() {
  const shapes = [P(tube(ARM, ...ARM_W)), E(0, 0, ARM_HAND[2], ARM_HAND[3], { transform: at(ARM_HAND[0], ARM_HAND[1], ARM_HAND[4]) })];
  const width = (t) => ARM_W[0] + (ARM_W[1] - ARM_W[0]) * t;
  const [cx, cy] = bez(ARM, ARM_CUT), [dx, dy] = bezDir(ARM, ARM_CUT), L = 300;
  const ahead = [[cx - dy * L, cy + dx * L], [cx - dy * L + dx * L, cy + dx * L + dy * L],
    [cx + dy * L + dx * L, cy - dx * L + dy * L], [cx + dy * L, cy - dx * L]]; // the tip side of the cut
  const gloss = Array.from({ length: 9 }, (_, i) => {
    const t = 0.6 + (0.3 * i) / 8, [x, y] = bez(ARM, t), [ux, uy] = bezDir(ARM, t), k = width(t) * 0.25;
    return [x - uy * k, y + ux * k]; // along its upper side
  });
  const pts = (list) => list.map(([x, y]) => `${n(x)} ${n(y)}`).join('L');
  return {
    also: shapes,
    lines: [
      `<defs><clipPath id="hand"><path d="M${pts(ahead)}Z"/></clipPath>` +
        `<linearGradient id="arm" gradientUnits="userSpaceOnUse" x1="${n(ARM[0][0])}" y1="${n(ARM[0][1])}" x2="${n(cx)}" y2="${n(cy)}">` +
        `<stop offset="0" stop-color="${C.jelly}"/><stop offset="1" stop-color="${C.arm}"/></linearGradient></defs>`,
      '<!-- a pseudopod, out of its right side and curled up to its chin: outlined where it crosses the body -->',
      '<g clip-path="url(#jelly)">',
      ...indent(['<g clip-path="url(#hand)">',
        ...indent([`<g fill="none" stroke="${C.ink}" stroke-width="6" stroke-linejoin="round">`, ...indent(shapes), '</g>']), '</g>']),
      '</g>',
      '<g fill="url(#arm)">',
      ...indent(shapes),
      '</g>',
      stroke('M' + pts(gloss), C.shine, 2.4, { opacity: 0.6 }),
    ],
    marks: [
      ...Array.from({ length: 41 }, (_, i) => [[bez(ARM, i / 40)], width(i / 40) / 2 + 3]),
      [sample.ellipse(...ARM_HAND), 3],
    ],
  };
}
const confused = () => {
  const m = lean(LEAN);
  return pose({
    note: 'the jelly (leaning) and its pseudopod', body: moveShape(DOME, m), m, faceOpts: { mouth: 'hmm' }, faceAt: TILT,
    back: [[...apply(m, IDLE_NUBS[0]), -20]], backNote: 'left nub', over: pseudopod(),
  });
};

// Headache, a brain freeze: squashed low with its nubs pressed to its head, eyes squeezed shut, a
// wavy mouth, and the snowflake core frosting over, the frost spreading through the jelly (played
// 1-2-3-2). The body and the face stay put; only the frost changes.
const SQUASH = scaleAbout(1.12, 0.86);
const headache = (level) => pose({
  note: `the jelly (squashed, frost ${level} of 3)`, body: moveShape(DOME, SQUASH), m: SQUASH, level,
  faceOpts: { at: [[100, 126], [140, 126]], eyes: 'squeezed', mouth: 'wavy' },
  front: both((s) => [120 + 58 * s, 98, -30 * s, 10, 15]), frontNote: 'nubs pressed to its head',
});

// Held (or in the air): stretched long and narrow, the base rounded and sagging, nubs flung up.
// The round top stays where the engine's grab point (anchor x, 40.8px down) pinches it.
const STRETCH = scaleAbout(0.8, 1.03, [120, 42]);
const HELD = (() => {
  const sides = moveShape(DOME, STRETCH), [l, r] = [sides.segs[0][2], sides.segs[2][2]], bottom = 232;
  return {
    start: l,
    segs: [
      sides.segs[1],                                          // left side, up to the round top
      sides.segs[2],                                          // right side
      [[r[0] + 1, r[1] + 22], [r[0] - 28, bottom], [120, bottom]], // sagging round bottom
      [[l[0] + 28, bottom], [l[0] - 1, l[1] + 22], l],
    ],
    rim: [[1, 0.72, 1], [2, 0, 0.45]],
  };
})();
const HELD_EYES = EYES.map((p) => apply(STRETCH, p).map((v) => Math.round(v * 10) / 10));
const held = () => pose({
  note: 'the jelly (stretched, in the air)', body: HELD, m: STRETCH, faceOpts: { at: HELD_EYES, mouth: 'oh' },
  back: both((s) => [120 + 56 * s, 100, 40 * s]), backNote: 'nubs (flung up)',
});

// Asleep: settled low and wide like a jelly left to set, leaning a touch, eyes closed, nubs resting.
const SETTLE = compose(lean(-0.03), scaleAbout(1.1, 0.82));
const sleep = () => pose({
  note: 'the jelly (settled low and wide)', body: moveShape(DOME, SETTLE), m: SETTLE,
  faceOpts: { at: EYES.map((p) => apply(SETTLE, p)), eyes: 'closed', mouth: 'sleepy' },
  back: both((s) => [120 + 96 * s, 200, 70 * s, 9, 13]), backNote: 'nubs (resting)',
});

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates. Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'sitting pretty, pupils drawn by the engine', draw: () => standing(), pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => standing({ eyes: 'closed' }) },
  { name: 'walk-1', state: 'walk', note: 'waddling, left foot curl lifted, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'waddling, right foot curl lifted, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'mouth open, one nub up, pupils drawn by the engine', draw: talk, pupils: EYES },
  { name: 'confused', state: 'confused', note: 'leaning, face tilted, a pseudopod curled up to its chin, pupils drawn by the engine',
    draw: confused, pupils: EYES.map(TILT.map) },
  { name: 'headache-1', state: 'headache', note: 'brain freeze: squashed, nubs on its head, the core frosting over', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'brain freeze: the frost spreading', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'brain freeze: frosted all through', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'stretched long in the air, nubs flung up, pupils drawn by the engine', draw: held, pupils: HELD_EYES },
  { name: 'sleep', state: 'sleep', note: 'asleep, settled low and wide', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 6, headache: 6 };

// ---------------------------------------------------------------- face check
// Looking anywhere (up to EYE_RANGE), a pupil must keep clear of every other mark (the outline,
// blush, mouth, nubs in front, bubbles, core, gloss) and stay on the plain glow inside the jelly.
const sample = {
  ellipse: (cx, cy, rx, ry, deg = 0, k = 90) => Array.from({ length: k }, (_, i) => {
    const a = (i / k) * 2 * Math.PI, r = (deg * Math.PI) / 180, x = rx * Math.cos(a), y = ry * Math.sin(a);
    return [cx + x * Math.cos(r) - y * Math.sin(r), cy + x * Math.sin(r) + y * Math.cos(r)];
  }),
  quad: (a, c, b, k = 20) => Array.from({ length: k + 1 }, (_, i) => {
    const t = i / k, u = 1 - t;
    return [0, 1].map((j) => u * u * a[j] + 2 * u * t * c[j] + t * t * b[j]);
  }),
  shape: (shape, k = 40) => cubics(shape).flatMap((p) => Array.from({ length: k }, (_, i) => bez(p, i / k))),
};
function bodyMarks(shape, m) {
  const T = (pts) => pts.map((p) => apply(m, p));
  return [
    [sample.shape(shape), LINE],
    [T(sample.shape(GLOW)), 0],
    ...BUBBLES.map(([x, y, r]) => [T(sample.ellipse(x, y, r, r)), 0]),
    [T(sample.ellipse(...CORE, CORE_LEVELS[0][0], CORE_LEVELS[0][0])), 0],
    ...GLOSS.map(([x, y, rx, ry, deg]) => [T(sample.ellipse(x, y, rx, ry, deg)), 0]),
  ];
}
function checkFace() {
  for (const p of POSES.filter((q) => q.pupils)) {
    const { marks } = p.draw();
    p.pupils.forEach(([px, py], i) => {
      const room = Math.min(...marks.map(([list, hw]) => Math.min(...list.map(([x, y]) => Math.hypot(x - px, y - py))) - hw)) -
        EYE_RADIUS - EYE_RANGE;
      console.log(`face check, ${p.name}, ${i ? 'right' : 'left'} eye: looking anywhere, the pupil keeps ${n(room)}px clear of everything else (must be > 0.5)`);
      if (!(room > 0.5)) throw new Error(`a pupil can touch another mark (${p.name})`);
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
    '  "name": "Gel Blob",',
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
    `    "color": "${C.pupil}",`,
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
    .map(([x, y]) => `<circle cx="${n(x + dx)}" cy="${n(y + dy)}" r="${EYE_RADIUS}" fill="${C.pupil}" opacity="${opacity}"/>`).join('');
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
  put('h1', M, y, 'Ponkotsu &middot; Gel Blob skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    'Each pupil keeps clear of the blush, mouth, bubbles and highlights wherever it looks. The jelly is opaque: its see-through look is faked ' +
    '(a lighter glow, bubbles, highlights), so it reads the same on light and dark taskbars. No legs: walk, held and sleep are squash and stretch.', `width:${PAGE.w - 2 * M}px`);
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
  // clear of the blush, mouth and everything else on the face.
  const Z = 4, tile = [36, 34];
  put('h2', M, y, `Eyes at ${Z}&times; for nine look directions at full range (${EYE_RANGE}px): ` +
    'up-left, up, up-right, left, centre, right, down-left, down, down-right');
  y += 26;
  const dirs = [[-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  const closeups = [
    ['idle', 'idle / walk / talk, right eye', EYES[1]],
    ['confused', 'confused, left eye', pose.confused.pupils[0]],
    ['confused', 'confused, right eye', pose.confused.pupils[1]],
    ['idle', 'idle / walk / talk, left eye', EYES[0]],
    ['held', 'held, left eye', pose.held.pupils[0]],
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
    ['held', 'held: stretched, hangs from the grab point (red ring)', `<div class="grab" style="left:${n(ENGINE.grab[0])}px;top:${n(ENGINE.grab[1])}px"></div>`],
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
<title>Ponkotsu - Gel Blob skin preview</title>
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
const PROFILE = join(tmpdir(), `ponkotsu-render-gel-blob-${process.pid}`);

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
checkFace();
mkdirSync(SKIN_DIR, { recursive: true });
for (const p of POSES) {
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Gel Blob skin - ${p.name}: ${p.note}`, p.draw().lines));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
