// Makes Cantilever.tango's document from src/: a document with no extension. The engine is one
// JavaScript patch whose script is the shared files joined, and each chapter is a scene
// view (Tango's 3D view) whose objects are made by src/scene.js.
//
// Objects that never move are stored in the document, already placed for Tango's
// camera (see `correct` in src/scene.js). Objects that move are cabled from the
// engine's numbered slot outputs. Run with `node scripts/build.mjs`; `--check` fails if
// the committed document differs from what would be written.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { albedoFor, corners, screenPoint } from "./tango.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

export const SOURCES = [
  "src/chapters.js",
  "src/sim.js",
  "src/camera.js",
  "src/scene.js",
  "src/engine.js",
];

// The shared files, run once here for the objects and their places.
const shared = vm.createContext({ Math, JSON, Object, Array, Number, Error });
for (const path of SOURCES.slice(0, 4))
  vm.runInContext(read(path), shared, { filename: path });
const {
  CHAPTERS,
  PALETTES,
  SCENE_MATERIALS,
  SCENE_YAW,
  SCENE_PITCH,
  SCENE_FOV,
  sceneObjects,
  isDynamic,
  isUniform,
  objectPorts,
  objectPose,
  initialSceneState,
  sceneDistance,
  turnOf,
  turnPoint,
  Camera,
} = shared;

// ---------------------------------------------------------------------------
// Light. Each palette's scene has one light and a preset of surroundings, chosen so a
// matte block's top, +x and +z faces come out near the palette's top, left and right
// colors (scripts/tango.mjs ports Tango's shading; the test prints the comparison).

export const LIGHTING = {
  terracotta_dawn: {
    lightYaw: 120,
    lightPitch: 60,
    lightIntensity: 5,
    lightColor: "#ffdcb8",
    environment: "Studio",
    environmentIntensity: 0.65,
    exposure: 1,
  },
  rose_cloister: {
    lightYaw: 130,
    lightPitch: 60,
    lightIntensity: 4,
    lightColor: "#ffe6cc",
    environment: "Studio",
    environmentIntensity: 0.5,
    exposure: 1,
  },
  cobalt_blueprint: {
    lightYaw: 120,
    lightPitch: 65,
    lightIntensity: 2.5,
    lightColor: "#fff2e4",
    environment: "Studio",
    environmentIntensity: 0.35,
    exposure: 1,
  },
  jade_temple: {
    lightYaw: 110,
    lightPitch: 70,
    lightIntensity: 5,
    lightColor: "#ffdcb8",
    environment: "Daylight",
    environmentIntensity: 0.35,
    exposure: 1,
  },
  riso_noir: {
    lightYaw: 110,
    lightPitch: 65,
    lightIntensity: 2.5,
    lightColor: "#ffdcb8",
    environment: "Studio",
    environmentIntensity: 0.35,
    exposure: 1,
  },
};

