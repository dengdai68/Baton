import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { contracts } from '../client/contracts/index.mjs';

const destination = new URL('../apps/mobile/src/api/contracts.generated.ts', import.meta.url);
const header = '// 自动生成，勿手改。生成命令：npm run generate:contracts';
const command = 'npm run generate:contracts';

// Convert resource, operation and field names into exported TypeScript identifiers.
function pascal(name) {
  return name.split(/[^a-zA-Z0-9]+/).filter(Boolean).map(part => part[0].toUpperCase() + part.slice(1)).join('');
}

// Render the JSON types used by the HTTP validator. Keep shared enum references named.
function render(schema, name, indent, enums) {
  if (schema.enum) {
    if (!enums.has(schema.enum)) enums.set(schema.enum, name);
    return enums.get(schema.enum);
  }
  if (Array.isArray(schema.type)) {
    return schema.type.map(type => render({ ...schema, type }, name, indent, enums)).join(' | ');
  }
  switch (schema.type) {
    case 'integer': return 'number';
    case 'string': case 'number': case 'boolean': case 'null': return schema.type;
    case 'array': return `Array<${render(schema.items, name + 'Item', indent, enums)}>`;
    case 'object': {
      const fields = Object.entries(schema.properties).map(([key, child]) => {
        const field = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
        const optional = schema.required?.includes(key) ? '' : '?';
        return `${indent}  ${field}${optional}: ${render(child, name + pascal(key), indent + '  ', enums)};`;
      });
      return fields.length ? ['{', ...fields, indent + '}'].join('\n') : 'Record<string, never>';
    }
    default: throw new Error(`Unsupported contract type at ${name}: ${schema.type}`);
  }
}

// Generate both transport views, including the closed empty body/query of no-input operations.
export function generateContractTypes(catalog) {
  const enums = new Map();
  const operations = [];
  for (const [resource, entries] of Object.entries(catalog)) {
    const prefix = resource === 'communications' ? 'Chat' : pascal(resource.replace(/s$/, ''));
    for (const [operation, { body, query }] of Object.entries(entries)) {
      const name = prefix + pascal(operation);
      for (const [suffix, schema] of [['Input', body], ['Query', query]]) {
        const type = name + suffix;
        operations.push(`export type ${type} = ${render(schema, type, '', enums)};`);
      }
    }
  }
  const literals = Array.from(enums, ([values, name]) => {
    const union = values.map(value => JSON.stringify(value));
    const line = `export type ${name} = ${union.join(' | ')};`;
    return line.length <= 120 ? line : `export type ${name} =\n  | ${union.join('\n  | ')};`;
  });
  return [header, ...literals, ...operations].join('\n\n') + '\n';
}

// Compare in memory so checking stale or missing output never rewrites the working tree.
export async function checkContractTypes(file, expected) {
  let existing;
  try {
    existing = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (existing !== expected) throw new Error(`手机端契约类型需要更新，请运行 ${command}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The local-only Mission API is not exposed by the mobile workspace service.
  const { missions, ...workspaceContracts } = contracts;
  const output = generateContractTypes(workspaceContracts);
  if (process.argv[2] === '--check') {
    try {
      await checkContractTypes(destination, output);
      console.log('Mobile contract types are up to date.');
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  } else if (process.argv.length === 2) {
    await writeFile(destination, output);
  } else {
    throw new Error('Usage: node scripts/generate-contract-types.mjs [--check]');
  }
}
