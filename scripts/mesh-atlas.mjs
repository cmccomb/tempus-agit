import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { openPreview, previewStart, previewTimezone, renderPreviewFrame } from "./preview-config.mjs";
import { createPreviewSourceReceipt, waitForOwnedPreviewServer } from "./preview-source.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.env.TEMPUS_MESH_ATLAS_OUTPUT
  || path.join(repo, "artifacts", "tempus-agit-mesh-domain-atlas.png"));
const work = path.join(repo, ".mesh-atlas-work", String(process.pid));
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.TEMPUS_MESH_ATLAS_PORT || 4188);

const cases = [
  {
    mode: "thermal", progress: 0.48, kind: "domain",
    title: "Interior cut-cell control volumes",
    detail: "Cartesian field cells; boundary cells split on the authored curve",
    modes: "thermal · internal wave · reaction · Turing · solidification"
  },
  {
    mode: "aerodynamics", progress: 0.72, kind: "domain",
    title: "Exterior obstacle domain",
    detail: "LBM grid in the surrounding fluid; curved numerals are solid walls",
    modes: "aerodynamics · electrostatics · external waves/fields"
  },
  {
    mode: "internalflow", progress: 0.66, kind: "domain",
    title: "Conforming flow network",
    detail: "Rectilinear supply/return manifold joined to digit-shaped channels",
    modes: "internal pipe flow"
  },
  {
    mode: "structural", progress: 0.68, kind: "structural",
    title: "Hard structural lattice",
    detail: "Solver bonds and boundary nodes fit the same rounded contour",
    modes: "structural · hard fracture · negative-space mechanics"
  },
  {
    mode: "softstructural", progress: 0.68, kind: "soft",
    title: "Triangular continuum mesh",
    detail: "Constant-strain plane-stress triangles clipped to the glyph",
    modes: "soft compression · soft fracture"
  },
  {
    mode: "granular", progress: 0.46, kind: "particles",
    title: "Discrete particle domain",
    detail: "Lagrangian grains collide with the smooth canonical wall",
    modes: "granular hourglass · exterior granular flow"
  },
  {
    mode: "foam", progress: 0.58, kind: "domain",
    title: "Cellular film network",
    detail: "Conforming lattice carries bubble labels; films follow phase interfaces",
    modes: "interior foam · exterior foam"
  },
  {
    mode: "springchain", progress: 0.58, kind: "proxy",
    title: "Reduced-order linkage",
    detail: "Four lumped masses connected by 1-D spring-damper elements",
    modes: "spring chain · coupled pendulums · hard shake table"
  },
  {
    mode: "optics", progress: 0.64, kind: "contour",
    title: "Continuous ray domain",
    detail: "No area mesh: analytic rays intersect the canonical curved boundary",
    modes: "glass-numeral optics"
  }
];

await mkdir(path.dirname(output), { recursive: true });
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
const sourceReceipt = await createPreviewSourceReceipt(repo, work, "mesh-atlas");
const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });

