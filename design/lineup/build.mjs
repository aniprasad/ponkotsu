#!/usr/bin/env node
/*
 * Ponkotsu - README lineup of the bundled skins: docs/images/skins-lineup.png
 *
 *   node design/lineup/build.mjs           every skin in SKINS must be in skins/
 *   node design/lineup/build.mjs --draft   a skin that isn't there yet becomes a placeholder
 *
 * Built from the skins' own files (not screenshots). Each skin is shown at its real
 * on-screen size (skin.json "height") standing on a taskbar. The skins are split into
 * rows of at most MAX_PER_ROW, as even as possible (17 make a row of 9 and a row of 8,
 * the shorter one centred), all at the same spacing. Each row is a pair of strips: idle
 * on top, its first headache frame below, names on the taskbars. The parts the engine
 * draws itself are added the way src/engine/view.ts draws them: pupils at
 * eyes.positions and the floor shadow. Animated effects (sweat, throb lines, Zzz,
 * bubbles) are left out.
 *
 * A skin in SKINS without skins/<id>/skin.json stops the build before anything is
 * written, so no character silently drops out of the README. --draft draws a dashed
 * placeholder in its place instead, to check the layout before every skin is in.
 * Don't ship a draft.
 *
 * Writes design/lineup/lineup.html (open it in a browser to tweak the layout) and
 * screenshots it at 2x device scale with headless Edge (or Chrome via BROWSER=<path>),
 * using a throwaway browser profile. No dependencies.
 */
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, relative, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const HTML_FILE = join(HERE, 'lineup.html');
const PNG_FILE = join(ROOT, 'docs', 'images', 'skins-lineup.png');

// The original six first, then the eleven that came later, in the README's order.
const SKINS = [
  'ice-pack', 'fluff', 'pixel', 'mallard', 'rubber-duck', 'capybara',
  'tree-frog', 'night-owl', 'shy-hedgehog', 'penguin', 'peacock', 'baby-elephant',
  'cat', 'corgi-pup', 'axolotl', 'red-panda', 'gel-blob',
];
// The strips of each row of characters, top to bottom.
// eyesClosed: the engine squashes its own pupils during a headache (duck.ts look()).
const STRIPS = [
  { state: 'idle', label: 'Idle', eyesClosed: false },
  { state: 'headache', label: 'Headache', eyesClosed: true },
];

// Engine defaults (src/skins/manifest.ts DEFAULTS).
const DEFAULTS = { height: 96, eyeColor: '#222', eyeRadius: 6 };

// Layout in CSS px; the PNG is DEVICE_SCALE times larger.
const DEVICE_SCALE = 2;
const WIDTH = 1200;
const MAX_PER_ROW = 9; // characters on one taskbar (9 are ~133 px apart)
const DESK = 132; // wallpaper above the floor (the taskbar's top edge)
const BAR = 48; // taskbar height, as on Windows 11
const GAP = 16; // between a row's idle and headache strips
const ROW_GAP = 32; // between one row's strips and the next row's
const ROW_HEIGHT = STRIPS.length * (DESK + BAR) + (STRIPS.length - 1) * GAP;

const n = (v) => String(Math.round(v * 100) / 100);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// Duck positions land on whole device pixels so pixel-art skins stay crisp.
const snap = (v) => Math.round(v * DEVICE_SCALE) / DEVICE_SCALE;

// ---------------------------------------------------------------- skins
function imageSize(file) {
  const ext = extname(file).toLowerCase();
  if (ext === '.svg') {
    const root = readFileSync(file, 'utf8').match(/<svg\b[^>]*>/);
    const attr = (a) => parseFloat((root?.[0].match(new RegExp(`\\s${a}="([^"]+)"`)) || [])[1]);
    const size = { width: attr('width'), height: attr('height') };
    if (size.width > 0 && size.height > 0) return size;
    throw new Error(`${file}: the <svg> needs width and height attributes`);
  }
  const bytes = readFileSync(file);
  if (ext === '.png') return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (ext === '.gif') return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  throw new Error(`${file}: this script reads SVG, PNG and GIF sizes only`);
}

