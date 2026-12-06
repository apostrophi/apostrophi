// Draws a resolved scene view with WebGL 2, as near to Tango's scene renderer
// (Sources/PaperRender/SceneRenderer.swift, Shaders/Scene.metal, Shaders/ScenePost.metal)
// as a browser can without rays:
// - the camera, the placement of every object and the surroundings presets come from
//   scripts/tango.mjs, the same port of Tango's scene math the build checks against;
// - every pixel is shaded by a port of scene_fragment without rays: the one light by
//   Cook and Torrance with GGX, the surroundings gathered and mirrored, the glows of
//   glowing objects, emission and exposure, into a floating point picture with four
//   samples a pixel, then toned once per pixel by post_curve (ACES, then sRGB) and laid
//   over the layer's fill;
// - an emitter's copies are placed by a port of particle_vertex;
// - where the scene traces rays, a shadow map stands in for the traced shadows, softened
//   by how far the shadow falls from what casts it, as the light's size softens it.
// Left out: contact shading, mirrored and seen-through objects, clouds, textures, bloom.

import {
  cameraPosition,
  direction,
  placement,
  projection,
  sizeOf,
  surroundingsNamed,
  toLinear,
  view,
} from "../scripts/tango.mjs";
import { solidFor } from "./meshes.js";

const SHADOW_SIZE = 4096;
const MOST_GLOWS = 4;
const MOST_PARTICLES = 20000;

// SceneObject's defaults (Sources/PaperModel/Scene.swift) for what an object may leave unset.
const OBJECT_DEFAULTS = {
  color: { alpha: 1, blue: 0.8, green: 0.8, red: 0.8 },
  count: 300,
  emission: 0,
  ior: 1.45,
  metalness: 0,
  opacity: 1,
  particle: "Sphere",
  roughness: 0.45,
  seed: 0,
  size: 0.05,
  sizeRange: 0.5,
  softness: 0,
  stretch: 1,
  sway: 0,
  time: 0,
  transmission: 0,
  visible: true,
};

const COMMON = `#version 300 es
precision highp float;
precision highp int;
vec3 scene_unit(vec3 v, vec3 fallback) {
  float squared = dot(v, v);
  return squared > 1e-12 ? v * inversesqrt(squared) : fallback;
}
`;

const SCENE_VERTEX = `${COMMON}
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
uniform mat4 uViewProjection;
uniform mat4 uModel;
uniform mat3 uNormal;
uniform bool uParticles;
uniform vec4 uSpread;
uniform vec4 uVelocity;
uniform vec4 uLook;
uniform vec4 uTiming;
out vec3 vWorld;
out vec3 vNormal;

uint particle_hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return x;
}
float particle_random(uint key, uint salt) {
  return float(particle_hash(key * 16u + salt) & 0xFFFFFFu) / 16777216.0;
}

void main() {
  vec3 local = aPosition;
  vec3 turned = aNormal;
  if (uParticles) {
    // particle_vertex: placed by chance in the box, moved and wrapped round inside it,
    // shrunk near its faces, turned to point along its way and stretched along it.
    uint key = uint(gl_InstanceID) * 7919u + uint(uTiming.y) * 104729u;
    vec3 start = vec3(particle_random(key, 1u), particle_random(key, 2u), particle_random(key, 3u));
    vec3 box = max(uSpread.xyz, vec3(1e-4));
    float time = uTiming.x;
    vec3 at = fract(start + uVelocity.xyz * time / box);
    float fade = 1.0;
    for (int axis = 0; axis < 3; axis++) {
      if (uSpread[axis] > 1e-4) {
        float edge = min(at[axis], 1.0 - at[axis]);
        fade = min(fade, smoothstep(0.0, abs(uVelocity[axis]) > 1e-6 ? 0.12 : 0.2, edge));
      }
    }
    vec3 place = (at - 0.5) * uSpread.xyz;
    if (uLook.w > 0.0) {
      float phase = particle_random(key, 4u) * 6.2831853;
      float rate = 0.6 + 0.8 * particle_random(key, 5u);
      place.x += uLook.w * sin(time * rate + phase);
      place.z += uLook.w * cos(time * rate * 0.8 + phase);
    }
    float size = uLook.x * (1.0 - uLook.y * particle_random(key, 6u)) * fade;
    float speed = length(uVelocity.xyz);
    vec3 up = speed > 1e-6 ? uVelocity.xyz / speed
      : scene_unit(vec3(particle_random(key, 7u), particle_random(key, 8u), particle_random(key, 9u)) - 0.5, vec3(0.0, 1.0, 0.0));
    vec3 side = normalize(cross(abs(up.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), up));
    vec3 depth = cross(side, up);
    vec3 stretched = vec3(size, size * uLook.z, size);
    vec3 scaled = aPosition * stretched;
    local = side * scaled.x + up * scaled.y + depth * scaled.z + place;
    vec3 n = aNormal / max(stretched, vec3(1e-6));
    turned = side * n.x + up * n.y + depth * n.z;
  }
  vec4 world = uModel * vec4(local, 1.0);
  vWorld = world.xyz;
  vNormal = uNormal * turned;
  gl_Position = uViewProjection * world;
}
`;

