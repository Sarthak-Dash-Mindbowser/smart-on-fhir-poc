/**
 * SMART App Launch discovery: GET {fhirBase}/.well-known/smart-configuration
 * (SMART App Launch 2.x §"Retrieve .well-known/smart-configuration").
 *
 * Phase 0 needs only the token endpoint (for the seeder). Phase 1 adds per-base
 * caching and the debug route; the parsing and validation here stay as they are.
 */
import { type FetchFn, isRecord, normalizeBaseUrl } from './fetch.js';

export interface SmartConfiguration {
  issuer?: string;
  jwks_uri?: string;
  authorization_endpoint: string;
  token_endpoint: string;
  token_endpoint_auth_methods_supported?: string[];
  grant_types_supported?: string[];
  registration_endpoint?: string;
  scopes_supported?: string[];
  response_types_supported?: string[];
  introspection_endpoint?: string;
  revocation_endpoint?: string;
  code_challenge_methods_supported?: string[];
  capabilities: string[];
  /** Every field the server returned, including extensions we don't model. */
  raw: Record<string, unknown>;
}

export class DiscoveryError extends Error {
  override readonly name = 'DiscoveryError';
}

export function smartConfigurationUrl(fhirBaseUrl: string): string {
  return `${normalizeBaseUrl(fhirBaseUrl)}/.well-known/smart-configuration`;
}

export async function discoverSmartConfig(fhirBaseUrl: string, fetchFn: FetchFn): Promise<SmartConfiguration> {
  const url = smartConfigurationUrl(fhirBaseUrl);
  let response: Response;
  try {
    response = await fetchFn(url, { headers: { Accept: 'application/json' } });
  } catch (err) {
    throw new DiscoveryError(`Could not reach ${url}: ${(err as Error).message}`, { cause: err });
  }
  if (!response.ok) {
    throw new DiscoveryError(`GET ${url} returned HTTP ${response.status}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    throw new DiscoveryError(`GET ${url} did not return JSON`, { cause: err });
  }
  return parseSmartConfig(body, url);
}

/** Validates the fields SMART App Launch 2.x marks as REQUIRED that ChartLens relies on. */
export function parseSmartConfig(body: unknown, sourceUrl = 'smart-configuration'): SmartConfiguration {
  if (!isRecord(body)) {
    throw new DiscoveryError(`${sourceUrl}: expected a JSON object`);
  }
  const problems: string[] = [];
  const authorization = body['authorization_endpoint'];
  const token = body['token_endpoint'];
  const capabilities = body['capabilities'];
  if (!isAbsoluteHttpUrl(authorization)) problems.push('authorization_endpoint must be an absolute URL');
  if (!isAbsoluteHttpUrl(token)) problems.push('token_endpoint must be an absolute URL');
  if (!isStringArray(capabilities)) problems.push('capabilities must be an array of strings');
  if (problems.length > 0) {
    throw new DiscoveryError(`${sourceUrl}: ${problems.join('; ')}`);
  }

  const optionalString = (key: string): string | undefined =>
    typeof body[key] === 'string' ? (body[key] as string) : undefined;
  const optionalStrings = (key: string): string[] | undefined =>
    isStringArray(body[key]) ? (body[key] as string[]) : undefined;

  return {
    issuer: optionalString('issuer'),
    jwks_uri: optionalString('jwks_uri'),
    authorization_endpoint: authorization as string,
    token_endpoint: token as string,
    token_endpoint_auth_methods_supported: optionalStrings('token_endpoint_auth_methods_supported'),
    grant_types_supported: optionalStrings('grant_types_supported'),
    registration_endpoint: optionalString('registration_endpoint'),
    scopes_supported: optionalStrings('scopes_supported'),
    response_types_supported: optionalStrings('response_types_supported'),
    introspection_endpoint: optionalString('introspection_endpoint'),
    revocation_endpoint: optionalString('revocation_endpoint'),
    code_challenge_methods_supported: optionalStrings('code_challenge_methods_supported'),
    capabilities: capabilities as string[],
    raw: body,
  };
}

function isAbsoluteHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
