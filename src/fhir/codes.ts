/**
 * Code systems and well-known codes shared by the seed script, normalizers and
 * (later) the wearable mappers. Pure data — safe to import from browser code.
 */

export const SYSTEM = {
  loinc: 'http://loinc.org',
  snomed: 'http://snomed.info/sct',
  rxnorm: 'http://www.nlm.nih.gov/research/umls/rxnorm',
  ucum: 'http://unitsofmeasure.org',
  observationCategory: 'http://terminology.hl7.org/CodeSystem/observation-category',
  observationInterpretation: 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation',
  conditionClinical: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
  conditionVerification: 'http://terminology.hl7.org/CodeSystem/condition-ver-status',
  conditionCategory: 'http://terminology.hl7.org/CodeSystem/condition-category',
  allergyClinical: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
  allergyVerification: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification',
  actCode: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
  identifierType: 'http://terminology.hl7.org/CodeSystem/v2-0203',
} as const;

/** LOINC codes for vital signs (FHIR R4 vital signs profile codes). */
export const VITAL = {
  heartRate: '8867-4',
  bpPanel: '85354-9',
  systolic: '8480-6',
  diastolic: '8462-4',
  bodyWeight: '29463-7',
  bmi: '39156-5',
  /** SpO2 by pulse oximetry. The R4 vital signs profile also requires 2708-6 alongside it. */
  spo2: '59408-5',
  oxygenSaturation: '2708-6',
} as const;

/** LOINC codes for the laboratory results we seed and display. */
export const LAB = {
  hba1c: '4548-4',
  ldl: '13457-7',
  glucose: '2345-7',
  totalCholesterol: '2093-3',
  hdl: '2085-9',
  creatinine: '2160-0',
  potassium: '2823-3',
} as const;

/** Identifier systems and tags owned by ChartLens (using the reserved .example TLD). */
export const CHARTLENS = {
  mrnSystem: 'https://chartlens.example/mrn',
  seedIdSystem: 'https://chartlens.example/seed-id',
  tagSystem: 'https://chartlens.example/tags',
  seedTag: 'chartlens-seed',
} as const;
