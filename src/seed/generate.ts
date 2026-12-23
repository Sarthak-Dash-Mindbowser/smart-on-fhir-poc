/**
 * Deterministic synthetic-data generator. Pure: no I/O, no clock. Given the same
 * options it returns byte-identical bundles.
 *
 * Output: one FHIR `transaction` Bundle per patient. Every entry is a
 * conditional create (`ifNoneExist` on a stable identifier), so posting the same
 * bundle twice creates nothing the second time. Within a bundle, resources
 * reference each other by `urn:uuid:` fullUrls, which the server rewrites to real
 * ids (or to the existing resource when `ifNoneExist` matched).
 */
import type {
  AllergyIntolerance,
  Bundle,
  BundleEntry,
  CodeableConcept,
  Condition,
  Encounter,
  Medication,
  MedicationRequest,
  Meta,
  Observation,
  ObservationReferenceRange,
  Patient,
  Quantity,
  Reference,
  Resource,
} from 'fhir/r4.js';
import { CHARTLENS, SYSTEM, VITAL } from '../fhir/codes.js';
import {
  ACUTE_CONDITIONS,
  ALLERGIES,
  CHRONIC_CONDITIONS,
  ENCOUNTER_TYPES,
  FAMILY_NAMES,
  GIVEN_NAMES,
  LABS,
  type ChronicConditionDef,
  type Code,
  type LabDef,
  type MedicationDef,
} from './catalog.js';
import { Prng } from './prng.js';
import { urnUuid } from './uuid.js';

export interface SeedOptions {
  /** PRNG seed. Same seed + same endDate → identical output. */
  seed: number;
  patientCount: number;
  /** Last day of the generated history, YYYY-MM-DD. History covers the 12 months before it. */
  endDate: string;
}

export interface SeedPatientBundle {
  mrn: string;
  displayName: string;
  bundle: Bundle;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export const SEED_META: Meta = {
  tag: [{ system: CHARTLENS.tagSystem, code: CHARTLENS.seedTag, display: 'ChartLens seed data' }],
};

export function generateSeedBundles(options: SeedOptions): SeedPatientBundle[] {
  validateOptions(options);
  const root = new Prng(options.seed);
  const end = new Date(`${options.endDate}T00:00:00Z`);
  const usedMrns = new Set<string>();
  const usedNames = new Set<string>();
  const results: SeedPatientBundle[] = [];
  for (let i = 0; i < options.patientCount; i++) {
    results.push(generatePatient(root.fork(`patient-${i}`), i, end, usedMrns, usedNames));
  }
  return results;
}

function validateOptions(options: SeedOptions): void {
  if (!Number.isInteger(options.seed)) throw new Error('seed must be an integer');
  if (!Number.isInteger(options.patientCount) || options.patientCount < 1 || options.patientCount > 10) {
    throw new Error('patientCount must be an integer from 1 to 10');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.endDate) || Number.isNaN(Date.parse(`${options.endDate}T00:00:00Z`))) {
    throw new Error('endDate must be a valid YYYY-MM-DD date');
  }
}

// ---------------------------------------------------------------------------
// Per-patient generation
// ---------------------------------------------------------------------------

interface Visit {
  index: number;
  start: Date;
  type: Code;
  acute: boolean;
  hasLabs: boolean;
  ref: Reference;
}

