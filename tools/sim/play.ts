// Focused, event-driven checks for the things the long traces can't assert.
import { dispatchWindow } from "./env";
import assert from "node:assert/strict";
import { errorsSeen, makeSkin, pointer, skins, start } from "./setup";

const owl = makeSkin("night-owl");
const corgi = makeSkin("corgi-pup");
owl.chats = owl.chats.filter((c) => c.with === "fluff");
corgi.chats = corgi.chats.filter((c) => c.after === "parade");
const helper = makeSkin("fluff", { personality: { comforting: 3 } });
const { engine, debug, W, park, run, said } = start([owl, helper, corgi, "fluff"]);
debug.setNight(0);
run(5);

function withRoll<T>(roll: number, fn: () => T): T {
  const random = Math.random;
  try {
    Math.random = () => roll;
    return fn();
  } finally {
    Math.random = random;
  }
}

// Pick the first eligible script. Everything after that (walking, dialogue, actions) runs normally.
function meet(a: number, b: number): void {
  assert.ok(withRoll(0, () => debug.meet(a, b)));
}

function finish(): void {
  for (let i = 0; i < 200 && W.chats.size; i++) run(0.1);
  assert.equal(W.chats.size, 0);
}

const [a, b, c, twin] = W.ducks;
park([500, 600, 1900, 2100]);
meet(0, 1);
run(2);
debug.trigger(1, "poke");
run(2);
assert.equal(W.chats.size, 0);
assert.notEqual(a.activity, "sleep");
park([500, 600, 1900, 2100]);
meet(0, 1);
finish();
assert.equal(a.activity, "sleep");
assert.equal(b.activity, "sleep");

park([1900, 2100, 500, 600]);
W.coolDown("parade", 0);
meet(2, 3);
finish();
assert.equal(W.parade?.leader, c);
assert.ok(twin.isParading() && !a.isParading());

// Help is remembered by the right Fluff even when two of them are out.
park([500, 600, 2100, 1900]);
debug.trigger(0, "headache");
run(7);
assert.ok(a.comfortedUntil > W.now);
park([500, 600, 2100, 1900]);
assert.equal(W.social.reunion(a, twin, []), null);
const from = said.length;
meet(0, 1);
finish();
assert.ok(said.slice(from).some((line) => line.skin === owl.id && line.text.includes("my head hurt")));
park([500, 600, 2100, 1900]);
W.coolDownPair(a, b, [0, 0]);
W.coolDownPair(a, c, [60, 60]);
const choices = Array.from({ length: 10 }, (_, i) => withRoll((i + 0.5) / 10, () => W.social.companion(a)));
assert.ok(choices.filter((d) => d === b).length > 5 && choices.includes(twin));
const joke = withRoll(0, () => W.social.reunion(a, b, []));
assert.ok(joke && withRoll(0, () => W.social.reunion(b, a, []))?.lines === joke.lines);
assert.equal(withRoll(0, () => W.social.reunion(a, b, [joke.key])), null);
assert.ok(engine.removeDuck(b.id));
assert.equal(withRoll(0, () => W.social.reunion(a, b, [])), null);
assert.ok(engine.removeDuck(c.id) && engine.removeDuck(twin.id));
assert.ok(!engine.removeDuck(a.id));

debug.setWidth(960);
debug.setScreens([0, 960].map((x) => {
  const rect = { x, y: 0, width: 960, height: W.floor() };
  return { id: String(x), primary: x === 0, scale: 1, workArea: rect, bounds: rect };
}));
debug.launch(0, 1110, W.floor() - 5);
run(1);
park([1110]);
const guest = engine.addDuck(skins.capybara, a.id);
run(2.5);
assert.ok(a.x > 960 && W.ducks[1].surface === a.surface);
assert.ok(Math.abs(W.ducks[1].x - a.x) < 150);
assert.equal(a.chat?.members[1].id, guest);
assert.ok(engine.removeDuck(guest));
debug.setScreens(null);
run(3);

