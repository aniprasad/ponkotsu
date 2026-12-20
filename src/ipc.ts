/**
 * The only module that talks to the Rust side (`src-tauri/src/`). Command and
 * event names here must match the Rust code. It also defines the events the
 * settings window and the overlay page exchange (they pass through Tauri's
 * event system too).
 */
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { DuckInfo, EngineOptions, GameId, GameState } from "./engine/types";
import type { Rect } from "./geometry";
import type { ScreenLayout, WindowSnapshot, WindowTracking } from "./overlay/types";
import type { Settings, Theme } from "./settings";
import type { LineCategory, Skin } from "./skins/types";

/** A skin folder found by the backend (`list_skins`, see `skins.rs`). */
export interface SkinFolder {
  /** Folder name; used as the skin id. */
  id: string;
  /** Bundled with the app, or added by the user to `<appDataDir>/skins/`. */
  source: "bundled" | "user";
  /** Absolute path of the folder. */
  path: string;
  /** Raw `skin.json` text, or null if it couldn't be read. */
  manifest: string | null;
  /** Why `skin.json` couldn't be read. */
  error: string | null;
}

/** A tray menu click, delivered as the `tray-action` event (see `tray.rs`). */
export type TrayAction =
  /** `skinId: null` means "Surprise me": preferably a skin that isn't out yet. */
  | { type: "add-duck"; skinId: string | null }
  | { type: "remove-duck"; duckId: number }
  | { type: "set-all-skins"; skinId: string }
  | { type: "set-paused"; paused: boolean }
  | { type: "toggle-game"; game: GameId }
  | { type: "reload-skins" };

/** What the tray menu shows; sent with `set_tray_state` after every change. */
export interface TrayState {
  /** The characters that are out, in order (the "Remove" submenu and the tooltip). */
  ducks: TrayDuck[];
  /** Shows "Resume" instead of "Pause". */
  paused: boolean;
  /** The active game's menu item becomes "End …". */
  game: GameId | null;
  /** Enables the "Add" submenu. */
  canAdd: boolean;
  /** Enables the "Remove" submenu. */
  canRemove: boolean;
  /** "Add" lists the skins without an `error`; "Change everyone to" lists them all, invalid ones greyed out. */
  skins: TraySkin[];
}

/** A character that is out (the engine's `DuckInfo`). */
export interface TrayDuck {
  id: number;
  skinId: string;
  name: string;
}

export interface TraySkin {
  id: string;
  name: string;
  error?: string;
}

/** Event name of tray menu clicks. */
export const TRAY_ACTION_EVENT = "tray-action";

/**
 * Event with the global cursor position relative to the overlay in CSS px
 * (`[x, y]`, may lie outside it), or null when unknown (for example on native
 * Wayland). Sampled ~30 times a second, sent only when it changes.
 */
export const CURSOR_EVENT = "overlay-cursor";

/**
 * Event with the displays in overlay CSS px (`ScreenLayout`, with Rust's own
 * `seq`), sent to the overlay whenever they change: added, removed, moved,
 * resized, rescaled or a taskbar moved. Within ~2 s.
 */
export const SCREENS_EVENT = "overlay-screens";

/**
 * Event with the desktop's windows (`WindowSnapshot`, front to back, with the
 * backend's own screens `layoutSeq`), sent to the overlay only while window
 * tracking is on, and only when something changed (Windows only).
 */
export const WINDOWS_EVENT = "overlay-windows";

/** A QA test-window command (debug builds on Windows only; overlay CSS px). */
export type QaTestWindowCommand =
  | { op: "open"; x: number; y: number; width: number; height: number }
  | { op: "move"; id: number; x: number; y: number }
  | { op: "resize"; id: number; width: number; height: number }
  | { op: "animate"; id: number; x: number; y: number; ms: number }
  | { op: "minimize" | "restore" | "maximize" | "unmaximize" | "raise" | "lower" | "close"; id: number }
  | { op: "closeAll" };

/**
 * Event with the OS idle time (`UserIdle`), sent to the overlay about every
 * 2 s on Windows and macOS. Never sent where the OS can't tell (Linux).
 */
export const USER_IDLE_EVENT = "user-idle";

/** Payload of `USER_IDLE_EVENT`. */
export interface UserIdle {
  /** Seconds since the last keyboard or mouse input anywhere (never which keys), or null if unknown. */
  seconds: number | null;
}

/**
 * The user's own lines (`custom-lines.json`): skin id, then line category,
 * then the lines. Categories this version doesn't know are kept as they are.
 */
export type CustomLines = Record<string, Record<string, string[]>>;

/** Window labels (see `tauri.conf.json` and `settings_window.rs`). */
export const OVERLAY_WINDOW = "main";
export const SETTINGS_WINDOW = "settings";

