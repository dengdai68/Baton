import { flowchartDefinition } from '../../client/flowcharts.mjs';
// Flowcharts are returned as passive images. Unsupported Markdown fences retain their source.
import { marked } from 'marked';
import { renderMermaidSVG } from 'beautiful-mermaid';

export function markdownFlowcharts(content) {
  const diagrams = [];
  if (!/(?:`{3,}|~{3,})\s*(?:mermaid|flowchart)\b/i.test(content)) return diagrams;
  marked.walkTokens(marked.lexer(content), token => {
    if (token.type === 'code' && diagrams.length < 12 && flowchartDefinition(token.lang, token.text))
      diagrams.push({ language: token.lang, code: token.text });
  });
  return renderFlowcharts(diagrams);
}

// The renderer consumes one statement per line. Split only outside node
// shapes, quoted text and edge labels, keeping the original code for lookup.
function separateStatements(source) {
  if (!source.includes(';')) return source;
  const closing = { '[': ']', '(': ')', '{': '}' };
  const stack = [];
  let result = '';
  for (const char of source) {
    const end = stack.at(-1);
    if (char === end) stack.pop();
    else if (end !== '"' && end !== '|') {
      if (char === '"' || (!end && char === '|')) stack.push(char);
      else if (closing[char]) stack.push(closing[char]);
      else if (!end && char === ';') {
        result += '\n';
        continue;
      }
    }
    result += char;
  }
  const lines = result.split('\n').filter(line => line.trim());
  return lines.length <= 80 ? lines.join('\n') : '';
}

// beautiful-mermaid silently drops an edge if its destination is missing.
// Inspect each statement before rendering so a partial graph cannot replace the source.
const missingDestination = /(?:-->|-\.->|==>|---|-\.-|===)[ \t]*(?:\|[^|\r\n]*\|[ \t]*)?;?[ \t]*$/m;

export function renderFlowcharts(blocks) {
  const diagrams = [];
  let remaining = 1024 * 1024;
  for (const {language, code} of blocks.slice(0, 12)) {
    const definition = separateStatements(flowchartDefinition(language, code));
    if (!definition || missingDestination.test(definition)) continue;
    try {
      const svg = renderMermaidSVG(definition).replace(/@import url\([^)]*\);/g, '');
      const dimensions = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
      if (!dimensions || !Number(dimensions[2])) continue;
      const encoded = Buffer.from(svg).toString('base64');
      if (encoded.length > remaining) continue;
      remaining -= encoded.length;
      diagrams.push({ code, uri: 'data:image/svg+xml;base64,' + encoded, ratio: Number(dimensions[1]) / Number(dimensions[2]) });
    } catch { /* Keep the original code block when a diagram cannot be rendered. */ }
  }
  return diagrams;
}
