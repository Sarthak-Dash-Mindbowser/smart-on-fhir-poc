# Medplum setup for ChartLens

These are the steps to prepare your self-hosted Medplum so ChartLens can use it
as its EHR, SMART authorization server, and FHIR server. Steps marked
**(verify)** describe UI details that Medplum's docs don't spell out. The
resulting resource fields are what matter, so if a button label differs in your
version, set the same field another way (for example, by editing the resource's
JSON).

In the examples, `<medplum-app>` is your Medplum web app (the equivalent of
`app.medplum.com`) and `<medplum-api>` is your API server (the equivalent of
`api.medplum.com`). The FHIR base URL is `https://<medplum-api>/fhir/R4`.

Do everything below while signed in as a **project admin** of the project
ChartLens will use, not as a server super admin. Medplum doesn't allow SMART
scopes for super-admin logins.

---

## 0. Check SMART discovery

ChartLens never hardcodes OAuth endpoints. It reads them from the discovery
document:

```sh
curl -s https://<medplum-api>/fhir/R4/.well-known/smart-configuration | jq
```

Check that the response includes:

| Field | Expected (Medplum) |
|---|---|
| `authorization_endpoint` | `https://<medplum-api>/oauth2/authorize` |
| `token_endpoint` | `https://<medplum-api>/oauth2/token` |
| `jwks_uri` | `https://<medplum-api>/.well-known/jwks.json` |
| `capabilities` | includes `launch-ehr`, `launch-standalone`, `client-confidential-symmetric`, `permission-v2`, `context-ehr-patient` |
| `code_challenge_methods_supported` | `["S256"]` |

If this returns 404, the `/fhir/R4/.well-known/...` path isn't being proxied to
the API server. Fix your reverse proxy: ChartLens follows the SMART spec and
looks for the document under the FHIR base URL.

---

## 1. Create a practitioner user to log in as

1. Open **Project Admin** (`https://<medplum-app>/admin/project`), go to the
   **Users** tab, and click **Invite new user** at the bottom.
2. Fill in:
   - **Role:** `Practitioner`. This creates a `Practitioner` resource as the
     user's profile, which becomes the `fhirUser` claim.
   - First name, last name, and email.
   - **Access Policy:** leave empty for now. You'll set it in step 2.
   - Uncheck **Admin**. ChartLens should run as a normal clinician.
   - Leave **Send email** checked if your server can send mail. Otherwise use
     the password-set link the server logs.
3. Click **Invite** and finish setting the password.
4. **(verify)** Open the new user's `ProjectMembership`. Its `profile` field
   should reference a `Practitioner/<id>`.

## 2. Create an AccessPolicy for the practitioner

1. Go to `https://<medplum-app>/AccessPolicy/new` (or **AccessPolicy**, then
   **New**) and paste this JSON (the **JSON** tab lets you paste the whole
   resource):

```json
{
  "resourceType": "AccessPolicy",
  "name": "ChartLens Practitioner",
  "resource": [
    { "resourceType": "Patient", "readonly": true },
    { "resourceType": "Practitioner", "readonly": true },
    { "resourceType": "Encounter", "readonly": true },
    { "resourceType": "Condition", "readonly": true },
    { "resourceType": "AllergyIntolerance", "readonly": true },
    { "resourceType": "MedicationRequest", "readonly": true },
    { "resourceType": "Medication", "readonly": true },
    { "resourceType": "Device", "readonly": true },
    { "resourceType": "Observation", "interaction": ["read", "search", "history", "vread", "create"] },
    { "resourceType": "Provenance", "interaction": ["read", "search", "create"] }
  ]
}
```

   In Medplum, `readonly: true` is shorthand for read, search, history, and
   vread. `interaction` grants exactly the listed operations: here, create on
   Observation and Provenance for Phase 6, with no update or delete. If your
   Medplum version rejects `interaction`, use `"readonly": false` on those two
   entries instead, which grants full write access, and note it in
   `docs/NOTES.md`.

   `Practitioner` is readable so the app can show who is logged in (the
   `fhirUser`). `Device` is readable for the Phase 5 wearable data.

