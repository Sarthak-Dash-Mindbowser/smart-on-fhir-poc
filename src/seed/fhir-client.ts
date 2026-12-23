/**
 * The small set of HTTP calls the seeder makes: get a token with
 * client_credentials, POST transaction/batch Bundles, and page through searches.
 * Every function takes `fetchFn` so tests can pass a fake.
 */
import type { Bundle } from 'fhir/r4.js';
import { describeErrorBody, type FetchFn, isRecord, normalizeBaseUrl } from '../fhir/fetch.js';
import { clientSecretBasicHeader } from '../fhir/oauth.js';

const FHIR_JSON = 'application/fhir+json';

export class SeedHttpError extends Error {
  override readonly name = 'SeedHttpError';
}

export interface ClientCredentialsParams {
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string;
  scope?: string;
}

/**
 * OAuth 2.0 client credentials grant (RFC 6749 §4.4) with client_secret_basic.
 * Returns only the access token. The token is never logged.
 */
export async function getClientCredentialsToken(params: ClientCredentialsParams, fetchFn: FetchFn): Promise<string> {
  const body = new URLSearchParams({ grant_type: 'client_credentials' });
  if (params.scope) body.set('scope', params.scope);
  const response = await fetchFn(params.tokenEndpoint, {
    method: 'POST',
    headers: {
      Authorization: clientSecretBasicHeader(params.clientId, params.clientSecret),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
  });
  if (!response.ok) {
    // Error responses (RFC 6749 §5.2) carry no tokens, so their body is safe to summarize.
    throw new SeedHttpError(
      `Token request to ${params.tokenEndpoint} failed: HTTP ${response.status} ${describeErrorBody(await response.text())}`,
    );
  }
  const json: unknown = await response.json().catch(() => undefined);
  if (!isRecord(json) || typeof json['access_token'] !== 'string' || json['access_token'].length === 0) {
    throw new SeedHttpError(`Token response from ${params.tokenEndpoint} has no access_token`);
  }
  if (typeof json['token_type'] !== 'string' || json['token_type'].toLowerCase() !== 'bearer') {
    throw new SeedHttpError(`Token response from ${params.tokenEndpoint} has token_type "${String(json['token_type'])}", expected Bearer`);
  }
  return json['access_token'];
}

/** POST a transaction or batch Bundle to the FHIR base URL; returns the response Bundle. */
export async function postBundle(fhirBaseUrl: string, accessToken: string, bundle: Bundle, fetchFn: FetchFn): Promise<Bundle> {
  const url = normalizeBaseUrl(fhirBaseUrl);
  const response = await fetchFn(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': FHIR_JSON, Accept: FHIR_JSON },
    body: JSON.stringify(bundle),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new SeedHttpError(`POST ${bundle.type} Bundle to ${url} failed: HTTP ${response.status} ${describeErrorBody(text)}`);
  }
  const json: unknown = JSON.parse(text);
  if (!isRecord(json) || json['resourceType'] !== 'Bundle') {
    throw new SeedHttpError(`POST ${bundle.type} Bundle to ${url} did not return a Bundle`);
  }
  return json as unknown as Bundle;
}

export interface TransactionSummary {
  created: number;
  existing: number;
  other: { status: string; location?: string; diagnostics?: string }[];
}

/**
 * Counts entry outcomes in a transaction-response Bundle. A conditional create
 * that matched an existing resource answers 200 instead of 201
 * (FHIR R4 http.html#ccreate), which is how we detect "already seeded".
 */
export function summarizeTransactionResponse(response: Bundle): TransactionSummary {
  const summary: TransactionSummary = { created: 0, existing: 0, other: [] };
  for (const entry of response.entry ?? []) {
    const status = entry.response?.status ?? '';
    const code = status.trim().split(/\s+/)[0];
    if (code === '201') summary.created++;
    else if (code === '200') summary.existing++;
    else {
      const outcome = entry.response?.outcome;
      const diagnostics =
        outcome?.resourceType === 'OperationOutcome' ? describeErrorBody(JSON.stringify(outcome)) : undefined;
      summary.other.push({ status, location: entry.response?.location, diagnostics });
    }
  }
  return summary;
}

/**
 * Runs `{base}/{resourceType}?{query}` and follows Bundle.link[next], returning
 * the ids of every match. Next links must stay under the same base URL.
 */
export async function searchAllIds(
  fhirBaseUrl: string,
  accessToken: string,
  resourceType: string,
  query: URLSearchParams,
  fetchFn: FetchFn,
  maxPages = 100,
): Promise<string[]> {
  const base = normalizeBaseUrl(fhirBaseUrl);
  const ids: string[] = [];
  let url: string | undefined = `${base}/${resourceType}?${query.toString()}`;
  for (let page = 0; url !== undefined; page++) {
    if (page >= maxPages) {
      throw new SeedHttpError(`Search for ${resourceType} exceeded ${maxPages} pages; stopping`);
    }
    const response: Response = await fetchFn(url, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: FHIR_JSON },
    });
    const text = await response.text();
    if (!response.ok) {
      throw new SeedHttpError(`GET ${url} failed: HTTP ${response.status} ${describeErrorBody(text)}`);
    }
    const bundle = JSON.parse(text) as Bundle;
    for (const entry of bundle.entry ?? []) {
      if (entry.search?.mode === 'include' || entry.search?.mode === 'outcome') continue;
      const id = entry.resource?.id;
      if (entry.resource?.resourceType === resourceType && id) ids.push(id);
    }
    const next = bundle.link?.find((link) => link.relation === 'next')?.url;
    if (next !== undefined && !isUnderBase(next, base)) {
      throw new SeedHttpError(`Refusing to follow next link outside ${base}: ${next}`);
    }
    url = next;
  }
  return ids;
}

export function isUnderBase(url: string, base: string): boolean {
  try {
    const target = new URL(url);
    const root = new URL(`${normalizeBaseUrl(base)}/`);
    return target.origin === root.origin && `${target.pathname}/`.startsWith(root.pathname);
  } catch {
    return false;
  }
}