function generatePatient(
  rng: Prng,
  index: number,
  end: Date,
  usedMrns: Set<string>,
  usedNames: Set<string>,
): SeedPatientBundle {
  const entries: BundleEntry[] = [];
  const add = <T extends Resource>(resource: T, key: string): Reference => {
    const fullUrl = urnUuid(key);
    entries.push(conditionalCreate(fullUrl, resource, key));
    return { reference: fullUrl };
  };

  // --- Demographics -------------------------------------------------------
  const gender = rng.chance(0.5) ? 'female' : 'male';
  let given: string;
  let family: string;
  do {
    given = rng.pick(GIVEN_NAMES[gender]);
    family = rng.pick(FAMILY_NAMES);
  } while (usedNames.has(`${given} ${family}`));
  usedNames.add(`${given} ${family}`);

  let mrn: string;
  do {
    mrn = `CL-${rng.int(100000, 999999)}`;
  } while (usedMrns.has(mrn));
  usedMrns.add(mrn);

  const ageYears = rng.int(35, 80);
  const birthDate = isoDate(new Date(end.getTime() - (ageYears * 365.25 + rng.int(0, 364)) * DAY_MS));

  const patient: Patient = {
    resourceType: 'Patient',
    meta: SEED_META,
    identifier: [
      {
        use: 'usual',
        type: { coding: [{ system: SYSTEM.identifierType, code: 'MR', display: 'Medical record number' }], text: 'MRN' },
        system: CHARTLENS.mrnSystem,
        value: mrn,
      },
    ],
    active: true,
    name: [{ use: 'official', family, given: [given] }],
    gender,
    birthDate,
  };
  // The Patient is matched on its MRN, not on a seed-id identifier.
  const patientFullUrl = urnUuid(`patient:${mrn}`);
  entries.push({
    fullUrl: patientFullUrl,
    resource: patient,
    request: { method: 'POST', url: 'Patient', ifNoneExist: identifierQuery(CHARTLENS.mrnSystem, mrn) },
  });
  const subject: Reference = { reference: patientFullUrl, display: `${given} ${family}` };
  const keyPrefix = mrn;

  // --- Problems -----------------------------------------------------------
  const chronic = pickChronicConditions(rng);
  const acute = rng.pick(ACUTE_CONDITIONS);
  const allergyCount = rng.int(1, 2);
  const allergies = rng
    .sample(ALLERGIES.filter((a) => !acute.contraindicatedAllergies.includes(a.key)), allergyCount);

  // --- Visits (~monthly to bi-monthly, over the past 12 months) ------------
  const historyStart = new Date(end.getTime() - 365 * DAY_MS);
  const visitDates: Date[] = [];
  let cursor = historyStart.getTime() + rng.int(5, 25) * DAY_MS;
  while (cursor <= end.getTime()) {
    const start = new Date(cursor);
    start.setUTCHours(rng.int(8, 16), rng.pick([0, 15, 30, 45]), 0, 0);
    visitDates.push(start);
    cursor += rng.int(28, 56) * DAY_MS;
  }
  const acuteVisitIndex = rng.int(1, Math.max(1, visitDates.length - 2));
  let lastLabTime = -Infinity;
  const visits: Visit[] = visitDates.map((start, i) => {
    const isAcute = i === acuteVisitIndex;
    // Labs roughly quarterly, never at the acute visit.
    const hasLabs = !isAcute && (i === 0 || start.getTime() - lastLabTime >= 80 * DAY_MS);
    if (hasLabs) lastLabTime = start.getTime();
    const type = i === 0 ? ENCOUNTER_TYPES.checkUp : isAcute ? ENCOUNTER_TYPES.symptom : ENCOUNTER_TYPES.followUp;
    const encounter: Encounter = {
      resourceType: 'Encounter',
      meta: SEED_META,
      identifier: [seedIdentifier(`${keyPrefix}:encounter:${i}`)],
      status: 'finished',
      class: { system: SYSTEM.actCode, code: 'AMB', display: 'ambulatory' },
      type: [codeableConcept(type)],
      subject,
      period: { start: start.toISOString(), end: new Date(start.getTime() + 30 * 60 * 1000).toISOString() },
    };
    const ref = add(encounter, `${keyPrefix}:encounter:${i}`);
    return { index: i, start, type, acute: isAcute, hasLabs, ref };
  });
  const firstVisit = visits[0] as Visit;
  const acuteVisit = visits[acuteVisitIndex] as Visit;

  // --- Conditions ---------------------------------------------------------
  const conditionRefs = new Map<string, Reference>();
  for (const def of chronic) {
    const onset = new Date(historyStart.getTime() - rng.int(365, 365 * 8) * DAY_MS);
    const condition: Condition = {
      resourceType: 'Condition',
      meta: SEED_META,
      identifier: [seedIdentifier(`${keyPrefix}:condition:${def.key}`)],
      clinicalStatus: concept(SYSTEM.conditionClinical, 'active', 'Active'),
      verificationStatus: concept(SYSTEM.conditionVerification, 'confirmed', 'Confirmed'),
      category: [concept(SYSTEM.conditionCategory, 'problem-list-item', 'Problem List Item')],
      code: codeableConcept({ system: SYSTEM.snomed, code: def.snomed, display: def.display }),
      subject,
      onsetDateTime: isoDate(onset),
      recordedDate: isoDate(onset),
    };
    conditionRefs.set(def.key, add(condition, `${keyPrefix}:condition:${def.key}`));
  }
  const acuteOnset = acuteVisit.start;
  const acuteCondition: Condition = {
    resourceType: 'Condition',
    meta: SEED_META,
    identifier: [seedIdentifier(`${keyPrefix}:condition:${acute.key}`)],
    clinicalStatus: concept(SYSTEM.conditionClinical, 'resolved', 'Resolved'),
    verificationStatus: concept(SYSTEM.conditionVerification, 'confirmed', 'Confirmed'),
    category: [concept(SYSTEM.conditionCategory, 'encounter-diagnosis', 'Encounter Diagnosis')],
    code: codeableConcept({ system: SYSTEM.snomed, code: acute.snomed, display: acute.display }),
    subject,
    encounter: acuteVisit.ref,
    onsetDateTime: acuteOnset.toISOString(),
    abatementDateTime: isoDate(new Date(acuteOnset.getTime() + rng.int(7, 21) * DAY_MS)),
    recordedDate: acuteOnset.toISOString(),
  };
  const acuteRef = add(acuteCondition, `${keyPrefix}:condition:${acute.key}`);

  // --- Medications --------------------------------------------------------
  const activeMeds = chronic
    .flatMap((def) => def.meds.map((med) => ({ med, condition: def.key })))
    .slice(0, 4);
  activeMeds.forEach(({ med, condition }, medIndex) => {
    // Every other patient gets one medication as a Medication resource
    // (medicationReference) so the dashboard must handle both forms.
    const useReference = index % 2 === 1 && medIndex === 0;
    const medication = useReference ? { medicationReference: addMedication(med, add) } : { medicationCodeableConcept: medConcept(med) };
    const request: MedicationRequest = {
      resourceType: 'MedicationRequest',
      meta: SEED_META,
      identifier: [seedIdentifier(`${keyPrefix}:medreq:${med.rxnorm}`)],
      status: 'active',
      intent: 'order',
      ...medication,
      subject,
      encounter: firstVisit.ref,
      authoredOn: isoDate(firstVisit.start),
      reasonReference: [conditionRefs.get(condition) as Reference],
      dosageInstruction: [dosage(med)],
    };
    add(request, `${keyPrefix}:medreq:${med.rxnorm}`);
  });
  const courseDays = rng.int(7, 10);
  const stopped: MedicationRequest = {
    resourceType: 'MedicationRequest',
    meta: SEED_META,
    identifier: [seedIdentifier(`${keyPrefix}:medreq:${acute.med.rxnorm}`)],
    status: 'stopped',
    intent: 'order',
    medicationCodeableConcept: medConcept(acute.med),
    subject,
    encounter: acuteVisit.ref,
    authoredOn: isoDate(acuteVisit.start),
    reasonReference: [acuteRef],
    dosageInstruction: [dosage(acute.med)],
    dispenseRequest: {
      validityPeriod: {
        start: isoDate(acuteVisit.start),
        end: isoDate(new Date(acuteVisit.start.getTime() + courseDays * DAY_MS)),
      },
    },
  };
  add(stopped, `${keyPrefix}:medreq:${acute.med.rxnorm}`);

  // --- Allergies ----------------------------------------------------------
  for (const def of allergies) {
    const recorded = new Date(historyStart.getTime() - rng.int(200, 3000) * DAY_MS);
    const allergy: AllergyIntolerance = {
      resourceType: 'AllergyIntolerance',
      meta: SEED_META,
      identifier: [seedIdentifier(`${keyPrefix}:allergy:${def.key}`)],
      clinicalStatus: concept(SYSTEM.allergyClinical, 'active', 'Active'),
      verificationStatus: concept(SYSTEM.allergyVerification, 'confirmed', 'Confirmed'),
      type: 'allergy',
      category: [def.category],
      criticality: def.criticality,
      code: codeableConcept(def.code),
      patient: subject,
      recordedDate: isoDate(recorded),
      reaction: [{ manifestation: [codeableConcept(def.reaction)], severity: def.severity }],
    };
    add(allergy, `${keyPrefix}:allergy:${def.key}`);
  }

  // --- Observations -------------------------------------------------------
  const has = (key: string): boolean => chronic.some((c) => c.key === key);
  const profile = buildVitalsProfile(rng, has);
  const labProfile = buildLabProfile(rng, has);
  for (const visit of visits) {
    const progress = visits.length > 1 ? visit.index / (visits.length - 1) : 0; // 0 → 1 across the year
    for (const obs of vitalObservations(rng, profile, progress, visit, subject, keyPrefix)) {
      add(obs.resource, obs.key);
    }
    if (visit.hasLabs) {
      for (const lab of LABS) {
        const key = `${keyPrefix}:lab:${visit.index}:${lab.key}`;
        add(labObservation(rng, lab, labProfile, progress, visit, subject, key), key);
      }
    }
  }

  return {
    mrn,
    displayName: `${given} ${family}`,
    bundle: { resourceType: 'Bundle', type: 'transaction', entry: entries },
  };
}

