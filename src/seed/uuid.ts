import { createHash } from 'node:crypto';

/** Fixed namespace for ChartLens seed UUIDs (randomly generated once). */
const NAMESPACE = '8f1c6a52-3d4e-4b7a-9c21-5e0f7d3a6b14';

/**
 * RFC 4122 version-5 (SHA-1, name-based) UUID. The same name always gives the
 * same UUID, which keeps generated bundles byte-for-byte reproducible.
 */
export function uuidV5(name: string, namespace: string = NAMESPACE): string {
  const nsBytes = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1').update(nsBytes).update(name, 'utf8').digest();
  const bytes = hash.subarray(0, 16);
  bytes[6] = ((bytes[6] as number) & 0x0f) | 0x50; // version 5
  bytes[8] = ((bytes[8] as number) & 0x3f) | 0x80; // RFC 4122 variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function urnUuid(name: string): string {
  return `urn:uuid:${uuidV5(name)}`;
}
