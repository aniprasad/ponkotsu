/*
 * The demo recorder's "camera": serves the real app with Vite (a dev build, so the engine's
 * debug handle is there) next to the pretend desktop in stage/, opens it in a headless
 * browser, and moves the page's virtual clock one display frame at a time, taking
 * screenshots on the way. Nothing here is from a real desktop: the app runs against the
 * stand-in backend in stage/backend.js.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { launch } from "./cdp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, "..", "..");

/** Display frames per second: the virtual clock moves in these steps. */
export const VSYNC_HZ = 60;
const VSYNC_MS = 1000 / VSYNC_HZ;

/**
 * The key the app saves its settings under, read from its source (src/settings.ts), so the
 * recorder follows a rename.
 */
function settingsKey() {
  const match = readFileSync(join(ROOT, "src", "settings.ts"), "utf8").match(/const KEY = "([^"]+)"/);
  if (!match) throw new Error('src/settings.ts no longer has `const KEY = "..."`: the recorder needs the settings key');
  return match[1];
}

/** In the page: the app's dev handle (`window.<name>` in src/main.ts, dev builds only), whichever global has `engine.debug`. */
const HANDLE = `((app) => {
  for (const key of Object.keys(app)) {
    try {
      if (app[key]?.engine?.debug) return app[key];
    } catch {}
  }
  return null;
})`;

/** Everything stage/ reads (`virtual:demo-config`). */
function stageConfig(scene) {
  const { stage } = scene;
  const skins = readdirSync(join(ROOT, "skins"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(ROOT, "skins", entry.name, "skin.json")))
    .map((entry) => ({
      id: entry.name,
      path: `/skins/${entry.name}`,
      manifest: readFileSync(join(ROOT, "skins", entry.name, "skin.json"), "utf8").replace(/^\uFEFF/, ""),
    }));
  for (const id of scene.cast) {
    if (!skins.some((skin) => skin.id === id)) throw new Error(`skins/${id}/skin.json is missing`);
  }
  return {
    seed: scene.seed,
    scale: stage.scale,
    taskbar: stage.taskbar,
    overlay: { width: stage.width, height: stage.height },
    cpu: stage.cpu,
    settingsKey: settingsKey(),
    settings: { version: 3, ducks: scene.cast, options: scene.options ?? {} },
    windows: [
      {
        id: 1,
        rect: { ...stage.window },
        eligible: true,
        maximized: false,
        fullscreen: false,
        focused: false,
        moving: false,
        topmost: false,
        transient: false,
        captionZone: { side: "right", width: stage.captionWidth },
      },
    ],
    skins,
  };
}

/** Serves the project root with the stage injected into the app page (index.html) only. */
async function startServer(config) {
  const VIRTUAL = "virtual:demo-config";
  // A free port of our own (never the app's 1420/1421), so a running `tauri dev` is left alone.
  const port = await new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const server = await createServer({
    configFile: false,
    root: ROOT,
    // Its own cache, so it never trips over a running `tauri dev`.
    cacheDir: join(ROOT, "node_modules", ".vite-demo"),
    logLevel: "warn",
    clearScreen: false,
    appType: "mpa",
    server: { host: "127.0.0.1", port, strictPort: true, hmr: false, watch: null },
    optimizeDeps: {
      entries: ["index.html", "design/demo/stage/backend.js"],
      include: ["@tauri-apps/api/mocks", "@tauri-apps/api/event", "@tauri-apps/api/core", "@tauri-apps/api/window"],
    },
    plugins: [
      {
        name: "demo-stage",
        resolveId: (id) => (id === VIRTUAL ? `\0${VIRTUAL}` : null),
        load: (id) => (id === `\0${VIRTUAL}` ? `export default ${JSON.stringify(config)};` : null),
        transformIndexHtml: {
          order: "pre",
          handler(html, ctx) {
            if (ctx.path !== "/index.html") return html;
            return [
              { tag: "script", attrs: { src: "/design/demo/stage/clock.js" }, injectTo: "head-prepend" },
              { tag: "script", attrs: { type: "module", src: "/design/demo/stage/backend.js" }, injectTo: "head-prepend" },
              { tag: "link", attrs: { rel: "stylesheet", href: "/design/demo/stage/app.css" }, injectTo: "head" },
            ];
          },
        },
      },
    ],
  });
  await server.listen();
  return { server, origin: `http://127.0.0.1:${port}` };
}

/**
 * Opens the stage and waits until the characters' images are loaded and measured, with the
 * clock still at 0. Resolves to a `Stage`.
 */
