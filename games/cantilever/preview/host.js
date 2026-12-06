// Hosts the Cantilever document in a browser the way Tango hosts it: the engine patch
// runs every frame with Tango's script prelude (patch.js), its outputs go through the
// document's cables to the scene views, and the visible scene is drawn with WebGL
// (renderer.js). The chrome is redrawn in HTML from the same outputs.

import { loadPatch, sceneViews } from "./patch.js";
import { createRenderer } from "./renderer.js";

const W = 402;
const H = 874;
// The key a stored scene object keeps its kind of solid under.
const FORM = "shape";

const $ = (id) => document.getElementById(id);
const canvas = $("monument");

function fail(message) {
  $("failure").textContent = message;
  $("failure").classList.add("shown");
  document.body.dataset.failure = message;
}

let renderer;
try {
  renderer = createRenderer(canvas);
} catch (error) {
  fail(error.message);
  throw error;
}

const reply = await fetch("../Cantilever.tango/document.json");
if (!reply.ok)
  throw new Error(`../Cantilever.tango/document.json: ${reply.status}`);
const tango = await reply.json();
const engineNode = tango.graph.nodes.find((n) => n.kind === "javascript");
if (!engineNode) throw new Error("The document has no JavaScript patch.");
const patch = loadPatch(engineNode.script);
const views = sceneViews(tango, engineNode.id, FORM);
const screenFill = tango.screen.properties.fill?.value ?? null;
const pulseNames = patch.inputPorts
  .filter((p) => p.type === "pulse")
  .map((p) => p.id);

const held = { down: false, position: { x: 0, y: 0 } };
const pulses = new Set();
let paused = false;
let lastOutputs = null;

function pointFrom(event) {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - r.left) / r.width) * W,
    y: ((event.clientY - r.top) / r.height) * H,
  };
}
canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  held.down = true;
  held.position = pointFrom(e);
});
canvas.addEventListener("pointermove", (e) => {
  if (held.down) held.position = pointFrom(e);
});
const lift = () => {
  held.down = false;
};
canvas.addEventListener("pointerup", lift);
canvas.addEventListener("pointercancel", lift);
for (const button of document.querySelectorAll("[data-pulse]")) {
  button.addEventListener("click", () => pulses.add(button.dataset.pulse));
}

// One run of the patch: the stage's pointer and size, and the buttons pressed since.
function step(dt) {
  const given = {
    down: held.down,
    position: held.position,
    size: { height: H, width: W },
  };
  for (const name of pulseNames) given[name] = pulses.has(name);
  pulses.clear();
  lastOutputs = patch.run(given, dt);
  return lastOutputs;
}

// A color output (#RRGGBB or #RRGGBBAA) as CSS.
function css(hex) {
  const text = String(hex);
  if (text.length !== 9) return text;
  const n = (i) => Number.parseInt(text.slice(i, i + 2), 16);
  return `rgba(${n(1)},${n(3)},${n(5)},${n(7) / 255})`;
}

function show(o) {
  const scale = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(r.width * scale));
  const height = Math.max(1, Math.round(r.height * scale));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const drawn = renderer.draw(views.resolve(o), screenFill, width, height);

  const root = document.documentElement.style;
  root.setProperty("--chrome", css(o.chrome));
  root.setProperty("--text", css(o.chromeText));
  root.setProperty("--border", css(o.chromeBorder));
  root.setProperty("--accent", css(o.accent));
  $("numeral").textContent = o.numeral;
  $("title").textContent = o.title;
  $("subtitle").textContent = o.subtitle;
  $("subtitle").style.opacity = o.subtitleOpacity;
  $("toast").style.opacity = o.toastOpacity;
  $("toast-text").textContent = o.toast;
  $("cue").style.opacity = o.cueOpacity;
  $("release-label").textContent = o.releaseLabel;
  $("progress").textContent = o.progress;
  $("sound").style.opacity = o.muted ? 0.48 : 1;
  $("victory").classList.toggle("shown", !!o.won);
  $("victory-heading").textContent = o.victoryHeading;
  $("victory-title").textContent = o.victoryTitle;
  $("victory-note").textContent = o.victoryNote;
  $("next-label").textContent = o.nextLabel;
  return drawn;
}

let last = null;
function loop(now) {
  const dt = last === null ? 1 / 60 : Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!paused) show(step(dt));
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

const game = () => patch.scope.game();

// For scripted pictures and checks (scripts/preview-shots.mjs).
window.cantilever = {
  chapter(index, solved) {
    patch.scope.loadChapter(index);
    if (solved) game().sim.solveAll(true);
  },
  // Where each mechanism a player can move is grabbed, in the stage's points.
  handles() {
    const sim = game().sim;
    const camera = new patch.scope.Camera(sim.chapter, W, H);
    return sim.chapter.mechanisms
      .filter((m) => !m.autoOnly)
      .map((m) => {
        const [x, y] = camera.project(patch.scope.handleOf(m));
        return { id: m.id, kind: m.kind, stops: m.stops, x, y };
      });
  },
  pause() {
    paused = true;
  },
  pulse(name) {
    pulses.add(name);
  },
  // Steps the patch at 1/60 s for `seconds`, then draws once; gives how many objects were drawn.
  run(seconds) {
    const frames = Math.max(1, Math.round(seconds * 60));
    for (let i = 0; i < frames; i++) step(1 / 60);
    return show(lastOutputs);
  },
  status() {
    return game().sim.marble.status;
  },
  value(id) {
    return game().sim.getMechValue(id);
  },
};
