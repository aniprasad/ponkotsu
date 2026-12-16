import { domLog } from "./env";
import { createHash } from "node:crypto";
import { errorsSeen, start } from "./setup";

// Natural life, hashed. With a seed (see env.ts) a run is reproducible, so two versions of the engine given the
// same seed produce the same trace if they behave identically:
//   node tools/sim/run.mjs trace --seed 42   (before and after a change)   -> compare "final" (and "minutes10").
// The trace hashes, every simulated second: each character's activity, exact x/y, meter, bubble text, plus open
// chats, the parade phase and the number of DOM writes so far (so rendering changes count too); also every line
// said. Any change in behaviour, drawing or random draws changes the hash.
// SIM_MINUTES (run.mjs --minutes, default 30). SIM_OPTIONS traces non-default options (see setup.ts).
if (!process.env.SIM_SEED) throw new Error("set a seed (--seed 42): an unseeded trace can't be compared");
const { engine, debug, W, said, run } = start(["ice-pack", "capybara", "rubber-duck", "pixel", "mallard"]);
debug.setNight(0);
const hash = createHash("sha256");
const minutes = Number(process.env.SIM_MINUTES ?? 30);
const marks: string[] = [];
let lines = 0;
for (let m = 0; m < minutes; m++) {
  for (let s = 0; s < 60; s++) {
    run(1);
    for (const d of W.ducks as any[]) {
      hash.update(`${d.id}|${d.activity}|${d.x}|${d.y}|${d.meter}|${d.bubble.visible ? d.lastLine : ""};`);
    }
    hash.update(`chats:${W.chats.size}|parade:${W.parade?.phase ?? "-"}|dom:${domLog.writes}|`);
    for (; lines < said.length; lines++) hash.update(`said:${said[lines].t}:${said[lines].skin}:${said[lines].text};`);
  }
  marks.push(hash.copy().digest("hex").slice(0, 10));
}
engine.destroy();
console.log(
  JSON.stringify({
    seed: process.env.SIM_SEED,
    minutes,
    linesSaid: said.length,
    final: hash.digest("hex").slice(0, 16),
    minutes10: marks.filter((_, i) => (i + 1) % 10 === 0),
    errors: errorsSeen.slice(0, 3),
  }),
);
