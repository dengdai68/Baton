(() => {
  'use strict';

  // draw.io's RoughCanvas replays each generated path into a small drawing
  // interface. Keep SVG paint values intact so the diagram can switch themes.
  function svgSink(root, paint, style) {
    const state = {
      strokeColor: paint.stroke,
      fillColor: paint.fill,
      strokeWidth: paint.strokeWidth,
      strokeAlpha: 1,
      fillAlpha: 1,
      dashed: style.dashed,
    };
    const commands = [];

    function appendPath(filled) {
      const path = root.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', commands.join(' '));
      path.setAttribute('fill', filled ? state.fillColor : 'none');
      path.setAttribute('stroke', filled ? 'none' : state.strokeColor);
      if (filled) {
        if (state.fillAlpha !== 1) path.setAttribute('fill-opacity', state.fillAlpha);
      } else {
        path.setAttribute('stroke-width', state.strokeWidth);
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
        if (state.strokeAlpha !== 1) path.setAttribute('stroke-opacity', state.strokeAlpha);
        if (state.dashed != null) {
          const dashed = state.dashed === true || Number(state.dashed) === 1;
          path.setAttribute('stroke-dasharray', dashed ? (style.dashPattern || '3 3') : 'none');
        }
      }
      root.append(path);
    }

    return {
      root, state,
      begin() { commands.length = 0; },
      moveTo(x, y) { commands.push('M', x, y); },
      lineTo(x, y) { commands.push('L', x, y); },
      curveTo(x1, y1, x2, y2, x, y) { commands.push('C', x1, y1, x2, y2, x, y); },
      end() {},
      stroke() { appendPath(false); },
      fill() { appendPath(true); },
      setStrokeAlpha(value) { state.strokeAlpha = value; },
      setStrokeColor(value) { state.strokeColor = value; },
      setStrokeWidth(value) { state.strokeWidth = value; },
      setDashed(value) { state.dashed = value; },
    };
  }

  const methods = new Set(['rectangle', 'line', 'ellipse', 'path']);
  window.drawSketchShape = function(root, id, geometry, options = {}) {
    const [method, ...coordinates] = geometry;
    if (!methods.has(method)) throw new TypeError(`Unknown sketch geometry: ${method}`);
    const { stroke = 'currentColor', fill = 'none', strokeWidth = 1.25, bounds, fillStyle = 'solid', ...cellStyle } = options;
    const paint = { stroke, fill, strokeWidth };
    const style = { ...cellStyle, fillStyle };
    const renderer = window.drawioRoughRenderer;
    const size = bounds ?? (method === 'rectangle' || method === 'ellipse'
      ? { width: coordinates[2], height: coordinates[3] }
      : undefined);
    const roughOptions = renderer.styleFor(id, style, paint, size);
    const canvas = renderer.createCanvas(svgSink(root, paint, style));
    canvas[method](...coordinates, roughOptions);
    return root;
  };
})();
