import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createPreviewSourceReceipt, waitForOwnedPreviewServer } from "./preview-source.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.env.TEMPUS_DIGIT_REVIEW_OUTPUT
  || path.join(repo, "artifacts", "tempus-agit-digit-transition-review.png"));
const work = path.join(repo, ".digit-review-work", String(process.pid));
const port = Number(process.env.TEMPUS_DIGIT_REVIEW_PORT || 4191);
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const boundary = Date.parse("2026-01-01T12:35:00-05:00");
const samples = [
  [-100, "outgoing simulation"],
  [350, "frozen final condition"],
  [1000, "apparatus fading out"],
  [1350, "outline-only departure"],
  [3600, "snake midpoint"],
  [5850, "digit settled"],
  [6650, "initial condition fading in"],
  [7450, "fade complete · simulation t = 0"],
  [8050, "simulation running · t = 0.6 s"]
];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
await mkdir(path.dirname(output), { recursive: true });
const receipt = await createPreviewSourceReceipt(repo, work, "digit-transition-review");
const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });

try {
  const base = `http://127.0.0.1:${port}/`;
  await waitForOwnedPreviewServer(base, receipt);
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--hide-scrollbars"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1,
    timezoneId: "America/New_York" });
  const url = new URL(base);
  url.search = new URLSearchParams({
    mode: "wave", format: "hhmm", view: "museum", ui: "0",
    start: "2026-01-01T12:34:58-05:00", receipt: receipt.token
  });
  await page.goto(url.href, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  await page.evaluate(value => window.__chronoCaptureFrame(value), boundary - 500);
  for (const [index, [offset]] of samples.entries()) {
    await page.evaluate(value => window.__chronoCaptureFrame(value), boundary + offset);
    await page.screenshot({ path: path.join(work, `${String(index).padStart(2, "0")}.png`) });
  }

  const cards = [];
  for (const [index, [offset, label]] of samples.entries()) {
    const image = await readFile(path.join(work, `${String(index).padStart(2, "0")}.png`));
    const stamp = offset < 0 ? `${(offset / 1000).toFixed(1)} s` : `+${(offset / 1000).toFixed(2)} s`;
    cards.push(`<figure><img src="data:image/png;base64,${image.toString("base64")}">
      <figcaption><strong>${label}</strong><span>${stamp}</span></figcaption></figure>`);
  }
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.setContent(`<!doctype html><style>
    * { box-sizing: border-box; } html, body { margin: 0; width: 1600px; height: 1000px; background: #070b0e; }
    body { padding: 34px; color: #dce4e8; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    h1 { height: 58px; margin: 0; font-size: 22px; letter-spacing: .12em; text-transform: uppercase; }
    main { display: grid; grid-template-columns: repeat(4, 1fr); gap: 18px; }
    figure { margin: 0; overflow: hidden; border: 1px solid rgba(137,208,226,.2); border-radius: 12px; background: #0c1318; }
    img { display: block; width: 100%; aspect-ratio: 16/9; object-fit: cover; }
    figcaption { height: 60px; padding: 11px 13px; border-top: 1px solid rgba(137,208,226,.12); }
    strong { display: block; font-size: 13px; text-transform: uppercase; letter-spacing: .035em; }
    span { display: block; margin-top: 5px; color: #f2a253; font-size: 11px; }
  </style><h1>Tempus Agit · slower digit transition · simulation starts after the reveal</h1>
    <main>${cards.join("")}</main>`);
  await page.screenshot({ path: output });
  await browser.close();
  console.log(output);
} finally {
  server.kill("SIGTERM");
  await rm(work, { recursive: true, force: true });
}