const SCENE_FRAGMENT = `${COMMON}
in vec3 vWorld;
in vec3 vNormal;
uniform vec3 uCamera;
uniform vec3 uToLight;
uniform vec3 uLightColor;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform vec4 uLampDirection[3];
uniform vec3 uLampColor[3];
uniform float uEnvironment;
uniform float uExposure;
uniform vec4 uGlowPlace[4];
uniform vec3 uGlowColor[4];
uniform int uGlowCount;
uniform vec3 uColor;
uniform vec4 uMaterial;
uniform vec3 uEmission;
uniform float uSoftness;
uniform bool uShadows;
uniform mat4 uLightMatrix;
uniform highp sampler2DShadow uShadowMap;
uniform highp sampler2D uShadowDepth;
// x: one texel across the map, y: the map's depth in scene units, z: the map's width in
// scene units, w: how far off the surface a shadow is looked up.
uniform vec4 uShadowInfo;
out vec4 outColor;

vec3 scene_surroundings(vec3 direction, float roughness) {
  float up = direction.y;
  float soft = mix(0.02, 1.0, roughness);
  vec3 sky = mix(uHorizon, uZenith, pow(clamp(up, 0.0, 1.0), mix(0.45, 1.0, roughness)));
  vec3 floor_ = mix(uHorizon, uGround, pow(clamp(-up, 0.0, 1.0), mix(0.35, 1.0, roughness)));
  vec3 color = mix(floor_, sky, smoothstep(-soft, soft, up));
  for (int index = 0; index < 3; index++) {
    float tight = max(uLampDirection[index].w, 1.0);
    float wide = tight / (1.0 + tight * roughness * roughness * 0.5);
    float toward = dot(direction, uLampDirection[index].xyz);
    color += uLampColor[index] * (wide / tight) * exp(wide * (toward - 1.0));
  }
  return color * uEnvironment;
}

vec3 scene_glows(vec3 world, vec3 normal, float wrap) {
  vec3 sum = vec3(0.0);
  for (int index = 0; index < 4; index++) {
    if (index >= uGlowCount) { break; }
    vec3 toward = uGlowPlace[index].xyz - world;
    float far_ = length(toward);
    float size = max(uGlowPlace[index].w, 0.001);
    float facing = (dot(normal, toward / max(far_, 1e-4)) + wrap) / (1.0 + wrap);
    float reach = size * size / (far_ * far_ + size * size * 0.25);
    sum += uGlowColor[index] * clamp(facing, 0.0, 1.0) * reach;
  }
  return sum;
}

// Points spread over a disc, turned by a different amount at each pixel.
vec2 disc(int index, int count, float start) {
  float turn = start + float(index) * 2.3999632;
  float out_ = sqrt((float(index) + 0.5) / float(count));
  return vec2(cos(turn), sin(turn)) * out_;
}

// How much of the light arrives. The traced shadows send rays to places on a light
// 0.045 across (as an angle), so a shadow's edge is as soft as 0.045 times how far it
// falls from what casts it: found here by first looking for what is in the way.
float shadowed(vec3 world, vec3 normal) {
  vec3 from = world + normal * uShadowInfo.w;
  vec4 clip = uLightMatrix * vec4(from, 1.0);
  vec3 at = clip.xyz * 0.5 + 0.5;
  if (any(lessThan(at, vec3(0.0))) || any(greaterThan(at, vec3(1.0)))) { return 1.0; }
  float start = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float reach = 0.045 * 3.0 / uShadowInfo.z;
  float blockers = 0.0, count = 0.0;
  for (int index = 0; index < 12; index++) {
    float d = texture(uShadowDepth, at.xy + disc(index, 12, start) * reach).r;
    if (d < at.z - 1e-4) { blockers += d; count += 1.0; }
  }
  if (count == 0.0) { return 1.0; }
  float gap = (at.z - blockers / count) * uShadowInfo.y;
  float spread = max(0.045 * gap / uShadowInfo.z, uShadowInfo.x * 1.5);
  float arriving = 0.0;
  for (int index = 0; index < 16; index++) {
    arriving += texture(uShadowMap, vec3(at.xy + disc(index, 16, start) * spread, at.z));
  }
  return arriving / 16.0;
}

void main() {
  vec3 normal = scene_unit(vNormal, vec3(0.0, 1.0, 0.0));
  if (!gl_FrontFacing) { normal = -normal; }
  vec3 toEye = scene_unit(uCamera - vWorld, normal);
  vec3 base = uColor;
  float metalness = clamp(uMaterial.x, 0.0, 1.0);
  float roughness = clamp(uMaterial.y, 0.045, 1.0);
  vec3 mirror = mix(vec3(0.04), base, metalness);
  vec3 matte = base * (1.0 - metalness);
  float facing = max(dot(normal, toEye), 1e-4);
  float opacity = clamp(uMaterial.z, 0.0, 1.0);
  float transmission = clamp(uMaterial.w, 0.0, 1.0);
  float softness = clamp(uSoftness, 0.0, 1.0);
  // The traced fluff of a soft thing is left out: it is taken as even.
  float fluff = 0.5;

  vec3 toLight = scene_unit(uToLight, vec3(0.0, 1.0, 0.0));
  float lit = clamp(dot(normal, toLight), 0.0, 1.0);
  float wrap = softness * 0.85;
  float wrapped = clamp((dot(normal, toLight) + wrap) / (1.0 + wrap), 0.0, 1.0);
  float shade = 1.0;
  float open = 1.0;
  if (uShadows && lit > 0.0) { shade = shadowed(vWorld, normal); }
  vec3 seen = scene_surroundings(reflect(-toEye, normal), roughness);

  vec3 directMatte = vec3(0.0), directShine = vec3(0.0), lining = vec3(0.0);
  if (lit > 0.0) {
    vec3 half_ = scene_unit(toEye + toLight, normal);
    float a = roughness * roughness, a2 = a * a;
    float nh = clamp(dot(normal, half_), 0.0, 1.0);
    float spread = nh * nh * (a2 - 1.0) + 1.0;
    float distribution = a2 / (3.14159265 * spread * spread);
    float visible = 0.5 / (lit * sqrt(facing * facing * (1.0 - a2) + a2) + facing * sqrt(lit * lit * (1.0 - a2) + a2));
    vec3 fresnel = mirror + (1.0 - mirror) * pow(1.0 - clamp(dot(toEye, half_), 0.0, 1.0), 5.0);
    directMatte = matte / 3.14159265 * uLightColor * lit * shade;
    directShine = distribution * visible * fresnel * uLightColor * lit * shade * (1.0 - softness);
  }
  if (softness > 0.0) {
    directMatte = matte / 3.14159265 * uLightColor * mix(lit * shade, wrapped * mix(shade, 1.0, 0.45), softness);
    float behind = pow(clamp(dot(-toEye, toLight), 0.0, 1.0), 3.0);
    float rim = pow(1.0 - facing, 2.0);
    lining = base * uLightColor * behind * rim * softness * 0.9 * (0.6 + 0.8 * fluff);
    open = mix(open, 1.0, softness * 0.7);
  }

  vec4 fit = roughness * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
  float bend = min(fit.x * fit.x, exp2(-9.28 * facing)) * fit.x + fit.y;
  vec2 weigh = vec2(-1.04, 1.04) * bend + fit.zw;
  vec3 gathered = scene_surroundings(normal, 1.0) * matte * open;
  vec3 mirrored = seen * (mirror * weigh.x + weigh.y) * mix(1.0, open, roughness);
  vec3 glowing = matte * scene_glows(vWorld, normal, wrap);
  if (softness > 0.0) {
    float vary = mix(1.0, 0.82 + 0.36 * fluff, softness);
    directMatte *= vary;
    gathered *= vary;
    float edge = softness * 0.55 * (0.55 + 0.9 * fluff);
    opacity *= smoothstep(0.0, max(edge, 1e-3), facing - edge * 0.15);
  }
  float cover = opacity * (1.0 - transmission);
  vec3 color = (directMatte + gathered + glowing) * cover + (directShine + mirrored + uEmission) * opacity;
  color += lining * clamp(uMaterial.z, 0.0, 1.0);
  cover = clamp(cover + max(lining.r, max(lining.g, lining.b)) * 0.6 * clamp(uMaterial.z, 0.0, 1.0), 0.0, 1.0);
  outColor = vec4(color * uExposure, cover);
}
`;

