// The monuments as objects of Tango's scene views, and where to put them so that
// Tango's perspective camera shows the original's orthographic picture.
// Shared by scripts/build.mjs (which stores the objects that never move) and the
// engine (which places the moving ones every frame). Joined after chapters.js, sim.js
// and camera.js.
//
// The camera: Tango's scene camera circles the origin and has perspective only, with a
// field of view of at least 5 degrees across the view's shorter side. At yaw 45 and
// pitch asin(1/sqrt(3)) it looks down (1, 1, 1). Standing W / tan(2.5 degrees) away,
// a point at the depth of the origin shows where the orthographic camera puts it.
//
// The correction: a point nearer the eye by d shows larger by D / (D - d). So each
// object's center is pulled toward the line of sight by s = 1 - d / D, its size is
// multiplied by s, and it is turned by the small rotation that takes the view axis v
// onto the ray from the object to the eye: seen from the eye, it then looks as it does
// seen along v. Within an object the error grows with its size, so no object is longer
// than MOST_LENGTH along any of its axes.
//
// The growth: each object is corrected on its own, so faces that meet in the true
// monument end up a hair apart, and the eye would see through the gap. Every gap lies
// between a face turned away from the eye and a neighbour's face turned toward it, so
// each box is grown by GROW on its sides that face away from the eye (cylinders and
// cones on their flat ends): what it gains tucks inside its neighbour, and the three
// faces the eye sees stay where they were. Thin pieces laid on a face (doorways, sills,
// pips, rails, the chime plate) are not grown: a gap behind one shows only the face it lies
// on, and growing it would change the outline the eye sees.

var SCENE_FOV = 5;
// oxlint-disable-next-line no-unused-vars -- read by engine.js and scripts/document.mjs.
var SCENE_YAW = 45;
// oxlint-disable-next-line no-unused-vars -- read by engine.js and scripts/document.mjs.
var SCENE_PITCH = 35.264389682754654; // asin(1 / sqrt(3))
var VIEW_AXIS = [INV_SQRT3, INV_SQRT3, INV_SQRT3];
var MOST_LENGTH = 1.25;
var GROW = 0.03;
var DEGREES = 180 / Math.PI;

function sceneDistance(chapter) {
  return sceneHalfWidth(chapter) / Math.tan((SCENE_FOV / 2 / 180) * Math.PI);
}

// ---- Turns: 3x3 matrices as arrays of rows, angles in degrees ----

function turnY(degrees) {
  const c = Math.cos(degrees / DEGREES);
  const s = Math.sin(degrees / DEGREES);
  return [
    [c, 0, s],
    [0, 1, 0],
    [-s, 0, c],
  ];
}

function turnX(degrees) {
  const c = Math.cos(degrees / DEGREES);
  const s = Math.sin(degrees / DEGREES);
  return [
    [1, 0, 0],
    [0, c, -s],
    [0, s, c],
  ];
}

function turnZ(degrees) {
  const c = Math.cos(degrees / DEGREES);
  const s = Math.sin(degrees / DEGREES);
  return [
    [c, -s, 0],
    [s, c, 0],
    [0, 0, 1],
  ];
}

function turnTimes(a, b) {
  const out = [];
  for (let r = 0; r < 3; r++) {
    out.push([
      a[r][0] * b[0][0] + a[r][1] * b[1][0] + a[r][2] * b[2][0],
      a[r][0] * b[0][1] + a[r][1] * b[1][1] + a[r][2] * b[2][1],
      a[r][0] * b[0][2] + a[r][1] * b[1][2] + a[r][2] * b[2][2],
    ]);
  }
  return out;
}

function turnPoint(m, p) {
  return [
    m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2],
    m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2],
    m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2],
  ];
}

// A turn given as Tango gives one: round z, then x, then y (rotY * rotX * rotZ).
function turnOf(rot) {
  return turnTimes(
    turnTimes(turnY(rot.y || 0), turnX(rot.x || 0)),
    turnZ(rot.z || 0),
  );
}