function loadSkin(id) {
  const dir = join(ROOT, 'skins', id);
  const manifest = JSON.parse(readFileSync(join(dir, 'skin.json'), 'utf8').replace(/^\uFEFF/, ''));
  const frames = (state) => (manifest.states?.[state] === undefined ? null : [].concat(manifest.states[state]));
  const idle = frames('idle');
  if (!idle) throw new Error(`${id}: skin.json has no states.idle`);

  // As in src/skins/loader.ts: the first idle image sets the canvas, "height" the scale.
  const canvas = imageSize(join(dir, idle[0]));
  const scale = (manifest.height ?? DEFAULTS.height) / canvas.height;
  const anchor = manifest.anchor ?? [canvas.width / 2, canvas.height];
  const eyes = manifest.eyes && {
    color: manifest.eyes.color ?? DEFAULTS.eyeColor,
    radius: manifest.eyes.radius ?? DEFAULTS.eyeRadius,
    positions: manifest.eyes.positions ?? {},
  };
  return {
    id,
    name: manifest.name?.trim() || id,
    canvas,
    scale,
    anchor,
    eyes,
    // What the engine shows for a state: its own first frame and pupils, or idle's (resolveState).
    resolve(state) {
      const shown = frames(state) ? state : 'idle';
      const file = frames(shown)[0];
      const size = imageSize(join(dir, file));
      if (size.width !== canvas.width || size.height !== canvas.height) {
        console.warn(`${id}/${file} is ${size.width}x${size.height}, idle is ${canvas.width}x${canvas.height}`);
      }
      return { src: relative(HERE, join(dir, file)).split(sep).map(encodeURIComponent).join('/'), pupils: eyes?.positions[shown] ?? null };
    },
  };
}

// --draft only: what stands in for a skin that isn't in skins/ yet.
function placeholder(id) {
  const name = id.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  return { id, name, missing: true };
}

// ---------------------------------------------------------------- page
function duck(skin, strip, centreX) {
  if (skin.missing) {
    const size = DEFAULTS.height;
    const box = `left:${n(snap(centreX - size / 2))}px;top:${n(DESK - size)}px;width:${size}px;height:${size}px`;
    return { shadow: '', sprite: `<div class="missing" style="${box}">?</div>` };
  }
  const { src, pupils } = skin.resolve(strip.state);
  const { scale, canvas: c, anchor: [ax, ay] } = skin;
  const w = c.width * scale, h = c.height * scale;
  const left = snap(centreX - ax * scale), top = snap(DESK - ay * scale);
  const footX = left + ax * scale;

  // view.ts renderShadow(): metrics.body = 70% of the canvas width; the shadow's bottom edge is the floor.
  const sw = w * 0.7 * 0.85, sh = Math.max(4, sw * 0.16);
  const shadow = `<div class="shadow" style="left:${n(footX - sw / 2)}px;top:${n(DESK - sh)}px;width:${n(sw)}px;height:${n(sh)}px"></div>`;

  // view.ts renderEyes(): round pupils of eyes.radius at each position (squashed while the eyes are shut).
  const r = skin.eyes?.radius, ry = strip.eyesClosed ? r * 0.18 : r;
  const eyes = pupils
    ? `<svg viewBox="0 0 ${c.width} ${c.height}" fill="${esc(skin.eyes.color)}">` +
      pupils.map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${n(ry)}"/>`).join('') + '</svg>'
    : '';
  const sprite = `<div class="duck" style="left:${n(left)}px;top:${n(top)}px;width:${n(w)}px;height:${n(h)}px">` +
    `<img src="${src}" alt="">${eyes}</div>`;
  return { shadow, sprite };
}

// Rows as even as possible, longest first: 17 skins make 9 + 8 (19 would make 7 + 6 + 6).
function splitRows(skins) {
  const count = Math.ceil(skins.length / MAX_PER_ROW);
  const rows = [];
  for (let r = 0, start = 0; r < count; r++) {
    const size = Math.ceil((skins.length - start) / (count - r));
    rows.push(skins.slice(start, start + size));
    start += size;
  }
  return rows;
}

