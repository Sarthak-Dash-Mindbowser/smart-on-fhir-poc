import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Bundle, OperationOutcome } from 'fhir/r4.js';
import type { FetchFn } from '../fhir/fetch.js';
import { getClientCredentialsToken, isUnderBase, searchAllIds, summarizeTransactionResponse } from './fhir-client.js';
import { buildDeleteBatch, RESET_ORDER, resetSeedData } from './reset.js';

interface Call {
  url: string;
  init: RequestInit | undefined;
}

/** A fake fetch that records calls and answers from a handler. */
function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): { fetchFn: FetchFn; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn: FetchFn = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  };
  return { fetchFn, calls };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const BASE = 'https://ehr.example/fhir/R4';

describe('getClientCredentialsToken', () => {
  it('sends client_credentials with form-urlencoded Basic credentials', async () => {
    const { fetchFn, calls } = fakeFetch(() => json({ access_token: 'tok-123', token_type: 'Bearer', expires_in: 3600 }));
    const token = await getClientCredentialsToken(
      { tokenEndpoint: 'https://ehr.example/oauth2/token', clientId: 'seed client', clientSecret: 's:e/c+r!t', scope: 'system/*.*' },
      fetchFn,
    );
    assert.equal(token, 'tok-123');
    assert.equal(calls.length, 1);
    const { url, init } = calls[0]!;
    assert.equal(url, 'https://ehr.example/oauth2/token');
    assert.equal(init?.method, 'POST');
    const headers = init?.headers as Record<string, string>;
    assert.equal(headers['Content-Type'], 'application/x-www-form-urlencoded');
    const decoded = Buffer.from(headers['Authorization']!.replace(/^Basic /, ''), 'base64').toString();
    assert.equal(decoded, 'seed+client:s%3Ae%2Fc%2Br%21t');
    const body = new URLSearchParams(String(init?.body));
    assert.equal(body.get('grant_type'), 'client_credentials');
    assert.equal(body.get('scope'), 'system/*.*');
    assert.equal(body.get('client_secret'), null, 'secret must not be sent in the body');
  });

  it('reports the OAuth error without leaking request secrets', async () => {
    const { fetchFn } = fakeFetch(() => json({ error: 'invalid_client', error_description: 'Invalid secret' }, 401));
    await assert.rejects(
      getClientCredentialsToken({ tokenEndpoint: 'https://ehr.example/token', clientId: 'c', clientSecret: 'topsecret' }, fetchFn),
      (err: Error) => {
        assert.match(err.message, /HTTP 401 invalid_client: Invalid secret/);
        assert.doesNotMatch(err.message, /topsecret/);
        return true;
      },
    );
  });

  it('rejects a response without an access token or with a non-Bearer type', async () => {
    const noToken = fakeFetch(() => json({ token_type: 'Bearer' }));
    await assert.rejects(
      getClientCredentialsToken({ tokenEndpoint: 'https://x/token', clientId: 'c', clientSecret: 's' }, noToken.fetchFn),
      /no access_token/,
    );
    const wrongType = fakeFetch(() => json({ access_token: 'secret-token', token_type: 'mac' }));
    await assert.rejects(
      getClientCredentialsToken({ tokenEndpoint: 'https://x/token', clientId: 'c', clientSecret: 's' }, wrongType.fetchFn),
      (err: Error) => /expected Bearer/.test(err.message) && !err.message.includes('secret-token'),
    );
  });
});

describe('summarizeTransactionResponse', () => {
  it('counts 201 as created, 200 as existing, and keeps the rest', () => {
    const duplicateOutcome: OperationOutcome = {
      resourceType: 'OperationOutcome',
      issue: [{ severity: 'error', code: 'duplicate', diagnostics: 'multiple matches' }],
    };
    const response: Bundle = {
      resourceType: 'Bundle',
      type: 'transaction-response',
      entry: [
        { response: { status: '201 Created' } },
        { response: { status: '201' } },
        { response: { status: '200 OK' } },
        {
          response: {
            status: '412 Precondition Failed',
            outcome: duplicateOutcome,
          },
        },
      ],
    };
    const summary = summarizeTransactionResponse(response);
    assert.equal(summary.created, 2);
    assert.equal(summary.existing, 1);
    assert.equal(summary.other.length, 1);
    assert.match(summary.other[0]!.diagnostics ?? '', /multiple matches/);
  });
});

