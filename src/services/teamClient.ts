import { auth } from '../firebase';
import type { ClinicMember, StaffInvitationStatus, StaffRole } from '../types';
import { PortalApiError } from './portalClient';

export interface TeamInvitationItem {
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

export interface TeamOverviewResponse {
  clinicId: string;
  clinicName: string;
  ownerUid: string;
  isClinicOwner: boolean;
  members: ClinicMember[];
  invitations: TeamInvitationItem[];
  membersHasMore?: boolean;
  membersNextCursor?: string | null;
  membersTruncated?: boolean;
  invitationsHasMore?: boolean;
  invitationsNextCursor?: string | null;
  invitationsTruncated?: boolean;
}

export interface TeamOverviewPaginationParams {
  membersCursor?: string | null;
  membersLimit?: number;
  invitationsCursor?: string | null;
  invitationsLimit?: number;
}

export interface CreateStaffInvitationResponse {
  invitationId: string;
  rawToken: string;
  joinUrl: string;
  invitedEmail: string;
  role: StaffRole;
  status: 'Pending';
  expiresAt: string;
}

export interface StaffJoinSessionResponse {
  clinicName: string;
  invitedEmail: string;
  role: StaffRole;
  expiresAt: string;
}

export interface AcceptStaffInvitationResponse {
  clinicId: string;
  clinicName: string;
  role: StaffRole;
  displayName: string;
  email: string;
  status: 'active';
}

async function safeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new PortalApiError(
      0,
      'NETWORK_ERROR',
      'Unable to reach the team management service. Please check your connection and try again.'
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
      'A verified Google account email is required.'
    );
  }
  return user.getIdToken();
}

export async function fetchTeamOverview(
  clinicId: string,
  pagination?: TeamOverviewPaginationParams
): Promise<TeamOverviewResponse> {
  const idToken = await getRequiredIdToken();
  const params = new URLSearchParams({ clinicId });
  if (pagination?.membersCursor) params.set('membersCursor', pagination.membersCursor);
  if (pagination?.membersLimit) params.set('membersLimit', String(pagination.membersLimit));
  if (pagination?.invitationsCursor) params.set('invitationsCursor', pagination.invitationsCursor);
  if (pagination?.invitationsLimit) {
    params.set('invitationsLimit', String(pagination.invitationsLimit));
  }
  const res = await safeFetch(`/api/team/overview?${params.toString()}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  return parseJsonResponse<TeamOverviewResponse>(res);
}

export async function requestCreateStaffInvitation(params: {
  clinicId: string;
  invitedEmail: string;
  role: StaffRole;
  expiresAt: string;
}): Promise<CreateStaffInvitationResponse> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch('/api/team/invitations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(params),
  });
  return parseJsonResponse<CreateStaffInvitationResponse>(res);
}

export async function requestRevokeStaffInvitation(params: {
  clinicId: string;
  invitationId: string;
}): Promise<{ invitationId: string; status: 'Revoked' }> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch(
    `/api/team/invitations/${encodeURIComponent(params.invitationId)}/revoke`,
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

export async function requestUpdateTeamMemberRole(params: {
  clinicId: string;
  memberId: string;
  role: StaffRole;
}): Promise<{ memberId: string; role: StaffRole }> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch(
    `/api/team/members/${encodeURIComponent(params.memberId)}/role`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ clinicId: params.clinicId, role: params.role }),
    }
  );
  return parseJsonResponse<{ memberId: string; role: StaffRole }>(res);
}

export async function requestRevokeTeamMember(params: {
  clinicId: string;
  memberId: string;
}): Promise<{ memberId: string; status: 'revoked' }> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch(
    `/api/team/members/${encodeURIComponent(params.memberId)}/revoke`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ clinicId: params.clinicId }),
    }
  );
  return parseJsonResponse<{ memberId: string; status: 'revoked' }>(res);
}

export async function requestReactivateTeamMember(params: {
  clinicId: string;
  memberId: string;
}): Promise<{ memberId: string; status: 'active' }> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch(
    `/api/team/members/${encodeURIComponent(params.memberId)}/reactivate`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ clinicId: params.clinicId }),
    }
  );
  return parseJsonResponse<{ memberId: string; status: 'active' }>(res);
}

export async function fetchStaffJoinSession(
  token: string
): Promise<StaffJoinSessionResponse> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch('/api/team/join/session', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ token }),
  });
  return parseJsonResponse<StaffJoinSessionResponse>(res);
}

export async function requestAcceptStaffInvitation(params: {
  token: string;
  displayName?: string;
  specialty?: string;
}): Promise<AcceptStaffInvitationResponse> {
  const idToken = await getRequiredIdToken();
  const res = await safeFetch('/api/team/join/accept', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(params),
  });
  return parseJsonResponse<AcceptStaffInvitationResponse>(res);
}
