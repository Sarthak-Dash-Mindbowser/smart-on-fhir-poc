/**
 * OAuth 2.0 helpers shared by the app (Phase 2+) and the seeder.
 */

/**
 * `application/x-www-form-urlencoded` encoding of a single value (WHATWG URL
 * spec): like encodeURIComponent, but also escapes !'()* and uses '+' for space.
 */
export function formUrlEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+');
}

/**
 * HTTP Basic client authentication (`client_secret_basic`). RFC 6749 §2.3.1
 * requires client_id and secret to be form-urlencoded *before* base64, which
 * matters for ids or secrets that contain ':' or non-ASCII characters.
 */
export function clientSecretBasicHeader(clientId: string, clientSecret: string): string {
  const credentials = `${formUrlEncode(clientId)}:${formUrlEncode(clientSecret)}`;
  return `Basic ${Buffer.from(credentials, 'utf8').toString('base64')}`;
}
