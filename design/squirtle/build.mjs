import { buildFromPoses } from '../png-poses.mjs';

const idle = [[101, 73], [192, 68]];
buildFromPoses(import.meta.url, {
  name: 'Squirtle',
  height: 96.23,
  anchor: [168, 404],
  grab: [166, 45],
  walkFps: 7,
  eyes: {
    color: '#ffffff', radius: 3.5, range: 1.9,
    positions: {
      idle, walk: idle,
      talk: [[101, 68], [192, 63]],
      confused: [[87.13, 86.46], [175.88, 65.74]],
      held: [[101, 67], [192, 62]],
    },
  },
});