// The shortest turn that takes unit vector a onto unit vector b (Rodrigues).
function turnBetween(a, b) {
  const k = [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const s = Math.hypot(k[0], k[1], k[2]);
  const c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (s < 1e-12)
    return [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
  const x = k[0] / s;
  const y = k[1] / s;
  const z = k[2] / s;
  const t = 1 - c;
  return [
    [c + x * x * t, x * y * t - z * s, x * z * t + y * s],
    [y * x * t + z * s, c + y * y * t, y * z * t - x * s],
    [z * x * t - y * s, z * y * t + x * s, c + z * z * t],
  ];
}

// The angles that give a turn in Tango's order: m = rotY(y) * rotX(x) * rotZ(z).
function anglesOf(m) {
  const sx = Math.max(-1, Math.min(1, -m[1][2]));
  const x = Math.asin(sx);
  if (Math.abs(Math.cos(x)) < 1e-9) {
    // Straight up or down: only y and z together matter, so y takes none of it.
    return { x: x * DEGREES, y: 0, z: Math.atan2(-m[0][1], m[0][0]) * DEGREES };
  }
  return {
    x: x * DEGREES,
    y: Math.atan2(m[0][2], m[2][2]) * DEGREES,
    z: Math.atan2(m[1][0], m[1][1]) * DEGREES,
  };
}

// Where to put an object whose true center is `p` (scene coordinates: world minus the
// chapter's camera target), of `size`, turned by `rot`, so the camera at distance D
// shows it as the orthographic camera would. Returns the object's port values.
//
// The correction moves and turns each object about its own center, so two objects that
// meet agree on the screen but not quite in depth: a hundredth of a unit or two, more
// the further from the middle of the view. A thin piece laid on a face (a doorway, a
// sill, a pip) stands proud of it by less than that, so it is corrected about its
// host's center instead (`pivot`, the host's true center): the same move, scale and
// turn as the host, and the two stay as far apart in depth as they truly are.
function correct(p, size, rot, distance, pivot) {
  const v = VIEW_AXIS;
  const h = pivot || p;
  const d = h[0] * v[0] + h[1] * v[1] + h[2] * v[2];
  const s = 1 - d / distance;
  const at = [
    d * v[0] + (h[0] - d * v[0]) * s,
    d * v[1] + (h[1] - d * v[1]) * s,
    d * v[2] + (h[2] - d * v[2]) * s,
  ];
  const ray = [
    distance * v[0] - at[0],
    distance * v[1] - at[1],
    distance * v[2] - at[2],
  ];
  const length = Math.hypot(ray[0], ray[1], ray[2]);
  const r = [ray[0] / length, ray[1] / length, ray[2] / length];
  const toward = turnBetween(v, r);
  const away = turnPoint(toward, [p[0] - h[0], p[1] - h[1], p[2] - h[2]]);
  const q = [at[0] + away[0] * s, at[1] + away[1] * s, at[2] + away[2] * s];
  const angles = anglesOf(turnTimes(toward, turnOf(rot)));
  return {
    x: q[0],
    y: q[1],
    z: q[2],
    rotationX: angles.x,
    rotationY: angles.y,
    rotationZ: angles.z,
    scaleX: size[0] * s,
    scaleY: size[1] * s,
    scaleZ: size[2] * s,
  };
}

// Which of an object's own axes grow (0, 1, 2 for x, y, z).
function growingAxes(o) {
  if (o.grow === false || o.kind === "crown") return [];
  if (o.form === "box") return [0, 1, 2];
  if (o.form === "cylinder" || o.form === "cone") return [1];
  return [];
}

// An object grown by GROW along each of `axes` at the end that faces away from the eye:
// its new center and size. Taken before `correct`, from the object's turn as it stands.
function grown(center, size, rot, axes) {
  const m = turnOf(rot);
  const v = VIEW_AXIS;
  const at = center.slice();
  const out = size.slice();
  for (let k = 0; k < axes.length; k++) {
    const i = axes[k];
    const n = [m[0][i], m[1][i], m[2][i]];
    const side = n[0] * v[0] + n[1] * v[1] + n[2] * v[2] >= 0 ? -1 : 1;
    out[i] = size[i] + GROW;
    for (let j = 0; j < 3; j++) at[j] += (n[j] * side * GROW) / 2;
  }
  return { at: at, size: out };
}

// ---- The objects of a chapter ----

// Materials by tone: stone is matte; brass and the marble are shinier.
// oxlint-disable-next-line no-unused-vars -- read by engine.js and scripts/document.mjs.
var SCENE_MATERIALS = {
  stone: { roughness: 0.95, metalness: 0 },
  accent: { roughness: 0.95, metalness: 0 },
  mech: { roughness: 0.9, metalness: 0 },
  channel: { roughness: 0.95, metalness: 0 },
  dark: { roughness: 1, metalness: 0 },
  coral: { roughness: 0.8, metalness: 0 },
  gold: { roughness: 0.45, metalness: 0.25 },
  marble: { roughness: 0.18, metalness: 0 },
};

function SceneList(chapter) {
  this.chapter = chapter;
  this.objects = [];
}

// One object. `form` is what Tango makes it (its SceneObject.Shape: box, cylinder...),
// `at` is its center in the world at the chapter's start (mechanisms at
// value 0), `rot` its own turn in Tango's order, `mech` the mechanism it moves with.
SceneList.prototype.add = function (name, form, size, at, tone, extra) {
  for (let i = 0; i < 3; i++) {
    if (size[i] > MOST_LENGTH + 1e-9)
      throw new Error(`${name} is ${size[i]} long; split it`);
  }
  const o = {
    id: `o${this.objects.length + 1}`,
    name: name,
    form: form,
    size: size,
    at: at,
    rot: { x: 0, y: 0, z: 0 },
    tone: tone,
    mech: null,
    mechanism: null,
    kind: null,
    glow: null,
    emission: 0,
  };
  if (extra) {
    for (const key in extra) o[key] = extra[key];
  }
  if (o.mech) o.mechanism = findMechanism(this.chapter, o.mech);
  this.objects.push(o);
  return o;
};

function findMechanism(chapter, id) {
  for (let i = 0; i < chapter.mechanisms.length; i++)
    if (chapter.mechanisms[i].id === id) return chapter.mechanisms[i];
  return null;
}

function offset(cell, local) {
  return [cell[0] + local[0], cell[1] + local[1], cell[2] + local[2]];
}

// The top of a track cell: corner posts and side walls where the track is closed, a
// channel floor where it runs. A 3 x 3 grid of tiles, merged into as few slabs as it can.
var TILE_AT = [-0.37, 0, 0.37];
var TILE_WIDTH = [0.26, 0.48, 0.26];

function trackTop(list, seg, tone, extra) {
  const opens = {};
  opens[seg.inDir] = true;
  opens[seg.outDir] = true;
  const drop = seg.outDir === "drop";
  const kind = (i, j) => {
    if (i !== 1 && j !== 1) return "wall";
    if (i === 1 && j === 1) return drop ? "none" : "floor";
    const dir = i === 0 ? "-x" : i === 2 ? "+x" : j === 0 ? "-z" : "+z";
    return opens[dir] ? "floor" : "wall";
  };
  // Runs along x within each row of z, then rows with the same runs joined.
  const runs = [];
  for (let j = 0; j < 3; j++) {
    let i = 0;
    while (i < 3) {
      const k = kind(i, j);
      let end = i;
      while (end + 1 < 3 && kind(end + 1, j) === k) end++;
      runs.push({ i0: i, i1: end, j0: j, j1: j, kind: k });
      i = end + 1;
    }
  }
  const merged = [];
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    let joined = false;
    for (let m = 0; m < merged.length; m++) {
      const g = merged[m];
      if (
        g.kind === run.kind &&
        g.i0 === run.i0 &&
        g.i1 === run.i1 &&
        g.j1 === run.j0 - 1
      ) {
        g.j1 = run.j0;
        joined = true;
        break;
      }
    }
    if (!joined) merged.push(run);
  }
  for (let m = 0; m < merged.length; m++) {
    const g = merged[m];
    if (g.kind === "none") continue;
    const x0 = TILE_AT[g.i0] - TILE_WIDTH[g.i0] / 2;
    const x1 = TILE_AT[g.i1] + TILE_WIDTH[g.i1] / 2;
    const z0 = TILE_AT[g.j0] - TILE_WIDTH[g.j0] / 2;
    const z1 = TILE_AT[g.j1] + TILE_WIDTH[g.j1] / 2;
    const wall = g.kind === "wall";
    list.add(
      `${seg.id} ${wall ? "Wall" : "Floor"}`,
      "box",
      [x1 - x0, wall ? 0.24 : 0.04, z1 - z0],
      offset(seg.cell, [(x0 + x1) / 2, wall ? 0.38 : 0.28, (z0 + z1) / 2]),
      wall ? tone : "channel",
      extra,
    );
  }
}

function addSegment(list, seg) {
  const chapter = list.chapter;
  const mech = seg.mechId ? findMechanism(chapter, seg.mechId) : null;
  const tone = seg.tone || "stone";
  const cell = seg.cell;
  const extra = seg.mechId ? { mech: seg.mechId } : null;
  const drop = seg.outDir === "drop";
  // What the pieces laid on this segment are corrected with (see `correct`).
  let body = null;

  if (seg.isTurntable) {
    list.add(
      `${seg.id} Turntable`,
      "cylinder",
      [0.99, 0.76, 0.99],
      offset(cell, [0, -0.12, 0]),
      tone,
      extra,
    );
  } else if (drop) {
    const sides = [
      [-0.37, 0, 0.26, 1],
      [0.37, 0, 0.26, 1],
      [0, -0.37, 0.48, 0.26],
      [0, 0.37, 0.48, 0.26],
    ];
    for (let d = 0; d < sides.length; d++) {
      const side = sides[d];
      list.add(
        `${seg.id} Chute`,
        "box",
        [side[2], 0.76, side[3]],
        offset(cell, [side[0], -0.12, side[1]]),
        tone,
        extra,
      );
    }
    list.add(
      `${seg.id} Shaft`,
      "box",
      [0.46, 0.72, 0.46],
      offset(cell, [0, -0.14, 0]),
      "dark",
      extra,
    );
  } else {
    body = list.add(
      `${seg.id} Base`,
      "box",
      [1, 0.76, 1],
      offset(cell, [0, -0.12, 0]),
      tone,
      extra,
    );
  }
  trackTop(list, seg, tone, extra);

  // Dotted pips on blocks a finger can slide; brass rings on spans only a chime moves.
  if (mech && seg.pips && !mech.autoOnly) {
    for (let n = 0; n < seg.pips; n++) {
      const along = (n - (seg.pips - 1) / 2) * 0.22;
      list.add(
        `${seg.id} Pip`,
        "cylinder",
        [0.104, 0.05, 0.104],
        offset(cell, [along, -0.1, 0.5]),
        "gold",
        {
          mech: seg.mechId,
          rot: { x: 90, y: 0, z: 0 },
          glow: seg.mechId,
          grow: false,
          host: body,
        },
      );
      list.add(
        `${seg.id} Pip`,
        "cylinder",
        [0.104, 0.05, 0.104],
        offset(cell, [0.5, -0.1, along]),
        "gold",
        {
          mech: seg.mechId,
          rot: { x: 0, y: 0, z: 90 },
          glow: seg.mechId,
          grow: false,
          host: body,
        },
      );
    }
  }
  if (mech?.autoOnly) {
    list.add(
      `${seg.id} Chime Ring`,
      "torus",
      [0.27, 0.167, 0.27],
      offset(cell, [0, -0.1, 0.505]),
      "gold",
      {
        mech: seg.mechId,
        rot: { x: 90, y: 0, z: 0 },
        glow: seg.mechId,
      },
    );
    list.add(
      `${seg.id} Chime Ring`,
      "torus",
      [0.27, 0.167, 0.27],
      offset(cell, [0.505, -0.1, 0]),
      "gold",
      {
        mech: seg.mechId,
        rot: { x: 0, y: 0, z: 90 },
        glow: seg.mechId,
      },
    );
  }

  if (seg.chime) {
    list.add(
      `${seg.id} Chime Plate`,
      "cylinder",
      [0.36, 0.03, 0.36],
      offset(cell, [0, 0.31, 0]),
      "gold",
      { ...extra, grow: false, host: body },
    );
  }

  if (seg.portalOut || seg.portalEntry) {
    const facing = seg.portalOut ? seg.inDir : seg.outDir;
    const across = facing === "-x" || facing === "+x";
    const at =
      facing === "-x"
        ? [0.28, 0.5, 0]
        : facing === "+x"
          ? [-0.28, 0.5, 0]
          : facing === "-z"
            ? [0, 0.5, 0.28]
            : [0, 0.5, -0.28];
    const turn = across ? 90 : 0;
    const part = (name, size, local, tone) => {
      const placed = turnPoint(turnY(turn), local);
      const o = { rot: { x: 0, y: turn, z: 0 } };
      if (seg.mechId) o.mech = seg.mechId;
      list.add(
        `${seg.id} ${name}`,
        "box",
        size,
        offset(cell, offset(at, placed)),
        tone,
        o,
      );
    };
    part("Portal", [0.38, 0.48, 0.1], [0, 0.24, 0], "dark");
    part("Portal Post", [0.11, 0.54, 0.16], [-0.24, 0.27, 0], "gold");
    part("Portal Post", [0.11, 0.54, 0.16], [0.24, 0.27, 0], "gold");
    part("Portal Lintel", [0.62, 0.11, 0.18], [0, 0.56, 0], "gold");
  }

  if (seg.isGoal) {
    list.add(
      `${seg.id} Goal Ring`,
      "torus",
      [0.444, 0.213, 0.444],
      offset(cell, [0, 0.315, 0]),
      "gold",
      extra,
    );
    const crown = {
      kind: "crown",
      rot: { x: -35.264389682754654, y: 0, z: 45 },
      emission: 0.35,
    };
    if (seg.mechId) crown.mech = seg.mechId;
    list.add(
      "Crown",
      "box",
      [0.17, 0.17, 0.17],
      offset(cell, [0, 0.78, 0]),
      "gold",
      crown,
    );
  }
}

function addBlock(list, block) {
  const cell = block.cell;
  const tone = block.tone || "stone";
  const name = `${block.kind} ${cell.join(",")}`;
  if (block.kind === "rail_bed") {
    const bed = list.add(
      `${name} Bed`,
      "box",
      [1, 0.18, 1],
      offset(cell, [0, 0.41, 0]),
      tone,
    );
    const rail = block.axis === "x" ? [0.98, 0.03, 0.14] : [0.14, 0.03, 0.98];
    list.add(`${name} Rail`, "box", rail, offset(cell, [0, 0.5, 0]), "gold", {
      grow: false,
      host: bed,
    });
    return;
  }
  if (block.kind === "emitter_canopy") {
    for (let i = -1; i <= 1; i += 2) {
      for (let j = -1; j <= 1; j += 2)
        list.add(
          `${name} Post`,
          "box",
          [0.11, 0.84, 0.11],
          offset(cell, [i * 0.41, -0.08, j * 0.41]),
          tone,
        );
    }
    list.add(
      `${name} Roof`,
      "box",
      [0.94, 0.12, 0.94],
      offset(cell, [0, 0.38, 0]),
      tone,
    );
    list.add(
      `${name} Spire`,
      "cone",
      [0.56, 0.38, 0.56],
      offset(cell, [0, 0.63, 0]),
      "gold",
      { emission: 0.15 },
    );
    list.add(
      `${name} Nozzle`,
      "cylinder",
      [0.28, 0.18, 0.28],
      offset(cell, [0, 0.24, 0]),
      "gold",
    );
    return;
  }
  if (block.kind === "crank_drum") {
    const mech = block.mechId;
    for (const y of [-0.45, 0.45])
      list.add(
        `${name} Plate`,
        "box",
        [0.92, 0.1, 0.92],
        offset(cell, [0, y, 0]),
        "stone",
      );
    list.add(
      `${name} Drum`,
      "cylinder",
      [0.56, 0.84, 0.56],
      offset(cell, [0, 0, 0]),
      "stone",
    );
    list.add(
      `${name} Ring`,
      "torus",
      [1.03, 0.433, 1.03],
      offset(cell, [0, 0, 0]),
      "gold",
      { glow: mech },
    );
    for (let k = 0; k < 2; k++)
      list.add(
        `${name} Spoke`,
        "box",
        [0.085, 0.085, 1.18],
        offset(cell, [0, 0, 0]),
        "gold",
        {
          mech: mech,
          rot: { x: 0, y: k * 90, z: 0 },
        },
      );
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      list.add(
        `${name} Peg`,
        "cylinder",
        [0.156, 0.14, 0.156],
        offset(cell, [Math.cos(a) * 0.59, 0, Math.sin(a) * 0.59]),
        "channel",
        {
          mech: mech,
        },
      );
    }
    return;
  }
  const host = list.add(`${name} Block`, "box", [1, 1, 1], cell.slice(), tone);
  if (block.kind === "arch_block") {
    // A dark doorway on the +z and +x faces: a slot under a round head, on a sill.
    for (const face of ["z", "x"]) {
      const turn = face === "z" ? 0 : 90;
      const part = (label, form, size, local, partTone, rot) => {
        const placed = turnPoint(turnY(turn), local);
        list.add(
          `${name} ${label}`,
          form,
          size,
          offset(cell, placed),
          partTone,
          {
            grow: false,
            host: host,
            rot: { x: rot, y: turn, z: 0 },
          },
        );
      };
      part("Door", "box", [0.36, 0.42, 0.03], [0, -0.14, 0.497], "dark", 0);
      part(
        "Door Head",
        "cylinder",
        [0.36, 0.03, 0.36],
        [0, 0.07, 0.497],
        "dark",
        90,
      );
      part("Sill", "box", [0.46, 0.06, 0.045], [0, -0.36, 0.5], "channel", 0);
    }
  }
}

