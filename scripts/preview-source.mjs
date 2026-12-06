import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export async function previewSourceFingerprint(repo) {
  const sourceFiles = (await readdir(path.join(repo, "src"), { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith(".js"))
    .map(entry => path.join("src", entry.name));
  const files = [
    "index.html",
    "styles.css",
    path.join("fonts", "tempus-round", "TempusRound-Regular.ttf"),
    ...sourceFiles,
  ].sort();
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file);
    hash.update("\0");
    hash.update(await readFile(path.join(repo, file)));
    hash.update("\0");
  }
  return { fingerprint: hash.digest("hex"), files };
}

export async function createPreviewSourceReceipt(repo, work, label) {
  const source = await previewSourceFingerprint(repo);
  const token = `${label}:${process.pid}:${randomUUID()}`;
  const marker = path.join(work, "served-source.json");
  await writeFile(marker, `${JSON.stringify({ token, ...source })}\n`);
  const relative = path.relative(repo, marker);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Preview ownership marker must remain inside the served checkout");
  }
  const markerUrlPath = `/${relative.split(path.sep).map(encodeURIComponent).join("/")}`;
  return { token, markerUrlPath, ...source };
}

export async function waitForOwnedPreviewServer(baseUrl, receipt) {
  const markerUrl = new URL(receipt.markerUrlPath, baseUrl);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(markerUrl, { cache: "no-store" });
      const value = response.ok ? await response.json() : null;
      if (value?.token === receipt.token && value?.fingerprint === receipt.fingerprint) return;
    } catch (_) {
      // Retry while the bounded local server starts.
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Preview server did not serve this checkout at ${baseUrl}; the port may be occupied`);
}

export async function verifyPreviewPageSource(page, receipt) {
  const value = await page.evaluate(async markerUrlPath => {
    const response = await fetch(markerUrlPath, { cache: "no-store" });
    return response.ok ? response.json() : null;
  }, receipt.markerUrlPath);
  if (value?.token !== receipt.token || value?.fingerprint !== receipt.fingerprint) {
    throw new Error("Rendered preview source does not match this capture checkout");
  }
}
