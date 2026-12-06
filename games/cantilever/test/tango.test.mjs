// Runs the generated extension scripts as Tango runs them: the patch with Tango's
// script prelude, the view through Tango's own canvas recorder (fixtures/tango-canvas.js).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// Script.Instance's prelude, as Tango puts it before every patch script.
const SCRIPT_PRELUDE = `
function point(x, y) { return { x: x || 0, y: y || 0, __type: "point" }; }
function size(width, height) { return { width: width || 0, height: height || 0, __type: "size" }; }
function color(hex) { return { hex: hex || "#000000", __type: "color" }; }
function pulse(on) { return { on: !!on, __type: "pulse" }; }
var inputs = {}, outputs = {}, everyFrame = false;
`;

const manifest = JSON.parse(read("Cantilever.tangoextension/extension.json"));
const engineSpec = manifest.patches[0];

function makeEngine() {
  const context = vm.createContext({});
  vm.runInContext(
    SCRIPT_PRELUDE + read("Cantilever.tangoextension/patches/engine.js"),
    context,
  );
  assert.equal(context.everyFrame, true, "the engine asks for every frame");
  let time = 0;
  const pulses = new Set(
    engineSpec.inputs.filter((p) => p.type === "pulse").map((p) => p.id),
  );
  return {
    context,
    // One frame with these inputs; pulses last this frame only, as in Tango.
    frame(given = {}) {
      const inputs = {};
      for (const p of engineSpec.inputs) {
        inputs[p.id] = pulses.has(p.id)
          ? false
          : (p.default ??
            (p.type === "bool"
              ? false
              : p.type === "point"
                ? { x: 0, y: 0 }
                : 0));
      }
      inputs.size = { width: 402, height: 874, __type: "size" };
      Object.assign(inputs, given);
      const outputs = {};
      context.evaluate(inputs, outputs, time);
      time += 1 / 60;
      return outputs;
    },
  };
}

// How many leading numbers each geometry step of Tango's canvas recording carries.
const GEOMETRY_ARITY = {
  m: 2,
  l: 2,
  q: 4,
  c: 6,
  a: 5,
  r: 4,
  rr: 4,
  e: 4,
  tr: 2,
  sc: 2,
  ro: 1,
  fr: 4,
  sr: 4,
  cr: 4,
  t: 0,
};

function makeView() {
  const context = vm.createContext({
    __measure: (text, size) => String(text).length * size * 0.55,
  });
  const [begin, take] = vm.runInContext(
    read("test/fixtures/tango-canvas.js"),
    context,
  );
  vm.runInContext(read("Cantilever.tangoextension/views/monument.js"), context);
  return {
    draw(scene) {
      const canvas = begin(402, 874);
      context.draw(canvas, { scene }, { width: 402, height: 874 }, 0);
      return JSON.parse(take());
    },
  };
}

// Where to put a finger to grab a mechanism: a point the engine's own hit test agrees on.
function grabPoint(engine, mechId) {
  const { context } = engine;
  const sim = context.game.sim;
  const camera = new context.Camera(sim.chapter, 402, 874);
  const mech = sim.getMechanism(mechId);
  const places = [context.handleOf(mech)];
  for (const seg of sim.chapter.segments) {
    if (seg.mechId !== mechId) continue;
    places.push(
      context.moveWithMechanism(
        [seg.cell[0], seg.cell[1] + 0.3, seg.cell[2]],
        mech,
        sim.getMechValue(mechId),
      ),
    );
  }
  for (const place of places) {
    const [x, y] = camera.project(place);
    const hit = context.hitTest({ x, y }, camera);
    if (hit?.mech && hit.mech.id === mechId) return { x, y, __type: "point" };
  }
  return null;
}

function tap(engine, at) {
  engine.frame({ down: true, position: at });
  engine.frame({ down: true, position: at });
  engine.frame({ down: false, position: at });
  for (let i = 0; i < 40; i++) engine.frame();
}

function solveByTouch(engine) {
  const sim = engine.context.game.sim;
  for (const mech of sim.chapter.mechanisms) {
    if (mech.autoOnly) continue;
    const at = grabPoint(engine, mech.id);
    assert.ok(at, `${mech.id} can be grabbed`);
    for (
      let n = 0;
      n < mech.stops.length && sim.getMechStep(mech.id) !== mech.solvedStep;
      n++
    )
      tap(engine, at);
    assert.equal(
      sim.getMechStep(mech.id),
      mech.solvedStep,
      `${mech.id} reaches its solved stop by taps`,
    );
  }
}

test("the manifest declares what Tango checks: plain port ids, known types and categories", () => {
  const types = new Set([
    "number",
    "bool",
    "pulse",
    "text",
    "color",
    "point",
    "size",
    "array",
    "json",
  ]);
  assert.match(manifest.id, /^[a-z0-9]+([.-][a-z0-9]+)*$/);
  for (const item of [...manifest.patches, ...manifest.views]) {
    assert.match(item.id, /^[A-Za-z][A-Za-z0-9_-]*$/);
    for (const p of [...(item.inputs ?? []), ...(item.outputs ?? [])]) {
      assert.match(p.id, /^[A-Za-z_][A-Za-z0-9_]*$/, p.id);
      assert.ok(types.has(p.type), `${p.id}: ${p.type}`);
    }
  }
});

