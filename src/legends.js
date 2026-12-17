(function (root) {
  "use strict";

  function node(tag, className, text) {
    const element = document.createElement(tag);
    element.className = className;
    if (text) element.textContent = text;
    return element;
  }

  function mount(element) {
    let previous = "";
    const selectedGroups = new Map();
    const update = (mode, definition, obstacle) => {
      element.hidden = !definition;
      if (!definition) return;
      const next = JSON.stringify([mode, definition, Boolean(obstacle)]);
      if (next === previous) return;
      previous = next;
      element.dataset.mode = mode;
      element.dataset.obstacle = String(Boolean(obstacle));
      element.dataset.encoding = definition.stops ? "scale" : "key";
      const simulationName = root.ChronoModes.META[mode].name;
      const caption = node("figcaption", "legend-title", simulationName);
      const content = [caption];
      if (definition.title && definition.title.toUpperCase() !== simulationName) {
        content.push(node("div", "legend-quantity", definition.title));
      }
      if (definition.stops) {
        const bar = node("div", "legend-bar");
        bar.style.background = `linear-gradient(to right, ${definition.stops.map(([at, color]) => `${color} ${100 * at}%`).join(", ")})`;
        bar.setAttribute("aria-hidden", "true");
        const ticks = node("div", "legend-ticks");
        for (const tick of definition.ticks) ticks.append(node("span", "", tick));
        content.push(bar, ticks);
      }
      if (definition.keys) {
        const list = node("ul", "legend-key");
        for (const [shape, color, label, group] of definition.keys) {
          const item = node("li", "");
          const marker = node("span", `legend-mark legend-mark-${shape}`);
          marker.style.setProperty("--mark", color);
          marker.setAttribute("aria-hidden", "true");
          if (shape === "force") item.title = "Arrow points in the force direction. Length increases with magnitude within this mode.";
          if (shape === "displacement") item.title = "Dashed arrow points in the prescribed direction. Length increases with imposed motion within this mode.";
          const text = node("span", "", label);
          if (group) {
            const button = node("button", "legend-filter");
            button.type = "button";
            button.dataset.group = group;
            button.setAttribute("aria-pressed", String(selectedGroups.get(mode) === group));
            button.append(marker, text);
            button.addEventListener("click", () => {
              const nextGroup = selectedGroups.get(mode) === group ? null : group;
              selectedGroups.set(mode, nextGroup);
              for (const control of list.querySelectorAll("button")) {
                control.setAttribute("aria-pressed", String(control.dataset.group === nextGroup));
              }
            });
            item.append(button);
          } else item.append(marker, text);
          list.append(item);
        }
        content.push(list);
      }
      if (definition.note) content.push(node("div", "legend-note", definition.note));
      element.replaceChildren(...content);
    };
    update.focus = mode => selectedGroups.get(mode) ?? null;
    return update;
  }

  function layout(width, height) {
    const inset = Math.max(12, Math.min(72, width * 0.04));
    const bottomInset = height <= 420 ? 12 : Math.max(12, Math.min(56, height * 0.046));
    const panelWidth = Math.max(0, Math.min(width <= 520 && height >= 440 ? 290 : 330, width - 2 * inset));
    const panelHeight = height <= 420 ? 107 : 128;
    const right = width - inset, bottom = height - bottomInset;
    const left = right - panelWidth, top = bottom - panelHeight;
    const radius = 10;
    const corners = [[right - radius, top + radius], [right - radius, bottom - radius],
      [left + radius, bottom - radius], [left + radius, top + radius]];
    const contour = corners.flatMap(([x, y], corner) => Array.from({ length: 7 }, (_, step) => {
      const angle = (corner - 1 + step / 6) * Math.PI * 0.5;
      return { x: x + Math.cos(angle) * radius, y: y + Math.sin(angle) * radius };
    }));
    return { inset, bottomInset, panelWidth, panelHeight, left, right, top, bottom, radius, contour,
      style: { "--legend-inset": `${inset}px`, "--legend-bottom": `${bottomInset}px`,
        "--legend-width": `${panelWidth}px`, "--legend-height": `${panelHeight}px` },
      contains: root.NumeralGeometry.prepareContains([contour])
    };
  }

  root.ChronoLegends = { layout, mount };
})(globalThis);
