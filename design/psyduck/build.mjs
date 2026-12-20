import { buildFromPoses } from '../png-poses.mjs';

const idle = [[110, 134], [206, 142]];
buildFromPoses(import.meta.url, {
  name: 'Psyduck',
  height: 96,
  anchor: [187, 442],
  grab: [174, 102],
  walkFps: 6,
  eyes: {
    color: '#332638', radius: 4.8, range: 7.3,
    positions: {
      idle, walk: idle,
      talk: [[110, 129], [206, 137]],
      confused: [[120.34, 124.58], [213.91, 147.5]],
      held: [[110, 129], [206, 137]],
    },
  },
});
