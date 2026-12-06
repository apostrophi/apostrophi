// Tango's scene math and scene shading, ported to JavaScript so the build and the tests
// can work out what a scene view will show without a Mac.
//
// Ported from Tango's source (github.com/heyadam/tango):
//   Sources/PaperEngine/SceneMesh.swift   SceneMath: direction, view, projection,
//                                         placement, size(of:), screenPoint
//   Sources/PaperModel/Scene.swift        SceneObject.follows (scaleX/Y/Z follow scale
//                                         only until stored)
//   Sources/PaperRender/SceneRenderer.swift  Surroundings.named, SceneUniforms, linear
//   Sources/PaperRender/Shaders/Scene.metal  scene_surroundings, scene_fragment's shading
//   Sources/PaperRender/Shaders/ScenePost.metal  post_curve (ACES, then sRGB)
//
// Matrices are 4x4 arrays of rows. Tango works in 32-bit floats; this works in 64-bit.

const DEG = Math.PI / 180;

function finite(value, fallback = 0, limit = 1e6) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(value, -limit), limit);
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

function multiply(a, b) {
  const out = [];
  for (let r = 0; r < 4; r++) {
    const row = [];
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[r][k] * b[k][c];
      row.push(sum);
    }
    out.push(row);
  }
  return out;
}

function apply(m, p, w = 1) {
  return m.map(
    (row) => row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + row[3] * w,
  );
}

const identity = () => [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
];

function translation(by) {
  const m = identity();
  m[0][3] = by[0];
  m[1][3] = by[1];
  m[2][3] = by[2];
  return m;
}

function scaling(by) {
  return [
    [by[0], 0, 0, 0],
    [0, by[1], 0, 0],
    [0, 0, by[2], 0],
    [0, 0, 0, 1],
  ];
}

// simd_quatf(angle:axis:) as a matrix: a right-handed turn about a unit axis.
function rotation(degrees, axis) {
  const a = degrees * DEG;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const t = 1 - c;
  const [x, y, z] = axis;
  return [
    [c + x * x * t, x * y * t - z * s, x * z * t + y * s, 0],
    [y * x * t + z * s, c + y * y * t, y * z * t - x * s, 0],
    [z * x * t - y * s, z * y * t + x * s, c + z * z * t, 0],
    [0, 0, 0, 1],
  ];
}

// A scene's own input, or its default (SceneUse.inputs).
const SCENE_DEFAULTS = {
  cameraYaw: 0,
  cameraPitch: 12,
  cameraDistance: 3,
  fieldOfView: 35,
  lightYaw: 35,
  lightPitch: 50,
  lightIntensity: 3,
  environmentIntensity: 1,
  exposure: 1,
};

function sceneNumber(scene, input) {
  const v = scene[input];
  return v === undefined ? SCENE_DEFAULTS[input] : v;
}

/** SceneMath.direction: yaw 0 is +z, 90 is +x; pitch above the horizon. */
export function direction(yaw, pitch) {
  const y = finite(yaw) * DEG;
  const p = Math.min(Math.max(finite(pitch), -89), 89) * DEG;
  return [Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p)];
}

/** SceneMath.cameraPosition. */
export function cameraPosition(scene) {
  const distance = Math.min(
    Math.max(finite(sceneNumber(scene, "cameraDistance"), 3), 0.05),
    1000,
  );
  return direction(
    sceneNumber(scene, "cameraYaw"),
    sceneNumber(scene, "cameraPitch"),
  ).map((v) => v * distance);
}

