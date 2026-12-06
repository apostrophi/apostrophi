// The marble simulation: mechanisms easing to their stops, and the marble rolling,
// dropping, passing through portals and crossing optical joins. A faithful port of the
// original web build's simulation; nothing here knows about the screen.

var INV_SQRT2 = 1 / Math.SQRT2;
var INV_SQRT3 = 1 / Math.sqrt(3);
var INV_SQRT6 = 1 / Math.sqrt(6);

var JOIN_DISTANCE = 0.08; // ends this close in 3D are joined
var OPTICAL_SCREEN = 0.05; // ends this close on screen (in world units) look joined
var OPTICAL_MIN_GAP = 2.6; // ...but only when they are this far apart in 3D
var DROP_ALIGN = 0.12;
var DROP_MIN = 0.6;
var DROP_MAX = 3.8;

// Isometric coordinates of a world point: u to the right, v up, depth toward the eye.
function iso(p) {
  return {
    u: (p[0] - p[2]) * INV_SQRT2,
    v: (2 * p[1] - p[0] - p[2]) * INV_SQRT6,
    depth: (p[0] + p[1] + p[2]) * INV_SQRT3,
  };
}

function screenGap(a, b) {
  const p = iso(a);
  const q = iso(b);
  return Math.hypot(p.u - q.u, p.v - q.v);
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function lerp3(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function rotateAround(p, pivot, axis, radians) {
  const x = p[0] - pivot[0];
  const y = p[1] - pivot[1];
  const z = p[2] - pivot[2];
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  let nx = x;
  let ny = y;
  let nz = z;
  if (axis === "y") {
    nx = x * c + z * s;
    nz = -x * s + z * c;
  } else if (axis === "x") {
    ny = y * c - z * s;
    nz = y * s + z * c;
  } else if (axis === "z") {
    nx = x * c - y * s;
    ny = x * s + y * c;
  }
  return [nx + pivot[0], ny + pivot[1], nz + pivot[2]];
}

// Where a point fixed to a mechanism is when the mechanism is at `value`.
function moveWithMechanism(p, mech, value) {
  if (!mech) return [p[0], p[1], p[2]];
  if (mech.kind === "rotator")
    return rotateAround(
      p,
      mech.pivot,
      mech.axis || "y",
      (value * Math.PI) / 180,
    );
  if (mech.kind === "slider") {
    const a = mech.axisVec || [0, 1, 0];
    return [p[0] + a[0] * value, p[1] + a[1] * value, p[2] + a[2] * value];
  }
  return [p[0], p[1], p[2]];
}

function pointAlong(points, t) {
  if (points.length <= 1) return points[0].slice();
  if (points.length === 2) return lerp3(points[0], points[1], t);
  const first = distance(points[0], points[1]);
  const second = distance(points[1], points[2]);
  const along = t * Math.max(1e-5, first + second);
  if (along <= first)
    return lerp3(points[0], points[1], along / Math.max(1e-5, first));
  return lerp3(points[1], points[2], (along - first) / Math.max(1e-5, second));
}

function pathLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++)
    total += distance(points[i - 1], points[i]);
  return Math.max(0.05, total);
}

function Simulation(chapter) {
  this.chapter = null;
  this.mechState = {};
  this.events = [];
  this.loadChapter(chapter);
}

Simulation.prototype.loadChapter = function (chapter) {
  this.chapter = chapter;
  this.events = [];
  this.mechState = {};
  for (let i = 0; i < chapter.mechanisms.length; i++) {
    const m = chapter.mechanisms[i];
    const v = m.stops[m.initialStep];
    this.mechState[m.id] = { step: m.initialStep, value: v, targetValue: v };
  }
  this.resetMarble();
};

Simulation.prototype.resetMarble = function () {
  this.marble = {
    status: "idle",
    pos: this.chapter.emitter.slice(),
    segId: null,
    t: 0,
    speed: 1.85,
    spinAngle: 0,
    elapsed: 0,
    fallFrom: null,
    fallTo: null,
    fallTargetSegId: null,
    fallTime: 0,
    fallDur: 0.42,
    fallWheelSegId: null,
    portalFrom: null,
    portalTo: null,
    portalTargetSegId: null,
    portalTime: 0,
    portalDur: 0.34,
    visitedSegs: [],
    opticalCrossings: 0,
    chimesTriggered: {},
    failReason: null,
  };
  this.wheelSpins = {};
  const wheels = this.chapter.paddlewheels || [];
  for (let i = 0; i < wheels.length; i++)
    this.wheelSpins[wheels[i].segId] = { angle: 0, omega: 0 };
  // Spans the chimes raise drop back each run.
  for (let j = 0; j < this.chapter.mechanisms.length; j++) {
    const m = this.chapter.mechanisms[j];
    if (!m.autoOnly) continue;
    const state = this.mechState[m.id];
    state.step = m.initialStep;
    state.targetValue = m.stops[m.initialStep];
    state.value = state.targetValue;
  }
};