2. Open the practitioner's `ProjectMembership` (Project Admin, **Users**, then
   the user) and set **Access Policy** to `ChartLens Practitioner`.

> Medplum limits each token to the intersection of the granted SMART scopes
> and this AccessPolicy. Wildcard scopes such as `user/*.rs` never include
> admin resource types (Project, ProjectMembership, User, AccessPolicy).

## 3. Create the ChartLens ClientApplication

1. Open Project Admin, go to **Clients**
   (`https://<medplum-app>/admin/clients`), and create a new client
   **(verify: button label)** named `ChartLens`.
2. Open the new `ClientApplication`, go to its **Edit** tab, and set:

| Field | Value |
|---|---|
| **Redirect URI** (`redirectUris`; older versions use `redirectUri`) | your `REDIRECT_URI`, e.g. `http://localhost:3000/auth/callback`. It must match exactly. |
| **Launch URI** (`launchUri`) | `{APP_BASE_URL}/launch`, e.g. `http://localhost:3000/launch` |
| `pkceOptional` | leave **unset/false**. ChartLens always sends PKCE (S256). |

3. Copy these values into `.env`:

| ClientApplication | `.env` |
|---|---|
| resource **id** | `CLIENT_ID` |
| **secret** (shown on the resource) | `CLIENT_SECRET` |

   Medplum generates a secret for every ClientApplication. ChartLens is a
   backend-for-frontend, so it can keep the secret and authenticate with HTTP
   Basic as a confidential client. To run as a public client instead, leave
   `CLIENT_SECRET` empty. PKCE protects the flow either way.

4. Fill in the rest of `.env`:
   - `FHIR_BASE_URL=https://<medplum-api>/fhir/R4`
   - `ISS_ALLOWLIST=https://<medplum-api>/fhir/R4` (comma-separated if you add
     more servers later)
   - `SESSION_SECRET`: generate one with
     `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## 4. Create the seeder ClientApplication (admin, client credentials)

The seed script uses its own client so the app's client never holds admin
rights.

1. Project Admin, **Clients**: create another client named `ChartLens Seeder`.
   It needs no redirect or launch URI.
2. Make it a **project admin**: open the `ProjectMembership` whose `profile` is
   this client. You can search for it with
   `https://<medplum-app>/ProjectMembership?profile=ClientApplication/<seeder-id>`.
   Edit the membership and set **`admin` = true**. **(verify)** Some versions
   also show this as an Admin checkbox on the client's page under Project
   Admin.
3. Copy its id into `SEED_CLIENT_ID` and its secret into `SEED_CLIENT_SECRET`.

The seeder authenticates with `client_secret_basic` at the discovered
`token_endpoint`. By default it requests `system/*.cruds` (SMART v2 syntax,
because Medplum advertises `permission-v2`). Medplum silently ignores requested
scopes that aren't enabled for a client. If seeding fails with 401/403, try
setting `SEED_SCOPE` explicitly (for example `system/*.*`) and see
`docs/NOTES.md`.

## 5. Seed the data

```sh
npm install
cp .env.example .env   # then fill in the values from steps 3–4
npm run seed            # creates 5 patients with ~12 months of history
npm run seed            # run again: should report "0 created"
```

Useful flags:

```sh
npm run seed -- --dry-run          # write bundles to ./seed-output/ and send nothing
npm run seed -- --reset            # delete everything tagged chartlens-seed
npm run seed -- --seed 7 --patients 3 --end-date 2026-12-01
```

To check the result in the Medplum app, open **Patient** and search for
`_tag=https://chartlens.example/tags|chartlens-seed`. Each patient's MRN
(`CL-xxxxxx`) is in their identifiers.
