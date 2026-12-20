// Focused, event-driven checks for the things the long traces can't assert.
import { dispatchWindow } from "./env";
import assert from "node:assert/strict";
import { errorsSeen, makeSkin, pointer, skins, start } from "./setup";
import { DUCK_LIMITS } from "../../src/engine/types";
import { loadSettings, recordBest } from "../../src/settings";

const owl = makeSkin("night-owl");
const corgi = makeSkin("corgi-pup");
owl.chats = owl.chats.filter((c) => c.with === "fluff");
corgi.chats = corgi.chats.filter((c) => c.after === "parade");
const helper = makeSkin("fluff", { personality: { comforting: 3 } });
const { engine, debug, W, park, run, said, gameChanges } = start([owl, helper, corgi, "fluff"]);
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
const screens = [0, 960].map((x) => {
  const rect = { x, y: 0, width: 960, height: W.floor() };
  return { id: String(x), primary: x === 0, scale: 1, workArea: rect, bounds: rect };
});
debug.setScreens(screens);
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
assert.deepEqual(gameChanges, []);
engine.setToss(true);
assert.ok(!engine.hitTest(W.toss.target, W.floor() - 30));
function pull(duck = a, dx = -90) {
  const { x, y } = duck.headOnScreen();
  duck.view.el.dispatch("pointerdown", pointer(x, y));
  dispatchWindow("pointermove", pointer(x + dx, y));
  run(1 / 60);
  return pointer(x + dx, y, 0);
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
assert.deepEqual(gameChanges[1], { id: "toss", score: 0, throws: 1, lastThrow: 0 });
assert.deepEqual(gameChanges.at(-1), { id: "toss", score: 6, throws: 1, lastThrow: 6 });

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
assert.deepEqual(gameChanges.at(-1), { id: "crownTag", score: 3, streak: 1 });
assert.equal(tag.target, second);
engine.setPaused(false);
run(2.2);
assert.equal(tag.streak, 0);
assert.deepEqual(gameChanges.at(-1), { id: "crownTag", score: 3, streak: 0 });
assert.equal(tag.target, first);
assert.ok(engine.removeDuck(first.id));
assert.equal(tag.target, second);
engine.setCrownTag(false);
assert.equal(tag.board.parent, null);
engine.setCrownTag(true);
assert.equal(W.crownTag.score, 0);

// Penalty Shootout: a keeper is scenery, never an extra player or hit area.
const player = W.ducks[0];
const startRound = gameChanges.length;
const round = (score: number, shots: number) => ({ id: "penalty", score, shots, finished: shots === 5 });
park([150]);
const crown = W.crownTag;
engine.setGame("penalty");
const penalty = W.penalty;
assert.equal(crown.board.parent, null);
assert.ok(!engine.isCrownTagEnabled() && !engine.isTossEnabled());
assert.equal(engine.duckCount(), 1);
assert.ok(!engine.hitTest(penalty.target, W.floor() - 40));
assert.equal(penalty.eyes.childElementCount, player.skin.states.idle.eyes.length);
const original = player.skin;
engine.setDuckSkin(player.id, skins.pixel);
assert.ok(!penalty.glance.hidden && !penalty.eyes.childElementCount);
engine.setDuckSkin(player.id, original);
engine.game()!.score = 99;
assert.deepEqual(engine.game(), round(0, 0));
engine.setGame("penalty");
engine.setToss(false);
engine.setCrownTag(false);

// Pokes, other falls, cancelled pulls and changes of screen must never consume shots.
poke(player);
assert.ok(player.meter > 0);
debug.launch(0, penalty.target + 50, W.floor() - 100);
run(1);
park([150]);
debug.launch(0, 150, W.floor() - 100);
dispatchWindow("pointerup", pull(player, -2));
run(1);
dispatchWindow("pointercancel", pull(player));
run(1);
pull(player);
engine.setPaused(true);
assert.equal(player.view.el.captured, null);
engine.setPaused(false);
run(1);
const cancelled = pull(player);
debug.setWidth(1000);
dispatchWindow("pointerup", cancelled);
assert.ok(penalty.landing.hidden && penalty.dots.every((dot: HTMLElement) => dot.hidden));
run(1);
assert.deepEqual(gameChanges.slice(startRound), [round(0, 0)]);

// At x=150 on this screen, an 84px pull lands left of centre, 93px right.
function shoot(open: boolean): void {
  const right = open ? penalty.side < 0 : penalty.side > 0;
  const up = pull(player, right ? -93 : -84);
  const marker = Number.parseFloat(penalty.landing.style.left) + penalty.area.x0;
  assert.ok(!penalty.landing.hidden && Math.abs(marker - penalty.target) < penalty.width / 2);
  assert.equal(marker > penalty.target, right);
  dispatchWindow("pointerup", up);
}
park([150]);
debug.setWidth(960);
shoot(true);
run(0.1);
engine.setPaused(true);
const midDive = penalty.keeper.style.props.get("transform");
run(2);
assert.equal(penalty.keeper.style.props.get("transform"), midDive);
assert.deepEqual(engine.game(), round(0, 0));
engine.setPaused(false);
run(2);
assert.deepEqual(engine.game(), round(1, 1));
park([150]);
shoot(false);
run(2);
assert.match(penalty.label.textContent, /Saved/);
park([150]);
dispatchWindow("pointerup", pull(player, -78)); // Short, then slides into the goal.
run(2);
assert.match(penalty.label.textContent, /Wide/);
park([150]);
dispatchWindow("pointerup", pull(player, -135)); // Wall bounce.
run(2);

// Move to a second display, then finish the round and leave the final score in place.
debug.setScreens(screens);
debug.launch(0, 1110, W.floor() - 5);
run(1);
park([1110]);
shoot(true);
assert.equal(penalty.area.id, "960");
run(2);
assert.match(penalty.label.textContent, /Full time/);
dispatchWindow("pointerup", pull(player));
run(3);
assert.deepEqual(engine.game(), round(2, 5));
assert.deepEqual(gameChanges.slice(startRound), [
  round(0, 0), round(1, 1), round(1, 2), round(1, 3), round(1, 4), round(2, 5),
]);

// Replay with five players, shooting from the right. Only the keeper can block the goal.
debug.setScreens(null);
engine.setGame("penalty");
assert.equal(penalty.board.parent, null);
const replay = W.penalty;
for (const id of ["bulbasaur", "charmander", "squirtle", "psyduck"]) assert.ok(engine.addDuck(makeSkin(id)));
run(3);
park([810, 600, 450, 285, 175]);
debug.setWidth(960);
dispatchWindow("pointerup", pull(player, replay.side < 0 ? 84 : 93));
run(2);
assert.deepEqual(engine.game(), round(1, 1));

// Removal, resizing and switching games disarm both pulls and unresolved shots.
park([150, 300, 450, 600, 750]);
const held = W.ducks[4];
pull(held);
assert.ok(engine.removeDuck(held.id));
assert.equal(held.view.el.captured, null);
dispatchWindow("pointerup", pull(player));
run(0.1);
debug.setWidth(1000);
run(2);
dispatchWindow("pointerup", pull(player));
assert.ok(engine.removeDuck(player.id));
run(2);
assert.deepEqual(engine.game(), round(1, 1));
pull(W.ducks[0]);
engine.setToss(true);
assert.equal(replay.board.parent, null);
assert.deepEqual(engine.game(), { id: "toss", score: 0, throws: 0, lastThrow: 0 });
engine.setGame(null);
assert.equal(gameChanges.at(-1), null);
engine.setGame("penalty");
const board = W.penalty.board;
pull(W.ducks[0]);
const last = W.ducks[0];
engine.destroy();
assert.equal(last.view.el.captured, null);
assert.equal(board.parent, null);
assert.equal(engine.game(), null);

// Follow the score events through an older save, a lower-scoring replay and a restart.
let saved = JSON.stringify({ version: 2, ducks: ["fluff", "fluff"] });
Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } },
});
const settings = loadSettings(DUCK_LIMITS);
for (const game of gameChanges) if (game) recordBest(settings, game);
const restored = loadSettings(DUCK_LIMITS);
assert.deepEqual(restored.bests, { toss: 6, crownTag: 2, penalty: 2 });
assert.deepEqual(restored.ducks, ["fluff", "fluff"]);
assert.deepEqual(errorsSeen, []);
console.log(JSON.stringify({ friends: true, toss: true, crownTag: true, penalty: true, errors: errorsSeen }));
