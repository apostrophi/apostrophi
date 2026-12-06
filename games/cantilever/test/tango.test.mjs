// Checks Cantilever.tango against Tango's source: the document's shape, the engine run as
// Tango runs a JavaScript patch (harness.mjs), and what the scene views show, worked out
// with a port of Tango's scene math (scripts/tango.mjs).

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CHAPTERS,
  counts,
  document,
  documentJSON,
  engineScript,
  FACES,
  FORM,
  lightingOf,
  outputCount,
  PALETTES,
  shared,
  toneAlbedo,
  toneTargets,
  trueCorners,
} from "../scripts/document.mjs";
import { corners, litFace, screenPoint, sizeOf } from "../scripts/tango.mjs";
import { loadPatch, resolveScenes } from "./harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const engineNode = document.graph.nodes.find((n) => n.kind === "javascript");

function makeEngine() {
  const patch = loadPatch(engineScript);
  const engine = {
    patch,
    context: patch.context,
    size: { width: 402, height: 874 },
    frame(given = {}) {
      return patch.run({ size: engine.size, ...given });
    },
  };
  return engine;
}

function allLayers() {
  const out = [];
  (function walk(l) {
    out.push(l);
    for (const c of l.children ?? []) walk(c);
  })(document.screen);
  return out;
}

// ---------------------------------------------------------------------------
// The document

test("the document is built and holds only document.json", () => {
  const path = join(root, "Cantilever.tango");
  assert.deepEqual(readdirSync(path), ["document.json"]);
  assert.equal(readFileSync(join(path, "document.json"), "utf8"), documentJSON);
  assert.ok(!existsSync(join(root, "Cantilever.tangoextension")));
});

test("the document uses only what Tango has: no extension, known kinds, version 5", () => {
  assert.equal(document.version, 5); // as the gallery's ProductScene and WeatherScene
  assert.ok(!documentJSON.includes('"custom"'));
  assert.ok(!documentJSON.includes("extensions"));
  // Layer kinds: Sources/PaperModel/Layer.swift. Node kinds: PatchKind in
  // Sources/PaperModel/Graph.swift (view, interaction, tap, javascript) and the standard
  // patches (layerSize, playSound, hapticFeedback in Sources/PaperEngine).
  const layerKinds = new Set(["screen", "view", "text", "symbol", "ellipse"]);
  for (const l of allLayers()) assert.ok(layerKinds.has(l.kind), l.kind);
  const nodeKinds = new Set([
    "view",
    "interaction",
    "tap",
    "javascript",
    "layerSize",
    "playSound",
    "hapticFeedback",
  ]);
  for (const n of document.graph.nodes)
    assert.ok(nodeKinds.has(n.kind), n.kind);
  // SceneObject.Shape (Sources/PaperModel/Scene.swift).
  const forms = new Set([
    "box",
    "roundedBox",
    "sphere",
    "cylinder",
    "cone",
    "capsule",
    "torus",
    "plane",
    "particles",
  ]);
  for (const l of allLayers())
    for (const o of l.scene?.objects ?? []) {
      assert.ok(forms.has(o[FORM]), o[FORM]);
      assert.match(o.id, /^[a-z0-9]+$/);
    }
});

