import {
  ActivityItem,
  Appointment,
  CareCategory,
  ClinicMemberStatus,
  ClinicianNote,
  FirestoreTimestampLike,
  FollowUpStatus,
  Patient,
  PatientRecordStatus,
  StaffDoctor,
  StaffRole,
} from '../types';
import { clampStr, sanitizeClinicNotes } from './sanitization';

export const MAX_EMBEDDED_CLINIC_NOTES = 25;
export const PATIENT_NAME_MIN_LEN = 2;
export const PATIENT_NAME_MAX_LEN = 120;
export const PATIENT_PHONE_MIN_LEN = 5;
export const PATIENT_PHONE_MAX_LEN = 40;
export const PATIENT_EMAIL_MAX_LEN = 160;
export const PATIENT_DATE_MAX_LEN = 20;
export const PATIENT_ID_PATTERN = /^[a-zA-Z0-9_-]{2,64}$/;

export function isValidPatientIdFormat(id: string): boolean {
  return PATIENT_ID_PATTERN.test(id);
}

function defaultRandomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function generatePatientId(options?: {
  nowMs?: number;
  randomHex?: string;
}): string {
  const nowMs = options?.nowMs ?? Date.now();
  const tsPart = Math.max(0, Math.floor(nowMs)).toString(36).toUpperCase();
  const rawRand = options?.randomHex ?? defaultRandomHex(4);
  const cleanRand = rawRand.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() || defaultRandomHex(4);
  return clampStr(`MF-${tsPart}-${cleanRand}`, 64);
}

export function generateActivityId(options?: {
  nowMs?: number;
  randomHex?: string;
}): string {
  const nowMs = options?.nowMs ?? Date.now();
  const tsPart = Math.max(0, Math.floor(nowMs)).toString(36).toUpperCase();
  const rawRand = options?.randomHex ?? defaultRandomHex(3);
  const cleanRand = rawRand.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() || defaultRandomHex(3);
  return clampStr(`ACT-${tsPart}-${cleanRand}`, 64);
}

export function generateNoteId(options?: {
  nowMs?: number;
  randomHex?: string;
}): string {
  const nowMs = options?.nowMs ?? Date.now();
  const tsPart = Math.max(0, Math.floor(nowMs)).toString(36).toUpperCase();
  const rawRand = options?.randomHex ?? defaultRandomHex(2);
  const cleanRand = rawRand.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() || defaultRandomHex(2);
  return clampStr(`N-${tsPart}-${cleanRand}`, 64);
}

export function allocateUniquePatientId(
  existingIds: ReadonlySet<string>,
  generator: () => string = () => generatePatientId(),
  maxAttempts = 10
): string {
  for (let i = 0; i < maxAttempts; i += 1) {
    const candidate = generator();
    if (isValidPatientIdFormat(candidate) && !existingIds.has(candidate)) {
      return candidate;
    }
  }
  throw new Error('Unable to allocate a unique patient ID without collision. Please retry.');
}

export function assertPatientIdAvailableForCreate(
  patientId: string,
  existingIds?: ReadonlySet<string>
): void {
  if (!isValidPatientIdFormat(patientId)) {
    throw new Error('Invalid patient ID format.');
  }
  if (existingIds && existingIds.has(patientId)) {
    throw new Error(`Patient ID "${patientId}" already exists. Creation aborted to prevent overwrite.`);
  }
}

export function resolveAuthenticatedActorLabel(params: {
  displayName?: string | null;
  email?: string | null;
  uid?: string | null;
}): string {
  const trimmedName = clampStr(params.displayName ?? '', 120);
  if (trimmedName) return trimmedName;

  const email = (params.email ?? '').trim();
  if (email) {
    const localPart = clampStr(email.split('@')[0] || email, 120);
    if (localPart) return localPart;
  }

  const uid = clampStr(params.uid ?? '', 32);
  if (uid) return `User ${uid}`;

  return 'Authenticated Clinic User';
}

export type PrependClinicNoteResult =
  | {
      ok: true;
      notes: ClinicianNote[];
    }
  | {
      ok: false;
      code: 'CLINIC_NOTES_LIMIT_REACHED';
      message: string;
      notes: ClinicianNote[];
    };