test("every chapter is played to its end by touch alone", () => {
  const engine = makeEngine();
  let out = engine.frame();
  for (let chapter = 0; chapter < 5; chapter++) {
    assert.equal(engine.context.game.chapterIndex, chapter);
    solveByTouch(engine);
    out = engine.frame({ release: true });
    assert.equal(out.releaseLabel, "Recall Marble");
    for (let i = 0; i < 60 * 30 && !out.won; i++) out = engine.frame();
    assert.equal(
      out.won,
      true,
      `chapter ${chapter + 1}: ${engine.context.game.sim.marble.failReason}`,
    );
    assert.match(out.victoryHeading, /COMPLETE$/);
    out = engine.frame({ advance: true });
    assert.equal(out.won, false);
  }
  assert.equal(
    engine.context.game.chapterIndex,
    0,
    "the last chapter leads back to the first",
  );
  assert.match(out.progress, /◆/);
});

test("a stalled run says so, hints, and plays a sound once a frame at most", () => {
  const engine = makeEngine();
  engine.frame();
  let out = engine.frame({ release: true });
  let sounds = 0;
  for (let i = 0; i < 60 * 15 && engine.context.game.sim.isRunning(); i++) {
    out = engine.frame();
    if (out.play) {
      sounds++;
      assert.ok(out.soundName.length > 0);
    }
  }
  assert.equal(out.releaseLabel, "Retry Drop");
  assert.ok(sounds > 0);
  assert.ok(Object.keys(out.scene.glow).length > 0, "the next mechanism glows");
});

test("dragging a slider moves it continuously and snaps on release", () => {
  const engine = makeEngine();
  engine.frame();
  const sim = engine.context.game.sim;
  const at = grabPoint(engine, "slider_1");
  const mech = sim.getMechanism("slider_1");
  const camera = new engine.context.Camera(sim.chapter, 402, 874);
  const a = camera.project(mech.railAnchor);
  const b = camera.project(mech.railAnchor.map((v, i) => v + mech.axisVec[i]));
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  // It starts at its top stop (1); drag back along its rail, half a cell.
  const step = [((a[0] - b[0]) / length) * 2, ((a[1] - b[1]) / length) * 2];
  engine.frame({ down: true, position: at });
  let moved = null;
  for (let i = 1; i <= Math.round(length / 4); i++) {
    engine.frame({
      down: true,
      position: {
        x: at.x + step[0] * i,
        y: at.y + step[1] * i,
        __type: "point",
      },
    });
    moved = sim.getMechValue("slider_1");
  }
  assert.ok(moved > 0 && moved < 1, `between stops while held: ${moved}`);
  engine.frame({ down: false, position: at });
  for (let i = 0; i < 60; i++) engine.frame();
  assert.ok([0, 1].includes(sim.getMechValue("slider_1")));
});

test("the Monument view draws every chapter within Tango's drawing limit", () => {
  const engine = makeEngine();
  const view = makeView();
  const resting = view.draw(undefined);
  assert.ok(resting.length > 100, "draws before the engine has spoken");
  let most = 0;
  for (let chapter = 0; chapter < 5; chapter++) {
    engine.context.loadChapter(chapter);
    engine.context.game.sim.solveAll(true);
    let out = engine.frame({ release: true });
    for (let i = 0; i < 60 * 20; i++) {
      if (i % 20 === 0) {
        const ops = view.draw(out.scene);
        most = Math.max(most, ops.length);
        assert.ok(
          ops.length < 20000,
          `chapter ${chapter + 1}: ${ops.length} steps`,
        );
        for (const op of ops) {
          // Numbers reach here through JSON, where NaN and Infinity become null.
          for (const v of op.slice(1, 1 + (GEOMETRY_ARITY[op[0]] ?? 0))) {
            assert.ok(Number.isFinite(v), JSON.stringify(op));
          }
          if ((op[0] === "F" || op[0] === "S") && op[1].stops === undefined) {
            assert.match(
              op[1],
              /^#[0-9a-f]{6}([0-9a-f]{2})?$/i,
              JSON.stringify(op),
            );
          }
        }
      }
      out = engine.frame();
      if (out.won && engine.context.game.victoryAnim > 1.5) break;
    }
    assert.equal(out.won, true);
  }
  console.log(`most drawing steps in a frame: ${most}`);
});

test("the engine's scene survives a round trip through JSON, as Tango's ports carry it", () => {
  const engine = makeEngine();
  const out = engine.frame({ release: true });
  const once = JSON.stringify(out.scene);
  assert.equal(JSON.stringify(JSON.parse(once)), once);
  assert.ok(once.length < 4000, `${once.length} characters a frame`);
});
