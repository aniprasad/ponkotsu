#!/usr/bin/env node
/*
 * Ponkotsu - what the bundled characters say. Used by every design/<id>/build.mjs.
 *
 * A character's voice is written in design/<id>/voice.json, next to its art source:
 *
 *   {
 *     "about": "how it talks (notes for writers; not copied into skin.json)",
 *     "character": { "kind": "duck", "prop": "ice pack" },
 *     "personality": { "pace": 1, "sleepiness": 1, "sensitivity": 1, "chattiness": 1, "bounciness": 1 },
 *     "lines": { "<category>": ["...", "..."] },
 *     "chats": [["...", "..."], { "with": "capybara", "lines": ["...", "..."] }, { "people": 3, "lines": ["...", "...", "..."] }]
 *   }
 *
 * withVoice(skinJsonText, designDir) appends those four blocks to the skin.json text a
 * build generated, so regenerating a skin keeps what it says (format: docs/skins.md).
 * It stops the build on mistakes the app would only warn about or quietly skip:
 * - unknown fields, line categories or {tokens};
 * - unknown personality traits, or values they don't accept. Every trait is optional:
 *   pace, sleepiness, sensitivity, chattiness, bounciness, heights, comforting and leading
 *   are multipliers from 0.25 to 3 (default 1), clumsiness is 0-3 (default 0) and nightOwl
 *   is true or false (default false);
 * - empty, padded or repeated lines;
 * - lines over 40 characters (also once tokens are filled in with the longest bundled names);
 * - chats with too few lines, or 3-person chats that aren't with "any";
 * - chats "with" a kind or skin id that no bundled character has (usually a typo);
 * - lines that mention another character's prop (only the ice pack duck talks about ice),
 *   except in chats with that character's skin id;
 * - signature noises (quack, squeak, beep, *bzzt*, boing, zzz...): the app has no sounds, and the
 *   characters don't make or talk about noises in their lines either. Interjections ("hm", "eep!")
 *   and actions ("*yawn*", "*wobble*") are fine.
 *
 *   node design/voice.mjs
 *
 * checks every bundled skin.json with the app's own parser (src/skins/manifest.ts,
 * transpiled with the repo's TypeScript), checks that it matches its voice.json (if not,
 * rebuild that skin) and prints how much each character has to say.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DESIGN_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(DESIGN_DIR, '..');
const VOICE_FIELDS = ['about', 'supplemental', 'character', 'personality', 'lines', 'chats'];
// What each personality trait accepts (all optional): a number range, or 'boolean'.
const MULTIPLIER = [0.25, 3]; // default 1
const TRAITS = {
  pace: MULTIPLIER, sleepiness: MULTIPLIER, sensitivity: MULTIPLIER, chattiness: MULTIPLIER, bounciness: MULTIPLIER,
  heights: MULTIPLIER, comforting: MULTIPLIER, leading: MULTIPLIER,
  clumsiness: [0, 3], // default 0
  nightOwl: 'boolean', // default false
};
const TOKENS = ['name', 'kind', 'prop', 'other', 'otherKind', 'otherProp'];
const MAX_LINE = 40;
const ROW = 120; // a chat longer than this is written one line per row
// How many lines each category should have (target ranges), for the report.
const WANTED = {
  muse: [8, 15], bye: [2, 4], welcomeBack: [6, 8], breakNudge: [9, 10],
  windowLand: [5, 6], windowMuse: [6, 8], windowRide: [5, 6], windowFall: [5, 6], windowHop: [5, 6], windowClimb: [5, 6],
  default: [5, 15],
};
// Sound words a character could "make": no line may use one (see the header).
const NOISE = /\b(quack\w*|squea\w*|squee+a*k\w*|honk\w*|purr\w*|whistl\w*|chirp\w*|tweet\w*|cheep\w*|beep\w*|boop\w*|bleep\w*|b+z+t+|buzz\w*|ping|boing\w*|bonk\w*|poo+m?f\w*|crunch|zoom\w*|grumbl\w*|meow\w*|woof\w*|ribbit\w*|toot\w*|z{3,})\b/i;

const q = (value) => JSON.stringify(value);
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const readVoice = (dir) => JSON.parse(readFileSync(join(dir, 'voice.json'), 'utf8'));

// The app's canonical list (src/skins/types.ts).
function lineCategories() {
  const source = readFileSync(join(ROOT, 'src', 'skins', 'types.ts'), 'utf8');
  const list = source.match(/LINE_CATEGORIES\s*=\s*\[([^\]]*)\]/);
  if (!list) throw new Error('LINE_CATEGORIES not found in src/skins/types.ts');
  return [...list[1].replace(/\/\/.*$/gm, '').matchAll(/"(\w+)"/g)].map((m) => m[1]);
}

// Every bundled character that has a voice: skin id, display name, kind and prop.
function characters() {
  return readdirSync(DESIGN_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(DESIGN_DIR, entry.name, 'voice.json')))
    .map(({ name: id }) => {
      const { character } = readVoice(join(DESIGN_DIR, id));
      const skinFile = join(ROOT, 'skins', id, 'skin.json');
      const name = existsSync(skinFile) ? JSON.parse(readFileSync(skinFile, 'utf8')).name : undefined;
      return { id, name: name ?? id, kind: character?.kind ?? null, prop: character?.prop ?? null };
    });
}

// The word a line would use for a prop: "ice pack" -> "ice", "plasters" -> "plaster".
const propWord = (prop) => prop?.split(' ')[0].replace(/s$/, '').toLowerCase() ?? null;

function voiceProblems(voice, self, everyone) {
  const problems = [];
  const categories = lineCategories();
  const widest = (key) => Math.max(0, ...everyone.map((c) => (c[key] ?? '').length));
  const anyone = { name: widest('name'), kind: widest('kind'), prop: widest('prop') };
  const own = { name: self.name.length, kind: (self.kind ?? '').length, prop: (self.prop ?? '').length };
  const othersProps = [...new Set(everyone.map((c) => propWord(c.prop)))].filter((word) => word && word !== propWord(self.prop));

  // speaker: this character (own values) or a partner (anyone's). allowed: a partner's prop word.
  const checkText = (text, where, speaker, allowed = null) => {
    if (typeof text !== 'string' || !text.trim()) return problems.push(`${where}: empty or not text`);
    if (text !== text.trim() || /\s{2}/.test(text)) problems.push(`${where}: extra spaces in ${q(text)}`);
    for (const [, token] of text.matchAll(/\{([^{}]*)\}/g)) {
      if (!TOKENS.includes(token)) problems.push(`${where}: unknown token {${token}} in ${q(text)}`);
      else if (speaker === own && ['kind', 'prop'].includes(token) && !self[token]) {
        problems.push(`${where}: ${q(text)} uses {${token}}, but this character has none`);
      }
    }
    const width = { ...Object.fromEntries(['name', 'kind', 'prop'].map((t) => [t, speaker[t]])),
      other: anyone.name, otherKind: anyone.kind, otherProp: anyone.prop };
    const filled = text.replace(/\{(\w+)\}/g, (_, token) => 'x'.repeat(width[token] ?? 0));
    const length = Math.max(text.length, filled.length);
    if (length > MAX_LINE) {
      problems.push(`${where}: ${q(text)} is ${length} characters${filled.length > text.length ? ' with names filled in' : ''} (max ${MAX_LINE})`);
    }
    for (const word of othersProps) {
      if (word !== allowed && new RegExp(`\\b${word}`, 'i').test(text)) problems.push(`${where}: ${q(text)} mentions "${word}", another character's prop`);
    }
    const noise = text.match(NOISE);
    if (noise) problems.push(`${where}: ${q(text)} makes a noise ("${noise[0]}"); noises are off`);
  };

  for (const key of Object.keys(voice)) if (!VOICE_FIELDS.includes(key)) problems.push(`"${key}" is not a voice field`);
  if (voice.supplemental !== undefined && typeof voice.supplemental !== 'boolean') {
    problems.push('"supplemental" must be true or false');
  }

  const { character, personality, lines, chats } = voice;
  if (!isObject(character)) problems.push('"character" must be an object');
  else {
    for (const key of Object.keys(character)) if (!['kind', 'prop'].includes(key)) problems.push(`"character.${key}" is not a field`);
    for (const key of ['kind', 'prop']) {
      const value = character[key];
      if (value !== null && (typeof value !== 'string' || !value || value !== value.trim().replace(/\s+/g, ' '))) {
        problems.push(`"character.${key}" must be text or null`);
      }
    }
    if (typeof character.kind === 'string' && character.kind !== character.kind.toLowerCase()) problems.push('"character.kind" must be lowercase');
  }

  if (!isObject(personality)) problems.push('"personality" must be an object');
  else {
    for (const [key, value] of Object.entries(personality)) {
      const rule = Object.hasOwn(TRAITS, key) ? TRAITS[key] : null;
      if (!rule) problems.push(`"personality.${key}" is not a trait (${Object.keys(TRAITS).join(', ')})`);
      else if (rule === 'boolean') {
        if (typeof value !== 'boolean') problems.push(`"personality.${key}" must be true or false`);
      } else if (typeof value !== 'number' || !(value >= rule[0] && value <= rule[1])) {
        problems.push(`"personality.${key}" must be a number from ${rule[0]} to ${rule[1]}`);
      }
    }
  }

  if (!isObject(lines)) problems.push('"lines" must be an object');
  else {
    if (voice.supplemental && !Object.keys(lines).length) problems.push('a supplemental voice needs at least one line');
    for (const [category, list] of Object.entries(lines)) {
      if (!categories.includes(category)) problems.push(`"lines.${category}" is not a line category (${categories.join(', ')})`);
      if (!Array.isArray(list) || list.length === 0) {
        problems.push(`"lines.${category}" must be a list of lines`);
        continue;
      }
      list.forEach((text, i) => checkText(text, `lines.${category}[${i}]`, own));
      const repeated = list.filter((text, i) => list.indexOf(text) !== i);
      if (repeated.length) problems.push(`"lines.${category}" repeats ${repeated.map(q).join(', ')}`);
    }
  }

  const skinIds = readdirSync(join(ROOT, 'skins'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(ROOT, 'skins', entry.name, 'skin.json')))
    .map((entry) => entry.name);
  const partners = new Set(['any', ...skinIds, ...everyone.flatMap((c) => [c.id, c.kind]).filter(Boolean)]);
  if (!Array.isArray(chats)) problems.push('"chats" must be a list');
  else {
    chats.forEach((chat, i) => {
      const where = `chats[${i}]`;
      if (!Array.isArray(chat) && !isObject(chat)) return problems.push(`${where}: must be a list of lines or an object`);
      const people = (isObject(chat) && chat.people) || 2;
      const partner = (isObject(chat) && chat.with) || 'any';
      if (isObject(chat)) {
        for (const key of Object.keys(chat)) if (!['with', 'people', 'after', 'lines'].includes(key)) problems.push(`${where}: "${key}" is not a field`);
        if (chat.people !== undefined && chat.people !== 2 && chat.people !== 3) problems.push(`${where}: "people" must be 2 or 3`);
        if (chat.after !== undefined && !['nap', 'parade'].includes(chat.after)) problems.push(`${where}: "after" must be "nap" or "parade"`);
        if (!partners.has(partner)) problems.push(`${where}: "with": ${q(partner)} matches no bundled kind or skin id`);
        if (people === 3 && partner !== 'any') problems.push(`${where}: 3-person chats are always with "any"`);
      }
      const list = Array.isArray(chat) ? chat : chat.lines;
      if (!Array.isArray(list) || list.length < people) return problems.push(`${where}: needs at least ${people} lines`);
      const partnerProp = propWord(everyone.find((c) => c.id === partner)?.prop);
      list.forEach((text, j) => checkText(text, `${where}[${j}]`, j % people === 0 ? own : anyone, partnerProp));
    });
  }
  return problems;
}

// ---------------------------------------------------------------- skin.json text
function blocks(voice) {
  const column = (items, indent) => items.map((text, i) => `${indent}${q(text)}${i < items.length - 1 ? ',' : ''}`).join('\n');
  const row = (items) => `[${items.map(q).join(', ')}]`;
  const chat = (entry) => {
    if (Array.isArray(entry)) {
      const one = `    ${row(entry)}`;
      return one.length <= ROW ? one : ['    [', column(entry, '      '), '    ]'].join('\n');
    }
    const head = [
      entry.with !== undefined && `"with": ${q(entry.with)}`,
      entry.people !== undefined && `"people": ${entry.people}`,
      entry.after !== undefined && `"after": ${q(entry.after)}`,
    ].filter(Boolean);
    const one = `    { ${[...head, `"lines": ${row(entry.lines)}`].join(', ')} }`;
    if (one.length <= ROW) return one;
    return ['    {', ...head.map((h) => `      ${h},`), '      "lines": [', column(entry.lines, '        '), '      ]', '    }'].join('\n');
  };
  const { character, personality, lines, chats } = voice;
  return [
    `  "character": { "kind": ${q(character.kind)}, "prop": ${q(character.prop)} }`,
    `  "personality": { ${Object.entries(personality).map(([key, value]) => `${q(key)}: ${value}`).join(', ')} }`,
    ['  "lines": {', Object.entries(lines).map(([key, items]) => `    ${q(key)}: [\n${column(items, '      ')}\n    ]`).join(',\n'), '  }'].join('\n'),
    chats.length ? ['  "chats": [', chats.map(chat).join(',\n'), '  ]'].join('\n') : '  "chats": []',
  ];
}

/** The skin.json text from a build, with the character's voice (design/<id>/voice.json) added at the end. */
export function withVoice(skinJson, designDir) {
  if (!existsSync(join(designDir, 'voice.json'))) return skinJson;
  const id = basename(designDir);
  const voice = readVoice(designDir);
  const base = JSON.parse(skinJson);
  for (const key of ['character', 'personality', 'lines', 'chats']) {
    if (key in base) throw new Error(`design/${id}: the build already writes "${key}"; it belongs in voice.json`);
  }
  const self = { id, name: base.name ?? id, kind: voice.character?.kind ?? null, prop: voice.character?.prop ?? null };
  const everyone = [...characters().filter((c) => c.id !== id), self];
  const problems = voiceProblems(voice, self, everyone);
  if (problems.length) throw new Error(`design/${id}/voice.json:\n  - ${problems.join('\n  - ')}`);

  const end = /\n\}\n*$/;
  if (!end.test(skinJson)) throw new Error(`design/${id}: skin.json text must end with "}"`);
  const text = skinJson.replace(end, `,\n${blocks(voice).join(',\n')}\n}\n`);
  const merged = JSON.parse(text);
  for (const key of Object.keys(base)) {
    if (q(merged[key]) !== q(base[key])) throw new Error(`design/${id}: adding the voice changed "${key}"`);
  }
  return text;
}

