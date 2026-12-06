// Runs the document's JavaScript patch the way Tango's Script.swift runs one, and
// applies its outputs through the document's cables to the scene views, the way
// ResolvedLayer.setSceneInputs does.
//
// Script.swift (Sources/PaperEngine/Script.swift), Script.Instance:
// - the prelude below runs first, then the script;
// - the ports are the keys of `inputs` and `outputs` (Object.keys), each typed by its
//   starting value; `everyFrame` is read once;
// - every run, the declared `outputs` object gets each output's previous value (a pulse
//   starts off), `evaluate(inputs, outputs, time)` is called with pulses as true/false,
//   and the outputs are read back from that same object.

import vm from "node:vm";
import { FORM } from "../scripts/document.mjs";

export const SCRIPT_PRELUDE = `function point(x, y) { return { x: x || 0, y: y || 0, __type: "point" }; }
function size(width, height) { return { width: width || 0, height: height || 0, __type: "size" }; }
function color(hex) { return { hex: hex || "#000000", __type: "color" }; }
function pulse(on) { return { on: !!on, __type: "pulse" }; }
var inputs = {}, outputs = {}, everyFrame = false;
`;

// Script.Instance.value(from:), reduced to a value and its type.
function typed(js) {
  if (js === undefined || js === null) return { type: "number", value: 0 };
  if (js === true || js === false) return { type: "bool", value: js };
  if (Number.isFinite(js)) return { type: "number", value: js };
  if (js === Number(js)) return { type: "number", value: 0 };
  if (js === String(js)) return { type: "text", value: js };
  if (Array.isArray(js)) return { type: "json", value: js };
  switch (js.__type) {
    case "point":
      return { type: "point", value: { x: js.x, y: js.y } };
    case "size":
      return { type: "size", value: { width: js.width, height: js.height } };
    case "color":
      return { type: "color", value: js.hex };
    case "pulse":
      return { type: "pulse", value: !!js.on };
    default:
      return { type: "json", value: js };
  }
}

// Script.Instance.object(from:): a value as the script is handed it.
function handed(port, value) {
  switch (port.type) {
    case "pulse":
      return !!value;
    case "point":
      return { x: value.x, y: value.y, __type: "point" };
    case "size":
      return { width: value.width, height: value.height, __type: "size" };
    case "color":
      return { hex: value, __type: "color" };
    default:
      return value;
  }
}

export function loadPatch(script) {
  const context = vm.createContext({});
  vm.runInContext(SCRIPT_PRELUDE + script, context);
  const keys = vm.runInContext(
    "[Object.keys(inputs), Object.keys(outputs)]",
    context,
  );
  const declared = (name, list) =>
    list.map((id) => ({ id, ...typed(context[name][id]) }));
  const inputPorts = declared("inputs", keys[0]);
  const outputPorts = declared("outputs", keys[1]);
  const outputsObject = context.outputs;
  const everyFrame = !!context.everyFrame;
  if (!vm.runInContext('typeof evaluate === "function"', context))
    throw new Error("The script needs a function named evaluate.");
  let previous = outputPorts.map((p) => p.value);
  let time = 0;
  return {
    context,
    everyFrame,
    inputPorts,
    outputPorts,
    /** One run: `given` by input id (pulses true for this frame only). */
    run(given = {}) {
      const args = {};
      for (const p of inputPorts) {
        const value =
          p.id in given ? given[p.id] : p.type === "pulse" ? false : p.value;
        args[p.id] = handed(p, value);
      }
      outputPorts.forEach((p, i) => {
        outputsObject[p.id] = handed(
          p,
          p.type === "pulse" ? false : previous[i],
        );
      });
      context.evaluate(args, outputsObject, time);
      time += 1 / 60;
      const out = {};
      previous = outputPorts.map((p) => {
        const read = typed(outputsObject[p.id]);
        // A script may hand back true for a pulse output (Value.converted(to:fallback:)).
        out[p.id] = read.value;
        return read.value;
      });
      return out;
    },
  };
}

/**
 * Each scene layer's objects with what the cables from `engineId` bring written over
 * their stored values: { layerName: { objectId: values } } with plain numbers and bools,
 * plus `visible` for the layer.
 */
export function resolveScenes(document, engineId, outputs) {
  const layers = new Map();
  (function walk(l) {
    layers.set(l.id, l);
    for (const c of l.children ?? []) walk(c);
  })(document.screen);
  const nodes = new Map(document.graph.nodes.map((n) => [n.id, n]));
  const scenes = {};
  for (const n of document.graph.nodes) {
    if (n.kind !== "view") continue;
    const layer = layers.get(n.layerID);
    if (!layer?.scene) continue;
    const objects = {};
    for (const o of layer.scene.objects) {
      const values = { form: o[FORM] };
      for (const [key, v] of Object.entries(o.values)) values[key] = v.value;
      objects[o.id] = values;
    }
    scenes[layer.name] = {
      visible: layer.properties.visible?.value ?? true,
      objects,
      inputs: Object.fromEntries(
        Object.entries(layer.scene.values).map(([k, v]) => [k, v.value]),
      ),
      node: n,
    };
  }
  for (const c of document.graph.connections) {
    if (c.from.node !== engineId) continue;
    const to = nodes.get(c.to.node);
    if (to?.kind !== "view") continue;
    const layer = layers.get(to.layerID);
    if (!layer?.scene) continue;
    const scene = scenes[layer.name];
    const value = outputs[c.from.port];
    if (c.to.port === "visible") {
      scene.visible = value;
      continue;
    }
    const [, object, input] = c.to.port.split(".");
    scene.objects[object][input] = value;
  }
  return scenes;
}
