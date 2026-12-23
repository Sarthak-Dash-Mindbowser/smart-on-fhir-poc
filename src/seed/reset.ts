/**
 * `--reset`: delete every resource carrying the chartlens-seed meta.tag.
 *
 * Uses plain FHIR searches (`_tag=system|code`) and `batch` Bundles of DELETE
 * entries, not server-specific bulk-delete features. Types are deleted in
 * dependency order (referrers first) so servers that enforce referential
 * integrity don't refuse to delete a Patient that is still referenced.
 */
import type { Bundle } from 'fhir/r4.js';
import { CHARTLENS } from '../fhir/codes.js';
import type { FetchFn } from '../fhir/fetch.js';
import { postBundle, searchAllIds, SeedHttpError } from './fhir-client.js';

/** Referrers before the resources they reference. */
export const RESET_ORDER = [
  'Provenance',
  'Observation',
  'MedicationRequest',
  'AllergyIntolerance',
  'Condition',
  'Encounter',
  'Device',
  'Medication',
  'Patient',
] as const;

const DELETE_CHUNK = 100;

export function buildDeleteBatch(resourceType: string, ids: readonly string[]): Bundle {
  return {
    resourceType: 'Bundle',
    type: 'batch',
    entry: ids.map((id) => ({ request: { method: 'DELETE', url: `${resourceType}/${encodeURIComponent(id)}` } })),
  };
}

export async function resetSeedData(
  fhirBaseUrl: string,
  accessToken: string,
  fetchFn: FetchFn,
  log: (line: string) => void = console.log,
): Promise<Record<string, number>> {
  const deleted: Record<string, number> = {};
  for (const resourceType of RESET_ORDER) {
    const query = new URLSearchParams({
      _tag: `${CHARTLENS.tagSystem}|${CHARTLENS.seedTag}`,
      _count: '100',
      _elements: 'id',
    });
    const ids = await searchAllIds(fhirBaseUrl, accessToken, resourceType, query, fetchFn);
    for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
      const chunk = ids.slice(i, i + DELETE_CHUNK);
      const response = await postBundle(fhirBaseUrl, accessToken, buildDeleteBatch(resourceType, chunk), fetchFn);
      const failures = (response.entry ?? []).filter((entry) => {
        const code = entry.response?.status?.trim().split(/\s+/)[0] ?? '';
        // 404/410: already gone, which is the outcome we want.
        return !['200', '202', '204', '404', '410'].includes(code);
      });
      if (failures.length > 0) {
        const statuses = failures.map((f) => f.response?.status ?? '?').join(', ');
        throw new SeedHttpError(`Deleting ${resourceType}: ${failures.length} entries failed (${statuses})`);
      }
    }
    deleted[resourceType] = ids.length;
    log(`  ${resourceType.padEnd(20)} ${ids.length} deleted`);
  }
  return deleted;
}
