import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Bundle, Coding, Observation, Resource } from 'fhir/r4.js';
import { CHARTLENS, SYSTEM, VITAL } from '../fhir/codes.js';
import { generateSeedBundles, identifierQuery, interpretation, type SeedOptions } from './generate.js';

const OPTIONS: SeedOptions = { seed: 42, patientCount: 5, endDate: '2026-12-01' };
const bundles = generateSeedBundles(OPTIONS);
const resources = (b: Bundle): Resource[] => (b.entry ?? []).map((e) => e.resource as Resource);
const ofType = <T extends Resource>(b: Bundle, type: T['resourceType']): T[] =>
  resources(b).filter((r): r is T => r.resourceType === type);

/** Every Coding object anywhere inside a value. */
function collectCodings(value: unknown, out: Coding[] = []): Coding[] {
  if (Array.isArray(value)) value.forEach((v) => collectCodings(v, out));
  else if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj['system'] === 'string' && typeof obj['code'] === 'string' && !('value' in obj)) out.push(obj as Coding);
    Object.values(obj).forEach((v) => collectCodings(v, out));
  }
  return out;
}

/** Every `reference` string anywhere inside a value. */
function collectReferences(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => collectReferences(v, out));
  else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (key === 'reference' && typeof v === 'string') out.push(v);
      else collectReferences(v, out);
    }
  }
  return out;
}

/** Every Quantity-like object (has value + system). */
function collectQuantities(value: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) value.forEach((v) => collectQuantities(v, out));
  else if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj['value'] === 'number') out.push(obj);
    Object.values(obj).forEach((v) => collectQuantities(v, out));
  }
  return out;
}

/** LOINC "Mod 10" check digit, as documented in the LOINC Users' Guide. */
function loincIsValid(code: string): boolean {
  const match = /^(\d{1,7})-(\d)$/.exec(code);
  if (!match) return false;
  const digits = (match[1] as string).split('').reverse(); // position 1 = rightmost
  const odd = digits.filter((_, i) => i % 2 === 0).join('');
  const even = digits.filter((_, i) => i % 2 === 1).join('');
  const combined = `${even}${Number(odd) * 2}`;
  const sum = combined.split('').reduce((acc, d) => acc + Number(d), 0);
  return (10 - (sum % 10)) % 10 === Number(match[2]);
}

/** SNOMED CT identifiers end in a Verhoeff check digit, preceded by a partition id. */
function snomedIsValid(code: string): boolean {
  if (!/^\d{6,18}$/.test(code)) return false;
  const partition = code.slice(-3, -1);
  if (!['00', '10'].includes(partition)) return false; // concept ids only
  const d = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
  ];
  const p = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
  ];
  let c = 0;
  code.split('').reverse().forEach((ch, i) => {
    c = d[c]![p[i % 8]![Number(ch)]!]!;
  });
  return c === 0;
}

describe('check-digit helpers (sanity)', () => {
  it('accept known-good codes and reject typos', () => {
    assert.ok(loincIsValid('8867-4'));
    assert.ok(!loincIsValid('8867-5'));
    assert.ok(snomedIsValid('44054006'));
    assert.ok(!snomedIsValid('44054007'));
  });
});

