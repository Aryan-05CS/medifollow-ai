import crypto from 'node:crypto';
import type {
  CheckInSubmission,
  PortalFixedQuestionFieldKey,
  PortalInvitationStatus,
  PortalPublicQuestionSnapshot,
  PortalSubmission,
  PortalSubmissionImportStatus,
} from '../src/types.ts';
import { clampStr } from '../src/utils/sanitization.ts';
import {
  asFirestoreReference,
  asFirestoreTimestamp,
  FirestoreRestError,
  type FirestoreRestClient,
} from './firestoreRest.ts';

export const DEFAULT_PORTAL_QUESTIONS: PortalPublicQuestionSnapshot[] = [
  {
    id: 'PQ-01',
    prompt: 'How have you been feeling since your last appointment?',
    fieldKey: 'feeling',
    required: true,
  },
  {
    id: 'PQ-02',
    prompt: 'Do you have any concerns you want your doctor to review?',
    fieldKey: 'concernsForDoctor',
    required: false,
  },
  {
    id: 'PQ-03',
    prompt: 'Have you completed the monitoring tasks recommended by your doctor?',
    fieldKey: 'completedCareTasks',
    required: true,
  },
  {
    id: 'PQ-04',
    prompt: 'Would you like someone from the clinic to contact you?',
    fieldKey: 'contactRequested',
    required: true,
  },
  {
    id: 'PQ-05',
    prompt: 'Is there anything else you would like your doctor to know?',
    fieldKey: 'additionalNotes',
    required: false,
  },
];

export class PortalServiceError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'PortalServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function generatePortalToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashPortalToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function isValidRawTokenFormat(token: unknown): token is string {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(token);
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function assertValidId(
  value: unknown,
  code: string,
  label: string,
  minLength = 1,
  maxLength = 128
): string {
  if (
    typeof value !== 'string' ||
    value.length < minLength ||
    value.length > maxLength ||
    !VALID_ID_REGEX.test(value)
  ) {
    throw new PortalServiceError(400, code, `Invalid ${label}.`);
  }
  return value;
}

function assertNonEmptyIdToken(idToken: unknown): string {
  if (typeof idToken !== 'string' || idToken.trim().length < 20) {
    throw new PortalServiceError(
      401,
      'UNAUTHENTICATED',
      'Valid Firebase authentication token is required.'
    );
  }
  return idToken.trim();
}