describe('searchAllIds', () => {
  it('follows next links and collects match ids', async () => {
    const { fetchFn, calls } = fakeFetch((url) => {
      if (url.includes('page=2')) {
        return json({ resourceType: 'Bundle', type: 'searchset', entry: [{ resource: { resourceType: 'Observation', id: 'c' } }] });
      }
      return json({
        resourceType: 'Bundle',
        type: 'searchset',
        link: [{ relation: 'next', url: `${BASE}/Observation?page=2` }],
        entry: [
          { resource: { resourceType: 'Observation', id: 'a' }, search: { mode: 'match' } },
          { resource: { resourceType: 'Observation', id: 'b' } },
          { resource: { resourceType: 'Patient', id: 'p' }, search: { mode: 'include' } },
        ],
      });
    });
    const ids = await searchAllIds(`${BASE}/`, 'tok', 'Observation', new URLSearchParams({ _tag: 's|c' }), fetchFn);
    assert.deepEqual(ids, ['a', 'b', 'c']);
    assert.equal(calls[0]!.url, `${BASE}/Observation?_tag=s%7Cc`);
    assert.equal((calls[0]!.init?.headers as Record<string, string>)['Authorization'], 'Bearer tok');
  });

  it('refuses to follow a next link to another server or path', async () => {
    const { fetchFn } = fakeFetch(() =>
      json({ resourceType: 'Bundle', type: 'searchset', link: [{ relation: 'next', url: 'https://evil.example/fhir/R4/Observation?page=2' }] }),
    );
    await assert.rejects(searchAllIds(BASE, 'tok', 'Observation', new URLSearchParams(), fetchFn), /outside/);
  });

  it('stops after maxPages', async () => {
    const { fetchFn } = fakeFetch(() =>
      json({ resourceType: 'Bundle', type: 'searchset', link: [{ relation: 'next', url: `${BASE}/Observation?again` }] }),
    );
    await assert.rejects(searchAllIds(BASE, 'tok', 'Observation', new URLSearchParams(), fetchFn, 3), /exceeded 3 pages/);
  });
});

describe('isUnderBase', () => {
  it('accepts paths under the base and rejects siblings and other origins', () => {
    assert.ok(isUnderBase(`${BASE}/Patient?x=1`, BASE));
    assert.ok(isUnderBase(`${BASE}?_getpages=abc`, BASE));
    assert.ok(!isUnderBase('https://ehr.example/fhir/R4x/Patient', BASE));
    assert.ok(!isUnderBase('https://ehr.example/fhir/R4/../admin', BASE));
    assert.ok(!isUnderBase('http://ehr.example/fhir/R4/Patient', BASE));
    assert.ok(!isUnderBase('not a url', BASE));
  });
});

describe('resetSeedData', () => {
  it('deletes tagged resources type by type, referrers before Patients', async () => {
    const stored: Record<string, string[]> = { Observation: ['o1', 'o2'], Patient: ['p1'], Encounter: ['e1'] };
    const deletedOrder: string[] = [];
    const { fetchFn, calls } = fakeFetch(async (url, init) => {
      if (init?.method === 'POST') {
        const bundle = JSON.parse(String(init.body)) as Bundle;
        assert.equal(bundle.type, 'batch');
        for (const entry of bundle.entry ?? []) deletedOrder.push(entry.request!.url);
        return json({ resourceType: 'Bundle', type: 'batch-response', entry: (bundle.entry ?? []).map(() => ({ response: { status: '200 OK' } })) });
      }
      const type = new URL(url).pathname.split('/').pop()!;
      return json({ resourceType: 'Bundle', type: 'searchset', entry: (stored[type] ?? []).map((id) => ({ resource: { resourceType: type, id } })) });
    });
    const result = await resetSeedData(BASE, 'tok', fetchFn, () => {});
    assert.deepEqual(deletedOrder, ['Observation/o1', 'Observation/o2', 'Encounter/e1', 'Patient/p1']);
    assert.equal(result['Observation'], 2);
    assert.equal(result['Patient'], 1);
    const searches = calls.filter((c) => c.init?.method !== 'POST');
    assert.equal(searches.length, RESET_ORDER.length);
    assert.equal(new URL(searches[0]!.url).searchParams.get('_tag'), 'https://chartlens.example/tags|chartlens-seed');
  });

  it('fails loudly when a delete is refused', async () => {
    const { fetchFn } = fakeFetch(async (_url, init) => {
      if (init?.method === 'POST') {
        return json({ resourceType: 'Bundle', type: 'batch-response', entry: [{ response: { status: '409 Conflict' } }] });
      }
      return json({ resourceType: 'Bundle', type: 'searchset', entry: [{ resource: { resourceType: 'Provenance', id: 'x' } }] });
    });
    await assert.rejects(resetSeedData(BASE, 'tok', fetchFn, () => {}), /Provenance: 1 entries failed \(409 Conflict\)/);
  });

  it('builds DELETE batch entries with encoded ids', () => {
    assert.deepEqual(buildDeleteBatch('Patient', ['a b']).entry, [{ request: { method: 'DELETE', url: 'Patient/a%20b' } }]);
  });
});