export function prependClinicNoteSafely(
  existingNotes: ClinicianNote[],
  newNoteInput: Omit<ClinicianNote, 'id'> & { id?: string },
  maxNotes = MAX_EMBEDDED_CLINIC_NOTES
): PrependClinicNoteResult {
  if (existingNotes.length >= maxNotes) {
    return {
      ok: false,
      code: 'CLINIC_NOTES_LIMIT_REACHED',
      message: `This patient already has ${existingNotes.length} coordination notes (maximum ${maxNotes} per record under current rules). Historical notes were preserved without truncation.`,
      notes: existingNotes,
    };
  }

  const cleanNote: ClinicianNote = {
    id: clampStr(newNoteInput.id ?? generateNoteId(), 64) || generateNoteId(),
    author: clampStr(newNoteInput.author, 120) || 'Authenticated Clinic User',
    createdAt: clampStr(newNoteInput.createdAt, 20),
    category: newNoteInput.category,
    text: clampStr(newNoteInput.text, 1000) || '-',
  };

  // Preserve historical notes verbatim without rewriting prior authorship or timestamps
  return {
    ok: true,
    notes: [cleanNote, ...existingNotes],
  };
}

export function buildCreatePatientPayload<TTimestamp>(params: {
  clinicId: string;
  uid: string;
  patient: Patient;
  timestampValue: TTimestamp;
}): Record<string, unknown> {
  const { clinicId, uid, patient, timestampValue } = params;
  const optedIn = patient.reminderOptIn === true;
  const cleanSource =
    typeof patient.reminderConsentSource === 'string' && patient.reminderConsentSource.trim()
      ? clampStr(patient.reminderConsentSource, 120)
      : null;

  const payload: Record<string, unknown> = {
    id: patient.id,
    clinicId,
    name: clampStr(patient.name, PATIENT_NAME_MAX_LEN),
    age: patient.age,
    phone: clampStr(patient.phone, PATIENT_PHONE_MAX_LEN),
    email: clampStr(patient.email, PATIENT_EMAIL_MAX_LEN),
    careCategory: patient.careCategory,
    assignedDoctorId: clampStr(patient.assignedDoctorId, 64),
    assignedDoctorName: clampStr(patient.assignedDoctorName, 120),
    lastAppointment: clampStr(patient.lastAppointment, PATIENT_DATE_MAX_LEN),
    nextFollowUp: patient.nextFollowUp
      ? clampStr(patient.nextFollowUp, PATIENT_DATE_MAX_LEN)
      : null,
    status: patient.status,
    preferredChannel: patient.preferredChannel,
    clinicNotes: sanitizeClinicNotes(patient.clinicNotes),
    recordStatus: 'active' as PatientRecordStatus,
    reminderOptIn: optedIn,
    createdByUid: uid,
    createdAt: timestampValue,
    updatedAt: timestampValue,
  };

  if (optedIn) {
    payload.reminderConsentAt = timestampValue;
    payload.reminderConsentSource = cleanSource ?? 'patient-registration';
    payload.reminderOptOutAt = null;
    payload.reminderConsentByUid = uid;
  } else {
    payload.reminderConsentAt = null;
    payload.reminderConsentSource = cleanSource;
    payload.reminderOptOutAt = null;
    payload.reminderConsentByUid = null;
  }

  return payload;
}

export function getPatientRecordStatus(
  patient: Pick<Patient, 'recordStatus'> | null | undefined
): PatientRecordStatus {
  return patient?.recordStatus === 'archived' ? 'archived' : 'active';
}

export function isPatientArchived(
  patient: Pick<Patient, 'recordStatus'> | null | undefined
): boolean {
  return getPatientRecordStatus(patient) === 'archived';
}

export type PatientRecordFilter = 'active' | 'archived' | 'all';

export function matchesPatientRecordFilter(
  patient: Pick<Patient, 'recordStatus'> | null | undefined,
  recordFilter: PatientRecordFilter
): boolean {
  if (recordFilter === 'all') return true;
  return getPatientRecordStatus(patient) === recordFilter;
}

