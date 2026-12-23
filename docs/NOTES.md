# ChartLens: running notes

A log of non-obvious decisions and server quirks. Newest entries go at the
bottom of each section.

## Decisions

### Toolchain
- **Node 22 via `.nvmrc`.** The machine's default Node was 20. `node --test`
  glob patterns and the spec require 22+. Run `nvm use` first.
- **TypeScript 7** (native compiler) was the version npm installed, and it
  works unchanged with the strict tsconfigs.
- **`import type … from 'fhir/r4.js'`.** Under `moduleResolution: NodeNext`,
  ESM subpath imports need an extension, even for type-only packages such as
  `@types/fhir`. These imports are erased at compile time.
- **Two tsconfigs, one base.** The server config covers
  `src/{server,fhir,seed,worker}` and emits to `dist/`. The web config covers
  `src/web` with DOM libs and `types: []`, and emits to `dist/public/`. Code in
  `src/fhir/` that the browser will import must not use Node APIs. The one
  exception today is `src/fhir/oauth.ts`, which uses `Buffer` and is
  server-only.

### Seed data (Phase 0)
- **One transaction Bundle per patient** (~90 entries each), not one giant
  bundle. A failure stays local to one patient, and requests stay small.
- **Idempotency through conditional creates.** Every resource carries
  `identifier = https://chartlens.example/seed-id|<stable key>`, for example
  `CL-550703:vital:3:heart-rate`, and its bundle entry has the matching
  `ifNoneExist`. Patients match on their MRN instead. The keys come from the
  patient's MRN plus a visit index, not from dates, so they stay stable.
- **Created vs existing.** A conditional create that matches answers `200`
  instead of `201` (FHIR R4 http.html#ccreate), so the seeder counts entries
  by status.
- **Deterministic `urn:uuid` fullUrls** are UUIDv5 values derived from the same
  stable keys, so output is byte-identical for a given seed and end date.
- **`--end-date` defaults to today (UTC).** Same seed with the same end date
  gives the same data. Re-running on a later day, without `--reset`, creates
  nothing new, because the identifiers are unchanged even though the generated
  dates would shift. Run `--reset` and then seed again to get fresh dates.
- **PRNG forks.** Each patient gets `root.fork("patient-<i>")`. The fork hash
  needs a murmur3 finalizer: without it, labels differing by one character
  gave correlated first draws (every patient came out male).
- **Shared Medication resources.** Odd-indexed patients get one prescription
  through `medicationReference` to a `Medication` resource, so the dashboard
  must handle both forms. That Medication's identifier is shared across
  patients, so the second bundle's conditional create reuses it ("1 already
  present" on a clean first run is expected).
- **Reset uses plain FHIR.** It searches each type with
  `_tag=https://chartlens.example/tags|chartlens-seed` (`_elements=id`),
  collects every page, then sends `batch` Bundles of `DELETE Type/id`. It
  deletes referrers first (Provenance, Observation, …, Patient) so servers that
  enforce referential integrity don't refuse. Responses of 404/410 count as
  success.
- **SpO2 Observations carry both 2708-6 and 59408-5.** The R4 vital signs
  profile requires 2708-6, and the spec asked for 59408-5.
- **Codes are checked in tests.** LOINC codes are checked with the LOINC Mod-10
  check digit and SNOMED codes with Verhoeff. RxNorm has no check digit; those
  codes are standard SCD concepts (see `src/seed/catalog.ts`) and were not
  checked against RxNav.
- **Added `SEED_SCOPE` to `.env.example`** (optional). This is a deviation from
  the spec's env list. The default scope comes from discovery: `system/*.cruds`
  if `permission-v2` is advertised, otherwise `system/*.*`.
- **Discovery pulled forward.** `src/fhir/discovery.ts` (parsing and
  validation) was needed in Phase 0 for the seeder's token endpoint. Phase 1
  adds caching, the debug route, and its tests.

## Medplum quirks and observations

- **Discovery is served at both** `{api}/.well-known/smart-configuration` and
  `{api}/fhir/R4/.well-known/smart-configuration`. ChartLens uses only the
  spec location (under the FHIR base). Checked against api.medplum.com on
  2026-12-22.
- **`issuer` is the server root with a trailing slash**
  (`https://api.medplum.com/`), not the FHIR base URL. Phase 2 must validate an
  `id_token`'s `iss` against the discovered `issuer`, not against
  `FHIR_BASE_URL`.
- **Launch `iss` may have a trailing slash.** Medplum's docs show
  `https://api.medplum.com/fhir/R4/`. Phase 3 should normalize trailing slashes
  before comparing against `ISS_ALLOWLIST`.
- **`ClientApplication.redirectUri` is deprecated** in favor of the
  `redirectUris` array.
- **PKCE is required by default.** `ClientApplication.pkceOptional` turns it
  off; ChartLens doesn't need that.
- **Super-admin logins can't use SMART scopes** (`patient/`, `user/`,
  `system/`) or SMART App Launch. Use a project-level user and project-admin
  clients.
- **Requested scopes that aren't enabled for a client are silently ignored.**
  Always compare granted scopes (the token response's `scope`) with requested
  ones; the UI shows both from Phase 2 on.
- **Tokens are limited to scopes ∩ AccessPolicy.** Wildcard scopes exclude
  admin resource types.
- **Not yet verified against a live self-hosted instance:** that
  client_credentials accepts `system/*.cruds` for a project-admin client, and
  that transaction `ifNoneExist` matches answer `200` with `urn:uuid`
  references rewritten to the existing resource. Both behaviours follow the FHIR
  spec, and both were exercised only against a local fake server. Record the
  result here after the first real `npm run seed`.