try {
  const baseUrl = `http://127.0.0.1:${port}/`;
  await waitForOwnedPreviewServer(baseUrl, sourceReceipt);
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--hide-scrollbars"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1,
    timezoneId: previewTimezone });
  const startMs = Date.parse(previewStart);

  for (const [index, item] of cases.entries()) {
    await openPreview(page,
      `${baseUrl}?mode=${item.mode}&format=hhmm&view=technical&ui=0`, sourceReceipt);
    await page.evaluate(() => {
      const simulations = window.ChronoSimulations;
      if (simulations.__meshAtlasWrapped) return;
      const draw = simulations.draw;
      simulations.draw = function captureGeometry(mode, env) {
        const result = draw(mode, env);
        window.__meshAtlasScene = { mode, env };
        return result;
      };
      simulations.__meshAtlasWrapped = true;
    });
    await renderPreviewFrame(page, startMs + Math.round(item.progress * 60_000));
    await page.evaluate((kind) => {
      document.querySelector("#mesh-atlas-overlay")?.remove();
      const scene = window.__meshAtlasScene;
      if (!scene) throw new Error("Simulation geometry was not captured");
      const { env } = scene;
      const overlay = document.createElement("canvas");
      overlay.id = "mesh-atlas-overlay";
      overlay.width = env.w;
      overlay.height = env.h;
      Object.assign(overlay.style, {
        position: "absolute", inset: "0", width: "100%", height: "100%",
        zIndex: "7", pointerEvents: "none"
      });
      document.querySelector("#stage").append(overlay);
      const ctx = overlay.getContext("2d");
      const cyan = "rgba(137, 208, 226, 0.42)";
      const cyanStrong = "rgba(181, 232, 241, 0.82)";
      const orange = "rgba(242, 162, 83, 0.82)";
      const orangeFill = "rgba(242, 162, 83, 0.18)";

      function traceContours(contours, color = orange, width = 2) {
        if (!contours) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineJoin = "round";
        ctx.beginPath();
        for (const loop of contours) {
          if (!loop.length) continue;
          ctx.moveTo(loop[0].x, loop[0].y);
          for (let i = 1; i < loop.length; i++) ctx.lineTo(loop[i].x, loop[i].y);
          ctx.closePath();
        }
        ctx.stroke();
        ctx.restore();
      }

      function drawDomainMesh(mesh) {
        const originX = mesh.originX || 0;
        const originY = mesh.originY || 0;
        const grid = new Path2D();
        for (let cell = 0; cell < mesh.active.length; cell++) {
          if (!mesh.active[cell]) continue;
          const column = cell % mesh.columns;
          const row = Math.floor(cell / mesh.columns);
          grid.rect(originX + column * mesh.cellWidth, originY + row * mesh.cellHeight,
            mesh.cellWidth, mesh.cellHeight);
        }
        ctx.save();
        ctx.strokeStyle = cyan;
        ctx.lineWidth = 0.45;
        ctx.stroke(grid);
        ctx.fillStyle = orangeFill;
        ctx.strokeStyle = orange;
        ctx.lineWidth = 1.1;
        for (let cell = 0; cell < mesh.boundary.length; cell++) {
          if (!mesh.boundary[cell]) continue;
          for (const triangle of mesh.elements[cell] || []) {
            ctx.beginPath();
            ctx.moveTo(originX + triangle[0].x, originY + triangle[0].y);
            ctx.lineTo(originX + triangle[1].x, originY + triangle[1].y);
            ctx.lineTo(originX + triangle[2].x, originY + triangle[2].y);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }
        }
        ctx.restore();
        traceContours(env.mask.contours);
      }

      function drawStructuralMesh(mesh) {
        const { state, renderX, renderY } = mesh;
        ctx.save();
        ctx.strokeStyle = cyanStrong;
        ctx.lineWidth = 0.72;
        ctx.globalAlpha = 0.72;
        ctx.beginPath();
        for (const bond of state.bonds) {
          ctx.moveTo(renderX(bond.ia), renderY(bond.ia));
          ctx.lineTo(renderX(bond.ib), renderY(bond.ib));
        }
        ctx.stroke();
        ctx.fillStyle = orange;
        for (const index of state.structuralBoundaryIndices || []) {
          ctx.beginPath();
          ctx.arc(renderX(index), renderY(index), 1.25, 0, 2 * Math.PI);
          ctx.fill();
        }
        ctx.restore();
        traceContours(env.mask.contours, orange, 1.8);
      }

      function drawSoftMesh() {
        const mask = env.mask;
        const spacing = Math.max(3.5, mask.bounds.height / 32);
        const state = window.SoftStructures.create(mask, spacing, false, env.seed);
        const response = window.SoftStructures.sample(state, env.progress, env.seek);
        const pose = window.SoftStructures.positions(state, response, 2.4);
        const triangles = new Path2D();
        for (const { ids } of state.elements) {
          triangles.moveTo(pose.x[ids[0]], pose.y[ids[0]]);
          triangles.lineTo(pose.x[ids[1]], pose.y[ids[1]]);
          triangles.lineTo(pose.x[ids[2]], pose.y[ids[2]]);
          triangles.closePath();
        }
        ctx.save();
        ctx.strokeStyle = cyanStrong;
        ctx.globalAlpha = 0.78;
        ctx.lineWidth = 0.66;
        ctx.stroke(triangles);
        ctx.fillStyle = orange;
        for (const [index] of state.boundary) {
          ctx.beginPath();
          ctx.arc(pose.x[index], pose.y[index], 1.2, 0, 2 * Math.PI);
          ctx.fill();
        }
        ctx.restore();
      }

      function drawParticles(particles) {
        ctx.save();
        ctx.strokeStyle = cyanStrong;
        ctx.lineWidth = 0.75;
        ctx.globalAlpha = 0.64;
        for (const particle of particles || []) {
          if (particle.active === false) continue;
          ctx.beginPath();
          ctx.arc(particle.x, particle.y, particle.radius, 0, 2 * Math.PI);
          ctx.stroke();
        }
        ctx.restore();
        traceContours(env.mask.contours, orange, 2.1);
      }

      const geometry = env.geometry || {};
      if (kind === "domain" && geometry.domainMesh) drawDomainMesh(geometry.domainMesh);
      else if (kind === "structural" && geometry.mesh) drawStructuralMesh(geometry.mesh);
      else if (kind === "soft") drawSoftMesh();
      else if (kind === "particles") drawParticles(geometry.particles);
      else if (kind === "contour") traceContours(env.mask.contours, orange, 2.4);
      else if (kind === "proxy") {
        traceContours(env.mask.contours, cyanStrong, 1.5);
        ctx.save();
        ctx.fillStyle = orange;
        for (const slot of env.mask.slots.filter(slot => slot.index != null)) {
          ctx.beginPath();
          ctx.arc(slot.left + env.mask.pitch * 0.5, env.mask.bounds.cy, 3.2, 0, 2 * Math.PI);
          ctx.fill();
        }
        ctx.restore();
      }
    }, item.kind);
    await page.screenshot({ path: path.join(work, `${String(index).padStart(2, "0")}-${item.mode}.png`) });
  }

  const cards = [];
  for (const [index, item] of cases.entries()) {
    const source = await readFile(path.join(work, `${String(index).padStart(2, "0")}-${item.mode}.png`));
    const escape = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    cards.push(`<figure>
      <div class="image"><img src="data:image/png;base64,${source.toString("base64")}"></div>
      <figcaption><h2>${escape(item.title)}</h2><p>${escape(item.detail)}</p><small>${escape(item.modes)}</small></figcaption>
    </figure>`);
  }
  await page.setViewportSize({ width: 1800, height: 1330 });
  await page.setContent(`<!doctype html><style>
    :root { color-scheme: dark; --ink: #060a0d; --panel: #0d1419; --paper: #d9e1e5;
      --muted: #8fa1aa; --cyan: #89d0e2; --orange: #f2a253; }
    * { box-sizing: border-box; }
    html, body { margin: 0; width: 1800px; min-height: 1330px; background: var(--ink); color: var(--paper); }
    body { padding: 48px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      background: radial-gradient(circle at 50% 0%, #13222b 0, var(--ink) 42%); }
    header { height: 112px; display: flex; justify-content: space-between; align-items: flex-start; }
    h1 { margin: 0; font: 650 26px/1.1 ui-monospace, SFMono-Regular, Menlo, monospace;
      letter-spacing: .13em; text-transform: uppercase; }
    header p { margin: 12px 0 0; color: var(--muted); font-size: 15px; letter-spacing: .025em; }
    .key { display: flex; gap: 24px; padding-top: 2px; color: var(--muted); font-size: 14px; }
    .swatch::before { content: ""; display: inline-block; width: 22px; height: 2px; margin: 0 8px 4px 0;
      background: var(--cyan); }
    .swatch.orange::before { background: var(--orange); }
    main { display: grid; grid-template-columns: repeat(3, 1fr); gap: 22px; }
    figure { margin: 0; overflow: hidden; border: 1px solid rgba(137, 208, 226, .16); border-radius: 14px;
      background: linear-gradient(145deg, rgba(20, 31, 38, .96), rgba(8, 13, 17, .98));
      box-shadow: 0 18px 44px rgba(0, 0, 0, .24); }
    .image { aspect-ratio: 16/9; overflow: hidden; background: #070b0e; border-bottom: 1px solid rgba(137, 208, 226, .12); }
    img { display: block; width: 100%; height: 100%; object-fit: cover; }
    figcaption { height: 92px; padding: 15px 18px 13px; }
    h2 { margin: 0 0 6px; color: var(--paper); font-size: 16px; line-height: 1.1; letter-spacing: .045em;
      text-transform: uppercase; }
    figcaption p { margin: 0 0 8px; color: #b5c2c8; font: 13px/1.25 system-ui, sans-serif; }
    small { display: block; color: var(--orange); font-size: 11px; line-height: 1.15; letter-spacing: .015em; }
  </style><header><div><h1>Tempus Agit · computational geometry atlas</h1>
    <p>Actual solver and renderer geometry from the current build · 12:34 specimen</p></div>
    <div class="key"><span class="swatch">cells / elements</span><span class="swatch orange">cut cells / canonical boundary</span></div>
  </header><main>${cards.join("")}</main>`);
  await page.screenshot({ path: output, fullPage: true });
  await browser.close();
  console.log(output);
} finally {
  server.kill("SIGTERM");
  await rm(work, { recursive: true, force: true });
}
