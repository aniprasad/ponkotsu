/**
 * Finds skins (via the backend), validates them and loads their images.
 *
 * - `scanSkins()` reads every `skin.json` (cheap; no images).
 * - `loadSkin(entry, userLines)` loads the images of one skin and applies the
 *   fallback rules: a state whose images fail to load is dropped (and then
 *   shows idle); only a broken idle image makes the whole skin unusable. The
 *   user's own lines for it (Settings → Dialogue) are added to its `lines`.
 * - `resolveState(skin, state)` is what the engine calls to know what to draw.
 */
import { convertFileSrc } from "@tauri-apps/api/core";
import { sep } from "@tauri-apps/api/path";
import { backend, type SkinFolder } from "../ipc";
import { mergeLines, type LinesByCategory } from "./customLines";
import { DEFAULTS, grabProblem, parseManifest } from "./manifest";
import {
  DEFAULT_PERSONALITY,
  STATE_NAMES,
  type BrokenSkin,
  type Frames,
  type ResolvedState,
  type Skin,
  type SkinCatalog,
  type SkinEntry,
  type SkinState,
  type StateName,
} from "./types";

/** Bumped on every scan so that reloaded skins bypass the webview's image cache. */
let generation = 0;

/**
 * Lists usable skins (bundled and user). A valid user skin replaces a bundled
 * skin with the same id; a broken user skin leaves the bundled one in place
 * and is reported in `broken`.
 */
export async function scanSkins(): Promise<SkinCatalog> {
  generation++;
  const folders = await backend.listSkins();
  const valid = new Map<string, SkinEntry>();
  const broken: BrokenSkin[] = [];

  // Bundled folders come first, so user skins override them.
  for (const folder of folders) {
    const result =
      folder.manifest === null
        ? { manifest: null, errors: [folder.error ?? "skin.json could not be read"], warnings: [] }
        : parseManifest(folder.manifest);
    for (const warning of result.warnings) console.warn(`[skins] ${describe(folder)}: ${warning}`);

    if (result.manifest) {
      valid.set(folder.id, {
        id: folder.id,
        name: result.manifest.name ?? folder.id,
        author: result.manifest.author || null,
        source: folder.source,
        folder: folder.path,
        manifest: result.manifest,
        warnings: result.warnings,
      });
    } else {
      for (const error of result.errors) console.error(`[skins] ${describe(folder)}: ${error}`);
      broken.push({
        id: folder.id,
        name: guessName(folder),
        source: folder.source,
        folder: folder.path,
        errors: result.errors,
      });
    }
  }

  return {
    skins: [...valid.values()].sort(byName),
    // Hide a broken bundled skin the user has replaced with a working copy.
    broken: broken.filter((b) => valid.get(b.id)?.source !== "user" || b.source === "user").sort(byName),
  };
}

/**
 * Loads a skin's images. Rejects if the idle image can't be used. `userLines`
 * (the user's own lines for this skin, already checked) are added to the
 * skin's own lines.
 */
export async function loadSkin(entry: SkinEntry, userLines: LinesByCategory = {}): Promise<Skin> {
  const { manifest } = entry;
  const warnings = [...entry.warnings];
  const urlOf = (file: string) => fileUrl(entry.folder, file);

  // The first idle frame defines the canvas size of the whole skin.
  const idleFiles = toList(manifest.states.idle);
  let idleImages: HTMLImageElement[];
  try {
    idleImages = await Promise.all(idleFiles.map((file) => loadImage(urlOf(file), file)));
  } catch (err) {
    throw new Error(`skin "${entry.id}": idle image unusable: ${message(err)}`);
  }
  const canvas = { width: idleImages[0].naturalWidth, height: idleImages[0].naturalHeight };
  if (!(canvas.width > 0 && canvas.height > 0)) {
    throw new Error(`skin "${entry.id}": ${idleFiles[0]} has no size (SVGs need width and height attributes)`);
  }

  const height = manifest.height ?? DEFAULTS.height;
  const [anchorX, anchorY] = manifest.anchor ?? [canvas.width / 2, canvas.height];
  if (anchorX > canvas.width || anchorY > canvas.height) {
    warnings.push(`anchor [${anchorX}, ${anchorY}] is outside the ${canvas.width}x${canvas.height} canvas`);
  }
  let grab: Skin["grab"] = null;
  if (manifest.grab) {
    const problem = grabProblem(manifest.grab, canvas);
    if (problem) warnings.push(problem);
    else grab = { x: manifest.grab[0], y: manifest.grab[1] };
  }

  const loaded = await Promise.all(
    STATE_NAMES.map(async (name): Promise<[StateName, SkinState] | null> => {
      const frames = manifest.states[name];
      if (!frames) return null;
      const files = toList(frames);
      let images: HTMLImageElement[];
      try {
        images =
          name === "idle" ? idleImages : await Promise.all(files.map((file) => loadImage(urlOf(file), file)));
      } catch (err) {
        warnings.push(`state "${name}" skipped, idle is shown instead: ${message(err)}`);
        return null;
      }
      images.forEach((image, i) => {
        if (image.naturalWidth !== canvas.width || image.naturalHeight !== canvas.height) {
          warnings.push(
            `${files[i]} is ${image.naturalWidth}x${image.naturalHeight} but the idle image is ` +
              `${canvas.width}x${canvas.height}; it will be stretched`,
          );
        }
      });
      return [name, skinState(entry, name, files)];
    }),
  );

  const states = Object.fromEntries(loaded.filter((s) => s !== null)) as Skin["states"];
  for (const warning of warnings.slice(entry.warnings.length)) {
    console.warn(`[skins] ${entry.id} (${entry.source}): ${warning}`);
  }

  return {
    id: entry.id,
    name: entry.name,
    author: entry.author,
    source: entry.source,
    folder: entry.folder,
    canvas,
    height,
    scale: height / canvas.height,
    anchor: { x: anchorX, y: anchorY },
    facing: manifest.facing ?? DEFAULTS.facing,
    shadow: manifest.shadow ?? DEFAULTS.shadow,
    pixelArt: manifest.pixelArt ?? DEFAULTS.pixelArt,
    grab,
    eyes: eyeStyle(entry),
    states,
    character: {
      kind: manifest.character?.kind ?? null,
      prop: manifest.character?.prop ?? null,
    },
    personality: { ...DEFAULT_PERSONALITY, ...manifest.personality },
    lines: mergeLines(manifest.lines ?? {}, userLines),
    userLines: mergeLines({}, userLines),
    chats: manifest.chats ?? [],
    warnings,
  };
}

