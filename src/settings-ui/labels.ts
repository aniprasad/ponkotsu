/** Friendly names for the settings window's "Your lines". */
import type { LineCategory, LineToken } from "../skins/types";

/** Every line category, by what the user would call it. Keep in sync with `LINE_CATEGORIES`. */
export const CATEGORY_LABELS = {
  muse: "Thinking to itself",
  confused: "Confused moments",
  wakeUp: "Waking up",
  headache: "During a headache",
  recovered: "Feeling better",
  lateNight: "Late at night",
  welcomeBack: "Welcome back",
  breakNudge: "Break reminder",
  poke: "When poked",
  annoyed: "Poked too often",
  headachePoke: "Poked during a headache",
  wakeStartled: "Poked awake",
  pickup: "Picked up",
  thrown: "Thrown",
  oof: "Hard landing",
  bye: "Saying goodbye",
  greet: "Greeting a newcomer",
  greetReply: "Answering a greeting",
  comfort: "Comforting a friend",
  comforted: "Being comforted",
  bump: "Bumping into someone",
  bonked: "Hit by a thrown friend",
  cheer: "Cheering a throw",
  yawn: "Catching a yawn",
  lead: "Leading follow-the-leader",
  follow: "Joining follow-the-leader",
  lost: "Leader gets lost",
  tiptoe: "Tiptoeing past a sleeper",
  partnerLeft: "When a chat partner leaves",
  windowLand: "Landing on a window",
  windowMuse: "Up on a window",
  windowRide: "Riding a moving window",
  windowFall: "Falling off a window",
  windowHop: "Hopping down from a window",
  windowClimb: "Climbing onto a window",
} satisfies Record<LineCategory, string>;

/** How the categories are grouped in the menu. Categories missing here are listed under "More". */
export const CATEGORY_GROUPS: readonly { label: string; categories: readonly LineCategory[] }[] = [
  {
    label: "On its own",
    categories: ["muse", "confused", "wakeUp", "headache", "recovered", "lateNight", "welcomeBack", "breakNudge"],
  },
  {
    label: "With you",
    categories: ["poke", "annoyed", "headachePoke", "wakeStartled", "pickup", "thrown", "oof", "bye"],
  },
  {
    label: "With friends",
    categories: [
      "greet",
      "greetReply",
      "comfort",
      "comforted",
      "bump",
      "bonked",
      "cheer",
      "yawn",
      "lead",
      "follow",
      "lost",
      "tiptoe",
      "partnerLeft",
    ],
  },
  {
    label: "On windows",
    categories: ["windowClimb", "windowLand", "windowMuse", "windowRide", "windowFall", "windowHop"],
  },
];

/** What each placeholder becomes. */
export const TOKEN_HELP = {
  name: "its name",
  kind: "what it is",
  prop: "its headache prop",
  other: "the other character's name",
  otherKind: "what the other character is",
  otherProp: "the other character's prop",
} satisfies Record<LineToken, string>;
