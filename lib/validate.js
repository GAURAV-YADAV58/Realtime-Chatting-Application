import { HttpError } from './errors.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function text(value, label, { min = 1, max = 200 } = {}) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (v.length < min) throw new HttpError(400, min === 1 ? `${label} is required.` : `${label} must be at least ${min} characters.`);
  if (v.length > max) throw new HttpError(400, `${label} must be at most ${max} characters.`);
  return v;
}

export function email(value) {
  const v = text(value, 'Email', { max: 254 }).toLowerCase();
  if (!EMAIL_RE.test(v)) throw new HttpError(400, 'Enter a valid email address.');
  return v;
}

export function password(value, label = 'Password') {
  if (typeof value !== 'string' || value.length < 8) throw new HttpError(400, `${label} must be at least 8 characters.`);
  if (value.length > 200) throw new HttpError(400, `${label} is too long.`);
  return value;
}

export function uuid(value, label = 'Id') {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new HttpError(400, `${label} is not valid.`);
  return value;
}

export function uuidList(value, label) {
  if (!Array.isArray(value)) throw new HttpError(400, `${label} must be a list.`);
  return [...new Set(value.map((v) => uuid(v, label)))];
}

// An optional on/off setting: undefined means "leave it as it is".
export function bool(value, label) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new HttpError(400, `${label} must be on or off.`);
  return value;
}

// A message id from a query string or body: a positive whole number, or nothing.
export function optionalId(value, label = 'Message') {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, `${label} is not valid.`);
  return n;
}