describe('generateSeedBundles', () => {
  it('is deterministic for a given seed and end date', () => {
    assert.deepEqual(generateSeedBundles(OPTIONS), bundles);
    assert.equal(JSON.stringify(generateSeedBundles(OPTIONS)), JSON.stringify(bundles));
  });

  it('produces different data for a different seed', () => {
    const other = generateSeedBundles({ ...OPTIONS, seed: 43 });
    assert.notDeepEqual(other.map((b) => b.mrn), bundles.map((b) => b.mrn));
  });

  it('rejects invalid options', () => {
    assert.throws(() => generateSeedBundles({ ...OPTIONS, patientCount: 0 }));
    assert.throws(() => generateSeedBundles({ ...OPTIONS, endDate: '2026-13-45' }));
    assert.throws(() => generateSeedBundles({ ...OPTIONS, seed: 1.5 }));
  });

  it('generates the requested number of patients with unique MRNs', () => {
    assert.equal(bundles.length, 5);
    assert.equal(new Set(bundles.map((b) => b.mrn)).size, 5);
    for (const { bundle, mrn } of bundles) {
      const [patient, ...rest] = ofType<fhir4.Patient>(bundle, 'Patient');
      assert.ok(patient);
      assert.equal(rest.length, 0);
      assert.equal(patient.identifier?.[0]?.system, CHARTLENS.mrnSystem);
      assert.equal(patient.identifier?.[0]?.value, mrn);
      assert.equal(patient.identifier?.[0]?.type?.coding?.[0]?.code, 'MR');
      assert.ok(patient.name?.[0]?.family && patient.name[0].given?.[0]);
      assert.match(patient.birthDate ?? '', /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(patient.gender === 'female' || patient.gender === 'male');
    }
  });

  it('makes every entry a tagged conditional create matching its identifier', () => {
    for (const { bundle } of bundles) {
      assert.equal(bundle.type, 'transaction');
      const fullUrls = new Set<string>();
      for (const entry of bundle.entry ?? []) {
        const resource = entry.resource as fhir4.DomainResource & { identifier?: fhir4.Identifier[] };
        assert.equal(entry.request?.method, 'POST');
        assert.equal(entry.request?.url, resource.resourceType);
        assert.match(entry.fullUrl ?? '', /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        assert.ok(!fullUrls.has(entry.fullUrl!), `duplicate fullUrl ${entry.fullUrl}`);
        fullUrls.add(entry.fullUrl!);
        assert.deepEqual(resource.meta?.tag?.map((t) => [t.system, t.code]), [[CHARTLENS.tagSystem, CHARTLENS.seedTag]]);
        const identifier = resource.identifier?.[0];
        assert.ok(identifier?.system && identifier.value, `${resource.resourceType} has no identifier`);
        assert.equal(entry.request?.ifNoneExist, identifierQuery(identifier.system, identifier.value));
      }
    }
  });

  it('uses unique identifiers across all bundles, except shared Medications', () => {
    const seen = new Map<string, string>();
    for (const { bundle } of bundles) {
      for (const entry of bundle.entry ?? []) {
        const resource = entry.resource as fhir4.DomainResource & { identifier?: fhir4.Identifier[] };
        const key = `${resource.identifier![0]!.system}|${resource.identifier![0]!.value}`;
        if (resource.resourceType === 'Medication' && seen.has(key)) {
          assert.equal(seen.get(key), entry.fullUrl, 'a shared Medication must keep its fullUrl');
          continue;
        }
        assert.ok(!seen.has(key), `identifier reused: ${key}`);
        seen.set(key, entry.fullUrl!);
      }
    }
  });

  it('resolves every reference within its own bundle', () => {
    for (const { bundle } of bundles) {
      const fullUrls = new Set((bundle.entry ?? []).map((e) => e.fullUrl));
      const refs = collectReferences(resources(bundle));
      assert.ok(refs.length > 0);
      for (const ref of refs) assert.ok(fullUrls.has(ref), `unresolved reference ${ref}`);
    }
  });

  it('uses valid codes from the right code systems', () => {
    const allowedSystems = new Set<string>([...Object.values(SYSTEM), CHARTLENS.tagSystem]);
    for (const { bundle } of bundles) {
      for (const coding of collectCodings(resources(bundle))) {
        assert.ok(allowedSystems.has(coding.system!), `unexpected system ${coding.system}`);
        if (coding.system === SYSTEM.loinc) assert.ok(loincIsValid(coding.code!), `bad LOINC ${coding.code}`);
        if (coding.system === SYSTEM.snomed) assert.ok(snomedIsValid(coding.code!), `bad SNOMED ${coding.code}`);
        if (coding.system === SYSTEM.rxnorm) assert.match(coding.code!, /^\d+$/);
        assert.ok(coding.display, `coding ${coding.system}|${coding.code} has no display`);
      }
      for (const condition of ofType<fhir4.Condition>(bundle, 'Condition')) {
        assert.equal(condition.code?.coding?.[0]?.system, SYSTEM.snomed);
      }
      for (const request of ofType<fhir4.MedicationRequest>(bundle, 'MedicationRequest')) {
        if (request.medicationCodeableConcept) {
          assert.equal(request.medicationCodeableConcept.coding?.[0]?.system, SYSTEM.rxnorm);
        } else {
          assert.ok(request.medicationReference?.reference);
        }
      }
    }
  });

  it('gives every measured value a UCUM unit', () => {
    for (const { bundle } of bundles) {
      const quantities = collectQuantities(resources(bundle)).filter((q) => 'unit' in q || 'code' in q);
      assert.ok(quantities.length > 0);
      for (const q of quantities) {
        assert.equal(q['system'], SYSTEM.ucum);
        assert.equal(typeof q['code'], 'string');
      }
    }
  });

  it('categorizes Observations and links them to patient and encounter', () => {
    for (const { bundle } of bundles) {
      const patientUrl = bundle.entry![0]!.fullUrl;
      const encounterUrls = new Set(bundle.entry!.filter((e) => e.resource?.resourceType === 'Encounter').map((e) => e.fullUrl));
      for (const obs of ofType<Observation>(bundle, 'Observation')) {
        const category = obs.category?.[0]?.coding?.[0];
        assert.equal(category?.system, SYSTEM.observationCategory);
        assert.ok(category?.code === 'vital-signs' || category?.code === 'laboratory');
        assert.equal(obs.status, 'final');
        assert.equal(obs.subject?.reference, patientUrl);
        assert.ok(encounterUrls.has(obs.encounter?.reference), 'observation encounter not in bundle');
        assert.ok(obs.effectiveDateTime);
        assert.ok(obs.valueQuantity || obs.component?.length, 'observation has no value');
      }
    }
  });

  it('generates all vital signs at every visit, with BP as a component panel', () => {
    for (const { bundle } of bundles) {
      const visits = ofType<fhir4.Encounter>(bundle, 'Encounter').length;
      const vitals = ofType<Observation>(bundle, 'Observation').filter((o) => o.category?.[0]?.coding?.[0]?.code === 'vital-signs');
      const byCode = (code: string) => vitals.filter((o) => o.code.coding?.some((c) => c.code === code));
      for (const code of [VITAL.heartRate, VITAL.bpPanel, VITAL.bodyWeight, VITAL.bmi, VITAL.spo2]) {
        assert.equal(byCode(code).length, visits, `vital ${code}`);
      }
      for (const bp of byCode(VITAL.bpPanel)) {
        assert.equal(bp.valueQuantity, undefined);
        assert.deepEqual(bp.component?.map((c) => c.code.coding?.[0]?.code), [VITAL.systolic, VITAL.diastolic]);
        const [sys, dia] = bp.component!.map((c) => c.valueQuantity!.value!);
        assert.ok(sys! > dia!);
      }
      for (const spo2 of byCode(VITAL.spo2)) {
        assert.ok(spo2.code.coding?.some((c) => c.code === VITAL.oxygenSaturation), 'SpO2 needs 2708-6 too');
        assert.ok(spo2.valueQuantity!.value! <= 100);
      }
    }
  });

  it('covers about 12 months of clinic visits ending on or before the end date', () => {
    const end = Date.parse('2026-12-02T00:00:00Z');
    const start = Date.parse('2025-12-01T00:00:00Z');
    for (const { bundle } of bundles) {
      const starts = ofType<fhir4.Encounter>(bundle, 'Encounter').map((e) => Date.parse(e.period!.start!));
      assert.ok(starts.length >= 6 && starts.length <= 14, `visit count ${starts.length}`);
      for (const t of starts) assert.ok(t >= start && t < end);
      for (const e of ofType<fhir4.Encounter>(bundle, 'Encounter')) {
        assert.equal(e.status, 'finished');
        assert.equal(e.class.code, 'AMB');
      }
    }
  });

  it('attaches reference ranges and consistent interpretations to labs', () => {
    for (const { bundle } of bundles) {
      const labs = ofType<Observation>(bundle, 'Observation').filter((o) => o.category?.[0]?.coding?.[0]?.code === 'laboratory');
      assert.ok(labs.length >= 14, 'at least two lab draws');
      for (const lab of labs) {
        const range = lab.referenceRange?.[0];
        assert.ok(range && (range.low || range.high) && range.text);
        const value = lab.valueQuantity!.value!;
        const code = lab.interpretation?.[0]?.coding?.[0]?.code;
        const expected =
          range.high && value > range.high.value! ? 'H' : range.low && value < range.low.value! ? 'L' : 'N';
        assert.equal(code, expected, `${lab.code.text} ${value}`);
        assert.equal(lab.valueQuantity!.code, (range.high ?? range.low)!.code);
      }
    }
  });

  it('gives each patient 2–4 active medications, one stopped, active and resolved conditions, and allergies', () => {
    let sawReference = false;
    for (const { bundle } of bundles) {
      const requests = ofType<fhir4.MedicationRequest>(bundle, 'MedicationRequest');
      const active = requests.filter((r) => r.status === 'active');
      assert.ok(active.length >= 2 && active.length <= 4, `active meds ${active.length}`);
      assert.equal(requests.filter((r) => r.status === 'stopped').length, 1);
      sawReference ||= requests.some((r) => r.medicationReference);

      const statuses = ofType<fhir4.Condition>(bundle, 'Condition').map((c) => c.clinicalStatus?.coding?.[0]?.code);
      assert.ok(statuses.filter((s) => s === 'active').length >= 2);
      assert.equal(statuses.filter((s) => s === 'resolved').length, 1);
      const resolved = ofType<fhir4.Condition>(bundle, 'Condition').find((c) => c.clinicalStatus?.coding?.[0]?.code === 'resolved');
      assert.ok(resolved?.abatementDateTime);

      const allergies = ofType<fhir4.AllergyIntolerance>(bundle, 'AllergyIntolerance');
      assert.ok(allergies.length >= 1 && allergies.length <= 2);
      for (const a of allergies) assert.ok(a.reaction?.[0]?.manifestation[0] && a.criticality);
    }
    assert.ok(sawReference, 'at least one patient uses medicationReference');
  });

  it('never prescribes amoxicillin to a penicillin-allergic patient', () => {
    for (const { bundle } of bundles) {
      const allergic = ofType<fhir4.AllergyIntolerance>(bundle, 'AllergyIntolerance').some((a) => a.code?.coding?.[0]?.code === '70618');
      const amox = ofType<fhir4.MedicationRequest>(bundle, 'MedicationRequest').some((r) => r.medicationCodeableConcept?.coding?.[0]?.code === '308182');
      assert.ok(!(allergic && amox));
    }
  });
});

describe('interpretation', () => {
  it('flags high, low and normal values', () => {
    const range = { low: 70, high: 99 };
    assert.equal(interpretation(120, range).coding?.[0]?.code, 'H');
    assert.equal(interpretation(60, range).coding?.[0]?.code, 'L');
    assert.equal(interpretation(99, range).coding?.[0]?.code, 'N');
    assert.equal(interpretation(70, range).coding?.[0]?.code, 'N');
    assert.equal(interpretation(1000, { low: 40 }).coding?.[0]?.code, 'N');
  });
});