function formatReadableTimestamp(date: Date): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function parseExpirationIso(rawExpiresAt: unknown, nowMs: number): Date {
  if (typeof rawExpiresAt !== 'string' || !rawExpiresAt.trim()) {
    throw new PortalServiceError(400, 'INVALID_EXPIRATION', 'An expiration date is required.');
  }
  const trimmed = rawExpiresAt.trim();
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T23:59:59.999Z`
    : trimmed;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    throw new PortalServiceError(400, 'INVALID_EXPIRATION', 'Invalid expiration date format.');
  }
  if (parsed.getTime() <= nowMs + 60_000) {
    throw new PortalServiceError(
      400,
      'EXPIRATION_IN_PAST',
      'Invitation expiration date must be in the future.'
    );
  }
  const maxMs = nowMs + 90 * 24 * 60 * 60 * 1000;
  if (parsed.getTime() > maxMs) {
    throw new PortalServiceError(
      400,
      'EXPIRATION_TOO_FAR',
      'Invitation expiration cannot exceed 90 days.'
    );
  }
  return parsed;
}

const FIXED_PORTAL_FIELD_KEYS = new Set<PortalFixedQuestionFieldKey>([
  'feeling',
  'concernsForDoctor',
  'completedCareTasks',
  'contactRequested',
  'additionalNotes',
]);

function normalizeQuestionnaireSnapshot(rawList: unknown): PortalPublicQuestionSnapshot[] {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return DEFAULT_PORTAL_QUESTIONS;
  }

  const seenKeys = new Set<PortalFixedQuestionFieldKey>();
  const normalized: PortalPublicQuestionSnapshot[] = [];

  for (let idx = 0; idx < rawList.length && normalized.length < 5; idx += 1) {
    const q = rawList[idx];
    if (!q || typeof q !== 'object') continue;
    const rawQ = q as {
      id?: unknown;
      prompt?: unknown;
      fieldKey?: unknown;
      enabled?: unknown;
      required?: unknown;
    };
    if (rawQ.enabled === false) continue;
    if (
      typeof rawQ.fieldKey !== 'string' ||
      !FIXED_PORTAL_FIELD_KEYS.has(rawQ.fieldKey as PortalFixedQuestionFieldKey)
    ) {
      continue;
    }
    const fieldKey = rawQ.fieldKey as PortalFixedQuestionFieldKey;
    if (seenKeys.has(fieldKey)) continue;

    const prompt = clampStr(typeof rawQ.prompt === 'string' ? rawQ.prompt : '', 300);
    if (!prompt) continue;

    const id = clampStr(typeof rawQ.id === 'string' ? rawQ.id : `PQ-${idx + 1}`, 64) || `PQ-${idx + 1}`;
    seenKeys.add(fieldKey);
    normalized.push({
      id,
      prompt,
      fieldKey,
      required: Boolean(rawQ.required),
    });
  }

  return normalized.length > 0 ? normalized : DEFAULT_PORTAL_QUESTIONS;
}

function mapFirestoreRestError(err: unknown, context: 'clinician' | 'public'): never {
  if (err instanceof PortalServiceError) {
    throw err;
  }
  if (err instanceof FirestoreRestError) {
    if (err.firestoreStatus === 'UNAUTHENTICATED') {
      throw new PortalServiceError(
        401,
        'UNAUTHENTICATED',
        'Valid Firebase authentication token is required.'
      );
    }
    if (err.firestoreStatus === 'PERMISSION_DENIED') {
      if (context === 'public') {
        throw new PortalServiceError(
          410,
          'INVITATION_UNAVAILABLE',
          'This check-in link is invalid, expired, revoked, or has already been used.'
        );
      }
      throw new PortalServiceError(
        403,
        'FORBIDDEN_CLINIC_ACCESS',
        'Access denied by clinic security rules.'
      );
    }
    if (
      err.firestoreStatus === 'ALREADY_EXISTS' ||
      err.firestoreStatus === 'FAILED_PRECONDITION' ||
      err.firestoreStatus === 'ABORTED'
    ) {
      throw new PortalServiceError(
        409,
        'CONFLICT',
        'The operation conflicts with the current record state.'
      );
    }
    if (err.firestoreStatus === 'RESOURCE_EXHAUSTED') {
      throw new PortalServiceError(
        429,
        'UPSTREAM_RATE_LIMIT',
        'Service is temporarily busy. Please try again shortly.'
      );
    }
    if (err.firestoreStatus === 'DEADLINE_EXCEEDED' || err.firestoreStatus === 'UNAVAILABLE') {
      throw new PortalServiceError(
        err.httpStatus === 504 ? 504 : 503,
        'FIRESTORE_UNAVAILABLE',
        'Database service is temporarily unavailable. Please try again.'
      );
    }
    throw new PortalServiceError(502, 'FIRESTORE_REST_ERROR', 'Unable to complete database request.');
  }
  throw err;
}

async function assertActiveClinicMember(
  rest: FirestoreRestClient,
  clinicId: string,
  uid: string,
  idToken: string
): Promise<{ displayName: string; role: string }> {
  let memberDoc;
  try {
    memberDoc = await rest.getDocument<{
      uid?: unknown;
      clinicId?: unknown;
      displayName?: unknown;
      role?: unknown;
      status?: unknown;
    }>(`clinics/${clinicId}/members/${uid}`, idToken);
  } catch (err) {
    mapFirestoreRestError(err, 'clinician');
  }

  if (!memberDoc) {
    throw new PortalServiceError(
      403,
      'FORBIDDEN_CLINIC_ACCESS',
      'You are not an authorized member of this clinic.'
    );
  }

  const memberData = memberDoc.data;
  if (memberData.status !== 'active' || memberData.clinicId !== clinicId) {
    throw new PortalServiceError(
      403,
      'INACTIVE_MEMBERSHIP',
      'Your clinic membership is inactive or revoked.'
    );
  }

  return {
    displayName: clampStr(String(memberData.displayName || 'Clinic Staff'), 120) || 'Clinic Staff',
    role: String(memberData.role || 'staff'),
  };
}

export interface CreateInvitationInput {
  clinicId: string;
  patientId: string;
  appointmentId: string;
  expiresAt: string;
  uid: string;
  idToken: string;
  nowMs?: number;
}

export interface CreateInvitationOutput {
  invitationId: string;
  rawToken: string;
  portalUrl: string;
  expiresAt: string;
  patientId: string;
  appointmentId: string;
}

export async function createPortalInvitation(
  rest: FirestoreRestClient,
  input: CreateInvitationInput
): Promise<CreateInvitationOutput> {
  const nowMs = input.nowMs ?? Date.now();
  const idToken = assertNonEmptyIdToken(input.idToken);
  const clinicId = assertValidId(input.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  const patientId = assertValidId(input.patientId, 'INVALID_PATIENT_ID', 'patient ID', 1, 128);
  const appointmentId = assertValidId(
    input.appointmentId,
    'INVALID_APPOINTMENT_ID',
    'appointment ID',
    1,
    128
  );
  const uid = assertValidId(input.uid, 'INVALID_UID', 'user ID', 1, 128);

  const member = await assertActiveClinicMember(rest, clinicId, uid, idToken);
  const expiresDate = parseExpirationIso(input.expiresAt, nowMs);
  const expiresIso = expiresDate.toISOString();

  let clinicDoc;
  let patientDoc;
  let appointmentDoc;
  try {
    [clinicDoc, patientDoc, appointmentDoc] = await Promise.all([
      rest.getDocument<{ clinicName?: unknown; questionnaire?: unknown }>(
        `clinics/${clinicId}`,
        idToken
      ),
      rest.getDocument<{
        clinicId?: unknown;
        name?: unknown;
        assignedDoctorName?: unknown;
      }>(`clinics/${clinicId}/patients/${patientId}`, idToken),
      rest.getDocument<{
        clinicId?: unknown;
        patientId?: unknown;
        date?: unknown;
        time?: unknown;
        doctorName?: unknown;
      }>(`clinics/${clinicId}/appointments/${appointmentId}`, idToken),
    ]);
  } catch (err) {
    mapFirestoreRestError(err, 'clinician');
  }

  if (!clinicDoc) {
    throw new PortalServiceError(404, 'CLINIC_NOT_FOUND', 'Clinic workspace not found.');
  }
  if (!patientDoc) {
    throw new PortalServiceError(
      404,
      'PATIENT_NOT_FOUND',
      'Selected patient does not belong to this clinic.'
    );
  }
  if (!appointmentDoc) {
    throw new PortalServiceError(
      404,
      'APPOINTMENT_NOT_FOUND',
      'Selected appointment does not belong to this clinic.'
    );
  }

  const clinicData = clinicDoc.data;
  const patientData = patientDoc.data;
  const appointmentData = appointmentDoc.data;

  if (
    patientData.clinicId !== clinicId ||
    appointmentData.clinicId !== clinicId ||
    appointmentData.patientId !== patientId
  ) {
    throw new PortalServiceError(
      403,
      'APPOINTMENT_PATIENT_MISMATCH',
      'Selected appointment does not match the selected patient in your clinic.'
    );
  }

  const rawToken = generatePortalToken();
  const tokenHash = hashPortalToken(rawToken);
  const invitationId = `INV-${crypto.randomBytes(8).toString('hex')}`;
  const activityId = `ACT-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
  const nowLabel = formatReadableTimestamp(new Date(nowMs));

  const clinicName = clampStr(String(clinicData.clinicName || 'MediFollow Clinic'), 120);
  const safeClinicName = clinicName.length >= 2 ? clinicName : 'MediFollow Clinic';

  const patientNameRaw = clampStr(String(patientData.name || 'Patient'), 120);
  const patientName = patientNameRaw.length >= 2 ? patientNameRaw : 'Patient';

  const appointmentDateRaw = clampStr(String(appointmentData.date || ''), 20);
  const appointmentDate =
    appointmentDateRaw.length >= 8 ? appointmentDateRaw : new Date(nowMs).toISOString().slice(0, 10);

  const appointmentTimeRaw = clampStr(String(appointmentData.time || ''), 20);
  const appointmentTime = appointmentTimeRaw.length >= 3 ? appointmentTimeRaw : '09:00';

  const doctorNameRaw = clampStr(
    String(appointmentData.doctorName || patientData.assignedDoctorName || 'Clinic Physician'),
    120
  );
  const doctorName = doctorNameRaw.length >= 2 ? doctorNameRaw : 'Clinic Physician';

  const questionnaire = normalizeQuestionnaireSnapshot(clinicData.questionnaire);
  const expiresTimestamp = asFirestoreTimestamp(expiresDate);

  try {
    await rest.commitWrites(
      [
        {
          docPath: `portalPublicInvites/${tokenHash}`,
          fields: {
            tokenHash,
            clinicId,
            clinicName: safeClinicName,
            appointmentDate,
            doctorName,
            questionnaire,
            status: 'Created',
            expiresAt: expiresTimestamp,
          },
          serverTimestampFields: ['createdAt', 'updatedAt'],
          currentDocument: { exists: false },
        },
        {
          docPath: `clinics/${clinicId}/portalInvitations/${invitationId}`,
          fields: {
            id: invitationId,
            clinicId,
            clinicName: safeClinicName,
            patientId,
            patientName,
            appointmentId,
            appointmentDate,
            appointmentTime,
            doctorName,
            tokenHash,
            status: 'Created',
            expiresAt: expiresTimestamp,
            createdAtLabel: nowLabel,
            createdByUid: uid,
            createdByName: member.displayName,
            questionnaire,
          },
          serverTimestampFields: ['createdAt', 'updatedAt'],
          currentDocument: { exists: false },
        },
        {
          docPath: `clinics/${clinicId}/activities/${activityId}`,
          fields: {
            id: activityId,
            clinicId,
            timestamp: nowLabel,
            type: 'check-in',
            title: clampStr(`Portal invitation created for ${patientName}`, 200),
            detail: clampStr(
              `Appointment ${appointmentDate} · Expires ${expiresIso.slice(0, 10)}`,
              600
            ),
            patientId: clampStr(patientId, 64),
            createdByUid: uid,
          },
          serverTimestampFields: ['createdAt'],
          currentDocument: { exists: false },
        },
      ],
      idToken
    );
  } catch (err) {
    mapFirestoreRestError(err, 'clinician');
  }

  return {
    invitationId,
    rawToken,
    portalUrl: `/portal#token=${rawToken}`,
    expiresAt: expiresIso,
    patientId,
    appointmentId,
  };
}

