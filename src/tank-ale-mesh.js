(function (root) {
  "use strict";

  const edgeA = [0, 1, 2, 3], edgeB = [1, 2, 3, 0];

  function cross(x0, y0, x1, y1) {
    return x0 * y1 - y0 * x1;
  }

  function restOwners(columns, rows, dx, dy, bodies) {
    const owners = new Uint8Array(columns * rows);
    for (const [index, body] of bodies.entries()) {
      const reach = body.rasterRadius;
      const left = Math.max(0, Math.floor((body.x - reach) / dx));
      const right = Math.min(columns - 1, Math.floor((body.x + reach) / dx));
      const top = Math.max(0, Math.floor((body.y - reach) / dy));
      const bottom = Math.min(rows - 1, Math.floor((body.y + reach) / dy));
      for (let row = top; row <= bottom; row++) {
        const y = (row + 0.5) * dy - body.y;
        for (let col = left; col <= right; col++) {
          const x = (col + 0.5) * dx - body.x;
          if (body.contains(x, y)) owners[row * columns + col] = index + 1;
        }
      }
    }
    return owners;
  }

  function create({ columns, rows, dx, dy, owners, bodies }) {
    const stride = columns + 1;
    const cells = rows * columns;
    const vertices = (rows + 1) * stride;
    const nodes = new Int32Array(4 * cells);
    const restX = new Float64Array(vertices);
    const restY = new Float64Array(vertices);
    const weight = bodies.map(() => new Float64Array(vertices));
    const pinned = new Uint8Array(vertices);
    const ownerSets = Array.from({ length: vertices }, () => new Set());
    const active = Uint8Array.from(owners, owner => Number(!owner));
    for (let cell = 0; cell < cells; cell++) {
      const topLeft = cell + Math.floor(cell / columns);
      const corners = [topLeft, topLeft + 1, topLeft + stride + 1, topLeft + stride];
      nodes.set(corners, cell * 4);
      if (owners[cell]) for (const node of corners) ownerSets[node].add(owners[cell]);
    }
    for (let i = 0; i < vertices; i++) {
      const x = i % stride, y = Math.floor(i / stride);
      restX[i] = x * dx;
      restY[i] = y * dy;
      const wall = !x || x === columns || !y || y === rows;
      const labels = ownerSets[i];
      if (labels.size > 1 || (wall && labels.size)) {
        throw new Error("The resting ALE glyph stencil touches another rigid boundary");
      }
      if (wall || labels.size) pinned[i] = 1;
      for (const owner of labels) weight[owner - 1][i] = 1;
    }
    // A harmonic extension of each rigid boundary's displacement keeps
    // the physical exterior fixed and does not change any fluid neighbors.
    for (const field of weight) {
      for (let sweep = 0; sweep < 1800; sweep++) {
        let max = 0;
        for (let i = 0; i < vertices; i++) {
          if (pinned[i]) continue;
          const next = (field[i - 1] + field[i + 1] + field[i - stride] + field[i + stride]) * 0.25;
          max = Math.max(max, Math.abs(next - field[i]));
          field[i] = next;
        }
        if (max < 1e-10) break;
      }
    }
    const faces = [];
    for (let a = 0; a < cells; a++) {
      if (!active[a]) continue;
      const row = Math.floor(a / columns), col = a % columns;
      const neighbors = [row > 0 ? a - columns : -1, col + 1 < columns ? a + 1 : -1,
        row + 1 < rows ? a + columns : -1, col > 0 ? a - 1 : -1];
      for (let edge = 0; edge < 4; edge++) {
        const next = neighbors[edge];
        if (active[next] && next < a) continue;
        const b = active[next] ? next : -1;
        const body = (owners[next] ?? 0) - 1;
        const side = next >= 0 ? null : ["top", "right", "bottom", "left"][edge];
        faces.push({ a, b, body, side,
          first: nodes[a * 4 + edgeA[edge]], end: nodes[a * 4 + edgeB[edge]],
          area: 0, distance: 0, nx: 0, ny: 0,
          gx: 0, gy: 0, spin: 0, swept: 0, flux: 0, port: null });
      }
    }
    const mesh = {
      active, faces, nodes, restX, restY, weight, pinned,
      reference: bodies.map(({ x, y }) => ({ x, y })),
      x: restX.slice(), y: restY.slice(), oldX: restX.slice(), oldY: restY.slice(),
      trialX: restX.slice(), trialY: restY.slice(),
      centerX: new Float64Array(cells), centerY: new Float64Array(cells),
      area: new Float64Array(cells).fill(dx * dy), areaOld: new Float64Array(cells).fill(dx * dy),
      minimumArea: dx * dy * 0.05,
      dx, dy, columns, rows
    };
    advance(mesh, bodies);
    return mesh;
  }

  function mapNodes(mesh, bodies) {
    const { restX, restY, weight, reference, trialX, trialY } = mesh;
    trialX.set(restX);
    trialY.set(restY);
    for (const [index, body] of bodies.entries()) {
      const origin = reference[index], values = weight[index];
      const c = Math.cos(body.angle) - 1, s = Math.sin(body.angle);
      for (let i = 0; i < values.length; i++) {
        const u = restX[i] - origin.x, v = restY[i] - origin.y;
        trialX[i] += values[i] * (body.x - origin.x + c * u - s * v);
        trialY[i] += values[i] * (body.y - origin.y + s * u + c * v);
      }
    }
  }

  function validateGeometry(mesh) {
    const { nodes, trialX: x, trialY: y, minimumArea } = mesh;
    for (let i = 0; i < nodes.length; i += 4) {
      for (let corner = 0; corner < 4; corner++) {
        const a = nodes[i + corner], b = nodes[i + (corner + 1) % 4], c = nodes[i + (corner + 2) % 4];
        const jacobian = cross(x[b] - x[a], y[b] - y[a], x[c] - x[b], y[c] - y[b]);
        if (jacobian < minimumArea) {
          mesh.rejected = { cell: i / 4, corner, jacobian };
          return false;
        }
      }
    }
    return true;
  }

  function restoreMeshQuality(mesh) {
    const { nodes, pinned, trialX: x, trialY: y, minimumArea } = mesh;
    // The harmonic map is cheap and sufficient away from tight gaps. In
    // a tight gap project free mesh nodes onto local positive-Jacobian
    // constraints while leaving physical walls and the rigid poses fixed.
    for (let sweep = 0; sweep < 32; sweep++) {
      let corrected = false;
      for (let i = 0; i < nodes.length; i += 4) {
        for (let corner = 0; corner < 4; corner++) {
          const a = nodes[i + corner], b = nodes[i + (corner + 1) % 4], c = nodes[i + (corner + 2) % 4];
          const determinant = cross(x[b] - x[a], y[b] - y[a], x[c] - x[b], y[c] - y[b]);
          if (determinant >= minimumArea) continue;
          const gxA = pinned[a] ? 0 : y[b] - y[c], gyA = pinned[a] ? 0 : x[c] - x[b];
          const gxB = pinned[b] ? 0 : y[c] - y[a], gyB = pinned[b] ? 0 : x[a] - x[c];
          const gxC = pinned[c] ? 0 : y[a] - y[b], gyC = pinned[c] ? 0 : x[b] - x[a];
          const normal = gxA ** 2 + gyA ** 2 + gxB ** 2 + gyB ** 2 + gxC ** 2 + gyC ** 2;
          if (normal < 1e-16) continue;
          const step = (minimumArea * 1.1 - determinant) / normal;
          x[a] += gxA * step;
          y[a] += gyA * step;
          x[b] += gxB * step;
          y[b] += gyB * step;
          x[c] += gxC * step;
          y[c] += gyC * step;
          corrected = true;
        }
      }
      if (!corrected || validateGeometry(mesh)) break;
    }
    return validateGeometry(mesh);
  }

  function advance(mesh, bodies) {
    mapNodes(mesh, bodies);
    if (!validateGeometry(mesh) && !restoreMeshQuality(mesh)) return false;
    const { x, y, trialX, trialY, oldX, oldY, nodes, area, areaOld, centerX, centerY } = mesh;
    oldX.set(x);
    oldY.set(y);
    x.set(trialX);
    y.set(trialY);
    areaOld.set(area);
    for (let i = 0; i < area.length; i++) {
      const a = nodes[4 * i], b = nodes[4 * i + 1], c = nodes[4 * i + 2], d = nodes[4 * i + 3];
      area[i] = (cross(x[b] - x[a], y[b] - y[a], x[c] - x[a], y[c] - y[a])
        + cross(x[c] - x[a], y[c] - y[a], x[d] - x[a], y[d] - y[a])) * 0.5;
      centerX[i] = (x[a] + x[b] + x[c] + x[d]) * 0.25;
      centerY[i] = (y[a] + y[b] + y[c] + y[d]) * 0.25;
    }
    for (const face of mesh.faces) {
      const { a, b, body, first, end } = face;
      // A clockwise cell in screen coordinates has its outward normal
      // to the left of the mathematical edge tangent.
      face.gx = y[end] - y[first];
      face.gy = x[first] - x[end];
      face.area = Math.hypot(face.gx, face.gy);
      face.nx = face.gx / face.area;
      face.ny = face.gy / face.area;
      const mx = (x[first] + x[end]) * 0.5, my = (y[first] + y[end]) * 0.5;
      const farX = b >= 0 ? centerX[b] : mx, farY = b >= 0 ? centerY[b] : my;
      face.distance = (farX - centerX[a]) * face.nx + (farY - centerY[a]) * face.ny;
      face.spin = body < 0 ? 0 : (mx - bodies[body].x) * face.gy - (my - bodies[body].y) * face.gx;
      const ux = oldX[first] - oldX[end], uy = oldY[first] - oldY[end];
      const vx = x[first] - oldX[end], vy = y[first] - oldY[end];
      const wx = x[end] - oldX[end], wy = y[end] - oldY[end];
      face.swept = (cross(ux, uy, vx, vy) + cross(vx, vy, wx, wy)) * 0.5;
    }
    return true;
  }

  const api = { restOwners, create, advance };
  root.TankALEMesh = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
