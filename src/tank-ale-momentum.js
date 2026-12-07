(function (root) {
  "use strict";

  function attach(state) {
    const count = state.water.length;
    const arrays = ["vx", "vy", "gxx", "gxy", "gyy", "bx", "by", "ax", "ay"];
    state.momentum = Object.fromEntries(arrays.map(name => [name, new Float64Array(count)]));
  }

  function predict(state, dt, gravity) {
    const { faces, area, active } = state.mesh;
    const { vx, vy, gxx, gxy, gyy, bx, by, ax, ay } = state.momentum;
    for (const values of [gxx, gxy, gyy, bx, by, ax, ay]) values.fill(0);
    function normalSample(i, ux, uy, speed) {
      if (i < 0) return;
      gxx[i] += ux * ux;
      gxy[i] += ux * uy;
      gyy[i] += uy * uy;
      bx[i] += ux * speed;
      by[i] += uy * speed;
    }
    for (const face of faces) {
      const { a, b, nx, ny } = face;
      const velocity = face.flux / face.area;
      normalSample(a, nx, ny, velocity);
      normalSample(b, nx, ny, velocity);
    }
    // Reconstruct the center velocity from the previous face-normal flux.
    for (let i = 0; i < area.length; i++) {
      if (!active[i]) continue;
      const det = gxx[i] * gyy[i] - gxy[i] * gxy[i];
      vx[i] = (gyy[i] * bx[i] - gxy[i] * by[i]) / det;
      vy[i] = (gxx[i] * by[i] - gxy[i] * bx[i]) / det;
    }
    for (const face of faces) {
      if (face.b < 0) continue;
      const { a, b } = face;
      const flow = face.relativeFlux ?? 0;
      // The advecting velocity is relative to the moving mesh. The
      // advected quantity is the fluid velocity in world coordinates.
      const recipient = flow >= 0 ? b : a;
      const donor = flow >= 0 ? a : b;
      const weight = Math.abs(flow) / area[recipient];
      ax[recipient] += weight * (vx[donor] - vx[recipient]);
      ay[recipient] += weight * (vy[donor] - vy[recipient]);
    }
    for (const face of faces) {
      const { a, b, nx, ny, area: length } = face;
      if (b < 0 && !face.port) continue;
      const x = b < 0 ? ax[a] : (ax[a] + ax[b]) * 0.5;
      const y = b < 0 ? ay[a] : (ay[a] + ay[b]) * 0.5;
      face.flux += dt * length * (nx * x + ny * (y + gravity));
    }
  }

  function stableStep(state, maximum) {
    let timeStep = maximum;
    for (const { a, b, flux } of state.mesh.faces) {
      const local = b >= 0 ? Math.min(state.mesh.area[a], state.mesh.area[b]) : state.mesh.area[a];
      if (Math.abs(flux) > 1e-14) timeStep = Math.min(timeStep, 0.15 * local / Math.abs(flux));
    }
    return timeStep;
  }

  root.TankALEMomentum = { attach, predict, stableStep };
})(globalThis);
