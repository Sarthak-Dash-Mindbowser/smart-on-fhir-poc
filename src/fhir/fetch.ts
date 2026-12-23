/**
 * The fetch signature every network-touching module accepts as a parameter, so
 * tests can pass a fake instead of mocking HTTP.
 */
export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Trailing slashes removed, so `${base}/Patient` never produces `//`. */
export function normalizeBaseUrl(base: string): string {
  return base.replace(/\/+$/, '');
}

/**
 * Short, log-safe description of an error response body: the OperationOutcome
 * diagnostics if present, otherwise the first 300 characters. Never pass token
 * responses through this; they may contain secrets.
 */
export function describeErrorBody(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (isRecord(parsed)) {
      if (parsed['resourceType'] === 'OperationOutcome' && Array.isArray(parsed['issue'])) {
        return parsed['issue']
          .map((issue: unknown) => {
            if (!isRecord(issue)) return '';
            const details = isRecord(issue['details']) ? issue['details']['text'] : undefined;
            return [issue['severity'], issue['code'], issue['diagnostics'] ?? details]
              .filter((part) => typeof part === 'string' && part.length > 0)
              .join(' ');
          })
          .join('; ');
      }
      // OAuth error responses (RFC 6749 §5.2) are safe to log: they carry no tokens.
      if (typeof parsed['error'] === 'string') {
        const desc = typeof parsed['error_description'] === 'string' ? `: ${parsed['error_description']}` : '';
        return `${parsed['error']}${desc}`;
      }
    }
  } catch {
    // not JSON; fall through
  }
  return body.slice(0, 300);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