const hexRGB = (hex) =>
  [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
const rgbHex = (rgb) =>
  `#${rgb
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;

export const FACES = [
  [0, 1, 0],
  [1, 0, 0],
  [0, 0, 1],
];

// A tone's top, +x and +z colors, as the original paints them.
export function toneTargets(palette, tone) {
  switch (tone) {
    case "accent":
      return [palette.accentTop, palette.accentLeft, palette.accentRight];
    case "mech":
      return [palette.mechTop, palette.mechLeft, palette.mechRight];
    case "gold":
      return [palette.gold, palette.gold, palette.coral];
    case "channel":
      return [palette.channelFloor, palette.channelRim, palette.stoneRight];
    case "dark":
      return [palette.portal, palette.portal, palette.ink];
    case "coral":
      return [palette.coral, palette.coral, palette.accentRight];
    case "marble":
      return [palette.marble, palette.marble, palette.marble];
    default:
      return [palette.stoneTop, palette.stoneLeft, palette.stoneRight];
  }
}

export function lightingOf(paletteId) {
  const l = LIGHTING[paletteId];
  return { ...l, lightColor: hexRGB(l.lightColor) };
}

// The albedo a tone is given in a palette's light.
export function toneAlbedo(paletteId, tone) {
  const targets = toneTargets(PALETTES[paletteId], tone).map(hexRGB);
  const material = SCENE_MATERIALS[tone] || SCENE_MATERIALS.stone;
  // A channel floor is thin and seen from above: only its top counts.
  const weights = tone === "channel" ? [1, 0, 0] : null;
  return albedoFor(
    targets,
    FACES,
    lightingOf(paletteId),
    material.roughness,
    weights,
  );
}

// ---------------------------------------------------------------------------
// Which of a moving object's ports need a cable. A port is left uncabled (stored at
// the chapter's start) when that keeps the object within PRUNE_LIMIT points of where
// the orthographic camera shows it, grown as the scene grows it, over the whole range
// it moves through.

const PRUNE_LIMIT = 0.5;
const SIZES = [
  [402, 874],
  [390, 844],
];

function sceneInputs(chapter) {
  return {
    cameraYaw: SCENE_YAW,
    cameraPitch: SCENE_PITCH,
    cameraDistance: sceneDistance(chapter),
    fieldOfView: SCENE_FOV,
  };
}

// The true corners of an object in a state, in the world; grown on its hidden sides
// (as the scene places it) when `grow` is set.
export function trueCorners(o, state, grow = false) {
  const pose = objectPose(o, state, grow);
  const m = turnOf(pose.rot);
  const out = [];
  for (let k = 0; k < 8; k++) {
    const local = [
      (k & 1 ? 0.5 : -0.5) * pose.size[0],
      (k & 2 ? 0.5 : -0.5) * pose.size[1],
      (k & 4 ? 0.5 : -0.5) * pose.size[2],
    ];
    const p = turnPoint(m, local);
    out.push([pose.at[0] + p[0], pose.at[1] + p[1], pose.at[2] + p[2]]);
  }
  return out;
}

// The states a moving object passes through, for judging which ports it needs.
function statesOf(o, chapter) {
  const start = initialSceneState(chapter);
  const states = [];
  const values = (m) => {
    const lo = Math.min(...m.stops);
    const hi = Math.max(...m.stops);
    return Array.from({ length: 9 }, (_, i) => lo + ((hi - lo) * i) / 8);
  };
  const withMech = (extra) => {
    if (!o.mechanism) return [extra];
    return values(o.mechanism).map((v) => ({
      ...extra,
      mech: { ...start.mech, [o.mechanism.id]: v },
    }));
  };
  if (o.kind === "blade") {
    for (let i = 0; i < 12; i++)
      states.push({ ...start, wheels: { [o.wheel]: (i / 12) * Math.PI * 2 } });
  } else if (o.kind === "crown") {
    for (let t = 0; t < 6; t += 0.37)
      for (const victory of [0, 0.5, 2])
        states.push(...withMech({ ...start, time: t, victory }));
  } else {
    states.push(...withMech(start));
  }
  return states;
}

function worstError(o, chapter, states, fixed, cabled) {
  const scene = sceneInputs(chapter);
  let worst = 0;
  for (const state of states) {
    const ports = objectPorts(o, chapter, state);
    ports.scale = ports.scaleX;
    const values = {};
    for (const key of portsFor(o))
      values[key] = cabled.has(key) ? ports[key] : fixed[key];
    const placed = corners(values);
    const truth = trueCorners(o, state, true);
    for (const [w, h] of SIZES) {
      const camera = new Camera(chapter, w, h);
      for (let k = 0; k < 8; k++) {
        const a = screenPoint(placed[k], scene, w, h);
        const b = camera.project(truth[k]);
        worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1]));
      }
    }
  }
  return worst;
}

// The ports an object is placed by: `scale` alone for one the same size every way.
export function portsFor(o) {
  const scales = isUniform(o) ? ["scale"] : ["scaleX", "scaleY", "scaleZ"];
  return ["x", "y", "z", "rotationX", "rotationY", "rotationZ", ...scales];
}

function cabledPorts(o, chapter, fixed) {
  // A sphere looks the same however it is turned.
  const cabled = new Set(portsFor(o));
  if (o.form === "sphere")
    for (const key of ["rotationX", "rotationY", "rotationZ"])
      cabled.delete(key);
  if (o.kind === "marble") return cabled;
  const states = statesOf(o, chapter);
  const order = [
    "scale",
    "scaleX",
    "scaleY",
    "scaleZ",
    "rotationX",
    "rotationZ",
    "rotationY",
    "x",
    "y",
    "z",
  ];
  for (const key of order) {
    if (!cabled.has(key)) continue;
    cabled.delete(key);
    if (worstError(o, chapter, states, fixed, cabled) >= PRUNE_LIMIT)
      cabled.add(key);
  }
  return cabled;
}

// ---------------------------------------------------------------------------
// The document

const ids = new Set();
function uuid(name) {
  const h = createHash("sha1")
    .update(`cantilever:${name}`)
    .digest("hex")
    .toUpperCase();
  const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-A${h.slice(17, 20)}-${h.slice(20, 32)}`;
  if (ids.has(id)) throw new Error(`duplicate id for ${name}`);
  ids.add(id);
  return id;
}

