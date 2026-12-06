import type { ValidationIssue } from './types.js';

// Accept the JSON schema produced by any resource contract or schema builder.
export function validateInput<S extends { type: string | readonly string[] }>(
  value: unknown, schema: S, path?: string, partial?: boolean
): ValidationIssue | null;
