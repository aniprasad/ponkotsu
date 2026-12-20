#!/usr/bin/env node
/*
 * Engine simulator: runs the real engine (src/engine) headless in Node with a fake DOM and a fake clock, and
 * with --seed a seeded Math.random, so a run takes seconds and is exactly reproducible.
 *
 *   node tools/sim/run.mjs <scenario> --seed <n> [--minutes <n>]
 *
 * Scenarios (tools/sim/<scenario>.ts):
 *   trace    natural life of five characters (30 simulated minutes by default), state hashed every second
 *   trace2   the same plus scripted pokes, throws, drops, resizes, add/remove, parades, chats, pauses and
 *            away/back every 15 s (20 minutes by default), state hashed every 0.5 s
 *   play     assertions for friendships, chat outcomes, invitations, Taskbar Toss, Crown Tag and Penalty Shootout
 * Each prints one line of JSON. The traces' "final" hashes everything the characters did and said: for a change that
 * shouldn't alter behaviour, run the same seed before and after it and compare. See docs/testing.md.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const scenario = args.find((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!scenario || !existsSync(join(HERE, `${scenario}.ts`))) {
  console.error("usage: node tools/sim/run.mjs <trace | trace2 | play> --seed <n> [--minutes <n>]");
  process.exit(2);
}

// Rolldown is Vite's bundler, so it's already installed with the dev dependencies.
const fromVite = createRequire(createRequire(join(ROOT, "package.json")).resolve("vite/package.json"));
const { rolldown } = await import(pathToFileURL(fromVite.resolve("rolldown")).href);

const bundle = await rolldown({
  input: join(HERE, `${scenario}.ts`),
  platform: "node",
  logLevel: "warn",
  // The scenarios drive the engine through its dev-only debug hooks.
  transform: { define: { "import.meta.env.DEV": "true", "import.meta.env.PROD": "false" } },
  plugins: [
    {
      name: "no-css",
      resolveId: (id) => (id.endsWith(".css") ? "\0css" : null),
      load: (id) => (id === "\0css" ? "export default {}" : null),
    },
  ],
});
const dir = mkdtempSync(join(tmpdir(), "engine-sim-"));
try {
  const file = join(dir, `${scenario}.mjs`);
  await bundle.write({ file, format: "esm" });
  await bundle.close();
  const env = { ...process.env };
  if (flag("seed") !== undefined) env.SIM_SEED = flag("seed");
  if (flag("minutes") !== undefined) env.SIM_MINUTES = flag("minutes");
  const result = spawnSync(process.execPath, [file], { cwd: ROOT, env, stdio: "inherit" });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