function hexColor(hex, alpha = 1) {
  const h = hex.replace("#", "");
  const c = (i) => Number.parseInt(h.slice(i, i + 2), 16) / 255;
  return {
    type: "color",
    value: { red: c(0), green: c(2), blue: c(4), alpha },
  };
}
const num = (value) => ({ type: "number", value });
const text = (value) => ({ type: "text", value });
const bool = (value) => ({ type: "bool", value });
const point = (x, y) => ({ type: "point", value: { x, y } });
const size = (width, height) => ({ type: "size", value: { width, height } });

// The first chapter's colors are what the chrome shows before the engine's first frame.
const INK = "#1d1c2b";
const PAPER = "#fbf3e8";
const GOLD = "#f4c752";
const SERIF = "New York";

const layers = new Map(); // name -> layer

function layer(kind, name, properties, children = [], extra = {}) {
  if (layers.has(name)) throw new Error(`two views are called ${name}`);
  const l = { id: uuid(`layer:${name}`), kind, name, properties, ...extra };
  if (children.length) l.children = children;
  layers.set(name, l);
  return l;
}

function label(name, words, props = {}) {
  const properties = {
    text: text(words),
    fontSize: num(props.fontSize ?? 13),
    fontWeight: num(props.fontWeight ?? 600),
    textColor: props.textColor ?? hexColor(PAPER),
    widthMode: text(props.widthMode ?? "Auto"),
    heightMode: text("Auto"),
  };
  if (props.width) properties.size = size(props.width, 20);
  if (props.fontFamily) properties.fontFamily = text(props.fontFamily);
  if (props.textAlignment) properties.textAlignment = text(props.textAlignment);
  if (props.singleLine) properties.singleLine = bool(true);
  return layer("text", name, { ...properties, ...props.extra });
}

function glyph(name, symbol, side, color = hexColor(PAPER)) {
  return layer("symbol", name, {
    symbol: text(symbol),
    fill: color,
    size: size(side, side),
    position: point(0, 0),
  });
}

function pill(name, props, children) {
  const properties = {
    layout: text("Stack"),
    axis: text(props.axis ?? "Horizontal"),
    alignment: text("Center"),
    distribution: text("Center"),
    spacing: num(props.spacing ?? 8),
    paddingHorizontal: num(props.paddingHorizontal ?? 14),
    paddingVertical: num(props.paddingVertical ?? 0),
    cornerRadius: num(props.cornerRadius ?? 999),
    fill: props.fill ?? hexColor(INK, 0.78),
    strokeColor: props.strokeColor ?? hexColor(PAPER, 0.22),
    strokeWidth: num(props.strokeWidth ?? 1),
    backgroundBlur: num(props.blur ?? 10),
    widthMode: text(props.widthMode ?? "Auto"),
    heightMode: text(props.heightMode ?? "Fixed"),
    size: size(props.width ?? 100, props.height ?? 42),
  };
  if (props.anchor) properties.anchor = point(...props.anchor);
  if (props.position) properties.position = point(...props.position);
  if (props.shadow) {
    properties.shadowColor = hexColor("#000000", 0.22);
    properties.shadowRadius = num(24);
    properties.shadowOffset = point(0, 8);
  }
  return layer("view", name, { ...properties, ...props.extra }, children);
}

// A round icon button: a pill with one glyph.
function iconButton(name, symbol, glyphName) {
  return pill(
    name,
    { width: 42, height: 42, widthMode: "Fixed", paddingHorizontal: 0 },
    [glyph(glyphName, symbol, 17)],
  );
}

// A borderless arrow inside the chapter pill.
function navButton(name, symbol) {
  return pill(
    name,
    {
      width: 34,
      height: 42,
      widthMode: "Fixed",
      paddingHorizontal: 0,
      fill: hexColor(INK, 0),
      strokeWidth: 0,
      blur: 0,
    },
    [glyph(`${name} Glyph`, symbol, 15)],
  );
}