export function filterPatientsList(
  patients: Patient[],
  filters: {
    searchQuery: string;
    categoryFilter: CareCategory | 'All';
    statusFilter: FollowUpStatus | 'All';
    recordFilter: PatientRecordFilter;
  }
): Patient[] {
  const q = filters.searchQuery.trim().toLowerCase();
  return patients.filter((p) => {
    if (!matchesPatientRecordFilter(p, filters.recordFilter)) {
      return false;
    }
    const matchesSearch =
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.id.toLowerCase().includes(q) ||
      p.assignedDoctorName.toLowerCase().includes(q) ||
      p.careCategory.toLowerCase().includes(q) ||
      p.phone.toLowerCase().includes(q) ||
      p.email.toLowerCase().includes(q);
    const matchesCategory =
      filters.categoryFilter === 'All' || p.careCategory === filters.categoryFilter;
    const matchesStatus =
      filters.statusFilter === 'All' || p.status === filters.statusFilter;
    return matchesSearch && matchesCategory && matchesStatus;
  });
}

export function formatPatientArchiveTimestamp(
  value?: FirestoreTimestampLike | null
): string | null {
  if (!value) return null;

  let date: Date | null = null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      return trimmed;
    }
    date = parsed;
  } else if (typeof value === 'object') {
    if (typeof value.toDate === 'function') {
      date = value.toDate();
    } else if (typeof value.seconds === 'number') {
      date = new Date(value.seconds * 1000);
    }
  }

  if (!date || Number.isNaN(date.getTime())) return null;
  const iso = date.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function resolvePatientArchiveActorLabel(
  archivedByUid?: string | null,
  memberDirectory?: Record<string, { displayName?: string; email?: string }>,
  currentUid?: string | null
): string | null {
  if (!archivedByUid || !archivedByUid.trim()) return null;
  const uid = archivedByUid.trim();
  const member = memberDirectory?.[uid];
  const baseLabel =
    (member?.displayName && member.displayName.trim()) ||
    (member?.email && member.email.trim()) ||
    uid;
  return currentUid && uid === currentUid ? `${baseLabel} (You)` : baseLabel;
}

export function canArchiveOrRestorePatient(params: {
  uid?: string | null;
  clinicOwnerUid?: string | null;
  memberRole?: StaffRole | null;
  memberStatus?: ClinicMemberStatus | null;
}): boolean {
  const { uid, clinicOwnerUid, memberRole, memberStatus } = params;
  if (!uid || memberStatus !== 'active') return false;
  return Boolean((clinicOwnerUid && uid === clinicOwnerUid) || memberRole === 'clinician');
}

export function canPermanentlyDeletePatient(): false {
  return false;
}

export function buildArchivePatientPayload<TTimestamp>(params: {
  uid: string;
  timestampValue: TTimestamp;
}): Record<string, unknown> {
  return {
    recordStatus: 'archived' as PatientRecordStatus,
    archivedAt: params.timestampValue,
    archivedByUid: params.uid,
    updatedAt: params.timestampValue,
    updatedByUid: params.uid,
  };
}

export function buildRestorePatientPayload<TTimestamp, TClear = null>(params: {
  uid: string;
  timestampValue: TTimestamp;
  clearArchiveMetadataValue?: TClear;
}): Record<string, unknown> {
  const clearVal =
    params.clearArchiveMetadataValue !== undefined ? params.clearArchiveMetadataValue : null;
  return {
    recordStatus: 'active' as PatientRecordStatus,
    archivedAt: clearVal,
    archivedByUid: clearVal,
    updatedAt: params.timestampValue,
    updatedByUid: params.uid,
  };
}

export function buildActivityWritePayload<TTimestamp>(params: {
  clinicId: string;
  uid: string;
  activity: ActivityItem;
  timestampValue: TTimestamp;
}): Record<string, unknown> {
  const { clinicId, uid, activity, timestampValue } = params;
  const payload: Record<string, unknown> = {
    id: clampStr(activity.id, 64) || generateActivityId(),
    clinicId,
    timestamp: clampStr(activity.timestamp, 40),
    type: activity.type,
    title: clampStr(activity.title, 200) || 'Clinic update',
    detail: clampStr(activity.detail, 600),
    createdByUid: uid,
    createdAt: timestampValue,
  };
  if (activity.patientId) {
    payload.patientId = clampStr(activity.patientId, 64);
  }
  return payload;
}