function eyeStyle({ manifest: { eyes } }: SkinEntry): Skin["eyes"] {
  return eyes
    ? {
        color: eyes.color ?? DEFAULTS.eyeColor,
        radius: eyes.radius ?? DEFAULTS.eyeRadius,
        range: eyes.range ?? DEFAULTS.eyeRange,
      }
    : null;
}

function skinState(entry: SkinEntry, name: StateName, files: string[]): SkinState {
  const positions = entry.manifest.eyes?.positions[name];
  return {
    frames: files.map((file) => fileUrl(entry.folder, file)),
    fps: entry.manifest.fps?.[name] ?? DEFAULTS.fps,
    eyes: positions ? positions.map(([x, y]) => ({ x, y })) : null,
  };
}

/** Settings loads pictures on demand. Only the walking preview needs more than one frame. */
export function previewArt(entry: SkinEntry): Pick<Skin, "states" | "eyes"> {
  const poses = entry.manifest.states;
  const states: Skin["states"] = { idle: skinState(entry, "idle", toList(poses.idle).slice(0, 1)) };
  for (const name of ["walk", "sleep", "held", "talk"] as const) {
    const frames = poses[name];
    if (!frames) continue;
    const files = toList(frames);
    states[name] = skinState(entry, name, name === "walk" ? files : files.slice(0, 1));
  }
  return { states, eyes: eyeStyle(entry) };
}

/**
 * What to draw for a state: the skin's own images, or idle (with idle's eye
 * positions) when the skin doesn't have that state.
 */
export function resolveState(skin: Skin, requested: StateName): ResolvedState {
  const own = skin.states[requested];
  return own ? { ...own, requested, state: requested } : { ...skin.states.idle, requested, state: "idle" };
}

/** The frame of a looping state to show `elapsedMs` after it started. */
export function frameAt(state: SkinState, elapsedMs: number): string {
  if (state.frames.length === 1) return state.frames[0];
  const index = Math.floor((Math.max(0, elapsedMs) / 1000) * state.fps) % state.frames.length;
  return state.frames[index];
}

function fileUrl(folder: string, file: string): string {
  const separator = sep();
  const path = folder.replace(/[\\/]+$/, "") + separator + file.split(/[\\/]+/).filter(Boolean).join(separator);
  return `${convertFileSrc(path)}?v=${generation}`;
}

function loadImage(url: string, file: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`${file} could not be loaded`));
    image.src = url;
  });
}

function toList(frames: Frames): string[] {
  return typeof frames === "string" ? [frames] : frames;
}

function guessName(folder: SkinFolder): string {
  try {
    const name = (JSON.parse(folder.manifest ?? "") as { name?: unknown }).name;
    if (typeof name === "string" && name.trim()) return name.trim();
  } catch {
    // fall through
  }
  return folder.id;
}

function describe(folder: SkinFolder): string {
  return `${folder.id} (${folder.source}, ${folder.path})`;
}

function byName(a: { name: string; id: string }, b: { name: string; id: string }): number {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