// ---------------------------------------------------------------- check (CLI)
async function appParser() {
  const ts = createRequire(join(ROOT, 'package.json'))('typescript');
  const dir = mkdtempSync(join(tmpdir(), 'ponkotsu-voice-'));
  try {
    for (const name of ['types', 'manifest']) {
      const source = readFileSync(join(ROOT, 'src', 'skins', `${name}.ts`), 'utf8');
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      writeFileSync(join(dir, `${name}.mjs`), outputText.replace(/(from\s+["'])\.\/types(["'])/g, '$1./types.mjs$2'));
    }
    return (await import(pathToFileURL(join(dir, 'manifest.mjs')).href)).parseManifest;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function check() {
  const parseManifest = await appParser();
  const categories = lineCategories();
  const everyone = characters();
  const problems = [];
  console.log('skin         kind         prop       lines  chats (3-way, with someone)  per category  parser');
  for (const c of everyone) {
    const voice = readVoice(join(DESIGN_DIR, c.id));
    const text = readFileSync(join(ROOT, 'skins', c.id, 'skin.json'), 'utf8');
    const { manifest, errors, warnings } = parseManifest(text);
    errors.forEach((e) => problems.push(`${c.id}: parser error: ${e}`));
    warnings.forEach((w) => problems.push(`${c.id}: parser warning: ${w}`));
    if (manifest) {
      for (const file of new Set(Object.values(manifest.states).flat())) {
        if (!existsSync(join(ROOT, 'skins', c.id, file))) problems.push(`${c.id}: missing pose ${file}`);
      }
    }

    const written = JSON.parse(text);
    for (const key of ['character', 'personality', 'lines', 'chats']) {
      if (q(written[key]) !== q(voice[key])) problems.push(`${c.id}: skin.json "${key}" differs from voice.json (run node design/${c.id}/build.mjs)`);
    }
    voiceProblems(voice, c, everyone).forEach((p) => problems.push(`${c.id}: ${p}`));

    const counts = categories.map((k) => voice.lines[k]?.length ?? 0);
    categories.forEach((k, i) => {
      const [target, max] = WANTED[k] ?? WANTED.default;
      // Supplemental voices rely on the engine's shared lines for the other situations.
      const min = voice.supplemental ? 0 : target;
      if (counts[i] < min || counts[i] > max) problems.push(`${c.id}: "${k}" has ${counts[i]} lines (wanted ${min}-${max})`);
    });
    const kept = manifest ? Object.values(manifest.lines ?? {}).reduce((n, list) => n + list.length, 0) : 0;
    const total = counts.reduce((a, b) => a + b, 0);
    if (manifest && kept !== total) problems.push(`${c.id}: the parser kept ${kept} of ${total} lines`);
    if (manifest && (manifest.chats ?? []).length !== voice.chats.length) problems.push(`${c.id}: the parser kept ${(manifest.chats ?? []).length} of ${voice.chats.length} chats`);

    const threeWay = voice.chats.filter((x) => isObject(x) && x.people === 3).length;
    const specific = voice.chats.filter((x) => isObject(x) && x.with && x.with !== 'any').length;
    console.log(`${c.id.padEnd(12)} ${String(c.kind).padEnd(12)} ${String(c.prop).padEnd(10)} ${String(total).padStart(5)}  ` +
      `${String(voice.chats.length).padStart(5)} (${threeWay}, ${specific})`.padEnd(29) +
      `${Math.min(...counts)}-${Math.max(...counts)}`.padEnd(14) + `${errors.length} errors, ${warnings.length} warnings`);
  }
  if (problems.length) {
    console.error(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log(`\nall ${everyone.length} voices OK: every category within its range, skin.json up to date, 0 parser warnings`);
  }
}

const invoked = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (invoked) await check();
