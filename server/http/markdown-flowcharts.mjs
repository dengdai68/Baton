// Flowcharts are returned as passive images. Unsupported Markdown fences retain their source.
import { marked } from 'marked';
import { renderMermaidSVG } from 'beautiful-mermaid';

export function markdownFlowcharts(content) {
  const diagrams = [];
  if (!/(?:`{3,}|~{3,})(?:mermaid|flowchart)\b/i.test(content)) return diagrams;
  let attempts = 0;
  let remaining = 1024 * 1024;
  marked.walkTokens(marked.lexer(content), token => {
    if (token.type !== 'code' || !/^(mermaid|flowchart)$/i.test(token.lang || '')) return;
    const code = token.text;
    const definition = code.replace(/^\s*%%[^\n]*$/gm, '').trim();
    if (!/^(flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/.test(definition) || code.length > 4096 ||
        code.split('\n').length > 80 || attempts >= 12 || remaining <= 0) return;
    attempts++;
    try {
      const svg = renderMermaidSVG(definition).replace(/@import url\([^)]*\);/g, '');
      const dimensions = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
      if (!dimensions || !Number(dimensions[2])) return;
      const encoded = Buffer.from(svg).toString('base64');
      if (encoded.length > remaining) return;
      remaining -= encoded.length;
      diagrams.push({ code, uri: 'data:image/svg+xml;base64,' + encoded, ratio: Number(dimensions[1]) / Number(dimensions[2]) });
    } catch { /* Keep the original code block when a diagram cannot be rendered. */ }
  });
  return diagrams;
}