const SHADOW_VERTEX = `${COMMON}
layout(location = 0) in vec3 aPosition;
uniform mat4 uLightMatrix;
uniform mat4 uModel;
void main() {
  gl_Position = uLightMatrix * uModel * vec4(aPosition, 1.0);
}
`;

const SHADOW_FRAGMENT = `${COMMON}
void main() {}
`;

const FULL_VERTEX = `${COMMON}
out vec2 vClip;
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  vClip = corner;
  gl_Position = vec4(corner, 1.0, 1.0);
}
`;

// scene_backdrop: the surroundings behind everything, when the scene shows them.
const BACKDROP_FRAGMENT = `${COMMON}
in vec2 vClip;
uniform mat4 uInverse;
uniform vec3 uCamera;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform vec4 uLampDirection[3];
uniform vec3 uLampColor[3];
uniform float uEnvironment;
uniform float uExposure;
out vec4 outColor;
void main() {
  vec4 far_ = uInverse * vec4(vClip, 1.0, 1.0);
  vec3 way = scene_unit(far_.xyz / max(abs(far_.w), 1e-6) * sign(far_.w) - uCamera, vec3(0.0, 0.0, -1.0));
  float up = way.y;
  vec3 sky = mix(uHorizon, uZenith, pow(clamp(up, 0.0, 1.0), 0.45));
  vec3 floor_ = mix(uHorizon, uGround, pow(clamp(-up, 0.0, 1.0), 0.35));
  vec3 color = mix(floor_, sky, smoothstep(-0.02, 0.02, up));
  for (int index = 0; index < 3; index++) {
    float tight = max(uLampDirection[index].w, 1.0);
    color += uLampColor[index] * exp(tight * (dot(way, uLampDirection[index].xyz) - 1.0));
  }
  outColor = vec4(color * uEnvironment * uExposure, 1.0);
}
`;

