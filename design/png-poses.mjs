import { writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageSize } from './image-size.mjs';
import { withVoice } from './voice.mjs';

// Frame 1 is the neutral pose between the two extremes.
const cycle = (pose) => [1, 2, 1, 3].map((i) => `poses/${pose}-${i}.png`);
const states = {
  idle: cycle('idle'),
  blink: 'poses/blink.png',
  walk: [1, 2, 3, 4].map((i) => `poses/walk-${i}.png`),
  talk: 'poses/talk.png',
  confused: 'poses/confused.png',
  held: cycle('held'),
  headache: cycle('headache'),
  sleep: cycle('sleep'),
};

/** The supplied poses are the originals. Rebuild only their manifest. */
export function buildFromPoses(url, { walkFps, ...skin }) {
  const design = dirname(fileURLToPath(url));
  const dir = join(design, '..', '..', 'skins', basename(design));
  const canvas = imageSize(join(dir, states.idle[0]));
  for (const file of new Set(Object.values(states).flat())) {
    const { width, height } = imageSize(join(dir, file));
    if (width !== canvas.width || height !== canvas.height) {
      throw new Error(`${skin.name}: ${file} has a different canvas from idle`);
    }
  }
  const fps = { idle: 1.25, walk: walkFps, held: 6, headache: 6, sleep: 1.25 };
  const manifest = { ...skin, facing: 'left', states, fps };
  writeFileSync(join(dir, 'skin.json'), withVoice(JSON.stringify(manifest, null, 2), design));
}
