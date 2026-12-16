#!/usr/bin/env node
/*
 * Fails if package-lock.json resolves any package from somewhere other than the
 * public npm registry, so a lockfile written against a private or mirrored
 * registry can't be committed by accident. CI runs it before `npm ci`.
 *
 *   node tools/check-lockfile.mjs
 *
 * If it fails after an install, point npm at the public registry for this
 * project and regenerate the lockfile:
 *   npm install --registry=https://registry.npmjs.org/
 */
import { readFileSync } from "node:fs";

const REGISTRY = "https://registry.npmjs.org/";
const lockfile = new URL("../package-lock.json", import.meta.url);
const { packages = {} } = JSON.parse(readFileSync(lockfile, "utf8"));

const resolved = Object.entries(packages).filter(([path, info]) => path && info.resolved);
const elsewhere = resolved.filter(([, info]) => !info.resolved.startsWith(REGISTRY));

if (elsewhere.length > 0) {
  console.error(`package-lock.json: ${elsewhere.length} of ${resolved.length} packages don't resolve from ${REGISTRY}:`);
  for (const [path, info] of elsewhere) console.error(`  ${path}: ${info.resolved}`);
  process.exitCode = 1;
} else {
  console.log(`package-lock.json: all ${resolved.length} packages resolve from ${REGISTRY}`);
}
