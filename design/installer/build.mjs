#!/usr/bin/env node
/*
 * Ponkotsu - the pictures in the Windows installers: src-tauri/installer/*.bmp
 *
 *   node design/installer/build.mjs                 writes the four pictures
 *   node design/installer/build.mjs --preview DIR   also writes PNG copies of them, and mock-ups of
 *                                                   the installer pages they're on, in DIR
 *
 * src-tauri/tauri.conf.json (bundle > windows) points the installers at them:
 *
 *   nsis-sidebar.bmp  164x314  nsis > sidebarImage     left of the setup's Welcome and Finish pages
 *   nsis-header.bmp   150x57   nsis > headerImage      left end of the white header of the other
 *                                                       pages (the uninstaller's too), title beside it
 *   wix-dialog.bmp    493x312  wix > dialogImagePath   the MSI's Welcome and Finish dialogs: their
 *                                                       text covers all but the left 164 px
 *   wix-banner.bmp    493x58   wix > bannerPath        the top of the MSI's other dialogs: their
 *                                                       title and description are on the left
 *
 * The sidebar is a little desktop on the README lineup's wallpaper: Night Owl naps on a window,
 * Tree Frog hops up to join it, and Ice Pack and Capybara watch from the taskbar. The MSI's
 * dialog picture is the same scene with white beside it; the header and the banner are
 * characters on white. No text: the installers show the name themselves.
 *
 * Built from the skins' own files and drawn the way the app draws them (src/engine/view.ts):
 * pupils at eyes.positions, looking at what's going on, and the floor shadow. Characters are
 * drawn at ZOOM of their size on screen, big enough to stay crisp. Before anything is written,
 * the build checks that the pictures are white where the installers put their text.
 *
 * Writes design/installer/installer.html (open it in a browser to tweak the layout), takes one
 * screenshot of it with headless Edge (or Chrome via BROWSER=<path>), using a throwaway browser
 * profile, and cuts the pictures out of it as 24-bit uncompressed BMPs, which NSIS and WiX both
 * read. No dependencies.
 */
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { decodePng, encodePng } from '../demo/png.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const HTML_FILE = join(HERE, 'installer.html');
const OUT_DIR = join(ROOT, 'src-tauri', 'installer');

// Engine defaults (src/skins/manifest.ts DEFAULTS).
const DEFAULTS = { height: 96, eyeColor: '#222', eyeRadius: 6, eyeRange: 4 };
// How far a character's pupils move to watch something, as a share of eyes.range (src/engine/tuning.ts).
const WATCH_LOOK = 0.9;

// Characters are drawn at this share of their size on screen (skin.json "height").
const ZOOM = { scene: 0.75, strip: 0.6 };
const BAR = 24; // the scene's taskbar

// x ranges (from, to) that must stay white: where the installers put their text. WixUI's Welcome
// and Finish dialogs write theirs from x 135 installer units; on the others, the description box
// ends at 25 + 280 units (a unit is 4/3 px). A few have wider boxes, but short text.
const PICTURES = [
  { name: 'nsis-sidebar', width: 164, height: 314, draw: () => desktop(314), background: 'wallpaper' },
  { name: 'nsis-header', width: 150, height: 57, draw: header, white: [142, 150] }, // blends into the header
  { name: 'wix-banner', width: 493, height: 58, draw: banner, white: [0, 412] },
  { name: 'wix-dialog', width: 493, height: 312, draw: dialog, white: [164, 493] },
];

const PAGE_WIDTH = 520;
const GAP = 20; // between the pictures on the page

const n = (v) => String(Math.round(v * 100) / 100);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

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

const skins = new Map();
function skin(id) {
  if (!skins.has(id)) skins.set(id, loadSkin(id));

  return skins.get(id);
}

