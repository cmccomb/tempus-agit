(function (root) {
  "use strict";

  const ambient = 101325;

  function createCoupling(columns, rows, dx, dy) {
    const count = columns * rows;
    return {
      columns, rows, dx, dy,
      owners: new Uint8Array(count),
      nextOwners: new Uint8Array(count),
      wallU: new Float64Array((columns + 1) * rows),
      wallV: new Float64Array(columns * (rows + 1)),
      queue: new Int32Array(count),
      visited: new Uint32Array(count),
      visit: 0
    };
  }

  // The impermeable mask is regenerated in world coordinates from each rigid
  // body's own outline. It follows axial shifts as well as angular displacement.
  function rasterize(grid, bodies) {
    const { columns, rows, dx, dy, nextOwners } = grid;
    nextOwners.fill(0);
    for (let k = 0; k < bodies.length; k++) {
      const body = bodies[k];
      const c = Math.cos(body.angle), s = Math.sin(body.angle);
      const reach = body.rasterRadius;
      const left = Math.max(0, Math.floor((body.x - reach) / dx));
      const right = Math.min(columns - 1, Math.floor((body.x + reach) / dx));
      const top = Math.max(0, Math.floor((body.y - reach) / dy));
      const bottom = Math.min(rows - 1, Math.floor((body.y + reach) / dy));
      for (let row = top; row <= bottom; row++) {
        const y = (row + 0.5) * dy - body.y;
        for (let col = left; col <= right; col++) {
          const x = (col + 0.5) * dx - body.x;
          if (body.contains(c * x + s * y, -s * x + c * y)) nextOwners[row * columns + col] = k + 1;
        }
      }
    }
  }

  function cellNeighbor(cell, edge, columns, rows) {
    const x = cell % columns;
    if (edge === 0) return x === 0 ? -1 : cell - 1;
    if (edge === 1) return x === columns - 1 ? -1 : cell + 1;
    if (edge === 2) return cell < columns ? -1 : cell - columns;
    return cell >= columns * (rows - 1) ? -1 : cell + columns;
  }

  // Transport along exposed face-connected fluid cells. The first hop leaves
  // a cell swept by a moving body. The remaining route never crosses a solid.
  function redistributeSweptCell(grid, fluid, cell, water, gas) {
    const { columns, rows, queue, visited, nextOwners } = grid;
    const stamp = ++grid.visit;
    let tail = 1, capacity = 0, head = 0;
    queue[0] = cell;
    visited[cell] = stamp;
    const need = water + (gas > 0 ? 1e-7 : 0);
    while (head < tail && capacity + 1e-14 < need) {
      const at = queue[head++];
      if (at !== cell) capacity += 1 - fluid.water[at];
      for (let edge = 0; edge < 4; edge++) {
        const other = cellNeighbor(at, edge, columns, rows);
        if (other < 0 || nextOwners[other] || visited[other] === stamp) continue;
        visited[other] = stamp;
        queue[tail++] = other;
      }
    }
    // A cavity smaller than one voxel remains one fluid cell until a route
    // opens. Discarding or teleporting its inventory would erase a sealed gas
    // pocket on a subcell rotation.
    if (capacity + 1e-14 < need) return false;
    let gasDestination = -1;
    for (let i = 1; i < head; i++) {
      const at = queue[i];
      const room = 1 - fluid.water[at];
      const moved = Math.min(water, room);
      fluid.water[at] += moved;
      water -= moved;
      if (gasDestination < 0 && room - moved > 0) gasDestination = at;
    }
    if (gas > 0) fluid.gasMass[gasDestination] += gas;
    return true;
  }

  function equilibrateNewGasCell(grid, fluid, cell) {
    const { owners, nextOwners, columns, rows } = grid;
    const air = 1 - fluid.water[cell];
    if (air <= 1e-7) return;
    // A newly exposed cell shares gas with adjacent continuing cells before
    // projection. Pooling by volume conserves mass and avoids a vacuum caused
    // solely by unmasking the next lattice cell.
    let available = air;
    let mass = fluid.gasMass[cell];
    const neighbors = [];
    for (let edge = 0; edge < 4; edge++) {
      const at = cellNeighbor(cell, edge, columns, rows);
      if (at < 0 || owners[at] || nextOwners[at]) continue;
      const neighborAir = 1 - fluid.water[at];
      if (neighborAir <= 1e-7) continue;
      available += neighborAir;
      mass += fluid.gasMass[at];
      neighbors.push(at);
    }
    const density = mass / available;
    fluid.gasMass[cell] = density * air;
    for (const at of neighbors) fluid.gasMass[at] = density * (1 - fluid.water[at]);
  }

  function updateObstacles(grid, fluid, bodies) {
    rasterize(grid, bodies);
    let changes = 0;
    for (let cell = 0; cell < grid.owners.length; cell++) {
      const wasOccupied = Boolean(grid.owners[cell]);
      const occupied = Boolean(grid.nextOwners[cell]);
      if (wasOccupied === occupied) continue;
      if (occupied && !redistributeSweptCell(grid, fluid, cell, fluid.water[cell], fluid.gasMass[cell])) {
        grid.nextOwners[cell] = 0;
        continue;
      }
      changes++;
      fluid.active[cell] = Number(!occupied);
      if (occupied) {
        fluid.water[cell] = 0;
        fluid.gasMass[cell] = 0;
      } else {
        fluid.pressure[cell] = ambient;
      }
    }
    if (changes) {
      for (let cell = 0; cell < grid.owners.length; cell++) {
        if (grid.owners[cell] && !grid.nextOwners[cell]) equilibrateNewGasCell(grid, fluid, cell);
      }
    }
    const old = grid.owners;
    grid.owners = grid.nextOwners;
    grid.nextOwners = old;
    return changes;
  }

  function updateWallVelocities(grid, bodies) {
    const { columns, rows, dx, dy, owners, wallU, wallV } = grid;
    wallU.fill(0);
    wallV.fill(0);
    for (let y = 0; y < rows; y++) {
      for (let x = 1; x < columns; x++) {
        const right = owners[y * columns + x], left = owners[y * columns + x - 1];
        if (Boolean(right) === Boolean(left)) continue;
        const body = bodies[(right || left) - 1];
        wallU[y * (columns + 1) + x] = body.vx - body.spin * ((y + 0.5) * dy - body.y);
      }
    }
    for (let y = 1; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const bottom = owners[y * columns + x], top = owners[(y - 1) * columns + x];
        if (Boolean(bottom) === Boolean(top)) continue;
        const body = bodies[(bottom || top) - 1];
        wallV[y * columns + x] = body.vy + body.spin * ((x + 0.5) * dx - body.x);
      }
    }
  }

  function attachPressureFaces(grid, fluid, bodies) {
    const { owners, rows, columns, dx, dy } = grid;
    const moving = bodies.filter(body => body.free);
    for (const body of moving) body.faces = [];
    if (!moving.length) return moving;
    for (let cell = 0; cell < owners.length; cell++) {
      const body = bodies[owners[cell] - 1];
      if (!body?.free) continue;
      const x = ((cell % columns) + 0.5) * dx - body.x;
      const y = (Math.floor(cell / columns) + 0.5) * dy - body.y;
      for (let edge = 0; edge < 4; edge++) {
        const adjacent = cellNeighbor(cell, edge, columns, rows);
        if (adjacent < 0 || owners[adjacent]) continue;
        const gx = edge === 0 ? dy : edge === 1 ? -dy : 0;
        const gy = edge === 2 ? dx : edge === 3 ? -dx : 0;
        body.faces.push({ cell: adjacent, index: fluid.cellFaces[adjacent * 4 + (edge ^ 1)],
          axis: edge >= 2 ? 1 : 0, rx: x, ry: y, gx, gy, spin: x * gy - y * gx });
      }
    }
    return moving;
  }

  function pressureLoads(grid, fluid, bodies) {
    const { owners, rows, columns, dx, dy } = grid;
    const forces = bodies.map(() => ({ x: 0, y: 0, torque: 0, faces: 0 }));
    for (let cell = 0; cell < owners.length; cell++) {
      const owner = owners[cell];
      if (!owner) continue;
      const body = bodies[owner - 1], load = forces[owner - 1];
      const x = ((cell % columns) + 0.5) * dx - body.x;
      const y = (Math.floor(cell / columns) + 0.5) * dy - body.y;
      for (let edge = 0; edge < 4; edge++) {
        const outside = cellNeighbor(cell, edge, columns, rows);
        if (outside < 0 || owners[outside]) continue;
        const further = cellNeighbor(outside, edge, columns, rows);
        const adjacentPressure = fluid.pressure[outside];
        // Extrapolate across the half-cell from the pressure sample to the
        // solid face only when the two exterior samples are in the same phase.
        const slope = further >= 0 && !owners[further] && Math.abs(fluid.water[outside] - fluid.water[further]) < 0.15
          ? adjacentPressure - fluid.pressure[further] : 0;
        const pressure = adjacentPressure + 0.5 * slope - ambient;
        const fx = edge < 2 ? pressure * dy * (edge === 0 ? 1 : -1) : 0;
        const fy = edge >= 2 ? pressure * dx * (edge === 2 ? 1 : -1) : 0;
        load.x += fx;
        load.y += fy;
        load.torque += x * fy - y * fx;
        load.faces++;
      }
    }
    return forces;
  }

  function gasPockets(grid, fluid) {
    const closed = new Uint8Array(grid.owners.length);
    const visited = new Uint8Array(grid.owners.length);
    const { columns, rows, owners, queue } = grid;
    const chambers = [];
    const isGas = at => !owners[at] && fluid.water[at] < 0.5;
    for (let cell = 0; cell < owners.length; cell++) {
      if (visited[cell] || !isGas(cell)) continue;
      queue[0] = cell;
      visited[cell] = 1;
      let tail = 1, reachesRoof = false, area = 0, gas = 0, pressureMoment = 0;
      const contacts = [];
      for (let head = 0; head < tail; head++) {
        const at = queue[head];
        const air = 1 - fluid.water[at];
        area += air * fluid.cellVolume;
        gas += fluid.gasMass[at];
        pressureMoment += fluid.pressure[at] * air * fluid.cellVolume;
        if (at < columns) reachesRoof = true;
        for (let edge = 0; edge < 4; edge++) {
          const neighbor = cellNeighbor(at, edge, columns, rows);
          if (neighbor < 0) continue;
          const owner = owners[neighbor];
          if (owner) contacts[owner] = (contacts[owner] ?? 0) + 1;
          if (!visited[neighbor] && isGas(neighbor)) {
            visited[neighbor] = 1;
            queue[tail++] = neighbor;
          }
        }
      }
      if (reachesRoof) continue;
      for (let i = 0; i < tail; i++) closed[queue[i]] = 1;
      let body = null;
      for (let k = 1; k < contacts.length; k++) {
        if (contacts[k] > (contacts[body] ?? 0)) body = k;
      }
      chambers.push({ body: body === null ? null : body - 1, cells: tail,
        gasMass: gas, area, pressurePa: pressureMoment / area });
    }
    return { chambers, closed };
  }

  root.TankFluid = { createCoupling, rasterize, updateObstacles, updateWallVelocities, attachPressureFaces, pressureLoads, gasPockets };
  if (typeof module === "object" && module.exports) module.exports = root.TankFluid;
})(globalThis);
