/**
 * App wiring: connects the overlay window, the skins and the engine, keeps
 * the tray menu and the saved settings in sync, and shows the right-click
 * menu on characters. It's also the only writer of the settings and of the
 * user's own lines: the settings window sends it changes, and it applies
 * them, saves them and sends the new state back. Behaviour belongs in
 * `src/engine/`, not here.
 */
import "./styles.css";
import { showDuckMenu } from "./duckMenu";
import { DEFAULT_ENGINE_OPTIONS, DUCK_LIMITS, startEngine, type DuckId, type Engine, type EngineOptions } from "./engine";
import { backend, settingsBus, type CharacterChange, type CustomLines, type SettingsChange, type SettingsSkin } from "./ipc";
import { createOverlay, type TrayAction, type TrayDuck, type TraySkin } from "./overlay";
import { engineOptions, loadSettings, readOptions, recordBest, saveSettings, startingDucks, DEFAULT_SKIN_ID } from "./settings";
import {
  customLinesFor,
  DEFAULT_PERSONALITY,
  LINE_CATEGORIES,
  loadSkin,
  previewArt,
  scanSkins,
  withCustomLines,
  type LinesByCategory,
  type Skin,
  type SkinCatalog,
  type SkinEntry,
} from "./skins";

async function main(): Promise<void> {
  const stage = document.getElementById("stage");
  if (!stage) throw new Error("#stage is missing from index.html");
  const root: HTMLElement = stage;

  const overlay = await createOverlay();
  const settings = loadSettings(DUCK_LIMITS);
  let catalog: SkinCatalog = { skins: [], broken: [] };
  /** Loaded skins by id, shared by every character wearing them. */
  const loaded = new Map<string, Promise<Skin | null>>();
  /** Skins whose images failed to load, with the reason. */
  const unusable = new Map<string, string>();
  let catalogChanged = false;
  let engine: Engine | null = null;
  /** The user's own lines (`custom-lines.json`), added to the skins as they load. */
  let customLines: CustomLines = {};
  /** Why `custom-lines.json` couldn't be read. Then it's never written, so the user's file is safe. */
  let customLinesError: string | null = null;
  /** The latest OS idle time in seconds (null: unknown). */
  let userIdle: number | null = null;
  /** Whether the OS reports the idle time at all. */
  let activitySupported = false;
  const unlisteners: (() => void)[] = [];

  // A page reload (Vite in dev) doesn't remove this page's Tauri event
  // listeners on the Rust side, so release them, and stop the engine's
  // timers, before the page goes away.
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    engine?.destroy();
    overlay.dispose();
    for (const unlisten of unlisteners) unlisten();
  };
  window.addEventListener("beforeunload", dispose);
  import.meta.hot?.on("vite:beforeFullReload", ({ path }) => {
    // Vite notifies every page before it checks which HTML page will actually reload.
    if (!path?.endsWith(".html") || path === "/index.html") dispose();
  });

  // ------------------------------------------------------------- skins

  function getSkin(id: string): Promise<Skin | null> {
    let skin = loaded.get(id);
    if (!skin) {
      const entry = catalog.skins.find((s) => s.id === id);
      skin = entry
        ? loadSkin(entry, userLinesFor(entry)).catch((err) => {
            unusable.set(id, message(err));
            catalogChanged = true;
            console.error(`[ponkotsu] ${message(err)}`);
            return null;
          })
        : Promise.resolve(null);
      loaded.set(id, skin);
    }
    return skin;
  }

  /** The user's own lines for a skin; lines that can't work are logged and left out. */
  function userLinesFor(entry: SkinEntry): LinesByCategory {
    const { lines, warnings } = customLinesFor(customLines, entry.id);
    for (const warning of warnings) console.warn(`[skins] ${entry.id}: your lines: ${warning}`);
    return lines;
  }

  /** Reads `custom-lines.json`. If it can't be used, the user's lines are left out (and the file alone). */
  async function loadCustomLines(): Promise<void> {
    try {
      customLines = await backend.readCustomLines();
      customLinesError = null;
    } catch (err) {
      customLines = {};
      customLinesError = message(err);
      console.error(`[ponkotsu] your lines are left out: ${customLinesError}`);
    }
  }

  /** The first skin that loads among `ids`, then the default skin, then any. */
  async function firstUsable(...ids: string[]): Promise<Skin | null> {
    for (const id of new Set([...ids, DEFAULT_SKIN_ID, ...catalog.skins.map((s) => s.id)])) {
      const skin = await getSkin(id);
      if (skin) return skin;
    }
    return null;
  }

  function usableEntries(): SkinEntry[] {
    return catalog.skins.filter((s) => !unusable.has(s.id));
  }

  /** "Surprise me": a random skin, preferably one that isn't out yet. */
  async function surprise(): Promise<Skin | null> {
    const out = new Set(engine?.ducks().map((duck) => duck.skinId));
    const usable = shuffle(usableEntries());
    for (const entry of [...usable.filter((s) => !out.has(s.id)), ...usable.filter((s) => out.has(s.id))]) {
      const skin = await getSkin(entry.id);
      if (skin) return skin;
    }
    return null;
  }

  // ----------------------------------------------------------- engine

  /** The saved characters, with missing or broken skins replaced. */
  async function savedSkins(): Promise<Skin[]> {
    const ids = startingDucks(settings, (id) => catalog.skins.some((s) => s.id === id), DUCK_LIMITS);
    const skins: Skin[] = [];
    for (const id of ids) {
      const skin = await firstUsable(id);
      if (skin) skins.push(skin);
    }
    return skins;
  }

  function start(skins: Skin[]): void {
    if (engine || skins.length === 0) return;
    const started = startEngine({
      overlay,
      root,
      ducks: skins,
      limits: DUCK_LIMITS,
      options: engineOptions(settings.options),
      onGameChange(game) {
        if (game) recordBest(settings, game);
        settingsBus
          .publishGame({ game, bests: settings.bests })
          .catch((err) => console.error("[ponkotsu] could not update game scores", err));
      },
    });
    engine = started;
    started.setUserIdle(userIdle);
    // Saved as the engine applies them (numbers clamped).
    settings.options = { ...settings.options, ...started.options() };
    overlay.setHitTest(started.hitTest);
    started.onChange(() => {
      persist();
      void updateTray();
      publishSettings(false);
    });
    persist();
  }

  function canAdd(): boolean {
    return (engine?.duckCount() ?? 0) < DUCK_LIMITS.max && usableEntries().length > 0;
  }

  /** The tray, right-click menu and portrait picker share one serialised line-up. */
  async function changeCharacter(change: CharacterChange, invitedBy?: DuckId): Promise<void> {
    const running = engine;
    let error: string | null = null;
    const individual = change.type === "change-duck" || change.type === "remove-duck";
    if (individual && !running?.ducks().some((duck) => duck.id === change.duckId)) {
      error = "That character has already left.";
    } else if (change.type === "set-all-skins" && !running) {
      error = "Add a character before changing the line-up.";
    } else if (change.type === "remove-duck") {
      if (!running?.removeDuck(change.duckId)) error = "One character always stays.";
    } else if (change.type === "add-duck" && running && running.duckCount() >= DUCK_LIMITS.max) {
      error = `No room for another friend. Up to ${DUCK_LIMITS.max} can be out at once.`;
    } else {
      const { skinId } = change;
      let skin: Skin | null = null;
      if (change.type === "add-duck" && skinId === null) skin = await surprise();
      else if (typeof skinId === "string") skin = await getSkin(skinId);
      if (!skin) error = "That skin couldn't be loaded. Check its images, then choose Characters → Reload skins.";
      else if (change.type === "change-duck") running?.setDuckSkin(change.duckId, skin);
      else if (change.type === "set-all-skins") running?.setAllSkins(skin);
      else if (running) running.addDuck(skin, invitedBy);
      else start([skin]);
    }
    // On a running engine onChange saves and publishes the new line-up once.
    if (!error && running) return;
    if (error) console.warn(`[ponkotsu] ${error}`);
    publishSettings(false, { characterError: error });
    await updateTray();
  }

  /**
   * Rescans the skins (and re-reads the user's lines) and gives every
   * character its skin's fresh copy. Returns true when characters were
   * updated: the engine then reports the reload through `onChange` (which
   * saves and updates the tray) once.
   */
  async function reloadSkins(): Promise<boolean> {
    await loadCustomLines();
    catalog = await scanSkins();
    loaded.clear();
    unusable.clear();
    const running = engine;
    if (!running) {
      start(await savedSkins());
      return false;
    }
    // Load everything first, then swap in one synchronous pass, so the
    // engine's change debounce sees a single change.
    const inUse = [...new Set(running.ducks().map((duck) => duck.skinId))];
    const fresh = await Promise.all(inUse.map((id) => getSkin(id)));
    // Skins that were removed or broke since: those characters change to another one.
    const fallback = fresh.includes(null) ? await firstUsable() : null;
    let swapped = false;
    inUse.forEach((skinId, i) => {
      const skin = fresh[i] ?? fallback;
      if (!skin) return;
      if (skin.id === skinId) {
        running.replaceSkin(skin);
      } else {
        for (const duck of running.ducks()) {
          if (duck.skinId === skinId) running.setDuckSkin(duck.id, skin);
        }
      }
      swapped = true;
    });
    return swapped;
  }

  function persist(): void {
    if (!engine) return;
    settings.ducks = engine.ducks().map((duck) => duck.skinId);
    saveSettings(settings);
  }

  // ---------------------------------------------------------- settings

  /** Sends the settings window what it shows (a no-op when it isn't open). */
  function publishSettings(
    withSkins: boolean,
    feedback: { error?: string | null; characterError?: string | null; reloadMessage?: string } = {},
  ): void {
    // A lazy image load can fail even after a successful scan (including during Surprise me).
    withSkins ||= catalogChanged;
    catalogChanged = false;
    settingsBus
      .publish({
        ducks: engine?.ducks() ?? [],
        paused: engine?.isPaused() ?? false,
        game: engine?.game() ?? null,
        bests: settings.bests,
        theme: settings.theme,
        characterError: null,
        options: engine?.options() ?? engineOptions(settings.options),
        activitySupported,
        windowsSupported: overlay.windowsSupported(),
        customLines,
        customLinesError,
        error: null,
        ...feedback,
        ...(withSkins ? {
          skins: settingsSkins(),
          skinProblems: [...catalog.broken.map((skin) => `${skin.name}: ${skin.errors[0]}`), ...unusable.values()],
        } : {}),
      })
      .catch((err) => console.error("[ponkotsu] could not update the settings window", err));
  }

  function settingsSkins(): SettingsSkin[] {
    return usableEntries().map((entry) => ({
      id: entry.id,
      name: entry.name,
      source: entry.source,
      builtIn: entry.source === "bundled" || entry.manifest.library === "built-in",
      personality: { ...DEFAULT_PERSONALITY, ...entry.manifest.personality },
      pixelArt: entry.manifest.pixelArt ?? false,
      ...previewArt(entry),
      character: {
        kind: entry.manifest.character?.kind ?? null,
        prop: entry.manifest.character?.prop ?? null,
      },
      lines: entry.manifest.lines ?? {},
    }));
  }

  /** Applies a change from the settings window, saves it and sends back the new state. */
  async function changeSettings(change: SettingsChange): Promise<void> {
    switch (change?.type) {
      case "add-duck":
      case "remove-duck":
      case "change-duck":
      case "set-all-skins":
        return changeCharacter(change);
      case "reload-skins":
      case "set-paused":
        return handle(change);
      case "set-game": {
        const { game } = change;
        if (game !== null && game !== "toss" && game !== "crownTag" && game !== "penalty") {
          console.warn("[ponkotsu] unknown game", game);
          return;
        }
        if (game === null || !engine?.isPaused()) engine?.setGame(game);
        await updateTray();
        break;
      }
      case "theme":
        if (change.theme !== "light" && change.theme !== "dark" && change.theme !== "system") {
          console.warn("[ponkotsu] unknown theme", change.theme);
          return;
        }
        settings.theme = change.theme;
        saveSettings(settings);
        break;
      case "options":
        if (isObject(change.options)) setOptions(change.options);
        break;
      case "reset":
        settings.theme = "system";
        setOptions({ ...DEFAULT_ENGINE_OPTIONS });
        break;
      case "lines":
        publishSettings(false, { error: await setUserLines(change.skinId, change.category, change.lines) });
        return;
      default:
        console.warn("[ponkotsu] unknown settings change", change);
        return;
    }
    publishSettings(false);
  }

  /** Applies options (the engine checks and clamps them) and saves them. */
  function setOptions(patch: Partial<EngineOptions>): void {
    if (engine) {
      engine.setOptions(patch);
      settings.options = { ...settings.options, ...engine.options() };
    } else {
      settings.options = readOptions({ ...settings.options, ...patch });
    }
    saveSettings(settings);
  }

  /**
   * Replaces the user's lines for one skin and category, saves them, and
   * gives the characters wearing that skin the new lines. Returns what went
   * wrong, if anything.
   */
  async function setUserLines(skinId: unknown, category: unknown, lines: unknown): Promise<string | null> {
    if (customLinesError !== null) return "Your lines can't be changed until custom-lines.json is fixed.";
    if (typeof skinId !== "string" || !isLineCategory(category) || !Array.isArray(lines)) {
      return "That change to your lines wasn't understood.";
    }
    const next = withCustomLines(
      customLines,
      skinId,
      category,
      lines.filter((line): line is string => typeof line === "string"),
    );
    try {
      await backend.writeCustomLines(next);
    } catch (err) {
      return `Your lines couldn't be saved: ${message(err)}`;
    }
    customLines = next;
    await refreshSkin(skinId);
    return null;
  }

  /** Reloads a skin that is in use, with the user's current lines, and gives it to everyone wearing it. */
  async function refreshSkin(id: string): Promise<void> {
    // A skin that isn't loaded yet gets the new lines when it's first used.
    if (!loaded.has(id)) return;
    loaded.delete(id);
    unusable.delete(id);
    const skin = await getSkin(id);
    if (skin) engine?.replaceSkin(skin);
  }

  // ------------------------------------------------------------- tray

  function traySkins(): TraySkin[] {
    return [
      ...catalog.skins.map((s) => ({ id: s.id, name: s.name, error: unusable.get(s.id) })),
      ...catalog.broken.map((b) => ({ id: b.id, name: b.name, error: b.errors[0] ?? "invalid skin" })),
    ].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async function sendTrayState(): Promise<void> {
    const ducks: TrayDuck[] = (engine?.ducks() ?? []).map(({ id, skinId, name }) => ({ id, skinId, name }));
    try {
      await overlay.setTrayState({
        ducks,
        paused: engine?.isPaused() ?? false,
        game: engine?.game()?.id ?? null,
        canAdd: canAdd(),
        canRemove: ducks.length > DUCK_LIMITS.min,
        skins: traySkins(),
      });
    } catch (err) {
      console.error("[ponkotsu] could not update the tray", err);
    }
  }

  /** Sends the tray state once for all the changes made in the same tick. */
  let trayUpdate: Promise<void> | null = null;
  function updateTray(): Promise<void> {
    trayUpdate ??= Promise.resolve().then(() => {
      trayUpdate = null;
      return sendTrayState();
    });
    return trayUpdate;
  }

  async function handle(action: TrayAction): Promise<void> {
    switch (action.type) {
      case "add-duck":
      case "remove-duck":
      case "set-all-skins":
        return changeCharacter(action);
      case "set-paused":
        if (typeof action.paused !== "boolean") {
          console.warn("[ponkotsu] invalid pause request", action);
          return;
        }
        engine?.setPaused(action.paused);
        publishSettings(false);
        break;
      case "toggle-game":
        engine?.setGame(engine.game()?.id === action.game ? null : action.game);
        break;
      case "reload-skins": {
        let updated: boolean;
        try {
          updated = await reloadSkins();
        } catch (err) {
          const problem = `Couldn't reload skins: ${message(err)}`;
          publishSettings(false, { characterError: problem, reloadMessage: problem });
          throw err;
        }
        const skipped = catalog.broken.length + unusable.size;
        const count = usableEntries().length;
        const reloadMessage = `${count} ${count === 1 ? "skin" : "skins"} available${skipped ? ` · ${skipped} skipped` : ""}`;
        publishSettings(true, { reloadMessage });
        // The engine's single `onChange` for the reload updates the tray.
        if (updated) return;
        break;
      }
    }
    // Not every change is an engine change (pausing, a skin that failed to load...).
    await updateTray();
  }

  /** Runs menu actions one at a time, in order. */
  let queue = Promise.resolve();
  function enqueue(label: string, task: () => Promise<void>): void {
    queue = queue.then(task).catch((err) => console.error(`[ponkotsu] ${label} failed`, err));
  }

  overlay.onTrayAction((action) => enqueue(`tray action ${action.type}`, () => handle(action)));

  // Every sample goes to the engine, which decides what to do with it.
  overlay.onUserIdle((seconds) => {
    userIdle = seconds;
    if (seconds !== null) activitySupported = true;
    engine?.setUserIdle(seconds);
  });

  // The settings window. Changes run in the same queue as menu actions.
  unlisteners.push(
    await settingsBus.onRequest(() => publishSettings(true)),
    await settingsBus.onChange((change) => enqueue("settings change", () => changeSettings(change))),
  );

  // ------------------------------------------------- right-click menu

  async function openDuckMenu(id: DuckId): Promise<void> {
    const duck = engine?.ducks().find((d) => d.id === id);
    if (!engine || !duck) return;
    await showDuckMenu({
      skins: usableEntries().map((s) => ({ id: s.id, name: s.name })),
      skinId: duck.skinId,
      canAdd: canAdd(),
      canRemove: engine.duckCount() > DUCK_LIMITS.min,
      onInvite: () => enqueue("invite", () => changeCharacter({ type: "add-duck", skinId: null }, id)),
      onChangeTo: (skinId) =>
        enqueue("change skin", () => changeCharacter({ type: "change-duck", duckId: id, skinId })),
      onRemove: () => enqueue("remove", () => changeCharacter({ type: "remove-duck", duckId: id })),
      onSettings: () => {
        backend.openSettings().catch((err) => console.error("[ponkotsu] could not open the settings", err));
      },
    });
  }

  // No browser context menu anywhere on the overlay. In dev builds,
  // Shift+right-click still opens it, for "Inspect".
  window.addEventListener("contextmenu", (event) => {
    if (import.meta.env.DEV && event.shiftKey) return;
    event.preventDefault();
    const id = engine?.duckAt(event.clientX, event.clientY) ?? null;
    if (id !== null) void openDuckMenu(id).catch((err) => console.error("[ponkotsu] right-click menu failed", err));
  });

  // ------------------------------------------------------------ start

  userIdle = await overlay.userIdle().catch(() => null);
  activitySupported = userIdle !== null;
  await loadCustomLines();
  catalog = await scanSkins();
  start(await savedSkins());
  if (!engine) {
    console.error("[ponkotsu] no usable skin found; add one and choose Change everyone to > Reload skins");
  }

  if (import.meta.env.DEV) {
    // For poking around from the dev tools console.
    Object.assign(window, {
      ponkotsu: {
        overlay,
        settings,
        get engine() {
          return engine;
        },
        get catalog() {
          return catalog;
        },
        /** Loaded skins by id (promises). */
        get skins() {
          return loaded;
        },
        /** The user's own lines, as saved. */
        get customLines() {
          return customLines;
        },
        /**
         * QA only (Windows, debug builds): small non-activating test windows to
         * sit on. Overlay CSS px; all of them close 60 s after the last call.
         */
        qa: {
          testWindow: {
            open: (x: number, y: number, width = 400, height = 240) =>
              backend.qaTestWindow({ op: "open", x, y, width, height }),
            move: (id: number, x: number, y: number) => backend.qaTestWindow({ op: "move", id, x, y }),
            resize: (id: number, width: number, height: number) =>
              backend.qaTestWindow({ op: "resize", id, width, height }),
            animate: (id: number, x: number, y: number, ms = 1500) =>
              backend.qaTestWindow({ op: "animate", id, x, y, ms }),
            minimize: (id: number) => backend.qaTestWindow({ op: "minimize", id }),
            restore: (id: number) => backend.qaTestWindow({ op: "restore", id }),
            maximize: (id: number) => backend.qaTestWindow({ op: "maximize", id }),
            unmaximize: (id: number) => backend.qaTestWindow({ op: "unmaximize", id }),
            raise: (id: number) => backend.qaTestWindow({ op: "raise", id }),
            lower: (id: number) => backend.qaTestWindow({ op: "lower", id }),
            close: (id: number) => backend.qaTestWindow({ op: "close", id }),
            closeAll: () => backend.qaTestWindow({ op: "closeAll" }),
          },
        },
      },
    });
  }

  await overlay.show();
  await updateTray();
  // A settings window that is already open (say, after a reload in dev) catches up.
  publishSettings(true);
}

/** A shuffled copy. */
function shuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLineCategory(value: unknown): value is (typeof LINE_CATEGORIES)[number] {
  return typeof value === "string" && (LINE_CATEGORIES as readonly string[]).includes(value);
}

main().catch((err) => console.error("[ponkotsu] startup failed", err));
