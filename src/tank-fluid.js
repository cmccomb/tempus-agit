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
      swept: { water: new Float64Array(count), gasMass: new Float64Array(count) },
      visit: 0, poseKey: null, blockedGeometry: false, geometryRevision: 0,
      alignmentCache: null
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

  function preserveSolidArea(grid, bodies) {
    const { columns, dx, dy, owners, nextOwners } = grid;
    const appearing = bodies.map(() => []), disappearing = bodies.map(() => []);
    function confidence(body, cell) {
      const x = ((cell % columns) + 0.5) * dx - body.x;
      const y = (Math.floor(cell / columns) + 0.5) * dy - body.y;
      const c = Math.cos(body.angle), s = Math.sin(body.angle);
      let covered = 0;
      for (const ox of [-0.3, 0.3]) for (const oy of [-0.3, 0.3]) {
        const px = x + ox * dx, py = y + oy * dy;
        covered += Number(body.contains(c * px + s * py, -s * px + c * py));
      }
      return covered;
    }
    for (let cell = 0; cell < owners.length; cell++) {
      const before = owners[cell], after = nextOwners[cell];
      if (before === after) continue;
      if (!before && after) {
        if (confidence(bodies[after - 1], cell) < 3) nextOwners[cell] = 0;
        else appearing[after - 1].push(cell);
      }
      if (before && !after) {
        if (confidence(bodies[before - 1], cell) > 1) nextOwners[cell] = before;
        else disappearing[before - 1].push(cell);
      }
    }
    for (const [i, body] of bodies.entries()) {
      const gain = appearing[i], loss = disappearing[i];
      const delta = gain.length - loss.length;
      if (delta > 0) {
        gain.sort((a, b) => confidence(body, a) - confidence(body, b));
        for (let n = 0; n < delta; n++) nextOwners[gain[n]] = 0;
      } else if (delta < 0) {
        loss.sort((a, b) => confidence(body, b) - confidence(body, a));
        for (let n = 0; n < -delta; n++) nextOwners[loss[n]] = i + 1;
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
    const { columns, rows, queue, visited, owners, nextOwners } = grid;
    const need = water + (gas > 0 ? 1e-7 : 0);
    if (!need) return true;
    const stamp = ++grid.visit;
    let tail = 1, capacity = 0, head = 0, localEnd = 1, depth = 0;
    queue[0] = cell;
    visited[cell] = stamp;
    const exposed = [];
    const remaining = [];
    while (head < tail && (depth < 5 || capacity + 1e-14 < need)) {
      const at = queue[head++];
      if (at !== cell) {
        capacity += 1 - fluid.water[at];
        (owners[at] && depth < 6 ? exposed : remaining).push(at);
      }
      for (let edge = 0; edge < 4; edge++) {
        const other = cellNeighbor(at, edge, columns, rows);
        if (other < 0 || nextOwners[other] || visited[other] === stamp) continue;
        visited[other] = stamp;
        queue[tail++] = other;
      }
      if (head === localEnd) {
        depth++;
        localEnd = tail;
      }
    }
    // A cavity smaller than one voxel remains one fluid cell until a route
    // opens. Discarding or teleporting its inventory would erase a sealed gas
    // pocket on a subcell rotation.
    if (capacity + 1e-14 < need) return false;
    const destinations = exposed.concat(remaining);
    const transfers = new Map();
    for (const at of destinations) {
      const moved = Math.min(water, 1 - fluid.water[at]);
      if (moved > 0) transfers.set(at, moved);
      water -= moved;
      if (water <= 0) break;
    }
    if (gas > 0) {
      const airAt = at => 1 - fluid.water[at] - (transfers.get(at) ?? 0);
      const connected = new Set([cell]);
      const route = [cell];
      for (let head = 0; head < route.length; head++) {
        const at = route[head];
        for (let edge = 0; edge < 4; edge++) {
          const next = cellNeighbor(at, edge, columns, rows);
          if (next < 0 || nextOwners[next] || visited[next] !== stamp || connected.has(next)
            || airAt(next) < 1e-4) continue;
          connected.add(next);
          route.push(next);
        }
      }
      let pool = exposed.filter(at => connected.has(at));
      if (!pool.length) pool = remaining.filter(at => connected.has(at));
      const airRoom = pool.reduce((total, at) => total + airAt(at), 0);
      // Occupied cells can only remap resolved pocket volume into meaningful
      // void space, never into an arbitrarily small leftover gas fraction.
      if (airRoom < Math.max(1e-4, (1 - fluid.water[cell]) * 0.25)) return false;
      const mass = gas + pool.reduce((total, at) => total + fluid.gasMass[at], 0);
      const density = mass / airRoom;
      for (const at of pool) fluid.gasMass[at] = airAt(at) * density;
    }
    for (const [at, amount] of transfers) fluid.water[at] += amount;
    return true;
  }

  function wetNewCellFromContinuedLiquid(grid, fluid, cell) {
    const { owners, nextOwners, columns, rows, queue, visited } = grid;
    let adjacent = 0, wet = 0;
    for (let edge = 0; edge < 4; edge++) {
      const at = cellNeighbor(cell, edge, columns, rows);
      if (at < 0 || nextOwners[at] || owners[at]) continue;
      adjacent++;
      wet += fluid.water[at];
    }
    if (!adjacent || wet / adjacent < 0.85) return;
    let deficit = 1 - fluid.water[cell];
    if (deficit <= 1e-7) return;
    const stamp = ++grid.visit;
    let tail = 1;
    queue[0] = cell;
    visited[cell] = stamp;
    for (let head = 0; head < tail && deficit > 1e-10; head++) {
      const at = queue[head];
      const fill = fluid.water[at];
      // This cell lies in liquid. Its swept fraction comes from the
      // connected liquid's resolved interface, conserving water rather than
      // introducing an empty gas voxel into the submerged wall wake.
      if (at !== cell && fill > 1e-7 && fill < 1 - 1e-7) {
        const transfer = Math.min(deficit, fill);
        fluid.water[at] -= transfer;
        fluid.water[cell] += transfer;
        deficit -= transfer;
      }
      for (let edge = 0; edge < 4; edge++) {
        const next = cellNeighbor(at, edge, columns, rows);
        if (next < 0 || owners[next] || nextOwners[next] || visited[next] === stamp || fluid.water[next] <= 1e-7) continue;
        visited[next] = stamp;
        queue[tail++] = next;
      }
    }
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

  function bodyPoseKey(bodies) {
    return bodies.map(({ x, y, angle }) => `${x}/${y}/${angle}`).join(";");
  }

  function updateObstacles(grid, fluid, bodies) {
    const poseKey = bodyPoseKey(bodies);
    if (!grid.blockedGeometry && grid.poseKey === poseKey) return 0;
    grid.poseKey = poseKey;
    grid.blockedGeometry = false;
    rasterize(grid, bodies);
    preserveSolidArea(grid, bodies);
    const { owners, nextOwners, columns, swept } = grid;
    if (!owners.some((owner, cell) => owner !== nextOwners[cell])) return 0;
    // A swept-cell transfer and its matching newly exposed volume are one
    // geometric operation. Roll back trial phase updates if a sealed pocket
    // cannot be moved. This keeps a moving rigid glyph's volume constant.
    const closestOpening = (closed, owner) => {
      const x = closed % columns, y = Math.floor(closed / columns);
      let nearest = -1, distance = Infinity;
      for (let at = 0; at < owners.length; at++) {
        if (owners[at] !== owner || nextOwners[at]) continue;
        const gap = (x - at % columns) ** 2 + (y - Math.floor(at / columns)) ** 2;
        if (gap < distance) {
          nearest = at;
          distance = gap;
        }
      }
      return nearest;
    };
    while (true) {
      swept.water.set(fluid.water);
      swept.gasMass.set(fluid.gasMass);
      let failed = -1;
      for (let cell = 0; cell < owners.length; cell++) {
        if (owners[cell] || !nextOwners[cell]) continue;
        if (!redistributeSweptCell(grid, swept, cell, swept.water[cell], swept.gasMass[cell])) {
          failed = cell;
          break;
        }
        swept.water[cell] = 0;
        swept.gasMass[cell] = 0;
      }
      if (failed < 0) break;
      grid.blockedGeometry = true;
      const owner = nextOwners[failed];
      const opening = closestOpening(failed, owner);
      if (opening < 0) return 0;
      nextOwners[failed] = 0;
      nextOwners[opening] = owner;
    }
    fluid.water.set(swept.water);
    fluid.gasMass.set(swept.gasMass);
    let changes = 0;
    for (let cell = 0; cell < owners.length; cell++) {
      if (Boolean(owners[cell]) === Boolean(nextOwners[cell])) continue;
      changes++;
      fluid.active[cell] = Number(!nextOwners[cell]);
      if (!nextOwners[cell]) fluid.pressure[cell] = ambient;
    }
    for (let cell = 0; cell < owners.length; cell++) {
      if (!owners[cell] || nextOwners[cell]) continue;
      // Gas swept into the wake remains present; only an empty submerged
      // cell needs the conservative liquid-volume correction.
      if (fluid.gasMass[cell] <= 1e-10) wetNewCellFromContinuedLiquid(grid, fluid, cell);
      equilibrateNewGasCell(grid, fluid, cell);
    }
    grid.owners = nextOwners;
    grid.nextOwners = owners;
    if (changes) grid.geometryRevision++;
    return changes;
  }

  function measureRasterAlignment(grid, bodies) {
    const pose = bodyPoseKey(bodies);
    if (grid.alignmentCache?.pose === pose && grid.alignmentCache.revision === grid.geometryRevision) {
      return grid.alignmentCache.values;
    }
    rasterize(grid, bodies);
    const { columns, dx, dy, owners, nextOwners } = grid;
    const data = bodies.map(() => ({ computed: 0, ideal: 0, common: 0, cx: 0, cy: 0, ix: 0, iy: 0 }));
    for (let cell = 0; cell < owners.length; cell++) {
      const x = (cell % columns + 0.5) * dx;
      const y = (Math.floor(cell / columns) + 0.5) * dy;
      const computed = owners[cell], ideal = nextOwners[cell];
      if (computed) {
        const item = data[computed - 1];
        item.computed++;
        item.cx += x;
        item.cy += y;
        if (ideal === computed) item.common++;
      }
      if (ideal) {
        const item = data[ideal - 1];
        item.ideal++;
        item.ix += x;
        item.iy += y;
      }
    }
    const values = data.map(({ computed, ideal, common, cx, cy, ix, iy }) => ({
      computed, ideal, common,
      intersectionOverUnion: common / Math.max(1, computed + ideal - common),
      centroidErrorM: computed && ideal ? Math.hypot(cx / computed - ix / ideal, cy / computed - iy / ideal) : null
    }));
    grid.alignmentCache = { pose, revision: grid.geometryRevision, values };
    return values;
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

  function verticalHeadCorrection(body, fluid, gravity, waterDensity) {
    let y = 0, torque = 0;
    for (const { cell, gy, spin } of body.faces) {
      if (!gy) continue;
      const wet = fluid.water[cell];
      const density = wet * waterDensity + fluid.gasMass[cell] / fluid.cellVolume;
      const halfCellHead = 0.5 * fluid.dy * gravity * density * Math.sign(gy);
      y += gy * halfCellHead;
      torque += spin * halfCellHead;
    }
    return { y, torque };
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

  function equalizeConnectedAir(grid, fluid) {
    // Low-Mach gas mixes within a connected resolved pocket faster than a
    // body displaces a lattice cell. Retain each pocket's own mass and
    // volume while keeping the pressure and velocity solve on the grid.
    const { columns, rows, owners, queue } = grid;
    const labels = new Int32Array(owners.length).fill(-1);
    const groups = [];
    const airAt = cell => 1 - fluid.water[cell];
    for (let cell = 0; cell < owners.length; cell++) {
      if (owners[cell] || labels[cell] >= 0 || airAt(cell) < 0.03) continue;
      const label = groups.length;
      const group = [];
      groups.push(group);
      labels[cell] = label;
      queue[0] = cell;
      let tail = 1;
      for (let head = 0; head < tail; head++) {
        const at = queue[head];
        group.push(at);
        for (let edge = 0; edge < 4; edge++) {
          const next = cellNeighbor(at, edge, columns, rows);
          if (next < 0 || owners[next] || labels[next] >= 0 || airAt(next) < 0.03) continue;
          labels[next] = label;
          queue[tail++] = next;
        }
      }
    }
    for (let cell = 0; cell < owners.length; cell++) {
      if (owners[cell] || labels[cell] >= 0 || airAt(cell) <= 1e-7) continue;
      let label = -1, ambiguous = false;
      for (let edge = 0; edge < 4; edge++) {
        const at = cellNeighbor(cell, edge, columns, rows);
        if (at < 0 || labels[at] < 0) continue;
        if (label >= 0 && labels[at] !== label) ambiguous = true;
        label = labels[at];
      }
      // A thin mixed cell can join one pocket but cannot bridge two.
      if (!ambiguous && label >= 0) groups[label].push(cell);
    }
    for (const group of groups) {
      let mass = 0, volume = 0;
      for (const at of group) {
        mass += fluid.gasMass[at];
        volume += airAt(at);
      }
      const perCell = mass / volume;
      for (const at of group) fluid.gasMass[at] = perCell * airAt(at);
    }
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

  root.TankFluid = { createCoupling, rasterize, updateObstacles, measureRasterAlignment, updateWallVelocities, attachPressureFaces, verticalHeadCorrection, pressureLoads, equalizeConnectedAir, gasPockets };
  if (typeof module === "object" && module.exports) module.exports = root.TankFluid;
})(globalThis);