const chapterPill = pill(
  "Chapter Pill",
  { position: [12, 60], paddingHorizontal: 2, spacing: 4, height: 44 },
  [
    navButton("Previous", "chevron.left"),
    label("Numeral", "I", {
      fontFamily: SERIF,
      fontSize: 16,
      fontWeight: 700,
      textColor: hexColor(GOLD),
    }),
    label("Title Dot", "·", {
      fontSize: 14,
      fontWeight: 400,
      textColor: hexColor(PAPER, 0.45),
    }),
    label("Title", "The Aqueduct", {
      fontFamily: SERIF,
      fontSize: 16,
      fontWeight: 600,
      singleLine: true,
    }),
    navButton("Next", "chevron.right"),
  ],
);

const actions = layer(
  "view",
  "Actions",
  {
    layout: text("Stack"),
    axis: text("Horizontal"),
    alignment: text("Center"),
    distribution: text("End"),
    spacing: num(6),
    anchor: point(1, 0),
    position: point(-12, 61),
    widthMode: text("Auto"),
    size: size(138, 42),
  },
  [
    iconButton("Hint Button", "questionmark", "Hint Glyph"),
    iconButton("Sound Button", "speaker.wave.2.fill", "Sound Glyph"),
    iconButton("Reset Button", "arrow.counterclockwise", "Reset Glyph"),
  ],
);

const subtitle = pill(
  "Subtitle Pill",
  {
    anchor: [0.5, 0],
    position: [0, 116],
    heightMode: "Auto",
    paddingVertical: 7,
    paddingHorizontal: 14,
    cornerRadius: 18,
    blur: 8,
  },
  [
    label(
      "Subtitle",
      "Turn the brass viaduct and slide the lower gate into alignment.",
      {
        fontSize: 12.5,
        fontWeight: 500,
        widthMode: "Fixed",
        width: 320,
        textAlignment: "Center",
      },
    ),
  ],
);

const toast = pill(
  "Toast Pill",
  {
    anchor: [0.5, 0],
    position: [0, 116],
    height: 30,
    spacing: 7,
    fill: hexColor("#191624", 0.88),
    strokeColor: hexColor(GOLD),
    extra: { opacity: num(0) },
  },
  [
    label("Toast Diamond", "◆", { fontSize: 10, textColor: hexColor(GOLD) }),
    label("Toast", "PERSPECTIVE ALIGNED", {
      fontSize: 11,
      fontWeight: 600,
      textColor: hexColor(GOLD),
      fontFamily: "SF Mono",
    }),
  ],
);

const cue = pill("Cue", { anchor: [0.5, 1], position: [0, -150], height: 28 }, [
  label("Cue Words", "Tap or drag the dotted cranks and stone blocks", {
    fontSize: 12,
    fontWeight: 500,
  }),
]);

const releaseButton = pill(
  "Release Button",
  {
    anchor: [0.5, 1],
    position: [0, -78],
    height: 48,
    spacing: 10,
    paddingHorizontal: 24,
    strokeColor: hexColor(GOLD),
    strokeWidth: 1.5,
    blur: 12,
    shadow: true,
  },
  [
    layer("ellipse", "Marble Dot", {
      fill: hexColor(GOLD),
      size: size(11, 11),
      position: point(0, 0),
    }),
    label("Release Label", "Release Marble", { fontSize: 13, fontWeight: 600 }),
  ],
);

const progress = label("Progress", "●  ○  ○  ○  ○", {
  fontSize: 11,
  textColor: hexColor(GOLD),
  extra: { anchor: point(0.5, 1), position: point(0, -46) },
});

