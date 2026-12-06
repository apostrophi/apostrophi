// The Cantilever Engine: touches on the stage become turns and slides, the marble
// runs, and where the moving objects stand, what to say and what to play go out on the
// outputs.
//
// scripts/build.mjs puts the `inputs = {...}` and `outputs = {...}` declarations and
// `everyFrame = true` above the joined files. Inputs: down, position and size from the
// Stage view; pulses from the buttons. Outputs: which chapter's scene is visible, the
// ports of the moving objects in numbered slots (slot12_x and so on, see writeScene),
// the words and states of the chrome, and one sound and one haptic pulse a frame at most.

var TAP_SLOP = 18; // points a finger may wander and still be a tap
var HANDLE_REACH = 56; // points from a mechanism's handle that still grab it
var SUBTITLE_SECONDS = 6;
var SOUNDS = {
  mech_snap: ["Tink", "Alignment"],
  drop_start: ["Pop", null],
  land: ["Bottle", null],
  paddlewheel: ["Purr", null],
  chime: ["Glass", "Tap"],
  portal_enter: ["Submarine", null],
  portal_exit: ["Submarine", null],
  optical_cross: ["Ping", "Alignment"],
  optical_lock: ["Ping", "Alignment"],
  stalled: ["Funk", "Tap"],
  victory: ["Hero", "Level Change"],
  hint: ["Glass", null],
};
// When several things happen in one frame, the one that matters most is heard.
var SOUND_ORDER = [
  "victory",
  "stalled",
  "optical_cross",
  "optical_lock",
  "chime",
  "portal_enter",
  "portal_exit",
  "paddlewheel",
  "mech_snap",
  "drop_start",
  "land",
  "hint",
];

// How solid the chrome's pills are over each palette's sky (as hex alpha).
var CHROME_ALPHA = {
  terracotta_dawn: "C7",
  rose_cloister: "C7",
  cobalt_blueprint: "D6",
  jade_temple: "CC",
  riso_noir: "DB",
};

var game = {
  chapterIndex: 0,
  sim: null,
  solved: {},
  elapsed: 0,
  lastTime: null,
  wasDown: false,
  drag: null,
  hintMechId: null,
  hintTimer: 0,
  toast: "",
  toastTimer: 0,
  subtitleTimer: SUBTITLE_SECONDS,
  interacted: false,
  victoryAnim: 0,
  showVictory: false,
  opticalKeys: {},
  muted: false,
  heard: [],
};

function loadChapter(index) {
  const n = CHAPTERS.length;
  game.chapterIndex = ((index % n) + n) % n;
  const chapter = CHAPTERS[game.chapterIndex];
  if (game.sim) game.sim.loadChapter(chapter);
  else game.sim = new Simulation(chapter);
  game.drag = null;
  game.hintMechId = null;
  game.hintTimer = 0;
  game.toast = "";
  game.toastTimer = 0;
  game.subtitleTimer = SUBTITLE_SECONDS;
  game.victoryAnim = 0;
  game.showVictory = false;
  game.opticalKeys = opticalKeys();
}

function opticalKeys() {
  const keys = {};
  const joins = game.sim.getOpticalConnections();
  for (let i = 0; i < joins.length; i++)
    keys[`${joins[i].fromId}>${joins[i].toId}`] = true;
  return keys;
}

function hear(kind) {
  game.heard.push(kind);
}

function showToast(text, seconds) {
  game.toast = text;
  game.toastTimer = seconds;
}

function release() {
  game.interacted = true;
  game.showVictory = false;
  if (game.sim.isRunning()) {
    game.sim.resetMarble();
  } else {
    game.victoryAnim = 0;
    game.sim.releaseMarble();
  }
}

function hint() {
  const mech = game.sim.getNextHintMechanism();
  if (mech) {
    game.hintMechId = mech.id;
    game.hintTimer = 3.8;
    hear("hint");
  } else {
    showToast("Every mechanism is set: release the marble", 2.4);
    hear("optical_lock");
  }
}

