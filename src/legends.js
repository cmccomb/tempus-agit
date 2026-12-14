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
    return (mode, definition) => {
      element.hidden = !definition;
      if (!definition) return;
      const next = JSON.stringify([mode, definition]);
      if (next === previous) return;
      previous = next;
      element.dataset.mode = mode;
      element.dataset.encoding = definition.stops ? "scale" : "key";
      const caption = node("figcaption", "legend-title", definition.title);
      const content = [caption];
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
        for (const [shape, color, label] of definition.keys) {
          const item = node("li", "");
          const marker = node("span", `legend-mark legend-mark-${shape}`);
          marker.style.setProperty("--mark", color);
          marker.setAttribute("aria-hidden", "true");
          if (shape === "force") item.title = "Arrow points in the force direction. Length increases with magnitude within this mode.";
          if (shape === "displacement") item.title = "Dashed arrow points in the prescribed direction. Length increases with imposed motion within this mode.";
          item.append(marker, node("span", "", label));
          list.append(item);
        }
        content.push(list);
      }
      if (definition.note) content.push(node("div", "legend-note", definition.note));
      element.replaceChildren(...content);
    };
  }

  root.ChronoLegends = { mount };
})(globalThis);
