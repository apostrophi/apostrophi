// The Monument view: draws a chapter from the engine's scene state on Tango's canvas
// (the HTML canvas's drawing subset). Everything is flat isometric polygons painted
// back to front, with ink outlines, so it reads like the original's cel-shaded look.

var VIEW_DIR = [1, 1, 1];

function hexToRgb(hex) {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function mix(a, b, t) {
  const p = hexToRgb(a);
  const q = hexToRgb(b);
  let out = "#";
  for (let i = 0; i < 3; i++) {
    const v = Math.round(p[i] + (q[i] - p[i]) * t);
    out += (v < 16 ? "0" : "") + v.toString(16);
  }
  return out;
}

function withAlpha(hex, alpha) {
  const c = hexToRgb(hex);
  return `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}

// Top, left (+z facing) and right (+x facing) colors of a tone.
function toneColors(palette, tone) {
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
    default:
      return [palette.stoneTop, palette.stoneLeft, palette.stoneRight];
  }
}

function add3(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// ---- Building the scene: pieces are convex solids in a cell's own space. ----

// A piece's place: local offsets are turned (in order), moved to the cell, then carried
// by the mechanism the piece belongs to.
function Placement(cell, mech, value, turns) {
  this.cell = cell;
  this.mech = mech;
  this.value = value;
  this.turns = turns || [];
}

Placement.prototype.world = function (local) {
  let p = local;
  for (let i = 0; i < this.turns.length; i++) {
    const t = this.turns[i];
    p = rotateAround(p, t.origin || [0, 0, 0], t.axis, t.angle);
  }
  return moveWithMechanism(add3(this.cell, p), this.mech, this.value);
};

Placement.prototype.turned = function (axis, angle, origin) {
  return new Placement(
    this.cell,
    this.mech,
    this.value,
    [{ axis: axis, angle: angle, origin: origin }].concat(this.turns),
  );
};

function boxFaces(c, s) {
  const x0 = c[0] - s[0] / 2;
  const x1 = c[0] + s[0] / 2;
  const y0 = c[1] - s[1] / 2;
  const y1 = c[1] + s[1] / 2;
  const z0 = c[2] - s[2] / 2;
  const z1 = c[2] + s[2] / 2;
  // Each face is wound counter-clockwise seen from outside.
  return [
    [
      [x0, y1, z0],
      [x0, y1, z1],
      [x1, y1, z1],
      [x1, y1, z0],
    ], // top
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y0, z1],
      [x0, y0, z1],
    ], // bottom
    [
      [x1, y0, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x1, y0, z1],
    ], // +x
    [
      [x0, y0, z1],
      [x0, y1, z1],
      [x0, y1, z0],
      [x0, y0, z0],
    ], // -x
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ], // +z
    [
      [x1, y0, z0],
      [x1, y1, z0],
      [x0, y1, z0],
      [x0, y0, z0],
    ], // -z
  ];
}

function prismFaces(c, radius, height, sides, phase) {
  const top = [];
  const bottom = [];
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * Math.PI * 2;
    const x = c[0] + Math.cos(a) * radius;
    const z = c[2] + Math.sin(a) * radius;
    top.push([x, c[1] + height / 2, z]);
    bottom.push([x, c[1] - height / 2, z]);
  }
  const faces = [top.slice().reverse(), bottom.slice()];
  for (let j = 0; j < sides; j++) {
    const k = (j + 1) % sides;
    faces.push([bottom[j], top[j], top[k], bottom[k]]);
  }
  return faces;
}

function pyramidFaces(c, half, height) {
  const y = c[1] - height / 2;
  const base = [
    [c[0] - half, y, c[2] - half],
    [c[0] + half, y, c[2] - half],
    [c[0] + half, y, c[2] + half],
    [c[0] - half, y, c[2] + half],
  ];
  const apex = [c[0], c[1] + height / 2, c[2]];
  return [
    base,
    [base[1], base[0], apex],
    [base[2], base[1], apex],
    [base[3], base[2], apex],
    [base[0], base[3], apex],
  ];
}

function octahedronFaces(c, r) {
  const px = [c[0] + r, c[1], c[2]];
  const nx = [c[0] - r, c[1], c[2]];
  const py = [c[0], c[1] + r, c[2]];
  const ny = [c[0], c[1] - r, c[2]];
  const pz = [c[0], c[1], c[2] + r];
  const nz = [c[0], c[1], c[2] - r];
  return [
    [px, py, pz],
    [pz, py, nx],
    [nx, py, nz],
    [nz, py, px],
    [pz, ny, px],
    [nx, ny, pz],
    [nz, ny, nx],
    [px, ny, nz],
  ];
}

function Painter(camera, palette, state) {
  this.camera = camera;
  this.palette = palette;
  this.state = state;
  this.items = [];
}

// A solid: faces in local space, painted with the tone's three colors.
Painter.prototype.solid = function (place, faces, tone, extra) {
  const world = faces.map((f) => f.map((p) => place.world(p)));
  let sum = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < world.length; i++) {
    for (let j = 0; j < world[i].length; j++) {
      sum = add3(sum, world[i][j]);
      count++;
    }
  }
  const center = [sum[0] / count, sum[1] / count, sum[2] / count];
  this.items.push({
    depth: depthOf(center) + (extra?.bias || 0),
    kind: "solid",
    faces: world,
    tone: tone,
    glow: extra?.glow || 0,
    decor: extra?.decor || null,
    place: place,
    outline: !(extra && extra.outline === false),
  });
};

Painter.prototype.box = function (place, center, size, tone, extra) {
  this.solid(place, boxFaces(center, size), tone, extra);
};

Painter.prototype.overlay = function (depth, draw) {
  this.items.push({ depth: depth, kind: "custom", draw: draw });
};

Painter.prototype.paint = function (canvas) {
  this.items.sort((a, b) => a.depth - b.depth);
  for (let i = 0; i < this.items.length; i++) {
    const item = this.items[i];
    if (item.kind === "custom") item.draw(canvas, this);
    else this.paintSolid(canvas, item);
  }
};

Painter.prototype.faceColor = function (item, normal) {
  const colors = toneColors(this.palette, item.tone);
  const length = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const n = [normal[0] / length, normal[1] / length, normal[2] / length];
  let color;
  if (n[1] > 0.6) color = colors[0];
  else if (n[0] >= n[2]) color = colors[2];
  else color = colors[1];
  if (item.glow > 0) {
    const pulse = 0.72 + 0.28 * Math.sin(this.state.time * 4.2);
    color = mix(color, this.palette.gold, Math.min(0.85, item.glow * pulse));
  }
  return color;
};

Painter.prototype.paintSolid = function (canvas, item) {
  const cam = this.camera;
  const ink = this.palette.ink;
  const visible = [];
  for (let i = 0; i < item.faces.length; i++) {
    const f = item.faces[i];
    const normal = cross(sub3(f[1], f[0]), sub3(f[2], f[0]));
    if (dot(normal, VIEW_DIR) <= 1e-6) continue;
    visible.push({ face: f, normal: normal });
  }
  for (let k = 0; k < visible.length; k++) {
    const face = visible[k].face;
    canvas.beginPath();
    for (let p = 0; p < face.length; p++) {
      const s = cam.project(face[p]);
      if (p === 0) canvas.moveTo(s[0], s[1]);
      else canvas.lineTo(s[0], s[1]);
    }
    canvas.closePath();
    canvas.fillStyle = this.faceColor(item, visible[k].normal);
    canvas.fill();
    if (item.outline) {
      canvas.strokeStyle = withAlpha(ink, 0.55);
      canvas.lineWidth = 1;
      canvas.stroke();
    }
  }
  if (item.decor) item.decor(canvas, this, item);
};

// A filled or stroked circle lying flat (horizontal) at a world point.
Painter.prototype.flatCircle = function (
  canvas,
  center,
  radius,
  fill,
  stroke,
  width,
) {
  const s = this.camera.project(center);
  const r = radius * this.camera.scale;
  canvas.beginPath();
  canvas.ellipse(s[0], s[1], r, r / Math.sqrt(3));
  if (fill) {
    canvas.fillStyle = fill;
    canvas.fill();
  }
  if (stroke) {
    canvas.strokeStyle = stroke;
    canvas.lineWidth = width || 1;
    canvas.stroke();
  }
};

// A polygon drawn on a solid's face, given in the cell's local space.
Painter.prototype.facePolygon = function (canvas, place, points, fill) {
  canvas.beginPath();
  for (let i = 0; i < points.length; i++) {
    const s = this.camera.project(place.world(points[i]));
    if (i === 0) canvas.moveTo(s[0], s[1]);
    else canvas.lineTo(s[0], s[1]);
  }
  canvas.closePath();
  canvas.fillStyle = fill;
  canvas.fill();
};

// ---- The pieces of a monument ----

function archOutline(face) {
  // A doorway on the +z face (or, turned, the +x face): a rectangle under a half circle.
  const pts = [];
  const w = 0.18;
  const bottom = -0.35;
  const spring = 0.07;
  pts.push([-w, bottom]);
  pts.push([-w, spring]);
  for (let i = 1; i < 8; i++) {
    const a = Math.PI - (i / 8) * Math.PI;
    pts.push([Math.cos(a) * w, spring + Math.sin(a) * w]);
  }
  pts.push([w, spring]);
  pts.push([w, bottom]);
  return pts.map((p) =>
    face === "z" ? [p[0], p[1], 0.502] : [0.502, p[1], -p[0]],
  );
}

function addBlock(painter, block) {
  const place = new Placement(block.cell, null, 0);
  const palette = painter.palette;
  const tone = block.tone || "stone";
  if (block.kind === "rail_bed") {
    painter.box(place, [0, 0.41, 0], [1, 0.18, 1], tone, {
      decor: (canvas, p) => {
        const rail =
          block.axis === "x"
            ? [
                [-0.49, 0.5, 0],
                [0.49, 0.5, 0],
              ]
            : [
                [0, 0.5, -0.49],
                [0, 0.5, 0.49],
              ];
        const a = p.camera.project(place.world(rail[0]));
        const b = p.camera.project(place.world(rail[1]));
        canvas.beginPath();
        canvas.moveTo(a[0], a[1]);
        canvas.lineTo(b[0], b[1]);
        canvas.strokeStyle = palette.gold;
        canvas.lineWidth = Math.max(1.5, p.camera.scale * 0.07);
        canvas.stroke();
      },
    });
    return;
  }
  if (block.kind === "emitter_canopy") {
    addEmitter(painter, block);
    return;
  }
  if (block.kind === "crank_drum") {
    addDrum(painter, block);
    return;
  }
  painter.box(place, [0, 0, 0], [1, 1, 1], tone, {
    decor:
      block.kind === "arch_block"
        ? (canvas, p) => {
            p.facePolygon(canvas, place, archOutline("z"), palette.portal);
            p.facePolygon(canvas, place, archOutline("x"), palette.portal);
          }
        : null,
  });
}

function addEmitter(painter, block) {
  const place = new Placement(block.cell, null, 0);
  const tone = block.tone || "accent";
  for (let i = -1; i <= 1; i += 2) {
    for (let j = -1; j <= 1; j += 2)
      painter.box(place, [i * 0.41, -0.08, j * 0.41], [0.11, 0.84, 0.11], tone);
  }
  painter.box(place, [0, 0.38, 0], [0.94, 0.12, 0.94], tone);
  painter.solid(place, prismFaces([0, 0.24, 0], 0.14, 0.18, 8, 0), "gold");
  painter.solid(place, pyramidFaces([0, 0.62, 0], 0.2, 0.38), "gold", {
    bias: 0.1,
  });
}

function addDrum(painter, block) {
  const state = painter.state;
  let mech = null;
  const chapter = CHAPTERS[state.chapter];
  for (let i = 0; i < chapter.mechanisms.length; i++)
    if (chapter.mechanisms[i].id === block.mechId) mech = chapter.mechanisms[i];
  const angle = ((state.mech[block.mechId] || 0) * Math.PI) / 180;
  const glow = state.glow[block.mechId] || 0;
  const place = new Placement(block.cell, null, 0);
  const tone = block.tone || "stone";
  painter.box(place, [0, -0.45, 0], [0.92, 0.1, 0.92], tone);
  painter.solid(place, prismFaces([0, 0, 0], 0.28, 0.84, 14, 0), tone);
  painter.box(place, [0, 0.45, 0], [0.92, 0.1, 0.92], tone, {
    glow: glow * 0.5,
  });
  // The crank: a gold ring with four spokes and pegs that turns with the viaduct.
  const turned = place.turned("y", angle);
  painter.overlay(depthOf(block.cell) + 0.2, (canvas, p) => {
    p.flatCircle(
      canvas,
      place.world([0, 0, 0]),
      0.45,
      null,
      p.palette.gold,
      Math.max(2, p.camera.scale * 0.11),
    );
  });
  for (let k = 0; k < 4; k++) {
    const spoke = turned.turned("y", (k * Math.PI) / 2);
    painter.box(spoke, [0.3, 0, 0], [0.6, 0.085, 0.085], "gold", {
      glow: glow,
    });
    painter.solid(
      spoke,
      prismFaces([0.59, 0.02, 0], 0.07, 0.14, 8, 0),
      "channel",
      { glow: glow },
    );
  }
  return mech;
}

function addPaddlewheel(painter, wheel) {
  const place = new Placement(wheel.cell, null, 0);
  const angle = painter.state.wheels[wheel.segId] || 0;
  for (let i = -1; i <= 1; i += 2) {
    for (let j = -1; j <= 1; j += 2)
      painter.box(place, [i * 0.43, 0, j * 0.43], [0.14, 1, 0.14], "stone");
  }
  const rims = [
    [0, -0.43, 0.74, 0.14],
    [0, 0.43, 0.74, 0.14],
    [-0.43, 0, 0.14, 0.74],
    [0.43, 0, 0.14, 0.74],
  ];
  for (let y = -1; y <= 1; y += 2) {
    for (let r = 0; r < rims.length; r++) {
      painter.box(
        place,
        [rims[r][0], y * 0.45, rims[r][1]],
        [rims[r][2], 0.1, rims[r][3]],
        "stone",
      );
    }
  }
  const axis = wheel.axis === "z" ? "z" : "x";
  const spin = axis === "z" ? -angle : angle;
  for (let k = 0; k < 6; k++) {
    const blade = place.turned(axis, spin + (k * Math.PI) / 3);
    if (axis === "z")
      painter.box(blade, [0.19, 0, 0], [0.3, 0.06, 0.42], "coral");
    else painter.box(blade, [0, 0.19, 0], [0.42, 0.3, 0.06], "coral");
  }
}

function addSegment(painter, seg, chapter) {
  const state = painter.state;
  let mech = null;
  for (let i = 0; i < chapter.mechanisms.length; i++)
    if (chapter.mechanisms[i].id === seg.mechId) mech = chapter.mechanisms[i];
  const value = mech ? state.mech[mech.id] || 0 : 0;
  const glow = mech ? state.glow[mech.id] || 0 : 0;
  const place = new Placement(seg.cell, mech, value);
  const palette = painter.palette;
  const tone = seg.tone || "stone";
  const opens = {};
  opens[seg.inDir] = true;
  opens[seg.outDir] = true;
  const drop = seg.outDir === "drop";
  const style = { glow: glow };

  const pips = seg.pips && mech ? seg.pips : 0;
  const autoMark = mech?.autoOnly;
  const baseDecor =
    pips || autoMark
      ? (canvas, p) => {
          const r = p.camera.scale * 0.055;
          for (let n = 0; n < (pips || 1); n++) {
            const offset = pips ? (n - (pips - 1) / 2) * 0.22 : 0;
            const spots = [
              [offset, -0.1, 0.505],
              [0.505, -0.1, offset],
            ];
            for (let q = 0; q < spots.length; q++) {
              const s = p.camera.project(place.world(spots[q]));
              canvas.beginPath();
              if (autoMark) {
                canvas.ellipse(s[0], s[1], r * 2.1, r * 2.1);
                canvas.strokeStyle = palette.gold;
                canvas.lineWidth = Math.max(1.2, r * 0.9);
                canvas.stroke();
              } else {
                canvas.ellipse(s[0], s[1], r, r);
                canvas.fillStyle = palette.gold;
                canvas.fill();
              }
            }
          }
        }
      : null;

  if (seg.isTurntable) {
    painter.solid(place, prismFaces([0, -0.12, 0], 0.495, 0.76, 18, 0), tone, {
      glow: glow,
      decor: baseDecor,
    });
  } else if (drop) {
    const sides = [
      [-0.37, 0, 0.26, 1],
      [0.37, 0, 0.26, 1],
      [0, -0.37, 0.48, 0.26],
      [0, 0.37, 0.48, 0.26],
    ];
    for (let d = 0; d < sides.length; d++) {
      painter.box(
        place,
        [sides[d][0], -0.12, sides[d][1]],
        [sides[d][2], 0.76, sides[d][3]],
        tone,
        style,
      );
    }
    painter.box(place, [0, -0.14, 0], [0.46, 0.72, 0.46], "dark", {
      bias: -0.3,
    });
  } else {
    painter.box(place, [0, -0.12, 0], [1, 0.76, 1], tone, {
      glow: glow,
      decor: baseDecor,
    });
  }
  if (!drop)
    painter.box(place, [0, 0.28, 0], [0.48, 0.04, 0.48], "channel", style);

  for (let a = -1; a <= 1; a += 2) {
    for (let b = -1; b <= 1; b += 2)
      painter.box(
        place,
        [a * 0.37, 0.38, b * 0.37],
        [0.26, 0.24, 0.26],
        tone,
        style,
      );
  }
  const walls = [
    { dir: "+x", pos: [0.37, 0, 0], size: [0.26, 0, 0.48] },
    { dir: "-x", pos: [-0.37, 0, 0], size: [0.26, 0, 0.48] },
    { dir: "+z", pos: [0, 0, 0.37], size: [0.48, 0, 0.26] },
    { dir: "-z", pos: [0, 0, -0.37], size: [0.48, 0, 0.26] },
  ];
  for (let w = 0; w < walls.length; w++) {
    const wall = walls[w];
    if (opens[wall.dir]) {
      painter.box(
        place,
        [wall.pos[0], 0.28, wall.pos[2]],
        [wall.size[0], 0.04, wall.size[2]],
        "channel",
        style,
      );
    } else {
      painter.box(
        place,
        [wall.pos[0], 0.38, wall.pos[2]],
        [wall.size[0], 0.24, wall.size[2]],
        tone,
        style,
      );
    }
  }

  if (seg.chime) {
    painter.overlay(depthOf(place.world([0, 0.31, 0])) + 0.02, (canvas, p) => {
      p.flatCircle(
        canvas,
        place.world([0, 0.31, 0]),
        0.18,
        p.palette.gold,
        withAlpha(p.palette.coral, 0.9),
        1.5,
      );
    });
  }

  if (seg.portalOut || seg.portalEntry) {
    const facing = seg.portalOut ? seg.inDir : seg.outDir;
    const offset =
      facing === "-x"
        ? [0.28, 0.5, 0]
        : facing === "+x"
          ? [-0.28, 0.5, 0]
          : facing === "-z"
            ? [0, 0.5, 0.28]
            : [0, 0.5, -0.28];
    const arch =
      facing === "-x" || facing === "+x"
        ? place.turned("y", Math.PI / 2, offset)
        : place;
    const at = (v) => [offset[0] + v[0], offset[1] + v[1], offset[2] + v[2]];
    painter.box(arch, at([0, 0.24, 0]), [0.38, 0.48, 0.1], "dark", {
      bias: -0.05,
    });
    painter.box(arch, at([-0.24, 0.27, 0]), [0.11, 0.54, 0.16], "gold");
    painter.box(arch, at([0.24, 0.27, 0]), [0.11, 0.54, 0.16], "gold");
    painter.box(arch, at([0, 0.56, 0]), [0.62, 0.11, 0.18], "gold");
  }

  if (seg.isGoal) {
    const t = state.time;
    painter.overlay(depthOf(place.world([0, 0.315, 0])) + 0.05, (canvas, p) => {
      p.flatCircle(
        canvas,
        place.world([0, 0.315, 0]),
        0.19,
        null,
        p.palette.gold,
        Math.max(2, p.camera.scale * 0.06),
      );
    });
    const crown = place.turned("y", t * 1.1, [0, 0.78, 0]);
    painter.solid(
      crown,
      octahedronFaces([0, 0.78 + Math.sin(t * 2.2) * 0.06, 0], 0.15),
      "gold",
      { bias: 0.4 },
    );
  }
}

function addMarble(painter) {
  const state = painter.state;
  const marble = state.marble;
  const palette = painter.palette;
  const trail = state.trail || [];
  for (let i = trail.length - 1; i >= 0; i--) {
    ((point, index) => {
      painter.overlay(depthOf(point) - 0.01, (canvas, p) => {
        const s = p.camera.project(point);
        const r = p.camera.scale * 0.05 * (1 - index / 10);
        canvas.beginPath();
        canvas.ellipse(s[0], s[1], r, r);
        canvas.fillStyle = withAlpha(
          palette.gold,
          0.42 * (1 - index / trail.length),
        );
        canvas.fill();
      });
    })(trail[i], i);
  }
  if (marble.hidden) return;
  const center = [marble.pos[0], marble.pos[1] + 0.145, marble.pos[2]];
  painter.overlay(depthOf(center) + 0.02, (canvas, p) => {
    const s = p.camera.project(center);
    const r = p.camera.scale * 0.145;
    const light = canvas.createRadialGradient(
      s[0] - r * 0.35,
      s[1] - r * 0.4,
      r * 0.1,
      s[0],
      s[1],
      r,
    );
    light.addColorStop(0, "#ffffff");
    light.addColorStop(0.55, palette.marble);
    light.addColorStop(1, mix(palette.marble, palette.ink, 0.35));
    canvas.beginPath();
    canvas.ellipse(s[0], s[1], r, r);
    canvas.fillStyle = light;
    canvas.fill();
    canvas.strokeStyle = withAlpha(palette.ink, 0.7);
    canvas.lineWidth = 1;
    canvas.stroke();
    // The brass band shows the marble rolling.
    const band = Math.abs(Math.sin(marble.spin)) * r * 0.85;
    canvas.beginPath();
    canvas.ellipse(
      s[0],
      s[1] + Math.cos(marble.spin) * r * 0.15,
      r * 0.97,
      Math.max(0.5, band),
    );
    canvas.strokeStyle = palette.gold;
    canvas.lineWidth = Math.max(1, r * 0.16);
    canvas.stroke();
  });
}

// ---- Backdrop and effects ----

function paintBackdrop(canvas, camera, palette, time) {
  const w = camera.width;
  const h = camera.height;
  const sky = canvas.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, palette.skyTop);
  sky.addColorStop(1, palette.skyBottom);
  canvas.fillStyle = sky;
  canvas.fillRect(0, 0, w, h);
  const halo = canvas.createRadialGradient(
    w * 0.5,
    h * 0.42,
    0,
    w * 0.5,
    h * 0.42,
    w * 0.75,
  );
  halo.addColorStop(0, "rgba(255,240,220,0.22)");
  halo.addColorStop(1, "rgba(255,240,220,0)");
  canvas.fillStyle = halo;
  canvas.fillRect(0, 0, w, h);

  // Still water under the monument, with slow rings. Seen from above, the water plane
  // fills the whole frame, so it fades in towards the bottom instead of showing an edge.
  const c = camera.project([0, -1.62, 0]);
  const water = canvas.createLinearGradient(0, c[1] - camera.scale * 4, 0, h);
  water.addColorStop(0, withAlpha(palette.water, 0));
  water.addColorStop(0.45, withAlpha(palette.water, 0.3));
  water.addColorStop(1, withAlpha(palette.water, 0.38));
  canvas.fillStyle = water;
  canvas.fillRect(0, 0, w, h);
  for (let k = 0; k < 3; k++) {
    const r =
      (2.1 + k * 1.1) *
      camera.scale *
      (1 + 0.04 * Math.sin(time * 0.9 + k * 1.7));
    canvas.beginPath();
    canvas.ellipse(c[0], c[1], r, r / Math.sqrt(3));
    canvas.strokeStyle = withAlpha(palette.stoneTop, 0.16 - k * 0.04);
    canvas.lineWidth = Math.max(1, camera.scale * 0.04);
    canvas.stroke();
  }
}

function paintDust(canvas, camera, palette, time) {
  canvas.fillStyle = withAlpha(palette.gold, 0.45);
  for (let i = 0; i < 40; i++) {
    const x = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 7.5;
    const y =
      ((Math.sin(i * 78.233) * 19341.123) % 1) * 3.5 +
      1.5 +
      Math.sin(time * 0.7 + i * 0.73) * 0.12;
    const z = ((Math.sin(i * 39.425) * 28471.331) % 1) * 7.5;
    const s = camera.project([x, y, z]);
    const r = Math.max(0.8, camera.scale * 0.03);
    canvas.fillRect(s[0] - r / 2, s[1] - r / 2, r, r);
  }
}

function paintHalos(canvas, camera, palette, halos, time) {
  for (let i = 0; i < halos.length; i++) {
    const s = camera.project([halos[i][0], halos[i][1] + 0.12, halos[i][2]]);
    const r = camera.scale * 0.2 * (0.92 + 0.16 * Math.sin(time * 4.5 + i));
    canvas.beginPath();
    canvas.ellipse(s[0], s[1], r, r);
    canvas.strokeStyle = withAlpha(
      palette.gold,
      0.62 + 0.25 * Math.sin(time * 4.5 + i),
    );
    canvas.lineWidth = Math.max(2, camera.scale * 0.06);
    canvas.stroke();
  }
}

function paintPetals(canvas, camera, palette, chapter, state) {
  const t = state.victory;
  if (!(t > 0)) return;
  let goal = null;
  for (let i = 0; i < chapter.segments.length; i++)
    if (chapter.segments[i].isGoal) goal = chapter.segments[i];
  if (!goal) return;
  let mech = null;
  for (let m = 0; m < chapter.mechanisms.length; m++)
    if (chapter.mechanisms[m].id === goal.mechId) mech = chapter.mechanisms[m];
  const origin = moveWithMechanism(
    goal.points[goal.points.length - 1],
    mech,
    mech ? state.mech[mech.id] || 0 : 0,
  );
  for (let k = 0; k < 18; k++) {
    const angle = (k / 18) * Math.PI * 2 + t * 0.9;
    const reach = 0.35 + t * (0.7 + (k % 4) * 0.25) * 0.65;
    const p = [
      origin[0] + Math.cos(angle) * reach,
      origin[1] + 0.35 + t * 0.75 + Math.sin(t * 3 + k) * 0.12,
      origin[2] + Math.sin(angle) * reach,
    ];
    const s = camera.project(p);
    const r = camera.scale * 0.085;
    const spin = t * 2.4 + k;
    canvas.beginPath();
    for (let v = 0; v < 4; v++) {
      const a = spin + (v * Math.PI) / 2;
      const len = v % 2 === 0 ? r : r * 0.45;
      if (v === 0)
        canvas.moveTo(s[0] + Math.cos(a) * len, s[1] + Math.sin(a) * len);
      else canvas.lineTo(s[0] + Math.cos(a) * len, s[1] + Math.sin(a) * len);
    }
    canvas.closePath();
    canvas.fillStyle = withAlpha(
      k % 2 === 0 ? palette.gold : palette.coral,
      Math.max(0, 0.92 - t * 0.28),
    );
    canvas.fill();
  }
}

function paintMonument(canvas, state, size) {
  const chapter = CHAPTERS[state.chapter] || CHAPTERS[0];
  const palette = PALETTES[chapter.paletteId];
  const camera = new Camera(chapter, size.width, size.height);
  const time = state.time || 0;
  paintBackdrop(canvas, camera, palette, time);

  const painter = new Painter(camera, palette, state);
  for (let b = 0; b < chapter.blocks.length; b++)
    addBlock(painter, chapter.blocks[b]);
  const wheels = chapter.paddlewheels || [];
  for (let w = 0; w < wheels.length; w++) addPaddlewheel(painter, wheels[w]);
  for (let s = 0; s < chapter.segments.length; s++)
    addSegment(painter, chapter.segments[s], chapter);
  addMarble(painter);
  painter.paint(canvas);

  paintDust(canvas, camera, palette, time);
  paintHalos(canvas, camera, palette, state.halos || [], time);
  paintPetals(canvas, camera, palette, chapter, state);
}

// What the view shows before the engine has said anything: chapter I at rest.
function restingState() {
  const chapter = CHAPTERS[0];
  const mech = {};
  for (let i = 0; i < chapter.mechanisms.length; i++) {
    mech[chapter.mechanisms[i].id] =
      chapter.mechanisms[i].stops[chapter.mechanisms[i].initialStep];
  }
  return {
    chapter: 0,
    time: 0,
    mech: mech,
    glow: {},
    wheels: {},
    marble: { pos: chapter.emitter, spin: 0, status: "idle", hidden: false },
    trail: [],
    halos: [],
    victory: 0,
  };
}

// oxlint-disable-next-line no-unused-vars -- Tango calls draw to paint the view.
function draw(canvas, inputs, size) {
  const state = inputs.scene?.mech ? inputs.scene : restingState();
  if (!state.glow) state.glow = {};
  if (!state.wheels) state.wheels = {};
  paintMonument(canvas, state, size);
}