// What is under a point: the emitter, a mechanism, or nothing.
function hitTest(point, camera) {
  const sim = game.sim;
  const chapter = sim.chapter;
  const reach = Math.max(26, camera.scale * 0.62);
  let best = null;
  let bestGap = Infinity;
  function consider(world, hit, limit) {
    const s = camera.project(world);
    const gap = Math.hypot(point.x - s[0], point.y - s[1]);
    if (gap < limit && gap < bestGap) {
      bestGap = gap;
      best = hit;
    }
  }
  consider(chapter.emitter, { kind: "emitter" }, reach);
  for (let i = 0; i < chapter.segments.length; i++) {
    const seg = chapter.segments[i];
    if (!seg.mechId) continue;
    const mech = sim.getMechanism(seg.mechId);
    const top = moveWithMechanism(
      [seg.cell[0], seg.cell[1] + TRACK_HEIGHT, seg.cell[2]],
      mech,
      sim.getMechValue(mech.id),
    );
    consider(top, { kind: mech.autoOnly ? "auto" : "mech", mech: mech }, reach);
  }
  for (let j = 0; j < chapter.mechanisms.length; j++) {
    const m = chapter.mechanisms[j];
    if (m.autoOnly) continue;
    consider(
      handleOf(m),
      { kind: "mech", mech: m },
      Math.max(HANDLE_REACH, reach),
    );
  }
  return best;
}

function handleOf(mech) {
  if (mech.kind === "rotator") return mech.drumCell || mech.pivot;
  const v = game.sim.getMechValue(mech.id);
  const a = mech.axisVec;
  const r = mech.railAnchor;
  return [r[0] + a[0] * v, r[1] + a[1] * v, r[2] + a[2] * v];
}

function touchBegan(point, camera) {
  const hit = hitTest(point, camera);
  if (!hit) return;
  game.interacted = true;
  if (hit.kind === "emitter") {
    release();
    return;
  }
  if (hit.kind === "auto") {
    // Spans that only a chime moves say so instead of moving.
    game.hintMechId = hit.mech.id;
    game.hintTimer = 1.6;
    showToast("Triggered by chime plate", 2.4);
    hear("hint");
    return;
  }
  if (game.sim.isRunning()) game.sim.resetMarble();
  game.showVictory = false;
  const mech = hit.mech;
  const drag = {
    mechId: mech.id,
    mech: mech,
    startX: point.x,
    startY: point.y,
    startValue: game.sim.getMechValue(mech.id),
    startStep: game.sim.getMechStep(mech.id),
    startTime: game.elapsed,
    lastDelta: 0,
    moved: false,
    axisX: 1,
    axisY: 0,
    worldPerPoint: 0.01,
  };
  if (mech.kind === "slider") {
    const a = camera.project(mech.railAnchor);
    const b = camera.project([
      mech.railAnchor[0] + mech.axisVec[0],
      mech.railAnchor[1] + mech.axisVec[1],
      mech.railAnchor[2] + mech.axisVec[2],
    ]);
    const len = Math.max(12, Math.hypot(b[0] - a[0], b[1] - a[1]));
    drag.axisX = (b[0] - a[0]) / len;
    drag.axisY = (b[1] - a[1]) / len;
    drag.worldPerPoint = 1 / len;
  }
  game.drag = drag;
}

function touchMoved(point) {
  const d = game.drag;
  if (!d) return;
  const dx = point.x - d.startX;
  const dy = point.y - d.startY;
  if (Math.hypot(dx, dy) > TAP_SLOP) d.moved = true;
  if (!d.moved) return;
  if (d.mech.kind === "rotator") {
    d.lastDelta = (dx - dy * 0.35) * 0.72;
    game.sim.setMechanismContinuous(d.mechId, d.startValue + d.lastDelta);
  } else {
    d.lastDelta = (dx * d.axisX + dy * d.axisY) * d.worldPerPoint;
    game.sim.setMechanismContinuous(d.mechId, d.startValue + d.lastDelta);
  }
}

function touchEnded() {
  const d = game.drag;
  if (!d) return;
  game.drag = null;
  const sim = game.sim;
  if (!d.moved) {
    sim.cycleMechanism(d.mechId);
  } else if (sim.snapMechanismToNearest(d.mechId) === d.startStep) {
    // A flick that did not reach the next stop still steps toward it.
    const stops = d.mech.stops;
    const rising = stops.length > 1 && stops[stops.length - 1] > stops[0];
    const threshold = d.mech.kind === "rotator" ? 12 : 0.14;
    if (Math.abs(d.lastDelta) >= threshold) {
      const direction = (d.lastDelta > 0 ? 1 : -1) * (rising ? 1 : -1);
      const step = Math.max(
        0,
        Math.min(stops.length - 1, d.startStep + direction),
      );
      if (step !== d.startStep) sim.setMechanismStep(d.mechId, step, false);
    } else if (game.elapsed - d.startTime < 0.32) {
      sim.cycleMechanism(d.mechId);
    }
  }
  if (game.hintMechId === d.mechId) {
    game.hintMechId = null;
    game.hintTimer = 0;
  }
}

