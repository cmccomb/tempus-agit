(function (root) {
  "use strict";

  function arrow(ctx, x1, y1, x2, y2, size = 8) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x2 - Math.cos(angle - 0.5) * size, y2 - Math.sin(angle - 0.5) * size);
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - Math.cos(angle + 0.5) * size, y2 - Math.sin(angle + 0.5) * size);
    ctx.stroke();
  }

  function lengthLimit(w, h) {
    return Math.min(44, 0.10 * Math.min(w, h));
  }

  function lengthFraction(magnitude, reference) {
    return magnitude / (reference + magnitude);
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

  // Start at the point of application and point in the direction of force on
  // the object. The reference gives half the available length. Very small
  // forces do not leave a directionally ambiguous dot. A wall contact may
  // keep the head at the actual application point if the arrow points out.
  function draw(ctx, { x, y, fx = 0, fy = 0, reference, maxLength, color, ink, horizontalBounds }) {
    const magnitude = Math.hypot(fx, fy);
    const length = maxLength * lengthFraction(magnitude, reference);
    if (!(length >= 2)) return;
    const scale = length / magnitude;
    const dx = fx * scale;
    const bounded = horizontalBounds && fy === 0
      && (x + dx < horizontalBounds[0] || x + dx > horizontalBounds[1]);
    const tailX = bounded ? x - dx : x;
    const tipX = bounded ? x : x + dx;
    const tipY = y + fy * scale;
    const head = Math.min(7, length * 0.52);
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.4;
    arrow(ctx, tailX, y, tipX, tipY, head);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.55;
    arrow(ctx, tailX, y, tipX, tipY, head);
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
      draw(ctx, { ...style, x, y: yAt(node), fy });
      previousX = x;
    }
  }

  function legend(definition, colors, applied, reaction) {
    const keys = [...(definition.keys || [])];
    if (applied) keys.push(["force", colors.forceApplied, applied]);
    if (reaction) keys.push(["force", colors.forceReaction, reaction]);
    return { ...definition, keys };
  }

  root.ChronoForces = { arrow, draw, drawLineLoad, gripLengthLimit, legend, lengthLimit, midpoint };
})(globalThis);