// post_tone without bloom: the light of each pixel toned once, laid over the layer's fill.
const POST_FRAGMENT = `${COMMON}
uniform sampler2D uLight;
uniform vec4 uFill;
out vec4 outColor;
vec3 post_curve(vec3 color) {
  color = clamp((color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14), 0.0, 1.0);
  vec3 low = color * 12.92;
  vec3 high = 1.055 * pow(color, vec3(1.0 / 2.4)) - 0.055;
  return mix(low, high, step(vec3(0.0031308), color));
}
void main() {
  vec4 drawn = texelFetch(uLight, ivec2(gl_FragCoord.xy), 0);
  float cover = clamp(drawn.a, 0.0, 1.0);
  vec3 own = cover > 0.0 ? drawn.rgb / cover : vec3(0.0);
  vec3 inside = post_curve(own);
  outColor = vec4(inside * cover + uFill.rgb * uFill.a * (1.0 - cover), cover + uFill.a * (1.0 - cover));
}
`;

// Matrices: tango.mjs gives 4x4 arrays of rows; WebGL takes columns.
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

function columns(m) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) out[c * 4 + r] = m[r][c];
  return out;
}

function apply(m, p) {
  return m.map((row) => row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + row[3]);
}

// The inverse transpose of a placement's turn and size, by columns; null when it has none.
function normalMatrix(m) {
  const [a, b, c] = [m[0], m[1], m[2]];
  const cof = [
    [
      b[1] * c[2] - b[2] * c[1],
      b[2] * c[0] - b[0] * c[2],
      b[0] * c[1] - b[1] * c[0],
    ],
    [
      a[2] * c[1] - a[1] * c[2],
      a[0] * c[2] - a[2] * c[0],
      a[1] * c[0] - a[0] * c[1],
    ],
    [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ],
  ];
  const det = a[0] * cof[0][0] + a[1] * cof[0][1] + a[2] * cof[0][2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-30) return null;
  const out = new Float32Array(9);
  for (let col = 0; col < 3; col++)
    for (let row = 0; row < 3; row++) out[col * 3 + row] = cof[row][col] / det;
  return out.every(Number.isFinite) ? out : null;
}

function inverse(m) {
  // Gauss-Jordan on rows; the backdrop is the only user.
  const a = m.map((row, i) => [
    ...row,
    ...[0, 1, 2, 3].map((j) => (i === j ? 1 : 0)),
  ]);
  for (let col = 0; col < 4; col++) {
    let pivot = col;
    for (let r = col + 1; r < 4; r++)
      if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const p = a[col][col];
    for (let k = 0; k < 8; k++) a[col][k] /= p;
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const f = a[r][col];
      for (let k = 0; k < 8; k++) a[r][k] -= f * a[col][k];
    }
  }
  return a.map((row) => row.slice(4));
}

