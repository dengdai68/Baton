// Accept Mermaid flowcharts only. A flowchart fence may omit the direction header.
export function flowchartDefinition(language, code) {
  if (!/^(mermaid|flowchart)$/i.test(language) || typeof code !== 'string' ||
      code.length > 4096 || code.split('\n').length > 80) return '';
  const source = code.replace(/^\s*%%[^\n]*$/gm, '').trim();
  if (/^(flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/.test(source)) return source;
  if (/^flowchart$/i.test(language) && /^[\w-]+(?:\s*[[({]|\s*(?:-->|==>|-\.->))/.test(source) &&
      /-->|==>|-\.->/.test(source)) return 'flowchart TD\n' + source;
  return '';
}
