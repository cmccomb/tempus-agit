import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = path.join(repo, "rust/gray-scott-kernel/Cargo.toml");
const result = spawnSync("cargo", [
  "build", "--manifest-path", manifest, "--target", "wasm32-unknown-unknown", "--release", "--locked"
], { cwd: repo, stdio: "inherit" });
if (result.status !== 0) throw new Error("Tempus physics Rust/WASM kernel failed to compile");

const wasm = await readFile(path.join(
  repo, "rust/gray-scott-kernel/target/wasm32-unknown-unknown/release/tempus_gray_scott_kernel.wasm"
));
const encoded = wasm.toString("base64");
const source = `(function (root) {\n  "use strict";\n  root.ChronoGrayScottWasmBase64 = "${encoded}";\n})(typeof globalThis !== "undefined" ? globalThis : this);\n`;
await writeFile(path.join(repo, "src/gray-scott-wasm.js"), source);
console.log(`Tempus physics Rust/WASM kernel: ${wasm.length} bytes`);
