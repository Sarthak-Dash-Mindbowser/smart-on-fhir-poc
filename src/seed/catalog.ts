/**
 * Clinical vocabulary the generator draws from. Codes are standard
 * LOINC / SNOMED CT / RxNorm concepts; LOINC and SNOMED codes are checked by
 * their check-digit algorithms in the tests.
 */
import { LAB, SYSTEM } from '../fhir/codes.js';

export interface Code {
  system: string;
  code: string;
  display: string;
}

export interface MedicationDef {
  rxnorm: string;
  display: string;
  dosage: string;
  /** Times per day, for Dosage.timing. */
  frequency: number;
}

export interface ChronicConditionDef {
  key: string;
  snomed: string;
  display: string;
  meds: MedicationDef[];
}

export interface AcuteConditionDef {
  key: string;
  snomed: string;
  display: string;
  /** The short-course medication prescribed and later stopped. */
  med: MedicationDef;
  /** Allergy keys that make this acute condition's medication unsafe. */
  contraindicatedAllergies: string[];
}

export interface AllergyDef {
  key: string;
  code: Code;
  category: 'food' | 'medication' | 'environment';
  criticality: 'low' | 'high';
  reaction: Code;
  severity: 'mild' | 'moderate' | 'severe';
}

export interface LabDef {
  key: keyof typeof LAB;
  loinc: string;
  display: string;
  unit: string;
  ucum: string;
  low?: number;
  high?: number;
  rangeText: string;
  decimals: number;
}

const rx = (rxnorm: string, display: string, dosage: string, frequency: number): MedicationDef => ({
  rxnorm,
  display,
  dosage,
  frequency,
});

export const MEDS = {
  metformin: rx('860975', '24 HR Metformin hydrochloride 500 MG Extended Release Oral Tablet', 'Take 1 tablet by mouth once daily with evening meal', 1),
  lisinopril: rx('314076', 'lisinopril 10 MG Oral Tablet', 'Take 1 tablet by mouth once daily', 1),
  amlodipine: rx('197361', 'amlodipine 5 MG Oral Tablet', 'Take 1 tablet by mouth once daily', 1),
  hydrochlorothiazide: rx('310798', 'Hydrochlorothiazide 25 MG Oral Tablet', 'Take 1 tablet by mouth every morning', 1),
  atorvastatin: rx('259255', 'atorvastatin 80 MG Oral Tablet', 'Take 1 tablet by mouth at bedtime', 1),
  albuterol: rx('745679', '200 ACTUAT albuterol 0.09 MG/ACTUAT Metered Dose Inhaler', 'Inhale 2 puffs every 4-6 hours as needed for wheezing', 4),
  fluticasone: rx('895994', '120 ACTUAT fluticasone propionate 0.044 MG/ACTUAT Metered Dose Inhaler', 'Inhale 2 puffs twice daily', 2),
  acetaminophen: rx('313782', 'Acetaminophen 325 MG Oral Tablet', 'Take 2 tablets by mouth every 6 hours as needed for pain', 4),
  amoxicillin: rx('308182', 'Amoxicillin 250 MG Oral Capsule', 'Take 1 capsule by mouth three times daily for 10 days', 3),
  ibuprofen: rx('310965', 'Ibuprofen 200 MG Oral Tablet', 'Take 2 tablets by mouth every 8 hours as needed for pain', 3),
} as const;

export const CHRONIC_CONDITIONS: readonly ChronicConditionDef[] = [
  { key: 't2dm', snomed: '44054006', display: 'Diabetes mellitus type 2 (disorder)', meds: [MEDS.metformin] },
  { key: 'htn', snomed: '59621000', display: 'Essential hypertension (disorder)', meds: [MEDS.lisinopril, MEDS.amlodipine] },
  { key: 'hld', snomed: '55822004', display: 'Hyperlipidemia (disorder)', meds: [MEDS.atorvastatin] },
  { key: 'asthma', snomed: '195967001', display: 'Asthma (disorder)', meds: [MEDS.albuterol, MEDS.fluticasone] },
  { key: 'obesity', snomed: '414916001', display: 'Obesity (disorder)', meds: [] },
  { key: 'oa-knee', snomed: '239873007', display: 'Osteoarthritis of knee (disorder)', meds: [MEDS.acetaminophen] },
];

