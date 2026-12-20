/**
 * Every behaviour knob in one place. Times are in seconds, distances in CSS
 * px, speeds in px/s and angles in degrees. `[min, max]` pairs are random
 * ranges. Lines live in `phrases.ts`.
 *
 * Each character's personality (skin.json) scales some of these: `pace`
 * walking speeds, `sleepiness` nap timing and yawning, `sensitivity` the
 * headache meter gains, `chattiness` how often it talks and socialises,
 * `bounciness` hops, squash and bounces, `heights` window climbs and stays,
 * `comforting` comfort visits, `leading` parades, `clumsiness` (0 by
 * default) trips and stumbles (`clumsy`), and `nightOwl` turns the night
 * effect around (`night`).
 */
import type { Range } from "./util";

export const TUNING = {
  /** Arriving: new characters drop in from above the screen. */
  enter: {
    /** Delay before the first one drops, and between the start-up ones. */
    firstDelay: 0.35,
    stagger: 0.7,
    /** Top speed of the drop, so the landing is a plop rather than a crash. */
    maxSpeed: 1150,
  },

  /** Standing around between decisions. */
  idle: {
    duration: [3, 9] as Range,
    /** After landing, chatting or a reaction. */
    shortDuration: [0.8, 2] as Range,
    /** What to do next (weights). Confused moments, naps and social things have their own timers. */
    choices: { walk: 38, stand: 42, lookAround: 20 },
    /** Looking around: pupils glance somewhere for a moment. */
    glanceEvery: [3.5, 9] as Range,
    glanceFor: [0.6, 1.4] as Range,
  },

  walk: {
    /** Times `pace`. */
    speed: [24, 36] as Range,
    distance: [60, 300] as Range,
    /** Gap kept between the image and the screen edges. */
    edgeMargin: 2,
    /** Step rate when the skin has no walk frames (otherwise the walk fps). */
    fallbackFps: 6,
    /** Side-to-side rocking of front-facing skins, and the bob of every skin. */
    swayDeg: 3.5,
    bobPx: 2.2,
    /** Flip if the rocking looks out of step with the skin's walk frames. */
    swaySign: 1,
    /** Chance (times chattiness) that a stroll heads for someone to chat with. */
    seekFriendChance: 0.3,
  },

  blink: {
    /** Each blink (and double blink) falls on the idle grid, so it lasts one grid step. */
    every: [3, 7] as Range,
    duration: 0.14,
    doubleChance: 0.15,
  },

  /** "...huh?" moments. */
  confused: {
    first: [20, 60] as Range,
    every: [60, 120] as Range,
    /** In company, `every` is stretched by this much per other character (x1.3 with 5 out). */
    crowd: 0.075,
    duration: [2.6, 3.6] as Range,
    /** Head tilt used when the skin has no confused pose. */
    tiltDeg: 9,
    /** Chance (times chattiness, at most 0.9) of a line rather than a bare "?" mark. */
    lineChance: 0.61,
  },

  /** Naps. Intervals are divided by sleepiness and durations multiplied by it. */
  nap: {
    first: [150, 300] as Range,
    every: [200, 420] as Range,
    duration: [18, 45] as Range,
    /** Longest nap, however sleepy. */
    maxDuration: 120,
    /** After getting over a headache, no nap for at least this long (s, divided by sleepiness). */
    afterHeadache: [60, 150] as Range,
    /** Nobody touched anyone for this long: naps come sooner (chance per idle decision, times sleepiness). */
    drowsyAfter: 240,
    drowsyChance: 0.05,
    /** Chance (times sleepiness) of walking over to nap next to someone already asleep, within this distance. */
    nearChance: 0.55,
    nearRange: 450,
    /** How often the "Zzz" letters move (cheap, stepped animation). */
    zzzFps: 5,
    zzzCycle: 2.4,
  },

  /** Yawns: before dozing off, and caught from each other. */
  yawn: {
    duration: 1.5,
    /** Chance of a yawn before dozing off (which friends can catch). */
    beforeNap: 0.75,
    /** Catching one: how close (px), chance (times sleepiness), delay, how far it spreads, per-character pause. */
    catchRange: 340,
    catchChance: 0.45,
    catchDelay: [0.7, 1.6] as Range,
    generations: 2,
    cooldown: 60,
    /** After catching one, chance (times sleepiness) of joining the sleeper for a nap. */
    napChance: 0.35,
  },

  /** Late at night (local clock) everyone is sleepier and grumbles; night owls the other way round. */
  night: {
    /** Full effect from `start` to `end` o'clock, fading in and out over `ramp` hours. */
    start: 23,
    end: 5,
    ramp: 1,
    /** Sleepiness is multiplied by 1 + this (at full night). */
    sleepiness: 0.9,
    /**
     * Night owls (`personality.nightOwl`): sleepiness times 1 + `owlDaySleepiness`
     * by day (none at full night), and chattiness times 1 + `owlChattiness` at
     * full night (none by day).
     */
    owlDaySleepiness: 0.5,
    owlChattiness: 0.5,
    /** Chance per idle decision (times chattiness) of a late-night grumble, and the pause between two. */
    lineChance: 0.08,
    lineEvery: [240, 480] as Range,
  },

  /** The headache meter (0-100, per character). Gains are multiplied by sensitivity. */
  headache: {
    /** Added by each poke. */
    poke: 22,
    /** At or above: headache. Below `recover` again: it's over. */
    onset: 70,
    recover: 25,
    /** Pokes get grumpier reactions above this; also too grumpy to chat. */
    annoyed: 40,
    /** No decay for this long after a poke or while the CPU is busy. */
    calmDelay: 2.5,
    /** Decay per second when calm; slower while the headache lasts. */
    decay: 6,
    recoverDecay: 3.5,
    /** Sustained CPU above `cpuStart` (%) adds up to `cpuRate` per second at 100%. */
    cpuStart: 75,
    cpuRate: 5,
    /** Time constant (s) of the CPU average, so short spikes don't count. */
    cpuSmoothing: 6,
    cpuPollSeconds: 1.5,
    /** Each character's sensitivity is also scaled randomly, so they don't all react at once. */
    jitter: [0.85, 1.15] as Range,
    /** Shaking while it hurts, and the extra jolt of a poke. */
    shakePx: 1.2,
    pokeShakePx: 4,
    /** A character's own pause between headache grumbles (they also share the budget for unprompted lines). */
    lineEvery: [10, 16] as Range,
    /** Headaches that start on their own (a CPU spike) begin one after another, this far apart. */
    onsetStagger: [0.7, 2.2] as Range,
    /** Each headache gets better after an extra pause and at its own pace, so a group recovers one by one. */
    recoverLag: [0, 5] as Range,
    recoverJitter: [0.85, 1.15] as Range,
    /** Tilt jiggle when the skin has no headache frames. */
    jiggleDeg: 2.5,
    jiggleFps: 4,
    /** The dazed "...huh?" after recovering. */
    dazedFor: 2.6,
  },

  /** Clicking a character without dragging it. Hop speeds are times sqrt(bounciness), squash times bounciness. */
  poke: {
    hopSpeed: 230,
    squash: 0.14,
    duration: 0.85,
    annoyedDuration: 1.2,
    startledHopSpeed: 340,
    pickupLineChance: 0.4,
  },

  /** Picking a character up. */
  drag: {
    /** Pointer movement (px) that turns a press into a pick-up. */
    threshold: 6,
    /** How fast it slides from where it was grabbed to hang from its grab point. */
    settleTau: 0.09,
    /** Pendulum: gravity (px/s^2) and damping (1/s). */
    swingGravity: 1500,
    swingDamping: 1.6,
    maxSwingDeg: 70,
    /** Pointer samples used to measure the throw. */
    throwWindow: 0.09,
  },

  /** Taskbar Toss: sideways pulls add lift; there's little room below a taskbar pet. */
  toss: {
    pull: 140,
    speed: 2000,
    lift: 1250,
    verticalGain: 12,
    maxLift: 1550,
    maxDistance: 950,
    minDistance: 250,
    cup: 40,
    tumble: 0.7,
    reset: 1.8,
    dots: 32,
  },

  /** Crown Tag: time to poke the crowned character, and the gap between turns when playing alone. */
  crownTag: {
    duration: 3,
    soloGap: [0.9, 1.7] as Range,
  },

  /** Penalty Shootout. Pitch coordinates are relative to the centre of the goal, positive y up. */
  penalty: {
    shots: 5,
    fieldWidth: 960,
    centre: 100,
    width: 268,
    height: 124,
    line: 10,
    player: 92,
    sidelines: [-428, 226, -526, 326],
    ballX: -280,
    radius: 14,
    gather: 0.48,
    windUp: 0.17,
    runUp: 0.28,
    stride: 38,
    recoil: 0.24,
    flight: 0.48,
    arc: 58,
    contact: 0.065,
    followThrough: 0.62,
    reboundHeight: 48,
    cheer: 0.38,
    stagger: 0.045,
    aimMargin: 42,
    dots: 13,
    keeper: 84,
    lean: 23,
    shuffle: 0.38,
    readDelay: 0.32,
    trackSpeed: 78,
    dive: 0.24,
    diveReach: 54,
    gloveReach: 43,
  },

  /** Falling, throwing and landing. Bounce and squash are times bounciness. */
  fall: {
    gravity: 2600,
    maxSpeed: 2600,
    /** Air drag on horizontal speed (1/s). */
    airDrag: 0.5,
    /** Bounce off the screen sides. */
    wallBounce: 0.45,
    /** Landings faster than this bounce once (keeping `bounce` of the speed). */
    bounceAbove: 900,
    bounce: 0.22,
    maxBounce: 0.6,
    /** Sliding friction on the floor (1/s). */
    friction: 9,
    /** Landing squash: speed / squashPer, at most squashMax. */
    squashPer: 3500,
    squashMax: 0.3,
    /** Stretch while falling fast. */
    stretchPer: 9000,
    stretchMax: 0.1,
    /** Hard landings hurt a little. */
    oofAbove: 1500,
    oofMeter: 12,
  },

  /**
   * Clumsy characters (`personality.clumsiness`, 0 to 3; 0, the default, never):
   * now and then a stroll has a trip along the way, or a landing (dropped,
   * hopping down, climbing) a stumble. Harmless: no headache meter, just the
   * "oof" reaction and maybe an `oof` line. Others never roll for it.
   */
  clumsy: {
    /** Chance (times clumsiness, at most `maxChance`) that a stroll has a trip, and that a landing is a stumble. */
    strollChance: 0.1,
    landChance: 0.2,
    maxChance: 0.6,
    /** Where along the stroll it trips (share of the way). */
    tripAt: [0.3, 0.8] as Range,
    /** At least this long between two slips of one character, however clumsy. */
    gap: 180,
    /** A lurch forward (deg) and a squash, springing back; it lasts this long. */
    tiltDeg: 14,
    squash: 0.12,
    duration: 1.1,
    /** Chance (times chattiness) of an `oof` line. */
    lineChance: 0.8,
  },

  /** Pupils following the cursor or something interesting. */
  eyes: {
    /** Follow the cursor when it's this close to the eyes (px). */
    followDistance: 280,
    /** Closer than this, the pupils ease back toward the centre (looking right at you). */
    closeDistance: 36,
    /** Smoothing time constant (s). */
    tau: 0.09,
    /** Share of `range` used when looking where it walks, at a friend or at something happening. */
    walkLook: 0.7,
    watchLook: 0.9,
  },

  chat: {
    /** Feet-to-feet distance while chatting, as a share of the two drawn widths' average. */
    gap: 1.18,
    /** Closer than this (same share), walking characters stop instead of walking into each other. */
    minGap: 1,
    /** Pause before the same pair chats again (divided by their average chattiness). */
    cooldown: [90, 150] as Range,
    firstCooldown: [20, 40] as Range,
    /** A meeting that didn't become a chat (a quieter setting, see `social.talkCurve`): the pair waits this long. */
    skipCooldown: [20, 40] as Range,
    /** Chance (times average chattiness) that a meeting becomes a 3-way chat when someone else is free nearby. */
    threeChance: 0.6,
    /** "Nearby" for that: within this many chat gaps. */
    threeRange: 2.5,
    /** Give up walking up to each other after this long, on top of the time the walk itself takes. */
    approachTimeout: 8,
    /** The starter must get to its spot within this long (s) for a chat to start. */
    maxApproach: 5,
    /** A third may be this far off (s of walking): it joins in late, by its own first line. */
    joinWithin: 9,
    /** Walking up to a chat is a little brisker than strolling. */
    approachHurry: 1.25,
    /** Bubble time per line: base + per character, within [min, max]. */
    lineBase: 1.1,
    linePerChar: 0.055,
    lineMin: 1.5,
    lineMax: 3.2,
    pause: 0.35,
    /** Beak flapping between the talk and idle images. */
    mouthFps: 6,
    /** After the last line, they wander off this far. */
    leaveDistance: [110, 260] as Range,
    /** How many recent conversations to avoid repeating. */
    memory: 6,
  },

  /** A shared chat or nap is one step closer; helping a friend counts more. */
  friendship: {
    max: 3,
    comfort: 2,
    /** Each step adds one ticket when seeking company, and this much reach for naps and comfort. */
    reach: 0.2,
    jokeAfter: 2,
    jokeChance: 0.25,
  },

  /** Group life. Chances are times the character's chattiness unless noted. */
  social: {
    /** Unprompted lines (musings, confused thoughts, waking up, bumps...): at least this long between two (divided by `talkCurve` of the user's chattiness setting), and at most this many shown at once. */
    ambientGap: 9,
    ambientVisible: 2,
    /**
     * How strongly the user's chattiness setting acts on the group: the gap
     * above is divided by setting^curve (`quieter` below Normal, `chattier`
     * above), a meeting becomes a chat with that chance (always at Normal and
     * above), and below Normal confused moments come that much less often. So
     * Quiet (0.6) is about half as talkative as Normal, and Chatty (1.4) about
     * a quarter more.
     */
    talkCurve: { quieter: 1.6, chattier: 1.35 },
    /** A character's own pause between unprompted remarks (divided by chattiness). */
    remarkEvery: [20, 50] as Range,
    /** Chance per idle decision of a musing. */
    museChance: 0.14,
    /** In company, musings are this much rarer per other character (chance divided, pause multiplied). */
    museCrowd: 0.25,
    /** Greeting a newcomer. */
    greetChance: 0.85,
    greetDelay: [0.4, 0.8] as Range,
    greetCooldown: 7,
    greetRange: 1600,
    /** Comforting a friend with a headache; the comforted friend recovers faster while it stays. */
    comfortChance: 0.8,
    comfortDelay: [1.5, 3.5] as Range,
    comfortRange: 900,
    /**
     * Longest walk (s) to comfort someone; it must also arrive well before the friend would be better anyway.
     * `comforting` multiplies the chance, the range and this walk, and divides a friend's distance when picking who goes.
     */
    comfortMaxTravel: 12,
    comfortStay: [7, 12] as Range,
    comfortCooldown: 40,
    comfortRecovery: 1.7,
    /** Giving up on walking over to someone after this long, on top of the time the walk itself takes. */
    visitTimeout: 25,
    /** A visitor whose spot beside its friend gets taken goes round to the other side at most this many times. */
    visitFlips: 1,
    /** A visitor checks that its spot beside the friend is still free from this many chat gaps away. */
    visitLookAhead: 2,
    /** A nap visit with both sides of its friend taken lies down at the free spot nearest it, if within this many chat gaps. */
    napNearGaps: 1.5,
    /** Else it's called off, and it won't nap for this long (so it doesn't lie down short of the group right away). */
    napNearRetry: [20, 60] as Range,
    /** Startle chain: neighbours within this many drawn widths jump, staggered; it spreads this many times. */
    startleRange: 1.9,
    startleDelay: 0.14,
    startleStep: 0.1,
    startleGenerations: 3,
    /** A sleeping neighbour wakes up startled with this chance (no chattiness). */
    startleWakeChance: 0.25,
    /** The jump itself (times sqrt(bounciness)). */
    jumpSpeed: 190,
    /**
     * Walking up to someone it isn't chatting with: walk on past (both keep
     * going, the walker drawn behind and a little faster), bump into them, or
     * turn back (the rest). Sleepers are passed on tiptoe or turned back from, never bumped.
     */
    passChance: 0.6,
    bumpChance: 0.25,
    sleeperPass: 0.7,
    passHurry: 1.5,
    passMinSpeed: 32,
    /** Walking into someone. */
    bumpLineChance: 0.6,
    bumpReplyChance: 0.35,
    bumpCooldown: 20,
    bumpDuration: 0.9,
    /** A thrown character hitting someone: minimum speed, the meter gain (times the target's sensitivity). */
    bonkMinSpeed: 250,
    bonkMeter: 10,
    bonkDuration: 1.1,
    /** Cheering when someone is thrown: minimum throw speed, chance per onlooker, how many, pause. */
    cheerMinSpeed: 650,
    cheerChance: 0.65,
    cheerMax: 2,
    cheerCooldown: 8,
    cheerDelay: [0.2, 0.7] as Range,
    cheerDuration: 1.2,
    /** Everyone keeps watching a thrown or arriving character this long after it lands. */
    watchFor: 0.8,
    /** Saying goodbye when removed (no chattiness for the chance below 1), and how long before hopping off. */
    byeChance: 0.85,
    byeFor: 0.9,
  },

  /** Follow-the-leader. */
  parade: {
    /** Earliest first parade, and the pause between two (divided by the leader's chattiness and `leading`). */
    first: [90, 180] as Range,
    every: [240, 420] as Range,
    /** Chance per idle decision (times chattiness and `leading`) of starting one when it's allowed. */
    chance: 0.06,
    /** Who joins: within this distance, with this chance (times their chattiness). */
    joinRange: 750,
    joinChance: 0.85,
    /** Longest wait for everyone to line up behind the leader (slow ones catch up while marching). */
    gatherFor: 4,
    /** Spacing in the line, as a share of the two drawn widths' average. */
    spacing: 1.08,
    /** How far the leader marches, its speed (times its pace) and how much faster followers may go to keep up. */
    distance: [260, 620] as Range,
    speed: 32,
    catchUp: 1.5,
    /** Only this many followers say something as they join. */
    followLines: 2,
    /** When the leader forgets: followers bunch up to this share of the spacing, then everyone stops after this long. */
    bunch: 0.62,
    lostFor: 2.8,
  },

  bubble: {
    /** Default display time for one-off lines and marks. */
    duration: 2.2,
    markDuration: 1.1,
    /** Space kept between two bubbles. */
    gap: 4,
  },

  /**
   * Picking lines: each default line has weight 1 and each of the skin's own 2.
   * When a character has the user's own lines (Settings, "Your lines") for a
   * category, one of those is picked this share of the time, however many
   * other lines there are.
   */
  voice: {
    userShare: 0.3,
  },

  /** Leaving (sent home from Settings or removed from the right-click menu). */
  leave: {
    duration: 0.45,
    hopSpeed: 320,
  },

  /**
   * Noticing the user, from the OS idle time only (seconds since the last
   * keyboard or mouse input; never which keys). Away and back follow
   * `activityAwareness`; break nudges follow `breakReminders`.
   */
  activity: {
    /** No input for this long: the user is away. */
    awayAfter: 300,
    /** Input again (idle below this) after being away: the user is back. */
    backBelow: 3,
    /** Away: everyone gets sleepier over this long after `awayAfter`, up to the full effect. */
    awayRamp: 600,
    /** Everyone's next nap comes within this long of the user leaving; naps then last until the user is back. */
    napWithin: [30, 480] as Range,
    /** At the full effect: sleepiness x (1 + this), chattiness x (1 - this), walks x (1 - this), nap-near reach x (1 + this). */
    awaySleepiness: 2,
    awayHush: 1,
    awayStill: 0.7,
    nearReach: 1,
    /** No chats once the effect is past this. */
    chatsUntil: 0.5,
    /** Back: sleepers wake one by one within this; awake ones perk up (a hop or a look) within this. */
    wakeJitter: [0.5, 4] as Range,
    perkWithin: [0.2, 1.2] as Range,
    /** Welcome-back lines: the first comes after this, a second speaker (chance) this long after it. */
    welcomeIn: [1, 2] as Range,
    secondChance: 0.6,
    secondAfter: [1.4, 2.4] as Range,
    welcomeFor: 2.4,
    /** A hello waits at most this long for a free speaker and room among the bubbles, else it's dropped. */
    welcomeWait: 4,
    /** At most one welcome-back moment (perk-ups and lines) per this long; sleepers still wake up quietly. */
    welcomeCooldown: 600,
    /** After the user is back, no chats or parades start for this long (unprompted lines stay within their budget). */
    calmAfterBack: 45,
    /**
     * Busy: `breakEvery` minutes (the option, 90 by default) of continuous use
     * (no time away) get one break nudge, shown this long; then at most one
     * per `breakEvery` minutes.
     */
    nudgeFor: 3,
    /** How often the user's state is re-checked (also right after each idle report). */
    checkEvery: 2,
    /**
     * Deep away (idle this long, 15 min): the "Zzz" only moves this many times
     * a second, at this share of its usual pace, so a sleeping group costs about
     * as little as an empty screen.
     */
    deepAfter: 900,
    deepZzzFps: 1,
    deepZzzPace: 0.25,
  },

  /** Skins with `pixelArt`: drawn without rotation or squash, so motion shows as whole-pixel shifts instead. */
  pixelArt: {
    /** Sideways shift (px) of a dangling character, times the sine of its swing angle. */
    swingShift: 4,
    /** Hop (px) on each beak flap while talking, for skins without a talk image. */
    talkHop: 1,
  },

  /** Several screens: walking across to the next one, or hopping down to a lower one. */
  screens: {
    /** Floors this close in height (px) count as level: characters walk across from one to the other. */
    sameFloor: 4,
    /**
     * A stroll that would go past the end of a floor where another screen
     * goes on: the chance it goes on, walking across to a floor at the same
     * height or hopping down to a lower one (otherwise it turns, as at any edge).
     */
    acrossChance: 0.5,
    hopChance: 0.5,
    /** How far onto the next screen a walk across goes (px). */
    crossDistance: [90, 260] as Range,
    /** Never hops down further than this (px): it turns around instead. */
    maxHopDown: 700,
    /** The little hop off an edge: sideways speed (px/s), and upward speed (px/s, times the root of bounciness). */
    hopVx: 260,
    hopVy: 210,
  },

  /** Sitting on windows (dropped or thrown there). */
  windows: {
    /**
     * How long it stays up before hopping down by itself (s), times the root of sleepiness / bounciness and times
     * `heights`, then clamped (the clamp times `heights` too).
     */
    stay: [60, 300] as Range,
    stayClamp: [50, 330] as Range,
    /** Extra room above a window top (px) beyond the tallest character. */
    roomMargin: 8,
    /** Strolls up there are short (px). */
    walkDistance: [20, 90] as Range,
    /** Chances (times chattiness) of a line on landing up there, when its spot vanishes, and when its window starts moving. */
    landLineChance: 0.5,
    fallLineChance: 0.7,
    rideLineChance: 0.6,
    /** A ride starts after the window kept still this long (s). */
    rideQuiet: 1.5,
    /** Up there, this share of its musings is about the view. */
    museShare: 0.5,
  },

  /** Climbing onto windows by themselves (the `climbWindows` option; off by default). */
  climb: {
    /**
     * How often (s) someone free on a floor looks for a window to climb, and the chance it goes for one. Each
     * character's own climbs scale with its `heights` (see `Social.climbLean`).
     */
    every: [30, 60] as Range,
    chance: 0.18,
    /** At least this long between two climbs, across everyone (s). */
    cooldown: [600, 780] as Range,
    /** Within reach: a window top at most this high above its feet, and this far sideways (px). */
    maxHeight: 700,
    maxDistance: 900,
    /** At least this high, or it isn't worth a hop (px). */
    minHeight: 60,
    /** The hop clears the edge by this much (px) before coming down onto it. */
    clearance: 50,
    /** It says so (and crouches), then hops this much later (s). */
    windup: 0.6,
  },

  loop: {
    /**
     * Frame interval for slow motion (walking, eyes, headache shake). Every
     * frame of the transparent full-screen overlay costs ~10 ms of CPU across
     * the webview's processes (mostly compositing, whatever changed), so slow
     * motion runs at ~15 fps; the engine's own work is ~0.5 ms of that.
     */
    slowFrameMs: 66,
    /** Longest sleep between ticks when nothing moves. */
    maxSleepMs: 1500,
    /**
     * Idle timers (blinks, glances, idle decisions, "Zzz" steps) of every
     * character fall on this shared grid (s), so they share frames.
     */
    idleGrid: 0.25,
    /** When nothing moves, wake-ups run in a timer without asking for a frame: the browser only draws if something changed. */
    timerTicks: true,
    /** Physics step limit, so a hiccup doesn't teleport anything (above the slow frame interval, so slow motion keeps its speed). */
    maxStep: 0.08,
    /**
     * Low power mode (`lowPower`): slow motion (walking) at ~10 fps, and a
     * walk ends without the sway springing back (no settle frames).
     */
    lowPower: {
      slowFrameMs: 100,
      maxStep: 0.13,
    },
    /** Cursor-focus areas: margin around each character, and how often they may be refreshed. */
    focusMargin: 200,
    focusEvery: 0.25,
    focusSlack: 40,
  },
} as const;
