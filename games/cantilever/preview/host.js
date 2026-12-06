// Hosts the Cantilever extension in a browser the way Tango hosts it: the engine patch
// runs every frame with Tango's script prelude, the Monument view draws through Tango's
// canvas recorder, and the recorded steps are painted here (rasterize.js).

import { rasterize } from "./rasterize.js";

const SCRIPT_PRELUDE = `
function point(x, y) { return { x: x || 0, y: y || 0, __type: "point" }; }
function size(width, height) { return { width: width || 0, height: height || 0, __type: "size" }; }
function color(hex) { return { hex: hex || "#000000", __type: "color" }; }
function pulse(on) { return { on: !!on, __type: "pulse" }; }
var inputs = {}, outputs = {}, everyFrame = false;
`;

const W = 402;
const H = 874;

async function source(path) {
  const reply = await fetch(path);
  if (!reply.ok) throw new Error(`${path}: ${reply.status}`);
  return reply.text();
}

const [engineSource, viewSource, canvasSource] = await Promise.all([
  source("../Cantilever.tangoextension/patches/engine.js"),
  source("../Cantilever.tangoextension/views/monument.js"),
  source("../test/fixtures/tango-canvas.js"),
]);

// Each script gets a scope of its own, as each Tango patch and view kind does.
const engine = new Function(
  `${SCRIPT_PRELUDE}${engineSource}\nreturn { evaluate: evaluate, game: function () { return game; }, loadChapter: loadChapter };`,
)();
const view = new Function(`${viewSource}\nreturn draw;`)();
const measure = (text, size) => String(text).length * size * 0.55;
const [beginDrawing, takeDrawing] = new Function(
  "__measure",
  `return (\n${canvasSource}\n);`,
)(measure);

const canvas = document.getElementById("monument");
const ctx = canvas.getContext("2d");
const $ = (id) => document.getElementById(id);

const held = { down: false, position: { x: 0, y: 0, __type: "point" } };
const pulses = new Set();
let time = 0;
let paused = false;
let lastOutputs = {};

function pointFrom(event) {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - r.left) / r.width) * W,
    y: ((event.clientY - r.top) / r.height) * H,
    __type: "point",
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

function step(dt) {
  const inputs = {
    down: held.down,
    position: held.position,
    size: { width: W, height: H, __type: "size" },
    chapter: 1,
  };
  for (const p of [
    "release",
    "previous",
    "next",
    "reset",
    "hint",
    "sound",
    "replay",
    "advance",
  ])
    inputs[p] = pulses.has(p);
  pulses.clear();
  const outputs = {};
  engine.evaluate(inputs, outputs, time);
  time += dt;
  lastOutputs = outputs;
  return outputs;
}

function show(o) {
  const recorder = beginDrawing(W, H);
  view(recorder, { scene: o.scene }, { width: W, height: H }, time);
  const ops = JSON.parse(takeDrawing());
  ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
  ctx.clearRect(0, 0, W, H);
  rasterize(ctx, ops);

  const root = document.documentElement.style;
  root.setProperty("--chrome", hexToCss(o.chrome.hex));
  root.setProperty("--text", hexToCss(o.chromeText.hex));
  root.setProperty("--border", hexToCss(o.chromeBorder.hex));
  root.setProperty("--accent", hexToCss(o.accent.hex));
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
  return ops.length;
}

function hexToCss(hex) {
  if (hex.length !== 9) return hex;
  const n = (i) => Number.parseInt(hex.slice(i, i + 2), 16);
  return `rgba(${n(1)},${n(3)},${n(5)},${n(7) / 255})`;
}

let last = null;
function loop(now) {
  const dt = last === null ? 1 / 60 : Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!paused) show(step(dt));
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// For scripted screenshots (scripts/preview-shots.mjs).
window.cantilever = {
  pause() {
    paused = true;
  },
  chapter(index, solved) {
    engine.loadChapter(index);
    if (solved) engine.game().sim.solveAll(true);
  },
  pulse(name) {
    pulses.add(name);
  },
  run(seconds) {
    for (let t = 0; t < seconds; t += 1 / 60) step(1 / 60);
    return show(lastOutputs);
  },
  status() {
    return engine.game().sim.marble.status;
  },
};
