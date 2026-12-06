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
import {
  corners,
  litFace,
  placement,
  screenPoint,
  sizeOf,
} from "../scripts/tango.mjs";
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

const VIEW = [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// The corners (by index, as `corners` numbers them) on the eye's side of every axis of
// a box whose true corners are `truth`: one, or more where an axis is edge-on.
function eyeCorners(truth) {
  let picks = [0];
  for (let i = 0; i < 3; i++) {
    const along = truth[1 << i].map((v, j) => v - truth[0][j]);
    const toward = dot3(along, VIEW);
    if (Math.abs(toward) < 1e-6 * Math.hypot(...along))
      picks = picks.flatMap((k) => [k, k | (1 << i)]);
    else if (toward > 0) picks = picks.map((k) => k | (1 << i));
  }
  return new Set(picks);
}

// Whether the box with corners `outer` holds every point of `inner`.
function holds(outer, inner) {
  const o = outer[0];
  const axes = [1, 2, 4].map((k) => outer[k].map((v, j) => v - o[j]));
  return inner.every((p) =>
    axes.every((a) => {
      const t =
        dot3(
          p.map((v, j) => v - o[j]),
          a,
        ) / dot3(a, a);
      return t > -1e-9 && t < 1 + 1e-9;
    }),
  );
}

// The worst distance, in points, between Tango's picture and the orthographic one, for
// every object of the visible chapter.
// - With `grow` (the default), the engine's last outputs are cabled into the document
//   as Tango shows it. Each object is grown by GROW on its hidden sides, so only the
//   corner on the eye's side of all three axes stays put: it must be within 0.75 pt, and
//   every other corner within 0.75 pt more than the growth can move it. `error` is the
//   larger of the first and how far the others are beyond their allowance; `eye` and
//   `other` are the plain worst of each.
// - Without, each object is placed by the correction alone, ungrown, and all eight
//   corners must be within 0.75 pt.
function worstError(engine, out, width, height, grow = true) {
  const index = engine.context.game.chapterIndex;
  const chapter = CHAPTERS[index];
  const name = `Chapter ${chapter.numeral} Scene`;
  const scenes = resolveScenes(document, engineNode.id, out);
  for (const [other, s] of Object.entries(scenes))
    assert.equal(s.visible, other === name, `${other} visible: ${s.visible}`);
  const scene = scenes[name];
  const camera = new shared.Camera(chapter, width, height);
  const allowance = shared.GROW * camera.scale * Math.SQRT2;
  const state = engineState(engine);
  const worst = { error: 0, eye: 0, name: "", other: 0 };
  for (const o of shared.sceneObjects(chapter)) {
    let values = scene.objects[o.id];
    if (!grow) {
      values = { ...shared.objectPorts(o, chapter, state, false) };
      values.scale = values.scaleX;
    }
    let placed = corners(values);
    let truth = truthCorners(o, state);
    let eye = null;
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
    } else if (grow) {
      eye = eyeCorners(truth);
      assert.ok(
        holds(trueCorners(o, state, true), trueCorners(o, state)),
        `${o.name}: the grown box holds the true one`,
      );
    }
    const errors = placed.map((p, k) => {
      const a = screenPoint(p, scene.inputs, width, height);
      const b = camera.project(truth[k]);
      return Math.hypot(a[0] - b[0], a[1] - b[1]);
    });
    // Where an axis is edge-on either end may be the one that grew: the eye-side corner
    // is then whichever of the candidates stayed put.
    let kept = -1;
    if (eye)
      for (const k of eye) if (kept < 0 || errors[k] < errors[kept]) kept = k;
    errors.forEach((error, k) => {
      const onEye = !eye || k === kept;
      if (onEye) worst.eye = Math.max(worst.eye, error);
      else worst.other = Math.max(worst.other, error);
      const beyond = onEye ? error : error - allowance;
      if (beyond > worst.error) {
        worst.error = beyond;
        worst.name = o.name;
      }
    });
  }
  return worst;
}

function setMech(engine, id, value) {
  const s = engine.context.game.sim.mechState[id];
  s.value = value;
  s.targetValue = value;
}

