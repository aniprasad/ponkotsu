import { dispatchWindow, domLog } from "./env";
import { createHash } from "node:crypto";
import { errorsSeen, skins, start } from "./setup";

// Like trace (needs a seed), but every 15 s it also does something natural life rarely covers: pokes, throws,
// gentle drops, bonks, resizes, size changes, add/remove, parades, chats, pause, away/back. The scenario's own
// choices are fixed (no Math.random), so the seeded stream is only consumed by the engine. Hashes the state every
// 0.5 s. SIM_MINUTES (run.mjs --minutes, default 20).
if (!process.env.SIM_SEED) throw new Error("set a seed (--seed 3): an unseeded trace can't be compared");
const { engine, debug, W, said, run } = start(["ice-pack", "capybara", "rubber-duck", "pixel", "mallard"]);
debug.setNight(0);
const hash = createHash("sha256");
const minutes = Number(process.env.SIM_MINUTES ?? 20);
let lines = 0;
const snap = () => {
  for (const d of W.ducks as any[]) {
    hash.update(`${d.id}|${d.activity}|${d.x}|${d.y}|${d.vx}|${d.vy}|${d.meter}|${d.bubble.visible ? d.lastLine : ""};`);
  }
  hash.update(`chats:${W.chats.size}|parade:${W.parade?.phase ?? "-"}|dom:${domLog.writes}|`);
  for (; lines < said.length; lines++) hash.update(`said:${said[lines].t}:${said[lines].skin}:${said[lines].text};`);
};
const step = (seconds: number) => {
  for (let i = 0; i < Math.round(seconds * 2); i++) {
    run(0.5);
    snap();
  }
};
const ev = (x: number, y: number, extra: Record<string, unknown> = {}) => ({
  button: 0,
  buttons: 1,
  isPrimary: true,
  pointerId: 1,
  clientX: x,
  clientY: y,
  preventDefault() {},
  ...extra,
});
const duck = (i: number) => W.ducks[i % W.ducks.length] as any;
const poke = (i: number) => {
  const d = duck(i);
  const h = d.headOnScreen();
  d.view.el.dispatch("pointerdown", ev(h.x, h.y));
  dispatchWindow("pointerup", ev(h.x, h.y, { buttons: 0 }));
};
/** Picks one up and moves it by (dx, dy) in `n` steps of 1/60 s; `still` seconds without moving before the release. */
const fling = (i: number, dx: number, dy: number, n: number, still: number) => {
  const d = duck(i);
  const h = d.headOnScreen();
  d.view.el.dispatch("pointerdown", ev(h.x, h.y));
  for (let k = 1; k <= n; k++) {
    dispatchWindow("pointermove", ev(h.x + (dx * k) / n, h.y + (dy * k) / n));
    run(1 / 60);
  }
  if (still > 0) run(still);
  dispatchWindow("pointerup", ev(h.x + dx, h.y + dy, { buttons: 0 }));
};
const actions: ((k: number) => void)[] = [
  (k) => poke(k),
  (k) => fling(k, 300, -400, 12, 0), // a throw up and right
  (k) => fling(k + 1, -200, -300, 20, 0.4), // a gentle drop from up high
  (k) => debug.throwAt(k % W.ducks.length, (k + 2) % W.ducks.length),
  () => debug.setWidth(1800),
  () => debug.setWidth(null),
  () => engine.setOptions({ sizeScale: 1.3 }),
  () => engine.setOptions({ sizeScale: 1 }),
  () => engine.removeDuck(),
  () => engine.addDuck(skins["fluff"]),
  (k) => debug.trigger(k % W.ducks.length, "parade"),
  () => debug.meet(0, 1),
  (k) => debug.trigger(k % W.ducks.length, "drop"),
  () => {
    engine.setPaused(true);
    run(2);
    engine.setPaused(false);
  },
  (k) => fling(k + 3, 600, 0, 6, 0), // a fast sideways throw into a wall
  () => engine.setUserIdle(1000),
  () => engine.setUserIdle(0),
  (k) => debug.trigger(k % W.ducks.length, "headache"),
];
step(6);
let k = 0;
for (let s = 6; s < minutes * 60; s += 15) {
  actions[k % actions.length](k);
  k++;
  step(15);
}
engine.destroy();
console.log(
  JSON.stringify({ seed: process.env.SIM_SEED, minutes, actions: k, linesSaid: said.length, final: hash.digest("hex").slice(0, 16), errors: errorsSeen.slice(0, 3) }),
);