function pickChronicConditions(rng: Prng): ChronicConditionDef[] {
  // 2–3 chronic conditions, re-drawn until they yield at least 2 active medications.
  for (;;) {
    const picked = rng.sample(CHRONIC_CONDITIONS, rng.int(2, 3));
    const medCount = picked.reduce((n, c) => n + c.meds.length, 0);
    if (medCount >= 2) return picked;
  }
}

function addMedication(med: MedicationDef, add: <T extends Resource>(r: T, key: string) => Reference): Reference {
  // Shared across patients: the second bundle's ifNoneExist finds the first one's.
  const key = `medication:rxnorm:${med.rxnorm}`;
  const medication: Medication = {
    resourceType: 'Medication',
    meta: SEED_META,
    identifier: [seedIdentifier(key)],
    code: medConcept(med),
    status: 'active',
  };
  return { ...add(medication, key), display: med.display };
}

// ---------------------------------------------------------------------------
// Vitals
// ---------------------------------------------------------------------------

interface VitalsProfile {
  heightM: number;
  bmiStart: number;
  bmiEnd: number;
  hr: number;
  sysStart: number;
  sysEnd: number;
  diaStart: number;
  diaEnd: number;
  spo2: number;
}

function buildVitalsProfile(rng: Prng, has: (key: string) => boolean): VitalsProfile {
  const bmiStart = has('obesity') ? rng.float(31, 36) : rng.float(22, 28);
  const sysStart = has('htn') ? rng.float(142, 152) : rng.float(112, 126);
  const diaStart = has('htn') ? rng.float(88, 96) : rng.float(70, 80);
  return {
    heightM: rng.float(1.55, 1.9),
    bmiStart,
    bmiEnd: bmiStart + rng.float(-2, 0.8),
    hr: has('asthma') ? rng.float(76, 88) : rng.float(60, 78),
    sysStart,
    sysEnd: has('htn') ? sysStart - rng.float(8, 16) : sysStart + rng.float(-3, 3),
    diaStart,
    diaEnd: has('htn') ? diaStart - rng.float(4, 9) : diaStart + rng.float(-2, 2),
    spo2: has('asthma') ? rng.float(94, 96.5) : rng.float(96.5, 99),
  };
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const round = (value: number, decimals: number): number => {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
};

function vitalObservations(
  rng: Prng,
  p: VitalsProfile,
  progress: number,
  visit: Visit,
  subject: Reference,
  keyPrefix: string,
): { key: string; resource: Observation }[] {
  const acuteBump = visit.acute ? 1 : 0;
  const bmi = lerp(p.bmiStart, p.bmiEnd, progress) + rng.normal(0, 0.25);
  const weight = bmi * p.heightM * p.heightM;
  const hr = p.hr + rng.normal(0, 4) + acuteBump * 12;
  const sys = lerp(p.sysStart, p.sysEnd, progress) + rng.normal(0, 4);
  const dia = lerp(p.diaStart, p.diaEnd, progress) + rng.normal(0, 3);
  const spo2 = Math.min(100, p.spo2 + rng.normal(0, 0.6) - acuteBump * 1.5);

  const base = (key: string, code: CodeableConcept): Observation => ({
    resourceType: 'Observation',
    meta: SEED_META,
    identifier: [seedIdentifier(key)],
    status: 'final',
    category: [concept(SYSTEM.observationCategory, 'vital-signs', 'Vital Signs')],
    code,
    subject,
    encounter: visit.ref,
    effectiveDateTime: visit.start.toISOString(),
  });
  const loinc = (code: string, display: string): CodeableConcept => codeableConcept({ system: SYSTEM.loinc, code, display });
  const k = (name: string): string => `${keyPrefix}:vital:${visit.index}:${name}`;

  return [
    {
      key: k('heart-rate'),
      resource: { ...base(k('heart-rate'), loinc(VITAL.heartRate, 'Heart rate')), valueQuantity: quantity(round(hr, 0), 'beats/minute', '/min') },
    },
    {
      key: k('blood-pressure'),
      resource: {
        ...base(k('blood-pressure'), loinc(VITAL.bpPanel, 'Blood pressure panel with all children optional')),
        component: [
          { code: loinc(VITAL.systolic, 'Systolic blood pressure'), valueQuantity: quantity(round(sys, 0), 'mmHg', 'mm[Hg]') },
          { code: loinc(VITAL.diastolic, 'Diastolic blood pressure'), valueQuantity: quantity(round(dia, 0), 'mmHg', 'mm[Hg]') },
        ],
      },
    },
    {
      key: k('body-weight'),
      resource: { ...base(k('body-weight'), loinc(VITAL.bodyWeight, 'Body weight')), valueQuantity: quantity(round(weight, 1), 'kg', 'kg') },
    },
    {
      key: k('bmi'),
      resource: { ...base(k('bmi'), loinc(VITAL.bmi, 'Body mass index (BMI) [Ratio]')), valueQuantity: quantity(round(bmi, 1), 'kg/m2', 'kg/m2') },
    },
    {
      key: k('spo2'),
      resource: {
        ...base(k('spo2'), {
          coding: [
            { system: SYSTEM.loinc, code: VITAL.oxygenSaturation, display: 'Oxygen saturation in Arterial blood' },
            { system: SYSTEM.loinc, code: VITAL.spo2, display: 'Oxygen saturation in Arterial blood by Pulse oximetry' },
          ],
          text: 'Oxygen saturation by pulse oximetry',
        }),
        valueQuantity: quantity(round(spo2, 0), '%', '%'),
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// Labs
// ---------------------------------------------------------------------------

type LabProfile = Record<LabDef['key'], { start: number; end: number; sd: number }>;

function buildLabProfile(rng: Prng, has: (key: string) => boolean): LabProfile {
  const dm = has('t2dm');
  const lipids = has('hld');
  const a1cStart = dm ? rng.float(7.4, 8.8) : rng.float(4.9, 5.6);
  const ldlStart = lipids ? rng.float(150, 185) : rng.float(80, 115);
  const hdl = rng.float(36, 62);
  return {
    hba1c: { start: a1cStart, end: dm ? a1cStart - rng.float(0.6, 1.4) : a1cStart, sd: 0.15 },
    glucose: { start: dm ? rng.float(150, 185) : rng.float(80, 98), end: dm ? rng.float(115, 140) : rng.float(80, 98), sd: 6 },
    ldl: { start: ldlStart, end: lipids ? ldlStart - rng.float(40, 70) : ldlStart, sd: 6 },
    totalCholesterol: { start: ldlStart + hdl + 30, end: (lipids ? ldlStart - 55 : ldlStart) + hdl + 30, sd: 7 },
    hdl: { start: hdl, end: hdl + rng.float(0, 4), sd: 2.5 },
    creatinine: { start: dm ? rng.float(1.0, 1.35) : rng.float(0.7, 1.1), end: dm ? rng.float(1.0, 1.4) : rng.float(0.7, 1.1), sd: 0.05 },
    potassium: { start: rng.float(3.8, 4.8), end: rng.float(3.8, 4.8), sd: 0.2 },
  };
}

function labObservation(
  rng: Prng,
  lab: LabDef,
  profile: LabProfile,
  progress: number,
  visit: Visit,
  subject: Reference,
  key: string,
): Observation {
  const p = profile[lab.key];
  const value = round(Math.max(0, lerp(p.start, p.end, progress) + rng.normal(0, p.sd)), lab.decimals);
  const issued = new Date(visit.start.getTime() + rng.int(2, 30) * 60 * 60 * 1000);
  const range: ObservationReferenceRange = { text: lab.rangeText };
  if (lab.low !== undefined) range.low = quantity(lab.low, lab.unit, lab.ucum);
  if (lab.high !== undefined) range.high = quantity(lab.high, lab.unit, lab.ucum);
  return {
    resourceType: 'Observation',
    meta: SEED_META,
    identifier: [seedIdentifier(key)],
    status: 'final',
    category: [concept(SYSTEM.observationCategory, 'laboratory', 'Laboratory')],
    code: codeableConcept({ system: SYSTEM.loinc, code: lab.loinc, display: lab.display }),
    subject,
    encounter: visit.ref,
    effectiveDateTime: visit.start.toISOString(),
    issued: issued.toISOString(),
    valueQuantity: quantity(value, lab.unit, lab.ucum),
    interpretation: [interpretation(value, lab)],
    referenceRange: [range],
  };
}

export function interpretation(value: number, lab: Pick<LabDef, 'low' | 'high'>): CodeableConcept {
  if (lab.high !== undefined && value > lab.high) return concept(SYSTEM.observationInterpretation, 'H', 'High');
  if (lab.low !== undefined && value < lab.low) return concept(SYSTEM.observationInterpretation, 'L', 'Low');
  return concept(SYSTEM.observationInterpretation, 'N', 'Normal');
}

// ---------------------------------------------------------------------------
// Small FHIR builders
// ---------------------------------------------------------------------------

function conditionalCreate(fullUrl: string, resource: Resource, seedKey: string): BundleEntry {
  return {
    fullUrl,
    resource,
    request: { method: 'POST', url: resource.resourceType, ifNoneExist: identifierQuery(CHARTLENS.seedIdSystem, seedKey) },
  };
}

/** `identifier=system|value` search, URL-encoded as a query string (FHIR search §token). */
export function identifierQuery(system: string, value: string): string {
  return `identifier=${encodeURIComponent(`${system}|${value}`)}`;
}

function seedIdentifier(value: string): { system: string; value: string } {
  return { system: CHARTLENS.seedIdSystem, value };
}

function codeableConcept(code: Code): CodeableConcept {
  return { coding: [{ system: code.system, code: code.code, display: code.display }], text: code.display };
}

function concept(system: string, code: string, display: string): CodeableConcept {
  return { coding: [{ system, code, display }] };
}

function medConcept(med: MedicationDef): CodeableConcept {
  return codeableConcept({ system: SYSTEM.rxnorm, code: med.rxnorm, display: med.display });
}

function dosage(med: MedicationDef): NonNullable<MedicationRequest['dosageInstruction']>[number] {
  return { text: med.dosage, timing: { repeat: { frequency: med.frequency, period: 1, periodUnit: 'd' } } };
}

function quantity(value: number, unit: string, ucum: string): Quantity {
  return { value, unit, system: SYSTEM.ucum, code: ucum };
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

