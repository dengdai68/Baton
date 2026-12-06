// Document a string field for validation and generated help.
export const str = description => ({ type: 'string', description });

// Document an array whose entries are strings.
export const strings = description => ({ type: 'array', items: { type: 'string' }, description });

// Build a closed object. The same property order is used in CLI help.
export const object = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });

export const empty = object({});

// Describe one operation after transport decoding. Empty objects represent absent input.
export const operation = (body = empty, query = empty, input = body) => ({ body, query, input });
