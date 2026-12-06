// Tango's canvas for drawn views (DrawScript.canvasPrelude in
// Sources/PaperEngine/Drawing.swift of https://github.com/heyadam/tango), copied so the
// tests draw through the same recorder a Monument view draws through in Tango.
//
// MIT License, Copyright (c) 2026 Adam Presson. Swift's string interpolations are
// written out with Drawing's values: limit 20000, longestText 2000, mostText 100000.

(() => {
  var stringify = JSON.stringify;
  var hasOwn = Object.prototype.hasOwnProperty;
  var create = Object.create;
  var isArray = Array.isArray;
  var pushArr = Array.prototype.push;
  var popArr = Array.prototype.pop;
  var sliceArr = Array.prototype.slice;
  var mapArr = Array.prototype.map;
  var measure = __measure;
  delete globalThis.__measure;
  var ops = [],
    limit = 20000,
    letters = 0;
  var defineProp = Object.defineProperty;
  // An own toJSON, defined rather than assigned, so one the script put on
  // Array.prototype (or a setter for it there) is never consulted when it is written out.
  function plainArray(items) {
    defineProp(items, "toJSON", { value: undefined });
    return items;
  }
  function push(op) {
    if (ops.length < limit) {
      plainArray(op);
      pushArr.call(ops, op);
    }
  }
  function num(value) {
    value = Number(value);
    return Number.isFinite(value) ? value : 0;
  }
  var named = {
    black: "#000000",
    white: "#FFFFFF",
    red: "#FF3B30",
    green: "#34C759",
    blue: "#007AFF",
    yellow: "#FFCC00",
    orange: "#FF9500",
    purple: "#AF52DE",
    pink: "#FF2D55",
    gray: "#8E8E93",
    grey: "#8E8E93",
    clear: "#00000000",
    transparent: "#00000000",
  };
  function two(value) {
    value = Math.max(0, Math.min(255, Math.round(num(value))));
    return (value < 16 ? "0" : "") + value.toString(16);
  }
  function paint(value) {
    if (value && typeof value === "object") {
      if (value.__spec) return value.__spec;
      return typeof value.hex === "string" ? value.hex : "#000000";
    }
    var text = String(value).trim().toLowerCase();
    if (hasOwn.call(named, text)) return named[text];
    if (text.charAt(0) === "#") {
      var digits = text.slice(1);
      if (digits.length === 3 || digits.length === 4)
        digits = digits
          .split("")
          .map((c) => c + c)
          .join("");
      return `#${digits}`;
    }
    var match = /^rgba?\(([^)]*)\)$/.exec(text);
    if (match) {
      var parts = match[1]
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map(Number);
      var alpha = parts.length > 3 ? num(parts[3]) : 1;
      return (
        "#" +
        two(parts[0]) +
        two(parts[1]) +
        two(parts[2]) +
        (alpha < 1 ? two(alpha * 255) : "")
      );
    }
    return "#000000";
  }
  function Gradient(spec) {
    this.__spec = spec;
  }
  Gradient.prototype.addColorStop = function (at, color) {
    var stop = paint(color);
    if (typeof stop === "string" && this.__spec.stops.length < 32) {
      pushArr.call(this.__spec.stops, plainArray([num(at), stop]));
    }
  };
  function fresh() {
    return {
      fillStyle: "#000000",
      strokeStyle: "#000000",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      globalAlpha: 1,
      font: "13px sans-serif",
      textAlign: "left",
      textBaseline: "alphabetic",
      shadowColor: "#00000000",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      dash: plainArray([]),
    };
  }
  var keys = Object.keys(fresh());
  function fontOf(canvas) {
    var text = String(canvas.font);
    var size = /(\d+(\.\d+)?)\s*px/.exec(text),
      weight = /\b(bold|[1-9]00)\b/.exec(text);
    return [
      size ? num(size[1]) : 13,
      weight ? (weight[1] === "bold" ? 700 : num(weight[1])) : 400,
    ];
  }
  function shadowOf(canvas) {
    var color = paint(canvas.shadowColor);
    return typeof color === "string"
      ? plainArray([
          color,
          num(canvas.shadowBlur),
          num(canvas.shadowOffsetX),
          num(canvas.shadowOffsetY),
        ])
      : null;
  }
  function Canvas(width, height) {
    var start = fresh();
    for (var i = 0; i < keys.length; i++) this[keys[i]] = start[keys[i]];
    this.width = width;
    this.height = height;
    this.__stack = [];
  }
  var p = Canvas.prototype;
  p.save = function () {
    var kept = {};
    for (var i = 0; i < keys.length; i++) kept[keys[i]] = this[keys[i]];
    kept.dash = plainArray(sliceArr.call(this.dash));
    if (this.__stack.length < 64) {
      pushArr.call(this.__stack, kept);
      push(["sv"]);
    }
  };
  p.restore = function () {
    var kept = popArr.call(this.__stack);
    if (!kept) return;
    for (var i = 0; i < keys.length; i++) this[keys[i]] = kept[keys[i]];
    push(["rs"]);
  };
  p.translate = (x, y) => {
    push(["tr", num(x), num(y)]);
  };
  p.scale = (x, y) => {
    push(["sc", num(x), num(y === undefined ? x : y)]);
  };
  p.rotate = (angle) => {
    push(["ro", num(angle)]);
  };
  p.beginPath = () => {
    push(["b"]);
  };
  p.moveTo = (x, y) => {
    push(["m", num(x), num(y)]);
  };
  p.lineTo = (x, y) => {
    push(["l", num(x), num(y)]);
  };
  p.quadraticCurveTo = (cx, cy, x, y) => {
    push(["q", num(cx), num(cy), num(x), num(y)]);
  };
  p.bezierCurveTo = (ax, ay, bx, by, x, y) => {
    push(["c", num(ax), num(ay), num(bx), num(by), num(x), num(y)]);
  };
  p.arc = (x, y, radius, start, end, counterclockwise) => {
    push([
      "a",
      num(x),
      num(y),
      num(radius),
      num(start),
      num(end),
      counterclockwise ? 1 : 0,
    ]);
  };
  p.rect = (x, y, w, h) => {
    push(["r", num(x), num(y), num(w), num(h)]);
  };
  p.roundRect = (x, y, w, h, radius) => {
    push(["rr", num(x), num(y), num(w), num(h), num(radius)]);
  };
  p.ellipse = (x, y, rx, ry) => {
    push(["e", num(x), num(y), num(rx), num(ry)]);
  };
  p.closePath = () => {
    push(["z"]);
  };
  p.setLineDash = function (dash) {
    this.dash = plainArray(
      isArray(dash) ? mapArr.call(sliceArr.call(dash, 0, 16), num) : [],
    );
  };
  p.fill = function () {
    push(["F", paint(this.fillStyle), num(this.globalAlpha), shadowOf(this)]);
  };
  p.stroke = function () {
    push([
      "S",
      paint(this.strokeStyle),
      num(this.globalAlpha),
      shadowOf(this),
      num(this.lineWidth),
      String(this.lineCap),
      String(this.lineJoin),
      plainArray(sliceArr.call(this.dash)),
    ]);
  };
  p.clip = () => {
    push(["C"]);
  };
  p.fillRect = function (x, y, w, h) {
    push([
      "fr",
      num(x),
      num(y),
      num(w),
      num(h),
      paint(this.fillStyle),
      num(this.globalAlpha),
      shadowOf(this),
    ]);
  };
  p.strokeRect = function (x, y, w, h) {
    push([
      "sr",
      num(x),
      num(y),
      num(w),
      num(h),
      paint(this.strokeStyle),
      num(this.globalAlpha),
      shadowOf(this),
      num(this.lineWidth),
      String(this.lineCap),
      String(this.lineJoin),
      plainArray(sliceArr.call(this.dash)),
    ]);
  };
  p.clearRect = (x, y, w, h) => {
    push(["cr", num(x), num(y), num(w), num(h)]);
  };
  p.fillText = function (text, x, y) {
    var font = fontOf(this);
    // One piece of text is kept to a length that can be drawn, and a drawing to an
    // amount of text that can be.
    text = String(text).slice(0, 2000);
    if (letters + text.length > 100000) return;
    letters += text.length;
    push([
      "t",
      text,
      num(x),
      num(y),
      paint(this.fillStyle),
      num(this.globalAlpha),
      shadowOf(this),
      font[0],
      font[1],
      String(this.textAlign),
      String(this.textBaseline),
    ]);
  };
  p.measureText = function (text) {
    var font = fontOf(this);
    return { width: measure(String(text).slice(0, 2000), font[0], font[1]) };
  };
  p.drawImage = function (name, x, y, w, h) {
    push([
      "i",
      String(name),
      num(x),
      num(y),
      num(w),
      num(h),
      num(this.globalAlpha),
    ]);
  };
  p.createLinearGradient = (x0, y0, x1, y1) => {
    var spec = create(null);
    spec.kind = "linear";
    spec.x0 = num(x0);
    spec.y0 = num(y0);
    spec.x1 = num(x1);
    spec.y1 = num(y1);
    spec.stops = plainArray([]);
    return new Gradient(spec);
  };
  p.createRadialGradient = (x0, y0, r0, x1, y1, r1) => {
    var spec = create(null);
    spec.kind = "radial";
    spec.x0 = num(x0);
    spec.y0 = num(y0);
    spec.r0 = num(r0);
    spec.x1 = num(x1);
    spec.y1 = num(y1);
    spec.r1 = num(r1);
    spec.stops = plainArray([]);
    return new Gradient(spec);
  };
  return [
    (width, height) => {
      ops = [];
      letters = 0;
      return new Canvas(width, height);
    },
    () => {
      plainArray(ops);
      var taken = stringify(ops);
      ops = [];
      return taken;
    },
  ];
})();
