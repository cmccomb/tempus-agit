import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packagedRoot = process.argv[2] ? path.resolve(process.argv[2]) : null;
const pending = ["index.html"];
const visited = new Set();
const references = new Set();

function localReference(value) {
  const clean = value.trim().replace(/^['"]|['"]$/g, "").split(/[?#]/, 1)[0];
  if (!clean || clean.startsWith("data:") || clean.startsWith("#")
      || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith("//")) return null;
  return decodeURIComponent(clean);
}

function inside(root, relative) {
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Runtime asset escapes its web root: ${relative}`);
  }
  return target;
}

while (pending.length) {
  const relative = pending.shift();
  if (visited.has(relative)) continue;
  visited.add(relative);
  const source = await readFile(inside(repo, relative), "utf8");
  const values = [];
  if (relative.endsWith(".html")) {
    values.push(...[...source.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]));
  }
  if (relative.endsWith(".css")) {
    values.push(...[...source.matchAll(/url\(\s*([^\)]+?)\s*\)/gi)].map(match => match[1]));
  }
  for (const value of values) {
    const asset = localReference(value);
    if (!asset) continue;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relative), asset));
    references.add(resolved);
    if (resolved.endsWith(".html") || resolved.endsWith(".css")) pending.push(resolved);
  }
}

for (const relative of references) {
  const sourcePath = inside(repo, relative);
  await stat(sourcePath);
  if (!packagedRoot) continue;
  const packagedPath = inside(packagedRoot, relative);
  await stat(packagedPath);
  const [source, packaged] = await Promise.all([readFile(sourcePath), readFile(packagedPath)]);
  if (!source.equals(packaged)) throw new Error(`Packaged runtime asset differs from source: ${relative}`);
}

console.log(`Tempus Agit runtime assets verified: ${references.size} referenced files${packagedRoot ? " match the native bundle" : " exist in source"}`);