for (const [w, h] of [
  [402, 874],
  [390, 844],
]) {
  for (const grow of [false, true]) {
    const what = grow
      ? "grown on its hidden sides, each object's eye-side corner shows within 0.75 pt of the orthographic picture, the rest within the growth more"
      : "the correction alone shows every corner within 0.75 pt of the orthographic picture";
    test(`at ${w} x ${h}, ${what}`, () => {
      const worstByChapter = [];
      const engine = makeEngine();
      engine.size = { width: w, height: h };
      engine.frame();
      for (let index = 0; index < CHAPTERS.length; index++) {
        engine.context.loadChapter(index);
        const chapter = CHAPTERS[index];
        const worst = { error: 0, eye: 0, name: "", other: 0 };
        const check = (out) => {
          const e = worstError(engine, out, w, h, grow);
          if (e.error > worst.error) {
            worst.error = e.error;
            worst.name = e.name;
          }
          worst.eye = Math.max(worst.eye, e.eye);
          worst.other = Math.max(worst.other, e.other);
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
        for (
          let i = 0;
          i < 60 * 25 && engine.context.game.victoryAnim < 2;
          i++
        ) {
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
      const allowance =
        shared.GROW * new shared.Camera(CHAPTERS[0], w, h).scale * Math.SQRT2;
      const lines = worstByChapter.map((x, i) =>
        grow
          ? `${CHAPTERS[i].numeral} ${x.eye.toFixed(3)} / ${x.other.toFixed(3)} pt`
          : `${CHAPTERS[i].numeral} ${x.error.toFixed(3)} pt (${x.name})`,
      );
      console.log(
        grow
          ? `grown, at ${w} x ${h}, worst eye-side / other corner (others allowed about ${(0.75 + allowance).toFixed(2)} pt): ${lines.join("; ")}`
          : `ungrown, at ${w} x ${h}, worst corner: ${lines.join("; ")}`,
      );
    });
  }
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

// ---------------------------------------------------------------------------
// No gaps to see through

// The faces of a box as it truly stands: for each of its own axes and both ends, the
// outward normal, the center, and the two axes (with their lengths) it spans.
function facesOf(pose) {
  const m = shared.turnOf(pose.rot);
  const axis = (i) => [m[0][i], m[1][i], m[2][i]];
  const out = [];
  for (let i = 0; i < 3; i++) {
    for (const sign of [-1, 1]) {
      const normal = axis(i).map((v) => v * sign);
      const j = (i + 1) % 3;
      const k = (i + 2) % 3;
      out.push({
        across: [axis(j), pose.size[j]],
        center: pose.at.map((v, n) => v + (normal[n] * pose.size[i]) / 2),
        i,
        normal,
        sign,
        up: [axis(k), pose.size[k]],
      });
    }
  }
  return out;
}

// The part of convex polygon `points` (2D) inside the rectangle |x| <= a, |y| <= b.
function clipToRectangle(points, a, b) {
  let poly = points;
  for (const [axis, limit, sign] of [
    [0, a, 1],
    [0, a, -1],
    [1, b, 1],
    [1, b, -1],
  ]) {
    const inside = (p) => sign * p[axis] <= limit + 1e-9;
    const next = [];
    for (let n = 0; n < poly.length; n++) {
      const p = poly[n];
      const q = poly[(n + 1) % poly.length];
      if (inside(p)) next.push(p);
      if (inside(p) !== inside(q)) {
        const t = (sign * limit - p[axis]) / (q[axis] - p[axis]);
        next.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
    poly = next;
    if (!poly.length) break;
  }
  return poly;
}

function area(poly) {
  let sum = 0;
  for (let n = 0; n < poly.length; n++) {
    const p = poly[n];
    const q = poly[(n + 1) % poly.length];
    sum += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(sum) / 2;
}

// Where a true point lands once its box is grown and placed by `values`: the point
// moved onto the box's (grown) face `face`, in the box's own unit coordinates.
function placedOnFace(point, grownPose, face, values) {
  const m = shared.turnOf(grownPose.rot);
  const d = point.map((v, n) => v - grownPose.at[n]);
  const local = [0, 1, 2].map(
    (i) =>
      (m[0][i] * d[0] + m[1][i] * d[1] + m[2][i] * d[2]) / grownPose.size[i],
  );
  local[face.i] = face.sign * 0.5;
  const p = placement(values);
  const at = p.map(
    (row) => row[0] * local[0] + row[1] * local[1] + row[2] * local[2] + row[3],
  );
  const n = [0, 1, 2].map((r) => p[r][face.i] * face.sign);
  const length = Math.hypot(...n);
  return { at, normal: n.map((v) => v / length) };
}

// For boxes that truly touch, the face turned away from the eye, grown and placed as
// Tango places it, must reach the neighbour's face: the gap along its normal, sampled
// at the corners and the middle of where the faces meet, must be none or less.
function gapsOf(group, state, values) {
  const found = [];
  const poses = group.map((o) => ({
    grown: shared.objectPose(o, state, true),
    o,
    true: shared.objectPose(o, state),
  }));
  for (let a = 0; a < poses.length; a++) {
    for (let b = 0; b < poses.length; b++) {
      if (a === b) continue;
      for (const fa of facesOf(poses[a].true)) {
        // The face turned away from the eye; an edge-on one has no side to take.
        const toward = dot3(fa.normal, VIEW);
        if (!(toward < -1e-6)) continue;
        for (const fb of facesOf(poses[b].true)) {
          if (dot3(fa.normal, fb.normal) > -1 + 1e-9) continue;
          const off = fb.center.map((v, n) => v - fa.center[n]);
          if (Math.abs(dot3(off, fa.normal)) > 1e-6) continue;
          const [u, su] = fa.across;
          const [w, sw] = fa.up;
          const corners2 = [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ].map(([p, q]) => {
            const c = fb.center.map(
              (v, n) =>
                v +
                (p * fb.across[0][n] * fb.across[1]) / 2 +
                (q * fb.up[0][n] * fb.up[1]) / 2,
            );
            const r = c.map((v, n) => v - fa.center[n]);
            return [dot3(r, u), dot3(r, w)];
          });
          const shared2 = clipToRectangle(corners2, su / 2, sw / 2);
          if (shared2.length < 3 || area(shared2) < 1e-6) continue;
          const middle = [0, 1].map(
            (n) => shared2.reduce((t, p) => t + p[n], 0) / shared2.length,
          );
          let worst = -Infinity;
          for (const [x, y] of [...shared2, middle]) {
            const point = fa.center.map((v, n) => v + u[n] * x + w[n] * y);
            const pa = placedOnFace(
              point,
              poses[a].grown,
              fa,
              values[poses[a].o.id],
            );
            const pb = placedOnFace(
              point,
              poses[b].grown,
              fb,
              values[poses[b].o.id],
            );
            const gap = dot3(
              pb.at.map((v, n) => v - pa.at[n]),
              pa.normal,
            );
            worst = Math.max(worst, gap);
          }
          found.push({
            gap: worst,
            names: `${poses[a].o.name} / ${poses[b].o.name}`,
          });
        }
      }
    }
  }
  return found;
}

test("boxes that truly touch still meet once grown and corrected: no gap to see through", () => {
  const engine = makeEngine();
  engine.frame();
  let pairs = 0;
  let worst = { gap: -Infinity, names: "" };
  const take = (found) => {
    pairs += found.length;
    for (const f of found) if (f.gap > worst.gap) worst = f;
  };
  for (let index = 0; index < CHAPTERS.length; index++) {
    engine.context.loadChapter(index);
    const chapter = CHAPTERS[index];
    const name = `Chapter ${chapter.numeral} Scene`;
    const boxes = shared
      .sceneObjects(chapter)
      .filter((o) => o.form === "box" && !o.kind);
    const valuesNow = () =>
      resolveScenes(document, engineNode.id, engine.frame())[name].objects;
    let values = valuesNow();
    const still = boxes.filter((o) => !o.mechanism);
    take(gapsOf(still, engineState(engine), values));
    for (const m of chapter.mechanisms) {
      const group = boxes.filter((o) => o.mechanism?.id === m.id);
      for (const stop of m.stops) {
        setMech(engine, m.id, stop);
        values = valuesNow();
        take(gapsOf(group, engineState(engine), values));
      }
      setMech(engine, m.id, m.stops[m.initialStep]);
    }
  }
  console.log(
    `touching box pairs checked: ${pairs}; the widest gap left: ${worst.gap.toFixed(4)} (${worst.names}), below zero where the faces overlap`,
  );
  assert.ok(pairs > 0);
  assert.ok(worst.gap <= 1e-9, `${worst.names}: a gap of ${worst.gap}`);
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