test("the engine declares its ports as Tango reads them, and asks for every frame", () => {
  const patch = loadPatch(engineNode.script);
  assert.equal(patch.everyFrame, true);
  assert.ok(engineNode.script.startsWith("// Cantilever Engine"));
  assert.match(engineNode.script, /^inputs = \{$/m);
  assert.match(engineNode.script, /^outputs = \{$/m);
  const types = Object.fromEntries(
    patch.outputPorts.map((p) => [p.id, p.type]),
  );
  assert.equal(types.play, "pulse");
  assert.equal(types.chrome, "color");
  assert.equal(types.chapter1, "bool");
  const slots = Object.keys(types).filter((id) => id.startsWith("slot"));
  assert.ok(slots.length > 0);
  for (const id of slots) assert.equal(types[id], "number", id);
  const inputs = Object.fromEntries(
    patch.inputPorts.map((p) => [p.id, p.type]),
  );
  assert.deepEqual(inputs, {
    down: "bool",
    position: "point",
    size: "size",
    chapter: "number",
    release: "pulse",
    previous: "pulse",
    next: "pulse",
    reset: "pulse",
    hint: "pulse",
    sound: "pulse",
    replay: "pulse",
    advance: "pulse",
  });
  assert.ok(outputCount <= 1500, `${outputCount} outputs`);
  console.log(`engine outputs: ${outputCount}`);
});

// SceneUse.inputs and SceneObject.inputs (Sources/PaperModel/Scene.swift).
const SCENE_INPUTS = new Set([
  "cameraYaw",
  "cameraPitch",
  "cameraDistance",
  "fieldOfView",
  "lightYaw",
  "lightPitch",
  "lightIntensity",
  "lightColor",
  "environment",
  "environmentRotation",
  "environmentIntensity",
  "backdrop",
  "exposure",
  "rayTracing",
  "bloom",
]);
const OBJECT_INPUTS = new Set([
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
  "color",
  "metalness",
  "roughness",
  "visible",
  "opacity",
  "transmission",
  "ior",
  "softness",
  "emission",
  "emissionColor",
  "texture",
  "textureScale",
  "model",
  "particle",
  "count",
  "time",
  "spreadX",
  "spreadY",
  "spreadZ",
  "velocityX",
  "velocityY",
  "velocityZ",
  "size",
  "sizeRange",
  "stretch",
  "sway",
  "seed",
  "density",
  "coverage",
  "fluffiness",
  "drift",
]);

test("every cable starts and ends at a port that exists", () => {
  const nodes = new Map(document.graph.nodes.map((n) => [n.id, n]));
  const layers = new Map(allLayers().map((l) => [l.id, l]));
  const patch = loadPatch(engineNode.script);
  const engineIn = new Set(patch.inputPorts.map((p) => p.id));
  const engineOut = new Set(patch.outputPorts.map((p) => p.id));
  const outputsOf = {
    interaction: ["down", "position"],
    layerSize: ["size"],
    tap: ["tapped"],
  };
  const inputsOf = {
    playSound: ["trigger", "sound", "volume"],
    hapticFeedback: ["trigger", "style"],
  };
  const layerPorts = new Set([
    "text",
    "opacity",
    "visible",
    "fill",
    "strokeColor",
    "textColor",
    "symbol",
  ]);
  for (const c of document.graph.connections) {
    const from = nodes.get(c.from.node);
    const to = nodes.get(c.to.node);
    assert.ok(from && to, JSON.stringify(c));
    if (from.kind === "javascript")
      assert.ok(engineOut.has(c.from.port), c.from.port);
    else
      assert.ok(
        outputsOf[from.kind]?.includes(c.from.port),
        `${from.kind}.${c.from.port}`,
      );
    const port = c.to.port;
    if (to.kind === "javascript") assert.ok(engineIn.has(port), port);
    else if (to.kind === "view" && port.startsWith("scene.")) {
      const parts = port.split(".");
      const scene = layers.get(to.layerID).scene;
      assert.ok(scene, port);
      if (parts.length === 2) assert.ok(SCENE_INPUTS.has(parts[1]), port);
      else {
        assert.equal(parts.length, 3, port);
        assert.ok(
          to.scene.some((e) => e.id === parts[1]),
          port,
        );
        assert.ok(
          scene.objects.some((o) => o.id === parts[1]),
          port,
        );
        assert.ok(OBJECT_INPUTS.has(parts[2]), port);
      }
    } else if (to.kind === "view") assert.ok(layerPorts.has(port), port);
    else assert.ok(inputsOf[to.kind]?.includes(port), `${to.kind}.${port}`);
  }
  // Every scene view's patch lists its objects, as Document.normalize keeps them.
  for (const n of document.graph.nodes) {
    const scene = layers.get(n.layerID)?.scene;
    if (scene)
      assert.deepEqual(
        n.scene,
        scene.objects.map((o) => ({ id: o.id, name: o.name })),
      );
  }
});

test("no object stores a size along its axes and has `scale` cabled", () => {
  const layers = new Map(allLayers().map((l) => [l.id, l]));
  const nodes = new Map(document.graph.nodes.map((n) => [n.id, n]));
  for (const c of document.graph.connections) {
    const parts = c.to.port.split(".");
    if (parts[0] !== "scene" || parts[2] !== "scale") continue;
    const scene = layers.get(nodes.get(c.to.node).layerID).scene;
    const o = scene.objects.find((x) => x.id === parts[1]);
    for (const axis of ["scaleX", "scaleY", "scaleZ"])
      assert.equal(
        o.values[axis],
        undefined,
        `${o.name} stores ${axis} and has scale cabled`,
      );
  }
});

test("no object is longer than 1.25 units along any axis", () => {
  for (const chapter of CHAPTERS) {
    for (const o of shared.sceneObjects(chapter))
      for (const v of o.size) assert.ok(v <= 1.25, `${o.name}: ${o.size}`);
  }
  for (const l of allLayers())
    for (const o of l.scene?.objects ?? []) {
      if (o[FORM] === "particles") continue;
      for (const axis of ["scale", "scaleX", "scaleY", "scaleZ"])
        assert.ok((o.values[axis]?.value ?? 1) <= 1.25 * 1.1, `${o.name}`);
    }
});

// ---------------------------------------------------------------------------
// What the scenes show

// Where the original's orthographic camera shows each corner of an object, from its
// shape at the chapter's start moved by its mechanism with sim.js's moveWithMechanism.
function truthCorners(o, state) {
  if (o.kind) return trueCorners(o, state);
  const rest = corners({
    x: o.at[0],
    y: o.at[1],
    z: o.at[2],
    rotationX: o.rot.x,
    rotationY: o.rot.y,
    rotationZ: o.rot.z,
    scaleX: o.size[0],
    scaleY: o.size[1],
    scaleZ: o.size[2],
  });
  if (!o.mechanism) return rest;
  return rest.map((p) =>
    shared.moveWithMechanism(p, o.mechanism, state.mech[o.mechanism.id]),
  );
}

function engineState(engine) {
  const { game } = engine.context;
  const sim = game.sim;
  const mech = {};
  for (const m of sim.chapter.mechanisms) mech[m.id] = sim.getMechValue(m.id);
  const wheels = {};
  for (const id in sim.wheelSpins) wheels[id] = sim.wheelSpins[id].angle;
  const m = sim.marble;
  const hidden =
    m.status === "portal" &&
    m.portalTime / m.portalDur > 0.28 &&
    m.portalTime / m.portalDur < 0.72;
  return shared.makeSceneState(
    sim.chapter,
    mech,
    wheels,
    game.elapsed,
    game.victoryAnim,
    {
      pos: m.pos,
      hidden,
    },
  );
}

// The worst distance, in points, between Tango's picture and the orthographic one, for
// every object of the visible chapter, with the engine's last outputs cabled in.
function worstError(engine, out, width, height) {
  const index = engine.context.game.chapterIndex;
  const chapter = CHAPTERS[index];
  const name = `Chapter ${chapter.numeral} Scene`;
  const scenes = resolveScenes(document, engineNode.id, out);
  for (const [other, s] of Object.entries(scenes))
    assert.equal(s.visible, other === name, `${other} visible: ${s.visible}`);
  const scene = scenes[name];
  const camera = new shared.Camera(chapter, width, height);
  const state = engineState(engine);
  let worst = { error: 0, name: "" };
  for (const o of shared.sceneObjects(chapter)) {
    const values = scene.objects[o.id];
    let placed = corners(values);
    let truth = truthCorners(o, state);
    if (o.form === "sphere") {
      // A sphere looks the same however it is turned, so its rotation is not cabled:
      // compare the ends of its outline across and up the screen instead of corners.
      const r = sizeOf(values)[0] / 2;
      const c = [values.x, values.y, values.z];
      const pose = shared.objectPose(o, state);
      const t = pose.size[0] / 2;
      const across = [Math.SQRT1_2, 0, -Math.SQRT1_2];
      const up = [-1 / Math.sqrt(6), 2 / Math.sqrt(6), -1 / Math.sqrt(6)];
      const ends = (center, radius) =>
        [across, up].flatMap((d) =>
          [1, -1].map((sign) => center.map((v, i) => v + sign * radius * d[i])),
        );
      placed = ends(c, r);
      truth = ends(pose.at, t);
    }
    for (let k = 0; k < placed.length; k++) {
      const a = screenPoint(placed[k], scene.inputs, width, height);
      const b = camera.project(truth[k]);
      const error = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (error > worst.error) worst = { error, name: o.name };
    }
  }
  return worst;
}

function setMech(engine, id, value) {
  const s = engine.context.game.sim.mechState[id];
  s.value = value;
  s.targetValue = value;
}

const worstByChapter = [];

for (const [w, h] of [
  [402, 874],
  [390, 844],
]) {
  test(`at ${w} x ${h} every object shows within 0.75 pt of the orthographic picture`, () => {
    const engine = makeEngine();
    engine.size = { width: w, height: h };
    engine.frame();
    for (let index = 0; index < CHAPTERS.length; index++) {
      engine.context.loadChapter(index);
      const chapter = CHAPTERS[index];
      let worst = { error: 0 };
      const check = (out) => {
        const e = worstError(engine, out, w, h);
        if (e.error > worst.error) worst = e;
      };
      check(engine.frame());
      for (const m of chapter.mechanisms) {
        const values = [];
        m.stops.forEach((stop, i) => {
          values.push(stop);
          if (i > 0) values.push((stop + m.stops[i - 1]) / 2);
        });
        for (const v of values) {
          setMech(engine, m.id, v);
          check(engine.frame());
        }
        setMech(engine, m.id, m.stops[m.initialStep]);
      }
      // A solved run: the marble, the wheel's blades and the crown as they move.
      engine.context.game.sim.solveAll(true);
      let out = engine.frame({ release: true });
      for (let i = 0; i < 60 * 25 && engine.context.game.victoryAnim < 2; i++) {
        out = engine.frame();
        if (i % 7 === 0) check(out);
      }
      assert.equal(out.won, true);
      assert.ok(
        worst.error < 0.75,
        `chapter ${index + 1}: ${worst.error.toFixed(3)} pt at ${worst.name}`,
      );
      worstByChapter[index] = worst;
    }
    console.log(
      `worst corner error by chapter at ${w} x ${h}: ${worstByChapter
        .map(
          (x, i) =>
            `${CHAPTERS[i].numeral} ${x.error.toFixed(3)} pt (${x.name})`,
        )
        .join("; ")}`,
    );
  });
}

test("a chapter's scene is right on the first frame it is shown", () => {
  const engine = makeEngine();
  let out = engine.frame();
  for (let i = 0; i < CHAPTERS.length; i++) {
    out = engine.frame({ next: true });
    const index = engine.context.game.chapterIndex;
    assert.equal(index, (i + 1) % CHAPTERS.length);
    for (let c = 0; c < CHAPTERS.length; c++)
      assert.equal(out[`chapter${c + 1}`], c === index);
    assert.ok(worstError(engine, out, 402, 874).error < 0.75);
  }
  out = engine.frame({ previous: true });
  assert.equal(out.chapter5, true);
  assert.equal(out.chapter1, false);
  assert.ok(worstError(engine, out, 402, 874).error < 0.75);
});

test("the marble's cabled place follows the simulation", () => {
  const engine = makeEngine();
  engine.frame();
  engine.context.game.sim.solveAll(true);
  const marble = shared
    .sceneObjects(CHAPTERS[0])
    .find((o) => o.kind === "marble");
  let out = engine.frame({ release: true });
  for (let i = 0; i < 200; i++) {
    out = engine.frame();
    const scene = resolveScenes(document, engineNode.id, out)[
      "Chapter I Scene"
    ];
    const placed = scene.objects[marble.id];
    const pos = engine.context.game.sim.marble.pos;
    const camera = new shared.Camera(CHAPTERS[0], 402, 874);
    const want = camera.project([pos[0], pos[1] + 0.145, pos[2]]);
    const got = screenPoint(
      [placed.x, placed.y, placed.z],
      scene.inputs,
      402,
      874,
    );
    assert.ok(Math.hypot(want[0] - got[0], want[1] - got[1]) < 0.01);
  }
});

// ---------------------------------------------------------------------------
// Playing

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
    if (hit?.mech && hit.mech.id === mechId) return { x, y };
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

test("every chapter is unsolved as it starts, and is played to its end by touch alone", () => {
  const engine = makeEngine();
  let out = engine.frame();
  for (let chapter = 0; chapter < 5; chapter++) {
    assert.equal(engine.context.game.chapterIndex, chapter);
    assert.equal(engine.context.game.sim.isUserSolved(), false);
    solveByTouch(engine);
    out = engine.frame({ release: true });
    assert.equal(out.releaseLabel, "Recall Marble");
    for (let i = 0; i < 60 * 30 && !out.won; i++) out = engine.frame();
    assert.equal(
      out.won,
      true,
      `chapter ${chapter + 1}: ${engine.context.game.sim.marble.failReason}`,
    );
    assert.equal(out.petals, true);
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

test("a stalled run says so, hints by a glow, and plays a sound once a frame at most", () => {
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
  assert.ok(
    out.glow1 + out.glow2 + out.glow3 + out.glow4 > 0,
    "the next mechanism glows",
  );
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
      position: { x: at.x + step[0] * i, y: at.y + step[1] * i },
    });
    moved = sim.getMechValue("slider_1");
  }
  assert.ok(moved > 0 && moved < 1, `between stops while held: ${moved}`);
  engine.frame({ down: false, position: at });
  for (let i = 0; i < 60; i++) engine.frame();
  assert.ok([0, 1].includes(sim.getMechValue("slider_1")));
});

test("a frame of the engine takes under 2 ms on average", () => {
  const engine = makeEngine();
  engine.frame();
  for (let i = 0; i < 300; i++) engine.frame(); // warm up
  let frames = 0;
  let spent = 0;
  for (let index = 0; index < CHAPTERS.length; index++) {
    engine.context.loadChapter(index);
    engine.context.game.sim.solveAll(true);
    engine.frame({ release: true });
    for (let i = 0; i < 600; i++) {
      const t0 = performance.now();
      engine.frame();
      spent += performance.now() - t0;
      frames++;
    }
  }
  const average = spent / frames;
  console.log(
    `engine frame: ${average.toFixed(3)} ms on average over ${frames} frames`,
  );
  assert.ok(average < 2, `${average} ms`);
});

// ---------------------------------------------------------------------------
// Light

test("lit matte blocks come out near the palette's three tones (a prediction)", () => {
  const rows = [];
  const hex = (rgb) =>
    `#${rgb
      .map((v) =>
        Math.round(Math.min(1, Math.max(0, v)) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  const lum = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  for (const chapter of CHAPTERS) {
    const id = chapter.paletteId;
    for (const tone of ["stone", "accent", "mech"]) {
      const albedo = toneAlbedo(id, tone);
      const targets = toneTargets(PALETTES[id], tone);
      const lit = FACES.map((n) => litFace(albedo, n, lightingOf(id), 0.95));
      rows.push(
        `${id.padEnd(17)} ${tone.padEnd(7)} albedo ${hex(albedo)}  top ${targets[0]}→${hex(lit[0])}  +x ${targets[1]}→${hex(lit[1])}  +z ${targets[2]}→${hex(lit[2])}`,
      );
      // Light top, mid +x face, darker +z face, as the original paints a block.
      assert.ok(
        lum(lit[0]) > lum(lit[1]) && lum(lit[1]) > lum(lit[2]),
        `${id} ${tone}`,
      );
    }
  }
  console.log(`palette color → predicted lit color\n${rows.join("\n")}`);
});

test("counts", () => {
  for (const c of counts) assert.ok(c.objects < 400, JSON.stringify(c));
  console.log(
    counts
      .map(
        (c) =>
          `chapter ${c.chapter}: ${c.objects} objects, ${c.moving} moving, ${c.cables} cables`,
      )
      .join("\n"),
  );
});