function loadSkin(id) {
  const dir = join(ROOT, 'skins', id);

  if (!existsSync(join(dir, 'skin.json'))) throw new Error(`skins/${id}/skin.json is missing`);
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
    range: manifest.eyes.range ?? DEFAULTS.eyeRange,
    positions: manifest.eyes.positions ?? {},
  };
  // metrics.ts measure(): the head is between idle's pupils, else above the feet.
  const centres = eyes?.positions.idle ?? [];
  const head = centres.length > 0
    ? [0, 1].map((k) => centres.reduce((sum, p) => sum + p[k], 0) / centres.length)
    : [anchor[0], canvas.height * 0.42];

  return {
    id,
    canvas,
    scale,
    anchor,
    eyes,
    head,
    shadow: manifest.shadow ?? true,
    // What the engine shows for a state: its own first frame and pupils, or idle's (resolveState).
    resolve(state) {
      const shown = frames(state) ? state : 'idle';
      const file = frames(shown)[0];

      return { src: relative(HERE, join(dir, file)).split(sep).map(encodeURIComponent).join('/'), pupils: eyes?.positions[shown] ?? null };
    },
  };
}

// ---------------------------------------------------------------- scenes
/**
 * Characters with their feet at (x, y), drawn at `zoom` of their size on screen. `watch`: the
 * index of the one it looks at, `lookAt`: a point it looks at, `shadow: false`: no floor shadow.
 */
function characters(cast, zoom) {
  const placed = cast.map((c) => {
    const s = skin(c.id);
    const scale = s.scale * zoom;
    // Whole pixels, so the art lands on the pixel grid the same way every time.
    const left = Math.round(c.x - s.anchor[0] * scale);
    const top = Math.round(c.y - s.anchor[1] * scale);

    return { ...c, skin: s, scale, left, top, head: [left + s.head[0] * scale, top + s.head[1] * scale] };
  });
  const shadows = [];
  const sprites = [];

  for (const p of placed) {
    const { skin: s, scale, left, top } = p;
    const w = s.canvas.width * scale, h = s.canvas.height * scale;
    const footX = left + s.anchor[0] * scale;

    if (s.shadow && p.shadow !== false) {
      // view.ts renderShadow(): 85% of the body (70% of the canvas width, metrics.ts's estimate), its bottom edge on the floor.
      const sw = w * 0.7 * 0.85, sh = Math.max(4, sw * 0.16);

      shadows.push(`<div class="shadow" style="left:${n(footX - sw / 2)}px;top:${n(p.y - sh)}px;width:${n(sw)}px;height:${n(sh)}px"></div>`);
    }
    const { src, pupils } = s.resolve(p.state);
    // duck.ts lookVector(): towards the target's head, eyes.range * watchLook image px (vertically 70% of that).
    const target = p.watch !== undefined ? placed[p.watch].head : p.lookAt;
    let look = [0, 0];

    if (target && s.eyes) {
      const dx = target[0] - p.head[0], dy = target[1] - p.head[1];
      const reach = (WATCH_LOOK * s.eyes.range) / (Math.hypot(dx, dy) || 1);

      look = [dx * reach, dy * reach * 0.7];
    }
    // view.ts renderEyes(): round pupils of eyes.radius at each position, moved by the look.
    const eyes = pupils
      ? `<svg viewBox="0 0 ${s.canvas.width} ${s.canvas.height}" fill="${esc(s.eyes.color)}">` +
        pupils.map(([x, y]) => `<circle cx="${n(x + look[0])}" cy="${n(y + look[1])}" r="${s.eyes.radius}"/>`).join('') + '</svg>'
      : '';

    sprites.push(`<div class="duck" style="left:${left}px;top:${top}px;width:${n(w)}px;height:${n(h)}px"><img src="${src}" alt="">${eyes}</div>`);
  }

  return [...shadows, ...sprites];
}

// The sidebar's desktop, 164 px wide and `height` tall, built up from the taskbar.
function desktop(height) {
  const floor = height - BAR; // the taskbar's top edge
  const ledge = floor - 164; // the window's top edge

  return [
    plainWindow({ left: 10, top: ledge, width: 102, height: 88 }),
    `<div class="taskbar" style="height:${BAR}px"></div>`,
    ...characters([
      { id: 'night-owl', state: 'sleep', x: 50, y: ledge }, // napping on the window
      // Hopping up to the window, in the pose the engine shows in the air. Its shadow would be under Capybara.
      { id: 'tree-frog', state: 'held', x: 130, y: floor - 104, shadow: false },
      { id: 'ice-pack', state: 'idle', x: 40, y: floor, watch: 1 },
      { id: 'capybara', state: 'idle', x: 118, y: floor, watch: 1 },
    ], ZOOM.scene),
  ];
}

