import Catalog from "../src/modes.js";
import { verifyPreviewPageSource } from "./preview-source.mjs";

export const previewTimezone = "America/New_York";
export const previewStart = "2026-01-01T12:34:00-05:00";

const clockFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: previewTimezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function previewClock(time) {
  return clockFormatter.format(time);
}

export function previewModes(variable, input = process.env[variable]) {
  const requested = (input || "").split(",").map(mode => mode.trim()).filter(Boolean);
  if (!requested.length) return Catalog.MODES;

  const modes = requested.filter(mode => Catalog.MODES.includes(mode));
  if (!modes.length) throw new Error(`${variable} did not contain a supported simulation mode`);
  return modes;
}

export async function openPreview(page, url, sourceReceipt = null) {
  const target = new URL(url);
  // Warm up inside the desired minute before pinning the first exact frame.
  const warmStart = new Date(Date.parse(previewStart) + 1);
  target.searchParams.set("start", warmStart.toISOString());
  target.searchParams.set("rate", "0.000001");
  await page.goto(target.href, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  if (sourceReceipt) await verifyPreviewPageSource(page, sourceReceipt);
}

export async function renderPreviewFrame(page, time) {
  await page.evaluate(value => window.__chronoCaptureFrame(value), time);
}
