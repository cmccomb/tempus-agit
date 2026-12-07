import Core from "../src/core.js";
import { previewClock, previewTimezone } from "./preview-config.mjs";
import { chromium } from "playwright-core";
import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.env.TEMPUS_OUTPUT || process.env.CHRONO_OUTPUT || path.join(repo, "artifacts"));
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const fps = 30;

const zone = previewTimezone;
process.env.TZ = zone;
const start = Date.parse("2026-01-01T00:00:00-05:00");

function findChange(from, to, rotationMinutes, enabledModes, acceptClock) {
  const interval = Core.rotationIntervalMs(rotationMinutes);
  for (let boundary = start; boundary < start + 14 * 86400000; boundary += interval) {
    if (!acceptClock(previewClock(boundary), previewClock(boundary - 1))) continue;
    if (Core.pickEnabledMode(boundary - 1, rotationMinutes, enabledModes) === from
      && Core.pickEnabledMode(boundary, rotationMinutes, enabledModes) === to) {
      return { boundary, from, to, rotationMinutes, enabledModes };
    }
  }
  throw new Error(`No scheduled ${from} → ${to} example found`);
}

const representations = process.argv.includes("--representations");
const progressive = process.argv.includes("--progressive");
const crossDomain = process.argv.includes("--cross-domain");
const examples = crossDomain ? [
  { ...findChange("optics", "wave", 1, ["optics", "wave"], after => after === "12:59"),
    families: ["rounded", "stair-step"], file: "tempus-agit-rounded-to-stair-step.mp4" },
  { ...findChange("wave", "optics", 1, ["wave", "optics"], after => after === "13:00"),
    families: ["stair-step", "rounded"], file: "tempus-agit-stair-step-to-rounded.mp4" },
  { ...findChange("optics", "structural", 1, ["optics", "structural"], after => after === "12:59"),
    families: ["rounded", "structural"], file: "tempus-agit-rounded-to-structural.mp4" },
  { ...findChange("structural", "optics", 1, ["structural", "optics"], after => after === "13:00"),
    families: ["structural", "rounded"], file: "tempus-agit-structural-to-rounded.mp4" }
] : progressive ? [
  { ...findChange("structural", "fracture", 3, ["structural", "fracture"], after => after === "13:00"),
    representation: "lattice", file: "tempus-agit-progressive-lattice.mp4" },
  { ...findChange("reaction", "wave", 3, ["reaction", "wave"], after => after === "13:00"),
    representation: "cells", file: "tempus-agit-progressive-voxels.mp4" }
] : representations ? [
  { ...findChange("structural", "fracture", 5, ["structural", "fracture"], after => after === "13:00"),
    representation: "lattice", file: "tempus-agit-lattice-transition.mp4" },
  { ...findChange("optics", "pendulums", 5, ["optics", "pendulums"], after => after === "13:00"),
    representation: "walls", file: "tempus-agit-smooth-transition.mp4" }
] : [
  { ...findChange("reaction", "wave", 5, ["reaction", "wave"], after => after === "13:00"), representation: "cells" },
  findChange("fracture", "thermal", 5, ["fracture", "thermal"], (_, before) => before.includes("8")),
  findChange("wave", "granular", 5, ["wave", "granular"], after => after.includes("8")),
  findChange("voidcompression", "fracture", 2, ["voidcompression", "fracture"], after => after === "13:00")
];

