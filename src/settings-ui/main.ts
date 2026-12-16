/**
 * The settings window. It never saves anything itself: it shows the state
 * the overlay page (`src/main.ts`) sends, and asks it for every change.
 * "Start Ponkotsu when I sign in" is the exception: it goes straight to the
 * backend (`autostart.rs`), and the OS keeps it.
 */
import "./settings.css";
import { getVersion } from "@tauri-apps/api/app";
import type { EngineOptions } from "../engine/types";
import { backend, settingsBus, type SettingsChange, type SettingsSkin, type SettingsState } from "../ipc";
import { setUpLines } from "./lines";

/** The choices' values; a saved value in between shows as the nearest one. */
const CHATTINESS = [0.6, 1, 1.4];
const SLEEPINESS = [0.6, 1, 1.5];
/** Minutes between break reminders. */
const BREAK_EVERY = [30, 45, 60, 90];
const FLAGS = ["cpuHeadaches", "activityAwareness", "breakReminders", "lowPower", "climbWindows"] as const;

/** A control keeps the value the user just set until it comes back, or for this long. */
const PENDING_MS = 1500;
/** While the size slider is dragged, at most one change per this many ms. */
const SLIDER_SEND_MS = 100;
/** How often to ask again while the overlay page doesn't answer. */
const RETRY_MS = 1000;

