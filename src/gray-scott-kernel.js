(function (root, factory) {
  const kernel = factory(root.ChronoGrayScottWasmBase64);
  if (typeof module === "object" && module.exports) module.exports = kernel;
  else root.ChronoGrayScottKernel = kernel;
})(typeof globalThis !== "undefined" ? globalThis : this, function (encoded) {
  "use strict";

  let exports = null;
  let initializationError = null;
  try {
    if (!encoded || typeof WebAssembly !== "object") throw new Error("WebAssembly is unavailable");
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const module = new WebAssembly.Module(bytes);
    exports = new WebAssembly.Instance(module, {}).exports;
    if (!exports.memory || typeof exports.gray_scott_advance !== "function") {
      throw new Error("Gray–Scott WASM exports are incomplete");
    }
  } catch (error) {
    initializationError = error instanceof Error ? error.message : String(error);
    exports = null;
  }

  function create(active, initialU, initialV) {
    if (!exports) return null;
    const length = active.length;
    const uPointer = exports.alloc_f32(length);
    const vPointer = exports.alloc_f32(length);
    const nextUPointer = exports.alloc_f32(length);
    const nextVPointer = exports.alloc_f32(length);
    const activePointer = exports.alloc_u8(length);
    const activeIndices = [];
    for (let index = 0; index < length; index += 1) {
      if (active[index]) activeIndices.push(index);
    }
    const activeIndicesPointer = exports.alloc_u32(activeIndices.length);
    let disposed = false;

    function f32(pointer) {
      return new Float32Array(exports.memory.buffer, pointer, length);
    }
    function u8(pointer) {
      return new Uint8Array(exports.memory.buffer, pointer, length);
    }
    function u32(pointer, size) {
      return new Uint32Array(exports.memory.buffer, pointer, size);
    }
    f32(uPointer).set(initialU);
    f32(vPointer).set(initialV);
    f32(nextUPointer).fill(0);
    f32(nextVPointer).fill(0);
    u8(activePointer).set(active);
    u32(activeIndicesPointer, activeIndices.length).set(activeIndices);

    return {
      backend: "rust-wasm",
      advance(steps, parameters) {
        if (disposed) throw new Error("Gray–Scott WASM state was disposed");
        exports.gray_scott_advance(
          uPointer,
          vPointer,
          nextUPointer,
          nextVPointer,
          activePointer,
          activeIndicesPointer,
          activeIndices.length,
          length,
          parameters.columns,
          parameters.rows,
          parameters.diffusionU,
          parameters.diffusionV,
          parameters.feed,
          parameters.kill,
          steps
        );
        return { u: Float32Array.from(f32(uPointer)), v: Float32Array.from(f32(vPointer)) };
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        exports.dealloc_f32(uPointer, length);
        exports.dealloc_f32(vPointer, length);
        exports.dealloc_f32(nextUPointer, length);
        exports.dealloc_f32(nextVPointer, length);
        exports.dealloc_u8(activePointer, length);
        exports.dealloc_u32(activeIndicesPointer, activeIndices.length);
      }
    };
  }

  return Object.freeze({
    available: Boolean(exports),
    backend: exports ? "rust-wasm" : "javascript",
    initializationError,
    create
  });
});