await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const target = path.join(output, "tempus-agit-mode-transitions.mp4");
const movie = [];
function encode(frames, target) {
  const result = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(fps), "-vcodec", "mjpeg",
    "-i", "pipe:0", "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", target
  ], { input: Buffer.concat(frames), stdio: ["pipe", "inherit", "inherit"] });
  if (result.status !== 0) throw new Error(`Video encoding failed: ${result.error || result.status}`);
  console.log(target);
}
try {
  for (const { boundary, from, to, rotationMinutes, enabledModes, representation, families, file } of examples) {
    const time = previewClock(boundary);
    const page = await browser.newPage({
      timezoneId: zone, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1
    });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const cdp = await page.context().newCDPSession(page);
    const frames = [];
    cdp.on("Page.screencastFrame", ({ data, sessionId, metadata }) => {
      frames.push({ seconds: metadata.timestamp, jpeg: Buffer.from(data, "base64") });
      void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    });

    const before = from === "fracture" || from === "voidfracture" ? 1.5 : 6.2;
    const after = 10 - before;
    const url = pathToFileURL(path.join(repo, "index.html"));
    url.search = new URLSearchParams({
      format: "hhmmss", ui: "0", start: new Date(boundary - (before + 4) * 1000).toISOString()
    });
    await page.goto(url.href);
    await page.evaluate(({ modes, minutes }) => {
      const palette = document.getElementById("color-scheme");
      palette.value = "nocturne";
      palette.dispatchEvent(new Event("change", { bubbles: true }));
      for (const option of document.querySelectorAll('input[name="enabled-mode"]')) {
        option.checked = modes.includes(option.value);
      }
      const interval = document.getElementById("rotation-minutes");
      interval.value = String(minutes);
      // Each document starts with the full catalog. Apply this fixture's
      // selection through the controls in the document being recorded.
      interval.dispatchEvent(new Event("change", { bubbles: true }));
    }, { modes: enabledModes, minutes: rotationMinutes });
    await page.waitForFunction(({ minutes, modes }) => {
      const { rotationMinutes, colorScheme, enabledModes: enabled } = document.body.dataset;
      return rotationMinutes === String(minutes) && colorScheme === "nocturne"
        && enabled?.split(",").length === modes.length && modes.every(mode => enabled.split(",").includes(mode));
    }, { modes: enabledModes, minutes: rotationMinutes });
    if (families) {
      await page.evaluate(() => {
        const paint = ChronoTransitions.paint;
        ChronoTransitions.paint = (ctx, state, ...args) => {
          const phase = paint(ctx, state, ...args);
          const cross = state.cross;
          if (state.stage === "registered" && Number(document.body.dataset.frameNow) >= state.boundaryMs && !window.registeredTransition) {
            queueMicrotask(() => {
              window.registeredTransition = {
                source: state.source.text,
                bridge: cross.bridge.text,
                target: state.target.text,
                families: [cross.sourceFamily, cross.targetFamily],
                selectedMode: document.body.dataset.selectedMode,
                clock: document.body.dataset.physicalClock,
                geometry: cross.numerals.representation,
                fixedSlots: [...cross.numerals.fixedSlots]
              };
            });
          }
          return phase;
        };
      });
    }
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 88, everyNthFrame: 1 });
    // Relate the compositor's real timestamps to the app clock once. Let
    // playback and mode selection run freely for the entire recorded segment.
    const epoch = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(t => {
      resolve(performance.timeOrigin + t - Number(document.body.dataset.frameNow));
    })));
    const phases = [];
    for (const phase of ["withdraw", "recover", "morph", "reveal"]) {
      await page.waitForFunction(([a, b, p]) => {
        const state = document.body.dataset;
        return state.transitionFrom === a && state.transitionTo === b && state.transitionPhase === p;
      }, [from, to, phase], { timeout: 15000 });
      if (phase === "morph" && representation) {
        await page.waitForFunction(() => Number(document.body.dataset.transitionProgress) >= 55);
        const rendered = await page.evaluate(() =>
          document.body.dataset.transitionIdentity || document.body.dataset.transitionRepresentation);
        if (rendered !== representation) throw new Error(`Expected ${representation}, got ${rendered}`);
      }
      if (phase === "morph" && families) {
        await page.waitForFunction(() => Boolean(window.registeredTransition), null, { timeout: 6000 });
        const midpoint = await page.evaluate(() => window.registeredTransition);
        if (midpoint.bridge !== midpoint.target || midpoint.bridge === midpoint.source
          || midpoint.bridge.replaceAll(" ", ":") !== time || midpoint.clock !== time || midpoint.selectedMode !== to
          || midpoint.families.join("/") !== families.join("/")) {
          throw new Error(`Unexpected intermediate geometry: ${JSON.stringify(midpoint)}`);
        }
        console.log(`${from} → ${to} midpoint ${JSON.stringify(midpoint)}`);
      }
      phases.push(phase);
    }
    await page.waitForFunction(end => Number(document.body.dataset.frameNow) >= end, boundary + after * 1000);
    await cdp.send("Page.stopScreencast");
    await page.close();
    if (errors.length) throw new Error(errors.join("\n"));
    const start = (boundary + epoch) / 1000 - before;
    if (!frames.length || frames[0].seconds > start || frames.at(-1).seconds < start + before + after - 0.25) {
      throw new Error(`Incomplete real-time recording at ${time}`);
    }
    const clip = [];
    let i = 0;
    for (let n = 0; n < (before + after) * fps; n++) {
      const timestamp = start + n / fps;
      while (i < frames.length - 1 && frames[i + 1].seconds <= timestamp) i++;
      clip.push(frames[i].jpeg);
    }
    console.log(`${time} ${from} → ${to}: ${phases.join(", ")}${representation ? " · " + representation : ""}`);
    if (file) encode(clip, path.join(output, file));
    else movie.push(...clip);
  }
  if (movie.length) encode(movie, target);
} finally {
  await browser.close();
}