export async function revokePortalInvitation(
  rest: FirestoreRestClient,
  params: {
    clinicId: string;
    invitationId: string;
    uid: string;
    idToken: string;
    nowMs?: number;
  }
): Promise<{ invitationId: string; status: 'Revoked' }> {
  const nowMs = params.nowMs ?? Date.now();
  const idToken = assertNonEmptyIdToken(params.idToken);
  const clinicId = assertValidId(params.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  const invitationId = assertValidId(
    params.invitationId,
    'INVALID_INVITATION_ID',
    'invitation ID',
    1,
    128
  );
  const uid = assertValidId(params.uid, 'INVALID_UID', 'user ID', 1, 128);

  await assertActiveClinicMember(rest, clinicId, uid, idToken);

  let invDoc;
  try {
    invDoc = await rest.getDocument<{
      clinicId?: unknown;
      status?: unknown;
      tokenHash?: unknown;
      patientId?: unknown;
    }>(`clinics/${clinicId}/portalInvitations/${invitationId}`, idToken);
  } catch (err) {
    mapFirestoreRestError(err, 'clinician');
  }

  if (!invDoc) {
    throw new PortalServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
  }

  const invData = invDoc.data;
  if (invData.clinicId !== clinicId) {
    throw new PortalServiceError(
      403,
      'CROSS_CLINIC_DENIED',
      'Invitation does not belong to your clinic.'
    );
  }
  if (invData.status === 'Submitted') {
    throw new PortalServiceError(
      409,
      'ALREADY_SUBMITTED',
      'Submitted invitations cannot be revoked.'
    );
  }
  if (invData.status === 'Revoked') {
    throw new PortalServiceError(409, 'ALREADY_REVOKED', 'Invitation is already revoked.');
  }
  if (!isValidSha256Hex(invData.tokenHash)) {
    throw new PortalServiceError(
      500,
      'INVALID_INVITATION_RECORD',
      'Invitation record is missing a valid token digest.'
    );
  }
  const tokenHash = invData.tokenHash;

  // Enforce immediate block if patient submission already exists in sealed dropbox
  let existingSubmission = null;
  try {
    existingSubmission = await rest.getDocument(
      `clinics/${clinicId}/portalSubmissions/${tokenHash}`,
      idToken
    );
  } catch (err) {
    mapFirestoreRestError(err, 'clinician');
  }

  if (existingSubmission) {
    throw new PortalServiceError(
      409,
      'ALREADY_SUBMITTED',
      'A patient submission already exists for this invitation and cannot be revoked.'
    );
  }

  const nowLabel = formatReadableTimestamp(new Date(nowMs));
  const activityId = `ACT-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;

  try {
    await rest.commitWrites(
      [
        {
          docPath: `portalPublicInvites/${tokenHash}`,
          fields: {
            status: 'Revoked',
          },
          updateMaskFieldPaths: ['status'],
          serverTimestampFields: ['updatedAt'],
          currentDocument: { exists: true },
        },
        {
          docPath: `clinics/${clinicId}/portalInvitations/${invitationId}`,
          fields: {
            status: 'Revoked',
            revokedAtLabel: nowLabel,
            revokedByUid: uid,
          },
          updateMaskFieldPaths: ['status', 'revokedAtLabel', 'revokedByUid'],
          serverTimestampFields: ['revokedAt', 'updatedAt'],
          currentDocument: invDoc.updateTime
            ? { updateTime: invDoc.updateTime }
            : { exists: true },
        },
        {
          docPath: `clinics/${clinicId}/activities/${activityId}`,
          fields: {
            id: activityId,
            clinicId,
            timestamp: nowLabel,
            type: 'check-in',
            title: clampStr(`Portal invitation revoked (${invitationId})`, 200),
            detail: 'Revoked by clinic staff prior to submission.',
            patientId: clampStr(String(invData.patientId || ''), 64),
            createdByUid: uid,
          },
          serverTimestampFields: ['createdAt'],
          currentDocument: { exists: false },
        },
      ],
      idToken
    );
  } catch (err) {
    if (err instanceof FirestoreRestError && err.firestoreStatus === 'FAILED_PRECONDITION') {
      throw new PortalServiceError(
        409,
        'INVITATION_STATE_CHANGED',
        'Invitation status changed concurrently. Please refresh and try again.'
      );
    }
    if (err instanceof FirestoreRestError && err.firestoreStatus === 'PERMISSION_DENIED') {
      // Disambiguate a concurrent patient submission winning the race vs. a real auth denial
      try {
        const raceSubmission = await rest.getDocument(
          `clinics/${clinicId}/portalSubmissions/${tokenHash}`,
          idToken
        );
        if (raceSubmission) {
          throw new PortalServiceError(
            409,
            'ALREADY_SUBMITTED',
            'A patient submission already exists for this invitation and cannot be revoked.'
          );
        }
        const latestInv = await rest.getDocument<{ status?: unknown }>(
          `clinics/${clinicId}/portalInvitations/${invitationId}`,
          idToken
        );
        if (latestInv?.data?.status === 'Submitted') {
          throw new PortalServiceError(
            409,
            'ALREADY_SUBMITTED',
            'Submitted invitations cannot be revoked.'
          );
        }
        if (latestInv?.data?.status === 'Revoked') {
          throw new PortalServiceError(409, 'ALREADY_REVOKED', 'Invitation is already revoked.');
        }
      } catch (raceCheckErr) {
        if (raceCheckErr instanceof PortalServiceError) {
          throw raceCheckErr;
        }
        // Preserve original authorization denial if follow-up read is also denied
      }
    }
    mapFirestoreRestError(err, 'clinician');
  }

  return { invitationId, status: 'Revoked' };
}

export interface PortalInvitationStatusOutput {
  invitationId: string;
  clinicId: string;
  status: PortalInvitationStatus;
  storedStatus: PortalInvitationStatus;
  hasSubmission: boolean;
  submissionImportStatus: PortalSubmissionImportStatus | null;
  expiresAt: string;
  patientId: string;
  appointmentId: string;
  appointmentDate: string;
  doctorName: string;
  createdAtLabel: string;
  submittedAtLabel?: string;
  revokedAtLabel?: string;
}

export async function getPortalInvitationStatus(
  rest: FirestoreRestClient,
  params: {
    clinicId: string;
    invitationId: string;
    uid: string;
    idToken: string;
    nowMs?: number;
  }
): Promise<PortalInvitationStatusOutput> {
  const nowMs = params.nowMs ?? Date.now();
  const idToken = assertNonEmptyIdToken(params.idToken);
  const clinicId = assertValidId(params.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  const invitationId = assertValidId(
    params.invitationId,
    'INVALID_INVITATION_ID',
    'invitation ID',
    1,
    128
  );
  const uid = assertValidId(params.uid, 'INVALID_UID', 'user ID', 1, 128);

  await assertActiveClinicMember(rest, clinicId, uid, idToken);

  let invDoc;
  try {
    invDoc = await rest.getDocument<{
      clinicId?: unknown;
      status?: unknown;
      tokenHash?: unknown;
      expiresAt?: unknown;
      patientId?: unknown;
      appointmentId?: unknown;
      appointmentDate?: unknown;
      doctorName?: unknown;
      createdAtLabel?: unknown;
      submittedAtLabel?: unknown;
      revokedAtLabel?: unknown;
    }>(`clinics/${clinicId}/portalInvitations/${invitationId}`, idToken);
  } catch (err) {
    mapFirestoreRestError(err, 'clinician');
  }

  if (!invDoc) {
    throw new PortalServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
  }

  const inv = invDoc.data;
  if (inv.clinicId !== clinicId) {
    throw new PortalServiceError(
      403,
      'CROSS_CLINIC_DENIED',
      'Invitation does not belong to your clinic.'
    );
  }

  let submissionImportStatus: PortalSubmissionImportStatus | null = null;
  let hasSubmission = false;
  if (isValidSha256Hex(inv.tokenHash)) {
    try {
      const subDoc = await rest.getDocument<{ importStatus?: unknown }>(
        `clinics/${clinicId}/portalSubmissions/${inv.tokenHash}`,
        idToken
      );
      if (subDoc) {
        hasSubmission = true;
        const st = subDoc.data.importStatus;
        submissionImportStatus =
          st === 'pending' || st === 'imported' || st === 'dismissed' ? st : 'pending';
      }
    } catch (err) {
      mapFirestoreRestError(err, 'clinician');
    }
  }

  const storedStatus: PortalInvitationStatus =
    inv.status === 'Submitted' || inv.status === 'Revoked' || inv.status === 'Expired'
      ? inv.status
      : 'Created';
  const expiresAt = String(inv.expiresAt || '');
  const expiresMs = Date.parse(expiresAt);

  let effectiveStatus: PortalInvitationStatus = storedStatus;
  if (storedStatus === 'Created') {
    if (hasSubmission) {
      effectiveStatus = 'Submitted';
    } else if (!Number.isNaN(expiresMs) && nowMs >= expiresMs) {
      effectiveStatus = 'Expired';
    }
  }

  return {
    invitationId,
    clinicId,
    status: effectiveStatus,
    storedStatus,
    hasSubmission,
    submissionImportStatus,
    expiresAt,
    patientId: String(inv.patientId || ''),
    appointmentId: String(inv.appointmentId || ''),
    appointmentDate: String(inv.appointmentDate || ''),
    doctorName: String(inv.doctorName || ''),
    createdAtLabel: String(inv.createdAtLabel || ''),
    ...(typeof inv.submittedAtLabel === 'string' ? { submittedAtLabel: inv.submittedAtLabel } : {}),
    ...(typeof inv.revokedAtLabel === 'string' ? { revokedAtLabel: inv.revokedAtLabel } : {}),
  };
}

const DEFAULT_PENDING_SUBMISSIONS_PAGE_SIZE = 100;
const MAX_PENDING_SUBMISSIONS_PAGE_SIZE = 100;

export interface PendingPortalSubmissionsPageOutput {
  submissions: PortalSubmission[];
  hasMore: boolean;
  nextCursor: string | null;
  truncated: boolean;
}

export async function listPendingPortalSubmissionsPage(
  rest: FirestoreRestClient,
  params: {
    clinicId: string;
    uid: string;
    idToken: string;
    pageSize?: number;
    cursor?: string | null;
  }
): Promise<PendingPortalSubmissionsPageOutput> {
  const idToken = assertNonEmptyIdToken(params.idToken);
  const clinicId = assertValidId(params.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  const uid = assertValidId(params.uid, 'INVALID_UID', 'user ID', 1, 128);

  let pageSize = DEFAULT_PENDING_SUBMISSIONS_PAGE_SIZE;
  if (params.pageSize !== undefined && params.pageSize !== null) {
    if (!Number.isFinite(params.pageSize) || !Number.isInteger(params.pageSize) || params.pageSize < 1) {
      throw new PortalServiceError(400, 'INVALID_LIMIT', 'Page limit must be a positive integer.');
    }
    pageSize = Math.min(params.pageSize, MAX_PENDING_SUBMISSIONS_PAGE_SIZE);
  }

  let cursorHash: string | null = null;
  if (params.cursor !== undefined && params.cursor !== null && params.cursor !== '') {
    if (!isValidSha256Hex(params.cursor)) {
      throw new PortalServiceError(400, 'INVALID_CURSOR', 'Invalid submissions pagination cursor.');
    }
    cursorHash = params.cursor;
  }

  await assertActiveClinicMember(rest, clinicId, uid, idToken);

  const cursorRef = cursorHash
    ? `projects/${rest.projectId}/databases/${rest.databaseId}/documents/clinics/${clinicId}/portalSubmissions/${cursorHash}`
    : null;

  let docs;
  try {
    docs = await rest.runQuery<Record<string, unknown>>({
      parentPath: `clinics/${clinicId}`,
      collectionId: 'portalSubmissions',
      filters: [
        { fieldPath: 'clinicId', op: 'EQUAL', value: clinicId },
        { fieldPath: 'importStatus', op: 'EQUAL', value: 'pending' },
      ],
      orderBy: [{ fieldPath: '__name__', direction: 'ASCENDING' }],
      ...(cursorRef ? { startAfter: [asFirestoreReference(cursorRef)] } : {}),
      limit: pageSize + 1,
      idToken,
    });
  } catch (err) {
    mapFirestoreRestError(err, 'clinician');
  }

  const hasMore = docs.length > pageSize;
  const pageDocs = hasMore ? docs.slice(0, pageSize) : docs;
  const lastDoc = pageDocs[pageDocs.length - 1];
  const nextCursor =
    hasMore && lastDoc && isValidSha256Hex(lastDoc.id) ? lastDoc.id : null;

  const submissions: PortalSubmission[] = [];
  for (const doc of pageDocs) {
    const data = doc.data;
    if (data.clinicId !== clinicId || data.importStatus !== 'pending') continue;
    const tokenHash = isValidSha256Hex(data.tokenHash) ? data.tokenHash : doc.id;
    if (!isValidSha256Hex(tokenHash)) continue;

    const feeling = ALLOWED_FEELINGS.has(data.feeling as CheckInSubmission['feeling'])
      ? (data.feeling as CheckInSubmission['feeling'])
      : 'Minor concerns';
    const completedCareTasks = ALLOWED_TASK_STATUSES.has(
      data.completedCareTasks as CheckInSubmission['completedCareTasks']
    )
      ? (data.completedCareTasks as CheckInSubmission['completedCareTasks'])
      : 'Partially completed';
    const contactRequested = Boolean(data.contactRequested);
    const preferredContactMethod: CheckInSubmission['preferredContactMethod'] = contactRequested
      ? data.preferredContactMethod === 'Clinic Portal Message'
        ? 'Clinic Portal Message'
        : 'Phone Call'
      : 'No Contact Needed';

    submissions.push({
      tokenHash,
      clinicId,
      feeling,
      concernsForDoctor: clampStr(String(data.concernsForDoctor || ''), 1000),
      completedCareTasks,
      contactRequested,
      preferredContactMethod,
      additionalNotes: clampStr(String(data.additionalNotes || ''), 500),
      importStatus: 'pending',
      submittedAt: String(data.submittedAt || doc.createTime || ''),
      createdAt: String(data.createdAt || doc.createTime || ''),
    });
  }

  submissions.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  return {
    submissions,
    hasMore,
    nextCursor,
    truncated: hasMore || Boolean(cursorHash),
  };
}

export async function listPendingPortalSubmissions(
  rest: FirestoreRestClient,
  params: { clinicId: string; uid: string; idToken: string }
): Promise<PortalSubmission[]> {
  const page = await listPendingPortalSubmissionsPage(rest, params);
  return page.submissions;
}

export interface PublicPortalSessionContext {
  clinicName: string;
  appointmentDate: string;
  doctorName: string;
  expiresAt: string;
  questionnaire: PortalPublicQuestionSnapshot[];
}

export async function resolvePortalSession(
  rest: FirestoreRestClient,
  rawToken: unknown,
  nowMs = Date.now()
): Promise<PublicPortalSessionContext> {
  if (!isValidRawTokenFormat(rawToken)) {
    throw new PortalServiceError(
      400,
      'INVALID_TOKEN',
      'This check-in link is invalid or malformed.'
    );
  }

  const tokenHash = hashPortalToken(rawToken);

  let publicInviteDoc;
  try {
    // Public unauthenticated lookup: no idToken passed so Firestore evaluates request.auth == null
    publicInviteDoc = await rest.getDocument<{
      tokenHash?: unknown;
      clinicId?: unknown;
      clinicName?: unknown;
      appointmentDate?: unknown;
      doctorName?: unknown;
      questionnaire?: unknown;
      status?: unknown;
      expiresAt?: unknown;
    }>(`portalPublicInvites/${tokenHash}`);
  } catch (err) {
    mapFirestoreRestError(err, 'public');
  }

  if (!publicInviteDoc) {
    throw new PortalServiceError(
      404,
      'INVALID_TOKEN',
      'This check-in link is invalid or no longer recognized.'
    );
  }

  const inv = publicInviteDoc.data;
  if (inv.status === 'Revoked') {
    throw new PortalServiceError(
      410,
      'INVITATION_REVOKED',
      'This check-in link has been revoked by your clinic. Please contact your care team for assistance.'
    );
  }

  if (inv.status === 'Submitted') {
    throw new PortalServiceError(
      409,
      'ALREADY_SUBMITTED',
      'A check-in response has already been submitted using this link.'
    );
  }

  const expiresAtStr = String(inv.expiresAt || '');
  const expiresMs = Date.parse(expiresAtStr);
  if (inv.status !== 'Created' || Number.isNaN(expiresMs) || nowMs >= expiresMs) {
    throw new PortalServiceError(
      410,
      'INVITATION_EXPIRED',
      'This check-in invitation has expired. Please contact your clinic to request a new check-in link.'
    );
  }

  return {
    clinicName: clampStr(String(inv.clinicName || 'MediFollow Clinic'), 120),
    appointmentDate: clampStr(String(inv.appointmentDate || ''), 20),
    doctorName: clampStr(String(inv.doctorName || ''), 120),
    expiresAt: expiresAtStr,
    questionnaire: normalizeQuestionnaireSnapshot(inv.questionnaire),
  };
}

export interface SubmitPortalCheckInInput {
  token: string;
  feeling: CheckInSubmission['feeling'];
  concernsForDoctor?: string;
  completedCareTasks: CheckInSubmission['completedCareTasks'];
  contactRequested: boolean;
  preferredContactMethod?: CheckInSubmission['preferredContactMethod'];
  additionalNotes?: string;
  nowMs?: number;
}

export interface SubmitPortalCheckInOutput {
  submissionStatus: 'pending';
  submittedAt: string;
  clinicName: string;
  appointmentDate: string;
  doctorName: string;
  contactRequested: boolean;
}

const ALLOWED_FEELINGS = new Set<CheckInSubmission['feeling']>([
  'Feeling well',
  'Minor concerns',
  'Needs staff check-in',
]);

const ALLOWED_TASK_STATUSES = new Set<CheckInSubmission['completedCareTasks']>([
  'Yes, all tasks',
  'Partially completed',
  'Not yet',
]);

const ALLOWED_SUBMIT_BODY_KEYS = new Set([
  'token',
  'feeling',
  'concernsForDoctor',
  'completedCareTasks',
  'contactRequested',
  'preferredContactMethod',
  'additionalNotes',
]);

export function validateAndExtractPublicSubmitPayload(rawBody: unknown): SubmitPortalCheckInInput {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new PortalServiceError(400, 'INVALID_PAYLOAD', 'Request body must be a JSON object.');
  }

  const body = rawBody as Record<string, unknown>;
  const unexpectedKeys = Object.keys(body).filter((key) => !ALLOWED_SUBMIT_BODY_KEYS.has(key));
  if (unexpectedKeys.length > 0) {
    throw new PortalServiceError(
      400,
      'UNEXPECTED_FIELDS',
      'Unexpected or unauthorized fields are not permitted in patient check-in submissions.'
    );
  }

  if (!isValidRawTokenFormat(body.token)) {
    throw new PortalServiceError(400, 'INVALID_TOKEN', 'This check-in link is invalid.');
  }

  if (
    typeof body.feeling !== 'string' ||
    !ALLOWED_FEELINGS.has(body.feeling as CheckInSubmission['feeling'])
  ) {
    throw new PortalServiceError(400, 'INVALID_ANSWER', 'Please select how you have been feeling.');
  }

  if (
    typeof body.completedCareTasks !== 'string' ||
    !ALLOWED_TASK_STATUSES.has(body.completedCareTasks as CheckInSubmission['completedCareTasks'])
  ) {
    throw new PortalServiceError(
      400,
      'INVALID_ANSWER',
      'Please select your monitoring task completion status.'
    );
  }

  if (typeof body.contactRequested !== 'boolean') {
    throw new PortalServiceError(
      400,
      'INVALID_ANSWER',
      'Please indicate whether you would like the clinic to contact you.'
    );
  }

  let preferredContactMethod: CheckInSubmission['preferredContactMethod'];
  if (!body.contactRequested) {
    if (
      body.preferredContactMethod !== undefined &&
      body.preferredContactMethod !== '' &&
      body.preferredContactMethod !== 'No Contact Needed'
    ) {
      throw new PortalServiceError(
        400,
        'INVALID_CONTACT_METHOD',
        'Contact method must be "No Contact Needed" when clinic contact is not requested.'
      );
    }
    preferredContactMethod = 'No Contact Needed';
  } else {
    if (
      body.preferredContactMethod !== 'Phone Call' &&
      body.preferredContactMethod !== 'Clinic Portal Message'
    ) {
      throw new PortalServiceError(
        400,
        'INVALID_CONTACT_METHOD',
        'Please select "Phone Call" or "Clinic Portal Message" when requesting clinic contact.'
      );
    }
    preferredContactMethod = body.preferredContactMethod;
  }

  if (body.concernsForDoctor !== undefined && typeof body.concernsForDoctor !== 'string') {
    throw new PortalServiceError(400, 'INVALID_ANSWER', 'Concerns field must be text.');
  }
  const concernsTrimmed = typeof body.concernsForDoctor === 'string' ? body.concernsForDoctor.trim() : '';
  if (concernsTrimmed.length > 1000) {
    throw new PortalServiceError(
      400,
      'TEXT_TOO_LONG',
      'Concerns text cannot exceed 1000 characters.'
    );
  }

  if (body.additionalNotes !== undefined && typeof body.additionalNotes !== 'string') {
    throw new PortalServiceError(400, 'INVALID_ANSWER', 'Additional notes field must be text.');
  }
  const notesTrimmed = typeof body.additionalNotes === 'string' ? body.additionalNotes.trim() : '';
  if (notesTrimmed.length > 500) {
    throw new PortalServiceError(
      400,
      'TEXT_TOO_LONG',
      'Additional notes cannot exceed 500 characters.'
    );
  }

  return {
    token: body.token,
    feeling: body.feeling as CheckInSubmission['feeling'],
    concernsForDoctor: concernsTrimmed,
    completedCareTasks: body.completedCareTasks as CheckInSubmission['completedCareTasks'],
    contactRequested: body.contactRequested,
    preferredContactMethod,
    additionalNotes: notesTrimmed,
  };
}

export async function submitPortalCheckIn(
  rest: FirestoreRestClient,
  rawBody: unknown,
  nowMs = Date.now()
): Promise<SubmitPortalCheckInOutput> {
  const input = validateAndExtractPublicSubmitPayload(rawBody);
  const tokenHash = hashPortalToken(input.token);

  let publicInviteDoc;
  try {
    // Public unauthenticated read; clinicId is derived strictly from this lookup
    publicInviteDoc = await rest.getDocument<{
      clinicId?: unknown;
      clinicName?: unknown;
      appointmentDate?: unknown;
      doctorName?: unknown;
      status?: unknown;
      expiresAt?: unknown;
    }>(`portalPublicInvites/${tokenHash}`);
  } catch (err) {
    mapFirestoreRestError(err, 'public');
  }

  if (!publicInviteDoc) {
    throw new PortalServiceError(
      404,
      'INVALID_TOKEN',
      'This check-in link is invalid or no longer recognized.'
    );
  }

  const inv = publicInviteDoc.data;
  if (inv.status === 'Revoked') {
    throw new PortalServiceError(
      410,
      'INVITATION_REVOKED',
      'This check-in link was revoked by the clinic.'
    );
  }
  if (inv.status === 'Submitted') {
    throw new PortalServiceError(
      409,
      'DUPLICATE_SUBMISSION',
      'This check-in has already been submitted. Duplicate submissions are not permitted.'
    );
  }

  const expiresMs = Date.parse(String(inv.expiresAt || ''));
  if (inv.status !== 'Created' || Number.isNaN(expiresMs) || nowMs >= expiresMs) {
    throw new PortalServiceError(
      410,
      'INVITATION_EXPIRED',
      'This check-in invitation has expired.'
    );
  }

  const clinicId = assertValidId(inv.clinicId, 'INVALID_CLINIC_SCOPE', 'clinic ID', 3, 64);

  try {
    // Write-once sealed dropbox commit with request.time transforms and exists: false precondition.
    await rest.commitWrites([
      {
        docPath: `clinics/${clinicId}/portalSubmissions/${tokenHash}`,
        fields: {
          tokenHash,
          clinicId,
          feeling: input.feeling,
          concernsForDoctor: input.concernsForDoctor ?? '',
          completedCareTasks: input.completedCareTasks,
          contactRequested: input.contactRequested,
          preferredContactMethod: input.preferredContactMethod ?? 'No Contact Needed',
          additionalNotes: input.additionalNotes ?? '',
          importStatus: 'pending',
        },
        serverTimestampFields: ['submittedAt', 'createdAt'],
        currentDocument: { exists: false },
      },
    ]);
  } catch (err) {
    if (err instanceof FirestoreRestError) {
      if (
        err.firestoreStatus === 'ALREADY_EXISTS' ||
        err.firestoreStatus === 'FAILED_PRECONDITION'
      ) {
        throw new PortalServiceError(
          409,
          'DUPLICATE_SUBMISSION',
          'This check-in has already been submitted. Duplicate submissions are not permitted.'
        );
      }
      if (err.firestoreStatus === 'PERMISSION_DENIED') {
        throw new PortalServiceError(
          409,
          'SUBMISSION_REJECTED',
          'This check-in submission could not be accepted because the invitation is expired, revoked, or already submitted.'
        );
      }
    }
    mapFirestoreRestError(err, 'public');
  }

  return {
    submissionStatus: 'pending',
    submittedAt: new Date(nowMs).toISOString(),
    clinicName: clampStr(String(inv.clinicName || 'MediFollow Clinic'), 120),
    appointmentDate: clampStr(String(inv.appointmentDate || ''), 20),
    doctorName: clampStr(String(inv.doctorName || ''), 120),
    contactRequested: input.contactRequested,
  };
}

interface ValidatedPortalSubmissionAnswers {
  feeling: CheckInSubmission['feeling'];
  concernsForDoctor: string;
  completedCareTasks: CheckInSubmission['completedCareTasks'];
  contactRequested: boolean;
  preferredContactMethod: CheckInSubmission['preferredContactMethod'];
  additionalNotes: string;
}

function validateStoredSubmissionAnswers(
  data: Record<string, unknown>
): ValidatedPortalSubmissionAnswers {
  if (
    typeof data.feeling !== 'string' ||
    !ALLOWED_FEELINGS.has(data.feeling as CheckInSubmission['feeling'])
  ) {
    throw new PortalServiceError(
      422,
      'INVALID_SUBMISSION_DATA',
      'Stored submission has an invalid feeling value.'
    );
  }
  if (typeof data.concernsForDoctor !== 'string' || data.concernsForDoctor.length > 1000) {
    throw new PortalServiceError(
      422,
      'INVALID_SUBMISSION_DATA',
      'Stored submission has invalid concerns text.'
    );
  }
  if (
    typeof data.completedCareTasks !== 'string' ||
    !ALLOWED_TASK_STATUSES.has(data.completedCareTasks as CheckInSubmission['completedCareTasks'])
  ) {
    throw new PortalServiceError(
      422,
      'INVALID_SUBMISSION_DATA',
      'Stored submission has an invalid care task completion status.'
    );
  }
  if (typeof data.contactRequested !== 'boolean') {
    throw new PortalServiceError(
      422,
      'INVALID_SUBMISSION_DATA',
      'Stored submission has an invalid contact preference flag.'
    );
  }
  const preferredContactMethod = data.preferredContactMethod;
  if (!data.contactRequested) {
    if (preferredContactMethod !== 'No Contact Needed') {
      throw new PortalServiceError(
        422,
        'INVALID_SUBMISSION_DATA',
        'Stored submission has an inconsistent contact method.'
      );
    }
  } else if (
    preferredContactMethod !== 'Phone Call' &&
    preferredContactMethod !== 'Clinic Portal Message'
  ) {
    throw new PortalServiceError(
      422,
      'INVALID_SUBMISSION_DATA',
      'Stored submission has an invalid contact method.'
    );
  }
  if (typeof data.additionalNotes !== 'string' || data.additionalNotes.length > 500) {
    throw new PortalServiceError(
      422,
      'INVALID_SUBMISSION_DATA',
      'Stored submission has invalid additional notes.'
    );
  }

  return {
    feeling: data.feeling as CheckInSubmission['feeling'],
    concernsForDoctor: data.concernsForDoctor,
    completedCareTasks: data.completedCareTasks as CheckInSubmission['completedCareTasks'],
    contactRequested: data.contactRequested,
    preferredContactMethod,
    additionalNotes: data.additionalNotes,
  };
}

function resolveSubmissionTimestampLabel(
  rawSubmittedAt: unknown,
  fallbackTime: unknown,
  nowMs: number
): string {
  for (const candidate of [rawSubmittedAt, fallbackTime]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      const parsed = new Date(candidate);
      if (!Number.isNaN(parsed.getTime())) {
        return formatReadableTimestamp(parsed);
      }
    }
  }
  return formatReadableTimestamp(new Date(nowMs));
}

export interface ImportPortalSubmissionInput {
  clinicId: string;
  tokenHash: string;
  uid: string;
  idToken: string;
  nowMs?: number;
}

export interface ImportPortalSubmissionOutput {
  tokenHash: string;
  clinicId: string;
  importStatus: 'imported';
  checkInId: string;
  invitationId: string;
  patientId: string;
  appointmentId: string;
  importedAt: string;
}

export async function importPortalSubmission(
  rest: FirestoreRestClient,
  input: ImportPortalSubmissionInput
): Promise<ImportPortalSubmissionOutput> {
  const nowMs = input.nowMs ?? Date.now();
  const idToken = assertNonEmptyIdToken(input.idToken);
  const clinicId = assertValidId(input.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  if (!isValidSha256Hex(input.tokenHash)) {
    throw new PortalServiceError(400, 'INVALID_TOKEN_HASH', 'Invalid submission token hash.');
  }
  const tokenHash = input.tokenHash;
  const uid = assertValidId(input.uid, 'INVALID_UID', 'user ID', 1, 128);

  await assertActiveClinicMember(rest, clinicId, uid, idToken);

  let subDoc;
  let invDocs;
  try {
    [subDoc, invDocs] = await Promise.all([
      rest.getDocument<Record<string, unknown>>(
        `clinics/${clinicId}/portalSubmissions/${tokenHash}`,
        idToken
      ),
      rest.runQuery<Record<string, unknown>>({
        parentPath: `clinics/${clinicId}`,
        collectionId: 'portalInvitations',
        filters: [
          { fieldPath: 'clinicId', op: 'EQUAL', value: clinicId },
          { fieldPath: 'tokenHash', op: 'EQUAL', value: tokenHash },
        ],
        limit: 2,
        idToken,
      }),
    ]);
  } catch (err) {
    mapFirestoreRestError(err, 'clinician');
  }

  if (!subDoc) {
    throw new PortalServiceError(
      404,
      'SUBMISSION_NOT_FOUND',
      'Patient portal submission not found.'
    );
  }

  const subData = subDoc.data;
  if (subData.clinicId !== clinicId) {
    throw new PortalServiceError(
      403,
      'CROSS_CLINIC_DENIED',
      'Submission does not belong to your clinic.'
    );
  }

  if (subData.importStatus === 'imported') {
    throw new PortalServiceError(
      409,
      'ALREADY_IMPORTED',
      'This patient portal submission has already been imported.'
    );
  }
  if (subData.importStatus === 'dismissed') {
    throw new PortalServiceError(
      409,
      'ALREADY_DISMISSED',
      'This patient portal submission has already been dismissed and cannot be imported.'
    );
  }
  if (subData.importStatus !== 'pending') {
    throw new PortalServiceError(
      409,
      'INVALID_SUBMISSION_STATE',
      'This patient portal submission is not in a pending state.'
    );
  }

  const answers = validateStoredSubmissionAnswers(subData);

  if (!invDocs || invDocs.length === 0) {
    throw new PortalServiceError(
      404,
      'INVITATION_NOT_FOUND',
      'No matching clinic portal invitation was found for this submission.'
    );
  }
  if (invDocs.length > 1) {
    throw new PortalServiceError(
      409,
      'AMBIGUOUS_INVITATION',
      'Multiple portal invitations match this submission token.'
    );
  }

  const invDoc = invDocs[0];
  const invData = invDoc.data;
  const invitationId = assertValidId(
    invDoc.id || invData.id,
    'INVALID_INVITATION_ID',
    'invitation ID',
    1,
    64
  );

  if (invData.clinicId !== clinicId) {
    throw new PortalServiceError(
      403,
      'CROSS_CLINIC_DENIED',
      'Invitation does not belong to your clinic.'
    );
  }
  if (invData.tokenHash !== tokenHash) {
    throw new PortalServiceError(
      403,
      'INVITATION_TOKEN_MISMATCH',
      'Invitation token digest does not match the submission.'
    );
  }
  if (invData.status === 'Submitted') {
    throw new PortalServiceError(
      409,
      'ALREADY_IMPORTED',
      'The linked invitation has already been marked as submitted.'
    );
  }
  if (invData.status === 'Revoked') {
    throw new PortalServiceError(
      409,
      'INVITATION_REVOKED',
      'The linked invitation was revoked and cannot be imported.'
    );
  }
  if (invData.status !== 'Created') {
    throw new PortalServiceError(
      409,
      'INVITATION_STATE_CHANGED',
      'The linked invitation is not in an active Created state.'
    );
  }

  const patientId = assertValidId(
    invData.patientId,
    'INVALID_PATIENT_ID',
    'patient ID',
    1,
    128
  );
  const appointmentId = assertValidId(
    invData.appointmentId,
    'INVALID_APPOINTMENT_ID',
    'appointment ID',
    1,
    64
  );

  let patientDoc;
  let appointmentDoc;
  try {
    [patientDoc, appointmentDoc] = await Promise.all([
      rest.getDocument<{
        clinicId?: unknown;
        name?: unknown;
        lastAppointment?: unknown;
        assignedDoctorName?: unknown;
      }>(`clinics/${clinicId}/patients/${patientId}`, idToken),
      rest.getDocument<{
        clinicId?: unknown;
        patientId?: unknown;
        date?: unknown;
        doctorName?: unknown;
      }>(`clinics/${clinicId}/appointments/${appointmentId}`, idToken),
    ]);
  } catch (err) {
    mapFirestoreRestError(err, 'clinician');
  }

  if (!patientDoc) {
    throw new PortalServiceError(
      404,
      'PATIENT_NOT_FOUND',
      'Linked patient record not found in this clinic.'
    );
  }
  if (!appointmentDoc) {
    throw new PortalServiceError(
      404,
      'APPOINTMENT_NOT_FOUND',
      'Linked appointment record not found in this clinic.'
    );
  }

  const patientData = patientDoc.data;
  const appointmentData = appointmentDoc.data;

  if (patientData.clinicId !== clinicId || appointmentData.clinicId !== clinicId) {
    throw new PortalServiceError(
      403,
      'CROSS_CLINIC_DENIED',
      'Linked patient or appointment does not belong to your clinic.'
    );
  }
  if (appointmentData.patientId !== patientId) {
    throw new PortalServiceError(
      403,
      'APPOINTMENT_PATIENT_MISMATCH',
      'Linked appointment does not match the invitation patient.'
    );
  }

  const checkInId = `CHK-${crypto.randomBytes(8).toString('hex')}`;
  const submittedAtLabel = resolveSubmissionTimestampLabel(
    subData.submittedAt,
    subDoc.createTime,
    nowMs
  );

  const rawPatientName = clampStr(String(patientData.name || invData.patientName || 'Patient'), 120);
  const patientName = rawPatientName.length >= 2 ? rawPatientName : 'Patient';

  const lastScheduledVisit = clampStr(
    String(
      patientData.lastAppointment ||
        appointmentData.date ||
        invData.appointmentDate ||
        new Date(nowMs).toISOString().slice(0, 10)
    ),
    20
  );

  const appointmentDate = clampStr(
    String(appointmentData.date || invData.appointmentDate || ''),
    20
  );

  const rawDoctorName = clampStr(
    String(
      appointmentData.doctorName ||
        invData.doctorName ||
        patientData.assignedDoctorName ||
        'Clinic Physician'
    ),
    120
  );
  const doctorName = rawDoctorName.length >= 2 ? rawDoctorName : 'Clinic Physician';

  const activityId = `ACT-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
  const newPatientStatus = answers.contactRequested ? 'Contact Requested' : 'Awaiting Clinic Review';

  try {
    // Atomic 6-document import batch matching firestore.rules cross-document invariants
    await rest.commitWrites(
      [
        {
          docPath: `clinics/${clinicId}/checkIns/${checkInId}`,
          fields: {
            id: checkInId,
            clinicId,
            patientId,
            patientName,
            submittedAt: submittedAtLabel,
            feeling: answers.feeling,
            concernsForDoctor: answers.concernsForDoctor,
            completedCareTasks: answers.completedCareTasks,
            contactRequested: answers.contactRequested,
            preferredContactMethod: answers.preferredContactMethod,
            lastScheduledVisit,
            customAnswers: {},
            reviewStatus: 'Awaiting Clinic Review',
            source: 'patient-portal',
            invitationId,
            appointmentId,
            appointmentDate,
            doctorName,
            additionalNotes: answers.additionalNotes,
            createdByUid: uid,
          },
          serverTimestampFields: ['createdAt', 'updatedAt'],
          currentDocument: { exists: false },
        },
        {
          docPath: `clinics/${clinicId}/portalInvitations/${invitationId}`,
          fields: {
            status: 'Submitted',
            submittedAtLabel,
            submissionId: checkInId,
          },
          updateMaskFieldPaths: ['status', 'submittedAtLabel', 'submissionId'],
          serverTimestampFields: ['updatedAt'],
          currentDocument: invDoc.updateTime
            ? { updateTime: invDoc.updateTime }
            : { exists: true },
        },
        {
          docPath: `portalPublicInvites/${tokenHash}`,
          fields: {
            status: 'Submitted',
          },
          updateMaskFieldPaths: ['status'],
          serverTimestampFields: ['updatedAt'],
          currentDocument: { exists: true },
        },
        {
          docPath: `clinics/${clinicId}/portalSubmissions/${tokenHash}`,
          fields: {
            importStatus: 'imported',
            importedByUid: uid,
            importedCheckInId: checkInId,
          },
          updateMaskFieldPaths: ['importStatus', 'importedByUid', 'importedCheckInId'],
          serverTimestampFields: ['importedAt'],
          currentDocument: subDoc.updateTime
            ? { updateTime: subDoc.updateTime }
            : { exists: true },
        },
        {
          docPath: `clinics/${clinicId}/patients/${patientId}`,
          fields: {
            status: newPatientStatus,
            updatedByUid: uid,
          },
          updateMaskFieldPaths: ['status', 'updatedByUid', 'updatedAt'],
          serverTimestampFields: ['updatedAt'],
          currentDocument: patientDoc.updateTime
            ? { updateTime: patientDoc.updateTime }
            : { exists: true },
        },
        {
          docPath: `clinics/${clinicId}/activities/${activityId}`,
          fields: {
            id: activityId,
            clinicId,
            timestamp: submittedAtLabel,
            type: 'check-in',
            title: clampStr(`Imported portal check-in for ${patientName}`, 200),
            detail: clampStr(`Check-In ${checkInId} · Feeling: ${answers.feeling} · Tasks: ${answers.completedCareTasks}`, 600),
            patientId: clampStr(patientId, 64),
            createdByUid: uid,
          },
          serverTimestampFields: ['createdAt'],
          currentDocument: { exists: false },
        },
      ],
      idToken
    );
  } catch (err) {
    if (
      err instanceof FirestoreRestError &&
      (err.firestoreStatus === 'FAILED_PRECONDITION' ||
        err.firestoreStatus === 'ABORTED' ||
        err.firestoreStatus === 'ALREADY_EXISTS')
    ) {
      throw new PortalServiceError(
        409,
        'SUBMISSION_STATE_CHANGED',
        'Submission or invitation state changed concurrently. Please refresh and try again.'
      );
    }
    if (err instanceof FirestoreRestError && err.firestoreStatus === 'PERMISSION_DENIED') {
      // Disambiguate a concurrent import/dismiss winning the race vs. a real auth denial
      try {
        const latestSub = await rest.getDocument<{ importStatus?: unknown }>(
          `clinics/${clinicId}/portalSubmissions/${tokenHash}`,
          idToken
        );
        if (latestSub?.data?.importStatus === 'imported') {
          throw new PortalServiceError(
            409,
            'ALREADY_IMPORTED',
            'This patient portal submission has already been imported.'
          );
        }
        if (latestSub?.data?.importStatus === 'dismissed') {
          throw new PortalServiceError(
            409,
            'ALREADY_DISMISSED',
            'This patient portal submission has already been dismissed.'
          );
        }
        const latestInv = await rest.getDocument<{ status?: unknown }>(
          `clinics/${clinicId}/portalInvitations/${invitationId}`,
          idToken
        );
        if (latestInv?.data?.status === 'Submitted') {
          throw new PortalServiceError(
            409,
            'ALREADY_IMPORTED',
            'The linked invitation has already been marked as submitted.'
          );
        }
        if (latestInv?.data?.status === 'Revoked') {
          throw new PortalServiceError(
            409,
            'INVITATION_REVOKED',
            'The linked invitation was revoked and cannot be imported.'
          );
        }
      } catch (raceCheckErr) {
        if (raceCheckErr instanceof PortalServiceError) {
          throw raceCheckErr;
        }
      }
    }
    mapFirestoreRestError(err, 'clinician');
  }

  return {
    tokenHash,
    clinicId,
    importStatus: 'imported',
    checkInId,
    invitationId,
    patientId,
    appointmentId,
    importedAt: new Date(nowMs).toISOString(),
  };
}

export interface DismissPortalSubmissionInput {
  clinicId: string;
  tokenHash: string;
  uid: string;
  idToken: string;
  nowMs?: number;
}

export interface DismissPortalSubmissionOutput {
  tokenHash: string;
  clinicId: string;
  importStatus: 'dismissed';
  importedByUid: string;
  importedAt: string;
}

export async function dismissPortalSubmission(
  rest: FirestoreRestClient,
  input: DismissPortalSubmissionInput
): Promise<DismissPortalSubmissionOutput> {
  const nowMs = input.nowMs ?? Date.now();
  const idToken = assertNonEmptyIdToken(input.idToken);
  const clinicId = assertValidId(input.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  if (!isValidSha256Hex(input.tokenHash)) {
    throw new PortalServiceError(400, 'INVALID_TOKEN_HASH', 'Invalid submission token hash.');
  }
  const tokenHash = input.tokenHash;
  const uid = assertValidId(input.uid, 'INVALID_UID', 'user ID', 1, 128);

  await assertActiveClinicMember(rest, clinicId, uid, idToken);

  let subDoc;
  try {
    subDoc = await rest.getDocument<Record<string, unknown>>(
      `clinics/${clinicId}/portalSubmissions/${tokenHash}`,
      idToken
    );
  } catch (err) {
    mapFirestoreRestError(err, 'clinician');
  }

  if (!subDoc) {
    throw new PortalServiceError(
      404,
      'SUBMISSION_NOT_FOUND',
      'Patient portal submission not found.'
    );
  }

  const subData = subDoc.data;
  if (subData.clinicId !== clinicId) {
    throw new PortalServiceError(
      403,
      'CROSS_CLINIC_DENIED',
      'Submission does not belong to your clinic.'
    );
  }
  if (subData.importStatus === 'imported') {
    throw new PortalServiceError(
      409,
      'ALREADY_IMPORTED',
      'This patient portal submission has already been imported and cannot be dismissed.'
    );
  }
  if (subData.importStatus === 'dismissed') {
    throw new PortalServiceError(
      409,
      'ALREADY_DISMISSED',
      'This patient portal submission has already been dismissed.'
    );
  }
  if (subData.importStatus !== 'pending') {
    throw new PortalServiceError(
      409,
      'INVALID_SUBMISSION_STATE',
      'This patient portal submission is not in a pending state.'
    );
  }

  try {
    await rest.commitWrites(
      [
        {
          docPath: `clinics/${clinicId}/portalSubmissions/${tokenHash}`,
          fields: {
            importStatus: 'dismissed',
            importedByUid: uid,
          },
          updateMaskFieldPaths: ['importStatus', 'importedByUid'],
          serverTimestampFields: ['importedAt'],
          currentDocument: subDoc.updateTime
            ? { updateTime: subDoc.updateTime }
            : { exists: true },
        },
      ],
      idToken
    );
  } catch (err) {
    if (
      err instanceof FirestoreRestError &&
      (err.firestoreStatus === 'FAILED_PRECONDITION' ||
        err.firestoreStatus === 'ABORTED' ||
        err.firestoreStatus === 'ALREADY_EXISTS')
    ) {
      throw new PortalServiceError(
        409,
        'SUBMISSION_STATE_CHANGED',
        'Submission state changed concurrently. Please refresh and try again.'
      );
    }
    if (err instanceof FirestoreRestError && err.firestoreStatus === 'PERMISSION_DENIED') {
      try {
        const latestSub = await rest.getDocument<{ importStatus?: unknown }>(
          `clinics/${clinicId}/portalSubmissions/${tokenHash}`,
          idToken
        );
        if (latestSub?.data?.importStatus === 'imported') {
          throw new PortalServiceError(
            409,
            'ALREADY_IMPORTED',
            'This patient portal submission has already been imported and cannot be dismissed.'
          );
        }
        if (latestSub?.data?.importStatus === 'dismissed') {
          throw new PortalServiceError(
            409,
            'ALREADY_DISMISSED',
            'This patient portal submission has already been dismissed.'
          );
        }
      } catch (raceCheckErr) {
        if (raceCheckErr instanceof PortalServiceError) {
          throw raceCheckErr;
        }
      }
    }
    mapFirestoreRestError(err, 'clinician');
  }

  return {
    tokenHash,
    clinicId,
    importStatus: 'dismissed',
    importedByUid: uid,
    importedAt: new Date(nowMs).toISOString(),
  };
}