Simulation.prototype.getMechanism = function (id) {
  const list = this.chapter.mechanisms;
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
};

Simulation.prototype.getSegment = function (id) {
  const list = this.chapter.segments;
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
};

Simulation.prototype.getMechValue = function (id) {
  const s = this.mechState[id];
  return s ? s.value : 0;
};

Simulation.prototype.getMechStep = function (id) {
  const s = this.mechState[id];
  return s ? s.step : 0;
};

Simulation.prototype.setMechanismStep = function (id, step, instant) {
  const m = this.getMechanism(id);
  if (!m) return false;
  const n = m.stops.length;
  const wrapped = ((step % n) + n) % n;
  const state = this.mechState[id];
  const changed = state.step !== wrapped;
  state.step = wrapped;
  state.targetValue = m.stops[wrapped];
  if (instant) state.value = state.targetValue;
  if (changed)
    this.events.push({
      type: "mech_snap",
      mechId: id,
      step: wrapped,
      auto: !!m.autoOnly,
    });
  return changed;
};

Simulation.prototype.setMechanismContinuous = function (id, value) {
  const m = this.getMechanism(id);
  if (!m || m.autoOnly) return;
  const state = this.mechState[id];
  const lo = Math.min.apply(null, m.stops);
  const hi = Math.max.apply(null, m.stops);
  state.value = Math.max(lo, Math.min(hi, value));
  state.targetValue = state.value;
};

Simulation.prototype.snapMechanismToNearest = function (id) {
  const m = this.getMechanism(id);
  if (!m || m.autoOnly) return -1;
  const state = this.mechState[id];
  let best = 0;
  let bestGap = Infinity;
  for (let i = 0; i < m.stops.length; i++) {
    const gap = Math.abs(state.value - m.stops[i]);
    if (gap < bestGap) {
      bestGap = gap;
      best = i;
    }
  }
  state.step = best;
  state.targetValue = m.stops[best];
  this.events.push({ type: "mech_snap", mechId: id, step: best, auto: false });
  return best;
};

Simulation.prototype.cycleMechanism = function (id) {
  const m = this.getMechanism(id);
  if (!m || m.autoOnly) return -1;
  const next = (this.getMechStep(id) + 1) % m.stops.length;
  this.setMechanismStep(id, next, false);
  return next;
};

Simulation.prototype.solveAll = function (instant) {
  for (let i = 0; i < this.chapter.mechanisms.length; i++) {
    const m = this.chapter.mechanisms[i];
    if (!m.autoOnly)
      this.setMechanismStep(m.id, m.solvedStep, instant !== false);
  }
};

Simulation.prototype.isUserSolved = function () {
  return this.chapter.mechanisms.every(
    (m) => m.autoOnly || this.getMechStep(m.id) === m.solvedStep,
  );
};

Simulation.prototype.getNextHintMechanism = function () {
  const list = this.chapter.mechanisms;
  for (let i = 0; i < list.length; i++) {
    if (
      !list[i].autoOnly &&
      this.getMechStep(list[i].id) !== list[i].solvedStep
    )
      return list[i];
  }
  return null;
};

Simulation.prototype.getSegmentWorldPoints = function (seg) {
  const mech = seg.mechId ? this.getMechanism(seg.mechId) : null;
  const value = seg.mechId ? this.getMechValue(seg.mechId) : 0;
  return seg.points.map((p) => moveWithMechanism(p, mech, value));
};