// A plain app window, the demo's (design/demo/stage/desktop.html) at 0.6 of its size.
function plainWindow({ left, top, width, height }) {
  return [
    `<div class="window" style="left:${left}px;top:${top}px;width:${width}px;height:${height}px">`,
    '  <div class="titlebar"><i class="dot"></i><i class="bar"></i><span class="caption"><i class="min"></i><i class="max"></i><i class="close"></i></span></div>',
    '  <i class="line head" style="top:26px;width:46px"></i>',
    '  <i class="line" style="top:38px;width:70px"></i>',
    '  <i class="line" style="top:46px;width:62px"></i>',
    '  <i class="line" style="top:54px;width:66px"></i>',
    '  <i class="card" style="top:64px;width:40px;height:14px"></i>',
    '</div>',
  ].join('\n');
}

// The other pages' header: Ice Pack and Tree Frog looking at each other.
function header() {
  return characters([
    { id: 'ice-pack', state: 'idle', x: 42, y: 54, watch: 1 },
    { id: 'tree-frog', state: 'idle', x: 94, y: 54, watch: 0 },
  ], ZOOM.strip);
}

// The MSI's banner: Ice Pack at the right end, glancing at the dialog's title.
function banner() {
  return characters([{ id: 'ice-pack', state: 'idle', x: 452, y: 55, lookAt: [150, 20] }], ZOOM.strip);
}

// The MSI's Welcome and Finish dialogs: the sidebar's desktop, with white for their text.
function dialog() {
  return [`<div class="scene wallpaper" style="width:164px;height:312px">`, ...indent(desktop(312)), '</div>'];
}

const indent = (blocks) => blocks.flatMap((block) => block.split('\n')).map((line) => '  ' + line);