function addPaddlewheel(list, wheel) {
  const cell = wheel.cell;
  const name = `Wheel ${wheel.segId}`;
  for (let i = -1; i <= 1; i += 2) {
    for (let j = -1; j <= 1; j += 2)
      list.add(
        `${name} Post`,
        "box",
        [0.14, 1, 0.14],
        offset(cell, [i * 0.43, 0, j * 0.43]),
        "stone",
      );
  }
  const rims = [
    [0, -0.43, 0.74, 0.14],
    [0, 0.43, 0.74, 0.14],
    [-0.43, 0, 0.14, 0.74],
    [0.43, 0, 0.14, 0.74],
  ];
  for (const y of [-0.45, 0.45]) {
    for (let r = 0; r < rims.length; r++)
      list.add(
        `${name} Rim`,
        "box",
        [rims[r][2], 0.1, rims[r][3]],
        offset(cell, [rims[r][0], y, rims[r][1]]),
        "stone",
      );
  }
  const alongZ = wheel.axis === "z";
  list.add(
    `${name} Axle`,
    "cylinder",
    [0.17, 0.86, 0.17],
    cell.slice(),
    "gold",
    {
      rot: alongZ ? { x: 90, y: 0, z: 0 } : { x: 0, y: 0, z: 90 },
    },
  );
  for (let k = 0; k < 6; k++) {
    list.add(
      `${name} Blade`,
      "box",
      alongZ ? [0.3, 0.06, 0.42] : [0.42, 0.3, 0.06],
      cell.slice(),
      "coral",
      {
        kind: "blade",
        wheel: wheel.segId,
        axis: alongZ ? "z" : "x",
        phase: k * 60,
      },
    );
  }
}

