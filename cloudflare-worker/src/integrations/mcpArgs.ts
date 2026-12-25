/**
 * D10416 (#10416): checks a custom MCP read's arguments against the tool's approved input schema before anything is
 * sent. The schema is the one the server listed in this session, whose fingerprint matched the member's approved
 * pin (`customMcp.ts` `callCustomTool`); none is stored.
 *
 * The schema is read as data, never compiled into code. Only the subset tool input schemas use is understood:
 * `type` (one, or a list), `properties`, `required`, `enum`, `items` (one schema), `additionalProperties` (a boolean;
 * `false` closes an object), `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, `maxItems`. Words that only
 * describe (`title`, `description`, `default`, `examples`, `format`, `$schema`, `$id`, `$comment`, `deprecated`,
 * `readOnly`, `writeOnly`) and vendor keys starting `x-` (such as `x-mcp-header`, which `mcpClient.ts`
 * mirrors into a request header) are ignored. Any other keyword (`$ref`, `oneOf`, `anyOf`, `allOf`, `not`, `pattern`,
 * `const`, `if`, a schema-valued `additionalProperties` and the rest) makes the schema `schema_unsupported`: a check
 * that skipped them would pass arguments the schema forbids.
 *
 * A refusal names its code and, at most, the property path. It never carries an argument's value.
 */

/** The serialised arguments' ceiling, in UTF-8 bytes. Above every read the custom MCP tests make; below a prompt. */
export const MCP_ARGS_MAX_BYTES = 16 * 1024;
/** How deep a schema or a value may nest before it is refused. */
export const MCP_ARGS_MAX_DEPTH = 16;

export type McpArgsCode =
  | 'arguments_too_large' | 'arguments_wrong_type' | 'arguments_missing_required' | 'arguments_unknown_key'
  | 'arguments_not_in_enum' | 'arguments_out_of_range' | 'schema_unsupported';

export type McpArgsCheck = { ok: true } | { ok: false; code: McpArgsCode; path: string };

const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);
const DESCRIBE = new Set(['title', 'description', 'default', 'examples', 'format', '$schema', '$id', '$comment', 'deprecated', 'readOnly', 'writeOnly']);
const CHECK = new Set(['type', 'properties', 'required', 'enum', 'items', 'additionalProperties', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems']);

const encoder = new TextEncoder();
/** A value's JSON, measured in UTF-8 bytes; null when it cannot be serialised. */
export function jsonBytes(value: unknown): number | null {
  try { return encoder.encode(JSON.stringify(value ?? null)).length; } catch { return null; }
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (code: McpArgsCode, path: string): McpArgsCheck => ({ ok: false, code, path });
const OK: McpArgsCheck = { ok: true };

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function matchesType(v: unknown, t: string): boolean {
  switch (t) {
    case 'integer': return typeof v === 'number' && Number.isInteger(v);
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    default: return typeOf(v) === t;
  }
}

/** Whether a schema uses only the subset above, all the way down. */
function supported(schema: unknown, depth: number): boolean {
  if (depth > MCP_ARGS_MAX_DEPTH || !isPlain(schema)) return false;
  for (const [k, v] of Object.entries(schema)) {
    if (DESCRIBE.has(k) || k.startsWith('x-')) continue; // `x-` keys are vendor annotations (D2407's `x-mcp-header`)
    if (!CHECK.has(k)) return false;
    switch (k) {
      case 'type': {
        const list = Array.isArray(v) ? v : [v];
        if (!list.length || !list.every((t) => typeof t === 'string' && TYPES.has(t))) return false;
        break;
      }
      case 'properties':
        if (!isPlain(v) || !Object.values(v).every((p) => supported(p, depth + 1))) return false;
        break;
      case 'required':
        if (!Array.isArray(v) || !v.every((r) => typeof r === 'string')) return false;
        break;
      case 'enum':
        if (!Array.isArray(v) || !v.length) return false;
        break;
      case 'items':
        if (!supported(v, depth + 1)) return false;
        break;
      case 'additionalProperties':
        if (typeof v !== 'boolean') return false;
        break;
      default: // the numeric bounds
        if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    }
  }
  return true;
}

const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
};

function check(value: unknown, schema: Record<string, unknown>, path: string, depth: number): McpArgsCheck {
  if (depth > MCP_ARGS_MAX_DEPTH) return fail('arguments_too_large', path);
  if (schema.type !== undefined) {
    const list = (Array.isArray(schema.type) ? schema.type : [schema.type]) as string[];
    if (!list.some((t) => matchesType(value, t))) return fail('arguments_wrong_type', path);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => same(e, value))) return fail('arguments_not_in_enum', path);
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) return fail('arguments_out_of_range', path);
    if (typeof schema.maximum === 'number' && value > schema.maximum) return fail('arguments_out_of_range', path);
  }
  if (typeof value === 'string') {
    const n = [...value].length; // JSON Schema counts characters (code points), not UTF-16 units
    if (typeof schema.minLength === 'number' && n < schema.minLength) return fail('arguments_out_of_range', path);
    if (typeof schema.maxLength === 'number' && n > schema.maxLength) return fail('arguments_out_of_range', path);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) return fail('arguments_out_of_range', path);
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return fail('arguments_out_of_range', path);
    if (isPlain(schema.items)) {
      for (let i = 0; i < value.length; i++) {
        const r = check(value[i], schema.items, `${path}[${i}]`, depth + 1);
        if (!r.ok) return r;
      }
    }
  }
  if (isPlain(value)) {
    const props = isPlain(schema.properties) ? schema.properties : {};
    for (const r of Array.isArray(schema.required) ? schema.required as string[] : []) {
      if (!Object.hasOwn(value, r) || value[r] === undefined) return fail('arguments_missing_required', `${path}.${r}`);
    }
    for (const [k, v] of Object.entries(value)) {
      if (Object.hasOwn(props, k)) {
        const r = check(v, props[k] as Record<string, unknown>, `${path}.${k}`, depth + 1);
        if (!r.ok) return r;
      } else if (schema.additionalProperties === false) {
        return fail('arguments_unknown_key', path); // the unknown key's name is caller text: not echoed
      }
    }
  }
  return OK;
}

/**
 * The arguments checked against a tool's listed input schema. An absent schema is not "anything goes": it is
 * `schema_unsupported`, as is a root that does not describe an object, so a read is never sent unchecked.
 */
export function checkMcpArguments(schema: unknown, args: unknown): McpArgsCheck {
  const bytes = jsonBytes(args);
  if (bytes === null || bytes > MCP_ARGS_MAX_BYTES) return fail('arguments_too_large', '$');
  if (!supported(schema, 0)) return fail('schema_unsupported', '$');
  const root = schema as Record<string, unknown>;
  const rootTypes = root.type === undefined ? [] : Array.isArray(root.type) ? root.type : [root.type];
  if (!rootTypes.includes('object')) return fail('schema_unsupported', '$');
  return check(args ?? {}, root, '$', 0);
}

/**
 * D10616: whether a tool's answer fits the output schema approved with it. True when there is no schema, or when it uses
 * a keyword this check does not read: such an answer stays untyped data, as it was. The size of an answer is capped by
 * the MCP client and by the caller, not here.
 */
export function mcpOutputFits(schema: unknown, data: unknown): boolean {
  if (schema === null || schema === undefined || !supported(schema, 0)) return true;
  return check(data, schema as Record<string, unknown>, '$', 0).ok;
}