// A window under the descending arc must not catch the shot.
debug.setWindows([{ id: 1, eligible: true, rect: { x: 410, y: W.floor() - 105, width: 480, height: 100 } }]);
park([150]);
engine.setToss(true);
assert.ok(!engine.hitTest(W.toss.target, W.floor() - 30));
function pull() {
  const { x, y } = a.headOnScreen();
  a.view.el.dispatch("pointerdown", pointer(x, y));
  dispatchWindow("pointermove", pointer(x - 90, y));
  run(1 / 60);
  return pointer(x - 90, y, 0);
}
const up = pull();
const dots = W.toss.dots.filter((dot: HTMLElement) => !dot.hidden);
assert.ok(dots.length > 5);
const [x, y] = dots[Math.floor(dots.length / 2)].style.transform.match(/-?[\d.]+/g).map(Number);
dispatchWindow("pointerup", up);
let closest = Infinity;
run(1.6, () => {
  const centre = a.y - (a.metrics.anchor.y - a.metrics.top) / 2;
  closest = Math.min(closest, Math.hypot(a.x - x, centre - y));
});
assert.ok(closest < 14, `shot missed its guide by ${closest}px`);
assert.equal(W.toss.score, 6);
assert.equal(W.toss.standing, 0);
run(2);
assert.equal(W.toss.standing, 6);
assert.equal(W.toss.score, 6);

pull();
engine.setPaused(true);
assert.equal(W.toss.throws, 1);
assert.ok(!engine.hitTest(a.x, a.y - 10));
engine.setPaused(false);
run(1);
pull();
engine.setToss(false);
assert.equal(a.view.el.captured, null);
run(1);
function poke(duck: typeof a) {
  const { x, y } = duck.headOnScreen();
  duck.view.el.dispatch("pointerdown", pointer(x, y));
  dispatchWindow("pointerup", pointer(x, y, 0));
}
poke(a);
assert.ok(a.meter > 0);

// Solo Crown Tag waits for a landing, then for a fresh crown between hits.
assert.ok(!engine.isCrownTagEnabled());
debug.setWindows([]);
debug.trigger(0, "arrive");
engine.setCrownTag(true);
const solo = W.crownTag;
assert.equal(solo.target, null);
run(3);
assert.equal(solo.target, a);
assert.ok(!engine.hitTest(solo.crownBox.left + 5, solo.crownBox.top + 2));
poke(a);
assert.equal(solo.score, 1);
assert.equal(solo.target, null);
poke(a);
assert.equal(solo.score, 1);
assert.equal(solo.streak, 0);
run(2);
assert.equal(solo.target, a);
const drop = pull();
assert.equal(a.activity, "held");
dispatchWindow("pointerup", drop);
assert.equal(a.activity, "fall");
assert.equal(solo.score, 1);
assert.equal(engine.duckCount(), 1);

// Switch games both ways. Same skin, two different players.
engine.setToss(true);
assert.ok(!engine.isCrownTagEnabled() && engine.isTossEnabled());
assert.equal(solo.board.parent, null);
engine.addDuck(a.skin);
run(3);
park([140, 780]);
engine.setCrownTag(true);
assert.ok(engine.isCrownTagEnabled() && !engine.isTossEnabled());
const tag = W.crownTag;
const first = tag.target;
const second = first === a ? W.ducks[1] : a;
poke(first);
assert.equal(tag.target, second);
poke(second);
assert.equal(tag.target, first);
assert.equal(tag.streak, 2);
const meter = second.meter;
poke(second);
assert.ok(second.meter > meter);
assert.equal(tag.score, 2);
assert.equal(tag.streak, 0);
poke(first);
run(1);
engine.setPaused(true);
run(6);
poke(second);
assert.equal(tag.score, 3);
assert.equal(tag.streak, 1);
assert.equal(tag.target, second);
engine.setPaused(false);
run(2.2);
assert.equal(tag.streak, 0);
assert.equal(tag.target, first);
assert.ok(engine.removeDuck(first.id));
assert.equal(tag.target, second);
engine.setCrownTag(false);
assert.equal(tag.board.parent, null);
engine.setCrownTag(true);
assert.equal(W.crownTag.score, 0);
engine.destroy();
assert.ok(!engine.isCrownTagEnabled());
assert.deepEqual(errorsSeen, []);
console.log(JSON.stringify({ friends: true, toss: true, crownTag: true, errors: errorsSeen }));