const victoryCard = pill(
  "Victory Card",
  {
    axis: "Vertical",
    anchor: [0.5, 0.5],
    position: [0, 0],
    widthMode: "Fixed",
    heightMode: "Auto",
    width: 340,
    spacing: 8,
    paddingHorizontal: 24,
    paddingVertical: 26,
    cornerRadius: 22,
    fill: hexColor("#161422", 0.9),
    strokeColor: hexColor(GOLD),
    blur: 16,
    shadow: true,
    extra: { visible: bool(false) },
  },
  [
    label("Victory Ornament", "◇", {
      fontSize: 24,
      fontWeight: 400,
      textColor: hexColor(GOLD),
    }),
    label("Victory Heading", "CHAPTER I COMPLETE", {
      fontSize: 11,
      textColor: hexColor(GOLD),
      fontFamily: "SF Mono",
    }),
    label("Victory Title", "The Aqueduct", {
      fontFamily: SERIF,
      fontSize: 30,
      fontWeight: 600,
    }),
    label("Victory Note", "The sanctuary stone resonates.", {
      fontSize: 14,
      fontWeight: 400,
      widthMode: "Fixed",
      width: 292,
      textAlignment: "Center",
      textColor: hexColor(PAPER, 0.78),
    }),
    layer("view", "Victory Gap", {
      size: size(10, 10),
      widthMode: text("Fixed"),
      heightMode: text("Fixed"),
    }),
    layer(
      "view",
      "Victory Actions",
      {
        layout: text("Stack"),
        axis: text("Horizontal"),
        alignment: text("Center"),
        distribution: text("Center"),
        spacing: num(10),
        widthMode: text("Auto"),
        size: size(260, 42),
      },
      [
        pill(
          "Replay Button",
          {
            height: 42,
            paddingHorizontal: 18,
            fill: hexColor(PAPER, 0),
            strokeColor: hexColor(PAPER, 0.32),
            blur: 0,
          },
          [label("Replay Label", "Replay", { fontSize: 13 })],
        ),
        pill(
          "Advance Button",
          {
            height: 42,
            paddingHorizontal: 18,
            fill: hexColor(GOLD),
            strokeWidth: 0,
            blur: 0,
          },
          [
            label("Advance Label", "Next Monument", {
              fontSize: 13,
              textColor: hexColor("#181724"),
            }),
            glyph("Advance Glyph", "chevron.right", 11, hexColor("#181724")),
          ],
        ),
      ],
    ),
  ],
);

// ---------------------------------------------------------------------------
// The scenes: one scene view a chapter, inside a full-screen Stage.

// The key Tango stores what an object is under (SceneObject's "shape").
export const FORM = "shape";

const round = (n) => Math.round(n * 1e5) / 1e5 + 0;

function objectValues(o, ports, paletteId, palette) {
  const material = SCENE_MATERIALS[o.tone] || SCENE_MATERIALS.stone;
  const values = {};
  for (const key of portsFor(o)) values[key] = num(round(ports[key]));
  values.color = hexColor(rgbHex(toneAlbedo(paletteId, o.tone)));
  values.roughness = num(material.roughness);
  values.metalness = num(material.metalness);
  if (o.emission > 0 || o.glow) {
    values.emission = num(o.emission);
    values.emissionColor = hexColor(
      o.tone === "marble" ? palette.marble : palette.gold,
    );
  }
  return values;
}