/** Typed wrappers around the Rust commands and events. */
export const backend = {
  /** Shows the overlay window and makes it click-through. Call once, after the first render. */
  overlayReady: (): Promise<void> => invoke("overlay_ready"),

  /** The current cursor position, same format as `CURSOR_EVENT`. */
  overlayCursor: (): Promise<[number, number] | null> => invoke("overlay_cursor"),

  /** Subscribes to cursor movements (only sent after `overlayReady`). */
  onCursor: (handler: (position: [number, number] | null) => void): Promise<UnlistenFn> =>
    listen<[number, number] | null>(CURSOR_EVENT, (event) => handler(event.payload)),

  /** The displays right now, same format as `SCREENS_EVENT`. */
  overlayScreens: (): Promise<ScreenLayout | null> => invoke("overlay_screens"),

  /** Subscribes to display changes. */
  onScreens: (handler: (layout: ScreenLayout) => void): Promise<UnlistenFn> =>
    listen<ScreenLayout>(SCREENS_EVENT, (event) => handler(event.payload)),

  /** Whether the desktop's windows can be tracked (Windows only). */
  windowsSupported: (): Promise<boolean> => invoke("windows_supported"),

  /** A fresh window snapshot (null where unsupported). */
  windowsSnapshot: (): Promise<WindowSnapshot | null> => invoke("windows_snapshot"),

  /** Which window updates are needed (see `WindowTracking`). */
  setWindowTracking: (mode: WindowTracking, ids: number[] | null): Promise<void> =>
    invoke("set_window_tracking", { mode, ids }),

  /** Subscribes to window snapshots (only sent while tracking is on). */
  onWindows: (handler: (snapshot: WindowSnapshot) => void): Promise<UnlistenFn> =>
    listen<WindowSnapshot>(WINDOWS_EVENT, (event) => handler(event.payload)),

  /** QA only: drives the test windows (debug builds on Windows; rejects elsewhere). Resolves to the id for "open". */
  qaTestWindow: (command: QaTestWindowCommand): Promise<number | null> => invoke("qa_test_window", { command }),

  /**
   * Where full-rate cursor events are needed (overlay CSS px); elsewhere they
   * slow down to ~4 Hz. Null means everywhere.
   */
  setCursorFocus: (areas: Rect[] | null): Promise<void> => invoke("set_cursor_focus", { areas }),

  /** Overall CPU usage, 0-100, sampled about once a second. */
  cpuUsage: (): Promise<number> => invoke("cpu_usage"),

  /** The OS idle time in seconds right now, or null where the OS can't tell (see `USER_IDLE_EVENT`). */
  userIdle: (): Promise<number | null> => invoke("user_idle"),

  /** Subscribes to the OS idle time, about every 2 s (Windows and macOS only). */
  onUserIdle: (handler: (seconds: number | null) => void): Promise<UnlistenFn> =>
    listen<UserIdle>(USER_IDLE_EVENT, (event) => handler(event.payload.seconds)),

  /** Every skin folder: bundled ones first, then the user's. Ids may repeat. */
  listSkins: (): Promise<SkinFolder[]> => invoke("list_skins"),

  /** Opens the user skins folder (creating it if needed); resolves to its path. */
  openSkinsFolder: (): Promise<string> => invoke("open_skins_folder"),

  /** Opens the settings window, or brings it to the front. */
  openSettings: (): Promise<void> => invoke("open_settings"),

  /** Whether Ponkotsu starts when the user signs in (the OS keeps this). */
  autostartEnabled: (): Promise<boolean> => invoke("autostart_enabled"),

  /** Turns starting at sign-in on or off; resolves to the state the OS now reports. */
  setAutostart: (enabled: boolean): Promise<boolean> => invoke("set_autostart", { enabled }),

  /**
   * The user's own lines (empty when there are none yet). Rejects with a
   * message when `custom-lines.json` exists but can't be used.
   */
  readCustomLines: (): Promise<CustomLines> => invoke("read_custom_lines"),

  /** Saves the user's own lines, replacing the whole file. Rejects with a message over the size limits. */
  writeCustomLines: (lines: CustomLines): Promise<void> => invoke("write_custom_lines", { lines }),

  /**
   * Call before showing a popup menu, then `restoreFocus` once it closed: on
   * Windows the menu activates the overlay, and the app the user was in
   * should get the keyboard focus back. No-ops elsewhere.
   */
  saveFocus: (): Promise<void> => invoke("save_focus"),
  restoreFocus: (): Promise<void> => invoke("restore_focus"),

  /** Updates the tray menu. */
  setTrayState: (state: TrayState): Promise<void> => invoke("set_tray_state", { state }),

  /** Subscribes to tray menu clicks. */
  onTrayAction: (handler: (action: TrayAction) => void): Promise<UnlistenFn> =>
    listen<TrayAction>(TRAY_ACTION_EVENT, (event) => handler(event.payload)),
};

