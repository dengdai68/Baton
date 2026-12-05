/**
 * Copyright (c) 2006-2026, JGraph Holdings Ltd
 * Copyright (c) 2006-2026, draw.io AG
 */
/*
 * Baton design prototype adaptation of draw.io v32.7.10, diagramly/Editor.js.
 * See README.md and LICENSE-Drawio.txt. The upstream functions below keep
 * their original bodies. Local glue supplies cell geometry and canvas state.
 */
(() => {
  'use strict';
  const Editor = {};
  const mxConstants = { NONE: 'none' };
  const mxUtils = {
    getValue(style, key, defaultValue) { return style?.[key] ?? defaultValue; },
  };
  const defaults = rough.generator().defaultOptions;
  const optionsSource = { getDefaultOptions: () => defaults };

  class RoughCanvas {
    constructor(id, style, colors, bounds) {
      this.rc = optionsSource;
      this.shape = { state: { cell: { id } }, style, bounds, scale: 1 };
      this.canvas = {
        state: {
          strokeColor: colors.stroke,
          fillColor: colors.fill,
          strokeWidth: colors.strokeWidth,
          gradientColor: mxConstants.NONE,
        },
      };
    }
  }

	Editor.createRoughCanvas = function(c)
	{
		var rc = rough.canvas(
		{
			// Provides expected function but return value is not used
			getContext: function()
			{
				return c;
			}
		});

		rc.draw = function(drawable)
		{
			var sets = drawable.sets || [];
			var o = drawable.options || this.getDefaultOptions();

			for (var i = 0; i < sets.length; i++)
			{
				var drawing = sets[i];

				switch (drawing.type)
				{
					case 'path':
						if (o.stroke != null)
						{
							this._drawToContext(c, drawing, o);
						}
						break;
					case 'fillPath':
						this._drawToContext(c, drawing, o);
						break;
					case 'fillSketch':
						this.fillSketch(c, drawing, o);
						break;
				}
			}
		};

		rc.fillSketch = function(ctx, drawing, o)
		{
			var strokeColor = c.state.strokeColor;
			var strokeWidth = c.state.strokeWidth;
			var strokeAlpha = c.state.strokeAlpha;
			var dashed = c.state.dashed;

			var fweight = o.fillWeight;
			if (fweight < 0)
			{
				fweight = o.strokeWidth / 2;
			}

			c.setStrokeAlpha(c.state.fillAlpha);
			c.setStrokeColor(o.fill || '');
			c.setStrokeWidth(fweight);
			c.setDashed(false);

			var prev = (ctx.root != null) ? ctx.root.lastChild : null;

			this._drawToContext(ctx, drawing, o);

			// Tags the hachure fill path so getFlowAnimationPath skips it:
			// it is stroked in the FILL color and would otherwise win the
			// flow animation path selection for filled sketch shapes.
			if (ctx.root != null && ctx.root.lastChild != null &&
				ctx.root.lastChild != prev &&
				ctx.root.lastChild.nodeName == 'path')
			{
				ctx.root.lastChild.setAttribute('data-rough-fill', '1');
			}

			c.setDashed(dashed);
			c.setStrokeWidth(strokeWidth);
			c.setStrokeColor(strokeColor);
			c.setStrokeAlpha(strokeAlpha);
		};

		rc._drawToContext = function(ctx, drawing, o)
		{
			ctx.begin();

			for (var i = 0; i < drawing.ops.length; i++)
			{
				var item = drawing.ops[i];
				var data = item.data;

				switch (item.op)
				{
					case 'move':
						ctx.moveTo(data[0], data[1]);
						break;
					case 'bcurveTo':
						ctx.curveTo(data[0], data[1], data[2], data[3], data[4], data[5]);
						break;
					case 'lineTo':
						ctx.lineTo(data[0], data[1]);
						break;
				}
			};

			ctx.end();

			if (drawing.type === 'fillPath' && o.filled)
			{
				ctx.fill();
			}
			else
			{
				ctx.stroke();
			}
		};

		return rc;
	};

		RoughCanvas.prototype.getStyle = function(stroke, fill)
		{
			// Random seed created from cell ID
			var seed = 1;

			if (this.shape.state != null)
			{
				var str = this.shape.state.cell.id;

				if (str != null)
				{
					for (var i = 0; i < str.length; i++)
					{
					seed = ((seed << 5) - seed + str.charCodeAt(i)) << 0;
					}
				}
			}

			var style = {strokeWidth: this.canvas.state.strokeWidth, seed: seed, preserveVertices: true};
			var defs = this.rc.getDefaultOptions();

			if (stroke)
			{
				style.stroke = this.canvas.state.strokeColor === mxConstants.NONE ?
					'transparent' : this.canvas.state.strokeColor;
			}
			else
			{
				style.stroke = mxConstants.NONE;
			}

			var gradient = null;
			style.filled = fill;

			if (fill)
			{
				style.fill = this.canvas.state.fillColor === mxConstants.NONE ?
					'' : this.canvas.state.fillColor;
				gradient = this.canvas.state.gradientColor === mxConstants.NONE ?
					null : this.canvas.state.gradientColor;
			}
			else
			{
				style.fill = '';
			}

			// Applies cell style
			style['bowing'] = mxUtils.getValue(this.shape.style, 'bowing', defs['bowing']);
			style['hachureAngle'] = mxUtils.getValue(this.shape.style, 'hachureAngle', defs['hachureAngle']);
			style['curveFitting'] = mxUtils.getValue(this.shape.style, 'curveFitting', defs['curveFitting']);
			style['roughness'] = mxUtils.getValue(this.shape.style, 'jiggle', defs['roughness']);
			style['simplification'] = mxUtils.getValue(this.shape.style, 'simplification', defs['simplification']);
			style['disableMultiStroke'] = mxUtils.getValue(this.shape.style, 'disableMultiStroke', defs['disableMultiStroke']);
			style['disableMultiStrokeFill'] = mxUtils.getValue(this.shape.style, 'disableMultiStrokeFill', defs['disableMultiStrokeFill']);

			var hachureGap = mxUtils.getValue(this.shape.style, 'hachureGap', -1);
			style['hachureGap'] = (hachureGap == 'auto') ? -1 : hachureGap;
			style['dashGap'] = mxUtils.getValue(this.shape.style, 'dashGap', hachureGap);
			style['dashOffset'] = mxUtils.getValue(this.shape.style, 'dashOffset', hachureGap);
			style['zigzagOffset'] = mxUtils.getValue(this.shape.style, 'zigzagOffset', hachureGap);

			var fillWeight = mxUtils.getValue(this.shape.style, 'fillWeight', -1);
			style['fillWeight'] = (fillWeight == 'auto') ? -1 : fillWeight;

			var fillStyle = mxUtils.getValue(this.shape.style, 'fillStyle', 'auto');

			// Dots fill style is disable due to performance problems
			if (fillStyle == 'dots')
			{
				fillStyle = 'auto';
			}

			if (fillStyle == 'auto')
			{
				// Resolves light-dark colors to the currently rendered value before the
				// background comparison. Otherwise hex2rgb/color2hex resolves them to the
				// light value (detached canvas uses color-scheme normal), so any light-dark
				// fill with a white light value renders solid even in dark mode (where the
				// dark value applies and differs from the background).
				var preferDark = mxUtils.lightDarkColorSupported ?
					Editor.isDarkMode() : mxUtils.preferDarkColor;

				var resolveColor = function(color)
				{
					if (mxUtils.isLightDarkColor(color))
					{
						var ld = mxUtils.parseLightDarkColor(color);
						color = preferDark ? ld.dark : ld.light;
					}

					return mxUtils.hex2rgb(color);
				};

				// One of the following backgrounds for solid fill
				var bg = [resolveColor('#ffffff')];

				if (this.shape.state != null)
				{
					bg.push(resolveColor(this.shape.state.view.graph.shapeBackgroundColor));
				}

				if (Editor.isDarkMode())
				{
					bg.push(resolveColor(Editor.darkColor));
				}

				fillStyle = (style.fill != null && (gradient != null || mxUtils.indexOf(
					bg, resolveColor(style.fill)) >= 0)) ? 'solid' : defs['fillStyle'];
			}

			style['fillStyle'] = fillStyle;

			if (fill)
			{
				this.limitFill(style);
			}

			return style;
		};

		/**
		 * Maximum width plus height of shapes with a sketch fill. Larger shapes
		 * are filled solid. Default is 200000.
		 */
		RoughCanvas.prototype.maxFillSize = 200000;

		/**
		 * Maximum number of lines of a sketch fill (hachure lines, dashes or
		 * lines of zigzags). Default is 100000.
		 */
		RoughCanvas.prototype.maxFillCount = 100000;

		/**
		 * Limits the fill in the given style, as rough.js loops over the size of
		 * the shape (scan lines are mostly one unit apart) and over the size
		 * divided by the gaps (e.g. forever for dashGap=0;dashOffset=0 or
		 * zigzagOffset=0). Shapes larger than maxFillSize are filled solid, and
		 * the gaps are widened so that the fill has at most maxFillCount lines.
		 * Smaller fills are unchanged.
		 */
		RoughCanvas.prototype.limitFill = function(style)
		{
			var bounds = this.shape.bounds;
			var scale = this.shape.scale;
			var fillStyle = style['fillStyle'];

			if (bounds != null && scale > 0 && fillStyle != 'solid')
			{
				var w = bounds.width / scale;
				var h = bounds.height / scale;

				if (w + h > this.maxFillSize)
				{
					style['fillStyle'] = 'solid';
				}
				else
				{
					var gap = parseFloat(style['hachureGap']);
					gap = (gap < 0) ? 4 * style.strokeWidth : gap;

					if (gap >= 0)
					{
						var max = this.maxFillCount;

						// Hachure lines in both directions for cross-hatch
						// (rough.js uses a gap of at least 0.1)
						var g = Math.max(gap, 0.1);
						var minGap = ((fillStyle == 'cross-hatch') ? 2 : 1) * (w + h) / max;

						if (g < minGap)
						{
							g = minGap;
							style['hachureGap'] = g;
						}

						if (fillStyle == 'dashed')
						{
							var offset = parseFloat(style['dashOffset']);
							var dashGap = parseFloat(style['dashGap']);
							offset = (offset < 0) ? gap : offset;
							dashGap = (dashGap < 0) ? gap : dashGap;
							var dash = (w * h) / (g * max);

							if (offset + dashGap < dash)
							{
								var f = (offset + dashGap > 0) ? dash / (offset + dashGap) : 0;
								style['dashOffset'] = (f > 0) ? offset * f : dash / 2;
								style['dashGap'] = (f > 0) ? dashGap * f : dash / 2;
							}
						}
						else if (fillStyle == 'zigzag-line')
						{
							// Lines of zigzags (w * h / ((g + zigzag) * zigzag)), which
							// take twice as long to paint
							var zigzag = parseFloat(style['zigzagOffset']);
							zigzag = (zigzag < 0) ? gap : zigzag;
							var minZigzag = (Math.sqrt(g * g + 8 * w * h / max) - g) / 2;

							if (zigzag < minZigzag)
							{
								style['zigzagOffset'] = minZigzag;
							}
						}
					}
				}
			}
		};

  window.drawioRoughRenderer = Object.freeze({
    createCanvas: Editor.createRoughCanvas,
    styleFor(id, style, colors, bounds) {
      const cellStyle = { fillStyle: 'solid', ...style };
      if (!['solid', 'hachure'].includes(cellStyle.fillStyle)) {
        throw new RangeError('The prototype supports solid or hachure fillStyle.');
      }
      const hasPaint = color => Boolean(color && color !== mxConstants.NONE);
      const shape = new RoughCanvas(id, cellStyle, colors, bounds);
      return shape.getStyle(hasPaint(colors.stroke), hasPaint(colors.fill));
    },
  });
})();
