(function (root) {
  "use strict";

  const atmosphere = 101325; // Pa
  const waterDensity = 998; // kg/m³
  const earthGravity = 9.80665; // m/s²
  const metresPerPitch = 0.15; // A 15 cm tabletop digit pitch.
  const pascalsPerPitch = waterDensity * earthGravity * metresPerPitch;
  const weirCoefficient = 0.62;

  function create(mask, slot, originX, originY, unit, shoe) {
    const cell = Math.max(1.5, unit / 62);
    const step = cell / unit;
    const left = slot.left / unit - originX - 3 * step;
    const top = mask.bounds.top / unit - originY - 3 * step;
    const cols = Math.ceil((slot.right - slot.left) / cell) + 6;
    const rows = Math.ceil(mask.bounds.height / cell) + 6;
    const cells = [];
    const grid = new Int32Array(cols * rows).fill(-1);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = left + (col + 0.5) * step;
        const y = top + (row + 0.5) * step;
        const px = (x + originX) * unit;
        const py = (y + originY) * unit;
        if ((px >= slot.left && px < slot.right && mask.contains(px, py))
          || (x >= shoe.left && x <= shoe.right && y >= shoe.top && y <= shoe.bottom)) continue;
        const i = row * cols + col;
        grid[i] = cells.length;
        cells.push({ x, y, i, edge: row === 0 || col === 0 || row === rows - 1 || col === cols - 1,
          neighbors: [] });
      }
    }
    for (const point of cells) {
      const col = point.i % cols;
      for (const next of [point.i - cols, point.i + cols, col ? point.i - 1 : -1,
        col < cols - 1 ? point.i + 1 : -1]) {
        if (grid[next] >= 0) point.neighbors.push(grid[next]);
      }
    }
    return { cells, step, cache: new Map(), pockets: [], angleKey: null };
  }

  // Flood from the boundary in order of elevation. Each void cell receives the
  // shallowest possible barrier along a face-connected escape route. The same
  // pass turned upside down gives the lowest accessible water inlet.
  function shadows(cells, height, direction, order, step) {
    const escaped = new Float64Array(cells.length).fill(Infinity);
    const visited = new Uint8Array(cells.length);
    const queue = [];
    for (const start of order) {
      if (escaped[start] !== Infinity) continue;
      if (!cells[start].edge && !cells[start].neighbors.some(next => escaped[next] < Infinity)) continue;
      const level = direction * height[start];
      escaped[start] = level;
      queue.length = 1;
      queue[0] = start;
      for (let i = 0; i < queue.length; i++) {
        for (const next of cells[queue[i]].neighbors) {
          if (escaped[next] !== Infinity || direction * height[next] > level + 1e-10) continue;
          escaped[next] = level;
          queue.push(next);
        }
      }
    }
    const pockets = [];
    for (const seed of order) {
      const lip = escaped[seed];
      const sealed = !Number.isFinite(lip);
      if (visited[seed] || (!sealed && lip - direction * height[seed] < step * 0.15)) continue;
      const ids = [seed];
      visited[seed] = 1;
      let depth = 0;
      let lipCell = seed;
      const mouths = new Set();
      for (let i = 0; i < ids.length; i++) {
        const at = ids[i];
        depth = Math.max(depth, lip - direction * height[at]);
        if (direction * height[at] > direction * height[lipCell]) lipCell = at;
        for (const next of cells[at].neighbors) {
          if (!sealed && Math.abs(escaped[next] - lip) < 1e-10
            && lip - direction * height[next] < step * 0.15) mouths.add(next);
          if (visited[next] || escaped[next] !== lip
            || (!sealed && lip - direction * height[next] < step * 0.15)) continue;
          visited[next] = 1;
          ids.push(next);
        }
      }
      if ((!sealed && (!mouths.size || depth < 3 * step)) || ids.length < 10) continue;
      const mouth = mouths.size ? [...mouths] : [lipCell];
      pockets.push({ ids, mouth, sealed, type: sealed ? "sealed" : direction > 0 ? "bell" : "cup" });
    }
    return pockets;
  }

  function shape(state, key) {
    if (state.cache.has(key)) return state.cache.get(key);
    const angle = key * Math.PI / 180;
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    const height = state.cells.map(({ x, y }) => sin * x + cos * y);
    const order = height.map((_, i) => i).sort((a, b) => height[a] - height[b]);
    const chambers = [...shadows(state.cells, height, 1, order, state.step),
      ...shadows(state.cells, height, -1, order.reverse(), state.step).filter(c => !c.sealed)];
    // Keep distinct phases from claiming the same void cells. The bundled
    // numeral fixtures produce disjoint cup and bell shadows.
    const bellCells = new Set(chambers.filter(c => c.type !== "cup").flatMap(c => c.ids));
    for (const chamber of chambers.filter(c => c.type === "cup")) {
      chamber.ids = chamber.ids.filter(id => !bellCells.has(id));
    }
    const occupied = chambers.filter(chamber => chamber.ids.length > 0);
    state.cache.set(key, occupied);
    return occupied;
  }

  function reset(state) {
    state.angleKey = null;
    state.pockets = [];
    state.y = undefined;
    state.angle = undefined;
  }

  function reorient(state, angle) {
    const key = Math.round(angle * 180 / Math.PI);
    if (key === state.angleKey) return;
    state.angleKey = key;
    const previous = state.pockets;
    const carried = new Set();
    state.pockets = shape(state, key).map(chamber => {
      const ids = new Set(chamber.ids);
      let best;
      let largestOverlap = 0;
      for (const pocket of previous) {
        if (carried.has(pocket) || pocket.chamber.type !== chamber.type) continue;
        const overlap = pocket.chamber.ids.filter(id => ids.has(id)).length;
        if (overlap > largestOverlap) {
          best = pocket;
          largestOverlap = overlap;
        }
      }
      // Carry the inventory only while the chamber has a geometric continuation.
      if (best) carried.add(best);
      return { chamber, water: best?.water ?? 0, gas: best?.gas ?? null };
    });
  }

  function pose(state, body) {
    if (state.y === body.y && state.angle === body.angle) return;
    state.y = body.y;
    state.angle = body.angle;
    reorient(state, body.angle);
    const s = Math.sin(body.angle);
    const c = Math.cos(body.angle);
    for (const pocket of state.pockets) {
      const { chamber } = pocket;
      const direction = chamber.type === "cup" ? -1 : 1;
      const thickness = state.step * (Math.abs(s) + Math.abs(c));
      const area = state.step ** 2;
      const heightAt = ({ x, y }) => body.y + s * x + c * y;
      // A connection controlling escape is the saddle where the face flood
      // first reaches the chamber. Project its actual position as the body tilts.
      pocket.lip = chamber.mouth.reduce((height, i) =>
        direction * Math.min(direction * height, direction * heightAt(state.cells[i])),
        direction === 1 ? Infinity : -Infinity);
      const cells = chamber.ids.map(i => {
        const { x, y } = state.cells[i];
        return { x: c * x - s * y, y: heightAt(state.cells[i]) };
      });
      const events = cells.flatMap(({ x, y }) => [
        { y: y - thickness / 2, da: area / thickness, x },
        { y: y + thickness / 2, da: -area / thickness, x },
      ]).sort((a, b) => a.y - b.y);
      let width = 0;
      let momentWidth = 0;
      let sum = 0;
      let moment = 0;
      let last = events[0].y;
      for (const event of events) {
        sum += width * (event.y - last);
        moment += momentWidth * (event.y - last);
        width += event.da;
        momentWidth += event.da * event.x;
        Object.assign(event, { area: sum, moment, width, momentWidth });
        last = event.y;
      }
      pocket.profile = events;
      pocket.totalArea = area * cells.length;
      pocket.totalMoment = cells.reduce((acc, cell) => acc + area * cell.x, 0);
      // Cells straddling the spill saddle are clipped to the chamber side.
      const atLip = above(pocket, pocket.lip);
      pocket.capacity = chamber.type === "sealed" ? pocket.totalArea
        : chamber.type === "cup" ? pocket.totalArea - atLip.area : atLip.area;
      pocket.water = Math.min(pocket.capacity, pocket.water);
    }
  }

  function above(pocket, y) {
    const profile = pocket.profile;
    if (y <= profile[0].y) return { area: 0, moment: 0 };
    if (y >= profile.at(-1).y) return { area: pocket.totalArea, moment: pocket.totalMoment };
    let low = 0;
    let high = profile.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (profile[middle].y <= y) low = middle;
      else high = middle;
    }
    const face = profile[low];
    const dy = y - face.y;
    return { area: Math.max(0, face.area + dy * face.width), moment: face.moment + dy * face.momentWidth };
  }

  function bisect(low, high, reached) {
    for (let i = 0; i < 26; i++) {
      const mid = (low + high) * 0.5;
      if (reached(mid)) high = mid;
      else low = mid;
    }
    return (low + high) * 0.5;
  }

  function cupWaterline(pocket) {
    if (pocket.water <= 1e-10) return pocket.profile.at(-1).y;
    if (pocket.water >= pocket.capacity - 1e-10) return pocket.lip;
    return bisect(pocket.lip, pocket.profile.at(-1).y,
      y => pocket.totalArea - above(pocket, y).area <= pocket.water);
  }

  function pressure(head) {
    return atmosphere + pascalsPerPitch * Math.max(0, head);
  }

  function evaluate(state, surface) {
    let area = 0;
    let moment = 0;
    const chambers = [];
    for (const pocket of state.pockets) {
      const { chamber, lip, capacity, profile, totalArea, totalMoment } = pocket;
      const wetMouth = surface < lip;
      const atBath = above(pocket, surface);
      let inner = lip;
      let pressurePa = atmosphere;
      let gasPV = atmosphere * capacity;
      let gasArea = capacity;
      let excluded = 0;
      let torqueArea = 0;
      let water = 0;
      let wetVolumeOffset;
      let status = "open";
      if (chamber.type === "cup") {
        inner = cupWaterline(pocket);
        water = pocket.water;
        gasArea = Math.max(0, capacity - water);
        const flooded = gasArea <= 1e-10;
        if (wetMouth && !flooded) {
          gasPV = Math.min(pocket.gas ?? atmosphere * gasArea, pressure(lip - surface) * gasArea);
          pressurePa = gasPV / gasArea;
        } else gasPV = atmosphere * gasArea;
        status = flooded ? "flooded" : wetMouth ? "overflow and bubble vent" : "atmospheric through mouth";
        const gasStart = Math.max(lip, surface);
        const belowStart = above(pocket, gasStart);
        const belowEnd = above(pocket, Math.max(gasStart, inner));
        excluded = belowEnd.area - belowStart.area;
        torqueArea = belowEnd.moment - belowStart.moment;
        const aboveBathWater = inner < surface ? Math.max(0, atBath.area - above(pocket, inner).area) : 0;
        const waterMoment = inner < surface ? atBath.moment - above(pocket, inner).moment : 0;
        wetVolumeOffset = excluded - aboveBathWater;
        area += wetVolumeOffset;
        moment += torqueArea - waterMoment;
      } else if (chamber.type === "bell") {
        status = wetMouth ? "liquid-sealed" : "atmospheric through mouth";
        if (wetMouth) {
          const bubbleLimit = pressure(lip - surface) * capacity;
          gasPV = Math.min(pocket.gas ?? gasPV, bubbleLimit);
          if ((pocket.gas ?? gasPV) > bubbleLimit + 1e-8) status = "bubble vent";
          inner = bisect(Math.max(profile[0].y, surface), lip,
            y => pressure(y - surface) * above(pocket, y).area >= gasPV);
          gasArea = above(pocket, inner).area;
          pressurePa = pressure(inner - surface);
        }
        const atInterface = above(pocket, inner);
        excluded = Math.max(0, atInterface.area - atBath.area);
        torqueArea = inner > surface ? atInterface.moment - atBath.moment : 0;
        wetVolumeOffset = excluded;
        area += excluded;
        moment += torqueArea;
      } else {
        status = "rigidly sealed";
        inner = profile.at(-1).y;
        excluded = totalArea - atBath.area;
        torqueArea = totalMoment - atBath.moment;
        wetVolumeOffset = excluded;
        area += excluded;
        moment += torqueArea;
      }
      chambers.push({ pocket, type: chamber.type, status, gasPV, gasArea, pressurePa, water,
        excluded, torqueArea, inner, lip, surface, capacity });
    }
    return { area, moment, chambers };
  }

  function exchange(state, surface, dt, gravity) {
    for (const entry of evaluate(state, surface).chambers) {
      const { pocket, lip, type, gasPV, capacity, water, gasArea } = entry;
      if (type !== "cup") {
        pocket.gas = gasPV;
        continue;
      }
      const head = Math.max(0, lip - surface);
      // A thin-lip overflow closure, per unit plate separation. Water going over
      // the sill falls into the lower pool. Rising gas can escape through the
      // same mouth as soon as it reaches the local bath pressure.
      const rate = weirCoefficient * (2 / 3) * Math.sqrt(2 * gravity) * head ** 1.5;
      pocket.water = Math.min(capacity, water + rate * dt);
      const remainingGas = capacity - pocket.water;
      pocket.gas = head > 0 ? Math.min(gasPV, pressure(head) * remainingGas) : atmosphere * gasArea;
    }
  }

  function draw(ctx, state, body, unit, colors, chambers) {
    for (const { pocket, gasArea, type, surface, inner, lip, water } of chambers) {
      const { chamber } = pocket;
      if (!chamber.path) {
        const path = new Path2D();
        const ordered = chamber.ids.map(i => state.cells[i]).sort((a, b) => a.i - b.i);
        const fringe = state.step * 0.22;
        for (let i = 0; i < ordered.length; i++) {
          const start = ordered[i];
          let end = start;
          while (ordered[i + 1]?.i === end.i + 1 && ordered[i + 1].y === end.y) end = ordered[++i];
          path.rect((start.x - state.step / 2 - fringe) * unit, (start.y - state.step / 2 - fringe) * unit,
            (end.x - start.x + state.step + 2 * fringe) * unit, (state.step + 2 * fringe) * unit);
        }
        chamber.path = path;
      }
      ctx.save();
      ctx.translate(body.x * unit, body.y * unit);
      ctx.rotate(body.angle);
      ctx.clip(chamber.path);
      ctx.rotate(-body.angle);
      ctx.translate(-body.x * unit, -body.y * unit);
      if (gasArea > 1e-8 && inner > surface) {
        ctx.fillStyle = colors.pocketGas;
        const start = type === "cup" ? Math.max(surface, lip) : surface;
        // Cover the stroke of the exterior interface where the chamber keeps
        // the bath out, including the upper half of the foreground line.
        const edge = start === surface ? Math.max(0.9, unit * 0.010) : 0;
        ctx.fillRect(0, start * unit - edge, ctx.canvas.width, (inner - start) * unit + edge);
      }
      if (type === "cup" && water > 1e-8 && inner < surface) {
        ctx.fillStyle = colors.waterLiquid;
        ctx.globalAlpha = 0.65;
        ctx.fillRect(0, inner * unit, ctx.canvas.width, (surface - inner) * unit);
        ctx.globalAlpha = 1;
      }
      if ((type === "bell" && inner > surface) || (type === "cup" && water > 1e-8 && gasArea > 1e-8)) {
        ctx.strokeStyle = colors.paper;
        ctx.lineWidth = Math.max(0.7, unit * 0.006);
        ctx.beginPath();
        ctx.moveTo(0, inner * unit);
        ctx.lineTo(ctx.canvas.width, inner * unit);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  root.TankAir = { create, reset, pose, evaluate, exchange, draw, atmosphere, pascalsPerPitch, metresPerPitch };
  if (typeof module !== "undefined") module.exports = root.TankAir;
})(globalThis);
