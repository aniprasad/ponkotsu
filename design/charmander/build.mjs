import { buildFromPoses } from '../png-poses.mjs';

const idle = [[55.5, 89], [156, 81]];
buildFromPoses(import.meta.url, {
  name: 'Charmander',
  height: 96,
  anchor: [152, 403],
  grab: [118, 43],
  walkFps: 7.5,
  eyes: {
    color: '#fffefa', radius: 4.5, range: 2.6,
    positions: {
      idle, walk: idle,
      talk: [[55.5, 85], [156, 77]],
      confused: [[73.25, 78.15], [173.21, 91.22]],
      held: [[55.5, 83], [156, 75]],
    },
  },
});