function handleEvents() {
  const events = game.sim.drainEvents();
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    hear(e.type);
    if (e.type === "optical_cross") showToast("Perspective Aligned", 2.4);
    else if (e.type === "stalled") {
      const next = game.sim.getNextHintMechanism();
      if (next) {
        game.hintMechId = next.id;
        game.hintTimer = 2.8;
      }
    } else if (e.type === "victory") {
      game.victoryAnim = 0.01;
      game.solved[game.sim.chapter.id] = true;
      game.showVictory = true;
    }
  }
  // A new impossible join, made by turning or sliding, is worth a chime.
  const now = opticalKeys();
  for (const key in now) {
    if (!game.opticalKeys[key]) {
      hear("optical_lock");
      showToast("Perspective Aligned", 2.6);
    }
  }
  game.opticalKeys = now;
}

function round(n) {
  return Math.round(n * 1000) / 1000;
}

// The visible chapter's moving objects, in the order the build numbered their slots.
var dynamicCache = [];
function dynamicObjects(index) {
  if (!dynamicCache[index])
    dynamicCache[index] = sceneObjects(CHAPTERS[index]).filter(isDynamic);
  return dynamicCache[index];
}

var SLOT_PORTS = [
  "x",
  "y",
  "z",
  "rotationX",
  "rotationY",
  "rotationZ",
  "scale",
  "scaleX",
  "scaleY",
  "scaleZ",
];
var slotNames = [];
function slotName(slot, port) {
  if (!slotNames[slot]) {
    const names = {};
    for (let i = 0; i < SLOT_PORTS.length; i++)
      names[SLOT_PORTS[i]] = `slot${slot + 1}_${SLOT_PORTS[i]}`;
    slotNames[slot] = names;
  }
  return slotNames[slot][port];
}

// How strongly a mechanism's handle glows: brightly while hinted, softly while held.
function glowOf(mechId) {
  let amount = 0;
  if (game.hintMechId === mechId && game.hintTimer > 0) amount = 0.58;
  else if (game.drag && game.drag.mechId === mechId) amount = 0.24;
  if (amount === 0) return 0;
  return amount * 2.4 * (0.72 + 0.28 * Math.sin(game.elapsed * 4.2));
}

// Only the visible chapter's objects are placed; every chapter's scene takes its moving
// objects from the same slots, and the hidden ones are not drawn.
function writeScene(outputs) {
  const sim = game.sim;
  const chapter = sim.chapter;
  const mech = {};
  for (let i = 0; i < chapter.mechanisms.length; i++) {
    const id = chapter.mechanisms[i].id;
    mech[id] = sim.getMechValue(id);
  }
  const wheels = {};
  for (const id in sim.wheelSpins) wheels[id] = sim.wheelSpins[id].angle;
  const marble = sim.marble;
  const inPortal =
    marble.status === "portal" &&
    marble.portalTime / marble.portalDur > 0.28 &&
    marble.portalTime / marble.portalDur < 0.72;
  const state = makeSceneState(
    chapter,
    mech,
    wheels,
    game.elapsed,
    game.victoryAnim,
    { pos: marble.pos, hidden: inPortal },
  );
  const list = dynamicObjects(game.chapterIndex);
  for (let k = 0; k < list.length; k++) {
    const ports = objectPorts(list[k], chapter, state);
    ports.scale = ports.scaleX;
    for (let p = 0; p < SLOT_PORTS.length; p++) {
      const name = slotName(k, SLOT_PORTS[p]);
      if (name in outputs) outputs[name] = ports[SLOT_PORTS[p]];
    }
  }
  for (let c = 0; c < CHAPTERS.length; c++)
    outputs[`chapter${c + 1}`] = c === game.chapterIndex;
  for (let m = 0; m < 4; m++) {
    const handle = chapter.mechanisms[m];
    outputs[`glow${m + 1}`] = handle ? glowOf(handle.id) : 0;
  }
  outputs.petals = game.victoryAnim > 0;
  outputs.petalsTime = game.victoryAnim;
}

function releaseLabel() {
  const status = game.sim.marble.status;
  if (status === "idle") return "Release Marble";
  if (status === "stalled") return "Retry Drop";
  if (status === "won") return "Drop Again";
  return "Recall Marble";
}

function progressDots() {
  return CHAPTERS.map((c, i) => {
    if (i === game.chapterIndex) return "●";
    return game.solved[c.id] ? "◆" : "○";
  }).join("  ");
}

