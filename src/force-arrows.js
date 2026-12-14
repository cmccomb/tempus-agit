(function (root) {
  "use strict";

  const headSpread = 0.55;

  function traceHead(ctx, x, y, direction, size) {
    ctx.moveTo(x - Math.cos(direction - headSpread) * size,
      y - Math.sin(direction - headSpread) * size);
    ctx.lineTo(x, y);
    ctx.lineTo(x - Math.cos(direction + headSpread) * size,
      y - Math.sin(direction + headSpread) * size);
  }

  function arrow(ctx, x1, y1, x2, y2, size = 8) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    traceHead(ctx, x2, y2, angle, size);
    ctx.stroke();
  }

  function lengthLimit(w, h) {
    return Math.min(44, 0.10 * Math.min(w, h));
  }

  function lengthFraction(magnitude, reference) {
    // A gentle perceptual gamma keeps low-but-nonzero boundary actions
    // readable while preserving a monotonic, saturating magnitude encoding.
    return (magnitude / (reference + magnitude)) ** 0.72;
  }

  // Fit the visible arrows above the footer and below the header with one
  // length scale. Independent clipping would change the ratio between loads.
  function gripLengthLimit(w, h, loads, reference) {
    const maximum = lengthLimit(w, h);
    let limit = maximum;
    for (const { y, fy } of loads) {
      const fraction = lengthFraction(Math.abs(fy), reference);
      if (maximum * fraction < 2) continue;
      const clearance = fy < 0 ? y - 14 : h - 65 - y;
      limit = Math.min(limit, Math.max(0, clearance) / fraction);
    }
    return limit;
  }

  // Face pressure uses the contact point as the arrowhead so the arrow
  // approaches from outside.
  function draw(ctx, { x, y, fx = 0, fy = 0, reference, maxLength, color, ink,
    horizontalBounds, headAtContact = false }) {
    const magnitude = Math.hypot(fx, fy);
    const length = maxLength * lengthFraction(magnitude, reference);
    if (!(length >= 2)) return;
    const scale = length / magnitude;
    const dx = fx * scale;
    const dy = fy * scale;
    const endAtContact = headAtContact || (horizontalBounds && fy === 0
      && (x + dx < horizontalBounds[0] || x + dx > horizontalBounds[1]));
    const tailX = endAtContact ? x - dx : x;
    const tailY = endAtContact ? y - dy : y;
    const tipX = endAtContact ? x : x + dx;
    const tipY = endAtContact ? y : y + dy;
    const head = Math.min(7, length * 0.52);
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.4;
    arrow(ctx, tailX, tailY, tipX, tipY, head);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.55;
    arrow(ctx, tailX, tailY, tipX, tipY, head);
    ctx.restore();
  }

  // Prescribed motion is not a force. Keep the same direction grammar and
  // contrast backing, but use a dashed shaft so boundary conditions remain
  // legible even when an opposing reaction starts at the same grip.
  function drawDisplacement(ctx, { x, y, fx = 0, fy = 0, reference, maxLength, color, ink }) {
    const magnitude = Math.hypot(fx, fy);
    const length = maxLength * lengthFraction(magnitude, reference);
    if (!(length >= 2)) return;
    const scale = length / magnitude;
    const tipX = x + fx * scale;
    const tipY = y + fy * scale;
    const direction = Math.atan2(tipY - y, tipX - x);
    const headSize = Math.min(7, length * 0.52);

    function stroke(style, width) {
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.setLineDash([4.2, 3.2]);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      traceHead(ctx, tipX, tipY, direction, headSize);
      ctx.stroke();
    }

    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    stroke(ink, 3.4);
    stroke(color, 1.55);
    ctx.restore();
  }

  function midpoint(nodes, xAt, yAt) {
    return {
      x: nodes.reduce((sum, node) => sum + xAt(node), 0) / nodes.length,
      y: nodes.reduce((sum, node) => sum + yAt(node), 0) / nodes.length
    };
  }

  function drawLineLoad(ctx, nodes, xAt, yAt, fy, style) {
    if (!nodes.length || fy === 0) return;
    const ordered = [...nodes].sort((a, b) => xAt(a) - xAt(b));
    const spacing = Math.max(17, (xAt(ordered.at(-1)) - xAt(ordered[0])) / 20);
    let previousX = -Infinity;
    for (const node of ordered) {
      const x = xAt(node);
      if (x - previousX < spacing) continue;
      draw(ctx, { ...style, x, y: yAt(node), fy, headAtContact: true });
      previousX = x;
    }
  }

  function legend(definition, colors, applied, reaction, displacement) {
    const keys = [...(definition.keys || [])];
    if (applied) keys.push(["force", colors.forceApplied, applied]);
    if (displacement) keys.push(["displacement", colors.forceApplied, displacement]);
    if (reaction) keys.push(["force", colors.forceReaction, reaction]);
    return { ...definition, keys };
  }

  const api = { arrow, draw, drawDisplacement, drawLineLoad, gripLengthLimit, legend, lengthLimit, midpoint };
  root.ChronoForces = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