// ---------------------------------------------------------------- page
function pageHtml() {
  let y = 0;
  const boards = PICTURES.map((picture) => {
    picture.top = y;
    y += picture.height + GAP;

    return [
      `<section class="board ${picture.background ?? ''}" id="${picture.name}" style="top:${picture.top}px;width:${picture.width}px;height:${picture.height}px">`,
      ...indent(picture.draw()),
      '</section>',
    ].join('\n');
  });
  const height = y - GAP;

  return { height, html: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ponkotsu - installer pictures</title>
<!-- Generated by build.mjs; "node design/installer/build.mjs" refreshes src-tauri/installer/*.bmp. -->
<style>
  html, body { margin: 0; background: #E4E2EE; }
  body { position: relative; width: ${PAGE_WIDTH}px; height: ${height}px; overflow: hidden; }
  .board, .scene { position: absolute; left: 0; overflow: hidden; background: #fff; }
  .scene { top: 0; }
  /* The README lineup's wallpaper (design/lineup/build.mjs). */
  .wallpaper {
    background:
      radial-gradient(90% 140% at 12% -20%, rgba(255, 255, 255, .28), rgba(255, 255, 255, 0) 60%),
      radial-gradient(70% 120% at 92% 120%, rgba(255, 196, 214, .32), rgba(255, 196, 214, 0) 60%),
      linear-gradient(180deg, #ABA4EC 0%, #8F87D9 100%);
  }
  .taskbar {
    position: absolute; left: 0; right: 0; bottom: 0;
    background: #2C2A3A; box-shadow: inset 0 1px rgba(255, 255, 255, .12);
  }
  .window {
    position: absolute; box-sizing: border-box; overflow: hidden;
    border: 1px solid rgba(40, 30, 90, .22); border-radius: 5px; background: #FBFBFE;
    box-shadow: 0 6px 17px rgba(30, 20, 80, .26), 0 1px 4px rgba(30, 20, 80, .14);
  }
  .window i { position: absolute; display: block; }
  .window .titlebar { position: absolute; left: 0; right: 0; top: 0; height: 18px; background: #EFEEF7; }
  .window .dot { left: 7px; top: 5px; width: 7px; height: 7px; border-radius: 2.5px; background: #8F87D9; }
  .window .bar { left: 19px; top: 7px; width: 18px; height: 4px; border-radius: 2px; background: #D9D6EA; }
  .window .caption { position: absolute; top: 0; right: 0; width: 60px; height: 18px; }
  .window .caption i { position: relative; float: left; width: 20px; height: 18px; }
  .window .caption i::before, .window .caption i::after { content: ""; position: absolute; box-sizing: border-box; }
  .window .min::before { left: 7px; top: 9px; width: 6px; height: 1px; background: #5B5872; }
  .window .max::before { left: 7px; top: 6px; width: 6px; height: 6px; border: 1px solid #5B5872; border-radius: 1px; }
  .window .close::before, .window .close::after { left: 6px; top: 8.5px; width: 8px; height: 1px; background: #5B5872; }
  .window .close::before { transform: rotate(45deg); }
  .window .close::after { transform: rotate(-45deg); }
  .window .line { left: 10px; height: 4px; border-radius: 2px; background: #E6E4F1; }
  .window .line.head { height: 6px; border-radius: 3px; background: #D3CFE8; }
  .window .card { left: 10px; border-radius: 4px; background: #EEEAFB; }
  .shadow { position: absolute; border-radius: 50%; background: radial-gradient(closest-side, rgba(40, 25, 0, .3), rgba(40, 25, 0, 0)); }
  .duck { position: absolute; }
  .duck img, .duck svg { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
</style>
</head>
<body>
${boards.join('\n')}
</body>
</html>
` };
}

// ---------------------------------------------------------------- render
/** Screenshots `html` at width x height CSS px, one image px each, and decodes it. */
function screenshot(html, width, height) {
  const browser = process.env.BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const temp = mkdtempSync(join(tmpdir(), 'ponkotsu-installer-'));
  const png = join(temp, 'shot.png');

  try {
    // With sync on, Edge now and then (about one launch in eight in testing) hangs on its way out
    // after writing the screenshot. If it hangs anyway, it's stopped and the screenshot is used.
    const run = spawnSync(browser, [
      '--headless=new', '--disable-gpu', '--disable-sync', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
      '--force-device-scale-factor=1', `--user-data-dir=${join(temp, 'profile')}`,
      `--window-size=${width},${height}`, `--screenshot=${png}`, pathToFileURL(html).href,
    ], { stdio: 'ignore', timeout: 60000 });

    if (run.error && !(run.error.code === 'ETIMEDOUT' && existsSync(png))) throw run.error;
    if (run.error) console.warn('the browser hung after taking its screenshot, so it was stopped');
    if (!existsSync(png)) throw new Error(`no screenshot of ${html} was written`);
    const shot = decodePng(readFileSync(png));

    if (shot.width !== width || shot.height !== height) {
      throw new Error(`the screenshot is ${shot.width}x${shot.height} px, not ${width}x${height}`);
    }

    return shot;
  } finally {
    // Edge's crash handler can outlive the browser for a while and keep files in the profile open.
    try {
      rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch {
      console.warn(`could not delete the browser profile ${temp}`);
    }
  }
}

function crop(image, left, top, width, height) {
  const data = new Uint8Array(width * height * 4);

  for (let y = 0; y < height; y++) {
    const from = ((top + y) * image.width + left) * 4;

    data.set(image.data.subarray(from, from + width * 4), y * width * 4);
  }

  return { width, height, data };
}

/** What's wrong with a picture: pixels that aren't opaque, or aren't white where they must be. */
function problems(picture, image) {
  const found = [];
  let clear = 0;

  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] !== 255) clear++;
  if (clear > 0) found.push(`${clear} pixels aren't opaque`);
  if (picture.white) {
    const [from, to] = picture.white;
    let count = 0;
    let first = null;

    for (let y = 0; y < image.height; y++) {
      for (let x = from; x < to; x++) {
        const p = (y * image.width + x) * 4;

        if (image.data[p] !== 255 || image.data[p + 1] !== 255 || image.data[p + 2] !== 255) {
          count++;
          first ??= `${x},${y}`;
        }
      }
    }
    if (count > 0) found.push(`${count} pixels at x ${from}-${to - 1} aren't white (the first at ${first}), where the installer puts its text`);
  }

  return found;
}

/** A 24-bit uncompressed BMP (BITMAPINFOHEADER, bottom-up rows padded to 4 bytes) of opaque RGBA pixels. */
function encodeBmp({ width, height, data }) {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const offset = 14 + 40;
  const bmp = Buffer.alloc(offset + stride * height);

  bmp.write('BM', 0, 'latin1');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(offset, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(0, 30);
  bmp.writeUInt32LE(stride * height, 34);
  bmp.writeInt32LE(3780, 38); // 96 dpi
  bmp.writeInt32LE(3780, 42);
  for (let y = 0; y < height; y++) {
    const row = offset + (height - 1 - y) * stride;

    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;

      bmp[row + x * 3] = data[p + 2];
      bmp[row + x * 3 + 1] = data[p + 1];
      bmp[row + x * 3 + 2] = data[p];
    }
  }

  return bmp;
}

// ---------------------------------------------------------------- preview
// Rough mock-ups of the installer pages at 100% scaling: placeholder bars for their text and buttons.
const MOCKUPS = [
  {
    name: 'mock-nsis-welcome', width: 497, height: 360, html: [
      '<i class="white" style="left:164px;top:0;width:333px;height:314px"></i>',
      '<img src="nsis-sidebar.png" style="left:0;top:0;width:164px;height:314px" alt="">',
      ...bars('t', 180, [18, 38], [250, 140]),
      ...bars('l', 180, [80, 94, 108, 136, 150, 178], [292, 284, 168, 288, 204, 240]),
      '<i class="etched" style="top:314px"></i>',
      '<i class="btn default" style="left:322px;top:327px"></i>',
      '<i class="btn" style="left:409px;top:327px"></i>',
    ],
  },
  {
    name: 'mock-msi-welcome', width: 493, height: 360, html: [
      '<img src="wix-dialog.png" style="left:0;top:0;width:493px;height:312px" alt="">',
      ...bars('t', 180, [30, 51], [262, 112]),
      ...bars('l', 180, [108, 122, 136], [282, 268, 150]),
      '<i class="etched" style="top:312px"></i>',
      '<i class="btn off" style="left:240px;top:324px"></i>',
      '<i class="btn default" style="left:315px;top:324px"></i>',
      '<i class="btn" style="left:405px;top:324px"></i>',
    ],
  },
  {
    name: 'mock-nsis-page', width: 497, height: 190, html: [
      '<i class="white" style="left:0;top:0;width:497px;height:57px"></i>',
      '<img src="nsis-header.png" style="left:0;top:0;width:150px;height:57px" alt="">',
      '<i class="t small" style="left:160px;top:13px;width:124px"></i>',
      '<i class="l dark" style="left:172px;top:32px;width:236px"></i>',
      '<i class="etched" style="top:57px"></i>',
      ...bars('l', 24, [78, 92], [330, 252]),
      '<i class="field" style="left:24px;top:124px;width:356px"></i>',
      '<i class="btn" style="left:392px;top:123px"></i>',
    ],
  },
  {
    name: 'mock-msi-page', width: 493, height: 190, html: [
      '<img src="wix-banner.png" style="left:0;top:0;width:493px;height:58px" alt="">',
      '<i class="t small" style="left:20px;top:9px;width:132px"></i>',
      // The install dialogs' description box ends at x 407.
      '<i class="l dark" style="left:33px;top:31px;width:374px"></i>',
      '<i class="etched" style="top:58px"></i>',
      ...bars('l', 33, [80], [300]),
      '<i class="field" style="left:33px;top:100px;width:330px"></i>',
      '<i class="btn" style="left:375px;top:99px"></i>',
    ],
  },
];

function bars(kind, left, tops, widths) {
  return tops.map((top, i) => `<i class="${kind}" style="left:${left}px;top:${top}px;width:${widths[i]}px"></i>`);
}

function preview(dir, pictures) {
  mkdirSync(dir, { recursive: true });
  for (const { picture, image } of pictures) {
    writeFileSync(join(dir, `${picture.name}.png`), encodePng(image));
    console.log(`wrote ${join(dir, picture.name + '.png')}`);
  }
  let y = 0;
  const sections = MOCKUPS.map((mock) => {
    mock.top = y;
    y += mock.height + GAP;

    return [
      `<section class="mock" id="${mock.name}" style="top:${mock.top}px;width:${mock.width}px;height:${mock.height}px">`,
      ...indent(mock.html),
      '</section>',
    ].join('\n');
  });
  const height = y - GAP;
  const html = join(dir, 'mockups.html');

  writeFileSync(html, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ponkotsu - installer mock-ups</title>
<!-- Generated by design/installer/build.mjs --preview: the pictures on rough copies of the installer pages. -->
<style>
  html, body { margin: 0; background: #fff; }
  body { position: relative; width: ${PAGE_WIDTH}px; height: ${height}px; overflow: hidden; }
  .mock { position: absolute; left: 0; overflow: hidden; background: #F0F0F0; }
  .mock i, .mock img { position: absolute; display: block; }
  .mock img { image-rendering: pixelated; }
  .white { background: #fff; }
  .t { height: 12px; border-radius: 2px; background: #1F1F1F; }
  .t.small { height: 9px; }
  .l { height: 7px; border-radius: 2px; background: #C9C9C9; }
  .l.dark { background: #8C8C8C; }
  .etched { left: 0; width: 100%; height: 1px; background: #A0A0A0; box-shadow: 0 1px #fff; }
  .btn { width: 75px; height: 23px; box-sizing: border-box; border: 1px solid #ADADAD; border-radius: 2px; background: #FDFDFD; }
  .btn::after { content: ""; position: absolute; left: 22px; top: 9px; width: 30px; height: 4px; border-radius: 2px; background: #6B6B6B; }
  .btn.default { border-color: #0078D7; box-shadow: inset 0 0 0 1px #0078D7; }
  .btn.off { opacity: .5; }
  .field { height: 22px; box-sizing: border-box; border: 1px solid #ABADB3; background: #fff; }
</style>
</head>
<body>
${sections.join('\n')}
</body>
</html>
`);
  const shot = screenshot(html, PAGE_WIDTH, height);

  for (const mock of MOCKUPS) {
    writeFileSync(join(dir, `${mock.name}.png`), encodePng(crop(shot, 0, mock.top, mock.width, mock.height)));
    console.log(`wrote ${join(dir, mock.name + '.png')} (${mock.width}x${mock.height} px)`);
  }
}

// ---------------------------------------------------------------- main
const args = process.argv.slice(2);
let previewDir = null;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--preview' && args[i + 1]) previewDir = resolve(args[++i]);
  else if (args[i].startsWith('--preview=')) previewDir = resolve(args[i].slice('--preview='.length));
  else {
    console.error(`Unknown option: ${args[i]}. The only option is --preview DIR.`);
    process.exit(2);
  }
}

const { html, height } = pageHtml();

writeFileSync(HTML_FILE, html);
console.log('wrote', relative(ROOT, HTML_FILE));
const shot = screenshot(HTML_FILE, PAGE_WIDTH, height);
const pictures = PICTURES.map((picture) => ({ picture, image: crop(shot, 0, picture.top, picture.width, picture.height) }));
const failed = pictures.flatMap(({ picture, image }) => problems(picture, image).map((problem) => `${picture.name}: ${problem}`));

if (failed.length > 0) {
  for (const problem of failed) console.error(problem);
  console.error('Nothing was written to src-tauri/installer/.');
  process.exit(1);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const { picture, image } of pictures) {
  const file = join(OUT_DIR, `${picture.name}.bmp`);
  const bmp = encodeBmp(image);

  writeFileSync(file, bmp);
  console.log(`wrote ${relative(ROOT, file)} (${image.width}x${image.height} px, ${Math.round(bmp.length / 1024)} KB)`);
}
if (previewDir) preview(previewDir, pictures);
