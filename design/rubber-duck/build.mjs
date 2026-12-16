#!/usr/bin/env node
/*
 * Ponkotsu - "Rubber Duck" skin: art source.
 *
 * Writes the pose SVGs and skin.json into skins/rubber-duck/ (format in
 * docs/skins.md) and design/rubber-duck/preview.html. With --render it also
 * screenshots design/rubber-duck/preview.png using headless Edge (or Chrome
 * via BROWSER=<path>).
 *
 *   node design/rubber-duck/build.mjs [--render]
 *
 * A glossy yellow bath-toy duck: no legs, a flat base, and a folded washcloth
 * on its head as a cold compress. The body is drawn side-on facing right with
 * the face turned to the viewer ("facing": "right", so the engine mirrors it to
 * walk left). The eye midpoint sits straight above the anchor: the engine places
 * sweat, pain lines, "Zzz" and bubbles from idle's eyes without mirroring them,
 * so they stay on the head whichever way the duck faces.
 *
 * Every pose shares one 220x240 canvas with the base resting on y=228 (anchor
 * [110, 228], the bottom centre of the base). It walks by rocking on the rounded
 * ends of its base: each tilted walk frame turns the whole toy about the centre
 * of one rounded end, so that end stays on the floor line. Pupils are left out
 * of idle/talk/confused (the engine draws them at eyes.positions); the tilted
 * walk frames move the eyes, so all walk frames draw their own.
 * No shadows or effects ("?", Zzz, sweat, pain lines) are baked in.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { withVoice } from '../voice.mjs';

const SKIN_ID = 'rubber-duck';
const HERE = dirname(fileURLToPath(import.meta.url));
const SKIN_DIR = join(HERE, '..', '..', 'skins', SKIN_ID);
const SKIN_FROM_PREVIEW = `../../skins/${SKIN_ID}`; // SKIN_DIR relative to preview.html

const W = 220, H = 240;
const ANCHOR = [110, 228];
const SCREEN_HEIGHT = 96; // on-screen height of the 240px canvas, in CSS px
const EYE_RADIUS = 5.5, EYE_RANGE = 5; // engine-drawn pupils (image px): skin.json "eyes"
const WALK_FPS = 6, HEADACHE_FPS = 4;

const C = {
  ink: '#2B1C0B',
  yellow: '#FFD21F', shade: '#F6B40F', yellowLine: '#B47500', wing: '#FFC418', gloss: '#FFFFFF',
  bill: '#FF8A1F', billDark: '#E2600C', billLine: '#A94A06', mouth: '#7A2810', tongue: '#F47F7A',
  eyeWhite: '#FFFFFF', blush: '#FF8A68',
  cloth: '#A3E4D8', clothDark: '#7ECDC0', clothLine: '#2C887C', stripe: '#FFFFFF',
};

// ---------------------------------------------------------------- SVG writer
const n = (v) => String(Math.round(v * 100) / 100);
const indent = (lines, depth = 1) => lines.map((l) => '  '.repeat(depth) + l);
const attrs = (o = {}) =>
  Object.entries(o).filter(([, v]) => v !== undefined && v !== false)
    .map(([k, v]) => ` ${k}="${typeof v === 'number' ? n(v) : v}"`).join('');
const E = (cx, cy, rx, ry, a) => `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(rx)}" ry="${n(ry)}"${attrs(a)}/>`;
const O = (cx, cy, r, a) => `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}"${attrs(a)}/>`;
const P = (d, a) => `<path d="${d}"${attrs(a)}/>`;
const rotate = (deg, [x, y]) => `rotate(${n(deg)} ${n(x)} ${n(y)})`;
const stroke = (d, color, width, extra) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"${attrs(extra)}/>`;
const group = (transform, lines, note) =>
  transform ? [...(note ? [`<!-- ${note} -->`] : []), `<g transform="${transform}">`, ...indent(lines), '</g>'] : lines;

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

// Rotates point p by deg (SVG sense: clockwise on screen) about c.
function turn([x, y], deg, [cx, cy]) {
  const a = (deg * Math.PI) / 180, dx = x - cx, dy = y - cy;
  return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)]
    .map((v) => Math.round(v * 10) / 10);
}

// ---------------------------------------------------------------- the toy
// Standing pose. The fill stops LW above the floor so the outline ends on it.
const LW = 4;
const HEAD = { x: 110, y: 100, r: 56 };
const NECK = [110, 152]; // head tilts turn about this point
// The base is flat from x=70 to x=150 (centred on the anchor). The round chest
// (radius 46 around ROCK.front) and rump (radius 38 around ROCK.back) curve up from
// its ends. Rocking turns the toy about one of those centres, which keeps that
// round end touching the floor.
const ROCK = { front: [150, 178], back: [70, 186] };
const BODY = [
  'M70 224 L150 224', // flat base
  'A46 46 0 0 0 196 178 A46 46 0 0 0 150 132', // round chest, up into the head
  'L110 124 L72 140', // hidden behind the head
  'C58 144 42 134 26 106', // back rising into the tail tip
  'C28 124 33 138 34 150 C35 162 32 172 32 186', // under the tail, then the rump
  'A38 38 0 0 0 70 224 Z', // round rump down to the base
].join(' ');

// Body + head as one outlined vinyl shape, with soft shading clipped inside it.
// `head` is a circle {x, y, r}, or an ellipse when it also has rx/ry.
function toy({ body = BODY, head = HEAD, headT } = {}) {
  const headShape = head.rx
    ? E(head.x, head.y, head.rx, head.ry, headT && { transform: headT })
    : O(head.x, head.y, head.r, headT && { transform: headT });
  const shapes = [P(body), headShape];
  return [
    ...outlined('body + head', shapes, C.yellow, C.yellowLine, LW),
    '<clipPath id="vinyl">',
    ...indent(shapes),
    '</clipPath>',
    '<!-- shading on the underside -->',
    `<g clip-path="url(#vinyl)" fill="${C.shade}">`,
    ...indent([E(110, 244, 122, 42)]),
    '</g>',
  ];
}

const wing = (t) => group(t, [
  '<!-- molded wing -->',
  P('M146 184 C146 200 134 207 118 206 C98 205 78 194 62 170 C84 172 110 166 130 169 C140 171 146 176 146 184 Z',
    { fill: C.wing, stroke: C.yellowLine, 'stroke-width': 3, 'stroke-linejoin': 'round' }),
  stroke('M79 186 Q89 181 99 183 M95 197 Q104 191 114 192', C.yellowLine, 2.5),
  stroke('M84 176 Q104 172 124 174', C.gloss, 2.5, { opacity: 0.7 }),
]);

const bodyGloss = () => [
  '<!-- vinyl gloss on the back and chest -->',
  stroke('M33 126 Q42 138 56 140', C.gloss, 5, { opacity: 0.9 }),
  stroke('M179.1 153.6 A38 38 0 0 1 188 178', C.gloss, 4.5, { opacity: 0.85 }),
];

const headGloss = () => [
  '<!-- vinyl gloss on the head -->',
  E(80, 74, 12, 6.5, { fill: C.gloss, transform: rotate(-42, [80, 74]) }),
  O(92, 62, 3.4, { fill: C.gloss }),
];

const cheeks = () => [
  '<!-- cheeks -->',
  `<g fill="${C.blush}" opacity=".45">`,
  ...indent([E(72, 119, 9, 5.5), E(154, 117, 7, 5)]),
  '</g>',
];

// Eyes: painted whites; the pupils are drawn by the engine (or by pupils()).
const EYES = [[92, 97], [128, 97]];
const SCLERA = [13, 14];
const eyeWhites = (pts = EYES, [rx, ry] = SCLERA) => [
  '<!-- eye whites -->',
  `<g fill="${C.eyeWhite}" stroke="${C.ink}" stroke-width="2.5">`,
  ...indent(pts.map(([x, y]) => E(x, y, rx, ry))),
  '</g>',
];
const pupils = (pts = EYES, r = EYE_RADIUS, [dx, dy] = [0, 0], note = 'pupils') => [
  `<!-- ${note} -->`,
  `<g fill="${C.ink}">`,
  ...indent(pts.map(([x, y]) => O(x + dx, y + dy, r))),
  '</g>',
];
const brows = (d, note = 'brows') => [`<!-- ${note} -->`, stroke(d, C.ink, 3.5)];

// Bill, drawn around (x, y): what shows under the upper bill first, then the upper bill.
// It sits a little right of the eye midpoint: the face is turned slightly toward where it faces.
const BILL = [116, 125];
function bill({ x = BILL[0], y = BILL[1], mouth = 'closed', scale = 1.12 } = {}) {
  const at = `translate(${n(x)} ${n(y)}) scale(${scale})`;
  const under = {
    closed: ['lower bill', P('M-21 5 C-17 16 19 16 23 4 Z'), C.billDark],
    talk: ['open bill', E(1, 11, 19, 11), C.mouth],
    wince: ['wincing open bill', E(1, 10, 16, 7), C.mouth],
    gasp: ['squeaking open bill', E(1, 13, 13, 12), C.mouth],
  }[mouth];
  const tongue = mouth === 'talk' ? [E(3, 16, 10, 4.5, { fill: C.tongue })]
    : mouth === 'gasp' ? [E(2, 19, 7, 4, { fill: C.tongue })] : [];
  return group(at, [
    ...outlined(under[0], [under[1]], under[2], C.billLine, 2.5),
    ...tongue,
    ...outlined('upper bill', [P('M-30 2 C-28 -12 28 -14 32 0 C26 9 -24 11 -30 2 Z')], C.bill, C.billLine, 2.5),
    '<!-- nostrils + gloss -->',
    O(-8, -5, 1.7, { fill: C.billLine }),
    O(8, -6, 1.7, { fill: C.billLine }),
    E(-14, -4, 6, 2.2, { fill: C.gloss, opacity: 0.6, transform: 'rotate(-12 -14 -4)' }),
  ], 'bill');
}

// Folded washcloth lying over the dome of the head: a soft strip of terry cloth
// following the head's curve, centred at angle `at` (degrees on screen: -90 is up).
// Two layers (the fold), puffy rounded ends, thinner toward the ends where it
// settles onto the head, and a pair of hem stripes near the front end.
function washcloth({ at = -100, span = 78, lift = 0, head = HEAD } = {}) {
  const T = 16, ri = head.r - 2 + lift, a0 = at - span / 2, a1 = at + span / 2;
  const rad = (a) => (a * Math.PI) / 180;
  const thick = (a) => T * (1 - 0.35 * ((a - at) / (span / 2)) ** 2);
  const pt = (a, f = 0) => {
    const rr = ri + f * thick(a);
    return [head.x + rr * Math.cos(rad(a)), head.y + rr * Math.sin(rad(a))];
  };
  const xy = ([x, y]) => `${n(x)} ${n(y)}`;
  // Smooth curve (Catmull-Rom as cubic Beziers) along the cloth from angle `from` to `to` at
  // thickness fraction f, continuing from the current point (the curve's first point).
  const along = (from, to, f) => {
    const steps = Math.max(1, Math.round(Math.abs(to - from) / 8)), d = (to - from) / steps;
    const p = Array.from({ length: steps + 3 }, (_, i) => pt(from + (i - 1) * d, f)); // one extra each side
    return Array.from({ length: steps }, (_, i) => {
      const [a, b, c, e] = [p[i], p[i + 1], p[i + 2], p[i + 3]];
      return `C${xy([b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6])} ${xy([c[0] - (e[0] - b[0]) / 6, c[1] - (e[1] - b[1]) / 6])} ${xy(c)}`;
    }).join(' ');
  };
  const push = ([x, y], a, d) => [x - d * Math.sin(rad(a)), y + d * Math.cos(rad(a))]; // along the curve
  // A strip of the cloth from angle b0 to b1 and thickness fraction f0 to f1.
  const piece = (b0, b1, f0 = 0, f1 = 1) =>
    `M${xy(pt(b0, f0))} ${along(b0, b1, f0)} L${xy(pt(b1, f1))} ${along(b1, b0, f1)} Z`;
  const outline =
    `M${xy(pt(a0))} ${along(a0, a1, 0)} ` +
    `C${xy(push(pt(a1), a1, 6))} ${xy(push(pt(a1, 1), a1, 6))} ${xy(pt(a1, 1))} ${along(a1, a0, 1)} ` +
    `C${xy(push(pt(a0, 1), a0, -6))} ${xy(push(pt(a0), a0, -6))} ${xy(pt(a0))} Z`;
  return [
    ...outlined('folded washcloth (cold compress)', [P(outline)], C.cloth, C.clothLine, 2.5),
    P(piece(a0 + 0.5, a1 - 0.5, 0.06, 0.5), { fill: C.clothDark }),
    '<!-- hem stripes -->',
    `<g fill="${C.stripe}">`,
    ...indent([P(piece(a1 - 15, a1 - 11, 0.06, 0.94)), P(piece(a1 - 8.5, a1 - 6, 0.06, 0.94))]),
    '</g>',
    '<!-- fold between the layers -->',
    stroke(`M${xy(pt(a0 + 0.5, 0.5))} ${along(a0 + 0.5, a1 - 0.5, 0.5)}`, C.clothLine, 1.6),
  ];
}

// ---------------------------------------------------------------- poses
const face = ({ mouth = 'closed', eyes = eyeWhites() } = {}) =>
  [...headGloss(), ...cheeks(), ...eyes, ...bill({ mouth })];

function standing({ mouth, eyes, cloth } = {}) {
  return [...toy(), ...wing(), ...bodyGloss(), ...face({ mouth, eyes }), ...washcloth(cloth)];
}

const closedEyes = (y = 99) => [
  '<!-- eyes closed -->',
  stroke(`M80 ${y} Q92 ${y + 6} 104 ${y} M116 ${y} Q128 ${y + 6} 140 ${y}`, C.ink, 4),
];

// Walk: the toy rocks forward onto the front end of its base, then back onto the
// rear end (frames level, nose down, level, tail down). Eyes are drawn, looking ahead.
const ROCK_DEG = 7;
function walk(tilt) {
  const eyes = [...eyeWhites(), ...pupils(EYES, EYE_RADIUS, [1.5, 0])];
  const lines = standing({ eyes });
  if (tilt === 0) return lines;
  return group(rotate(tilt * ROCK_DEG, tilt > 0 ? ROCK.front : ROCK.back), lines,
    tilt > 0 ? 'rocked forward onto the front of its base' : 'rocked back onto the rear of its base');
}

// Confused: the head (and everything on it) tilts around the neck.
const TILT = -12;
function confused() {
  const t = rotate(TILT, NECK);
  return [
    ...toy({ headT: t }),
    ...wing(),
    ...bodyGloss(),
    ...group(t, [
      ...face(),
      ...brows('M80 78 Q91 69 103 76 M118 80 L138 80', 'brows (one raised)'),
      ...washcloth(),
    ], `head tilted ${-TILT}deg around the neck; everything on it turns with it`),
  ];
}

function headache(frame) {
  const cloth = frame === 1 ? { at: -94 } : { at: -110, lift: 1.5 };
  return [
    ...toy(),
    ...wing(),
    ...bodyGloss(),
    ...headGloss(),
    ...cheeks(),
    '<!-- eyes squeezed shut -->',
    stroke('M82 89 L99 97 L82 105 M138 89 L121 97 L138 105', C.ink, 5),
    ...brows('M80 78 L101 83 M140 78 L119 83', 'brows (pinched)'),
    ...bill({ mouth: 'wince' }),
    ...washcloth(cloth),
  ];
}

function held() {
  // Squished like a squeaky toy: squashed short and wide (head too), eyes popping, bill open
  // mid-squeak, washcloth jolted up. The top of the head is at the engine's grab point (about y=41).
  const body =
    'M62 202 L158 202 A42 42 0 0 0 200 160 A42 42 0 0 0 158 118 L110 120 L70 132 ' +
    'C56 136 38 124 22 92 C24 112 30 124 30 138 C30 150 22 152 22 162 A40 40 0 0 0 62 202 Z';
  const squash = 'translate(110 174) scale(1.12 0.8) translate(-110 -188)';
  const head = { x: 110, y: 100, rx: 60, ry: 54 };
  const eyes = [[89, 95], [131, 95]];
  return [
    ...toy({ body, head }),
    ...wing(squash),
    '<!-- vinyl gloss on the back and chest -->',
    stroke('M28 118 Q38 130 52 133', C.gloss, 5, { opacity: 0.9 }),
    stroke('M185.6 136.9 A36 36 0 0 1 194 160', C.gloss, 4.5, { opacity: 0.85 }),
    ...group('translate(-4 1)', headGloss()),
    ...group('translate(0 2)', cheeks()),
    ...eyeWhites(eyes, [15.5, 16]),
    ...pupils(eyes, 3.2, [0, 0], 'pupils (tiny: eyes popping)'),
    ...brows('M74 70 Q88 62 102 69 M118 69 Q132 62 146 70', 'brows (shot up)'),
    ...bill({ y: 128, mouth: 'gasp' }),
    ...washcloth({ at: -112, lift: 6, head: { x: 110, y: 100, r: 54 } }),
  ];
}

function sleep() {
  const t = `translate(0 5) ${rotate(10, NECK)}`;
  return [
    ...toy({ headT: t }),
    ...wing(),
    ...bodyGloss(),
    ...group(t, [
      ...headGloss(),
      ...cheeks(),
      ...closedEyes(101),
      ...bill(),
      ...washcloth({ at: -126 }),
    ], 'head drooping'),
  ];
}

// `pupils`: where the engine draws pupils for that state (omitted from the image).
// Listed in the engine's state order (src/skins/types.ts STATE_NAMES).
const POSES = [
  { name: 'idle', state: 'idle', note: 'blank stare, pupils drawn by the engine', draw: () => standing(), pupils: EYES },
  { name: 'blink', state: 'blink', note: 'eyes closed', draw: () => standing({ eyes: closedEyes() }) },
  { name: 'walk-1', state: 'walk', note: 'level between rocks, eyes looking ahead', draw: () => walk(0) },
  { name: 'walk-2', state: 'walk', note: 'rocked forward onto the front of its base', draw: () => walk(1) },
  { name: 'walk-3', state: 'walk', note: 'rocked back onto the rear of its base', draw: () => walk(-1) },
  { name: 'talk', state: 'talk', note: 'bill open, pupils drawn by the engine', draw: () => standing({ mouth: 'talk' }), pupils: EYES },
  { name: 'confused', state: 'confused', note: 'head tilt and one raised brow, pupils drawn by the engine', draw: confused, pupils: EYES.map((p) => turn(p, TILT, NECK)) },
  { name: 'headache-1', state: 'headache', note: 'eyes squeezed shut, washcloth slid forward', draw: () => headache(1) },
  { name: 'headache-2', state: 'headache', note: 'eyes squeezed shut, washcloth slid back', draw: () => headache(2) },
  { name: 'held', state: 'held', note: 'picked up and squeezed mid-squeak', draw: held },
  { name: 'sleep', state: 'sleep', note: 'dozing, head drooped, washcloth slipping', draw: sleep },
];
// Frame order per state (defaults to the poses of that state in order).
const SEQUENCE = { walk: ['walk-1', 'walk-2', 'walk-1', 'walk-3'] };

// skin.json in the format of docs/skins.md (field order as in its example).
function skinJson() {
  const states = {}, positions = {};
  for (const p of POSES) {
    (states[p.state] ??= []).push(`${p.name}.svg`);
    if (p.pupils) positions[p.state] = p.pupils;
  }
  for (const [state, names] of Object.entries(SEQUENCE)) states[state] = names.map((name) => `${name}.svg`);
  const fmt = (v) => JSON.stringify(v).replace(/,/g, ', ');
  return [
    '{',
    '  "name": "Rubber Duck",',
    '  "author": "Ponkotsu",',
    `  "height": ${SCREEN_HEIGHT},`,
    `  "anchor": ${fmt(ANCHOR)},`,
    '  "facing": "right",',
    '  "shadow": true,',
    '  "states": {',
    Object.entries(states).map(([k, v]) => `    "${k}": ${fmt(v.length > 1 ? v : v[0])}`).join(',\n'),
    '  },',
    `  "fps": { "walk": ${WALK_FPS}, "headache": ${HEADACHE_FPS} },`,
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
// Engine geometry (src/engine/metrics.ts, view.ts), in image px, for the effect overlays.
const ENGINE = (() => {
  const k = SCREEN_HEIGHT / H;
  const head = [(EYES[0][0] + EYES[1][0]) / 2, (EYES[0][1] + EYES[1][1]) / 2];
  const r = W * 0.28;
  return {
    k, head, r,
    grab: [ANCHOR[0], Math.max(2 / k, Math.min(H * 0.17, head[1] * 0.5))],
    drops: [[head[0] - r * 1.05, head[1] - r * 0.5], [head[0] + r * 0.95, head[1] - r * 0.7]],
    throb: [head[0] - r * 0.95, head[1] - r],
    zzz: [head[0] + r * 0.7, Math.max(0, head[1] - H * 0.36) + r * 0.5],
    shadow: { w: W * 0.7 * 0.85, h: Math.max(4 / k, W * 0.7 * 0.85 * 0.16) },
  };
})();

const PAGE = { w: 6 * W + 5 * 24 + 2 * 32, h: 0 };

function previewHtml() {
  const M = 32, GAP = 24, k = ENGINE.k;
  const parts = [];
  const put = (cls, x, y, html, style = '') =>
    parts.push(`<div class="${cls}" style="left:${n(x)}px;top:${n(y)}px;${style}">${html}</div>`);
  const pupilDots = (pts, [dx, dy] = [0, 0], opacity = 1) => (pts || [])
    .map(([x, y]) => `<circle cx="${n(x + dx)}" cy="${n(y + dy)}" r="${EYE_RADIUS}" fill="${C.ink}" opacity="${opacity}"/>`).join('');
  const sprite = (p, x, y, scale = 1, { extra = '', look = [0, 0], opacity = 1, mirror = false, lift = 0 } = {}) =>
    put('sprite', x, y - lift * scale, `<img src="${SKIN_FROM_PREVIEW}/${p.name}.svg" alt=""><svg viewBox="0 0 ${W} ${H}">${extra}${pupilDots(p.pupils, look)}</svg>`,
      `width:${n(W * scale)}px;height:${n(H * scale)}px;opacity:${opacity}${mirror ? ';transform:scaleX(-1)' : ''}`);
  const ground = `<line x1="0" x2="${W}" y1="${ANCHOR[1]}" y2="${ANCHOR[1]}" class="g"/>` +
    `<line x1="${ANCHOR[0]}" x2="${ANCHOR[0]}" y1="${ANCHOR[1] - 8}" y2="${ANCHOR[1] + 8}" class="g"/>`;
  const rings = (pts) => (pts || []).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${EYE_RADIUS + EYE_RANGE}" class="r"/>`).join('');
  const shadow = (x, floorY, scale) => {
    const w = ENGINE.shadow.w * scale, h = ENGINE.shadow.h * scale;
    put('shadow', x - w / 2, floorY - h, '', `width:${n(w)}px;height:${n(h)}px`);
  };
  const pose = Object.fromEntries(POSES.map((p) => [p.name, p]));

  let y = 22;
  put('h1', M, y, 'Ponkotsu &middot; Rubber Duck skin');
  put('sub', M, y + 38, `Every pose shares one ${W}&times;${H} canvas. Red line = floor, anchor [${ANCHOR.join(', ')}] (bottom centre of the base). ` +
    `"facing": "right": the engine mirrors it about the anchor to walk left. Pupils are drawn on top here the way the engine draws them ` +
    `(eyes.positions, radius ${EYE_RADIUS}); the dashed ring shows how far they can wander (range ${EYE_RANGE}).`,
    `width:${PAGE.w - 2 * M}px`);
  y += 84;

  put('h2', M, y, 'Poses at full size');
  y += 26;
  const cells = [...POSES.map((p) => [p, false]), [pose.idle, true]];
  cells.forEach(([p, mirror], i) => {
    const x = M + (i % 6) * (W + GAP), top = y + Math.floor(i / 6) * (H + 34);
    put('cell', x, top, '', `width:${W}px;height:${H}px`);
    sprite(p, x, top, 1, { extra: ground + rings(p.pupils), mirror });
    const label = mirror ? 'idle mirrored (walking left)' : `${p.name}.svg${p.pupils ? ' &middot; pupils by engine' : ''}`;
    put('label', x, top + H + 6, label, `width:${W}px`);
  });
  y += 2 * (H + 34) + 8;

  put('h2', M, y, `Real size (${SCREEN_HEIGHT}px tall) on a light and a dark taskbar, with the engine's floor shadow &middot; ` +
    'every pose, idle mirrored, then idle looking left / up / right (full range)');
  y += 26;
  const desk = 104, bar = 32;
  for (const theme of ['light', 'dark']) {
    put(`strip ${theme}`, M, y, `<div class="bar" style="top:${desk}px;height:${bar}px"></div>`,
      `width:${PAGE.w - 2 * M}px;height:${desk + bar}px`);
    const looks = [[-EYE_RANGE, 0], [0, -EYE_RANGE], [EYE_RANGE, 0]];
    const list = [...POSES.map((p) => [p, [0, 0], false]), [pose.idle, [0, 0], true], ...looks.map((look) => [pose.idle, look, false])];
    list.forEach(([p, look, mirror], i) => {
      const ax = M + 14 + i * 94 + ANCHOR[0] * k;
      if (p.name !== 'held') shadow(ax, y + desk, 1);
      sprite(p, ax - ANCHOR[0] * k, y + desk - ANCHOR[1] * k - (p.name === 'held' ? 18 : 0), k, { look, mirror });
    });
    y += desk + bar + 14;
  }
  y += 12;

  // Walk cycle as the engine plays it: the frame list at WALK_FPS plus the engine's step bob
  // (2.2 CSS px per frame). Side-facing skins get no engine sway: all the rocking is in the frames.
  const seq = SEQUENCE.walk.map((name) => pose[name]);
  const samples = 12, sk = 1.25 * k, floorAt = 140;
  put('h2', M, y, `Walk cycle as played (${seq.map((p) => p.name).join(', ')} at ${WALK_FPS} fps with the engine's step bob), ` +
    `${samples} moments of one ${n(seq.length / WALK_FPS)}s cycle, 1.25&times; real size`);
  y += 26;
  put('strip light', M, y, `<div class="bar" style="top:${floorAt}px;height:20px"></div>`, `width:${PAGE.w - 2 * M}px;height:${floorAt + 20}px`);
  for (let i = 0; i < samples; i++) {
    const phase = ((i + 0.5) / samples) * seq.length;
    const p = seq[Math.floor(phase) % seq.length];
    const bob = (2.2 / k) * Math.abs(Math.sin(Math.PI * phase));
    const ax = M + 70 + i * 118;
    shadow(ax, y + floorAt, sk / k);
    sprite(p, ax - ANCHOR[0] * sk, y + floorAt - ANCHOR[1] * sk, sk, { lift: bob });
  }
  y += floorAt + 20 + 22;

  put('h2', M, y, 'Alignment checks (frames overlaid)');
  y += 26;
  const overlays = [
    ['idle + walk-1/2/3', ['idle', 'walk-1', 'walk-2', 'walk-3'], 0.4],
    ['headache-1 + headache-2', ['headache-1', 'headache-2'], 0.5],
    ['idle + blink + talk', ['idle', 'blink', 'talk'], 0.45],
    ['all poses', POSES.map((p) => p.name), 0.16],
  ];
  overlays.forEach(([label, names, opacity], i) => {
    const x = M + i * (W + GAP);
    put('cell', x, y, '', `width:${W}px;height:${H}px`);
    names.forEach((name) => sprite(pose[name], x, y, 1, { opacity }));
    put('sprite', x, y, `<svg viewBox="0 0 ${W} ${H}">${ground}</svg>`, `width:${W}px;height:${H}px`);
    put('label', x, y + H + 6, label, `width:${W}px`);
  });
  {
    const x = M + 4 * (W + GAP), idle = pose.idle;
    const ghosts = Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)])
      .map(([cx, cy]) => pupilDots(idle.pupils, [cx * EYE_RANGE, cy * EYE_RANGE], 0.3)).join('');
    put('cell', x, y, '', `width:${W}px;height:${H}px`);
    put('sprite', x, y, `<img src="${SKIN_FROM_PREVIEW}/idle.svg" alt=""><svg viewBox="0 0 ${W} ${H}">${ghosts}${pupilDots(idle.pupils)}</svg>`,
      `width:${W}px;height:${H}px`);
    put('label', x, y + H + 6, `idle: pupil travel (range ${EYE_RANGE})`, `width:${W}px`);
  }
  {
    // The rounded ends of the base: rocking turns the toy about their centres, so they stay on the floor.
    const x = M + 5 * (W + GAP);
    const ends = [[ROCK.front, 46], [ROCK.back, 38]]
      .map(([[cx, cy], r]) => `<circle cx="${cx}" cy="${cy}" r="${r + LW}" class="r"/><circle cx="${cx}" cy="${cy}" r="2.5" fill="#2E7FC0"/>`).join('');
    put('cell', x, y, '', `width:${W}px;height:${H}px`);
    sprite(pose['walk-2'], x, y, 1, { opacity: 0.5 });
    sprite(pose['walk-3'], x, y, 1, { opacity: 0.5 });
    put('sprite', x, y, `<svg viewBox="0 0 ${W} ${H}">${ground}${ends}</svg>`, `width:${W}px;height:${H}px`);
    put('label', x, y + H + 6, 'walk-2 + walk-3: rocking on the round ends', `width:${W}px`);
  }
  y += H + 34 + 8;

  // Approximate engine effects: sizes from engine.css, positions from view.ts/metrics.ts. The effects
  // layer is not mirrored, so the mirrored cells show where they land when the duck faces left.
  put('h2', M, y, 'Engine effects (approx.) placed from idle\'s eye midpoint, also when mirrored; grab point and cursor when held');
  y += 26 + 44; // the Zzz drift up above the canvas
  {
    const e = ENGINE, s = 1 / k; // CSS px -> image px
    const drop = ([cx, cy], slide = 0, opacity = 1) => {
      const d = 6 * s, yy = cy + slide;
      return `<path d="M${n(cx)} ${n(yy - 0.707 * d)} L${n(cx + 0.354 * d)} ${n(yy - 0.354 * d)} A${n(d / 2)} ${n(d / 2)} 0 1 1 ${n(cx - 0.354 * d)} ${n(yy - 0.354 * d)} Z"` +
        ` fill="#9AD7F5" stroke="#2E7FC0" stroke-width="${n(1.5 * s)}" opacity="${opacity}"/>`;
    };
    const drops = e.drops.map((p) => drop(p) + drop(p, 14 * s * 0.5, 0.45)).join('');
    const throb = [-165, -125, -85].map((a) => {
      const [tx, ty] = e.throb, r0 = 3 * s, r1 = 10 * s, c = Math.cos((a * Math.PI) / 180), sn = Math.sin((a * Math.PI) / 180);
      return `<line x1="${n(tx + r0 * c)}" y1="${n(ty + r0 * sn)}" x2="${n(tx + r1 * c)}" y2="${n(ty + r1 * sn)}" stroke="#E5533D" stroke-width="${n(2.5 * s)}" stroke-linecap="round"/>`;
    }).join('');
    const zzz = [0.15, 0.45, 0.75].map((p, i) =>
      `<text class="z" transform="translate(${n(e.zzz[0] + (p * 12 + i) * s)} ${n(e.zzz[1] - p * 24 * s)}) scale(${n(0.6 + 0.6 * p)})">z</text>`).join('');
    const [gx, gy] = e.grab;
    const cursor = `<path d="M0 0 L0 36 L9 28 L15 41 L21 38 L15 26 L27 26 Z" transform="translate(${n(gx)} ${n(gy)})"` +
      ' fill="#fff" stroke="#000" stroke-width="2.5" stroke-linejoin="round"/>';
    const fx = [
      ['headache-1', false, drops + throb, 'headache: sweat + pain lines'],
      ['headache-1', true, drops + throb, 'headache, mirrored'],
      ['sleep', false, zzz, 'sleep: Zzz'],
      ['sleep', true, zzz, 'sleep, mirrored'],
      ['held', false, `<circle cx="${gx}" cy="${gy}" r="5" fill="none" stroke="#E0533D" stroke-width="2"/>${cursor}`, `held: hangs from the grab point [${n(gx)}, ${n(gy)}]`],
      ['confused', true, '', 'confused, mirrored (pupils by engine)'],
    ];
    fx.forEach(([name, mirror, marks, label], i) => {
      const x = M + i * (W + GAP);
      put('cell', x, y, '', `width:${W}px;height:${H}px`);
      sprite(pose[name], x, y, 1, { mirror, extra: ground });
      put('sprite', x, y, `<svg viewBox="0 0 ${W} ${H}">${marks}</svg>`, `width:${W}px;height:${H}px`);
      put('label', x, y + H + 6, label, `width:${W}px`);
    });
  }
  y += H + 34 + M - 8;
  PAGE.h = Math.ceil(y);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ponkotsu - Rubber Duck skin preview</title>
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
  .shadow { border-radius: 50%; background: radial-gradient(closest-side, rgba(40, 25, 0, 0.3), rgba(40, 25, 0, 0)); }
  .g { stroke: #E0533D; stroke-width: 1; }
  .r { fill: none; stroke: #2E7FC0; stroke-width: 1; stroke-dasharray: 2 2; }
  .z { font: 800 ${n(14 / ENGINE.k)}px/1 "Segoe UI", system-ui, sans-serif; fill: #5B74B8; stroke: #fff; stroke-width: 6px; paint-order: stroke; }
  .strip { border-radius: 10px; overflow: hidden; }
  .strip .bar { position: absolute; left: 0; right: 0; }
  .strip.light { background: linear-gradient(#DCE9F5, #C6DBEF); }
  .strip.light .bar { background: #EEF0F3; box-shadow: inset 0 1px #D2D7DE; }
  .strip.dark { background: linear-gradient(#2E3D52, #1D2938); }
  .strip.dark .bar { background: #1C1C1C; box-shadow: inset 0 1px #3A3A3A; }
</style>
</head>
<body>
${parts.join('\n')}
</body>
</html>
`;
}

// ---------------------------------------------------------------- render (headless Edge/Chrome)
// A profile folder of our own (other skins may be rendering at the same time); removed afterwards.
const BROWSER = process.env.BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
function screenshot(html, png, width, height) {
  const profile = join(tmpdir(), `ponkotsu-render-${SKIN_ID}`);
  if (existsSync(png)) rmSync(png);
  try {
    execFileSync(BROWSER, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
      `--user-data-dir=${profile}`, `--screenshot=${png}`, `--window-size=${width},${height}`, pathToFileURL(html).href,
    ], { encoding: 'utf8', timeout: 120000, stdio: 'pipe' });
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  if (!existsSync(png)) throw new Error(`could not render ${png}`);
  console.log('wrote', png);
}

// ---------------------------------------------------------------- main
const write = (file, text) => { writeFileSync(file, text); console.log('wrote', file); };
mkdirSync(SKIN_DIR, { recursive: true });
for (const p of POSES) {
  write(join(SKIN_DIR, `${p.name}.svg`), svgDoc(`Ponkotsu - Rubber Duck skin - ${p.name}: ${p.note}`, p.draw()));
}
write(join(SKIN_DIR, 'skin.json'), withVoice(skinJson(), HERE)); // + character, personality, lines, chats from voice.json
write(join(HERE, 'preview.html'), previewHtml());
if (process.argv.includes('--render')) screenshot(join(HERE, 'preview.html'), join(HERE, 'preview.png'), PAGE.w, PAGE.h);