const clamp = (v, low, high) =>
  Number.isFinite(v) ? Math.min(Math.max(v, low), high) : low;
const linear = (c) => [toLinear(c.red), toLinear(c.green), toLinear(c.blue)];

function compile(gl, vertex, fragment) {
  const program = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(
        `A shader did not compile: ${gl.getShaderInfoLog(shader)}`,
      );
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(`A shader did not link: ${gl.getProgramInfoLog(program)}`);
  const places = new Map();
  return {
    at(name) {
      if (!places.has(name))
        places.set(name, gl.getUniformLocation(program, name));
      return places.get(name);
    },
    program,
  };
}

/** A renderer for `canvas`; throws when the browser cannot draw with WebGL 2. */
export function createRenderer(canvas) {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    preserveDrawingBuffer: true,
  });
  if (!gl)
    throw new Error(
      "This browser cannot draw with WebGL 2, so the preview cannot show the scene.",
    );
  if (!gl.getExtension("EXT_color_buffer_float"))
    throw new Error(
      "This browser cannot draw into floating point pictures (EXT_color_buffer_float), which the preview needs.",
    );
  // gl.useProgram under another name, which linters do not take for a React hook.
  const choose = gl.useProgram.bind(gl);
  const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
  const shadowSize = Math.min(
    SHADOW_SIZE,
    gl.getParameter(gl.MAX_TEXTURE_SIZE),
  );

  const scene = compile(gl, SCENE_VERTEX, SCENE_FRAGMENT);
  const shadow = compile(gl, SHADOW_VERTEX, SHADOW_FRAGMENT);
  const backdrop = compile(gl, FULL_VERTEX, BACKDROP_FRAGMENT);
  const post = compile(gl, FULL_VERTEX, POST_FRAGMENT);
  const empty = gl.createVertexArray();

  const solids = new Map();
  function solid(kind) {
    const key = String(kind).toLowerCase();
    if (solids.has(key)) return solids.get(key);
    const made = solidFor(kind);
    let entry = null;
    if (made) {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const points = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, points);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array(made.points),
        gl.STATIC_DRAW,
      );
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
      const indices = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
      gl.bufferData(
        gl.ELEMENT_ARRAY_BUFFER,
        new Uint32Array(made.indices),
        gl.STATIC_DRAW,
      );
      gl.bindVertexArray(null);
      entry = { count: made.indices.length, vao };
    }
    solids.set(key, entry);
    return entry;
  }

  // The shadow map, read two ways: compared (for the soft edge) and as depths (to find
  // how far the shadow falls from what casts it).
  const shadowTexture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, shadowTexture);
  gl.texStorage2D(
    gl.TEXTURE_2D,
    1,
    gl.DEPTH_COMPONENT24,
    shadowSize,
    shadowSize,
  );
  const shadowFrame = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFrame);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.DEPTH_ATTACHMENT,
    gl.TEXTURE_2D,
    shadowTexture,
    0,
  );
  const compared = gl.createSampler();
  gl.samplerParameteri(
    compared,
    gl.TEXTURE_COMPARE_MODE,
    gl.COMPARE_REF_TO_TEXTURE,
  );
  gl.samplerParameteri(compared, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  gl.samplerParameteri(compared, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.samplerParameteri(compared, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const plain = gl.createSampler();
  gl.samplerParameteri(plain, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.samplerParameteri(plain, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  for (const s of [compared, plain]) {
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // The picture of light, four samples a pixel, and the same resolved to one.
  let frame = null;
  function frameFor(width, height) {
    if (frame && frame.width === width && frame.height === height) return frame;
    if (frame) {
      gl.deleteFramebuffer(frame.many);
      gl.deleteFramebuffer(frame.one);
      gl.deleteRenderbuffer(frame.color);
      gl.deleteRenderbuffer(frame.depth);
      gl.deleteTexture(frame.light);
    }
    const color = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorageMultisample(
      gl.RENDERBUFFER,
      samples,
      gl.RGBA16F,
      width,
      height,
    );
    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorageMultisample(
      gl.RENDERBUFFER,
      samples,
      gl.DEPTH_COMPONENT32F,
      width,
      height,
    );
    const many = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, many);
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.RENDERBUFFER,
      color,
    );
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.RENDERBUFFER,
      depth,
    );
    const light = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, light);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, width, height);
    const one = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, one);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      light,
      0,
    );
    frame = { color, depth, height, light, many, one, width };
    return frame;
  }

  // What each object is drawn with: SceneRenderer's ObjectUniforms and ParticleUniforms.
  function itemsOf(objects) {
    const items = [];
    const glows = [];
    for (const object of objects) {
      const v = { ...OBJECT_DEFAULTS, ...object.values };
      if (!v.visible) continue;
      const emitter = String(object.form).toLowerCase() === "particles";
      const mesh = solid(emitter ? v.particle : object.form);
      if (!mesh) continue;
      const model = placement(object.values);
      const normal = normalMatrix(model);
      const opacity = clamp(v.opacity, 0, 1);
      if (!(opacity > 0) || !normal || !model.flat().every(Number.isFinite))
        continue;
      const color = linear(v.color);
      const strength = clamp(v.emission, 0, 1000);
      const glow = (v.emissionColor ? linear(v.emissionColor) : color).map(
        (c) => c * strength,
      );
      const item = {
        color,
        emission: glow,
        material: [
          clamp(v.metalness, 0, 1),
          clamp(v.roughness, 0, 1),
          opacity,
          clamp(v.transmission, 0, 1),
        ],
        mesh,
        model,
        normal,
        softness: clamp(v.softness, 0, 1),
      };
      if (emitter) {
        const time = Number.isFinite(v.time) ? v.time % 100000 : 0;
        item.count = Math.min(Math.max(Math.floor(v.count), 0), MOST_PARTICLES);
        item.particles = {
          look: [
            clamp(v.size, 0, 1e3),
            clamp(v.sizeRange, 0, 1),
            clamp(v.stretch, 0, 1e3),
            clamp(v.sway, 0, 1e3),
          ],
          spread: [
            clamp(v.spreadX, 0, 1e4),
            clamp(v.spreadY, 0, 1e4),
            clamp(v.spreadZ, 0, 1e4),
            0,
          ],
          timing: [time, Math.floor(v.seed) & 0xffff, 0, 0],
          velocity: [
            clamp(v.velocityX, -1e4, 1e4),
            clamp(v.velocityY, -1e4, 1e4),
            clamp(v.velocityZ, -1e4, 1e4),
            0,
          ],
        };
        if (!(item.count > 0)) continue;
      }
      item.solid =
        item.material[2] >= 0.999 &&
        item.material[3] <= 0.001 &&
        item.softness <= 0.001;
      items.push(item);
      if (!emitter && strength > 0 && glow.some((c) => c !== 0)) {
        const size = Math.max(...sizeOf(object.values)) * 0.5;
        glows.push({
          light: glow,
          place: [model[0][3], model[1][3], model[2][3]],
          size: Math.max(size, 0.01),
        });
      }
    }
    glows.sort(
      (a, b) => Math.max(...b.light) * b.size - Math.max(...a.light) * a.size,
    );
    return { glows: glows.slice(0, MOST_GLOWS), items };
  }

  // The corners of what an item can cover, in the scene: an emitter's box grown by the
  // size and sway of its copies, which are placed in the object's own space.
  function cornersOf(item) {
    const out = [];
    let reach = [0.5, 0.5, 0.5];
    if (item.particles) {
      const [size, , stretch, sway] = item.particles.look;
      const grown = size * Math.max(1, stretch);
      reach = item.particles.spread.map(
        (s, i) => s / 2 + grown + (i === 1 ? 0 : sway),
      );
    }
    for (let k = 0; k < 8; k++) {
      const local = [
        k & 1 ? reach[0] : -reach[0],
        k & 2 ? reach[1] : -reach[1],
        k & 4 ? reach[2] : -reach[2],
      ];
      out.push(apply(item.model, local).slice(0, 3));
    }
    return out;
  }

  function setSurroundings(program, inputs) {
    const around = surroundingsNamed(inputs.environment ?? "Studio");
    gl.uniform3fv(program.at("uZenith"), around.zenith);
    gl.uniform3fv(program.at("uHorizon"), around.horizon);
    gl.uniform3fv(program.at("uGround"), around.ground);
    const directions = [];
    const colors = [];
    for (let i = 0; i < 3; i++) {
      const lamp = around.lamps[i];
      if (lamp) {
        const [d, c, tight] = lamp;
        const l = Math.hypot(...d);
        directions.push(d[0] / l, d[1] / l, d[2] / l, tight);
        colors.push(...c);
      } else {
        directions.push(0, 1, 0, 1);
        colors.push(0, 0, 0);
      }
    }
    gl.uniform4fv(program.at("uLampDirection"), directions);
    gl.uniform3fv(program.at("uLampColor"), colors);
    gl.uniform1f(
      program.at("uEnvironment"),
      clamp(inputs.environmentIntensity ?? 1, 0, 1000),
    );
    gl.uniform1f(program.at("uExposure"), clamp(inputs.exposure ?? 1, 0, 1000));
  }

  function drawItem(program, item, withNormals) {
    gl.uniformMatrix4fv(program.at("uModel"), false, columns(item.model));
    if (withNormals) {
      gl.uniformMatrix3fv(program.at("uNormal"), false, item.normal);
      gl.uniform3fv(program.at("uColor"), item.color);
      gl.uniform4fv(program.at("uMaterial"), item.material);
      gl.uniform3fv(program.at("uEmission"), item.emission);
      gl.uniform1f(program.at("uSoftness"), item.softness);
      gl.uniform1i(program.at("uParticles"), item.particles ? 1 : 0);
      if (item.particles) {
        gl.uniform4fv(program.at("uSpread"), item.particles.spread);
        gl.uniform4fv(program.at("uVelocity"), item.particles.velocity);
        gl.uniform4fv(program.at("uLook"), item.particles.look);
        gl.uniform4fv(program.at("uTiming"), item.particles.timing);
      }
    }
    gl.bindVertexArray(item.mesh.vao);
    if (item.particles)
      gl.drawElementsInstanced(
        gl.TRIANGLES,
        item.mesh.count,
        gl.UNSIGNED_INT,
        0,
        item.count,
      );
    else gl.drawElements(gl.TRIANGLES, item.mesh.count, gl.UNSIGNED_INT, 0);
  }

  // An orthographic view along the light round everything that casts or takes a
  // shadow; emitters cast none, as rays do not see them.
  function drawShadows(items, toLight) {
    const casters = items.filter((i) => !i.particles);
    const points = items.flatMap(cornersOf);
    if (!casters.length || !points.length) return null;
    const back = toLight.map((v) => -v);
    const helper = Math.abs(back[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
    const cross = (a, b) => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const unit = (a) => a.map((x) => x / Math.hypot(...a));
    const right = unit(cross(back, helper));
    const up = cross(right, back);
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (const p of points) {
      const q = [dot(p, right), dot(p, up), dot(p, toLight)];
      for (let i = 0; i < 3; i++) {
        low[i] = Math.min(low[i], q[i]);
        high[i] = Math.max(high[i], q[i]);
      }
    }
    const pad = 0.05;
    const width = Math.max(high[0] - low[0], high[1] - low[1]) + 2 * pad;
    const cx = (low[0] + high[0]) / 2;
    const cy = (low[1] + high[1]) / 2;
    const near = low[2] - pad;
    const far = high[2] + pad;
    const depth = far - near;
    // Light space: x, y across the map from -1 to 1, z from the top (-1) down to 1.
    const matrix = [
      [...right.map((r) => (2 * r) / width), (-2 * cx) / width],
      [...up.map((u) => (2 * u) / width), (-2 * cy) / width],
      [
        ...toLight.map((t) => (-2 * t) / depth),
        (2 * high[2] + 2 * pad) / depth - 1,
      ],
      [0, 0, 0, 1],
    ];
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFrame);
    gl.viewport(0, 0, shadowSize, shadowSize);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 2);
    choose(shadow.program);
    gl.uniformMatrix4fv(shadow.at("uLightMatrix"), false, columns(matrix));
    for (const item of casters) drawItem(shadow, item, false);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    return { depth, matrix, texel: 1 / shadowSize, width };
  }

  return {
    /**
     * Draws the visible scene views over `screenFill` (a stored color): each over its
     * layer's fill, in the screen's order. `width` and `height` are the canvas's pixels.
     */
    draw(views, screenFill, width, height) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      const fill = screenFill ?? { alpha: 1, blue: 0, green: 0, red: 0 };
      gl.clearColor(fill.red, fill.green, fill.blue, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      let drawn = 0;
      for (const sceneView of views) {
        if (!sceneView.visible) continue;
        drawn += this.drawView(sceneView, width, height);
      }
      return drawn;
    },

    drawView(sceneView, width, height) {
      const inputs = sceneView.inputs;
      const { glows, items } = itemsOf(sceneView.objects);
      const aspect = width / Math.max(height, 1);
      const seeing = view(inputs);
      // Tango's projection gives depth from 0 to 1 (Metal); WebGL wants -1 to 1. Its near
      // plane sits 0.05 from the camera and its far one 2000 away; depth here is spread
      // over just what the scene holds instead, which moves nothing across the picture.
      const lens = projection(inputs, aspect);
      let nearest = Infinity;
      let furthest = -Infinity;
      for (const item of items) {
        for (const p of cornersOf(item)) {
          const z = -apply(seeing, p)[2];
          nearest = Math.min(nearest, z);
          furthest = Math.max(furthest, z);
        }
      }
      const near = Number.isFinite(nearest)
        ? Math.max(0.05, nearest - 0.5)
        : 0.05;
      const far = Number.isFinite(furthest)
        ? Math.max(near + 1, furthest + 0.5)
        : 2000;
      lens[2] = [
        0,
        0,
        -(far + near) / (far - near),
        (-2 * far * near) / (far - near),
      ];
      const viewProjection = multiply(lens, seeing);
      const eye = cameraPosition(inputs);
      const toLight = direction(inputs.lightYaw ?? 35, inputs.lightPitch ?? 50);

      const shadows = inputs.rayTracing ? drawShadows(items, toLight) : null;

      const target = frameFor(width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.many);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clearDepth(1);
      gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);

      if (inputs.backdrop) {
        gl.disable(gl.DEPTH_TEST);
        choose(backdrop.program);
        setSurroundings(backdrop, inputs);
        gl.uniformMatrix4fv(
          backdrop.at("uInverse"),
          false,
          columns(inverse(multiply(projection(inputs, aspect), seeing))),
        );
        gl.uniform3fv(backdrop.at("uCamera"), eye);
        gl.bindVertexArray(empty);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      choose(scene.program);
      setSurroundings(scene, inputs);
      gl.uniformMatrix4fv(
        scene.at("uViewProjection"),
        false,
        columns(viewProjection),
      );
      gl.uniform3fv(scene.at("uCamera"), eye);
      gl.uniform3fv(scene.at("uToLight"), toLight);
      const tint = linear(inputs.lightColor ?? { blue: 1, green: 1, red: 1 });
      const strength = clamp(inputs.lightIntensity ?? 3, 0, 1000);
      gl.uniform3fv(
        scene.at("uLightColor"),
        tint.map((c) => c * strength),
      );
      const places = new Float32Array(16);
      const lights = new Float32Array(12);
      glows.forEach((g, i) => {
        places.set([...g.place, g.size], i * 4);
        lights.set(g.light, i * 3);
      });
      gl.uniform4fv(scene.at("uGlowPlace"), places);
      gl.uniform3fv(scene.at("uGlowColor"), lights);
      gl.uniform1i(scene.at("uGlowCount"), glows.length);
      gl.uniform1i(scene.at("uShadows"), shadows ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, shadowTexture);
      gl.bindSampler(0, compared);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, shadowTexture);
      gl.bindSampler(1, plain);
      gl.uniform1i(scene.at("uShadowMap"), 0);
      gl.uniform1i(scene.at("uShadowDepth"), 1);
      if (shadows) {
        gl.uniformMatrix4fv(
          scene.at("uLightMatrix"),
          false,
          columns(shadows.matrix),
        );
        gl.uniform4f(
          scene.at("uShadowInfo"),
          shadows.texel,
          shadows.depth,
          shadows.width,
          shadows.width * shadows.texel * 1.5,
        );
      }

      // Solid things first, the nearest first; then clear and soft ones over them, the
      // furthest first, testing depth but not writing it.
      const away = (item) =>
        Math.hypot(
          item.model[0][3] - eye[0],
          item.model[1][3] - eye[1],
          item.model[2][3] - eye[2],
        );
      const solidItems = items
        .filter((i) => i.solid)
        .sort((a, b) => away(a) - away(b));
      const clearItems = items
        .filter((i) => !i.solid)
        .sort((a, b) => away(b) - away(a));
      for (const item of solidItems) drawItem(scene, item, true);
      if (clearItems.length) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        for (const item of clearItems) drawItem(scene, item, true);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
      gl.bindSampler(0, null);
      gl.bindSampler(1, null);

      // Resolved to one sample a pixel, then toned and laid over the layer's fill.
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.many);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target.one);
      gl.blitFramebuffer(
        0,
        0,
        width,
        height,
        0,
        0,
        width,
        height,
        gl.COLOR_BUFFER_BIT,
        gl.NEAREST,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      choose(post.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, target.light);
      gl.uniform1i(post.at("uLight"), 0);
      const layerFill = sceneView.fill ?? {
        alpha: 0,
        blue: 0,
        green: 0,
        red: 0,
      };
      gl.uniform4f(
        post.at("uFill"),
        layerFill.red,
        layerFill.green,
        layerFill.blue,
        layerFill.alpha ?? 1,
      );
      gl.bindVertexArray(empty);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
      return items.length;
    },
  };
}
