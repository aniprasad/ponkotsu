/** Skins: types, validation, loading and state fallbacks. See `docs/skins.md`. */
export * from "./types";
export { DEFAULTS as SKIN_DEFAULTS, IMAGE_EXTENSIONS, LIMITS as SKIN_LIMITS, parseManifest } from "./manifest";
export { frameAt, loadSkin, previewImage, resolveState, scanSkins } from "./loader";
export {
  CUSTOM_LINE_MAX_LENGTH,
  CUSTOM_LINES_PER_CATEGORY,
  customLinesFor,
  lineError,
  mergeLines,
  newLineProblem,
  tokensFor,
  withCustomLines,
  type LinesByCategory,
} from "./customLines";