// Every object of a chapter, in a fixed order: blocks, wheels, track, then the marble.
// `palette` is not needed for the shapes; colors are given by tone (see SCENE_MATERIALS).
// oxlint-disable-next-line no-unused-vars -- read by engine.js and scripts/document.mjs.
function sceneObjects(chapter) {
  const list = new SceneList(chapter);
  for (let b = 0; b < chapter.blocks.length; b++)
    addBlock(list, chapter.blocks[b]);
  const wheels = chapter.paddlewheels || [];
  for (let w = 0; w < wheels.length; w++) addPaddlewheel(list, wheels[w]);
  for (let s = 0; s < chapter.segments.length; s++)
    addSegment(list, chapter.segments[s]);
  list.add("Marble", "sphere", [0.29, 0.29, 0.29], [0, 0, 0], "marble", {
    kind: "marble",
    emission: 0.35,
  });
  return list.objects;
}

// Whether the engine places an object every frame.
// oxlint-disable-next-line no-unused-vars -- read by engine.js and scripts/document.mjs.
function isDynamic(o) {
  return !!(o.mech || o.kind);
}

// Whether an object's size is the same along its three axes, so `scale` alone sizes it.
// A cylinder or cone grows along its height only, so it is never the same every way.
// oxlint-disable-next-line no-unused-vars -- read by engine.js and scripts/document.mjs.
function isUniform(o) {
  return (
    o.size[0] === o.size[1] &&
    o.size[1] === o.size[2] &&
    growingAxes(o).length !== 1
  );
}

