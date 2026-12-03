/** #9185 — check the fields a create handler uses before it binds or writes them. */
import type { Context } from 'hono';
import { refuse } from './refusal';

type FieldRule =
  | { kind: 'text'; max: number; required?: boolean }
  | { kind: 'id' | 'number' | 'integer' | 'form-id' | 'form-integer'; required?: boolean };

export const requiredText = (max: number): FieldRule => ({ kind: 'text', max, required: true });
export const optionalText = (max: number): FieldRule => ({ kind: 'text', max });
export const requiredId: FieldRule = { kind: 'id', required: true };
export const optionalId: FieldRule = { kind: 'id' };
export const optionalNumber: FieldRule = { kind: 'number' };
export const optionalInteger: FieldRule = { kind: 'integer' };
// Syndicate creation has accepted integer strings as well as numbers.
export const optionalFormId: FieldRule = { kind: 'form-id' };
export const optionalFormInteger: FieldRule = { kind: 'form-integer' };

export function invalidField(c: Context<any>, field: string, message: string): Response {
  return refuse(c, 400, { code: 'invalid_field', message, extra: { field } });
}

export function validateCreateFields(
  c: Context<any>,
  body: Record<string, unknown>,
  rules: Record<string, FieldRule>,
): Response | null {
  for (const [field, rule] of Object.entries(rules)) {
    const value = body[field];
    const isId = rule.kind === 'id' || rule.kind === 'form-id';
    const acceptsFormString = rule.kind === 'form-integer' || rule.kind === 'form-id';
    if (value == null || (value === '' && (isId || acceptsFormString))) {
      if (rule.required) return invalidField(c, field, `${field} is required.`);
      continue;
    }
    if (rule.kind === 'text') {
      if (typeof value !== 'string') return invalidField(c, field, `${field} must be text.`);
      if (rule.required && !value.trim()) return invalidField(c, field, `${field} is required.`);
      if (value.length > rule.max) return invalidField(c, field, `${field} must be at most ${rule.max} characters.`);
      continue;
    }
    const numeric = acceptsFormString && typeof value === 'string' && /^-?\d+$/.test(value.trim())
      ? Number(value) : value;
    if (rule.kind === 'number') {
      if (typeof numeric !== 'number' || !Number.isFinite(numeric)) {
        return invalidField(c, field, `${field} must be a finite number.`);
      }
    } else if (typeof numeric !== 'number' || !Number.isSafeInteger(numeric) || (isId && numeric <= 0)) {
      return invalidField(c, field, `${field} must be ${isId ? 'a positive integer' : 'an integer'}.`);
    }
  }
  return null;
}
