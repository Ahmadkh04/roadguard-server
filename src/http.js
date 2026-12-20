// Errors and request checks. Errors are sent as {"detail": "..."} like before,
// so the app and the website show the same messages.

export class HttpError extends Error {
  constructor(status, detail, headers) {
    super(typeof detail === 'string' ? detail : 'Invalid request');
    this.status = status;
    this.detail = detail;
    this.headers = headers;
  }
}

// 422 with a list of problems (the app shows "Please check the fields and try again.")
export const invalid = (field, msg) => new HttpError(422, [{ loc: [field], msg }]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function uuidParam(value, field = 'id') {
  if (!UUID_RE.test(value || '')) throw invalid(field, 'Input should be a valid UUID');
  return value.toLowerCase();
}

export function number(value, field, { min, max, required = true, integer = false, def } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw invalid(field, 'Field required');
    return def ?? null;
  }
  const n = typeof value === 'number' ? value : Number(value);
  if (typeof value === 'boolean' || !Number.isFinite(n) || (integer && !Number.isInteger(n))) {
    throw invalid(field, integer ? 'Input should be a valid integer' : 'Input should be a valid number');
  }
  if (min !== undefined && n < min) throw invalid(field, `Input should be greater than or equal to ${min}`);
  if (max !== undefined && n > max) throw invalid(field, `Input should be less than or equal to ${max}`);
  return n;
}

export function text(value, field, { min = 0, max, required = true, pattern } = {}) {
  if (value === undefined || value === null) {
    if (required) throw invalid(field, 'Field required');
    return null;
  }
  if (typeof value !== 'string') throw invalid(field, 'Input should be a valid string');
  if (value.length < min) throw invalid(field, `String should have at least ${min} characters`);
  if (max !== undefined && value.length > max) throw invalid(field, `String should have at most ${max} characters`);
  if (pattern && !pattern.test(value)) throw invalid(field, `String should match pattern '${pattern.source}'`);
  return value;
}

// Same idea as the old email check: name@domain.tld, and no reserved test domains
const RESERVED = ['local', 'localhost', 'test', 'invalid', 'example', 'arpa', 'onion', 'internal'];
export function email(value, field = 'email') {
  const v = text(value, field, { max: 254 }).trim();
  const m = /^[^\s@]+@([^\s@]+\.([a-z]{2,}))$/i.exec(v);
  if (!m) throw invalid(field, 'value is not a valid email address');
  if (RESERVED.includes(m[2].toLowerCase())) {
    throw invalid(field, 'value is not a valid email address: The part after the @-sign is a special-use or reserved name that cannot be used with email.');
  }
  return v;
}

export function body(req) {
  return req.body && typeof req.body === 'object' ? req.body : {};
}
