(function (root, factory) {
  const occupancy = factory();
  if (typeof module === "object" && module.exports) module.exports = occupancy;
  else root.RigidOccupancy = occupancy;
})(globalThis, function () {
  "use strict";

  // The quadratic cardinal B-spline is C1 at every cell boundary. Its
  // translates reproduce the zeroth and first moments of body quadrature.
  function weight(distance) {
    const magnitude = Math.abs(distance);
    if (magnitude <= 0.5) return 0.75 - distance * distance;
    if (magnitude < 1.5) return 0.5 * (1.5 - magnitude) ** 2;
    return 0;
  }

  function derivative(distance) {
    const magnitude = Math.abs(distance);
    if (magnitude <= 0.5) return -2 * distance;
    if (magnitude < 1.5) return -Math.sign(distance) * (1.5 - magnitude);
    return 0;
  }

  function create({ columns, rows, dx, dy = dx }) {
    const size = columns * rows;
    const buffer = () => new Float64Array(size);
    return {
      columns, rows, dx, dy, cellArea: dx * dy,
      cells: [], used: new Uint8Array(size),
      area: buffer(), gx: buffer(), gy: buffer(), spin: buffer()
    };
  }

  function update(grid, quadrature, pose) {
    const { columns, rows, dx, dy, cells, used, area, gx, gy, spin } = grid;
    for (const i of cells) {
      used[i] = 0;
      area[i] = 0;
      gx[i] = 0;
      gy[i] = 0;
      spin[i] = 0;
    }
    cells.length = 0;
    const cos = Math.cos(pose.angle);
    const sin = Math.sin(pose.angle);
    for (const point of quadrature) {
      const rx = cos * point.x - sin * point.y;
      const ry = sin * point.x + cos * point.y;
      const x = (pose.x + rx) / dx - 0.5;
      const y = (pose.y + ry) / dy - 0.5;
      const nearestX = Math.round(x);
      const nearestY = Math.round(y);
      // The interior fixture assumes full kernel support. A wall-contact
      // implementation must provide ghost quadrature or a conservative clip.
      if (nearestX < 1 || nearestX >= columns - 1 || nearestY < 1 || nearestY >= rows - 1) {
        throw new RangeError("Rigid occupancy kernel crosses the pressure domain");
      }
      for (let row = nearestY - 1; row <= nearestY + 1; row++) {
        const wy = weight(row - y);
        const dwy = -derivative(row - y) / dy;
        for (let col = nearestX - 1; col <= nearestX + 1; col++) {
          const wx = weight(col - x);
          const dwx = -derivative(col - x) / dx;
          const i = row * columns + col;
          if (!used[i]) {
            used[i] = 1;
            cells.push(i);
          }
          const xGradient = point.area * dwx * wy;
          const yGradient = point.area * wx * dwy;
          area[i] += point.area * wx * wy;
          gx[i] += xGradient;
          gy[i] += yGradient;
          spin[i] += -ry * xGradient + rx * yGradient;
        }
      }
    }
    return grid;
  }

  function pressureLoad(grid, pressure, gaugeReference = 0) {
    let x = 0, y = 0, torque = 0;
    const { cells, gx, gy, spin } = grid;
    for (const i of cells) {
      const gauge = pressure[i] - gaugeReference;
      x -= gauge * gx[i];
      y -= gauge * gy[i];
      torque -= gauge * spin[i];
    }
    return { x, y, torque };
  }

  function addSweptFlux(grid, velocity, rate) {
    const { cells, gx, gy, spin } = grid;
    for (const i of cells) rate[i] += gx[i] * velocity.x + gy[i] * velocity.y + spin[i] * velocity.spin;
    return rate;
  }

  return { create, update, pressureLoad, addSweptFlux };
});
