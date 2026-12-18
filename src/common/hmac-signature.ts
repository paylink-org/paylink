import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * HMAC-SHA256 request signing, following the ElectroCo pattern: the
 * signature covers `METHOD\npath\nbody` so none of them can be altered
 * in transit. The body is the raw request body when available; when only
 * the parsed JSON is available (direct controller calls in tests), the
 * canonical JSON encoding below is signed instead — it is a deterministic
 * function of the parsed body, so verification strength is equivalent.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
  return `{${entries.join(',')}}`;
}

export function signRequest(
  secret: string,
  method: string,
  path: string,
  rawBody: string,
): string {
  return createHmac('sha256', secret)
    .update(`${method.toUpperCase()}\n${path}\n${rawBody}`)
    .digest('hex');
}

export function signCanonicalBody(
  secret: string,
  method: string,
  path: string,
  body: unknown,
): string {
  return signRequest(secret, method, path, canonicalJson(body));
}

/**
 * Constant-time verification. Fails closed: a missing secret, a missing
 * signature, or a malformed (non-hex / wrong-length) signature is never
 * accepted.
 */
export function verifyRequestSignature(input: {
  secret: string;
  method: string;
  path: string;
  /** Raw body string when available, otherwise the parsed JSON body. */
  body: string | unknown;
  signature: string | undefined;
}): boolean {
  const { secret, method, path, body, signature } = input;
  if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature)) {
    return false;
  }
  const expected =
    typeof body === 'string'
      ? signRequest(secret, method, path, body)
      : signCanonicalBody(secret, method, path, body);
  const provided = Buffer.from(signature.toLowerCase());
  const wanted = Buffer.from(expected);
  return provided.length === wanted.length && timingSafeEqual(provided, wanted);
}
