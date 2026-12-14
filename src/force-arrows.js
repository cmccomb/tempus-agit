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
  function drawDisplacement(ctx, { x, y, fx = 0, fy = 0, reference, maxLength, color, ink,
    headAtContact = false }) {
    const magnitude = Math.hypot(fx, fy);
    const length = maxLength * lengthFraction(magnitude, reference);
    if (!(length >= 2)) return;
    const scale = length / magnitude;
    const dx = fx * scale;
    const dy = fy * scale;
    const tailX = headAtContact ? x - dx : x;
    const tailY = headAtContact ? y - dy : y;
    const tipX = headAtContact ? x : x + dx;
    const tipY = headAtContact ? y : y + dy;
    const direction = Math.atan2(dy, dx);
    const headSize = Math.min(7, length * 0.52);

    function stroke(style, width) {
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.setLineDash([4.2, 3.2]);
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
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

  function lineLoads(nodes, xAt, yAt, style) {
    if (!nodes.length || style.fy === 0) return [];
    const ordered = [...nodes].sort((a, b) => xAt(a) - xAt(b));
    const spacing = Math.max(17, (xAt(ordered.at(-1)) - xAt(ordered[0])) / 20);
    const loads = [];
    let previousX = -Infinity;
    for (const node of ordered) {
      const x = xAt(node);
      if (x - previousX < spacing) continue;
      loads.push({ ...style, x, y: yAt(node) });
      previousX = x;
    }
    return loads;
  }

  function verticalExtent(count, yAt) {
    let top = Infinity, bottom = -Infinity;
    for (let index = 0; index < count; index++) {
      const y = yAt(index);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    return { top, bottom };
  }

  function drawFixtureLoads(ctx, w, h, { top, bottom }, loads) {
    const maximum = lengthLimit(w, h);
    const visible = [];
    let maxLength = maximum;
    for (const load of loads) {
      const upper = load.side < 0;
      const outside = upper ? Math.min(top, load.y) : Math.max(bottom, load.y);
      const y = outside + load.side * 4;
      const clearance = upper ? y - 14 : h - Math.min(65, h * 0.08) - y;
      const fraction = lengthFraction(Math.abs(load.fy), load.reference);
      if (!(Math.min(clearance, maximum * fraction) >= 2)) continue;
      maxLength = Math.min(maxLength, clearance / fraction);
      // An inward vector ends nearest the fixture, keeping the stroke
      // outside the material without reversing its physical direction.
      visible.push({ ...load, y, headAtContact: load.fy * load.side < 0 });
    }
    for (const load of visible) {
      const paint = load.displacement ? drawDisplacement : draw;
      paint(ctx, { ...load, maxLength });
    }
  }

  function legend(definition, colors, applied, reaction, displacement) {
    const keys = [...(definition.keys || [])];
    if (applied) keys.push(["force", colors.forceApplied, applied]);
    if (displacement) keys.push(["displacement", colors.forceApplied, displacement]);
    if (reaction) keys.push(["force", colors.forceReaction, reaction]);
    return { ...definition, keys };
  }

  const api = { arrow, draw, drawDisplacement, drawFixtureLoads, lineLoads, verticalExtent,
    legend, lengthLimit, midpoint };
  root.ChronoForces = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