// What moves: mechanism values by id, wheel angles (radians) by segment id, the time,
// the victory's age, and the marble.
function makeSceneState(chapter, mech, wheels, time, victory, marble) {
  return {
    chapter: chapter,
    mech: mech,
    wheels: wheels,
    time: time,
    victory: victory,
    marble: marble,
  };
}

// oxlint-disable-next-line no-unused-vars -- read by engine.js and scripts/document.mjs.
function initialSceneState(chapter) {
  const mech = {};
  for (let i = 0; i < chapter.mechanisms.length; i++) {
    const m = chapter.mechanisms[i];
    mech[m.id] = m.stops[m.initialStep];
  }
  return makeSceneState(chapter, mech, {}, 0, 0, {
    pos: chapter.emitter.slice(),
    hidden: false,
  });
}

// Where an object truly is in the world (no correction): its center, turn and size;
// grown on its hidden sides when `grow` is set.
function objectPose(o, state, grow) {
  let at = o.at;
  let rot = o.rot;
  let size = o.size;
  if (o.kind === "blade") {
    const spin = (state.wheels[o.wheel] || 0) * DEGREES;
    const f = o.phase + (o.axis === "z" ? -spin : spin);
    if (o.axis === "z") {
      at = offset(o.at, turnPoint(turnZ(f), [0.19, 0, 0]));
      rot = { x: 0, y: 0, z: f };
    } else {
      at = offset(o.at, turnPoint(turnX(f), [0, 0.19, 0]));
      rot = { x: f, y: 0, z: 0 };
    }
  } else if (o.kind === "crown") {
    const t = state.time;
    const v = state.victory;
    const lift = Math.min(1, v) * 0.45;
    at = [o.at[0], o.at[1] + Math.sin(t * 2.2) * 0.06 + lift, o.at[2]];
    rot = { x: o.rot.x, y: (t * 1.1 + v * 3) * DEGREES, z: o.rot.z };
  } else if (o.kind === "marble") {
    const p = state.marble.pos;
    at = [p[0], p[1] + 0.145, p[2]];
    if (state.marble.hidden) size = [0, 0, 0];
  }
  if (o.mechanism) {
    const value = state.mech[o.mechanism.id] || 0;
    at = moveWithMechanism(at, o.mechanism, value);
    if (o.mechanism.kind === "rotator")
      rot = { x: rot.x, y: rot.y + value, z: rot.z };
  }
  if (grow) {
    const g = grown(at, size, rot, growingAxes(o));
    at = g.at;
    size = g.size;
  }
  return { at: at, rot: rot, size: size };
}

// The ports that place an object in the chapter's scene view, grown unless `grow` is
// false (the tests check the correction alone that way).
// oxlint-disable-next-line no-unused-vars -- read by engine.js and scripts/document.mjs.
function objectPorts(o, chapter, state, grow) {
  const pose = objectPose(o, state, grow !== false);
  const target = chapter.cameraTarget;
  const scene = (p) => [p[0] - target[0], p[1] - target[1], p[2] - target[2]];
  return correct(
    scene(pose.at),
    pose.size,
    pose.rot,
    sceneDistance(chapter),
    o.host ? scene(objectPose(o.host, state, grow !== false).at) : null,
  );
}
