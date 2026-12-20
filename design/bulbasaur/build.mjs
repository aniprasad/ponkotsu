import { buildFromPoses } from '../png-poses.mjs';

const idle = [[37, 145], [145, 151]];
buildFromPoses(import.meta.url, {
  name: 'Bulbasaur',
  height: 100.2,
  anchor: [150, 277],
  grab: [104, 98],
  walkFps: 6,
  eyes: {
    color: '#fffdf9', radius: 3, range: 2.2,
    positions: {
      idle, walk: idle,
      talk: [[37, 142], [145, 148]],
      confused: [[38.12, 136.97], [144.24, 157.94]],
      held: [[37, 139], [145, 145]],
    },
  },
});
