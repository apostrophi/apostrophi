// Paints the drawing commands Tango's canvas records (see test/fixtures/tango-canvas.js)
// onto an HTML canvas, so the browser preview shows what the Monument view asked for,
// step for step.

export function rasterize(ctx, ops) {
  const paint = (spec) => {
    // A gradient arrives as an object with stops; a plain color as #RRGGBB(AA) text.
    if (spec.stops === undefined) return hex(spec);
    const g =
      spec.kind === "radial"
        ? ctx.createRadialGradient(
            spec.x0,
            spec.y0,
            spec.r0,
            spec.x1,
            spec.y1,
            spec.r1,
          )
        : ctx.createLinearGradient(spec.x0, spec.y0, spec.x1, spec.y1);
    for (const [at, color] of spec.stops) g.addColorStop(at, hex(color));
    return g;
  };
  const shadow = (s) => {
    ctx.shadowColor = s ? hex(s[0]) : "transparent";
    ctx.shadowBlur = s ? s[1] : 0;
    ctx.shadowOffsetX = s ? s[2] : 0;
    ctx.shadowOffsetY = s ? s[3] : 0;
  };
  const stroke = (op, at) => {
    ctx.strokeStyle = paint(op[at]);
    ctx.globalAlpha = op[at + 1];
    shadow(op[at + 2]);
    ctx.lineWidth = op[at + 3];
    ctx.lineCap = op[at + 4];
    ctx.lineJoin = op[at + 5];
    ctx.setLineDash(op[at + 6] || []);
  };
  for (const op of ops) {
    switch (op[0]) {
      case "sv":
        ctx.save();
        break;
      case "rs":
        ctx.restore();
        break;
      case "tr":
        ctx.translate(op[1], op[2]);
        break;
      case "sc":
        ctx.scale(op[1], op[2]);
        break;
      case "ro":
        ctx.rotate(op[1]);
        break;
      case "b":
        ctx.beginPath();
        break;
      case "m":
        ctx.moveTo(op[1], op[2]);
        break;
      case "l":
        ctx.lineTo(op[1], op[2]);
        break;
      case "q":
        ctx.quadraticCurveTo(op[1], op[2], op[3], op[4]);
        break;
      case "c":
        ctx.bezierCurveTo(op[1], op[2], op[3], op[4], op[5], op[6]);
        break;
      case "a":
        ctx.arc(op[1], op[2], op[3], op[4], op[5], !!op[6]);
        break;
      case "r":
        ctx.rect(op[1], op[2], op[3], op[4]);
        break;
      case "rr":
        ctx.roundRect(op[1], op[2], op[3], op[4], op[5]);
        break;
      case "e":
        ctx.ellipse(
          op[1],
          op[2],
          Math.abs(op[3]),
          Math.abs(op[4]),
          0,
          0,
          Math.PI * 2,
        );
        break;
      case "z":
        ctx.closePath();
        break;
      case "C":
        ctx.clip();
        break;
      case "F":
        ctx.fillStyle = paint(op[1]);
        ctx.globalAlpha = op[2];
        shadow(op[3]);
        ctx.fill();
        break;
      case "S":
        stroke(op, 1);
        ctx.stroke();
        break;
      case "fr":
        ctx.fillStyle = paint(op[5]);
        ctx.globalAlpha = op[6];
        shadow(op[7]);
        ctx.fillRect(op[1], op[2], op[3], op[4]);
        break;
      case "sr":
        stroke(op, 5);
        ctx.strokeRect(op[1], op[2], op[3], op[4]);
        break;
      case "cr":
        ctx.clearRect(op[1], op[2], op[3], op[4]);
        break;
      case "t":
        ctx.fillStyle = paint(op[4]);
        ctx.globalAlpha = op[5];
        shadow(op[6]);
        ctx.font = `${op[8]} ${op[7]}px system-ui`;
        ctx.textAlign = op[9];
        ctx.textBaseline = op[10];
        ctx.fillText(op[1], op[2], op[3]);
        break;
      default:
        break;
    }
  }
  ctx.globalAlpha = 1;
  shadow(null);
}

// Tango writes colors as #RRGGBB or #RRGGBBAA.
function hex(text) {
  if (text.length !== 9) return text;
  const a = Number.parseInt(text.slice(7, 9), 16) / 255;
  const r = Number.parseInt(text.slice(1, 3), 16);
  const g = Number.parseInt(text.slice(3, 5), 16);
  const b = Number.parseInt(text.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${a})`;
}
