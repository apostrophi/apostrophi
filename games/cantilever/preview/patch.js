// Runs the document's JavaScript patch in a browser the way Tango's Script.swift runs
// one, and applies its outputs through the document's cables to the scene views, the way
// ResolvedLayer.setSceneInputs does. test/harness.mjs does the same under Node with its
// vm module; this copy needs no Node modules.
//
// Script.swift (Sources/PaperEngine/Script.swift), Script.Instance:
// - the prelude below runs first, then the script, in a scope of its own;
// - the ports are the keys of `inputs` and `outputs` (Object.keys), each typed by its
//   starting value; `everyFrame` is read once;
// - every run, the declared `outputs` object gets each output's previous value (a pulse
//   starts off), `evaluate(inputs, outputs, time)` is called with pulses as true/false,
//   and the outputs are read back from that same object.

const SCRIPT_PRELUDE = `function point(x, y) { return { x: x || 0, y: y || 0, __type: "point" }; }
function size(width, height) { return { width: width || 0, height: height || 0, __type: "size" }; }
function color(hex) { return { hex: hex || "#000000", __type: "color" }; }
function pulse(on) { return { on: !!on, __type: "pulse" }; }
var inputs = {}, outputs = {}, everyFrame = false;
`;

// What the script leaves behind for the host: its ports and its evaluate, and the engine's
// own state for the scripted pictures (scripts/preview-shots.mjs). A name the script does
// not declare reads as null.
const EPILOGUE = `
function __find(read) { try { return read(); } catch (missing) { return null; } }
return {
  inputs: inputs,
  outputs: outputs,
  everyFrame: everyFrame,
  evaluate: __find(function () { return evaluate; }),
  game: function () { return __find(function () { return game; }); },
  loadChapter: __find(function () { return loadChapter; }),
  handleOf: __find(function () { return handleOf; }),
  Camera: __find(function () { return Camera; }),
};`;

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
      return { type: "size", value: { height: js.height, width: js.width } };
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
      return { __type: "point", x: value.x, y: value.y };
    case "size":
      return { __type: "size", height: value.height, width: value.width };
    case "color":
      return { __type: "color", hex: value };
    default:
      return value;
  }
}

/** The patch, ready to run once a frame. */
export function loadPatch(script) {
  const scope = new Function(`${SCRIPT_PRELUDE}${script}\n${EPILOGUE}`)();
  if (!(scope.evaluate instanceof Function))
    throw new Error("The script needs a function named evaluate.");
  const declared = (object) =>
    Object.keys(object).map((id) => ({ id, ...typed(object[id]) }));
  const inputPorts = declared(scope.inputs);
  const outputPorts = declared(scope.outputs);
  const outputsObject = scope.outputs;
  let previous = outputPorts.map((p) => p.value);
  let time = 0;
  return {
    everyFrame: !!scope.everyFrame,
    inputPorts,
    outputPorts,
    scope,
    /** One run, `dt` seconds after the last: `given` by input id (pulses true for this frame only). */
    run(given, dt) {
      const args = {};
      for (const p of inputPorts) {
        let value = p.value;
        if (p.type === "pulse") value = false;
        if (p.id in given) value = given[p.id];
        args[p.id] = handed(p, value);
      }
      outputPorts.forEach((p, i) => {
        outputsObject[p.id] = handed(
          p,
          p.type === "pulse" ? false : previous[i],
        );
      });
      scope.evaluate(args, outputsObject, time);
      time += dt;
      const out = {};
      previous = outputPorts.map((p) => {
        // A script may hand back true for a pulse output (Value.converted(to:fallback:)).
        const read = typed(outputsObject[p.id]).value;
        out[p.id] = read;
        return read;
      });
      return out;
    },
  };
}

// A color as an output carries it (#RRGGBB or #RRGGBBAA) as the document stores one.
function colorOf(hex) {
  const text = String(hex);
  const n = (i, fallback) =>
    text.length > i + 1
      ? Number.parseInt(text.slice(i, i + 2), 16) / 255
      : fallback;
  return { alpha: n(7, 1), blue: n(5, 0), green: n(3, 0), red: n(1, 0) };
}

// A value as a scene input keeps it: a color as the document stores one, the rest as it is.
function stored(previous, value) {
  if (previous && previous.red !== undefined && value === String(value))
    return colorOf(value);
  return value;
}

/**
 * Every scene view of the document, with what its stored values are. `resolve(outputs)`
 * writes what the cables from `engineId` bring over them and gives
 * [{ name, visible, fill, inputs, objects: [{ id, form, values }] }] in the screen's order.
 * `formKey` is the key a stored object keeps its kind of solid under.
 */
export function sceneViews(document, engineId, formKey) {
  const layers = new Map();
  const order = [];
  (function walk(layer) {
    layers.set(layer.id, layer);
    order.push(layer.id);
    for (const child of layer.children ?? []) walk(child);
  })(document.screen);
  const views = new Map();
  for (const node of document.graph.nodes) {
    if (node.kind !== "view") continue;
    const layer = layers.get(node.layerID);
    if (!layer?.scene) continue;
    const plain = (values) =>
      Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.value]));
    views.set(node.id, {
      fill: layer.properties.fill?.value ?? null,
      inputs: plain(layer.scene.values),
      layer,
      name: layer.name,
      objects: layer.scene.objects.map((o) => ({
        form: o[formKey],
        id: o.id,
        stored: plain(o.values),
      })),
      visibleStored: layer.properties.visible?.value ?? true,
    });
  }
  const cables = document.graph.connections.filter(
    (c) => c.from.node === engineId && views.has(c.to.node),
  );
  const rank = (view) => order.indexOf(view.layer.id);
  return {
    resolve(outputs) {
      const out = new Map();
      for (const [id, view] of views) {
        const objects = view.objects.map((o) => ({
          form: o.form,
          id: o.id,
          values: { ...o.stored },
        }));
        out.set(id, {
          byId: new Map(objects.map((o) => [o.id, o])),
          fill: view.fill,
          inputs: { ...view.inputs },
          name: view.name,
          objects,
          order: rank(view),
          visible: view.visibleStored,
        });
      }
      for (const cable of cables) {
        if (!(cable.from.port in outputs)) continue;
        const value = outputs[cable.from.port];
        const target = out.get(cable.to.node);
        const path = cable.to.port.split(".");
        if (path.length === 1 && path[0] === "visible") {
          target.visible = !!value;
        } else if (path[0] === "scene" && path.length === 2) {
          target.inputs[path[1]] = stored(target.inputs[path[1]], value);
        } else if (path[0] === "scene" && path.length === 3) {
          const object = target.byId.get(path[1]);
          if (object)
            object.values[path[2]] = stored(object.values[path[2]], value);
        }
      }
      return [...out.values()].sort((a, b) => a.order - b.order);
    },
  };
}