export function computePatientSyncAfterAppointmentChange(params: {
  patientId: string;
  patients: Patient[];
  nextAppointments: Appointment[];
  fallbackNextFollowUp?: string | null;
  todayIso?: string;
}): { nextFollowUp: string | null; status: FollowUpStatus } {
  const { patientId, patients, nextAppointments, fallbackNextFollowUp, todayIso } = params;
  const patient = patients.find((p) => p.id === patientId);
  const patientApts = nextAppointments.filter((a) => a.patientId === patientId);
  const scheduled = patientApts
    .filter((a) => a.status === 'Scheduled')
    .sort((a, b) => a.date.localeCompare(b.date));
  const overdue = patientApts
    .filter((a) => a.status === 'Overdue')
    .sort((a, b) => a.date.localeCompare(b.date));

  const preserveSpecial =
    patient?.status === 'Contact Requested' ||
    patient?.status === 'Awaiting Clinic Review';

  const upcomingScheduled = todayIso
    ? scheduled.filter((a) => a.date >= todayIso)
    : scheduled;
  const pastDueScheduled = todayIso
    ? scheduled.filter((a) => a.date < todayIso)
    : [];

  if (overdue.length > 0) {
    return {
      nextFollowUp: upcomingScheduled[0]?.date ?? scheduled[0]?.date ?? overdue[0].date,
      status: preserveSpecial ? patient.status : 'Overdue',
    };
  }

  if (upcomingScheduled.length > 0) {
    return {
      nextFollowUp: upcomingScheduled[0].date,
      status: preserveSpecial ? patient.status : 'Upcoming',
    };
  }

  if (pastDueScheduled.length > 0) {
    return {
      nextFollowUp: pastDueScheduled[0].date,
      status: preserveSpecial ? patient.status : 'Overdue',
    };
  }

  const hasCompleted = patientApts.some((a) => a.status === 'Completed');
  const hasMissed = patientApts.some((a) => a.status === 'Missed');
  const nextStatus: FollowUpStatus = preserveSpecial
    ? patient.status
    : hasCompleted
    ? 'Completed'
    : hasMissed
    ? 'Overdue'
    : patient?.status === 'Upcoming'
    ? 'Completed'
    : patient?.status ?? 'Completed';

  return {
    nextFollowUp: fallbackNextFollowUp !== undefined ? fallbackNextFollowUp : null,
    status: nextStatus,
  };
}

export function computePatientSyncAfterAppointmentCompletion(params: {
  completedAppointment: Appointment;
  nextAppointments: Appointment[];
  todayIso: string;
}): {
  lastAppointment: string;
  nextFollowUp: string | null;
  status: FollowUpStatus;
} {
  const { completedAppointment, nextAppointments, todayIso } = params;
  const patientApts = nextAppointments.filter(
    (a) => a.patientId === completedAppointment.patientId
  );
  const remainingScheduled = patientApts
    .filter((a) => a.status === 'Scheduled')
    .sort((a, b) => a.date.localeCompare(b.date));
  const remainingOverdue = patientApts
    .filter((a) => a.status === 'Overdue')
    .sort((a, b) => a.date.localeCompare(b.date));

  if (remainingScheduled.length > 0) {
    return {
      lastAppointment: todayIso,
      nextFollowUp: remainingScheduled[0].date,
      status: 'Upcoming',
    };
  }

  if (remainingOverdue.length > 0) {
    return {
      lastAppointment: todayIso,
      nextFollowUp: remainingOverdue[0].date,
      status: 'Overdue',
    };
  }

  return {
    lastAppointment: todayIso,
    nextFollowUp: null,
    status: 'Completed',
  };
}

export interface PatientFormValidationInput {
  name: string;
  age: string;
  phone: string;
  email: string;
  doctorId: string;
  lastAppointment: string;
  nextFollowUp: string;
  doctors: StaffDoctor[];
  editingPatient?: Patient | null;
}