// What the chapter's scene shows, and which engine output feeds which of its ports.
function chapterScene(chapter, index) {
  const paletteId = chapter.paletteId;
  const palette = PALETTES[paletteId];
  const start = initialSceneState(chapter);
  const objects = [];
  const cables = []; // [output, port]
  const slots = []; // per slot: the ports this chapter cables
  let slot = 0;
  for (const o of sceneObjects(chapter)) {
    const ports = objectPorts(o, chapter, start);
    ports.scale = ports.scaleX;
    const values = objectValues(o, ports, paletteId, palette);
    if (isDynamic(o)) {
      const cabled = cabledPorts(o, chapter, ports);
      slot++;
      slots.push(cabled);
      for (const key of portsFor(o))
        if (cabled.has(key))
          cables.push([`slot${slot}_${key}`, `scene.${o.id}.${key}`]);
    }
    if (o.glow) {
      const m = chapter.mechanisms.findIndex((mech) => mech.id === o.glow);
      cables.push([`glow${m + 1}`, `scene.${o.id}.emission`]);
    }
    objects.push({ id: o.id, name: o.name, [FORM]: o.form, values });
  }

  // Petals rise from the goal once it is reached: an emitter whose time is the victory's age.
  const goal = chapter.segments.find((seg) => seg.isGoal);
  const solved = { ...start.mech };
  for (const m of chapter.mechanisms) solved[m.id] = m.stops[m.solvedStep];
  const mech = chapter.mechanisms.find((m) => m.id === goal.mechId) ?? null;
  const end = shared.moveWithMechanism(
    goal.points[goal.points.length - 1],
    mech,
    mech ? solved[mech.id] : 0,
  );
  const t = chapter.cameraTarget;
  const petals = shared.correct(
    [end[0] - t[0], end[1] + 0.6 - t[1], end[2] - t[2]],
    [1, 1, 1],
    { x: 0, y: 0, z: 0 },
    sceneDistance(chapter),
  );
  const petalsId = `o${objects.length + 1}`;
  objects.push({
    id: petalsId,
    name: "Petals",
    [FORM]: "particles",
    values: {
      x: num(round(petals.x)),
      y: num(round(petals.y)),
      z: num(round(petals.z)),
      scale: num(round(petals.scaleX)),
      particle: text("Box"),
      count: num(36),
      spreadX: num(1.6),
      spreadY: num(1.4),
      spreadZ: num(1.6),
      velocityX: num(0),
      velocityY: num(0.45),
      velocityZ: num(0),
      size: num(0.06),
      sizeRange: num(0.5),
      sway: num(0.6),
      color: hexColor(palette.gold),
      emission: num(0.4),
      emissionColor: hexColor(palette.coral),
      roughness: num(0.6),
      visible: bool(false),
    },
  });
  cables.push(["petals", `scene.${petalsId}.visible`]);
  cables.push(["petalsTime", `scene.${petalsId}.time`]);

  const light = LIGHTING[paletteId];
  const scene = {
    objects,
    values: {
      cameraYaw: num(SCENE_YAW),
      cameraPitch: num(SCENE_PITCH),
      cameraDistance: num(round(sceneDistance(chapter))),
      fieldOfView: num(SCENE_FOV),
      lightYaw: num(light.lightYaw),
      lightPitch: num(light.lightPitch),
      lightIntensity: num(light.lightIntensity),
      lightColor: hexColor(light.lightColor),
      environment: text(light.environment),
      environmentIntensity: num(light.environmentIntensity),
      exposure: num(light.exposure),
      backdrop: bool(false),
      rayTracing: bool(true),
      bloom: num(0.05),
    },
  };
  // The original's sky is a soft vertical gradient; a view's fill is one color, so the
  // middle of the gradient stands for it.
  const sky = hexRGB(palette.skyTop).map(
    (v, i) => (v + hexRGB(palette.skyBottom)[i]) / 2,
  );
  const view = layer(
    "view",
    `Chapter ${chapter.numeral} Scene`,
    {
      position: point(0, 0),
      size: size(402, 874),
      fill: hexColor(rgbHex(sky)),
      visible: bool(index === 0),
    },
    [],
    { scene },
  );
  return { view, cables, slots, objects };
}

const chapterScenes = CHAPTERS.map(chapterScene);

const stage = layer(
  "view",
  "Stage",
  { position: point(0, 0), size: size(402, 874) },
  chapterScenes.map((c) => c.view),
);

// ---------------------------------------------------------------------------
// The engine's ports. The script opens with these declarations, as Tango reads them.

function literal(value) {
  if (value?.__type === "point") return `point(${value.x}, ${value.y})`;
  if (value?.__type === "size") return `size(${value.width}, ${value.height})`;
  if (value?.__type === "color") return `color(${JSON.stringify(value.hex)})`;
  if (value?.__type === "pulse") return "pulse()";
  return JSON.stringify(value);
}
const P = (x, y) => ({ __type: "point", x, y });
const S = (width, height) => ({ __type: "size", width, height });
const C = (hex) => ({ __type: "color", hex });
const PULSE = { __type: "pulse" };

const engineInputs = {
  down: false,
  position: P(0, 0),
  size: S(402, 874),
  chapter: 1,
  release: PULSE,
  previous: PULSE,
  next: PULSE,
  reset: PULSE,
  hint: PULSE,
  sound: PULSE,
  replay: PULSE,
  advance: PULSE,
};

