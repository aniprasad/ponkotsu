/*
 * Stands in for the app's Rust side in the demo recording (see ../build.mjs): every command
 * and event in src/ipc.ts, answered for a pretend desktop with one screen, one window, a calm
 * CPU and someone at the keyboard. Built on the official Tauri mocks and loaded before the
 * app's own code, which runs unchanged. The bundled skins are served by the dev server.
 */
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import config from "virtual:demo-config";

mockWindows("main");
window.__TAURI_INTERNALS__.plugins = { path: { sep: "/", delimiter: ":" } };
// Skin folders are dev-server paths (/skins/<id>), so a skin file's path is already its URL.
window.__TAURI_INTERNALS__.convertFileSrc = (path) => path;

// Who is out and the options, as the app saved them last time.
localStorage.setItem(config.settingsKey, JSON.stringify(config.settings));

const { width, height } = config.overlay;
const layout = {
  seq: 0,
  scale: config.scale,
  size: { width, height },
  screens: [
    {
      id: "primary",
      primary: true,
      scale: config.scale,
      bounds: { x: 0, y: 0, width, height: height + config.taskbar },
      workArea: { x: 0, y: 0, width, height },
    },
  ],
  remap: { k: 1, dx: 0, dy: 0 },
};

let cursor = null;
let windowsSeq = 0;
let windowsSent = false;

function snapshot() {
  windowsSeq += 1;
  return {
    seq: windowsSeq,
    layoutSeq: layout.seq,
    windows: config.windows.map((w) => ({ ...w, rect: { ...w.rect }, captionZone: { ...w.captionZone } })),
  };
}

const commands = {
  overlay_screens: () => layout,
  overlay_ready: () => null,
  overlay_cursor: () => cursor,
  set_cursor_focus: () => null,
  windows_supported: () => true,
  windows_snapshot: () => snapshot(),
  set_window_tracking: ({ mode }) => {
    // Like the backend's first scan once tracking is on: nothing ever moves here, so once is enough.
    if (mode !== "off" && !windowsSent) {
      windowsSent = true;
      setTimeout(() => emit("overlay-windows", snapshot()), 16);
    }
    return null;
  },
  cpu_usage: () => config.cpu,
  user_idle: () => 0,
  list_skins: () =>
    config.skins.map((skin) => ({ id: skin.id, source: "bundled", path: skin.path, manifest: skin.manifest, error: null })),
  read_custom_lines: () => ({}),
  set_tray_state: () => null,
  "plugin:window|set_ignore_cursor_events": () => null,
  // The settings window is never open.
  "plugin:event|emit_to": () => null,
};

mockIPC(
  (cmd, args) => {
    const command = commands[cmd];
    if (command) return command(args ?? {});
    console.warn(`[demo] no stand-in for the "${cmd}" command`);
    return null;
  },
  { shouldMockEvents: true },
);

window.__demoBackend = {
  /** The global cursor in overlay CSS px, as the backend samples it (null: unknown). */
  setCursor(position) {
    const next = position ? [position[0], position[1]] : null;
    if (next?.[0] === cursor?.[0] && next?.[1] === cursor?.[1]) return;
    cursor = next;
    void emit("overlay-cursor", cursor);
  },
};