function ease(current, target, dt) {
  return current + (target - current) * Math.min(1, dt * 8);
}

var fades = { subtitle: 1, toast: 0, cue: 1 };

// oxlint-disable-next-line no-unused-vars -- Tango calls evaluate every frame.
function evaluate(inputs, outputs, time) {
  if (!game.sim) loadChapter(Math.max(0, Math.round(inputs.chapter || 1) - 1));
  let dt = game.lastTime === null ? 0 : time - game.lastTime;
  if (!(dt >= 0) || dt > 0.25) dt = 1 / 60;
  game.lastTime = time;
  game.heard = [];

  if (inputs.previous) loadChapter(game.chapterIndex - 1);
  if (inputs.next || inputs.advance) loadChapter(game.chapterIndex + 1);
  if (inputs.reset || inputs.replay) loadChapter(game.chapterIndex);
  if (inputs.release) release();
  if (inputs.hint) hint();
  if (inputs.sound) game.muted = !game.muted;

  const size = inputs.size || {};
  const camera = new Camera(game.sim.chapter, size.width, size.height);
  const point = inputs.position || { x: 0, y: 0 };
  const down = !!inputs.down;
  if (down && !game.wasDown) touchBegan(point, camera);
  else if (down) touchMoved(point);
  else if (game.wasDown) touchEnded();
  game.wasDown = down;

  game.elapsed += dt;
  if (game.hintTimer > 0) {
    game.hintTimer = Math.max(0, game.hintTimer - dt);
    if (game.hintTimer === 0) game.hintMechId = null;
  }
  if (game.toastTimer > 0) game.toastTimer = Math.max(0, game.toastTimer - dt);
  if (game.subtitleTimer > 0)
    game.subtitleTimer = Math.max(0, game.subtitleTimer - dt);
  if (game.victoryAnim > 0) game.victoryAnim += dt;

  game.sim.step(dt);
  handleEvents();

  const marble = game.sim.marble;

  const chapter = game.sim.chapter;
  const toastShown = game.toastTimer > 0;
  fades.toast = ease(fades.toast, toastShown ? 1 : 0, dt);
  fades.subtitle = ease(
    fades.subtitle,
    game.subtitleTimer > 0 && !toastShown ? 1 : 0,
    dt,
  );
  fades.cue = ease(fades.cue, game.interacted ? 0 : 1, dt);

  writeScene(outputs);
  outputs.numeral = chapter.numeral;
  outputs.title = chapter.title;
  outputs.subtitle = chapter.subtitle;
  outputs.subtitleOpacity = round(fades.subtitle);
  outputs.toast = game.toast.toUpperCase();
  outputs.toastOpacity = round(fades.toast);
  outputs.cueOpacity = round(fades.cue);
  outputs.releaseLabel = releaseLabel();
  outputs.running = game.sim.isRunning();
  outputs.won = game.showVictory;
  outputs.victoryHeading = `CHAPTER ${chapter.numeral} COMPLETE`;
  outputs.victoryTitle = chapter.title;
  outputs.victoryNote =
    marble.opticalCrossings > 0
      ? "Impossible perspective crossed (" +
        marble.opticalCrossings +
        "×). The sanctuary stone resonates."
      : "The sanctuary stone resonates.";
  outputs.nextLabel =
    game.chapterIndex === CHAPTERS.length - 1
      ? "Return to Chapter I"
      : "Next Monument";
  outputs.progress = progressDots();
  outputs.muted = game.muted;
  outputs.soundSymbol = game.muted
    ? "speaker.slash.fill"
    : "speaker.wave.2.fill";

  const palette = PALETTES[chapter.paletteId];
  outputs.chrome = color(palette.ui + CHROME_ALPHA[chapter.paletteId]);
  outputs.chromeText = color(palette.uiText);
  outputs.chromeBorder = color(`${palette.uiText}38`);
  outputs.accent = color(palette.uiAccent);

  let loudest = null;
  for (let i = 0; i < SOUND_ORDER.length && !loudest; i++) {
    if (game.heard.indexOf(SOUND_ORDER[i]) >= 0)
      loudest = SOUNDS[SOUND_ORDER[i]];
  }
  if (loudest && !game.muted) {
    outputs.soundName = loudest[0];
    outputs.play = true;
  }
  if (loudest?.[1]) {
    outputs.hapticStyle = loudest[1];
    outputs.haptic = true;
  }
}
