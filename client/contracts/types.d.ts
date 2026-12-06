// Public type entry for shared contracts and subsequent generated operation inputs.
export type ContractCatalog = typeof import('./index.mjs').contracts;
export type Resource = keyof ContractCatalog;
export type Operation<R extends Resource> = keyof ContractCatalog[R];

// Input accepted by the desktop and CLI notification test.
export interface NotificationTestInput {
  deviceId?: string;
}

export type ValidationRule =
  | 'type' | 'enum' | 'pattern' | 'minLength' | 'maxLength' | 'minimum' | 'maximum'
  | 'uniqueItems' | 'minItems' | 'maxItems' | 'required' | 'additionalProperties' | 'minProperties';

export interface ValidationIssue {
  path: string;
  rule: ValidationRule;
  message: string;
}

// Public JSON response for an HTTP request rejected by a resource contract.
export interface HttpInputError {
  error: ValidationIssue['message'];
  field?: ValidationIssue['path'];
}
