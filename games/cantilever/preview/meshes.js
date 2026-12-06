// The solids a scene view draws, made as Tango's SceneMesh makes them
// (Sources/PaperEngine/SceneMesh.swift): each fits a box one unit across centred on the
// origin, y up, its triangles counter-clockwise seen from outside. Points and normals
// only, six numbers a point, since nothing here is textured.

function mesh() {
  const points = [];
  const indices = [];
  return {
    add(p, n) {
      points.push(p[0], p[1], p[2], n[0], n[1], n[2]);
      return points.length / 6 - 1;
    },
    // A grid whose points `at(u, v)` gives, facing as its normals do when u runs right
    // and v up seen from outside.
    grid(columns, rows, at) {
      const first = points.length / 6;
      for (let row = 0; row <= rows; row++) {
        for (let column = 0; column <= columns; column++) {
          const [p, n] = at(column / columns, row / rows);
          this.add(p, n);
        }
      }
      const stride = columns + 1;
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          const a = first + row * stride + column;
          const b = a + 1;
          const c = a + stride;
          const d = c + 1;
          indices.push(a, b, d, a, d, c);
        }
      }
    },
    indices,
    points,
    triangle(a, b, c) {
      indices.push(a, b, c);
    },
  };
}

const scaled = (v, k) => [v[0] * k, v[1] * k, v[2] * k];
const plus = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const unit = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const clampTo = (v, k) => v.map((x) => Math.min(Math.max(x, -k), k));

function roundedBox(radius, steps) {
  const m = mesh();
  const half = 0.5;
  const inner = half - radius;
  let stops = [-half, half];
  if (radius > 0) {
    stops = [];
    for (let s = 0; s <= steps; s++)
      stops.push(-half + radius * (1 - Math.cos((s / steps) * (Math.PI / 2))));
    for (let s = 0; s <= steps; s++)
      stops.push(inner + radius * Math.sin((s / steps) * (Math.PI / 2)));
  }
  const faces = [
    [
      [0, 0, 1],
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [0, 0, -1],
      [-1, 0, 0],
      [0, 1, 0],
    ],
    [
      [1, 0, 0],
      [0, 0, -1],
      [0, 1, 0],
    ],
    [
      [-1, 0, 0],
      [0, 0, 1],
      [0, 1, 0],
    ],
    [
      [0, 1, 0],
      [1, 0, 0],
      [0, 0, -1],
    ],
    [
      [0, -1, 0],
      [1, 0, 0],
      [0, 0, 1],
    ],
  ];
  const last = stops.length - 1;
  for (const [out, right, up] of faces) {
    m.grid(last, last, (u, v) => {
      const a = stops[Math.round(u * last)];
      const b = stops[Math.round(v * last)];
      const onCube = plus(
        plus(scaled(out, half), scaled(right, a)),
        scaled(up, b),
      );
      if (!(radius > 0)) return [onCube, out];
      const core = clampTo(onCube, inner);
      const away = onCube.map((x, i) => x - core[i]);
      const normal = Math.hypot(...away) > 1e-6 ? unit(away) : out;
      return [plus(core, scaled(normal, radius)), normal];
    });
  }
  return m;
}

function capsule(radius, height, around = 48, rings = 12) {
  const m = mesh();
  const straight = Math.max(0, height / 2 - radius);
  const profile = [];
  for (let s = 0; s <= rings; s++) {
    const angle = -Math.PI / 2 + (s / rings) * (Math.PI / 2);
    profile.push([
      Math.sin(angle) * radius - straight,
      Math.cos(angle) * radius,
      Math.cos(angle),
      Math.sin(angle),
    ]);
  }
  for (let s = 0; s <= rings; s++) {
    const angle = (s / rings) * (Math.PI / 2);
    profile.push([
      Math.sin(angle) * radius + straight,
      Math.cos(angle) * radius,
      Math.cos(angle),
      Math.sin(angle),
    ]);
  }
  const rows = profile.length - 1;
  m.grid(around, rows, (u, v) => {
    const [y, ring, nx, ny] = profile[Math.round(v * rows)];
    const angle = u * 2 * Math.PI;
    const outward = [Math.sin(angle), 0, Math.cos(angle)];
    return [
      plus(scaled(outward, ring), [0, y, 0]),
      plus(scaled(outward, nx), [0, ny, 0]),
    ];
  });
  return m;
}

function cylinder(top, around = 48) {
  const m = mesh();
  const bottom = 0.5;
  const lean = bottom - top;
  m.grid(around, 1, (u, v) => {
    const angle = u * 2 * Math.PI;
    const outward = [Math.sin(angle), 0, Math.cos(angle)];
    const radius = bottom + (top - bottom) * v;
    return [
      plus(scaled(outward, radius), [0, v - 0.5, 0]),
      unit(plus(outward, [0, lean, 0])),
    ];
  });
  const cap = (y, radius, up) => {
    if (!(radius > 0)) return;
    const normal = [0, up, 0];
    const center = m.add([0, y, 0], normal);
    const rim = [];
    for (let s = 0; s <= around; s++) {
      const angle = (s / around) * 2 * Math.PI;
      rim.push(
        m.add([Math.sin(angle) * radius, y, Math.cos(angle) * radius], normal),
      );
    }
    for (let s = 0; s < around; s++) {
      if (up > 0) m.triangle(center, rim[s], rim[s + 1]);
      else m.triangle(center, rim[s + 1], rim[s]);
    }
  };
  cap(0.5, top, 1);
  cap(-0.5, bottom, -1);
  return m;
}

function torus(ring = 0.35, tube = 0.15, around = 64, across = 24) {
  const m = mesh();
  m.grid(around, across, (u, v) => {
    const angle = u * 2 * Math.PI;
    const turn = v * 2 * Math.PI;
    const outward = [Math.sin(angle), 0, Math.cos(angle)];
    const normal = plus(scaled(outward, Math.sin(turn)), [
      0,
      -Math.cos(turn),
      0,
    ]);
    return [plus(scaled(outward, ring), scaled(normal, tube)), normal];
  });
  return m;
}

function plane() {
  const m = mesh();
  m.grid(1, 1, (u, v) => [
    [u - 0.5, 0, 0.5 - v],
    [0, 1, 0],
  ]);
  return m;
}

/** SceneMesh.shape: the solid of a stored kind ("box", "sphere", ...), or null. */
export function solidFor(kind) {
  switch (String(kind).toLowerCase().replace(/\s/g, "")) {
    case "box":
      return roundedBox(0, 1);
    case "roundedbox":
      return roundedBox(0.12, 6);
    case "sphere":
      return capsule(0.5, 1);
    case "capsule":
      return capsule(0.25, 1);
    case "cylinder":
      return cylinder(0.5);
    case "cone":
      return cylinder(0);
    case "torus":
      return torus();
    case "plane":
      return plane();
    default:
      return null;
  }
}