/** SceneMath.view. */
export function view(scene) {
  const eye = cameraPosition(scene);
  const forward = normalize(eye.map((v) => -v));
  const right = normalize(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  return [
    [right[0], right[1], right[2], -dot(right, eye)],
    [up[0], up[1], up[2], -dot(up, eye)],
    [-forward[0], -forward[1], -forward[2], dot(forward, eye)],
    [0, 0, 0, 1],
  ];
}

/** SceneMath.projection. */
export function projection(scene, aspectIn) {
  const aspect = Number.isFinite(aspectIn) && aspectIn > 0 ? aspectIn : 1;
  const field =
    (Math.min(Math.max(finite(sceneNumber(scene, "fieldOfView"), 35), 5), 150) *
      Math.PI) /
    180;
  const half = Math.tan(field / 2);
  const vertical = aspect >= 1 ? half : half / aspect;
  const near = 0.05;
  const far = 2000;
  return [
    [1 / (vertical * aspect), 0, 0, 0],
    [0, 1 / vertical, 0, 0],
    [0, 0, far / (near - far), (near * far) / (near - far)],
    [0, 0, -1, 0],
  ];
}

// SceneObject.value with `follows`: scaleX/Y/Z take `scale` only while not stored.
function objectNumber(values, input, fallback) {
  if (values[input] !== undefined) return values[input];
  if (input === "scaleX" || input === "scaleY" || input === "scaleZ")
    return objectNumber(values, "scale", 1);
  return fallback;
}

/** SceneMath.size(of:): the size along each of the object's own axes. */
export function sizeOf(values) {
  const along = (input) =>
    Math.min(Math.max(finite(objectNumber(values, input, 1), 1), 0), 1e4);
  return [along("scaleX"), along("scaleY"), along("scaleZ")];
}

/** SceneMath.placement: translate * rotY * rotX * rotZ * scale. */
export function placement(values) {
  const n = (input) => finite(objectNumber(values, input, 0));
  let m = translation([n("x"), n("y"), n("z")]);
  m = multiply(m, rotation(n("rotationY"), [0, 1, 0]));
  m = multiply(m, rotation(n("rotationX"), [1, 0, 0]));
  m = multiply(m, rotation(n("rotationZ"), [0, 0, 1]));
  return multiply(m, scaling(sizeOf(values)));
}

/** SceneMath.screenPoint: where a point of the scene shows, from the view's top left. */
export function screenPoint(point, scene, width, height) {
  const aspect = width / Math.max(height, 1e-6);
  const clip = apply(multiply(projection(scene, aspect), view(scene)), point);
  if (!(clip[3] > 0)) return null;
  return [
    ((clip[0] / clip[3] + 1) / 2) * width,
    ((1 - clip[1] / clip[3]) / 2) * height,
  ];
}

/** The eight corners of an object's unit box, placed in the scene. */
export function corners(values) {
  const m = placement(values);
  const out = [];
  for (let k = 0; k < 8; k++) {
    const local = [k & 1 ? 0.5 : -0.5, k & 2 ? 0.5 : -0.5, k & 4 ? 0.5 : -0.5];
    out.push(apply(m, local).slice(0, 3));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shading

/** Surroundings.named (SceneRenderer.swift): the four presets. */
const SURROUNDINGS = {
  daylight: {
    zenith: [0.22, 0.42, 0.9],
    horizon: [0.75, 0.85, 1],
    ground: [0.3, 0.28, 0.25],
    lamps: [[[0.4, 0.8, 0.4], [10, 9.5, 8.5], 200]],
  },
  sunset: {
    zenith: [0.15, 0.2, 0.45],
    horizon: [1, 0.5, 0.25],
    ground: [0.12, 0.08, 0.08],
    lamps: [
      [[0.7, 0.12, 0.5], [12, 6, 2.5], 120],
      [[-0.6, 0.5, -0.4], [0.5, 0.6, 1.2], 10],
    ],
  },
  night: {
    zenith: [0.01, 0.015, 0.04],
    horizon: [0.04, 0.05, 0.09],
    ground: [0.01, 0.01, 0.015],
    lamps: [
      [[-0.4, 0.6, 0.5], [1.2, 1.4, 2], 150],
      [[0.8, 0.1, -0.3], [1.5, 0.8, 0.3], 25],
    ],
  },
  studio: {
    zenith: [0.5, 0.5, 0.53],
    horizon: [0.34, 0.34, 0.36],
    ground: [0.14, 0.14, 0.15],
    lamps: [
      [[-0.5, 0.7, 0.6], [5, 5, 5], 30],
      [[0.8, 0.2, 0.5], [1.2, 1.2, 1.3], 12],
      [[0, 0.5, -1], [2.5, 2.5, 2.5], 20],
    ],
  },
};

/** Surroundings.named: a preset by its name (any case), Studio for any other name. */
export function surroundingsNamed(name) {
  return SURROUNDINGS[String(name).toLowerCase()] || SURROUNDINGS.studio;
}

const saturate = (x) => Math.min(1, Math.max(0, x));
const mixN = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = saturate((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/** scene_surroundings for a preset, without the environment's intensity. */
function surroundings(name, dir, roughness) {
  const s = SURROUNDINGS[String(name).toLowerCase()] || SURROUNDINGS.studio;
  const up = dir[1];
  const soft = mixN(0.02, 1, roughness);
  const skyT = saturate(up) ** mixN(0.45, 1, roughness);
  const floorT = saturate(-up) ** mixN(0.35, 1, roughness);
  const k = smoothstep(-soft, soft, up);
  const color = [0, 1, 2].map((c) => {
    const sky = mixN(s.horizon[c], s.zenith[c], skyT);
    const floor = mixN(s.horizon[c], s.ground[c], floorT);
    return mixN(floor, sky, k);
  });
  for (const [lampDir, lampColor, tightness] of s.lamps) {
    const tight = Math.max(tightness, 1);
    const wide = tight / (1 + tight * roughness * roughness * 0.5);
    const toward = dot(dir, normalize(lampDir));
    for (let c = 0; c < 3; c++)
      color[c] += lampColor[c] * (wide / tight) * Math.exp(wide * (toward - 1));
  }
  return color;
}

/** SceneRendering.linear: a stored sRGB channel as light. */
export function toLinear(v) {
  const x = saturate(v);
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

function toSRGB(x) {
  return x < 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
}

function aces(x) {
  return saturate((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
}

function acesInverse(y) {
  const t = Math.min(Math.max(y, 0), 0.995);
  const a = 2.43 * t - 2.51;
  const b = 0.59 * t - 0.03;
  const c = 0.14 * t;
  if (Math.abs(a) < 1e-9) return -c / b;
  const disc = Math.sqrt(Math.max(0, b * b - 4 * a * c));
  const roots = [(-b + disc) / (2 * a), (-b - disc) / (2 * a)].filter(
    (r) => r >= 0,
  );
  return Math.min(...roots);
}

/** post_curve (ScenePost.metal): ACES, then the sRGB curve. */
export function tone(light) {
  return light.map((x) => toSRGB(aces(x)));
}

function toneInverse(srgb) {
  return srgb.map((v) => acesInverse(toLinear(v)));
}

// The light on a face of a matte (metalness 0) solid, split into what scales with the
// albedo (per channel) and what does not (the Fresnel part), before exposure.
// Scene.metal's scene_fragment with the face wholly lit, nothing in front of it
// (shade 1, open 1), no glows, seen along `toEye`.
function faceLight(normal, lighting, roughnessIn, toEye) {
  const roughness = Math.min(Math.max(roughnessIn, 0.045), 1);
  const toLight = direction(lighting.lightYaw, lighting.lightPitch);
  const lightColor = (lighting.lightColor || [1, 1, 1]).map(
    (c) => toLinear(c) * lighting.lightIntensity,
  );
  const envI = lighting.environmentIntensity;
  const lit = saturate(dot(normal, toLight));
  const facing = Math.max(dot(normal, toEye), 1e-4);
  let scaled = [0, 0, 0];
  let fixed = [0, 0, 0];
  if (lit > 0) {
    const half = normalize(toEye.map((v, i) => v + toLight[i]));
    const a = roughness * roughness;
    const a2 = a * a;
    const nh = saturate(dot(normal, half));
    const spread = nh * nh * (a2 - 1) + 1;
    const distribution = a2 / (Math.PI * spread * spread);
    const visible =
      0.5 /
      (lit * Math.sqrt(facing * facing * (1 - a2) + a2) +
        facing * Math.sqrt(lit * lit * (1 - a2) + a2));
    const fresnel = 0.04 + 0.96 * (1 - saturate(dot(toEye, half))) ** 5;
    scaled = lightColor.map((l) => (l * lit) / Math.PI);
    fixed = lightColor.map((l) => distribution * visible * fresnel * l * lit);
  }
  const gathered = surroundings(lighting.environment, normal, 1).map(
    (c) => c * envI,
  );
  const reflected = [0, 1, 2].map(
    (i) =>
      -2 *
        dot(
          normal,
          toEye.map((v) => -v),
        ) *
        normal[i] -
      toEye[i],
  );
  const seen = surroundings(lighting.environment, reflected, roughness).map(
    (c) => c * envI,
  );
  const fit = [
    roughness * -1 + 1,
    roughness * -0.0275 + 0.0425,
    roughness * -0.572 + 1.04,
    roughness * 0.022 - 0.04,
  ];
  const bend =
    Math.min(fit[0] * fit[0], 2 ** (-9.28 * facing)) * fit[0] + fit[1];
  const weigh = [-1.04 * bend + fit[2], 1.04 * bend + fit[3]];
  return {
    scaled: scaled.map((s, i) => s + gathered[i]),
    fixed: fixed.map((f, i) => f + seen[i] * (0.04 * weigh[0] + weigh[1])),
  };
}

const VIEW = normalize([1, 1, 1]);

/** What a face of a matte object of `albedo` (sRGB 0..1) comes out as, sRGB 0..1. */
export function litFace(albedo, normal, lighting, roughness = 1) {
  const { scaled, fixed } = faceLight(normal, lighting, roughness, VIEW);
  const exposure = lighting.exposure;
  return tone(
    albedo.map((a, i) => (toLinear(a) * scaled[i] + fixed[i]) * exposure),
  );
}

/**
 * The albedo (sRGB 0..1) that brings a matte object's faces closest to `targets`
 * (sRGB 0..1), by least squares on the light before toning, weighted so each face's
 * relative error counts, times `weights` when given. `faces` are the normals the
 * targets are for.
 */
export function albedoFor(
  targets,
  faces,
  lighting,
  roughness = 1,
  weights = null,
) {
  const parts = faces.map((n) => faceLight(n, lighting, roughness, VIEW));
  const wanted = targets.map((t) =>
    toneInverse(t).map((v) => v / lighting.exposure),
  );
  const out = [];
  for (let c = 0; c < 3; c++) {
    let top = 0;
    let bottom = 0;
    for (let f = 0; f < faces.length; f++) {
      const e = parts[f].scaled[c];
      const r = wanted[f][c];
      const w = (weights ? weights[f] : 1) / Math.max(r, 1e-4) ** 2;
      top += w * e * (r - parts[f].fixed[c]);
      bottom += w * e * e;
    }
    const linear = Math.min(1, Math.max(0, top / Math.max(bottom, 1e-12)));
    out.push(toSRGB(linear));
  }
  return out;
}