export async function openStage(scene) {
  const config = stageConfig(scene);
  const { server, origin } = await startServer(config);
  let browser = null;
  try {
    browser = await launch();
    const { page } = browser;
    const { stage } = scene;
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: stage.width,
      height: stage.height + stage.taskbar,
      deviceScaleFactor: stage.scale,
      mobile: false,
    });
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    const errors = [];
    page.on("Runtime.exceptionThrown", ({ exceptionDetails }) =>
      errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text),
    );
    page.on("Runtime.consoleAPICalled", ({ type, args }) => {
      if (type === "error" || type === "warning") {
        errors.push(`${type}: ${args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
      }
    });
    await page.send("Page.navigate", { url: `${origin}/design/demo/stage/desktop.html` });

    const s = new Stage(page, browser, server, scene, errors);
    await s.ready();
    return s;
  } catch (err) {
    await browser?.close();
    await server.close();
    throw err;
  }
}

export class Stage {
  constructor(page, browser, server, scene, errors) {
    this.page = page;
    this.browser = browser;
    this.server = server;
    this.scene = scene;
    /** Errors and warnings the page logged. */
    this.errors = errors;
    /** Virtual time (ms) and display frames since the clock started. */
    this.time = 0;
    this.frame = 0;
  }

  /** Waits (in real time, the clock standing still) for the engine, the images and the fonts. */
  async ready() {
    const cast = JSON.stringify(this.scene.cast);
    const deadline = Date.now() + 60000;
    for (;;) {
      const state = await this.page
        .eval(
          `(() => {
            const app = document.getElementById("app")?.contentWindow;
            const engine = app && ${HANDLE}(app)?.engine;
            if (!engine?.debug) return "loading";
            const { world } = engine.debug;
            const ids = world.ducks.map((d) => d.skin.id);
            if (JSON.stringify(ids) !== ${JSON.stringify(cast)}) return "cast " + ids.join(",");
            if (!world.ducks.every((d) => world.artCache.has(d.skin))) return "measuring";
            if (app.document.fonts.status !== "loaded") return "fonts";
            return "ready";
          })()`,
        )
        .catch((err) => `error ${err.message}`);
      if (state === "ready") break;
      if (Date.now() > deadline) throw new Error(`the stage never got ready (${state}); page said:\n${this.errors.join("\n")}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // Handy names in the page for the scene's calls, and one display frame's work (`tick`):
    // timers up to the new time, then input (cursor, press, release), then the animation frame.
    await this.page.eval(`(() => {
      const app = document.getElementById("app").contentWindow;
      const debug = ${HANDLE}(app).engine.debug;
      const rec = { app, debug, world: debug.world, desktop: window.__desktop, last: null, sources: new WeakMap() };
      rec.pointer = (type, { x, y }, buttons) => {
        const target = app.document.elementFromPoint(x, y);
        if (!target) return;
        target.dispatchEvent(new app.PointerEvent(type, {
          bubbles: true, cancelable: true, composed: true, view: app,
          pointerId: 1, pointerType: "mouse", isPrimary: true,
          button: type === "pointermove" ? -1 : 0, buttons, clientX: x, clientY: y, screenX: x, screenY: y,
        }));
      };
      rec.tick = async (update, ms) => {
        await app.__demoClock.step(ms, false);
        if (update) {
          const { cursor, press, ring, event } = update;
          rec.desktop.cursor(cursor && { ...cursor, press, ring });
          const moved = cursor ? !rec.last || rec.last.x !== cursor.x || rec.last.y !== cursor.y : rec.last !== null;
          if (moved) {
            app.__demoBackend.setCursor(cursor && [cursor.x, cursor.y]);
            if (cursor && press > 0) rec.pointer("pointermove", cursor, 1);
          }
          if (event && cursor) rec.pointer(event, cursor, event === "pointerdown" ? 1 : 0);
          rec.last = cursor;
        }
        const now = await app.__demoClock.step(0, true);
        // A sprite that changed pose is decoded before anything is drawn, or a screenshot could
        // still show the old pose (the browser decodes images in the background).
        const changed = [];
        for (const img of app.document.images) {
          if (rec.sources.get(img) === img.src) continue;
          rec.sources.set(img, img.src);
          changed.push(img.decode().catch(() => {}));
        }
        await Promise.all(changed);
        return now;
      };
      // Two real frames: everything up to now is on screen (this page's own clock is real).
      rec.drawn = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.__rec = rec;
      return true;
    })()`);
  }

  /** Runs `fn` in the page with `(rec, ...args)`: rec has app, debug, world and desktop. */
  call(fn, ...args) {
    return this.page.eval(`(${fn})(window.__rec, ...${JSON.stringify(args)})`);
  }

  /** Moves the clock one display frame, with the director's cursor `update` for it. */
  async step(update = null) {
    this.frame += 1;
    const target = this.frame * VSYNC_MS;
    await this.page.eval(`window.__rec.tick(${JSON.stringify(update)}, ${target - this.time})`);
    this.time = target;
  }

  /**
   * A screenshot of the whole stage (PNG), once it's settled: the browser can take a frame or
   * two to finish drawing a scaled or rotated character crisply, so it's taken again until two
   * in a row agree.
   */
  async capture() {
    let last = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      await this.page.eval(`window.__rec.drawn()`);
      const { data } = await this.page.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true });
      const shot = Buffer.from(data, "base64");
      if (last && shot.equals(last)) return shot;
      last = shot;
    }
    return last;
  }

  async close() {
    await this.browser.close().catch(() => {});
    await this.server.close().catch(() => {});
  }
}
