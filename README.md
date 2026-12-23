# ChartLens

A SMART on FHIR patient-summary app with a hand-rolled SMART App Launch flow.
It uses no SMART client libraries and has no runtime npm dependencies. The EHR
is a self-hosted Medplum, treated as a generic SMART/FHIR server.

> Status: **Phase 0** (Medplum setup and seed data) is done. This README grows
> into the full architecture and flow walkthrough as later phases land.

## Requirements

- Node 22+ (`nvm use` reads `.nvmrc`)
- A Medplum project configured as described in
  [docs/MEDPLUM_SETUP.md](docs/MEDPLUM_SETUP.md)

## Quick start

```sh
nvm use
npm install
cp .env.example .env    # fill in the values from docs/MEDPLUM_SETUP.md
npm run seed            # load synthetic patients (idempotent)
```

| Script | What it does |
|---|---|
| `npm run build` | Compile server (`dist/`) and web (`dist/public/`) |
| `npm run typecheck` | Type-check both tsconfigs without emitting |
| `npm test` | Build, then run `node --test` over `dist/**/*.test.js` |
| `npm run seed` | Seed Medplum (`-- --reset`, `-- --dry-run`, `-- --seed N`, `-- --patients N`, `-- --end-date YYYY-MM-DD`) |

## Layout

```
src/fhir/     shared FHIR helpers: codes, discovery, fetch types, OAuth helpers
src/seed/     deterministic seed generator and Medplum loader (Phase 0)
src/server/   BFF HTTP server (Phase 1+)
src/web/      browser frontend (Phase 1+)
src/worker/   Backend Services / Bulk Data CLI (Phase 7)
docs/         MEDPLUM_SETUP.md (setup steps), NOTES.md (decisions and quirks)
```
