/** Pointer geometry for HTML timestamps painted inside Markmap SVG foreignObjects. */
export function syncMindmapTimestampTargets(svg: SVGSVGElement, graphGroup: SVGGElement, hitLayer: SVGGElement) {
  const activeTimePaths = new Set<string>();
  const inverse = graphGroup.getScreenCTM()?.inverse();
  svg.querySelectorAll<SVGGElement>(".markmap-node").forEach(node => {
    const hitPath = node.getAttribute("data-path");
    const time = node.querySelector<HTMLElement>(".mindmap-node-time[data-locate-seconds]");
    if (time && hitPath && inverse) {
      activeTimePaths.add(hitPath);
      // WebKit can paint a foreignObject button correctly but hit-test its parent instead.
      // Keep the semantic HTML button for keyboard access; the SVG surface owns pointer hits.
      let target = [...hitLayer.querySelectorAll<SVGRectElement>("rect.mindmap-time-hit-target")]
        .find(item => item.dataset.mindmapTimePath === hitPath);
      if (!target) {
        target = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        target.classList.add("mindmap-time-hit-target");
        target.dataset.mindmapTimePath = hitPath;
        hitLayer.appendChild(target);
      }
      const rect = time.getBoundingClientRect();
      const start = new DOMPoint(rect.left, rect.top).matrixTransform(inverse);
      const end = new DOMPoint(rect.right, rect.bottom).matrixTransform(inverse);
      for (const [name, value] of Object.entries({ x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y })) {
        const next = String(value);
        if (target.getAttribute(name) !== next) target.setAttribute(name, next);
      }
      if (target.dataset.locateSeconds !== time.dataset.locateSeconds) target.dataset.locateSeconds = time.dataset.locateSeconds;
    }
  });
  hitLayer.querySelectorAll<SVGRectElement>(":scope > rect.mindmap-time-hit-target").forEach(target => {
    if (!activeTimePaths.has(target.dataset.mindmapTimePath || "")) target.remove();
  });
}
