import { auth } from '../firebase';
import type {
  CheckInSubmission,
  PortalPublicQuestionSnapshot,
  PortalSubmission,
} from '../types';

export interface PublicPortalSession {
  clinicName: string;
  appointmentDate: string;
  doctorName: string;
  expiresAt: string;
  questionnaire: PortalPublicQuestionSnapshot[];
}

export interface CreateInvitationResponse {
  invitationId: string;
  rawToken: string;
  portalUrl: string;
  expiresAt: string;
  patientId: string;
  appointmentId: string;
}

export interface PortalSubmitResponse {
  submissionStatus: 'pending';
  submittedAt: string;
  clinicName: string;
  appointmentDate: string;
  doctorName: string;
  contactRequested: boolean;
}

export interface ImportPortalSubmissionResponse {
  tokenHash: string;
  clinicId: string;
  importStatus: 'imported';
  checkInId: string;
  invitationId: string;
  patientId: string;
  appointmentId: string;
  importedAt: string;
}

export interface DismissPortalSubmissionResponse {
  tokenHash: string;
  clinicId: string;
  importStatus: 'dismissed';
  importedByUid: string;
  importedAt: string;
}

export class PortalApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'PortalApiError';
    this.status = status;
    this.code = code;
  }
}

async function safeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new PortalApiError(
      0,
      'NETWORK_ERROR',
      'Unable to connect to the check-in service. Please check your internet connection and try again.'
    );
  }
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // Non-JSON response
  }
  if (!res.ok) {
    const code = typeof data.code === 'string' ? data.code : 'REQUEST_FAILED';
    const message =
      typeof data.error === 'string' && data.error
        ? data.error
        : `Request failed with status ${res.status}`;
    throw new PortalApiError(res.status, code, message);
  }
  return data as T;
}

async function getRequiredIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new PortalApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
  }
  if (!user.emailVerified) {
    throw new PortalApiError(
      403,
      'EMAIL_NOT_VERIFIED',
      'Verified email is required before reviewing patient submissions.'
    );
  }
  return user.getIdToken();
}

export async function requestCreatePortalInvitation(params: {
  clinicId: string;
  patientId: string;
  appointmentId: string;
  expiresAt: string;
}): Promise<CreateInvitationResponse> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch('/api/portal/invitations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(params),
  });
  return parseJsonResponse<CreateInvitationResponse>(res);
}

export async function requestRevokePortalInvitation(params: {
  clinicId: string;
  invitationId: string;
}): Promise<{ invitationId: string; status: 'Revoked' }> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch(
    `/api/portal/invitations/${encodeURIComponent(params.invitationId)}/revoke`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ clinicId: params.clinicId }),
    }
  );
  return parseJsonResponse<{ invitationId: string; status: 'Revoked' }>(res);
}

export interface PendingPortalSubmissionsPageResponse {
  submissions: PortalSubmission[];
  hasMore: boolean;
  nextCursor: string | null;
  truncated: boolean;
}

export async function fetchPendingPortalSubmissionsPage(
  clinicId: string,
  params?: { cursor?: string | null; limit?: number }
): Promise<PendingPortalSubmissionsPageResponse> {
  const idToken = await getRequiredIdToken();
  const extraParams = new URLSearchParams();
  if (params?.cursor) extraParams.set('cursor', params.cursor);
  if (params?.limit) extraParams.set('limit', String(params.limit));
  const extraQuery = extraParams.toString();
  const res = await safeFetch(
    `/api/portal/submissions/pending?clinicId=${encodeURIComponent(clinicId)}${extraQuery ? `&${extraQuery}` : ''}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );
  const payload = await parseJsonResponse<{
    submissions?: PortalSubmission[];
    hasMore?: boolean;
    nextCursor?: string | null;
    truncated?: boolean;
  }>(res);
  return {
    submissions: Array.isArray(payload.submissions) ? payload.submissions : [],
    hasMore: Boolean(payload.hasMore),
    nextCursor: typeof payload.nextCursor === 'string' ? payload.nextCursor : null,
    truncated: Boolean(payload.truncated ?? payload.hasMore),
  };
}

export async function fetchPendingPortalSubmissions(
  clinicId: string
): Promise<PortalSubmission[]> {
  const page = await fetchPendingPortalSubmissionsPage(clinicId);
  return page.submissions;
}

export async function requestImportPortalSubmission(params: {
  clinicId: string;
  tokenHash: string;
}): Promise<ImportPortalSubmissionResponse> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch(
    `/api/portal/submissions/${encodeURIComponent(params.tokenHash)}/import`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ clinicId: params.clinicId }),
    }
  );
  return parseJsonResponse<ImportPortalSubmissionResponse>(res);
}

export async function requestDismissPortalSubmission(params: {
  clinicId: string;
  tokenHash: string;
}): Promise<DismissPortalSubmissionResponse> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch(
    `/api/portal/submissions/${encodeURIComponent(params.tokenHash)}/dismiss`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ clinicId: params.clinicId }),
    }
  );
  return parseJsonResponse<DismissPortalSubmissionResponse>(res);
}

export async function fetchPublicPortalSession(
  token: string
): Promise<PublicPortalSession> {
  const res = await safeFetch('/api/portal/session', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ token }),
  });
  return parseJsonResponse<PublicPortalSession>(res);
}

export async function submitPublicPortalCheckIn(payload: {
  token: string;
  feeling: CheckInSubmission['feeling'];
  concernsForDoctor: string;
  completedCareTasks: CheckInSubmission['completedCareTasks'];
  contactRequested: boolean;
  preferredContactMethod: CheckInSubmission['preferredContactMethod'];
  additionalNotes: string;
}): Promise<PortalSubmitResponse> {
  const res = await safeFetch('/api/portal/submit', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<PortalSubmitResponse>(res);
}
