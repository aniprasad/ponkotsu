import type { GameId, GameState } from "../engine/types";
import type { GameSummary, SettingsChange, SettingsSkin, SettingsState } from "../ipc";
import { byId, icon } from "./dom";
import { portrait } from "./portrait";

const GAMES = ["crownTag", "toss", "penalty"] as const;
const NAMES: Record<GameId, string> = {
  crownTag: "Crown Tag",
  toss: "Taskbar Toss",
  penalty: "Penalty Shootout",
};

function progress(game: GameState): string {
  switch (game.id) {
    case "toss":
      return `${game.score} ${game.score === 1 ? "cup" : "cups"} · ${game.throws} ${game.throws === 1 ? "throw" : "throws"}`;
    case "crownTag":
      return `Score ${game.score} · Streak ${game.streak}`;
    case "penalty":
      return game.finished ? `Final score: ${game.score} of 5` : `Goals ${game.score} · Shots ${game.shots} of 5`;
  }
}

export function setUpGames(send: (change: SettingsChange) => void) {
  let active: GameId | null = null;
  let paused = false;
  let hasPlayers = false;
  let portraits: readonly SettingsSkin[] = [];
  const replay = byId<HTMLButtonElement>("replay");
  const status = byId("status-text");
  const cards = GAMES.map((id) => {
    const play = byId<HTMLButtonElement>(`play-${id}`);
    play.addEventListener("click", () => send({ type: "set-game", game: active === id ? null : id }));
    return { id, play, card: byId(`game-${id}`), best: byId(`best-${id}`), score: byId(`score-${id}`) };
  });
  replay.addEventListener("click", () => send({ type: "set-game", game: "penalty" }));

  function scores({ game, bests }: GameSummary): void {
    active = game?.id ?? null;
    const name = active ? NAMES[active] : "";
    const text = paused ? (name ? `${name} paused` : "Paused") : name || "Running";
    if (status.textContent !== text) {
      status.textContent = text;
      const indicator = byId("status");
      indicator.title = text;
      indicator.setAttribute("aria-label", text);
      indicator.classList.toggle("in-game", !!active);
    }
    for (const { id, play, card, best, score } of cards) {
      const playing = id === active;
      card.classList.toggle("live", playing);
      const action = playing ? "Stop" : active ? "Switch to this game" : "Play";
      if (play.textContent !== action || !play.firstElementChild) {
        play.replaceChildren(icon(playing ? "stop" : "play"), action);
        play.classList.toggle("primary", !playing);
        play.classList.toggle("strong", playing);
        play.setAttribute("aria-label", `${playing ? "Stop" : "Play"} ${NAMES[id]}`);
      }
      play.disabled = !playing && (paused || !hasPlayers);
      best.textContent = id === "crownTag" ? String(bests[id]) : `${bests[id]} of ${id === "toss" ? 6 : 5}`;
      score.hidden = !playing;
      if (game && playing) score.textContent = progress(game);
    }
    replay.hidden = game?.id !== "penalty" || !game.finished;
    replay.disabled = paused || !hasPlayers;
    byId("game-help").textContent = !hasPlayers
      ? "Add a character to play."
      : paused
        ? "Resume your pets to play. You can still stop a paused game."
        : "Play on your desktop, even with Settings closed. Your personal bests stay on this computer.";
  }

  return {
    scores,
    render(state: SettingsState, skins: readonly SettingsSkin[]) {
      paused = state.paused;
      hasPlayers = state.ducks.length > 0;
      if (portraits !== skins) {
        portraits = skins;
        const skin = (id: string) => skins.find((s) => s.id === id) ?? skins[0];
        byId("cast-crownTag").replaceChildren(
          portrait(skin("tree-frog")),
          portrait(skin("corgi-pup")),
          portrait(skin("red-panda")),
        );
        byId("cast-toss").replaceChildren(portrait(skin("ice-pack"), "held"));
        byId("cast-penalty").replaceChildren(portrait(skin("penguin")));
      }
      scores(state);
    },
  };
}