Simulation.prototype.computeConnections = function () {
  const all = this.chapter.segments.map((seg) => ({
    seg: seg,
    pts: this.getSegmentWorldPoints(seg),
  }));
  const joinedFrom = {};
  const joinedTo = {};
  let i;
  let j;
  for (i = 0; i < all.length; i++) {
    const end = all[i].pts[all[i].pts.length - 1];
    for (j = 0; j < all.length; j++) {
      if (i !== j && distance(end, all[j].pts[0]) <= JOIN_DISTANCE) {
        joinedFrom[all[i].seg.id] = true;
        joinedTo[all[j].seg.id] = true;
      }
    }
  }
  const out = [];
  for (i = 0; i < all.length; i++) {
    const a = all[i];
    const from = a.pts[a.pts.length - 1];
    if (a.seg.portalOut) {
      let exit = null;
      for (j = 0; j < all.length; j++)
        if (all[j].seg.id === a.seg.portalOut) exit = all[j];
      if (exit) {
        out.push({
          fromId: a.seg.id,
          toId: exit.seg.id,
          kind: "portal",
          fromPos: from,
          toPos: exit.pts[0],
          screenErr: 0,
        });
        continue;
      }
    }
    for (j = 0; j < all.length; j++) {
      if (i === j) continue;
      const b = all[j];
      const to = b.pts[0];
      const gap = distance(from, to);
      if (gap <= JOIN_DISTANCE) {
        out.push({
          fromId: a.seg.id,
          toId: b.seg.id,
          kind: "direct",
          fromPos: from,
          toPos: to,
          screenErr: screenGap(from, to),
        });
        continue;
      }
      if (a.seg.allowDrop && b.seg.acceptDrop) {
        const dx = Math.abs(from[0] - to[0]);
        const dz = Math.abs(from[2] - to[2]);
        const dy = from[1] - to[1];
        if (
          dx <= DROP_ALIGN &&
          dz <= DROP_ALIGN &&
          dy >= DROP_MIN &&
          dy <= DROP_MAX
        ) {
          out.push({
            fromId: a.seg.id,
            toId: b.seg.id,
            kind: "drop",
            fromPos: from,
            toPos: to,
            screenErr: 0,
          });
          continue;
        }
      }
      const err = screenGap(from, to);
      if (
        gap >= OPTICAL_MIN_GAP &&
        err <= OPTICAL_SCREEN &&
        !joinedFrom[a.seg.id] &&
        !joinedTo[b.seg.id] &&
        !a.seg.allowDrop &&
        !a.seg.isGoal &&
        !b.seg.acceptDrop &&
        !b.seg.portalEntry
      ) {
        out.push({
          fromId: a.seg.id,
          toId: b.seg.id,
          kind: "optical",
          fromPos: from,
          toPos: to,
          screenErr: err,
        });
      }
    }
  }
  return out;
};

Simulation.prototype.getOpticalConnections = function () {
  return this.computeConnections().filter((c) => c.kind === "optical");
};

Simulation.prototype.releaseMarble = function () {
  this.resetMarble();
  const first = this.chapter.segments[0];
  const pts = this.getSegmentWorldPoints(first);
  const m = this.marble;
  m.status = "dropping_in";
  m.fallFrom = this.chapter.emitter.slice();
  m.fallTo = pts[0].slice();
  m.fallTargetSegId = first.id;
  m.fallTime = 0;
  m.fallDur = 0.34;
  this.events.push({ type: "drop_start", pos: this.chapter.emitter.slice() });
};

Simulation.prototype.isRunning = function () {
  const s = this.marble.status;
  return s !== "idle" && s !== "won" && s !== "stalled";
};

Simulation.prototype.drainEvents = function () {
  const e = this.events;
  this.events = [];
  return e;
};

Simulation.prototype.enterSegment = function (id) {
  const m = this.marble;
  m.segId = id;
  m.t = 0;
  if (m.visitedSegs.indexOf(id) < 0) m.visitedSegs.push(id);
};

