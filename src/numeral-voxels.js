(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NumeralVoxels = api;
})(globalThis, function () {
  "use strict";

  function rasterize(loops, centerMirrorAxis) {
    const original = loops.flat();
    const center = (Math.min(...original.map(point => point.x)) + Math.max(...original.map(point => point.x))) / 2;
    // A symmetric zero needs a reflection axis on a cell boundary. Keep
    // the authored position by undoing this local shift on every lookup.
    const phase = centerMirrorAxis ? center - Math.round(center) : 0;
    const samples = phase ? loops.map(loop => loop.map(point => ({ x: point.x - phase, y: point.y }))) : loops;
    const vertices = samples.flat();
    const left = Math.floor(Math.min(...vertices.map(point => point.x)));
    const right = Math.ceil(Math.max(...vertices.map(point => point.x)));
    const top = Math.floor(Math.min(...vertices.map(point => point.y)));
    const bottom = Math.ceil(Math.max(...vertices.map(point => point.y)));
    const width = right - left, height = bottom - top;
    const occupancy = new Uint8Array(width * height);
    for (let y = top; y < bottom; y++) {
      const center = y + 0.5;
      const intersections = [];
      for (const loop of samples) {
        for (let edge = 0; edge < loop.length; edge++) {
          const a = loop[edge], b = loop[(edge + 1) % loop.length];
          if ((a.y > center) === (b.y > center)) continue;
          intersections.push(a.x + (center - a.y) / (b.y - a.y) * (b.x - a.x));
        }
      }
      intersections.sort((a, b) => a - b);
      for (let index = 0; index + 1 < intersections.length; index += 2) {
        const start = Math.max(left, Math.ceil(intersections[index] - 0.5));
        const end = Math.min(right, Math.ceil(intersections[index + 1] - 0.5));
        const row = (y - top) * width - left;
        occupancy.fill(1, row + start, row + end);
      }
    }
    // Keep the atlas cells private. Solvers receive their own native grids.
    return Object.freeze({
      left: left + phase, right: right + phase, top, bottom, width, height,
      contains(x, y) {
        x -= phase;
        return x >= left && x < right && y >= top && y < bottom
          && occupancy[(Math.floor(y) - top) * width + (Math.floor(x) - left)] === 1;
      }
    });
  }

  function atlas(contours) {
    const entries = new Map();
    function digit(char, resolution) {
      const key = resolution + ":" + char;
      if (!entries.has(key)) {
        entries.set(key, rasterize(contours([{ char, left: 0 }], resolution, 0), char === "0"));
      }
      return entries.get(key);
    }

    function layout(slots, size, baseline) {
      const resolution = size <= 192 ? 256 : 512;
      const scale = resolution / size;
      const digits = slots.filter(slot => slot.index != null).map(({ char, index, left }) =>
        Object.freeze({ char, index, left, stencil: digit(char, resolution) }));
      Object.freeze(digits);
      return Object.freeze({
        resolution, digits,
        contains(x, y) {
          const sampleY = (y - baseline) * scale;
          return digits.some(({ left, stencil }) => stencil.contains((x - left) * scale, sampleY));
        },
        grid(w, h, columns, rows) {
          const cellWidth = w / columns, cellHeight = h / rows;
          const active = new Uint8Array(columns * rows);
          for (const { left, stencil } of digits) {
            const firstColumn = Math.max(0, Math.ceil((left + stencil.left / scale) / cellWidth - 0.5));
            const lastColumn = Math.min(columns, Math.ceil((left + stencil.right / scale) / cellWidth - 0.5));
            const firstRow = Math.max(0, Math.ceil((baseline + stencil.top / scale) / cellHeight - 0.5));
            const lastRow = Math.min(rows, Math.ceil((baseline + stencil.bottom / scale) / cellHeight - 0.5));
            for (let row = firstRow; row < lastRow; row++) {
              const y = ((row + 0.5) * cellHeight - baseline) * scale;
              for (let column = firstColumn; column < lastColumn; column++) {
                const x = ((column + 0.5) * cellWidth - left) * scale;
                if (stencil.contains(x, y)) active[row * columns + column] = 1;
              }
            }
          }
          return { columns, rows, active, detailed: true };
        }
      });
    }

    return Object.freeze({ layout });
  }

  return { atlas };
});