// ------------------------------------------------ settings window <-> overlay

/**
 * The settings window never saves anything itself: it asks the overlay page
 * (`main.ts`), which applies and saves every change, then sends the new
 * `SettingsState` back. Autostart is the exception: the window reads and
 * sets it with `autostartEnabled` / `setAutostart`, and the OS keeps it.
 */
export const SETTINGS_EVENTS = {
  /** Settings window → overlay: please send the state, with `skins`. No payload. */
  get: "settings:get",
  /** Settings window → overlay: a `SettingsChange`. */
  set: "settings:set",
  /** Overlay → settings window: a `SettingsState`, after every change. */
  state: "settings:state",
  /** Only the scores change during a game; don't resend custom lines with each hit. */
  game: "settings:game",
} as const;

export type CharacterChange =
  | Extract<TrayAction, { type: "add-duck" | "remove-duck" | "set-all-skins" }>
  | { type: "change-duck"; duckId: number; skinId: string };

/** A change asked for by the settings window. */
export type SettingsChange =
  | CharacterChange
  | Extract<TrayAction, { type: "set-paused" | "reload-skins" }>
  | { type: "set-game"; game: GameId | null }
  | { type: "theme"; theme: Theme }
  /** Some options; the others keep their value. */
  | { type: "options"; options: Partial<EngineOptions> }
  /** Every option back to its default. The user's lines are kept. */
  | { type: "reset" }
  /** Replaces the user's lines for one character and category (an empty list removes them). */
  | { type: "lines"; skinId: string; category: LineCategory; lines: string[] };

export interface GameSummary {
  game: GameState | null;
  bests: Settings["bests"];
}

/** What the settings window shows. */
export interface SettingsState extends GameSummary {
  paused: boolean;
  theme: Theme;
  /** Acknowledgement of a skin reload, including any skipped skins. */
  reloadMessage?: string;
  /** The current line-up, including separate ids for duplicates. */
  ducks: DuckInfo[];
  characterError: string | null;
  /** The options in effect (numbers already clamped). */
  options: EngineOptions;
  /** Whether the OS reports the idle time, which "Notice when I'm away" and break reminders need. */
  activitySupported: boolean;
  /** Whether the desktop's windows can be seen, which "Climb onto windows by themselves" needs (Windows only). */
  windowsSupported: boolean;
  /** The user's own lines. */
  customLines: CustomLines;
  /** Why `custom-lines.json` can't be used; the user's lines can't be edited until it's fixed. */
  customLinesError: string | null;
  /** What went wrong with the last change, if anything (shown once). */
  error: string | null;
  /** Sent on startup, on request and when the catalogue changes. */
  skins?: SettingsSkin[];
  /** Skipped manifests and failed images, sent with the catalogue. */
  skinProblems?: string[];
}

/** The character library and dialogue editor only need the preview poses, not the full skin. */
export interface SettingsSkin
  extends Pick<Skin, "id" | "name" | "source" | "character" | "personality" | "pixelArt" | "eyes" | "states" | "lines"> {
  builtIn: boolean;
}

/** Typed wrappers for the settings events. */
export const settingsBus = {
  /** Settings window: asks the overlay for the state. */
  requestState: (): Promise<void> => emitTo(OVERLAY_WINDOW, SETTINGS_EVENTS.get),
  /** Settings window: asks the overlay for a change. */
  change: (change: SettingsChange): Promise<void> => emitTo(OVERLAY_WINDOW, SETTINGS_EVENTS.set, change),
  /** Settings window: receives the state. */
  onState: (handler: (state: SettingsState) => void): Promise<UnlistenFn> =>
    listen<SettingsState>(SETTINGS_EVENTS.state, (event) => handler(event.payload)),
  onGame: (handler: (summary: GameSummary) => void): Promise<UnlistenFn> =>
    listen<GameSummary>(SETTINGS_EVENTS.game, (event) => handler(event.payload)),

  /** Overlay: sends the state to the settings window (a no-op when it isn't open). */
  publish: (state: SettingsState): Promise<void> => emitTo(SETTINGS_WINDOW, SETTINGS_EVENTS.state, state),
  publishGame: (summary: GameSummary): Promise<void> => emitTo(SETTINGS_WINDOW, SETTINGS_EVENTS.game, summary),
  /** Overlay: the settings window asks for the state. */
  onRequest: (handler: () => void): Promise<UnlistenFn> => listen(SETTINGS_EVENTS.get, () => handler()),
  /** Overlay: the settings window asks for a change. */
  onChange: (handler: (change: SettingsChange) => void): Promise<UnlistenFn> =>
    listen<SettingsChange>(SETTINGS_EVENTS.set, (event) => handler(event.payload)),
};