async function main(): Promise<void> {
  const size = byId<HTMLInputElement>("size");
  const sizeValue = byId<HTMLOutputElement>("size-value");
  const autostart = byId<HTMLInputElement>("autostart");
  const autostartHint = byId("autostart-hint");
  const breakEvery = byId<HTMLFieldSetElement>("breakEvery-choice");
  const breakReminders = byId<HTMLInputElement>("breakReminders");
  const resetButton = byId<HTMLButtonElement>("reset");
  const confirm = byId("reset-confirm");
  const announcer = byId("announce");

  let state: SettingsState | null = null;
  let skins: readonly SettingsSkin[] = [];
  /** Changes of ours that haven't come back yet, by option. */
  const pending = new Map<keyof EngineOptions, { value: unknown; at: number }>();

  const change = (next: SettingsChange): void => {
    settingsBus.change(next).catch((err) => console.error("[settings] could not send a change", err));
  };
  const lines = setUpLines(change);

  // ------------------------------------------------------------ state

  await settingsBus.onState((next) => {
    if (next.skins) skins = next.skins;
    const first = state === null;
    state = next;
    if (first) {
      byId("connecting").hidden = true;
      byId("content").hidden = false;
    }
    renderOptions(next);
    lines.render(next, skins);
  });

  // The overlay page answers at once, unless it's still starting.
  const ask = (): void => {
    if (state) return;
    settingsBus.requestState().catch((err) => console.error("[settings] could not ask for the settings", err));
    window.setTimeout(ask, RETRY_MS);
  };
  ask();

  function sendOption<K extends keyof EngineOptions>(key: K, value: EngineOptions[K]): void {
    pending.set(key, { value, at: performance.now() });
    const options: Partial<EngineOptions> = {};
    options[key] = value;
    change({ type: "options", options });
  }

  /** Whether a control still waits for its own change, so an older value mustn't undo it. */
  function waiting(key: keyof EngineOptions, value: unknown): boolean {
    const mine = pending.get(key);
    if (!mine) return false;
    if (mine.value === value || performance.now() - mine.at > PENDING_MS) {
      pending.delete(key);
      return false;
    }
    return true;
  }

  function renderOptions({ options, activitySupported, windowsSupported }: SettingsState): void {
    if (!waiting("sizeScale", options.sizeScale)) {
      size.value = String(Math.round(options.sizeScale * 100));
      showSize();
    }
    if (!waiting("chattiness", options.chattiness)) checkNearest("chattiness", CHATTINESS, options.chattiness);
    if (!waiting("sleepiness", options.sleepiness)) checkNearest("sleepiness", SLEEPINESS, options.sleepiness);
    if (!waiting("breakEvery", options.breakEvery)) checkNearest("breakEvery", BREAK_EVERY, options.breakEvery);
    for (const key of FLAGS) {
      if (!waiting(key, options[key])) byId<HTMLInputElement>(key).checked = options[key];
    }
    // Both need the OS idle time.
    byId<HTMLInputElement>("activityAwareness").disabled = !activitySupported;
    byId<HTMLInputElement>("breakReminders").disabled = !activitySupported;
    byId("activity-unsupported").hidden = activitySupported;
    updateBreakEvery();
    // Climbing needs to see the desktop's windows (Windows only).
    byId<HTMLInputElement>("climbWindows").disabled = !windowsSupported;
    byId("windows-unsupported").hidden = windowsSupported;
  }

  /** How often only matters while break reminders are on (and the OS reports the idle time). */
  function updateBreakEvery(): void {
    breakEvery.disabled = !state?.activitySupported || !breakReminders.checked;
  }

  // --------------------------------------------------------- controls

  let sizeTimer: number | undefined;
  let sizeSentAt = Number.NEGATIVE_INFINITY;
  const sendSize = (): void => {
    window.clearTimeout(sizeTimer);
    sizeTimer = undefined;
    sizeSentAt = performance.now();
    sendOption("sizeScale", Number(size.value) / 100);
  };
  size.addEventListener("input", () => {
    showSize();
    if (sizeTimer !== undefined) return;
    sizeTimer = window.setTimeout(sendSize, Math.max(0, sizeSentAt + SLIDER_SEND_MS - performance.now()));
  });
  size.addEventListener("change", sendSize);

  function showSize(): void {
    const text = `${size.value}%`;
    sizeValue.textContent = text;
    size.setAttribute("aria-valuetext", text);
  }

  for (const key of ["chattiness", "sleepiness", "breakEvery"] as const) {
    for (const radio of radios(key)) {
      radio.addEventListener("change", () => {
        if (radio.checked) sendOption(key, Number(radio.value));
      });
    }
  }

  for (const key of FLAGS) {
    const toggle = byId<HTMLInputElement>(key);
    toggle.addEventListener("change", () => sendOption(key, toggle.checked));
  }
  // The interval follows the switch at once, before the change comes back.
  breakReminders.addEventListener("change", updateBreakEvery);

  // ---------------------------------------------------------- startup

  /** Shows whether autostart is on (the OS is the source of truth), or why it can't be used. */
  async function refreshAutostart(problem: string | null = null): Promise<void> {
    try {
      autostart.checked = await backend.autostartEnabled();
      autostart.disabled = false;
    } catch (err) {
      autostart.disabled = true;
      problem ??= `Not available: ${message(err)}`;
    }
    autostartHint.hidden = problem === null;
    autostartHint.textContent = problem ?? "";
  }

  async function setAutostart(on: boolean): Promise<void> {
    autostart.disabled = true;
    let problem: string | null = null;
    try {
      await backend.setAutostart(on);
    } catch (err) {
      problem = `That didn't work: ${message(err)}`;
    }
    await refreshAutostart(problem);
  }

  autostart.addEventListener("change", () => void setAutostart(autostart.checked));
  // It can also be changed elsewhere (Task Manager's Startup apps, for one).
  window.addEventListener("focus", () => void refreshAutostart());
  void refreshAutostart();

  // ----------------------------------------------------------- footer

  byId("open-skins").addEventListener("click", () => {
    backend.openSkinsFolder().catch((err) => console.error("[settings] could not open the skins folder", err));
  });

  const openConfirm = (): void => {
    confirm.hidden = false;
    resetButton.setAttribute("aria-expanded", "true");
    byId("reset-cancel").focus();
  };
  const closeConfirm = (): void => {
    confirm.hidden = true;
    resetButton.setAttribute("aria-expanded", "false");
    resetButton.focus();
  };
  resetButton.addEventListener("click", () => (confirm.hidden ? openConfirm() : closeConfirm()));
  byId("reset-cancel").addEventListener("click", closeConfirm);
  confirm.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeConfirm();
  });
  byId("reset-yes").addEventListener("click", async () => {
    closeConfirm();
    pending.clear();
    change({ type: "reset" });
    if (autostart.checked) await setAutostart(false);
    announce("Settings are back to their defaults. Your lines are kept.");
  });

  getVersion()
    .then((version) => {
      byId("version").textContent = `Ponkotsu ${version}`;
    })
    .catch(() => {});

  // No browser menu (Back, Reload, Print...) except in text fields, for
  // copy and paste. Dev builds keep it everywhere, for Inspect.
  window.addEventListener("contextmenu", (event) => {
    if (import.meta.env.DEV) return;
    if (event.target instanceof HTMLElement && event.target.closest('input[type="text"]')) return;
    event.preventDefault();
  });

  function announce(text: string): void {
    announcer.textContent = "";
    window.setTimeout(() => {
      announcer.textContent = text;
    }, 50);
  }
}

function radios(name: string): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${name}"]`)];
}

/** Checks the choice nearest to `value`. */
function checkNearest(name: string, values: readonly number[], value: number): void {
  const nearest = values.reduce((best, v) => (Math.abs(v - value) < Math.abs(best - value) ? v : best));
  for (const radio of radios(name)) radio.checked = Number(radio.value) === nearest;
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} is missing from settings.html`);
  return element as T;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

main().catch((err) => console.error("[settings] startup failed", err));
