(function (root) {
  "use strict";

  const clamp = (n, max = 1) => Math.max(0, Math.min(n, max));
  const smooth = n => clamp(n) ** 2 * (3 - 2 * clamp(n));
  const flow = typeof module === "object" && module.exports ? require("./two-phase-flow.js") : root.TwoPhaseFlow;
  const vesselLiveBudgetMs = 7;
  const maximumVesselStep = 1 / 35;
  const tankDt = 1 / 25;
  const tankTimeScale = 1 / 4;
  const tankLiveBudgetMs = 12;
  // Absolute pressure in kPa. One digit pitch represents one metre of
  // elevation. A regulated 67 kPa gauge liquid supply feeds each roof slit.
  const atmosphere = 101.325;
  const supplyGauge = 67;
  // An air-permeable hydrophobic membrane vents to atmosphere. Its water
  // entry pressure exceeds the supply and the model's hydrostatic head.
  const membraneWaterEntryGauge = 100;
  const waterWeight = 9.81; // kPa per metre.
  const supplyResistance = 465000; // Pa per m/s at the reference aperture width.
  const referenceFeedWidth = 2 / 28; // metres, with one metre per digit pitch.
  const gasVentResistance = 5000; // Pa per m/s through the dry membrane.
  // A mixed outlet cell vents through its gas-occupied area. Treat a face
  // resolved as almost fully liquid as wet at this grid resolution.
  const ventWetThreshold = 0.90;
  const tankGravity = 9.81;
  const tankMetresPerPitch = 0.15;
  const tankAtmosphere = 101325;
  const tankWaterDensity = 997;
  const bodyDensity = 0.64; // Relative to water, including the low-mounted ballast.
  const vesselCache = new WeakMap();
  const tankCache = new WeakMap();

  function componentCells(active, columns) {
    const visited = new Uint8Array(active.length);
    const components = [];
    for (let i = 0; i < active.length; i++) {
      if (visited[i] || !active[i]) continue;
      const cells = [i];
      visited[i] = 1;
      for (let k = 0; k < cells.length; k++) {
        const cell = cells[k];
        for (const next of [cell - 1, cell + 1, cell - columns, cell + columns]) {
          if (!active[next] || visited[next]) continue;
          visited[next] = 1;
          cells.push(next);
        }
      }
      components.push(cells);
    }
    return components;
  }

  function sampleVesselCells(mask, left, top, cell, columns, rows) {
    const active = new Uint8Array(columns * rows);
    if (!mask.slots || typeof document === "undefined") {
      for (let row = 1; row < rows - 1; row++) {
        for (let col = 1; col < columns - 1; col++) {
          active[row * columns + col] = Number(mask.contains(left + (col + 0.5) * cell, top + (row + 0.5) * cell));
        }
      }
      return active;
    }

    // Sample each character in local ink coordinates. Identical translated
    // glyphs then have identical cell topology and port locations.
    const supersample = 4;
    const raster = document.createElement("canvas");
    const pad = cell * 2;
    raster.width = Math.ceil((mask.pitch + pad * 2) * supersample);
    raster.height = Math.ceil(rows * cell * supersample);
    const ctx = raster.getContext("2d", { willReadFrequently: true });
    ctx.scale(supersample, supersample);
    ctx.font = mask.font;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const glyphs = new Map();
    for (const slot of mask.slots) {
      if (slot.index === null) continue;
      let samples = glyphs.get(slot.char);
      if (!samples) {
        ctx.clearRect(0, 0, raster.width / supersample, raster.height / supersample);
        ctx.fillText(slot.char, pad, mask.baseline - top);
        const { data } = ctx.getImageData(0, 0, raster.width, raster.height);
        samples = [];
        const slotColumns = Math.ceil(mask.pitch / cell);
        for (let row = 1; row < rows - 1; row++) {
          const y = Math.floor((row + 0.5) * cell * supersample);
          for (let col = -1; col <= slotColumns; col++) {
            const x = Math.floor(((col + 0.5) * cell + pad) * supersample);
            if (data[(y * raster.width + x) * 4 + 3] > 42) samples.push(row * columns + col);
          }
        }
        glyphs.set(slot.char, samples);
      }
      const origin = Math.round((slot.left - left) / cell);
      for (const sample of samples) active[sample + origin] = 1;
    }
    return active;
  }

  function createVessel(mask) {
    const { bounds, pitch } = mask;
    const cell = Math.max(1.4, pitch / 28);
    const left = bounds.left - 2 * cell;
    const top = bounds.top - 2 * cell;
    const columns = 5 + Math.ceil(bounds.width / cell);
    const rows = 5 + Math.ceil(bounds.height / cell);
    const active = sampleVesselCells(mask, left, top, cell, columns, rows);

    // Distinguish the real exterior from the enclosed counters before
    // finding a mounting face for the gas outlet on each numeral.
    const exterior = new Uint8Array(active.length);
    const voids = Uint8Array.from(active, cell => Number(!cell));
    const outside = componentCells(voids, columns).find(cells => cells.includes(0));
    for (const i of outside) exterior[i] = 1;

    const volumes = componentCells(active, columns).map(cells => {
      cells.sort((a, b) => a - b);
      const highestRow = Math.floor(cells[0] / columns);
      const inlet = cells.filter(i => i < (highestRow + 1) * columns);
      const midpoint = inlet[Math.floor(inlet.length / 2)];
      const ports = inlet.filter(i => Math.abs(i - midpoint) <= 1);
      // The small separate breather opens on an upper exterior shoulder,
      // away from the liquid jet. Air reaches it only through actual fluid
      // cells. A glyph counter cannot become a vent.
      let outlet = null;
      let direction;
      let best = -Infinity;
      for (const i of cells) {
        const row = Math.floor(i / columns);
        const normalizedDepth = (row - highestRow) * cell / pitch;
        if (normalizedDepth < 0.10 || normalizedDepth > 0.38) continue;
        for (const [side, delta] of [["left", -1], ["right", 1]]) {
          if (!exterior[i + delta]) continue;
          const lateral = Math.abs((i % columns) - (midpoint % columns)) * cell / pitch;
          const score = lateral - 1.2 * Math.abs(normalizedDepth - 0.16);
          if (score > best) {
            best = score;
            outlet = i;
            direction = side;
          }
        }
      }
      if (outlet === null) {
        outlet = cells.at(-1);
        direction = "bottom";
      }
      return { ports, cells, outlet, direction, x: left + (midpoint % columns + 0.5) * cell,
        y: top + (highestRow + 0.5) * cell, highestRow };
    });
    volumes.sort((a, b) => a.x - b.x);
    const depth = new Float64Array(active.length);
    for (const [index, volume] of volumes.entries()) {
      volume.index = index;
      for (const i of volume.cells) depth[i] = (Math.floor(i / columns) - volume.highestRow) * cell / pitch;
    }
    const state = { active, columns, rows, volumes, depth, left, top, cell, spacing: cell / pitch, inletGauge: supplyGauge };
    resetVessel(state);
    return state;
  }

  function resetVessel(state) {
    const { columns, rows, spacing: dx, active, volumes } = state;
    // The glyph pitch is one metre. Drag represents depth-averaged losses
    // at the front and back plates of this planar vessel.
    state.cfd = flow.create({ columns, rows, dx, active, fill: 0, gravity: 9.81, drag: 14, viscosity: 0.000018,
      maximumIterations: 85 });
    state.water = state.cfd.water;
    state.initialGasMass = flow.inventory(state.cfd).gasMass;
    state.ports = [];
    for (const volume of volumes) {
      // The equivalent parallel conductance is that of the real feed orifice,
      // independent of how many complete numerical faces receive the liquid.
      const resistance = supplyResistance * volume.ports.length * dx / referenceFeedWidth;
      volume.feeds = volume.ports.map(cell => ({ cell, direction: "top", pressurePa: (atmosphere + state.inletGauge) * 1000,
        fill: 1, resistance }));
      volume.vent = { cell: volume.outlet, direction: volume.direction, pressurePa: atmosphere * 1000, fill: 0,
        gasOnly: true, wetThreshold: ventWetThreshold, resistance: gasVentResistance };
      state.ports.push(...volume.feeds, volume.vent);
      volume.rate = 0;
      volume.gasExhausted = 0;
      volume.gasExhaustRate = 0;
    }
  }

  function advanceVessel(state, elapsed, seek = true) {
    if (elapsed + 1e-9 < state.cfd.time) resetVessel(state);
    const stop = seek ? Infinity : performance.now() + vesselLiveBudgetMs;
    const { cfd, volumes } = state;
    while (elapsed - cfd.time > 1e-8 && performance.now() < stop) {
      const dt = flow.stableDt(cfd, maximumVesselStep);
      if (cfd.time + dt > elapsed + 1e-8) break;
      flow.step(cfd, dt, { ports: state.ports });
      for (const volume of volumes) {
        volume.rate = volume.feeds.reduce((sum, port) => sum + (cfd.portFlows.get(port)?.water ?? 0), 0) / dt;
        const escaped = -(cfd.portFlows.get(volume.vent)?.gas ?? 0);
        volume.gasExhausted += escaped;
        volume.gasExhaustRate = escaped / dt;
      }
    }
  }

  function observeVessel(state) {
    const { volumes, columns, active, cfd, water } = state;
    const gasCells = Uint8Array.from(active, (cell, i) => cell && water[i] < 1 - 0.03);
    const digitIndex = new Int32Array(active.length);
    for (const volume of volumes) for (const i of volume.cells) digitIndex[i] = volume.index;
    const pockets = componentCells(gasCells, columns).map(cells => {
      const digit = digitIndex[cells[0]], chamber = volumes[digit];
      let volume = 0, mass = 0, x = 0, y = 0;
      for (const i of cells) {
        const air = 1 - water[i];
        volume += air;
        mass += cfd.gasMass[i];
        x += (i % columns) * air;
        y += Math.floor(i / columns) * air;
      }
      const vented = water[chamber.outlet] < ventWetThreshold && cells.includes(chamber.outlet);
      return { digit, volume, mass, vented, pressure: mass * flow.airConstant / (volume * cfd.cellVolume * 1000),
        xCell: x / volume, yCell: y / volume };
    });
    return { pockets, inventory: flow.inventory(cfd) };
  }

  function createTank(mask, width, height) {
    const geo = root.CoupledMotion.glyphGeometry(mask);
    const unit = geo.pitch;
    const slots = mask.slots.filter(slot => slot.index !== null);
    const rest = height * 0.73 / unit;
    const bottom = rest + 0.15;
    const bodies = geo.glyphs.map((glyph, i) => {
      const slot = slots[i];
      const spacing = Math.max(1, Math.round(unit / 31));
      const points = [];
      const x = glyph.x / unit;
      const ballastOffset = Math.max(0.27, (glyph.bottom - glyph.y) / unit - 0.13);
      const massOriginY = glyph.y / unit + ballastOffset;
      for (let py = Math.floor(mask.bounds.top - spacing); py <= mask.bounds.bottom + spacing; py += spacing) {
        for (let px = Math.ceil(slot.left); px < slot.right; px += spacing) {
          if (mask.contains(px, py)) points.push([(px + 0.5) / unit - x, (py + 0.5) / unit - massOriginY]);
        }
      }
      const support = supportHull(mask, slot, x, massOriginY, unit);
      const shoeTop = Math.max(...support.map(p => p[1])) - 0.004;
      const shoeLeft = Math.min(-0.16, glyph.footX / unit - x - 0.037);
      const shoeRight = Math.max(0.16, glyph.footX / unit - x + 0.037);
      const foot = shoeTop + 0.019;
      support.push([shoeLeft, foot], [shoeRight, foot]);
      // Combine a uniformly light glyph with ballast centered in its thin shoe.
      const spacingUnits = spacing / unit;
      const shoeArea = (shoeRight - shoeLeft) * (foot - shoeTop);
      const area = points.length * spacingUnits ** 2 + shoeArea;
      const mass = bodyDensity * area;
      const shoeCenterY = 0.5 * (shoeTop + foot);
      const ballastFraction = ballastOffset / (ballastOffset + shoeCenterY);
      const shoeWidth = shoeRight - shoeLeft;
      const inertia = mass * ((1 - ballastFraction) * (glyph.radius2 / unit ** 2 + ballastOffset ** 2)
        + ballastFraction * (shoeCenterY ** 2 + shoeWidth ** 2 / 12));
      const initialY = rest - foot;
      const splay = 0.10;
      const moorings = [shoeLeft, shoeRight].map((localX, index) => ({
        localX, anchorX: x + localX + (index ? splay : -splay),
        length: Math.hypot(bottom - rest + 0.028, splay), tension: 0
      }));
      const rasterRadius = tankMetresPerPitch * Math.max(...support.map(([px, py]) => Math.hypot(px, py)));
      function contains(localX, localY) {
        const px = localX / tankMetresPerPitch, py = localY / tankMetresPerPitch;
        if (px >= shoeLeft && px <= shoeRight && py >= shoeTop && py <= foot) return true;
        const sx = (x + px) * unit;
        return sx >= slot.left && sx < slot.right && mask.contains(sx, (massOriginY + py) * unit);
      }
      return { glyph, support, area, mass, inertia, rasterRadius, contains,
        originX: x, originY: massOriginY, y0: initialY, x, y: initialY,
        shoeLeft, shoeRight, shoeTop, shoeArea, attachY: foot, moorings,
        angle: 0, vx: 0, vy: 0, spin: 0, tension: 0, floorContact: true };
    });
    const span = width / unit;
    const fullHeight = Math.min(bottom - 0.12, height * 0.59 / unit);
    const volumeTarget = span * fullHeight - bodies.reduce((area, body) => area + body.area, 0);
    const tank = { geo, unit, span, rest, bottom, bodies,
      volumeTarget: volumeTarget * tankMetresPerPitch ** 2, step: 0, rasterChanges: 0 };
    resetTankFluid(tank);
    return tank;
  }

  function supportHull(mask, slot, x, y, unit) {
    const points = [];
    for (let py = Math.max(0, mask.bounds.top - 4); py <= mask.bounds.bottom + 4; py++) {
      let first = Math.ceil(slot.left);
      let last = Math.ceil(slot.right) - 1;
      while (first <= last && !mask.contains(first, py)) first++;
      if (first > last) continue;
      while (last > first && !mask.contains(last, py)) last--;
      points.push([first / unit - x, (py + 1) / unit - y], [(last + 1) / unit - x, (py + 1) / unit - y]);
    }
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const chain = list => {
      const hull = [];
      for (const p of list) {
        while (hull.length >= 2) {
          const [a, b] = hull.slice(-2);
          if ((b[0] - a[0]) * (p[1] - b[1]) - (b[1] - a[1]) * (p[0] - b[0]) > 0) break;
          hull.pop();
        }
        hull.push(p);
      }
      return hull.slice(0, -1);
    };
    return [...chain(points), ...chain(points.reverse())];
  }

  function physicalTankBodies(tank) {
    return tank.bodies.map(body => ({
      x: body.x * tankMetresPerPitch,
      y: body.y * tankMetresPerPitch,
      vx: body.vx * tankMetresPerPitch,
      vy: body.vy * tankMetresPerPitch,
      angle: body.angle,
      spin: body.spin,
      contains: body.contains,
      rasterRadius: body.rasterRadius
    }));
  }

  function resetTankFluid(tank) {
    const columns = 72;
    const rows = Math.round(columns * tank.bottom / tank.span);
    const dx = tank.span * tankMetresPerPitch / columns;
    const dy = tank.bottom * tankMetresPerPitch / rows;
    const coupling = root.TankFluid.createCoupling(columns, rows, dx, dy);
    root.TankFluid.rasterize(coupling, physicalTankBodies(tank));
    coupling.owners.set(coupling.nextOwners);
    const mesh = root.TankALEMesh.create({ columns, rows, dx, dy,
      owners: coupling.owners, bodies: physicalTankBodies(tank) });
    const ale = root.TankALETransport.create(mesh);
    const fluid = { ...mesh, water: ale.water, gasMass: ale.gasMass, pressure: ale.pressure, time: 0 };
    const pressure = root.TankALEPressure.create({ ...mesh, water: ale.water,
      gasMass: ale.gasMass, pressure: ale.pressure });
    const roof = mesh.faces.filter(face => face.side === "top");
    const pumps = mesh.faces.filter(face => face.side === "bottom");
    for (const face of roof) face.port = { pressurePa: tankAtmosphere, fill: 0, gasOnly: true };
    for (const face of pumps) face.port = { inflow: 0, fill: 1 };
    for (let i = 0; i < fluid.pressure.length; i++) {
      if (!fluid.active[i]) continue;
      fluid.pressure[i] = tankAtmosphere * Math.exp(tankGravity * mesh.centerY[i] / root.TwoPhaseFlow.airConstant);
      fluid.gasMass[i] = mesh.area[i] * fluid.pressure[i] / root.TwoPhaseFlow.airConstant;
    }
    root.TankALEMomentum.attach(ale);
    const initialGas = fluid.gasMass.reduce((sum, mass) => sum + mass, 0);
    Object.assign(tank, { coupling, fluid, ale, pressure, pumps, roof, step: 0, aleLayer: null, interfaceTime: null, stepFailure: null,
      initialGas, load: tank.bodies.map(() => ({ x: 0, y: 0, torque: 0, faces: 0 })) });
  }

  function contact(body, nx, ny, rx, ry, overlap, friction = 0) {
    const lever = rx * ny - ry * nx;
    const mobility = 1 / body.mass + lever ** 2 / body.inertia;
    if (overlap > 0) {
      const shift = overlap / mobility;
      body.x += nx * shift / body.mass;
      body.y += ny * shift / body.mass;
      body.angle += lever * shift / body.inertia;
    }
    const speed = nx * body.vx + ny * body.vy + lever * body.spin;
    if (speed >= 0) return 0;
    const impulse = -speed / mobility;
    body.vx += nx * impulse / body.mass;
    body.vy += ny * impulse / body.mass;
    body.spin += lever * impulse / body.inertia;
    if (friction) {
      const tangent = -ny * body.vx + nx * body.vy + (rx * nx + ry * ny) * body.spin;
      const tangentLever = rx * nx + ry * ny;
      const maxFriction = friction * impulse;
      const free = -tangent / (1 / body.mass + tangentLever ** 2 / body.inertia);
      const drag = Math.max(-maxFriction, Math.min(maxFriction, free));
      body.vx -= ny * drag / body.mass;
      body.vy += nx * drag / body.mass;
      body.spin += tangentLever * drag / body.inertia;
    }
    return impulse;
  }

  function rotated(body, x, y) {
    const c = Math.cos(body.angle);
    const s = Math.sin(body.angle);
    return [c * x - s * y, s * x + c * y];
  }

  function constrain(tank, body, dt) {
    const outline = body.support.map(p => rotated(body, ...p));
    const deepest = outline.reduce((a, b) => a[1] >= b[1] ? a : b);
    const [rxFloor, ryFloor] = deepest;
    const penetration = body.y + ryFloor - tank.rest;
    if (penetration >= -1e-7) {
      contact(body, 0, -1, rxFloor, ryFloor, penetration, 0.55);
      body.floorContact = true;
    }
    for (const side of [-1, 1]) {
      const wall = side < 0 ? 0 : tank.span;
      const extent = outline.reduce((a, b) => (a[0] - b[0]) * side > 0 ? a : b);
      const overlap = side * (body.x + extent[0] - wall);
      if (overlap > 0) contact(body, -side, 0, ...extent, overlap);
    }

    for (const mooring of body.moorings) {
      const [rx, ry] = rotated(body, mooring.localX, body.attachY);
      const dx = body.x + rx - mooring.anchorX;
      const dy = body.y + ry - tank.bottom;
      const distance = Math.hypot(dx, dy);
      if (distance < mooring.length - 1e-7) continue;
      const force = contact(body, -dx / distance, -dy / distance, rx, ry, distance - mooring.length) / dt;
      mooring.tension += force;
      body.tension += force;
    }
  }

  function tankBodyPressure(tank) {
    const loads = tank.bodies.map(() => ({ x: 0, y: 0, torque: 0, faces: 0 }));
    for (const { a, body, gx, gy, spin } of tank.ale.mesh.faces) {
      if (body < 0) continue;
      const pressure = tank.fluid.pressure[a] - tankAtmosphere;
      loads[body].x += pressure * gx;
      loads[body].y += pressure * gy;
      loads[body].torque += pressure * spin;
      loads[body].faces++;
    }
    return loads;
  }

  function proposeTankMotion(tank, dt, adapters) {
    const { faces } = tank.ale.mesh;
    const scale = tankWaterDensity * tankMetresPerPitch ** 2;
    for (const [index, link] of adapters.entries()) {
      const body = tank.bodies[index], load = tank.load[index];
      link.mass = body.mass * scale;
      link.inertia = body.inertia * scale * tankMetresPerPitch ** 2;
      link.omega = link.spin;
      const downward = link.mass * tankGravity + load.y;
      const contactX = (load.torque + body.attachY * tankMetresPerPitch * load.x) / downward;
      link.fixed = body.floorContact && !body.vx && !body.vy && !body.spin
        && downward > 0 && Math.abs(load.x) <= 0.55 * downward
        && contactX >= body.shoeLeft * tankMetresPerPitch && contactX <= body.shoeRight * tankMetresPerPitch;
      if (!link.fixed) link.vy += tankGravity * dt;
    }
    const forceCorrection = adapters.map(() => ({ x: 0, y: 0, torque: 0 }));
    for (const face of faces) {
      if (face.body < 0) continue;
      const rho = tank.fluid.water[face.a] * tankWaterDensity
        + tank.fluid.gasMass[face.a] / tank.ale.mesh.area[face.a];
      const head = rho * tankGravity * face.distance * face.ny;
      const correction = forceCorrection[face.body];
      correction.x += face.gx * head;
      correction.y += face.gy * head;
      correction.torque += face.spin * head;
    }
    for (const [index, link] of adapters.entries()) {
      const fix = forceCorrection[index];
      if (link.fixed) continue;
      link.vx += dt * fix.x / link.mass;
      link.vy += dt * fix.y / link.mass;
      link.omega += dt * fix.torque / link.inertia;
    }
  }

  function tankFluidStep(tank, dt) {
    const { ale, fluid, pressure, pumps, roof } = tank;
    const { faces } = ale.mesh;
    const ramp = clamp((fluid.time / tankTimeScale - 2) / 3);
    const flow = fluid.time < 53 * tankTimeScale
      ? tank.volumeTarget * smooth(ramp) / (49.5 * tankTimeScale) : 0;
    for (const face of pumps) face.port.inflow = flow / pumps.length;
    for (const face of roof) face.port.pressurePa = fluid.water[face.a] < 0.97 ? tankAtmosphere : undefined;

    const before = tank.bodies.map(body => ({ ...body, moorings: body.moorings.map(mooring => ({ ...mooring })) }));
    const previous = physicalTankBodies(tank);
    const prior = faces.map(face => [face.flux, face.relativeFlux]);
    const priorPressure = fluid.pressure.slice();
    root.TankALEMesh.advance(ale.mesh, previous);
    root.TankALEMomentum.predict(ale, dt, tankGravity);
    const prediction = faces.map(face => face.flux);
    proposeTankMotion(tank, dt, previous);
    const moving = previous.some(body => !body.fixed);
    root.TankALEPressure.project(pressure, dt, { bodies: previous, coupleBodies: moving });
    if (moving) {
      tank.bodies.forEach((body, index) => {
        const link = previous[index];
        if (link.fixed) return;
        body.vx = link.vx / tankMetresPerPitch;
        body.vy = link.vy / tankMetresPerPitch;
        body.spin = link.omega;
        body.x += body.vx * dt;
        body.y += body.vy * dt;
        body.angle += body.spin * dt;
        body.floorContact = false;
        body.tension = 0;
        for (const mooring of body.moorings) mooring.tension = 0;
        for (let i = 0; i < 7; i++) constrain(tank, body, dt);
      });
    }
    const next = physicalTankBodies(tank);
    const geometry = !moving || root.TankALEMesh.advance(ale.mesh, next);
    if (geometry && moving) {
      // Contact can change the wall motion after the implicit pressure solve.
      // Correct the earlier predicted fluid flux against exact swept volumes.
      const predictorPressure = fluid.pressure.slice();
      fluid.pressure.set(priorPressure);
      faces.forEach((face, i) => { face.flux = prediction[i]; });
      root.TankALEPressure.project(pressure, dt, { coupleBodies: false, guessPressure: predictorPressure });
    }
    const validPressure = fluid.pressure.every((value, i) => !fluid.active[i] || Number.isFinite(value) && value > 0);
    const transported = geometry && validPressure && root.TankALETransport.transport(ale, dt);
    if (!transported) {
      tank.failedStage = !geometry ? `deformation ${JSON.stringify(ale.mesh.rejected)}` : !validPressure ? "pressure"
        : `transport ${JSON.stringify(ale.badLiquidCell)}`;
      tank.bodies.forEach((body, i) => Object.assign(body, before[i]));
      if (moving && geometry) root.TankALEMesh.advance(ale.mesh, physicalTankBodies(tank));
      faces.forEach((face, i) => { [face.flux, face.relativeFlux] = prior[i]; });
      fluid.pressure.set(priorPressure);
      return false;
    }
    tank.load = tankBodyPressure(tank);
    fluid.time += dt;
    return true;
  }

  function advanceTank(tank, elapsed, seek) {
    const target = Math.floor(elapsed / tankDt + 1e-8);
    if (target < tank.step || (seek && target * tankDt < tank.fluid.time - 1e-9)) {
      for (const body of tank.bodies) {
        Object.assign(body, { x: body.originX, y: body.y0, angle: 0,
          vx: 0, vy: 0, spin: 0, tension: 0, floorContact: true });
        for (const mooring of body.moorings) mooring.tension = 0;
      }
      resetTankFluid(tank);
    }
    if (tank.fluid.time < 2 * tankTimeScale) {
      tank.step = Math.min(target, Math.floor(2 * tankTimeScale / tankDt));
      tank.fluid.time = tank.step * tankDt;
      tank.load = tankBodyPressure(tank);
    }
    const deadline = seek ? Infinity : performance.now() + tankLiveBudgetMs;
    while (tank.step < target) {
      const finish = (tank.step + 1) * tankDt;
      while (tank.fluid.time < finish - 1e-9) {
        const remaining = finish - tank.fluid.time;
        let dt = root.TankALEMomentum.stableStep(tank.ale, Math.min(0.02, remaining));
        while (!tankFluidStep(tank, dt)) {
          dt *= 0.5;
          if (dt < 1e-5) {
            tank.stepFailure = `Moving mesh pressure/transport failed at ${tank.fluid.time.toFixed(3)} model s (${tank.failedStage})`;
            return false;
          }
        }
        if (!seek && tank.fluid.time < finish - 1e-9 && performance.now() >= deadline) return false;
      }
      tank.step++;
      if (!seek && performance.now() >= deadline) break;
    }
    return tank.step === target;
  }

  function tankInterface(fluid, unit, tank) {
    const { columns, rows, active, water } = fluid;
    const scale = unit / tankMetresPerPitch;
    const { centerX, centerY } = tank.ale.mesh;
    const path = new Path2D();
    for (let row = 0; row + 1 < rows; row++) {
      for (let col = 0; col + 1 < columns; col++) {
        const a = row * columns + col, b = a + 1, c = a + columns + 1, d = a + columns;
        if (!active[a] || !active[b] || !active[c] || !active[d]) continue;
        const f = [water[a], water[b], water[c], water[d]];
        if (f.every(value => value < 0.5) || f.every(value => value >= 0.5)) continue;
        const positions = [a, b, c, d].map(cell => [centerX[cell] * scale, centerY[cell] * scale]);
        const crossings = [];
        for (let edge = 0; edge < 4; edge++) {
          const next = (edge + 1) % 4;
          if ((f[edge] >= 0.5) === (f[next] >= 0.5)) continue;
          const weight = (0.5 - f[edge]) / (f[next] - f[edge]);
          const [x, y] = positions[edge];
          crossings.push([x + weight * (positions[next][0] - x), y + weight * (positions[next][1] - y)]);
        }
        if (crossings.length === 2) {
          path.moveTo(...crossings[0]);
          path.lineTo(...crossings[1]);
        } else if (crossings.length === 4) {
          const centerWet = f.reduce((sum, value) => sum + value, 0) >= 2;
          const adjacent = centerWet === (f[0] >= 0.5);
          for (const [first, last] of adjacent ? [[0, 1], [2, 3]] : [[0, 3], [1, 2]]) {
            path.moveTo(...crossings[first]);
            path.lineTo(...crossings[last]);
          }
        }
      }
    }
    return path;
  }

  function drawTankFluids(ctx, tank, colors) {
    const chambers = root.TankALEView.draw(ctx, tank, tank.unit / tankMetresPerPitch, colors);
    if (tank.interfaceTime !== tank.fluid.time) {
      tank.interface = tankInterface(tank.fluid, tank.unit, tank);
      tank.interfaceTime = tank.fluid.time;
    }
    ctx.strokeStyle = colors.paper;
    ctx.lineWidth = Math.max(0.8, tank.unit * 0.008);
    ctx.globalAlpha = 0.72;
    ctx.stroke(tank.interface);
    ctx.globalAlpha = 1;
    return chambers;
  }

  function line(ctx, ax, ay, bx, by) {
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
  }

  function nozzle(ctx, x, y, end, width, colors, flowing) {
    ctx.strokeStyle = colors.cyanDim;
    ctx.lineWidth = width + 2;
    ctx.beginPath();
    line(ctx, x, y, x, end);
    ctx.stroke();
    ctx.strokeStyle = flowing ? colors.cyan : colors.ink;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  function rgbChannels(hex) {
    return [1, 3, 5].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16));
  }

  function vesselAirColor(colors) {
    const dark = rgbChannels(colors.ink);
    const gas = rgbChannels(colors.pocketGas ?? colors.sand);
    return dark.map((value, index) => Math.round(value + (gas[index] - value) * 0.32));
  }

  function drawVesselField(state, colors) {
    const { paint, raster, fractions, water, active, left, top, leftPx, topPx, columns, rows, cell } = state;
    const air = vesselAirColor(colors);
    const liquid = rgbChannels(colors.waterLiquid ?? colors.blue);
    const { data } = fractions;
    for (let i = 0; i < active.length; i++) {
      const fraction = active[i] ? clamp(water[i]) : 0;
      for (let c = 0; c < 3; c++) {
        data[i * 4 + c] = air[c] + (liquid[c] - air[c]) * fraction;
      }
      data[i * 4 + 3] = 255;
    }
    raster.getContext("2d").putImageData(fractions, 0, 0);
    paint.imageSmoothingEnabled = true;
    paint.drawImage(raster, left - leftPx, top - topPx, columns * cell, rows * cell);

    paint.strokeStyle = colors.phaseFront ?? colors.paper;
    paint.globalAlpha = 0.85;
    paint.lineWidth = Math.max(0.6, cell * 0.13);
    paint.beginPath();
    for (let y = 0; y < rows - 1; y++) {
      for (let x = 0; x < columns - 1; x++) {
        const i = y * columns + x;
        const corners = [i, i + 1, i + columns + 1, i + columns];
        if (corners.some(index => !active[index])) continue;
        const samples = corners.map(index => water[index]);
        const upper = Math.max(...samples);
        const lower = Math.min(...samples);
        if (upper < 0.5 || lower >= 0.5) continue;
        const crossings = [];
        const xs = [x + 0.5, x + 1.5, x + 1.5, x + 0.5];
        const ys = [y + 0.5, y + 0.5, y + 1.5, y + 1.5];
        for (let j = 0; j < 4; j++) {
          const next = (j + 1) % 4;
          if ((samples[j] >= 0.5) === (samples[next] >= 0.5)) continue;
          const a = (0.5 - samples[j]) / (samples[next] - samples[j]);
          crossings.push([left - leftPx + (xs[j] + a * (xs[next] - xs[j])) * cell,
            top - topPx + (ys[j] + a * (ys[next] - ys[j])) * cell]);
        }
        if (crossings.length === 4 && (samples.reduce((sum, value) => sum + value, 0) >= 2) === (samples[0] >= 0.5)) {
          crossings.push(crossings.shift());
        }
        for (let j = 0; j + 1 < crossings.length; j += 2) line(paint, ...crossings[j], ...crossings[j + 1]);
      }
    }
    paint.stroke();
    paint.globalAlpha = 1;
  }

  function drawVessel({ ctx, fg, mask, w, progress, geometry, seek }, colors) {
    let state = vesselCache.get(mask);
    if (!state) {
      state = createVessel(mask);
      state.canvas = document.createElement("canvas");
      state.leftPx = Math.floor(state.left);
      state.topPx = Math.floor(state.top);
      state.canvas.width = Math.ceil(state.left + state.columns * state.cell) - state.leftPx;
      state.canvas.height = Math.ceil(state.top + state.rows * state.cell) - state.topPx;
      state.paint = state.canvas.getContext("2d");
      state.raster = document.createElement("canvas");
      state.raster.width = state.columns;
      state.raster.height = state.rows;
      state.fractions = state.raster.getContext("2d").createImageData(state.columns, state.rows);
      vesselCache.set(mask, state);
    }
    const time = progress * 60;
    advanceVessel(state, time, seek);
    const { paint, canvas, water, active, left, top, leftPx, topPx, columns, cell } = state;
    paint.clearRect(0, 0, canvas.width, canvas.height);
    drawVesselField(state, colors);
    let amount = 0;
    let outsideAmount = 0;
    for (let i = 0; i < active.length; i++) {
      amount += water[i];
      if (!active[i]) outsideAmount += water[i];
    }
    paint.globalCompositeOperation = "destination-in";
    paint.drawImage(mask.canvas, -leftPx, -topPx);
    paint.globalCompositeOperation = "source-over";

    ctx.save();
    ctx.font = mask.font;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.globalAlpha = 0.34;
    ctx.fillStyle = colors.paper;
    ctx.fillText(mask.text, w / 2, mask.baseline);
    ctx.globalAlpha = 1;
    ctx.drawImage(canvas, leftPx, topPx);
    ctx.lineWidth = Math.max(0.9, mask.pitch * 0.008);
    ctx.strokeStyle = colors.outline ?? colors.cyan;
    ctx.strokeText(mask.text, w / 2, mask.baseline);
    ctx.restore();

    const overlay = fg || ctx;
    overlay.save();
    for (const volume of state.volumes) {
      const flowing = volume.rate > 1e-4;
      const neck = Math.max(2, mask.pitch * 0.024);
      const end = volume.y - mask.pitch * 0.060;
      nozzle(overlay, volume.x, end - mask.pitch * 0.18, end, neck, colors, flowing);
      if (!flowing) continue;
      overlay.strokeStyle = colors.waterLiquid ?? colors.cyan;
      overlay.lineWidth = neck * 0.64;
      overlay.beginPath();
      line(overlay, volume.x, end, volume.x, volume.y);
      overlay.stroke();
    }
    for (const volume of state.volumes) {
      const dx = volume.direction === "left" ? -1 : volume.direction === "right" ? 1 : 0;
      const dy = volume.direction === "bottom" ? 1 : 0;
      const x = left + (volume.outlet % columns + 0.5 + dx * 0.5) * cell;
      const y = top + (Math.floor(volume.outlet / columns) + 0.5 + dy * 0.5) * cell;
      const length = mask.pitch * 0.107;
      const wet = water[volume.outlet] >= ventWetThreshold;
      const endX = x + dx * length;
      const endY = y + dy * length;
      overlay.strokeStyle = wet ? colors.cyanDim : colors.pocketGas ?? colors.sand;
      overlay.lineWidth = Math.max(0.85, cell * 0.24);
      overlay.beginPath();
      line(overlay, x - dx * cell * 0.5, y - dy * cell * 0.5, endX, endY);
      // Two transverse marks distinguish the membrane from an open pipe.
      for (const offset of [0, cell * 0.43]) {
        const px = endX + dx * offset, py = endY + dy * offset;
        line(overlay, px - dy * cell * 0.9, py - dx * cell * 0.9,
          px + dy * cell * 0.9, py + dx * cell * 0.9);
      }
      overlay.stroke();
      if (volume.gasExhaustRate > 0.0002) {
        const phase = (time * 2.3) % 1;
        overlay.fillStyle = colors.pocketGas ?? colors.sand;
        for (const offset of [phase, (phase + 0.5) % 1]) {
          overlay.globalAlpha = (1 - offset) * 0.92;
          overlay.beginPath();
          overlay.arc(endX + dx * offset * length * 0.85, endY + dy * offset * length * 0.85,
            Math.max(0.9, cell * 0.23), 0, 2 * Math.PI);
          overlay.fill();
        }
        overlay.globalAlpha = 1;
      }
    }
    overlay.restore();
    const capacity = state.volumes.reduce((count, volume) => count + volume.cells.length, 0);
    const { pockets, inventory } = observeVessel(state);
    const waterResidualM3 = inventory.waterVolume - inventory.waterIn + inventory.waterOut;
    const gasResidualKg = inventory.gasMass - state.initialGasMass - inventory.gasIn + inventory.gasOut;
    const trapped = pockets.filter(pocket => !pocket.vented);
    const maxGauge = Math.max(0, ...trapped.map(p => p.pressure - atmosphere));
    const dryOutlets = state.volumes.filter(volume => water[volume.outlet] < ventWetThreshold).length;
    const maximumLiquidHeadAtOutlet = Math.max(...state.volumes.map(volume =>
      state.inletGauge + waterWeight * state.depth[volume.outlet]));
    const trappedVolume = trapped.reduce((sum, pocket) => sum + pocket.volume, 0);
    if (geometry) geometry.wall = mask;
    return {
      values: { capacity, amount, outsideAmount, massResidual: waterResidualM3 / state.cfd.cellVolume,
        occupiedFraction: amount / capacity, inletCount: state.volumes.length, outletCount: state.volumes.length,
        outletType: "atmospheric-hydrophobic-membrane", dryOutlets,
        membraneWaterEntryGaugeKPa: membraneWaterEntryGauge, maximumLiquidHeadAtOutlet,
        perDigitOutlet: state.volumes.map(volume => ({
          flooded: water[volume.outlet] >= ventWetThreshold,
          gasExhausted: volume.gasExhausted,
          direction: volume.direction,
          vesselCells: volume.cells.length,
          inletFaceCount: volume.feeds.length,
          physicalFeedWidthM: referenceFeedWidth,
          ventBelowInletM: state.depth[volume.outlet],
          gasExhaustRate: volume.gasExhaustRate, liquidDischarge: 0
        })),
        escapedGasMass: state.volumes.reduce((sum, volume) => sum + volume.gasExhausted, 0),
        gasBoundaryInKg: inventory.gasIn, gasBoundaryOutKg: inventory.gasOut, perDigitFill: state.volumes.map(v =>
          v.cells.reduce((sum, i) => sum + water[i], 0) / v.cells.length),
        cellSizePx: cell, airModel: "isothermal-air-water-volume-fraction", geometry: "smooth-numeral-mask",
        gasPressureMaxKPa: maxGauge + atmosphere, supplyGaugeKPa: state.inletGauge,
        retainedAirFraction: trappedVolume / capacity, gasMassResidual: gasResidualKg,
        gasPockets: trapped,
        waterVolumeM3: inventory.waterVolume, gasMassKg: inventory.gasMass, waterResidualM3, gasResidualKg,
        maximumSpeedMPerS: state.cfd.maximumSpeed, fractionError: state.cfd.fractionError,
        pressureResidual: state.cfd.pressureResidual, solvedThroughSeconds: state.cfd.time,
        perDigitAir: state.volumes.map(({ index, cells, rate }) => ({
          retainedFraction: trapped.filter(p => p.digit === index).reduce((sum, p) => sum + p.volume, 0) / cells.length,
          inletRateFraction: rate / (cells.length * state.cfd.cellVolume)
        })),
        inletRate: state.volumes.reduce((sum, v) => sum + v.rate, 0) / state.cfd.cellVolume },
      readout: `TWO-PHASE FLOW · WATER + COMPRESSIBLE AIR\nWATER ${(100 * amount / capacity).toFixed(0)}% · TRAPPED AIR ${(100 * trappedVolume / capacity).toFixed(0)}%\n${dryOutlets}/${state.volumes.length} DRY MEMBRANE VENTS · AIR +${maxGauge.toFixed(1)} KPA · SUPPLY +${state.inletGauge} KPA`,
      legend: { title: "Numeral filling", keys: [["square", colors.waterLiquid ?? colors.blue, "Water"], ["square", `rgb(${vesselAirColor(colors).join(",")})`, "Air"],
        ["outline", colors.outline ?? colors.cyan, "Vessel wall"], ["line", colors.phaseFront ?? colors.paper, "Water–air interface"],
        ["line", colors.pocketGas ?? colors.sand, "Gas-only membrane vent"]],
        note: time - state.cfd.time > 0.5 ? `Solved ${state.cfd.time.toFixed(0)} of ${time.toFixed(0)} s` : undefined }
    };
  }

  function drawChain(ctx, body, mooring, bottom, unit, colors) {
    const [rx, ry] = rotated(body, mooring.localX, body.attachY);
    const ax = mooring.anchorX;
    const ay = bottom;
    const bx = body.x + rx;
    const by = body.y + ry;
    const distance = Math.hypot(bx - ax, by - ay);
    const bow = 0.5 * Math.sqrt(Math.max(0, mooring.length ** 2 - distance ** 2));
    const mx = (ax + bx) / 2 + bow * (ay - by) / Math.max(0.01, distance);
    const my = (ay + by) / 2 + bow * (bx - ax) / Math.max(0.01, distance);
    ctx.strokeStyle = colors.orange;
    ctx.lineWidth = Math.max(1.25, unit * 0.014);
    ctx.setLineDash([unit * 0.022, unit * 0.013]);
    ctx.beginPath();
    ctx.moveTo(ax * unit, ay * unit);
    ctx.lineTo(mx * unit, my * unit);
    ctx.lineTo(bx * unit, by * unit);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = colors.orange;
    for (const [x, y] of [[ax, ay], [bx, by]]) {
      ctx.beginPath();
      ctx.arc(x * unit, y * unit, Math.max(1.5, unit * 0.013), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawTank({ ctx, mask, w, h, progress, geometry, seek }, colors) {
    if (!tankCache.has(mask)) tankCache.set(mask, createTank(mask, w, h));
    const tank = tankCache.get(mask);
    const displayTime = progress * 60;
    const requestedTime = displayTime * tankTimeScale;
    advanceTank(tank, requestedTime, seek);
    const time = tank.fluid.time;
    const { unit, geo, bottom, rest } = tank;
    ctx.save();
    const chambers = drawTankFluids(ctx, tank, colors);
    ctx.strokeStyle = colors.cyanDim;
    ctx.lineWidth = Math.max(1.2, unit * 0.015);
    ctx.beginPath();
    line(ctx, 0, bottom * unit, w, bottom * unit);
    for (const body of tank.bodies) {
      const center = body.originX * unit;
      const base = rest * unit;
      line(ctx, center - unit * 0.22, base, center + unit * 0.19, base);
      line(ctx, center - unit * 0.19, base, center - unit * 0.23, bottom * unit);
      line(ctx, center + unit * 0.16, base, center + unit * 0.21, bottom * unit);
    }
    ctx.stroke();
    for (const body of tank.bodies) {
      ctx.save();
      ctx.translate(body.x * unit, body.y * unit);
      ctx.rotate(body.angle);
      ctx.fillStyle = colors.ink;
      ctx.strokeStyle = colors.paper;
      ctx.lineWidth = Math.max(0.7, unit * 0.005);
      const shoe = [body.shoeLeft * unit, body.shoeTop * unit,
        (body.shoeRight - body.shoeLeft) * unit, (body.attachY - body.shoeTop) * unit];
      ctx.fillRect(...shoe);
      ctx.strokeRect(...shoe);
      ctx.translate(-body.originX * unit, -body.originY * unit);
      // Rigid material covers the bath. The void paint comes from the solver.
      root.CoupledMotion.plate(ctx, geo, body.glyph, { cyan: colors.outline ?? colors.cyan, cyanDim: colors.ink });
      ctx.restore();
      for (const mooring of body.moorings) drawChain(ctx, body, mooring, bottom, unit, colors);
    }
    const feedX = Math.max(unit * 0.21, w * 0.055);
    const nozzleWidth = Math.max(3, unit * 0.047);
    nozzle(ctx, feedX, (bottom + 0.205) * unit, bottom * unit, nozzleWidth, colors, time > 2 * tankTimeScale && time < 53 * tankTimeScale);
    ctx.restore();

    if (geometry) geometry.plateDisplacement = (slot, x, y) => {
      const body = tank.bodies[slot];
      if (!body) return { dx: 0, dy: 0 };
      const [rx, ry] = rotated(body, x / unit - body.originX, y / unit - body.originY);
      return { dx: (body.x + rx) * unit - x, dy: (body.y + ry) * unit - y };
    };
    const values = tank.bodies.map((body, index) => {
      const tethers = body.moorings.map(mooring => {
        const [rx, ry] = rotated(body, mooring.localX, body.attachY);
        return { px: Math.hypot(body.x + rx - mooring.anchorX, body.y + ry - bottom) * unit,
          limitPx: mooring.length * unit, tension: mooring.tension };
      });
      const outline = body.support.map(p => rotated(body, ...p));
      const load = tank.load[index];
      return { digit: body.glyph.char, risePx: (body.y0 - body.y) * unit, shiftPx: (body.x - body.originX) * unit, angle: body.angle,
        vyPitchPerS: body.vy, pressureForceXPerMetre: load.x,
        pressureForceYPerMetre: load.y, pressureMomentPerMetre: load.torque,
        floorContact: body.floorContact, floorGapPx: (rest - body.y - Math.max(...outline.map(p => p[1]))) * unit,
        pressureFaceCount: load.faces,
        tethers, tension: body.tension };
    });
    const floating = values.filter(body => !body.floorContact).length;
    const taut = values.flatMap(body => body.tethers).filter(tether => tether.tension > 0).length;
    const { water, gasMass, waterIn, waterOut, gasIn, gasOut, mesh } = tank.ale;
    const inventory = {
      waterVolume: water.reduce((sum, fraction, i) => sum + fraction * mesh.area[i], 0),
      gasMass: gasMass.reduce((sum, mass) => sum + mass, 0), waterIn, waterOut, gasIn, gasOut
    };
    const tankWaterArea = inventory.waterVolume;
    return {
      values: { floorPx: rest * unit, tankBottomPx: bottom * unit, time, displayTime, requestedTime, timeScale: tankTimeScale, grid: [tank.fluid.columns, tank.fluid.rows],
        volume: tankWaterArea, inletTargetM2: tank.volumeTarget, massResidual: tankWaterArea - inventory.waterIn + inventory.waterOut,
        gasResidual: inventory.gasMass - tank.initialGas - inventory.gasIn + inventory.gasOut,
        gasPockets: chambers, airModel: "moving-mesh-two-phase", metresPerPitch: tankMetresPerPitch,
        densityRatio: bodyDensity, pitchPx: unit, bodies: values, ...inventory,
        maximumSpeed: mesh.faces.reduce((peak, face) => Math.max(peak, Math.abs(face.flux) / face.area), 0),
        meshBalanceResidual: tank.pressure.maximumGCLResidual ?? 0,
        continuityResidual: tank.pressure.maximumContinuityResidual ?? 0,
        balanceCorrectionM2: tank.ale.balanceCorrectionM2,
        minimumPressurePa: tank.fluid.pressure.reduce((value, p, i) => tank.fluid.active[i] ? Math.min(value, p) : value, Infinity),
        maximumPressurePa: tank.fluid.pressure.reduce((value, p, i) => tank.fluid.active[i] ? Math.max(value, p) : value, 0),
        stepFailure: tank.stepFailure ?? null },
      readout: `TWO-PHASE FLOW · MOVING RIGID BODIES\n${time.toFixed(1)} MODEL S · ${displayTime.toFixed(1)} DISPLAY S\n${floating}/${values.length} OFF RESTS · ${taut}/${2 * values.length} TETHERS IN TENSION · ${chambers.length} CLOSED AIR REGIONS`,
      legend: { title: "Filling tank", note: `Quarter speed · ${time.toFixed(1)} / 15 model s`, keys: [["square", colors.waterLiquid ?? colors.blue, "Water"],
        ["outline", colors.outline ?? colors.cyan, "Rigid numeral"], ["square", colors.pocketGas ?? colors.ink, "Pocket air"],
        ["line", colors.paper, "Water–air interface"],
        ["line", colors.orange, "Bottom tether"]] }
    };
  }

  root.WaterFilling = { drawVessel, drawTank };
  if (typeof module === "object" && module.exports) module.exports = { createVessel, advanceVessel, observeVessel };
})(globalThis);
