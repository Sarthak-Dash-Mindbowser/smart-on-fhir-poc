/**
 * `npm run seed` — load deterministic synthetic patients into the FHIR server.
 *
 *   npm run seed                      seed (idempotent; re-running creates nothing new)
 *   npm run seed -- --reset           delete everything tagged chartlens-seed
 *   npm run seed -- --dry-run         write the bundles to ./seed-output/ without any network calls
 *   npm run seed -- --seed 7 --patients 3 --end-date 2026-12-01
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { discoverSmartConfig } from '../fhir/discovery.js';
import type { FetchFn } from '../fhir/fetch.js';
import { getClientCredentialsToken, postBundle, summarizeTransactionResponse } from './fhir-client.js';
import { generateSeedBundles, type SeedOptions } from './generate.js';
import { resetSeedData } from './reset.js';

const USAGE = `Usage: npm run seed -- [--reset] [--dry-run] [--seed N] [--patients N] [--end-date YYYY-MM-DD]

  --reset        Delete all resources tagged chartlens-seed, then exit.
  --dry-run      Generate bundles into ./seed-output/ without contacting the server.
  --seed N       PRNG seed (default 42). Changing it produces different patients.
  --patients N   Number of patients, 1-10 (default 5).
  --end-date D   Last day of generated history (default: today, UTC).
`;

/**
 * Default seeder scope: SMART v2 syntax when the server advertises
 * permission-v2, otherwise v1. SEED_SCOPE in .env overrides it.
 */
function defaultSeedScope(capabilities: readonly string[]): string {
  return capabilities.includes('permission-v2') ? 'system/*.cruds' : 'system/*.*';
}

interface CliArgs {
  reset: boolean;
  dryRun: boolean;
  help: boolean;
  options: SeedOptions;
}

function parseCliArgs(argv: string[], today: Date): CliArgs {
  const { values } = parseArgs({
    args: argv,
    options: {
      reset: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      seed: { type: 'string', default: '42' },
      patients: { type: 'string', default: '5' },
      'end-date': { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  const seed = Number(values.seed);
  const patientCount = Number(values.patients);
  if (!Number.isInteger(seed)) throw new Error(`--seed must be an integer, got "${values.seed}"`);
  if (!Number.isInteger(patientCount)) throw new Error(`--patients must be an integer, got "${values.patients}"`);
  return {
    reset: values.reset,
    dryRun: values['dry-run'],
    help: values.help,
    options: { seed, patientCount, endDate: values['end-date'] ?? today.toISOString().slice(0, 10) },
  };
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set. Copy .env.example to .env and fill it in (see docs/MEDPLUM_SETUP.md).`);
  return value;
}

async function main(argv: string[], fetchFn: FetchFn): Promise<void> {
  const args = parseCliArgs(argv, new Date());
  if (args.help) {
    console.log(USAGE);
    return;
  }

  if (args.dryRun) {
    const bundles = generateSeedBundles(args.options);
    const dir = 'seed-output';
    await mkdir(dir, { recursive: true });
    for (const { mrn, displayName, bundle } of bundles) {
      const file = join(dir, `bundle-${mrn}.json`);
      await writeFile(file, `${JSON.stringify(bundle, null, 2)}\n`);
      console.log(`${mrn}  ${displayName.padEnd(22)} ${bundle.entry?.length ?? 0} entries → ${file}`);
    }
    return;
  }

  const fhirBaseUrl = requireEnv('FHIR_BASE_URL');
  const clientId = requireEnv('SEED_CLIENT_ID');
  const clientSecret = requireEnv('SEED_CLIENT_SECRET');
  console.log(`Discovering SMART configuration for ${fhirBaseUrl} ...`);
  const config = await discoverSmartConfig(fhirBaseUrl, fetchFn);
  console.log(`  token_endpoint: ${config.token_endpoint}`);
  const scope = process.env['SEED_SCOPE']?.trim() || defaultSeedScope(config.capabilities);

  const accessToken = await getClientCredentialsToken(
    { tokenEndpoint: config.token_endpoint, clientId, clientSecret, scope },
    fetchFn,
  );
  console.log(`  obtained seeder access token (scope requested: ${scope})`);

  if (args.reset) {
    console.log('Deleting resources tagged chartlens-seed ...');
    const deleted = await resetSeedData(fhirBaseUrl, accessToken, fetchFn);
    const total = Object.values(deleted).reduce((a, b) => a + b, 0);
    console.log(`Done: ${total} resources deleted.`);
    return;
  }

  const bundles = generateSeedBundles(args.options);
  console.log(
    `Seeding ${bundles.length} patients (seed ${args.options.seed}, history ending ${args.options.endDate}) ...`,
  );
  let created = 0;
  let existing = 0;
  for (const { mrn, displayName, bundle } of bundles) {
    const response = await postBundle(fhirBaseUrl, accessToken, bundle, fetchFn);
    const summary = summarizeTransactionResponse(response);
    created += summary.created;
    existing += summary.existing;
    console.log(
      `  ${mrn}  ${displayName.padEnd(22)} ${String(summary.created).padStart(4)} created, ${String(summary.existing).padStart(4)} already present`,
    );
    for (const other of summary.other) {
      console.warn(`    unexpected entry status ${other.status}${other.diagnostics ? `: ${other.diagnostics}` : ''}`);
    }
  }
  console.log(`Done: ${created} created, ${existing} already present.`);
}

main(process.argv.slice(2), fetch).catch((err: unknown) => {
  console.error(`seed failed: ${err instanceof Error ? err.message : String(err)}`);
  if (err instanceof Error && err.message.startsWith('Unknown option')) console.error(USAGE);
  process.exitCode = 1;
});