const first = CHAPTERS[0];
const engineOutputs = {
  numeral: first.numeral,
  title: first.title,
  subtitle: first.subtitle,
  subtitleOpacity: 1,
  toast: "",
  toastOpacity: 0,
  cueOpacity: 1,
  releaseLabel: "Release Marble",
  running: false,
  won: false,
  victoryHeading: "",
  victoryTitle: "",
  victoryNote: "",
  nextLabel: "Next Monument",
  progress: "●  ○  ○  ○  ○",
  muted: false,
  soundSymbol: "speaker.wave.2.fill",
  chrome: C(`${INK}C7`),
  chromeText: C(PAPER),
  chromeBorder: C(`${PAPER}38`),
  accent: C(GOLD),
  play: PULSE,
  soundName: "",
  haptic: PULSE,
  hapticStyle: "",
  chapter1: true,
  chapter2: false,
  chapter3: false,
  chapter4: false,
  chapter5: false,
  glow1: 0,
  glow2: 0,
  glow3: 0,
  glow4: 0,
  petals: false,
  petalsTime: 0,
};
// Each slot's ports, as any chapter cables them, starting where chapter I starts.
const firstPorts = new Map();
{
  const start = initialSceneState(first);
  sceneObjects(first)
    .filter(isDynamic)
    .forEach((o, k) => {
      const ports = objectPorts(o, first, start);
      ports.scale = ports.scaleX;
      firstPorts.set(k + 1, ports);
    });
}
const slotCount = Math.max(...chapterScenes.map((c) => c.slots.length));
for (let k = 1; k <= slotCount; k++) {
  for (const key of [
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
  ]) {
    if (chapterScenes.some((c) => c.slots[k - 1]?.has(key)))
      engineOutputs[`slot${k}_${key}`] = round(firstPorts.get(k)?.[key] ?? 0);
  }
}

const declarations = (name, ports) =>
  `${name} = {\n${Object.entries(ports)
    .map(([key, value]) => `  ${key}: ${literal(value)},`)
    .join("\n")}\n};\n`;

export const engineScript =
  "// Cantilever Engine\n" +
  "// Generated by games/cantilever/scripts/build.mjs from src/; edit those files instead.\n\n" +
  declarations("inputs", engineInputs) +
  declarations("outputs", engineOutputs) +
  "everyFrame = true;\n" +
  SOURCES.map((p) => `\n// ---- ${p} ----\n\n${read(p)}`).join("");

// ---------------------------------------------------------------------------
// The screen

const screen = {
  id: uuid("layer:Screen"),
  kind: "screen",
  name: "Screen",
  properties: { fill: hexColor(INK), size: size(402, 874) },
  children: [
    stage,
    chapterPill,
    actions,
    subtitle,
    toast,
    cue,
    releaseButton,
    progress,
    victoryCard,
  ],
};
layers.set("Screen", screen);

// ---- The graph ----

const nodes = [];
const connections = [];
const comments = [];
const nodeIds = new Map();

function node(name, kind, x, y, extra = {}) {
  const n = {
    id: uuid(`node:${name}`),
    kind,
    inputs: {},
    position: { x, y },
    name,
    ...extra,
  };
  nodes.push(n);
  nodeIds.set(name, n.id);
  return n;
}

function viewNode(layerName) {
  return nodeIds.get(`view:${layerName}`);
}

function wire(fromNode, fromPort, toNode, toPort) {
  if (!fromNode || !toNode)
    throw new Error(`unknown end in ${fromPort} -> ${toPort}`);
  connections.push({
    from: { node: fromNode, port: fromPort },
    to: { node: toNode, port: toPort },
  });
}

function comment(title, x, y, width, height) {
  comments.push({
    id: uuid(`comment:${title}`),
    origin: { x, y },
    size: { width, height },
    text: title,
  });
}

// One view patch per view, as Document.normalize keeps it, in a column on the right. A
// scene view's patch lists its objects, which is how its ports are known.
let row = 0;
for (const [name, l] of layers) {
  const n = {
    id: uuid(`node:view:${name}`),
    kind: "view",
    inputs: {},
    position: { x: 1680, y: 96 + row * 120 },
    layerID: l.id,
  };
  if (l.scene)
    n.scene = l.scene.objects.map((o) => ({ id: o.id, name: o.name }));
  nodes.push(n);
  nodeIds.set(`view:${name}`, n.id);
  row++;
}

const engine = node("Cantilever Engine", "javascript", 720, 96, {
  script: engineScript,
});
const touch = node("Stage Touch", "interaction", 48, 96, {
  layerID: stage.id,
});
const viewSize = node("Stage Size", "layerSize", 48, 336, {
  layerID: stage.id,
});
wire(touch.id, "down", engine.id, "down");
wire(touch.id, "position", engine.id, "position");
wire(viewSize.id, "size", engine.id, "size");

