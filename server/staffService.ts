import crypto from 'node:crypto';
import type {
  ClinicMember,
  ClinicMemberStatus,
  StaffInvitationStatus,
  StaffRole,
} from '../src/types.ts';
import { clampStr } from '../src/utils/sanitization.ts';
import {
  asFirestoreReference,
  asFirestoreTimestamp,
  FirestoreRestError,
  type DecodedFirestoreDocument,
  type FirestoreRestClient,
  type FirestoreRunQueryFilter,
} from './firestoreRest.ts';
import {
  PortalServiceError,
  generatePortalToken,
  hashPortalToken,
  isValidRawTokenFormat,
  isValidSha256Hex,
} from './portalService.ts';

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_STAFF_ROLES = new Set<StaffRole>(['clinician', 'staff']);
const DEFAULT_TEAM_PAGE_SIZE = 100;
const MAX_TEAM_PAGE_SIZE = 100;
const MAX_DUPLICATE_SCAN_PAGES = 10;

function buildClinicSubdocRef(
  rest: FirestoreRestClient,
  clinicId: string,
  subcollection: 'members' | 'staffInvitations',
  docId: string
): string {
  return `projects/${rest.projectId}/databases/${rest.databaseId}/documents/clinics/${clinicId}/${subcollection}/${docId}`;
}

function clampTeamPageLimit(rawLimit: unknown): number {
  if (rawLimit === undefined || rawLimit === null || rawLimit === '') {
    return DEFAULT_TEAM_PAGE_SIZE;
  }
  const parsed = typeof rawLimit === 'number' ? rawLimit : Number(rawLimit);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    throw new PortalServiceError(400, 'INVALID_LIMIT', 'Page limit must be a positive integer.');
  }
  return Math.min(parsed, MAX_TEAM_PAGE_SIZE);
}

function parseTeamCursor(rawCursor: unknown, label: string): string | null {
  if (rawCursor === undefined || rawCursor === null || rawCursor === '') {
    return null;
  }
  if (typeof rawCursor !== 'string' || !VALID_ID_REGEX.test(rawCursor)) {
    throw new PortalServiceError(400, 'INVALID_CURSOR', `Invalid ${label} pagination cursor.`);
  }
  return rawCursor;
}

async function scanSubcollectionAll<T = Record<string, unknown>>(params: {
  rest: FirestoreRestClient;
  clinicId: string;
  collectionId: 'members' | 'staffInvitations';
  filters: FirestoreRunQueryFilter[];
  idToken: string;
  pageSize?: number;
  maxPages?: number;
}): Promise<Array<DecodedFirestoreDocument<T>>> {
  const pageSize = params.pageSize ?? DEFAULT_TEAM_PAGE_SIZE;
  const maxPages = params.maxPages ?? MAX_DUPLICATE_SCAN_PAGES;
  const results: Array<DecodedFirestoreDocument<T>> = [];
  let lastCursorId: string | null = null;

  for (let page = 0; page < maxPages; page += 1) {
    const startAfterCursor = lastCursorId
      ? [asFirestoreReference(buildClinicSubdocRef(params.rest, params.clinicId, params.collectionId, lastCursorId))]
      : undefined;
    const docs: Array<DecodedFirestoreDocument<T>> = await params.rest.runQuery<T>({
      parentPath: `clinics/${params.clinicId}`,
      collectionId: params.collectionId,
      filters: params.filters,
      orderBy: [{ fieldPath: '__name__', direction: 'ASCENDING' }],
      ...(startAfterCursor ? { startAfter: startAfterCursor } : {}),
      limit: pageSize + 1,
      idToken: params.idToken,
    });

    const hasMore: boolean = docs.length > pageSize;
    const slice: Array<DecodedFirestoreDocument<T>> = hasMore ? docs.slice(0, pageSize) : docs;
    results.push(...slice);

    if (!hasMore) {
      return results;
    }

    const lastDoc: DecodedFirestoreDocument<T> | undefined = slice[slice.length - 1];
    if (!lastDoc || !VALID_ID_REGEX.test(lastDoc.id) || lastDoc.id === lastCursorId) {
      throw new PortalServiceError(
        503,
        'SCAN_LIMIT_EXCEEDED',
        `Unable to complete duplicate verification across ${params.collectionId}. Please try again.`
      );
    }
    lastCursorId = lastDoc.id;
  }

  throw new PortalServiceError(
    503,
    'SCAN_LIMIT_EXCEEDED',
    `Too many ${params.collectionId} records to safely verify uniqueness right now.`
  );
}