Simulation.prototype.step = function (rawDt) {
  const dt = Math.min(rawDt, 0.05);
  let i;
  for (i = 0; i < this.chapter.mechanisms.length; i++) {
    const mech = this.chapter.mechanisms[i];
    const state = this.mechState[mech.id];
    const gap = state.targetValue - state.value;
    const rotator = mech.kind === "rotator";
    if (Math.abs(gap) < (rotator ? 0.15 : 0.002))
      state.value = state.targetValue;
    else state.value += gap * Math.min(1, dt * (rotator ? 13 : 11));
  }
  for (const key in this.wheelSpins) {
    const w = this.wheelSpins[key];
    w.angle += w.omega * dt;
    w.omega *= Math.exp(-1.9 * dt);
    if (Math.abs(w.omega) < 0.02) w.omega = 0;
  }

  const m = this.marble;
  if (!this.isRunning()) return;
  m.elapsed += dt;

  if (m.status === "dropping_in" || m.status === "falling") {
    m.fallTime += dt;
    const f = Math.min(1, m.fallTime / m.fallDur);
    const g = f * f;
    m.pos = [
      m.fallFrom[0] + (m.fallTo[0] - m.fallFrom[0]) * f,
      m.fallFrom[1] + (m.fallTo[1] - m.fallFrom[1]) * g,
      m.fallFrom[2] + (m.fallTo[2] - m.fallFrom[2]) * f,
    ];
    m.spinAngle += dt * 7;
    if (m.fallWheelSegId && f >= 0.45) {
      const wheel = this.wheelSpins[m.fallWheelSegId];
      if (wheel && Math.abs(wheel.omega) < 1) {
        wheel.omega = 13.5;
        this.events.push({
          type: "paddlewheel",
          segId: m.fallWheelSegId,
          pos: m.pos.slice(),
        });
      }
      m.fallWheelSegId = null;
    }
    if (f >= 1) {
      m.status = "rolling";
      this.enterSegment(m.fallTargetSegId);
      m.speed = 2.05;
      this.events.push({ type: "land", segId: m.segId, pos: m.pos.slice() });
    }
    return;
  }

  if (m.status === "portal") {
    m.portalTime += dt;
    const p = Math.min(1, m.portalTime / m.portalDur);
    m.pos = p < 0.5 ? m.portalFrom.slice() : m.portalTo.slice();
    if (p >= 1) {
      m.status = "rolling";
      this.enterSegment(m.portalTargetSegId);
      m.speed = 2;
      this.events.push({
        type: "portal_exit",
        segId: m.segId,
        pos: m.pos.slice(),
      });
    }
    return;
  }

  if (m.status !== "rolling") return;
  const seg = this.getSegment(m.segId);
  const pts = this.getSegmentWorldPoints(seg);
  const length = pathLength(pts);
  const before = m.t;
  m.t += (m.speed * dt) / length;
  m.spinAngle += m.speed * dt * 4.5;

  if (
    seg.chime &&
    !m.chimesTriggered[seg.id] &&
    before <= seg.chime.t &&
    m.t >= seg.chime.t
  ) {
    m.chimesTriggered[seg.id] = true;
    this.events.push({
      type: "chime",
      segId: seg.id,
      note: seg.chime.note,
      pos: pointAlong(pts, seg.chime.t),
    });
    const triggers = seg.chime.triggers || [];
    for (i = 0; i < triggers.length; i++)
      this.setMechanismStep(triggers[i].mechId, triggers[i].targetStep, false);
  }

  if (m.t < 1) {
    m.pos = pointAlong(pts, m.t);
    return;
  }
  m.pos = pts[pts.length - 1].slice();

  if (seg.isGoal) {
    m.status = "won";
    m.t = 1;
    this.events.push({
      type: "victory",
      chapterId: this.chapter.id,
      pos: m.pos.slice(),
    });
    return;
  }

  const options = this.computeConnections().filter((c) => c.fromId === seg.id);
  const pick = (kind) => {
    for (let k = 0; k < options.length; k++)
      if (options[k].kind === kind) return options[k];
    return null;
  };
  const next =
    pick("direct") || pick("optical") || pick("portal") || pick("drop");
  if (!next) {
    m.status = "stalled";
    m.failReason = `Path broken after ${seg.id}`;
    this.events.push({ type: "stalled", segId: seg.id, pos: m.pos.slice() });
    return;
  }
  if (next.kind === "direct" || next.kind === "optical") {
    this.enterSegment(next.toId);
    m.pos = next.toPos.slice();
    if (next.kind === "optical") {
      m.opticalCrossings += 1;
      this.events.push({
        type: "optical_cross",
        fromId: next.fromId,
        toId: next.toId,
        pos: next.toPos.slice(),
      });
    }
    return;
  }
  if (next.kind === "portal") {
    m.status = "portal";
    m.portalFrom = next.fromPos.slice();
    m.portalTo = next.toPos.slice();
    m.portalTargetSegId = next.toId;
    m.portalTime = 0;
    this.events.push({
      type: "portal_enter",
      fromId: next.fromId,
      pos: next.fromPos.slice(),
    });
    return;
  }
  // A drop: fall from the lip onto the segment below, turning its wheel on the way.
  const height = Math.max(0.8, next.fromPos[1] - next.toPos[1]);
  m.status = "falling";
  m.fallFrom = next.fromPos.slice();
  m.fallTo = next.toPos.slice();
  m.fallTargetSegId = next.toId;
  m.fallTime = 0;
  m.fallDur = Math.sqrt((2 * height) / 9.5);
  m.fallWheelSegId = this.wheelSpins[next.toId] ? next.toId : null;
  this.events.push({
    type: "drop_lip",
    fromId: next.fromId,
    pos: next.fromPos.slice(),
  });
};