const buttons = [
  ["Previous", "previous"],
  ["Next", "next"],
  ["Hint Button", "hint"],
  ["Sound Button", "sound"],
  ["Reset Button", "reset"],
  ["Release Button", "release"],
  ["Replay Button", "replay"],
  ["Advance Button", "advance"],
];
buttons.forEach(([layerName, input], i) => {
  const tap = node(`${layerName} Tap`, "tap", 48, 552 + i * 120, {
    layerID: layers.get(layerName).id,
  });
  wire(tap.id, "tapped", engine.id, input);
});
// The card takes the touches that land on it, so they do not reach the stage behind.
node("Victory Card Touch", "interaction", 48, 552 + buttons.length * 120, {
  layerID: victoryCard.id,
});

chapterScenes.forEach((c, i) => {
  const target = viewNode(c.view.name);
  wire(engine.id, `chapter${i + 1}`, target, "visible");
  for (const [output, port] of c.cables) wire(engine.id, output, target, port);
});

const toText = [
  ["numeral", "Numeral"],
  ["title", "Title"],
  ["subtitle", "Subtitle"],
  ["toast", "Toast"],
  ["releaseLabel", "Release Label"],
  ["victoryHeading", "Victory Heading"],
  ["victoryTitle", "Victory Title"],
  ["victoryNote", "Victory Note"],
  ["nextLabel", "Advance Label"],
  ["progress", "Progress"],
];
for (const [output, layerName] of toText)
  wire(engine.id, output, viewNode(layerName), "text");
wire(engine.id, "subtitleOpacity", viewNode("Subtitle Pill"), "opacity");
wire(engine.id, "toastOpacity", viewNode("Toast Pill"), "opacity");
wire(engine.id, "cueOpacity", viewNode("Cue"), "opacity");
wire(engine.id, "won", viewNode("Victory Card"), "visible");
wire(engine.id, "soundSymbol", viewNode("Sound Glyph"), "symbol");
for (const name of [
  "Chapter Pill",
  "Hint Button",
  "Sound Button",
  "Reset Button",
  "Subtitle Pill",
  "Cue",
  "Release Button",
]) {
  wire(engine.id, "chrome", viewNode(name), "fill");
  if (name !== "Release Button")
    wire(engine.id, "chromeBorder", viewNode(name), "strokeColor");
}
for (const name of ["Title", "Subtitle", "Cue Words", "Release Label"])
  wire(engine.id, "chromeText", viewNode(name), "textColor");
for (const name of [
  "Previous Glyph",
  "Next Glyph",
  "Hint Glyph",
  "Sound Glyph",
  "Reset Glyph",
]) {
  wire(engine.id, "chromeText", viewNode(name), "fill");
}
for (const name of ["Numeral", "Progress"])
  wire(engine.id, "accent", viewNode(name), "textColor");
wire(engine.id, "accent", viewNode("Marble Dot"), "fill");
wire(engine.id, "accent", viewNode("Release Button"), "strokeColor");

const sound = node("Play Sound", "playSound", 1200, 96, {
  inputs: { volume: num(0.6) },
});
const haptic = node("Haptic", "hapticFeedback", 1200, 336);
wire(engine.id, "play", sound.id, "trigger");
wire(engine.id, "soundName", sound.id, "sound");
wire(engine.id, "haptic", haptic.id, "trigger");
wire(engine.id, "hapticStyle", haptic.id, "style");

comment(
  "Touch · the stage's finger and size feed the engine",
  24,
  48,
  600,
  456,
);
comment("Buttons · each tap pulses the engine", 24, 504, 600, 1104);
comment(
  "Engine · the puzzle, where its moving stones stand, and what to say",
  696,
  48,
  456,
  1560,
);
comment("Feedback · sounds and haptics", 1176, 48, 456, 504);

export const document = {
  components: [],
  graph: { comments, connections, nodes },
  screen,
  version: 5,
};

export const documentJSON = `${JSON.stringify(document, null, 2)}\n`;

// What the tests and the README's numbers need.
export const counts = chapterScenes.map((c, i) => ({
  chapter: CHAPTERS[i].numeral,
  objects: c.objects.length,
  moving: c.slots.length,
  cables: c.cables.length,
}));
export const outputCount = Object.keys(engineOutputs).length;
export { CHAPTERS, PALETTES, shared };