export function normalizeEmailAddress(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function assertValidEmail(raw: unknown, code = 'INVALID_EMAIL', label = 'email address'): string {
  const email = normalizeEmailAddress(raw);
  if (email.length < 3 || email.length > 160 || !EMAIL_REGEX.test(email)) {
    throw new PortalServiceError(400, code, `Please enter a valid ${label}.`);
  }
  return email;
}

function assertValidStaffRole(raw: unknown): StaffRole {
  if (typeof raw !== 'string' || !ALLOWED_STAFF_ROLES.has(raw as StaffRole)) {
    throw new PortalServiceError(400, 'INVALID_ROLE', 'Role must be either clinician or staff.');
  }
  return raw as StaffRole;
}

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

function parseStaffExpirationIso(rawExpiresAt: unknown, nowMs: number): Date {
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

function mapStaffFirestoreError(
  err: unknown,
  context: 'clinician' | 'invitee' = 'clinician'
): never {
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
      if (context === 'invitee') {
        throw new PortalServiceError(
          403,
          'INVITATION_UNAVAILABLE',
          'This staff invitation is invalid, expired, revoked, already accepted, or issued for a different verified email address.'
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
    if (err.firestoreStatus === 'NOT_FOUND') {
      throw new PortalServiceError(404, 'NOT_FOUND', 'Requested clinic record was not found.');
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
): Promise<{ displayName: string; role: StaffRole; email: string }> {
  let memberDoc;
  try {
    memberDoc = await rest.getDocument<{
      uid?: unknown;
      clinicId?: unknown;
      email?: unknown;
      displayName?: unknown;
      role?: unknown;
      status?: unknown;
    }>(`clinics/${clinicId}/members/${uid}`, idToken);
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  if (!memberDoc) {
    throw new PortalServiceError(
      403,
      'FORBIDDEN_CLINIC_ACCESS',
      'You are not an authorized member of this clinic.'
    );
  }

  const data = memberDoc.data;
  if (data.status !== 'active' || data.clinicId !== clinicId) {
    throw new PortalServiceError(
      403,
      'INACTIVE_MEMBERSHIP',
      'Your clinic membership is inactive or revoked.'
    );
  }

  return {
    displayName: clampStr(String(data.displayName || 'Clinic Staff'), 120) || 'Clinic Staff',
    role: data.role === 'clinician' ? 'clinician' : 'staff',
    email: normalizeEmailAddress(data.email),
  };
}

async function assertClinicOwner(
  rest: FirestoreRestClient,
  clinicId: string,
  uid: string,
  idToken: string
): Promise<{ clinicName: string; ownerUid: string; ownerDisplayName: string }> {
  const member = await assertActiveClinicMember(rest, clinicId, uid, idToken);

  let clinicDoc;
  try {
    clinicDoc = await rest.getDocument<{
      clinicId?: unknown;
      clinicName?: unknown;
      ownerUid?: unknown;
    }>(`clinics/${clinicId}`, idToken);
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  if (!clinicDoc) {
    throw new PortalServiceError(404, 'CLINIC_NOT_FOUND', 'Clinic workspace not found.');
  }

  const ownerUid = String(clinicDoc.data.ownerUid || '');
  if (!ownerUid || ownerUid !== uid) {
    throw new PortalServiceError(
      403,
      'OWNER_ONLY',
      'Only the clinic owner can manage team invitations, roles, and member access.'
    );
  }

  const rawName = clampStr(String(clinicDoc.data.clinicName || 'MediFollow Clinic'), 120);
  return {
    clinicName: rawName.length >= 2 ? rawName : 'MediFollow Clinic',
    ownerUid,
    ownerDisplayName: member.displayName,
  };
}

export interface CreateStaffInvitationInput {
  clinicId: string;
  invitedEmail: string;
  role: StaffRole;
  expiresAt: string;
  uid: string;
  idToken: string;
  nowMs?: number;
}

export interface CreateStaffInvitationOutput {
  invitationId: string;
  rawToken: string;
  joinUrl: string;
  invitedEmail: string;
  role: StaffRole;
  status: 'Pending';
  expiresAt: string;
}

export async function createStaffInvitation(
  rest: FirestoreRestClient,
  input: CreateStaffInvitationInput
): Promise<CreateStaffInvitationOutput> {
  const nowMs = input.nowMs ?? Date.now();
  const idToken = assertNonEmptyIdToken(input.idToken);
  const clinicId = assertValidId(input.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  const uid = assertValidId(input.uid, 'INVALID_UID', 'user ID', 1, 128);
  const invitedEmail = assertValidEmail(input.invitedEmail, 'INVALID_EMAIL', 'staff email address');
  const role = assertValidStaffRole(input.role);
  const expiresDate = parseStaffExpirationIso(input.expiresAt, nowMs);
  const expiresIso = expiresDate.toISOString();

  const ownerCtx = await assertClinicOwner(rest, clinicId, uid, idToken);

  let memberDocs;
  let pendingInvDocs;
  try {
    [memberDocs, pendingInvDocs] = await Promise.all([
      scanSubcollectionAll<Record<string, unknown>>({
        rest,
        clinicId,
        collectionId: 'members',
        filters: [{ fieldPath: 'clinicId', op: 'EQUAL', value: clinicId }],
        idToken,
      }),
      scanSubcollectionAll<Record<string, unknown>>({
        rest,
        clinicId,
        collectionId: 'staffInvitations',
        filters: [
          { fieldPath: 'clinicId', op: 'EQUAL', value: clinicId },
          { fieldPath: 'status', op: 'EQUAL', value: 'Pending' },
        ],
        idToken,
      }),
    ]);
  } catch (err) {
    if (err instanceof PortalServiceError) throw err;
    mapStaffFirestoreError(err, 'clinician');
  }

  for (const m of memberDocs) {
    if (normalizeEmailAddress(m.data.email) === invitedEmail) {
      if (m.data.status === 'active') {
        throw new PortalServiceError(
          409,
          'ALREADY_TEAM_MEMBER',
          'This email address already belongs to an active member of your clinic.'
        );
      }
      throw new PortalServiceError(
        409,
        'REVOKED_MEMBER_EXISTS',
        'A revoked team member record exists for this email. Reactivate their access from the Team list.'
      );
    }
  }

  for (const inv of pendingInvDocs) {
    const existingEmail = normalizeEmailAddress(inv.data.invitedEmail);
    const existingExpiresMs = Date.parse(String(inv.data.expiresAt || ''));
    if (
      existingEmail === invitedEmail &&
      inv.data.status === 'Pending' &&
      (Number.isNaN(existingExpiresMs) || existingExpiresMs > nowMs)
    ) {
      throw new PortalServiceError(
        409,
        'PENDING_INVITATION_EXISTS',
        'An active pending invitation already exists for this email address.'
      );
    }
  }

  const rawToken = generatePortalToken();
  const tokenHash = hashPortalToken(rawToken);
  const invitationId = `SINV-${crypto.randomBytes(8).toString('hex')}`;
  const activityId = `ACT-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
  const nowLabel = formatReadableTimestamp(new Date(nowMs));
  const expiresTimestamp = asFirestoreTimestamp(expiresDate);

  try {
    await rest.commitWrites(
      [
        {
          docPath: `staffPublicInvites/${tokenHash}`,
          fields: {
            tokenHash,
            invitationId,
            clinicId,
            clinicName: ownerCtx.clinicName,
            invitedEmail,
            role,
            invitedByUid: uid,
            status: 'Pending',
            expiresAt: expiresTimestamp,
          },
          serverTimestampFields: ['createdAt', 'updatedAt'],
          currentDocument: { exists: false },
        },
        {
          docPath: `clinics/${clinicId}/staffInvitations/${invitationId}`,
          fields: {
            id: invitationId,
            clinicId,
            clinicName: ownerCtx.clinicName,
            invitedEmail,
            role,
            tokenHash,
            status: 'Pending',
            expiresAt: expiresTimestamp,
            createdAtLabel: nowLabel,
            invitedByUid: uid,
            invitedByName: ownerCtx.ownerDisplayName,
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
            type: 'note',
            title: 'Staff invitation created',
            detail: clampStr(
              `Invited ${invitedEmail} as ${role} · Expires ${expiresIso.slice(0, 10)}`,
              600
            ),
            createdByUid: uid,
          },
          serverTimestampFields: ['createdAt'],
          currentDocument: { exists: false },
        },
      ],
      idToken
    );
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  return {
    invitationId,
    rawToken,
    joinUrl: `/join#token=${rawToken}`,
    invitedEmail,
    role,
    status: 'Pending',
    expiresAt: expiresIso,
  };
}

export interface TeamInvitationSummary {
  id: string;
  clinicId: string;
  clinicName: string;
  invitedEmail: string;
  role: StaffRole;
  status: StaffInvitationStatus;
  storedStatus: 'Pending' | 'Accepted' | 'Revoked';
  expiresAt: string;
  createdAtLabel: string;
  invitedByUid: string;
  invitedByName: string;
  acceptedAtLabel?: string;
  revokedAtLabel?: string;
}

export interface TeamOverviewOutput {
  clinicId: string;
  clinicName: string;
  ownerUid: string;
  isClinicOwner: boolean;
  members: ClinicMember[];
  invitations: TeamInvitationSummary[];
  membersHasMore: boolean;
  membersNextCursor: string | null;
  membersTruncated: boolean;
  invitationsHasMore: boolean;
  invitationsNextCursor: string | null;
  invitationsTruncated: boolean;
}

export async function listTeamOverview(
  rest: FirestoreRestClient,
  params: {
    clinicId: string;
    uid: string;
    idToken: string;
    nowMs?: number;
    membersLimit?: number;
    membersCursor?: string | null;
    invitationsLimit?: number;
    invitationsCursor?: string | null;
  }
): Promise<TeamOverviewOutput> {
  const nowMs = params.nowMs ?? Date.now();
  const idToken = assertNonEmptyIdToken(params.idToken);
  const clinicId = assertValidId(params.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  const uid = assertValidId(params.uid, 'INVALID_UID', 'user ID', 1, 128);
  const membersLimit = clampTeamPageLimit(params.membersLimit);
  const membersCursorId = parseTeamCursor(params.membersCursor, 'members');
  const invitationsLimit = clampTeamPageLimit(params.invitationsLimit);
  const invitationsCursorId = parseTeamCursor(params.invitationsCursor, 'invitations');

  await assertActiveClinicMember(rest, clinicId, uid, idToken);

  let clinicDoc;
  let memberDocs;
  try {
    [clinicDoc, memberDocs] = await Promise.all([
      rest.getDocument<{ clinicName?: unknown; ownerUid?: unknown }>(
        `clinics/${clinicId}`,
        idToken
      ),
      rest.runQuery<Record<string, unknown>>({
        parentPath: `clinics/${clinicId}`,
        collectionId: 'members',
        filters: [{ fieldPath: 'clinicId', op: 'EQUAL', value: clinicId }],
        orderBy: [{ fieldPath: '__name__', direction: 'ASCENDING' }],
        ...(membersCursorId
          ? {
              startAfter: [
                asFirestoreReference(
                  buildClinicSubdocRef(rest, clinicId, 'members', membersCursorId)
                ),
              ],
            }
          : {}),
        limit: membersLimit + 1,
        idToken,
      }),
    ]);
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  if (!clinicDoc) {
    throw new PortalServiceError(404, 'CLINIC_NOT_FOUND', 'Clinic workspace not found.');
  }

  const ownerUid = String(clinicDoc.data.ownerUid || '');
  const clinicName = clampStr(String(clinicDoc.data.clinicName || 'MediFollow Clinic'), 120);
  const isClinicOwner = Boolean(ownerUid && ownerUid === uid);

  const membersHasMore = memberDocs.length > membersLimit;
  const memberSlice = membersHasMore ? memberDocs.slice(0, membersLimit) : memberDocs;
  const lastMemberDoc = memberSlice[memberSlice.length - 1];
  const membersNextCursor =
    membersHasMore && lastMemberDoc && VALID_ID_REGEX.test(lastMemberDoc.id)
      ? lastMemberDoc.id
      : null;

  const members: ClinicMember[] = [];
  for (const doc of memberSlice) {
    const d = doc.data;
    if (d.clinicId !== clinicId) continue;
    const memberUid = String(d.uid || doc.id);
    if (!VALID_ID_REGEX.test(memberUid)) continue;
    const role: StaffRole = d.role === 'clinician' ? 'clinician' : 'staff';
    const status: ClinicMemberStatus = d.status === 'revoked' ? 'revoked' : 'active';
    members.push({
      uid: memberUid,
      clinicId,
      email: normalizeEmailAddress(d.email),
      displayName: clampStr(String(d.displayName || 'Clinic Member'), 120) || 'Clinic Member',
      role,
      status,
      joinedAt: String(d.joinedAt || doc.createTime || ''),
      invitedByUid: String(d.invitedByUid || ownerUid),
      updatedAt: String(d.updatedAt || doc.updateTime || ''),
      ...(typeof d.invitationId === 'string' && d.invitationId ? { invitationId: d.invitationId } : {}),
    });
  }

  members.sort((a, b) => {
    if (a.uid === ownerUid && b.uid !== ownerUid) return -1;
    if (b.uid === ownerUid && a.uid !== ownerUid) return 1;
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
    return a.displayName.localeCompare(b.displayName);
  });

  const invitations: TeamInvitationSummary[] = [];
  let invitationsHasMore = false;
  let invitationsNextCursor: string | null = null;
  if (isClinicOwner) {
    let invDocs;
    try {
      invDocs = await rest.runQuery<Record<string, unknown>>({
        parentPath: `clinics/${clinicId}`,
        collectionId: 'staffInvitations',
        filters: [{ fieldPath: 'clinicId', op: 'EQUAL', value: clinicId }],
        orderBy: [{ fieldPath: '__name__', direction: 'ASCENDING' }],
        ...(invitationsCursorId
          ? {
              startAfter: [
                asFirestoreReference(
                  buildClinicSubdocRef(rest, clinicId, 'staffInvitations', invitationsCursorId)
                ),
              ],
            }
          : {}),
        limit: invitationsLimit + 1,
        idToken,
      });
    } catch (err) {
      mapStaffFirestoreError(err, 'clinician');
    }

    invitationsHasMore = invDocs.length > invitationsLimit;
    const invSlice = invitationsHasMore ? invDocs.slice(0, invitationsLimit) : invDocs;
    const lastInvDoc = invSlice[invSlice.length - 1];
    invitationsNextCursor =
      invitationsHasMore && lastInvDoc && VALID_ID_REGEX.test(lastInvDoc.id)
        ? lastInvDoc.id
        : null;

    for (const doc of invSlice) {
      const d = doc.data;
      if (d.clinicId !== clinicId) continue;
      const storedStatus: 'Pending' | 'Accepted' | 'Revoked' =
        d.status === 'Accepted' || d.status === 'Revoked' ? d.status : 'Pending';
      const expiresAt = String(d.expiresAt || '');
      const expiresMs = Date.parse(expiresAt);
      const effectiveStatus: StaffInvitationStatus =
        storedStatus === 'Pending' && !Number.isNaN(expiresMs) && nowMs >= expiresMs
          ? 'Expired'
          : storedStatus;
      invitations.push({
        id: String(d.id || doc.id),
        clinicId,
        clinicName: clampStr(String(d.clinicName || clinicName), 120),
        invitedEmail: normalizeEmailAddress(d.invitedEmail),
        role: d.role === 'clinician' ? 'clinician' : 'staff',
        status: effectiveStatus,
        storedStatus,
        expiresAt,
        createdAtLabel: String(d.createdAtLabel || ''),
        invitedByUid: String(d.invitedByUid || ownerUid),
        invitedByName: clampStr(String(d.invitedByName || 'Clinic Owner'), 120),
        ...(typeof d.acceptedAtLabel === 'string' ? { acceptedAtLabel: d.acceptedAtLabel } : {}),
        ...(typeof d.revokedAtLabel === 'string' ? { revokedAtLabel: d.revokedAtLabel } : {}),
      });
    }

    invitations.sort((a, b) => b.createdAtLabel.localeCompare(a.createdAtLabel));
  }

  return {
    clinicId,
    clinicName,
    ownerUid,
    isClinicOwner,
    members,
    invitations,
    membersHasMore,
    membersNextCursor,
    membersTruncated: membersHasMore || Boolean(membersCursorId),
    invitationsHasMore,
    invitationsNextCursor,
    invitationsTruncated: invitationsHasMore || Boolean(invitationsCursorId),
  };
}

export async function revokeStaffInvitation(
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

  await assertClinicOwner(rest, clinicId, uid, idToken);

  let invDoc;
  try {
    invDoc = await rest.getDocument<Record<string, unknown>>(
      `clinics/${clinicId}/staffInvitations/${invitationId}`,
      idToken
    );
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  if (!invDoc) {
    throw new PortalServiceError(404, 'INVITATION_NOT_FOUND', 'Staff invitation not found.');
  }

  const d = invDoc.data;
  if (d.clinicId !== clinicId) {
    throw new PortalServiceError(
      403,
      'CROSS_CLINIC_DENIED',
      'Staff invitation does not belong to your clinic.'
    );
  }
  if (d.status === 'Accepted') {
    throw new PortalServiceError(
      409,
      'ALREADY_ACCEPTED',
      'Accepted staff invitations cannot be revoked.'
    );
  }
  if (d.status === 'Revoked') {
    throw new PortalServiceError(409, 'ALREADY_REVOKED', 'Staff invitation is already revoked.');
  }
  if (d.status !== 'Pending') {
    throw new PortalServiceError(
      409,
      'INVALID_INVITATION_STATE',
      'Staff invitation is no longer pending.'
    );
  }
  if (!isValidSha256Hex(d.tokenHash)) {
    throw new PortalServiceError(
      500,
      'INVALID_INVITATION_RECORD',
      'Staff invitation record is missing a valid token digest.'
    );
  }

  const tokenHash = d.tokenHash;
  const nowLabel = formatReadableTimestamp(new Date(nowMs));
  const activityId = `ACT-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
  const invitedEmail = normalizeEmailAddress(d.invitedEmail);
  const roleLabel = d.role === 'clinician' ? 'clinician' : 'staff';

  try {
    await rest.commitWrites(
      [
        {
          docPath: `staffPublicInvites/${tokenHash}`,
          fields: { status: 'Revoked' },
          updateMaskFieldPaths: ['status'],
          serverTimestampFields: ['updatedAt'],
          currentDocument: { exists: true },
        },
        {
          docPath: `clinics/${clinicId}/staffInvitations/${invitationId}`,
          fields: {
            status: 'Revoked',
            revokedByUid: uid,
            revokedAtLabel: nowLabel,
          },
          updateMaskFieldPaths: ['status', 'revokedByUid', 'revokedAtLabel'],
          serverTimestampFields: ['revokedAt', 'updatedAt'],
          currentDocument: invDoc.updateTime ? { updateTime: invDoc.updateTime } : { exists: true },
        },
        {
          docPath: `clinics/${clinicId}/activities/${activityId}`,
          fields: {
            id: activityId,
            clinicId,
            timestamp: nowLabel,
            type: 'note',
            title: 'Staff invitation revoked',
            detail: clampStr(`Revoked pending ${roleLabel} invite for ${invitedEmail}`, 600),
            createdByUid: uid,
          },
          serverTimestampFields: ['createdAt'],
          currentDocument: { exists: false },
        },
      ],
      idToken
    );
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  return { invitationId, status: 'Revoked' };
}

export async function updateTeamMemberRole(
  rest: FirestoreRestClient,
  params: {
    clinicId: string;
    memberId: string;
    role: StaffRole;
    uid: string;
    idToken: string;
    nowMs?: number;
  }
): Promise<{ memberId: string; role: StaffRole }> {
  const nowMs = params.nowMs ?? Date.now();
  const idToken = assertNonEmptyIdToken(params.idToken);
  const clinicId = assertValidId(params.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  const memberId = assertValidId(params.memberId, 'INVALID_MEMBER_ID', 'member ID', 1, 128);
  const uid = assertValidId(params.uid, 'INVALID_UID', 'user ID', 1, 128);
  const nextRole = assertValidStaffRole(params.role);

  await assertClinicOwner(rest, clinicId, uid, idToken);

  let memberDoc;
  try {
    memberDoc = await rest.getDocument<Record<string, unknown>>(
      `clinics/${clinicId}/members/${memberId}`,
      idToken
    );
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  if (!memberDoc) {
    throw new PortalServiceError(404, 'MEMBER_NOT_FOUND', 'Clinic member record not found.');
  }

  const m = memberDoc.data;
  if (m.clinicId !== clinicId) {
    throw new PortalServiceError(403, 'CROSS_CLINIC_DENIED', 'Member does not belong to this clinic.');
  }
  if (m.status !== 'active') {
    throw new PortalServiceError(
      409,
      'MEMBER_REVOKED',
      'Revoked members must be reactivated before changing their role.'
    );
  }
  const prevRole = m.role === 'clinician' ? 'clinician' : 'staff';
  if (prevRole === nextRole) {
    throw new PortalServiceError(409, 'UNCHANGED_ROLE', `Member already has the ${nextRole} role.`);
  }

  const nowLabel = formatReadableTimestamp(new Date(nowMs));
  const activityId = `ACT-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
  const memberName = clampStr(String(m.displayName || m.email || memberId), 120);

  try {
    await rest.commitWrites(
      [
        {
          docPath: `clinics/${clinicId}/members/${memberId}`,
          fields: { role: nextRole },
          updateMaskFieldPaths: ['role'],
          serverTimestampFields: ['updatedAt'],
          currentDocument: memberDoc.updateTime
            ? { updateTime: memberDoc.updateTime }
            : { exists: true },
        },
        {
          docPath: `users/${memberId}`,
          fields: { role: nextRole },
          updateMaskFieldPaths: ['role'],
          serverTimestampFields: ['updatedAt'],
          currentDocument: { exists: true },
        },
        {
          docPath: `clinics/${clinicId}/activities/${activityId}`,
          fields: {
            id: activityId,
            clinicId,
            timestamp: nowLabel,
            type: 'note',
            title: 'Member role changed',
            detail: clampStr(`Changed ${memberName} role from ${prevRole} to ${nextRole}`, 600),
            createdByUid: uid,
          },
          serverTimestampFields: ['createdAt'],
          currentDocument: { exists: false },
        },
      ],
      idToken
    );
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  return { memberId, role: nextRole };
}

export async function revokeTeamMember(
  rest: FirestoreRestClient,
  params: {
    clinicId: string;
    memberId: string;
    uid: string;
    idToken: string;
    nowMs?: number;
  }
): Promise<{ memberId: string; status: 'revoked' }> {
  const nowMs = params.nowMs ?? Date.now();
  const idToken = assertNonEmptyIdToken(params.idToken);
  const clinicId = assertValidId(params.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  const memberId = assertValidId(params.memberId, 'INVALID_MEMBER_ID', 'member ID', 1, 128);
  const uid = assertValidId(params.uid, 'INVALID_UID', 'user ID', 1, 128);

  const ownerCtx = await assertClinicOwner(rest, clinicId, uid, idToken);
  if (memberId === uid || memberId === ownerCtx.ownerUid) {
    throw new PortalServiceError(
      403,
      'CANNOT_REVOKE_OWNER',
      'The clinic owner cannot revoke their own access.'
    );
  }

  let memberDoc;
  try {
    memberDoc = await rest.getDocument<Record<string, unknown>>(
      `clinics/${clinicId}/members/${memberId}`,
      idToken
    );
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  if (!memberDoc) {
    throw new PortalServiceError(404, 'MEMBER_NOT_FOUND', 'Clinic member record not found.');
  }

  const m = memberDoc.data;
  if (m.clinicId !== clinicId) {
    throw new PortalServiceError(403, 'CROSS_CLINIC_DENIED', 'Member does not belong to this clinic.');
  }
  if (m.status === 'revoked') {
    throw new PortalServiceError(409, 'ALREADY_REVOKED', 'Member access is already revoked.');
  }

  const nowLabel = formatReadableTimestamp(new Date(nowMs));
  const activityId = `ACT-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
  const memberName = clampStr(String(m.displayName || m.email || memberId), 120);
  const memberEmail = normalizeEmailAddress(m.email);

  try {
    await rest.commitWrites(
      [
        {
          docPath: `clinics/${clinicId}/members/${memberId}`,
          fields: { status: 'revoked' },
          updateMaskFieldPaths: ['status'],
          serverTimestampFields: ['updatedAt'],
          currentDocument: memberDoc.updateTime
            ? { updateTime: memberDoc.updateTime }
            : { exists: true },
        },
        {
          docPath: `clinics/${clinicId}/activities/${activityId}`,
          fields: {
            id: activityId,
            clinicId,
            timestamp: nowLabel,
            type: 'note',
            title: 'Member access revoked',
            detail: clampStr(`Revoked clinic access for ${memberName} (${memberEmail})`, 600),
            createdByUid: uid,
          },
          serverTimestampFields: ['createdAt'],
          currentDocument: { exists: false },
        },
      ],
      idToken
    );
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  return { memberId, status: 'revoked' };
}

export async function reactivateTeamMember(
  rest: FirestoreRestClient,
  params: {
    clinicId: string;
    memberId: string;
    uid: string;
    idToken: string;
    nowMs?: number;
  }
): Promise<{ memberId: string; status: 'active' }> {
  const nowMs = params.nowMs ?? Date.now();
  const idToken = assertNonEmptyIdToken(params.idToken);
  const clinicId = assertValidId(params.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  const memberId = assertValidId(params.memberId, 'INVALID_MEMBER_ID', 'member ID', 1, 128);
  const uid = assertValidId(params.uid, 'INVALID_UID', 'user ID', 1, 128);

  await assertClinicOwner(rest, clinicId, uid, idToken);

  let memberDoc;
  try {
    memberDoc = await rest.getDocument<Record<string, unknown>>(
      `clinics/${clinicId}/members/${memberId}`,
      idToken
    );
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  if (!memberDoc) {
    throw new PortalServiceError(404, 'MEMBER_NOT_FOUND', 'Clinic member record not found.');
  }

  const m = memberDoc.data;
  if (m.clinicId !== clinicId) {
    throw new PortalServiceError(403, 'CROSS_CLINIC_DENIED', 'Member does not belong to this clinic.');
  }
  if (m.status === 'active') {
    throw new PortalServiceError(409, 'ALREADY_ACTIVE', 'Member access is already active.');
  }

  const nowLabel = formatReadableTimestamp(new Date(nowMs));
  const activityId = `ACT-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;
  const memberName = clampStr(String(m.displayName || m.email || memberId), 120);
  const memberEmail = normalizeEmailAddress(m.email);

  try {
    await rest.commitWrites(
      [
        {
          docPath: `clinics/${clinicId}/members/${memberId}`,
          fields: { status: 'active' },
          updateMaskFieldPaths: ['status'],
          serverTimestampFields: ['updatedAt'],
          currentDocument: memberDoc.updateTime
            ? { updateTime: memberDoc.updateTime }
            : { exists: true },
        },
        {
          docPath: `clinics/${clinicId}/activities/${activityId}`,
          fields: {
            id: activityId,
            clinicId,
            timestamp: nowLabel,
            type: 'note',
            title: 'Member access restored',
            detail: clampStr(`Restored clinic access for ${memberName} (${memberEmail})`, 600),
            createdByUid: uid,
          },
          serverTimestampFields: ['createdAt'],
          currentDocument: { exists: false },
        },
      ],
      idToken
    );
  } catch (err) {
    mapStaffFirestoreError(err, 'clinician');
  }

  return { memberId, status: 'active' };
}

export interface StaffJoinSessionOutput {
  clinicName: string;
  invitedEmail: string;
  role: StaffRole;
  expiresAt: string;
}

async function resolveVerifiedInviteRecord(
  rest: FirestoreRestClient,
  params: {
    rawToken: unknown;
    uid: string;
    email: unknown;
    emailVerified: boolean;
    idToken: string;
    nowMs: number;
  }
) {
  if (!params.emailVerified) {
    throw new PortalServiceError(
      403,
      'EMAIL_NOT_VERIFIED',
      'A verified Google account email is required to join a clinic team.'
    );
  }

  const uid = assertValidId(params.uid, 'INVALID_UID', 'user ID', 1, 128);
  const callerEmail = assertValidEmail(
    params.email,
    'UNVERIFIED_OR_MISSING_EMAIL',
    'verified Google account email'
  );
  const idToken = assertNonEmptyIdToken(params.idToken);

  if (!isValidRawTokenFormat(params.rawToken)) {
    throw new PortalServiceError(
      400,
      'INVALID_TOKEN',
      'This staff invitation link is invalid or malformed.'
    );
  }

  // Enforce single-clinic-per-user model before exposing invitation metadata
  let existingUserDoc = null;
  try {
    existingUserDoc = await rest.getDocument<{ clinicId?: unknown }>(`users/${uid}`, idToken);
  } catch (err) {
    mapStaffFirestoreError(err, 'invitee');
  }

  if (existingUserDoc) {
    throw new PortalServiceError(
      409,
      'ALREADY_HAS_CLINIC',
      'This Google account already belongs to a MediFollow clinic workspace. Multi-clinic switching is not supported.'
    );
  }

  const tokenHash = hashPortalToken(params.rawToken);
  let pubDoc = null;
  try {
    pubDoc = await rest.getDocument<{
      tokenHash?: unknown;
      invitationId?: unknown;
      clinicId?: unknown;
      clinicName?: unknown;
      invitedEmail?: unknown;
      role?: unknown;
      invitedByUid?: unknown;
      status?: unknown;
      expiresAt?: unknown;
    }>(`staffPublicInvites/${tokenHash}`, idToken);
  } catch (err) {
    mapStaffFirestoreError(err, 'invitee');
  }

  if (!pubDoc) {
    throw new PortalServiceError(
      404,
      'INVALID_TOKEN',
      'This staff invitation link is invalid or no longer recognized.'
    );
  }

  const inv = pubDoc.data;
  if (inv.status === 'Revoked') {
    throw new PortalServiceError(
      410,
      'INVITATION_REVOKED',
      'This staff invitation has been revoked by the clinic owner.'
    );
  }
  if (inv.status === 'Accepted') {
    throw new PortalServiceError(
      409,
      'INVITATION_ALREADY_ACCEPTED',
      'This staff invitation has already been accepted.'
    );
  }

  const expiresAt = String(inv.expiresAt || '');
  const expiresMs = Date.parse(expiresAt);
  if (inv.status !== 'Pending' || Number.isNaN(expiresMs) || params.nowMs >= expiresMs) {
    throw new PortalServiceError(
      410,
      'INVITATION_EXPIRED',
      'This staff invitation has expired. Ask the clinic owner to send a new invitation.'
    );
  }

  const invitedEmail = normalizeEmailAddress(inv.invitedEmail);
  if (!invitedEmail || invitedEmail !== callerEmail) {
    throw new PortalServiceError(
      403,
      'EMAIL_MISMATCH',
      'This invitation was issued for a different email address. Sign in with the invited Google account.'
    );
  }

  const clinicId = assertValidId(inv.clinicId, 'INVALID_CLINIC_ID', 'clinic ID', 3, 64);
  const invitationId = assertValidId(
    inv.invitationId,
    'INVALID_INVITATION_ID',
    'invitation ID',
    1,
    128
  );
  const invitedByUid = assertValidId(
    inv.invitedByUid,
    'INVALID_INVITER_UID',
    'inviter UID',
    1,
    128
  );
  const role: StaffRole = inv.role === 'clinician' ? 'clinician' : 'staff';
  const clinicName = clampStr(String(inv.clinicName || 'MediFollow Clinic'), 120) || 'MediFollow Clinic';

  return {
    uid,
    callerEmail,
    idToken,
    tokenHash,
    clinicId,
    clinicName,
    invitationId,
    invitedByUid,
    invitedEmail,
    role,
    expiresAt,
    pubUpdateTime: pubDoc.updateTime,
  };
}

export async function validateStaffJoinSession(
  rest: FirestoreRestClient,
  params: {
    rawToken: unknown;
    uid: string;
    email: unknown;
    emailVerified: boolean;
    idToken: string;
    nowMs?: number;
  }
): Promise<StaffJoinSessionOutput> {
  const ctx = await resolveVerifiedInviteRecord(rest, {
    ...params,
    nowMs: params.nowMs ?? Date.now(),
  });

  return {
    clinicName: ctx.clinicName,
    invitedEmail: ctx.invitedEmail,
    role: ctx.role,
    expiresAt: ctx.expiresAt,
  };
}

export interface AcceptStaffInvitationOutput {
  clinicId: string;
  clinicName: string;
  role: StaffRole;
  displayName: string;
  email: string;
  status: 'active';
}

export async function acceptStaffInvitation(
  rest: FirestoreRestClient,
  params: {
    rawToken: unknown;
    uid: string;
    email: unknown;
    emailVerified: boolean;
    displayName?: unknown;
    specialty?: unknown;
    idToken: string;
    nowMs?: number;
  }
): Promise<AcceptStaffInvitationOutput> {
  const nowMs = params.nowMs ?? Date.now();
  const ctx = await resolveVerifiedInviteRecord(rest, {
    rawToken: params.rawToken,
    uid: params.uid,
    email: params.email,
    emailVerified: params.emailVerified,
    idToken: params.idToken,
    nowMs,
  });

  const emailLocal = ctx.callerEmail.split('@')[0] || 'Staff Member';
  const rawDisplay = typeof params.displayName === 'string' ? params.displayName.trim() : '';
  const safeDisplayName = clampStr(rawDisplay || emailLocal, 120) || 'Staff Member';
  const rawSpecialty = typeof params.specialty === 'string' ? params.specialty.trim() : '';
  const safeSpecialty = clampStr(
    rawSpecialty ||
      (ctx.role === 'clinician' ? 'Diabetes & Follow-Up Care' : 'Clinic Care Coordination'),
    120
  );

  const nowLabel = formatReadableTimestamp(new Date(nowMs));
  const activityId = `ACT-${nowMs}-${crypto.randomBytes(3).toString('hex')}`;

  try {
    await rest.commitWrites(
      [
        {
          docPath: `staffPublicInvites/${ctx.tokenHash}`,
          fields: { status: 'Accepted' },
          updateMaskFieldPaths: ['status'],
          serverTimestampFields: ['updatedAt'],
          currentDocument: ctx.pubUpdateTime
            ? { updateTime: ctx.pubUpdateTime }
            : { exists: true },
        },
        {
          docPath: `clinics/${ctx.clinicId}/staffInvitations/${ctx.invitationId}`,
          fields: {
            status: 'Accepted',
            acceptedByUid: ctx.uid,
            acceptedAtLabel: nowLabel,
          },
          updateMaskFieldPaths: ['status', 'acceptedByUid', 'acceptedAtLabel'],
          serverTimestampFields: ['acceptedAt', 'updatedAt'],
          currentDocument: { exists: true },
        },
        {
          docPath: `clinics/${ctx.clinicId}/members/${ctx.uid}`,
          fields: {
            uid: ctx.uid,
            clinicId: ctx.clinicId,
            email: ctx.callerEmail,
            displayName: safeDisplayName,
            role: ctx.role,
            status: 'active',
            invitedByUid: ctx.invitedByUid,
            invitationId: ctx.invitationId,
          },
          serverTimestampFields: ['joinedAt', 'updatedAt'],
          currentDocument: { exists: false },
        },
        {
          docPath: `users/${ctx.uid}`,
          fields: {
            uid: ctx.uid,
            email: ctx.callerEmail,
            displayName: safeDisplayName,
            clinicId: ctx.clinicId,
            role: ctx.role,
            specialty: safeSpecialty,
          },
          serverTimestampFields: ['createdAt', 'updatedAt'],
          currentDocument: { exists: false },
        },
        {
          docPath: `clinics/${ctx.clinicId}/activities/${activityId}`,
          fields: {
            id: activityId,
            clinicId: ctx.clinicId,
            timestamp: nowLabel,
            type: 'note',
            title: 'Staff invitation accepted',
            detail: clampStr(
              `${safeDisplayName} (${ctx.callerEmail}) joined as ${ctx.role}`,
              600
            ),
            createdByUid: ctx.uid,
          },
          serverTimestampFields: ['createdAt'],
          currentDocument: { exists: false },
        },
      ],
      ctx.idToken
    );
  } catch (err) {
    mapStaffFirestoreError(err, 'invitee');
  }

  return {
    clinicId: ctx.clinicId,
    clinicName: ctx.clinicName,
    role: ctx.role,
    displayName: safeDisplayName,
    email: ctx.callerEmail,
    status: 'active',
  };
}