export const ACUTE_CONDITIONS: readonly AcuteConditionDef[] = [
  { key: 'strep', snomed: '43878008', display: 'Streptococcal sore throat (disorder)', med: MEDS.amoxicillin, contraindicatedAllergies: ['penicillin'] },
  { key: 'ankle-sprain', snomed: '44465007', display: 'Sprain of ankle (disorder)', med: MEDS.ibuprofen, contraindicatedAllergies: [] },
];

const snomed = (code: string, display: string): Code => ({ system: SYSTEM.snomed, code, display });
const rxnormCode = (code: string, display: string): Code => ({ system: SYSTEM.rxnorm, code, display });

export const ALLERGIES: readonly AllergyDef[] = [
  { key: 'penicillin', code: rxnormCode('70618', 'Penicillin'), category: 'medication', criticality: 'high', reaction: snomed('247472004', 'Wheal (finding)'), severity: 'moderate' },
  { key: 'sulfa', code: rxnormCode('10180', 'Sulfamethoxazole'), category: 'medication', criticality: 'low', reaction: snomed('271807003', 'Eruption of skin (disorder)'), severity: 'mild' },
  { key: 'peanut', code: snomed('256349002', 'Peanut - dietary (substance)'), category: 'food', criticality: 'high', reaction: snomed('39579001', 'Anaphylaxis (disorder)'), severity: 'severe' },
  { key: 'pollen', code: snomed('256259004', 'Pollen (substance)'), category: 'environment', criticality: 'low', reaction: snomed('76067001', 'Sneezing (finding)'), severity: 'mild' },
  { key: 'latex', code: snomed('111088007', 'Latex (substance)'), category: 'environment', criticality: 'low', reaction: snomed('418290006', 'Itching of skin (finding)'), severity: 'mild' },
];

export const LABS: readonly LabDef[] = [
  { key: 'hba1c', loinc: LAB.hba1c, display: 'Hemoglobin A1c/Hemoglobin.total in Blood', unit: '%', ucum: '%', low: 4.0, high: 5.6, rangeText: '4.0-5.6 %', decimals: 1 },
  { key: 'glucose', loinc: LAB.glucose, display: 'Glucose [Mass/volume] in Serum or Plasma', unit: 'mg/dL', ucum: 'mg/dL', low: 70, high: 99, rangeText: '70-99 mg/dL', decimals: 0 },
  { key: 'ldl', loinc: LAB.ldl, display: 'Cholesterol in LDL [Mass/volume] in Serum or Plasma by calculation', unit: 'mg/dL', ucum: 'mg/dL', high: 99, rangeText: '<100 mg/dL', decimals: 0 },
  { key: 'totalCholesterol', loinc: LAB.totalCholesterol, display: 'Cholesterol [Mass/volume] in Serum or Plasma', unit: 'mg/dL', ucum: 'mg/dL', high: 199, rangeText: '<200 mg/dL', decimals: 0 },
  { key: 'hdl', loinc: LAB.hdl, display: 'Cholesterol in HDL [Mass/volume] in Serum or Plasma', unit: 'mg/dL', ucum: 'mg/dL', low: 40, rangeText: '>=40 mg/dL', decimals: 0 },
  { key: 'creatinine', loinc: LAB.creatinine, display: 'Creatinine [Mass/volume] in Serum or Plasma', unit: 'mg/dL', ucum: 'mg/dL', low: 0.6, high: 1.3, rangeText: '0.6-1.3 mg/dL', decimals: 2 },
  { key: 'potassium', loinc: LAB.potassium, display: 'Potassium [Moles/volume] in Serum or Plasma', unit: 'mmol/L', ucum: 'mmol/L', low: 3.5, high: 5.1, rangeText: '3.5-5.1 mmol/L', decimals: 1 },
];

export const ENCOUNTER_TYPES = {
  checkUp: snomed('185349003', 'Encounter for check up (procedure)'),
  followUp: snomed('390906007', 'Follow-up encounter (procedure)'),
  symptom: snomed('185345009', 'Encounter for symptom (procedure)'),
} as const;

export const GIVEN_NAMES = {
  female: ['Amara', 'Beatriz', 'Chen', 'Danielle', 'Esther', 'Fatima', 'Grace', 'Hana'],
  male: ['Aarav', 'Bruno', 'Carlos', 'Dmitri', 'Elijah', 'Femi', 'George', 'Hiroshi'],
} as const;

export const FAMILY_NAMES = ['Okafor', 'Lindqvist', 'Ramirez', 'Nakamura', 'Haddad', 'Kowalski', 'Mensah', 'Patel', 'Fischer', 'Moreau'] as const;