export function validatePatientFormInput(
  input: PatientFormValidationInput
): Record<string, string> {
  const nextErrors: Record<string, string> = {};
  const trimmedName = input.name.trim();
  const parsedAge = Number(input.age);
  const trimmedPhone = input.phone.trim();
  const trimmedEmail = input.email.trim();
  const trimmedLastApt = input.lastAppointment.trim();
  const trimmedNextFollowUp = input.nextFollowUp.trim();

  if (!trimmedName) {
    nextErrors.name = 'Patient name is required.';
  } else if (trimmedName.length < PATIENT_NAME_MIN_LEN) {
    nextErrors.name = `Name must be at least ${PATIENT_NAME_MIN_LEN} characters.`;
  } else if (trimmedName.length > PATIENT_NAME_MAX_LEN) {
    nextErrors.name = `Name must be ${PATIENT_NAME_MAX_LEN} characters or fewer.`;
  }

  if (!input.age.trim() || !Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
    nextErrors.age = 'Enter a whole number between 1 and 120.';
  }

  const digitsCount = trimmedPhone.replace(/\D/g, '').length;
  if (!trimmedPhone || trimmedPhone.length < PATIENT_PHONE_MIN_LEN || digitsCount < 7) {
    nextErrors.phone = 'Enter a phone number with at least 7 digits.';
  } else if (trimmedPhone.length > PATIENT_PHONE_MAX_LEN) {
    nextErrors.phone = `Phone number must be ${PATIENT_PHONE_MAX_LEN} characters or fewer.`;
  }

  if (trimmedEmail) {
    if (trimmedEmail.length > PATIENT_EMAIL_MAX_LEN) {
      nextErrors.email = `Email must be ${PATIENT_EMAIL_MAX_LEN} characters or fewer.`;
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      nextErrors.email = 'Enter a valid email address (e.g., name@example.org).';
    }
  }

  const hasAssignedDoctorFallback = Boolean(
    input.editingPatient?.assignedDoctorId && input.editingPatient?.assignedDoctorName
  );
  if (input.doctors.length === 0 && !hasAssignedDoctorFallback) {
    nextErrors.doctorId =
      'No clinic doctors are configured. Add a clinician in Settings before saving a patient.';
  } else if (
    input.doctors.length > 0 &&
    !input.doctors.some((d) => d.id === input.doctorId) &&
    !(hasAssignedDoctorFallback && input.doctorId === input.editingPatient?.assignedDoctorId)
  ) {
    nextErrors.doctorId = 'Select an assigned clinician.';
  }

  if (!trimmedLastApt) {
    nextErrors.lastAppointment = 'Last appointment date is required.';
  } else if (trimmedLastApt.length < 4 || trimmedLastApt.length > PATIENT_DATE_MAX_LEN) {
    nextErrors.lastAppointment = `Last appointment must be between 4 and ${PATIENT_DATE_MAX_LEN} characters.`;
  }

  if (trimmedNextFollowUp && trimmedNextFollowUp.length > PATIENT_DATE_MAX_LEN) {
    nextErrors.nextFollowUp = `Next follow-up date must be ${PATIENT_DATE_MAX_LEN} characters or fewer.`;
  }

  return nextErrors;
}

export function resolveAssignedDoctorForForm(params: {
  doctorId: string;
  doctors: StaffDoctor[];
  editingPatient?: Patient | null;
}): { id: string; name: string } | null {
  const { doctorId, doctors, editingPatient } = params;
  const matched = doctors.find((d) => d.id === doctorId);
  if (matched) {
    return { id: matched.id, name: matched.name };
  }
  if (
    editingPatient &&
    editingPatient.assignedDoctorId &&
    editingPatient.assignedDoctorName &&
    (!doctorId || doctorId === editingPatient.assignedDoctorId)
  ) {
    return {
      id: editingPatient.assignedDoctorId,
      name: editingPatient.assignedDoctorName,
    };
  }
  if (doctors[0]) {
    return { id: doctors[0].id, name: doctors[0].name };
  }
  return null;
}