function lineupHtml(skins) {
  const rows = splitRows(skins);
  const pitch = WIDTH / rows[0].length; // the same spacing in every row; shorter rows are centred
  const strips = rows.flatMap((row, r) => {
    const columnX = (i) => Math.round((WIDTH - row.length * pitch) / 2 + (i + 0.5) * pitch);
    return STRIPS.map((strip, s) => {
      const parts = row.map((skin, i) => duck(skin, strip, columnX(i)));
      const names = row.map((skin, i) =>
        `<div class="name${skin.missing ? ' to-come' : ''}" style="left:${columnX(i)}px">${esc(skin.name)}</div>`);
      return [
        `<section class="strip" style="top:${r * (ROW_HEIGHT + ROW_GAP) + s * (DESK + BAR + GAP)}px" aria-label="${strip.label}">`,
        `  <div class="label">${strip.label}</div>`,
        ...parts.filter((p) => p.shadow).map((p) => '  ' + p.shadow),
        ...parts.map((p) => '  ' + p.sprite),
        `  <div class="taskbar">`,
        ...names.map((name) => '    ' + name),
        '  </div>',
        '</section>',
      ].join('\n');
    });
  });
  const height = rows.length * ROW_HEIGHT + (rows.length - 1) * ROW_GAP;
  // --draft only: the placeholder for a skin that isn't in skins/ yet.
  const placeholderCss = skins.some((skin) => skin.missing)
    ? `
  .missing {
    position: absolute; box-sizing: border-box; border: 2px dashed rgba(255, 255, 255, .8); border-radius: 18px;
    color: rgba(255, 255, 255, .9); font: 700 44px/92px "Segoe UI", system-ui, sans-serif; text-align: center;
  }
  .name.to-come { font-style: italic; opacity: .75; }`
    : '';

  return { height, html: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ponkotsu - bundled skins</title>
<!-- Generated by build.mjs; "node design/lineup/build.mjs" refreshes docs/images/skins-lineup.png. -->
<style>
  html, body { margin: 0; background: transparent; }
  body { position: relative; width: ${WIDTH}px; height: ${height}px; overflow: hidden; font-family: "Segoe UI", system-ui, sans-serif; }
  .strip {
    position: absolute; left: 0; width: ${WIDTH}px; height: ${DESK + BAR}px; overflow: hidden; border-radius: 16px;
    background:
      radial-gradient(90% 140% at 12% -20%, rgba(255, 255, 255, .28), rgba(255, 255, 255, 0) 60%),
      radial-gradient(70% 120% at 92% 120%, rgba(255, 196, 214, .32), rgba(255, 196, 214, 0) 60%),
      linear-gradient(180deg, #ABA4EC 0%, #8F87D9 100%);
  }
  .label {
    position: absolute; left: 14px; top: 12px; padding: 5px 10px; border-radius: 999px;
    background: rgba(28, 22, 64, .30); color: #fff; font: 700 12px/1.2 "Segoe UI", system-ui, sans-serif;
    letter-spacing: .09em; text-transform: uppercase;
  }
  .shadow { position: absolute; border-radius: 50%; background: radial-gradient(closest-side, rgba(40, 25, 0, .3), rgba(40, 25, 0, 0)); }
  .duck { position: absolute; }
  .duck img, .duck svg { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
  /* A dark "mica" taskbar tinted by the wallpaper: dark on GitHub's light theme, yet distinct from its dark page. */
  .taskbar {
    position: absolute; left: 0; right: 0; bottom: 0; height: ${BAR}px;
    background: #2C2A3A; box-shadow: inset 0 1px rgba(255, 255, 255, .12);
  }
  .name {
    position: absolute; top: 0; line-height: ${BAR}px; transform: translateX(-50%); white-space: nowrap;
    color: #F6F5FA; font-size: 15px; font-weight: 600;
  }${placeholderCss}
</style>
</head>
<body>
${strips.join('\n')}
</body>
</html>
` };
}

// ---------------------------------------------------------------- render
function screenshot(html, png, height) {
  const browser = process.env.BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const profile = mkdtempSync(join(tmpdir(), 'ponkotsu-lineup-'));
  try {
    if (existsSync(png)) rmSync(png);
    execFileSync(browser, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
      `--force-device-scale-factor=${DEVICE_SCALE}`, '--default-background-color=00000000',
      `--user-data-dir=${profile}`, `--window-size=${WIDTH},${height}`, `--screenshot=${png}`, pathToFileURL(html).href,
    ], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    if (existsSync(profile)) console.warn(`could not delete the browser profile ${profile}`);
  }
  if (!existsSync(png)) throw new Error(`no screenshot was written to ${png}`);
  const bytes = readFileSync(png);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), size: bytes.length };
}

// ---------------------------------------------------------------- main
const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--draft');
if (unknown.length > 0) {
  console.error(`Unknown option: ${unknown.join(' ')}. The only option is --draft.`);
  process.exit(2);
}
const draft = args.includes('--draft');

const missing = SKINS.filter((id) => !existsSync(join(ROOT, 'skins', id, 'skin.json')));
if (missing.length > 0 && !draft) {
  console.error(`MISSING: ${missing.map((id) => `skins/${id}/skin.json`).join(', ')}`);
  console.error('Every skin in SKINS must be in skins/, so none silently drops out of the README. Nothing was written.');
  console.error('To check the layout anyway, run with --draft: it draws a placeholder instead.');
  process.exit(1);
}
if (missing.length > 0) {
  console.warn(`DRAFT: ${missing.join(', ')} ${missing.length > 1 ? "aren't" : "isn't"} in skins/ yet, so a placeholder stands in.`);
  console.warn("Don't ship this image: rerun without --draft once every skin is in.");
}

const skins = SKINS.map((id) => (missing.includes(id) ? placeholder(id) : loadSkin(id)));
const { html, height } = lineupHtml(skins);
writeFileSync(HTML_FILE, html);
console.log('wrote', relative(ROOT, HTML_FILE));
mkdirSync(dirname(PNG_FILE), { recursive: true });
const shot = screenshot(HTML_FILE, PNG_FILE, height);
console.log(
  `wrote ${relative(ROOT, PNG_FILE)} (${shot.width}x${shot.height} px, ${Math.round(shot.size / 1024)} KB)` +
    (missing.length > 0 ? ', a DRAFT with placeholders' : ''),
);
