(function (root) {
  "use strict";

  function pockets(state) {
    const { mesh: { faces, active, area }, adjacency, water, gasMass, pressure } = state;
    const label = new Int32Array(active.length).fill(-1);
    const closed = new Uint8Array(active.length);
    const queue = new Int32Array(active.length);
    const chambers = [];
    const openGas = cell => active[cell] && water[cell] < 0.97;
    for (let i = 0; i < active.length; i++) {
      if (label[i] >= 0 || !openGas(i)) continue;
      label[i] = i;
      queue[0] = i;
      let tail = 1, volume = 0, mass = 0, pressureIntegral = 0, atmosphere = false;
      const touches = [];
      for (let head = 0; head < tail; head++) {
        const at = queue[head];
        const air = (1 - water[at]) * area[at];
        volume += air;
        pressureIntegral += air * pressure[at];
        mass += gasMass[at];
        for (const index of adjacency[at]) {
          const face = faces[index];
          const other = face.a === at ? face.b : face.a;
          if (face.side === "top" && face.port?.pressurePa) atmosphere = true;
          if (face.body >= 0) touches[face.body] = (touches[face.body] ?? 0) + face.area;
          if (!openGas(other) || label[other] >= 0) continue;
          label[other] = i;
          queue[tail++] = other;
        }
      }
      if (atmosphere) continue;
      for (let j = 0; j < tail; j++) closed[queue[j]] = 1;
      let body = null, boundaryLength = 0;
      for (const [j, length] of touches.entries()) {
        if (!(length > boundaryLength)) continue;
        boundaryLength = length;
        body = j;
      }
      chambers.push({ body, cells: tail, gasMass: mass, area: volume, pressurePa: pressureIntegral / volume });
    }
    return { chambers, closed };
  }

  function paths(state, closed) {
    const { mesh: { nodes, x, y, active }, water } = state;
    const fill = Array.from({ length: 16 }, () => new Path2D());
    const gas = new Path2D();
    for (let i = 0; i < active.length; i++) {
      if (!active[i]) continue;
      const wet = Math.min(15, Math.max(0, Math.round(15 * water[i])));
      if (!wet && !closed[i]) continue;
      const a = nodes[4 * i], b = nodes[4 * i + 1], c = nodes[4 * i + 2], d = nodes[4 * i + 3];
      for (const path of [closed[i] ? gas : null, wet > 0 ? fill[wet] : null]) {
        if (!path) continue;
        path.moveTo(x[a], y[a]);
        path.lineTo(x[b], y[b]);
        path.lineTo(x[c], y[c]);
        path.lineTo(x[d], y[d]);
        path.closePath();
      }
    }
    return { fill, gas };
  }

  function draw(ctx, tank, scale, colors) {
    const { ale } = tank;
    if (tank.aleLayer?.time !== tank.fluid.time) {
      const gas = pockets(ale);
      tank.aleLayer = { time: tank.fluid.time, chambers: gas.chambers, ...paths(ale, gas.closed) };
    }
    const layer = tank.aleLayer;
    ctx.save();
    ctx.scale(scale, scale);
    ctx.fillStyle = colors.pocketGas ?? colors.ink;
    ctx.globalAlpha = 0.68;
    ctx.fill(layer.gas);
    ctx.fillStyle = colors.waterLiquid ?? colors.blue;
    for (let i = 1; i < layer.fill.length; i++) {
      ctx.globalAlpha = i / 15 * 0.68;
      ctx.fill(layer.fill[i]);
    }
    ctx.restore();
    return layer.chambers;
  }

  root.TankALEView = { draw, pockets };
})(globalThis);
