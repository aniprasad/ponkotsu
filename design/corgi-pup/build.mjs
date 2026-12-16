#!/usr/bin/env node
/*
 * Ponkotsu - "Corgi Pup" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/corgi-pup/ (format in
 * docs/skins.md) and design/corgi-pup/preview.html. With --render it also
 * screenshots design/corgi-pup/preview.png with headless Edge (or Chrome via
 * BROWSER=<path>).
 *
 *   node design/corgi-pup/build.mjs [--render]
 *
 * An excitable ginger-and-white corgi pup sitting up: big upright ears, a white
 * blaze and muzzle, a fluffy white bib, white socks and its tongue out, with an
 * aqua bandana round its neck. When its head aches the bandana moves up onto its
 * forehead as a cold headband, knotted at the side, and its paws press its
 * cheeks. Picked up by the scruff, it dangles and grins. Every pose shares one
 * 240x240 canvas with the feet resting on y=228 (anchor [120, 228]), the same
 * scale as the ducks. Pupils are left out of idle/walk/talk/confused/held: the
 * engine draws them at eyes.positions so they can follow the cursor, and nothing
 * else is drawn within their reach (checkFace() and a pixel check prove it).
 * No shadows or effects ("?", Zzz, sweat, pain lines) are baked in.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', 'corgi-pup');
const SKIN_FROM_PREVIEW = '../../skins/corgi-pup'; // SKIN_DIR relative to preview.html

const W = 240, H = 240;
const GROUND = 228;
const ANCHOR = [120, GROUND];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 6, EYE_RANGE = 4.5; // engine-drawn pupils (image px): skin.json "eyes"

const C = {
  fur: '#E9A15E', furLine: '#8E5226',                  // ginger fur
  white: '#FFF7EC',                                    // blaze, muzzle, bib and socks
  innerEar: '#F7B9A8', nose: '#3A2A22', shine: '#FFFFFF',
  ink: '#2B1E16',                                      // pupils (eyes.color), drawn eyes
  dark: '#4A2E1E', mouth: '#7A3B3B', tongue: '#F4848F', tongueLine: '#B5505E',
  blush: '#F79A8A',
  band: '#7CCFE0', bandLine: '#3F8EA3',                // the aqua bandana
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
// A corgi pup sitting up, seen from the front: hind feet at the sides, a round ginger body with a
// fluffy white bib, short white front legs (socks) and a big head with tall ears, a white blaze and
// muzzle, its tongue out and the bandana round its neck. Head coordinates are those of the sitting
// pose (head centre 120,100); poses that move the head wrap its parts in a placement().
// `s` is -1 for the image-left side, 1 for the right.
const both = (fn) => [fn(-1), fn(1)];

// Bumpy outline round an ellipse (the fluffy bib).
function fluffD(cx, cy, rx, ry, count = 12, amp = 0.12) {
  const ring = (i, k = 1) => {
    const a = (i / count) * 2 * Math.PI;
    return [cx + rx * k * Math.cos(a), cy + ry * k * Math.sin(a)];
  };
  let d = D`M${ring(0)[0]} ${ring(0)[1]}`;
  for (let i = 1; i <= count; i++) {
    const [mx, my] = ring(i - 0.5, 1 + amp), [x, y] = ring(i);
    d += D`Q${mx} ${my} ${x} ${y}`;
  }
  return d + 'Z';
}

// Every leg is the sock's shape: a rounded bar from `hip` to the toe end `toe`, with two toe notches
// at the toe end, so standing, stepping, raised and dangling legs all read as paws. Front legs are
// ginger with a white sock over the last `sock` px (standing, only the sock shows below the bib).
const SOCK = { w: 22, r: 11, fill: C.white, line: 3, sock: 32 }; // front legs
const HIND = { w: 26, r: 12, fill: C.fur, line: 3.5 };           // hind feet
const TOES_D = 'M-3.7 -0.6L-3.7 -6.6M3.7 -0.6L3.7 -6.6'; // in the leg's own frame: toe end at y = 0
const legFrame = ([hx, hy], [tx, ty]) =>
  ({ len: Math.hypot(tx - hx, ty - hy), t: at(tx, ty, (Math.atan2(hx - tx, ty - hy) * 180) / Math.PI) });
function legs(note, list, { w, r, fill, line, sock = 0 } = SOCK) { // list of [hip, toe]
  const frames = list.map(([hip, toe]) => legFrame(hip, toe));
  const bar = ({ len, t }) => `<rect x="${n(-w / 2)}" y="${n(-len)}" width="${n(w)}" height="${n(len)}" rx="${n(r)}" transform="${t}"/>`;
  const sockPart = ({ len, t }) => (len > sock + 2
    ? P(D`M${-w / 2} ${-sock}Q0 ${-sock - 4} ${w / 2} ${-sock}L${w / 2} ${-r}A${r} ${r} 0 0 1 ${-w / 2} ${-r}Z`, { transform: t })
    : bar({ len, t }));
  return [
    ...outlined(note, frames.map(bar), sock ? C.fur : fill, C.furLine, line),
    ...(sock ? [`<!-- ${note}: white socks -->`, `<g fill="${fill}">`, ...indent(frames.map(sockPart)), '</g>'] : []),
    `<!-- ${note}: toes -->`,
    ...frames.map(({ t }) => stroke(TOES_D, C.furLine, 2, { transform: t })),
  ];
}
// Standing: the hind feet span x 58..84 and 156..182, the socks 94..116 and 124..146 (as in the
// concept), each outline's lowest edge on the ground line.
const HIND_STAND = (s) => [[120 + 51 * s, GROUND - 3.5 - 28], [120 + 51 * s, GROUND - 3.5]];
const SOCK_STAND = (s) => [[120 + 15 * s, GROUND - 3 - 32], [120 + 15 * s, GROUND - 3]];
// A step: the leg lifted by `lift`, its toe end swung `out` px outward.
const step = ([[hx, hy], [tx, ty]], s, lift, out = 0) => [[hx, hy - lift], [tx + out * s, ty - lift]];

const BODY = [120, 168, 70, 44], BIB = [120, 178, 40, 30];
function body({ b = BODY, bib = BIB, transform } = {}) {
  return [
    ...outlined('body', [E(...b, { transform })], C.fur, C.furLine, 4),
    '<!-- fluffy white bib -->',
    P(fluffD(...bib), { fill: C.white, transform }),
  ];
}

// The head: tall ears and the round head outlined as one shape, inner ears, the white blaze and
// muzzle. `ears`: how far each ear turns outward round its base, in degrees ([left, right] or one
// number for both); 35 = flat.
const HEAD = [120, 100, 60, 52], MUZZLE = [120, 124, 30, 22];
const EAR_D = { [-1]: 'M66 84Q56 42 64 22Q70 14 79 20Q100 38 110 60Z', [1]: 'M174 84Q184 42 176 22Q170 14 161 20Q140 38 130 60Z' };
const INNER_EAR_D = { [-1]: 'M74 74Q68 46 72 30Q90 42 100 60Z', [1]: 'M166 74Q172 46 168 30Q150 42 140 60Z' };
const BLAZE_D = 'M113 50Q120 46 127 50L131 100Q120 104 109 100Z';
function head({ ears = 0, note = 'head and ears' } = {}) {
  const turn = (s) => (Array.isArray(ears) ? ears[(s + 1) / 2] : ears);
  const earT = (s) => (turn(s) ? `rotate(${n(turn(s) * s)} ${120 + 32 * s} 72)` : undefined);
  return [
    ...outlined(note, [...both((s) => P(EAR_D[s], { transform: earT(s) })), E(...HEAD)], C.fur, C.furLine, 4),
    '<!-- inner ears -->',
    `<g fill="${C.innerEar}">`,
    ...indent(both((s) => P(INNER_EAR_D[s], { transform: earT(s) }))),
    '</g>',
    '<!-- white blaze and muzzle -->',
    `<g fill="${C.white}">`,
    ...indent([P(BLAZE_D), E(...MUZZLE)]),
    '</g>',
  ];
}

// ---------------------------------------------------------------- face (head coordinates)
// Engine pupil centres on the sitting head: the concept's 96,98 / 144,98 moved 1px up and out, so a
// pupil looking down-in keeps clear of the white muzzle (checkFace).
const EYES = [[95, 97], [145, 97]];
// Brows: [from, control, to] per brow (control null = straight).
const BROWS = {
  happy: [[[88, 84], [96, 80], [104, 84]], [[136, 84], [144, 80], [152, 84]]],
  up: [[[88, 81], [96, 76], [104, 81]], [[136, 81], [144, 76], [152, 81]]],
  puzzled: [[[88, 85], [96, 82], [104, 85]], [[136, 79], [144, 73], [152, 79]]],
  pained: [[[90, 86], null, [102, 89.5]], [[138, 89.5], null, [150, 86]]],
  calm: [[[89, 86], [96, 84.5], [103, 86]], [[137, 86], [144, 84.5], [151, 86]]],
};
const browD = (brows) => brows.map(([a, c, b]) =>
  (c ? D`M${a[0]} ${a[1]}Q${c[0]} ${c[1]} ${b[0]} ${b[1]}` : D`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`)).join('');
const nose = () => ['<!-- nose -->', E(120, 112, 8, 6, { fill: C.nose }), O(117, 110, 2, { fill: C.shine, opacity: '.85' })];
const blush = () => ['<!-- blush -->', `<g fill="${C.blush}" opacity=".55">`, ...indent(both((s) => E(120 + 38 * s, 118, 9, 5.5))), '</g>'];
const closedEyes = (note = 'eyes closed', sag = 2.6) =>
  [`<!-- ${note} -->`, stroke(EYES.map(([x, y]) => D`M${x - 7} ${y - 1}Q${x} ${y - 1 + 2 * sag} ${x + 7} ${y - 1}`).join(''), C.ink, 3)];
const squeezedEyes = () =>
  ['<!-- eyes squeezed shut -->', stroke('M88.5 90L103.5 98L88.5 106M151.5 90L136.5 98L151.5 106', C.dark, 4.5)];
function mouth(kind = 'tongue') {
  switch (kind) {
    case 'talk':
      return [
        ...outlined('open mouth', [P('M106 121Q113 128 120 122.5Q127 128 134 121Q132 141 120 142Q108 141 106 121Z')], C.mouth, C.dark, 1.3),
        '<!-- tongue -->',
        P('M110.5 136Q120 129.5 129.5 136Q127 141 120 141.3Q113 141 110.5 136Z', { fill: C.tongue }),
      ];
    case 'grin':
      return [
        ...outlined('open mouth (grinning)', [P('M104 120Q112 128 120 122Q128 128 136 120Q133 139 120 140Q107 139 104 120Z')], C.mouth, C.dark, 1.3),
        ...outlined('tongue (hanging out)', [P('M112.5 131Q120 126 127.5 131Q127.5 147 120 147Q112.5 147 112.5 131Z')], C.tongue, C.tongueLine, 1.25),
      ];
    case 'hmm':
      return ['<!-- mouth (puzzled) -->', stroke('M108 124Q114 128.5 120 123.5Q125 126.5 131 121.5', C.dark, 2.6)];
    case 'wince':
      return outlined('mouth (wincing)', [E(120, 130, 9, 6.5)], C.mouth, C.dark, 1.25);
    case 'sleepy':
      return [
        ...outlined('tongue tip (peeking out)', [P('M116.5 124Q116.5 131 120 131Q123.5 131 123.5 124Z')], C.tongue, C.tongueLine, 1),
        '<!-- mouth (asleep) -->',
        stroke('M110 122Q115 126.5 120 122Q125 126.5 130 122', C.dark, 2.4),
      ];
    default:
      return [
        ...outlined('tongue (out)', [P('M114 125Q114 140 120 140Q126 140 126 125Z')], C.tongue, C.tongueLine, 1.25),
        '<!-- mouth -->',
        stroke('M106 121Q113 129 120 121Q127 129 134 121', C.dark, 2.6),
      ];
  }
}
const face = ({ eyes = [], brows = BROWS.happy, mouthKind } = {}) => [
  ...blush(),
  ...nose(),
  ...eyes,
  '<!-- brows -->',
  stroke(browD(brows), C.furLine, 2.6, { opacity: '.7' }),
  ...mouth(mouthKind),
];

// ---------------------------------------------------------------- the bandana
// Round its neck: a band and a dotted triangle over the bib. For a headache it moves up onto its
// forehead as a cold headband, knotted at the right with two tails.
const NECK_BAND = ['M66 140Q120 160 174 140L172 150Q120 170 68 150Z', 'M92 152Q120 164 148 152Q134 172 122 186Q120 188 118 186Q106 172 92 152Z'];
const NECK_DOTS = [[84, 149], [156, 149], [108, 164], [132, 164], [120, 176]];
const HEAD_BAND = 'M62 76Q120 52 178 76L176 88Q120 64 64 88Z';
const HEAD_DOTS = [[92, 72], [120, 70], [148, 72]];
const KNOT = [180, 83];
const KNOT_TAILS = ['M184 84Q200 92 204 106Q194 102 184 92Z', 'M184 80Q200 74 210 80Q200 86 186 86Z'];
const dots = (list, transform) => [
  '<!-- bandana dots -->',
  `<g fill="${C.shine}"${transform ? ` transform="${transform}"` : ''}>`,
  ...indent(list.map(([x, y]) => O(x, y, 2))),
  '</g>',
];
const neckBandana = (transform, note = 'bandana (round its neck)') =>
  [...outlined(note, [moved(transform, NECK_BAND.map((d) => P(d)))], C.band, C.bandLine, 2.5), ...dots(NECK_DOTS, transform)];
const headband = (flap, note) => [
  ...outlined(note, [P(HEAD_BAND), moved(flap ? `rotate(${n(flap)} ${KNOT[0]} ${KNOT[1]})` : '', KNOT_TAILS.map((d) => P(d))), E(...KNOT, 8, 7)],
    C.band, C.bandLine, 2.5),
  ...dots(HEAD_DOTS),
];

// ---------------------------------------------------------------- face check
// Looking anywhere (up to EYE_RANGE), a pupil must stay on plain ginger fur: inside the head and clear
// of the blaze, muzzle, nose, blush, inner ears and brows. Sampled outlines with their half widths,
// moved the way each pose with engine pupils moves the head.
const sample = {
  line: ([x0, y0], [x1, y1], k = 24) => Array.from({ length: k + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / k, y0 + ((y1 - y0) * i) / k]),
  quad: (a, c, b, k = 24) => Array.from({ length: k + 1 }, (_, i) => {
    const t = i / k, u = 1 - t;
    return [0, 1].map((j) => u * u * a[j] + 2 * u * t * c[j] + t * t * b[j]);
  }),
  ellipse: (cx, cy, rx, ry, deg = 0, k = 120) => Array.from({ length: k }, (_, i) => {
    const a = (i / k) * 2 * Math.PI, r = (deg * Math.PI) / 180, x = rx * Math.cos(a), y = ry * Math.sin(a);
    return [cx + x * Math.cos(r) - y * Math.sin(r), cy + x * Math.sin(r) + y * Math.cos(r)];
  }),
};
const mirror = (pts) => pts.map(([x, y]) => [240 - x, y]);
const INNER_EAR = [...sample.quad([74, 74], [68, 46], [72, 30]), ...sample.quad([72, 30], [90, 42], [100, 60]), ...sample.line([100, 60], [74, 74])];
const HEAD_FEATURES = [ // [points, half width]
  [sample.ellipse(...HEAD, 0, 360), 0],
  [[...sample.line([113, 50], [109, 100]), ...sample.quad([109, 100], [120, 104], [131, 100]),
    ...sample.line([131, 100], [127, 50]), ...sample.quad([127, 50], [120, 46], [113, 50])], 0],
  [sample.ellipse(...MUZZLE, 0, 240), 0],
  [sample.ellipse(120, 112, 8, 6), 0],
  ...both((s) => [sample.ellipse(120 + 38 * s, 118, 9, 5.5), 0]),
  [INNER_EAR, 0],
  [mirror(INNER_EAR), 0],
];
const browPts = (brows) => brows.flatMap(([a, c, b]) => (c ? sample.quad(a, c, b) : sample.line(a, b)));
function checkFace() {
  const sets = [
    ['idle/walk/talk', BROWS.happy, (p) => p],
    ['confused', BROWS.puzzled, TILT.map],
    ['held', BROWS.up, LIFT.map],
  ];
  for (const [label, brows, map] of sets) {
    const features = [...HEAD_FEATURES, [browPts(brows), 1.3]].map(([list, hw]) => [list.map(map), hw]);
    EYES.map(map).forEach(([px, py], i) => {
      const room = Math.min(...features.map(([list, hw]) => Math.min(...list.map(([x, y]) => Math.hypot(x - px, y - py))) - hw)) -
        EYE_RADIUS - EYE_RANGE;
      console.log(`face check, ${label}, ${i ? 'right' : 'left'} eye: looking anywhere, the pupil keeps ${n(room)}px clear of everything else (must be > 0.5)`);
      if (!(room > 0.5)) throw new Error(`a pupil can touch another mark on the face (${label})`);
    });
  }
}

// ---------------------------------------------------------------- poses
// Drawing order: hind feet, the body and bib, front legs, the head, the face, then the bandana.
function sitting({ eyes, mouthKind } = {}) {
  return [
    ...legs('hind feet', both(HIND_STAND), HIND),
    ...body(),
    ...legs('front legs (white socks)', both(SOCK_STAND)),
    ...head(),
    ...face({ eyes, mouthKind }),
    ...neckBandana(),
  ];
}

// Walking: a bouncy trot. The hind foot and the sock on one side step up together while the body
// rocks up on that side and the bandana swings; the head stays put. The engine leans frame 1 to the
// right, so frame 1 lifts the image-left feet (s = -1).
function walk(s) {
  const bodyT = `rotate(${-3 * s} 120 168)`;
  return [
    ...legs('hind feet (one stepping)', [step(HIND_STAND(s), s, 8, 3), HIND_STAND(-s)], HIND),
    ...body({ transform: bodyT }),
    ...legs('front legs (one stepping)', [step(SOCK_STAND(s), s, 9, 3), SOCK_STAND(-s)]),
    ...head(),
    ...face(),
    ...neckBandana(`rotate(${2 * s} 120 150)`, 'bandana (round its neck, swinging)'),
  ];
}

// Confused: the classic head tilt (ears, face and all) with one brow up and a crooked mouth, and its
// right front paw lifted and curled in; the bandana stays round its neck.
const TILT = placement({ deg: -12, px: 120, py: 150 });
function confused() {
  return [
    ...legs('hind feet', both(HIND_STAND), HIND),
    ...body(),
    ...legs('front legs (left on the floor, right paw up)', [SOCK_STAND(-1), [[139, 176], [127, 200]]]),
    '<!-- head tilted round the neck; everything on it turns with it -->',
    ...group(TILT.svg, [...head(), ...face({ brows: BROWS.puzzled, mouthKind: 'hmm' })]),
    ...neckBandana(),
  ];
}

// Headache: the bandana moves up onto its forehead as a cold headband, knotted at the side; its ears
// go flat, its eyes squeeze shut and both front paws press its cheeks. Played 1-2-3-2: the knot's
// tails flap up and down while the paws press in.
const HEADACHE = {
  1: { flap: -12, toes: [[67, 103], [173, 103]], note: 'tails flapping up' },
  2: { flap: 0, toes: [[68, 100], [172, 100]], note: 'paws pressing in' },
  3: { flap: 12, toes: [[67, 103], [173, 103]], note: 'tails flapping down' },
};
function headache(frame) {
  const f = HEADACHE[frame];
  return [
    ...legs('hind feet', both(HIND_STAND), HIND),
    ...body(),
    ...head({ ears: 35, note: 'head and ears (ears flat)' }),
    ...face({ eyes: squeezedEyes(), brows: BROWS.pained, mouthKind: 'wince' }),
    ...headband(f.flap, `bandana (moved up: tied round its forehead, ${f.note})`),
    ...legs('front legs (raised, paws pressed to its cheeks)', f.toes.map((toe, i) => [[i ? 174 : 66, 152], toe])),
  ];
}

// Held by the scruff: the head is lifted so the engine's grab point (anchor x, 40.8px down) pinches
// the top of its head. It loves it: brows up, a big open grin with its tongue out, all four legs
// dangling and the bandana still round its neck.
const LIFT = placement({ dy: -8 });
function held() {
  return [
    ...legs('hind legs (dangling)', both((s) => [[120 + 46 * s, 186], [120 + 56 * s, 213]]), HIND),
    ...body({ b: [120, 166, 54, 46], bib: [120, 172, 34, 28] }),
    ...legs('front legs (dangling)', both((s) => [[120 + 14 * s, 190], [120 + 17 * s, 221]])),
    ...group(LIFT.svg, [...head(), ...face({ brows: BROWS.up, mouthKind: 'grin' })]),
    ...neckBandana(LIFT.svg),
  ];
}

// Asleep, lying down: tummy on the floor, front paws out in front, head lowered and tilted a touch,
// ears relaxed, eyes closed and the tip of its tongue peeking out.
const DOZE = placement({ dy: 24, deg: 6, py: 190 });
function sleep() {
  return [
    ...outlined('body (lying down)', [E(120, 188, 88, 36)], C.fur, C.furLine, 4),
    '<!-- fluffy white bib -->',
    P(fluffD(120, 198, 44, 20), { fill: C.white }),
    ...group(DOZE.svg, [...head({ ears: 14, note: 'head and ears (relaxed)' }),
      ...face({ eyes: closedEyes('eyes closed', 3.2), brows: BROWS.calm, mouthKind: 'sleepy' })]),
    ...neckBandana(DOZE.svg),
    ...legs('front paws (out in front)', both((s) => [[120 + 18 * s, GROUND - 3 - 22], [120 + 18 * s, GROUND - 3]]), { ...SOCK, w: 24 }),
  ];
}

// `pupils`: where the engine draws pupils for that state (left out of the image), in image
// coordinates. Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'sitting up, tongue out, pupils drawn by the engine', draw: () => sitting(), pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => sitting({ eyes: closedEyes() }) },
  { name: 'walk-1', state: 'walk', note: 'left feet stepping, pupils drawn by the engine', draw: () => walk(-1), pupils: EYES },
  { name: 'walk-2', state: 'walk', note: 'right feet stepping, pupils drawn by the engine', draw: () => walk(1), pupils: EYES },
  { name: 'talk', state: 'talk', note: 'mouth open, pupils drawn by the engine', draw: () => sitting({ mouthKind: 'talk' }), pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilt, one brow up, a paw up, pupils drawn by the engine',
    draw: confused, pupils: EYES.map(TILT.map) },
  { name: 'headache-1', state: 'headache', note: 'bandana up as a headband, ears flat, paws on its cheeks, tails up', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'bandana up as a headband, ears flat, paws pressing in', draw: () => headache(2) },
  { name: 'headache-3', state: 'headache', note: 'bandana up as a headband, ears flat, paws on its cheeks, tails down', draw: () => headache(3) },
  { name: 'held', state: 'held', note: 'dangling by the scruff, delighted, pupils drawn by the engine', draw: held, pupils: EYES.map(LIFT.map) },
  { name: 'sleep', state: 'sleep', note: 'lying down asleep, tongue tip out', draw: sleep },
];
// Frame order where a state doesn't simply play its poses in order.
const SEQUENCES = { headache: ['headache-1', 'headache-2', 'headache-3', 'headache-2'] };
const FPS = { walk: 7, headache: 6 };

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
    '  "name": "Corgi Pup",',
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
  put('h1', M, y, 'Ponkotsu &middot; Corgi Pup skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas, drawn ${SCREEN_HEIGHT}px tall. Red line = ground, anchor [${ANCHOR.join(', ')}]. ` +
    `Pupils are drawn on top here the way the engine draws them (eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}). ` +
    'Each pupil stays on plain ginger fur, clear of the blaze, muzzle, blush and brows, wherever it looks. When its head aches, the bandana moves up onto its forehead.', `width:${PAGE.w - 2 * M}px`);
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
  // clear of the brows, blush and everything else on the face.
  const Z = 4, tile = [36, 34];
  put('h2', M, y, `Eyes at ${Z}&times; for nine look directions at full range (${EYE_RANGE}px): ` +
    'up-left, up, up-right, left, centre, right, down-left, down, down-right');
  y += 26;
  const dirs = [[-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  const closeups = [
    ['idle', 'idle / walk / talk, left eye', EYES[0]],
    ['idle', 'idle / walk / talk, right eye', EYES[1]],
    ['confused', 'confused, left eye', pose.confused.pupils[0]],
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
    ['held', 'held: dangling by the scruff from the grab point (red ring)', `<div class="grab" style="left:${n(ENGINE.grab[0])}px;top:${n(ENGINE.grab[1])}px"></div>`],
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
<title>Ponkotsu - Corgi Pup skin preview</title>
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
const PROFILE = join(tmpdir(), `ponkotsu-render-corgi-pup-${process.pid}`);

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
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Corgi Pup skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
