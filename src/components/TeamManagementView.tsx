import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Loader2,
  MailPlus,
  RefreshCw,
  Shield,
  UserCheck,
  UserMinus,
  Users,
} from 'lucide-react';
import { StaffRole } from '../types';
import {
  CreateStaffInvitationResponse,
  TeamInvitationItem,
  TeamOverviewResponse,
  fetchTeamOverview,
  requestCreateStaffInvitation,
  requestReactivateTeamMember,
  requestRevokeStaffInvitation,
  requestRevokeTeamMember,
  requestUpdateTeamMemberRole,
} from '../services/teamClient';
import { buildJoinShareUrl } from '../utils/portalTokenUrl';
import { ConfirmDialog } from './ConfirmDialog';
import { PaginationControls } from './PaginationControls';

interface TeamManagementViewProps {
  clinicId: string;
  currentUid: string;
  currentUserEmail: string;
  onActionFeedback: (type: 'success' | 'error', message: string) => void;
  onTeamMutated?: () => void;
}

function defaultExpiryDateIso(daysAhead = 7): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function formatDateLabel(raw: string): string {
  if (!raw) return '—';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toISOString().slice(0, 10);
}

export const TeamManagementView: React.FC<TeamManagementViewProps> = ({
  clinicId,
  currentUid,
  currentUserEmail,
  onActionFeedback,
  onTeamMutated,
}) => {
  const [overview, setOverview] = useState<TeamOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<StaffRole>('clinician');
  const [inviteExpiresAt, setInviteExpiresAt] = useState(() => defaultExpiryDateIso(7));
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [createdInvite, setCreatedInvite] = useState<CreateStaffInvitationResponse | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const [memberFilter, setMemberFilter] = useState<'all' | 'active' | 'revoked'>('all');
  const [inviteFilter, setInviteFilter] = useState<'all' | 'Pending' | 'Accepted' | 'Revoked' | 'Expired'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    run: () => Promise<void>;
  } | null>(null);

  const [membersPageCursors, setMembersPageCursors] = useState<Array<string | null>>([null]);
  const [membersPageIndex, setMembersPageIndex] = useState(0);
  const [invitationsPageCursors, setInvitationsPageCursors] = useState<Array<string | null>>([null]);
  const [invitationsPageIndex, setInvitationsPageIndex] = useState(0);
  const membersPageCursorsRef = React.useRef(membersPageCursors);
  membersPageCursorsRef.current = membersPageCursors;
  const membersPageIndexRef = React.useRef(membersPageIndex);
  membersPageIndexRef.current = membersPageIndex;
  const invitationsPageCursorsRef = React.useRef(invitationsPageCursors);
  invitationsPageCursorsRef.current = invitationsPageCursors;
  const invitationsPageIndexRef = React.useRef(invitationsPageIndex);
  invitationsPageIndexRef.current = invitationsPageIndex;
  const requestSeqRef = React.useRef(0);

  const loadOverview = useCallback(
    async (opts?: {
      membersPageIdx?: number;
      membersCursor?: string | null;
      invitationsPageIdx?: number;
      invitationsCursor?: string | null;
      resetPagination?: boolean;
    }) => {
      const mySeq = requestSeqRef.current + 1;
      requestSeqRef.current = mySeq;

      const nextMembersIdx = opts?.resetPagination
        ? 0
        : (opts?.membersPageIdx ?? membersPageIndexRef.current);
      const nextMembersCursor = opts?.resetPagination
        ? null
        : opts?.membersCursor !== undefined
        ? opts.membersCursor
        : (membersPageCursorsRef.current[nextMembersIdx] ?? null);
      const nextInvIdx = opts?.resetPagination
        ? 0
        : (opts?.invitationsPageIdx ?? invitationsPageIndexRef.current);
      const nextInvCursor = opts?.resetPagination
        ? null
        : opts?.invitationsCursor !== undefined
        ? opts.invitationsCursor
        : (invitationsPageCursorsRef.current[nextInvIdx] ?? null);

      setLoading(true);
      setLoadError('');
      try {
        const data = await fetchTeamOverview(clinicId, {
          membersCursor: nextMembersCursor,
          invitationsCursor: nextInvCursor,
        });
        if (mySeq !== requestSeqRef.current) return;
        setOverview(data);
        if (opts?.resetPagination) {
          setMembersPageCursors([null]);
          setMembersPageIndex(0);
          setInvitationsPageCursors([null]);
          setInvitationsPageIndex(0);
        } else {
          if (opts?.membersPageIdx !== undefined) {
            setMembersPageIndex(opts.membersPageIdx);
            setMembersPageCursors((prev) => {
              const copy = prev.slice(0, opts.membersPageIdx! + 1);
              copy[opts.membersPageIdx!] = nextMembersCursor;
              return copy;
            });
          }
          if (opts?.invitationsPageIdx !== undefined) {
            setInvitationsPageIndex(opts.invitationsPageIdx);
            setInvitationsPageCursors((prev) => {
              const copy = prev.slice(0, opts.invitationsPageIdx! + 1);
              copy[opts.invitationsPageIdx!] = nextInvCursor;
              return copy;
            });
          }
        }
      } catch (err) {
        if (mySeq !== requestSeqRef.current) return;
        setLoadError(
          err instanceof Error ? err.message : 'Unable to load clinic team roster.'
        );
      } finally {
        if (mySeq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [clinicId]
  );

  useEffect(() => {
    void loadOverview({ resetPagination: true });
  }, [loadOverview]);

  const activeCount = useMemo(
    () => (overview?.members ?? []).filter((m) => m.status === 'active').length,
    [overview]
  );
  const revokedCount = useMemo(
    () => (overview?.members ?? []).filter((m) => m.status === 'revoked').length,
    [overview]
  );
  const pendingInviteCount = useMemo(
    () => (overview?.invitations ?? []).filter((inv) => inv.status === 'Pending').length,
    [overview]
  );

  const filteredMembers = useMemo(() => {
    const list = overview?.members ?? [];
    if (memberFilter === 'all') return list;
    return list.filter((m) => m.status === memberFilter);
  }, [overview, memberFilter]);

  const filteredInvitations = useMemo(() => {
    const list = overview?.invitations ?? [];
    if (inviteFilter === 'all') return list;
    return list.filter((inv) => inv.status === inviteFilter);
  }, [overview, inviteFilter]);

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inviteEmail.trim().toLowerCase();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      onActionFeedback('error', 'Please enter a valid verified Google email address.');
      return;
    }

    setCreatingInvite(true);
    setCopiedLink(false);
    try {
      const result = await requestCreateStaffInvitation({
        clinicId,
        invitedEmail: trimmed,
        role: inviteRole,
        expiresAt: inviteExpiresAt,
      });
      setCreatedInvite(result);
      setInviteEmail('');
      onActionFeedback(
        'success',
        `Staff invitation created for ${result.invitedEmail} (${result.role}).`
      );
      await loadOverview();
      onTeamMutated?.();
    } catch (err) {
      onActionFeedback(
        'error',
        err instanceof Error ? err.message : 'Unable to create staff invitation.'
      );
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleCopyShareUrl = async () => {
    if (!createdInvite || typeof window === 'undefined') return;
    const url = buildJoinShareUrl(window.location.origin, createdInvite.joinUrl);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      onActionFeedback('error', 'Clipboard permission blocked. Copy the link manually from the box.');
    }
  };

  const handleRoleChange = async (memberId: string, nextRole: StaffRole) => {
    setBusyId(`role:${memberId}`);
    try {
      await requestUpdateTeamMemberRole({ clinicId, memberId, role: nextRole });
      onActionFeedback('success', `Updated member role to ${nextRole}.`);
      await loadOverview();
      onTeamMutated?.();
    } catch (err) {
      onActionFeedback(
        'error',
        err instanceof Error ? err.message : 'Failed to update member role.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeMember = (memberId: string, displayName: string, email: string) => {
    setConfirmAction({
      title: 'Revoke Clinic Member Access',
      message: `Immediately revoke clinic access for ${displayName} (${email})? They will lose Firestore and API access across all clinic records until reactivated.`,
      confirmLabel: 'Revoke Access',
      run: async () => {
        setBusyId(`member:${memberId}`);
        try {
          await requestRevokeTeamMember({ clinicId, memberId });
          onActionFeedback('success', `Revoked clinic access for ${displayName}.`);
          setConfirmAction(null);
          await loadOverview();
          onTeamMutated?.();
        } catch (err) {
          onActionFeedback(
            'error',
            err instanceof Error ? err.message : 'Failed to revoke member access.'
          );
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleReactivateMember = async (memberId: string, displayName: string) => {
    setBusyId(`member:${memberId}`);
    try {
      await requestReactivateTeamMember({ clinicId, memberId });
      onActionFeedback('success', `Restored clinic access for ${displayName}.`);
      await loadOverview();
      onTeamMutated?.();
    } catch (err) {
      onActionFeedback(
        'error',
        err instanceof Error ? err.message : 'Failed to reactivate member access.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeInvite = (inv: TeamInvitationItem) => {
    setConfirmAction({
      title: 'Revoke Staff Invitation',
      message: `Revoke the pending ${inv.role} invitation sent to ${inv.invitedEmail}? The join link will stop working immediately.`,
      confirmLabel: 'Revoke Invitation',
      run: async () => {
        setBusyId(`inv:${inv.id}`);
        try {
          await requestRevokeStaffInvitation({ clinicId, invitationId: inv.id });
          onActionFeedback('success', `Revoked invitation for ${inv.invitedEmail}.`);
          setConfirmAction(null);
          await loadOverview();
          onTeamMutated?.();
        } catch (err) {
          onActionFeedback(
            'error',
            err instanceof Error ? err.message : 'Failed to revoke invitation.'
          );
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  if (loading && !overview) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 flex items-center justify-center gap-3 text-xs text-slate-600">
        <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
        <span>Loading clinic team directory and permissions...</span>
      </div>
    );
  }

  if (loadError && !overview) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
        <div className="flex items-center gap-2 text-rose-700 text-sm font-semibold">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>Unable to Load Team Directory</span>
        </div>
        <p className="text-xs text-slate-600">{loadError}</p>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  const isClinicOwner = overview?.isClinicOwner ?? false;
  const ownerUid = overview?.ownerUid ?? '';
  const shareUrl =
    createdInvite && typeof window !== 'undefined'
      ? buildJoinShareUrl(window.location.origin, createdInvite.joinUrl)
      : '';

  return (
    <div className="space-y-6 max-w-6xl">
      {/* Header & Role Context */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-teal-700 shrink-0" />
            <h2 className="text-base font-semibold text-slate-900">
              {overview?.clinicName || 'Clinic'} Team &amp; Access Control
            </h2>
          </div>
          <p className="text-xs text-slate-500">
            Clinic ID <span className="font-mono text-slate-700">{clinicId}</span> · Signed in as{' '}
            <span className="font-medium text-slate-700">{currentUserEmail}</span> ·{' '}
            <span className="font-semibold text-teal-800">
              {isClinicOwner ? 'Clinic Owner' : 'Team Member (Read-Only Roster)'}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadOverview()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Team</span>
        </button>
      </div>

      {/* Concise Summary Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">
            Active Team Members{overview?.membersTruncated ? ' (this page)' : ''}
          </div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{activeCount}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">
            Revoked Members{overview?.membersTruncated ? ' (this page)' : ''}
          </div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{revokedCount}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">
            {isClinicOwner
              ? `Pending Staff Invitations${overview?.invitationsTruncated ? ' (this page)' : ''}`
              : 'Clinic Access Scope'}
          </div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">
            {isClinicOwner ? pendingInviteCount : 'Single Clinic'}
          </div>
        </div>
      </div>

      {/* Non-Owner Informational Notice */}
      {!isClinicOwner && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex items-start gap-2.5 text-xs text-slate-700">
          <Shield className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
          <p>
            Only the clinic owner can send staff invitations, modify member roles, revoke or
            reactivate clinic access, or edit workspace settings.
          </p>
        </div>
      )}

      {/* Owner-Only Staff Invitation Creator */}
      {isClinicOwner && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <MailPlus className="w-4 h-4 text-teal-700 shrink-0" />
                <span>Invite Clinician or Staff Member</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Generates a single-use, email-bound invitation link using a hashed token fragment
                (/join#token=...). Invitee must sign in with the exact verified Google email.
              </p>
            </div>
          </div>

          <form onSubmit={handleCreateInvite} noValidate className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-5">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Verified Google Email
              </label>
              <input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="colleague@clinic.example"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>

            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Assigned Role
              </label>
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as StaffRole)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                <option value="clinician">Clinician / Doctor</option>
                <option value="staff">Clinic Staff / Coordinator</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Expires On
              </label>
              <input
                type="date"
                value={inviteExpiresAt}
                min={defaultExpiryDateIso(1)}
                max={defaultExpiryDateIso(89)}
                onChange={(e) => setInviteExpiresAt(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>

            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={creatingInvite}
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {creatingInvite ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Creating...</span>
                  </>
                ) : (
                  <span>Send Invite</span>
                )}
              </button>
            </div>
          </form>

          {createdInvite && (
            <div className="bg-teal-50/70 border border-teal-200 rounded-lg p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-teal-950">
                  One-time Join Link Generated for {createdInvite.invitedEmail} ({createdInvite.role})
                </div>
                <span className="text-[11px] text-teal-800">
                  Only the SHA-256 token hash is stored in Firestore. Copy and share securely now.
                </span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  value={shareUrl}
                  aria-label="Staff invitation share URL"
                  className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-teal-200 rounded-lg text-slate-800"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyShareUrl()}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-teal-900 bg-white border border-teal-300 rounded-lg hover:bg-teal-50 whitespace-nowrap shrink-0"
                >
                  {copiedLink ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Join Link</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Clinic Members Roster */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Clinic Members</h3>
            <p className="text-xs text-slate-500">
              Active and revoked members assigned to Clinic ID {clinicId}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {(['all', 'active', 'revoked'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setMemberFilter(tab)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                  memberFilter === tab
                    ? 'bg-navy-900 text-white border-navy-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {tab === 'all' ? 'All' : tab === 'active' ? 'Active' : 'Revoked'}
              </button>
            ))}
          </div>
        </div>
        {overview?.membersTruncated && (
          <div
            role="status"
            className="mx-5 mt-3 px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg"
          >
            More than one page of clinic members exists. Status filters and sorting apply to the
            current page — use Previous / Next below to view all members.
          </div>
        )}

        {filteredMembers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No clinic members match the selected filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4">Member</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">Access Status</th>
                  <th className="py-3 px-4">Joined</th>
                  {isClinicOwner && <th className="py-3 px-4 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredMembers.map((member) => {
                  const isOwnerMember = member.uid === ownerUid;
                  const isSelf = member.uid === currentUid;
                  const isMemberBusy =
                    busyId === `member:${member.uid}` || busyId === `role:${member.uid}`;

                  return (
                    <tr key={member.uid} className="hover:bg-slate-50/60">
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-slate-900">
                          {member.displayName}
                          {isSelf && (
                            <span className="ml-2 text-[11px] font-normal text-slate-500">
                              (You)
                            </span>
                          )}
                        </div>
                        <div className="text-slate-500 font-mono text-[11px] mt-0.5">
                          {member.email || '—'}
                        </div>
                      </td>

                      <td className="py-3.5 px-4">
                        {isClinicOwner && !isOwnerMember && member.status === 'active' ? (
                          <select
                            aria-label={`Role for ${member.displayName}`}
                            value={member.role}
                            disabled={isMemberBusy}
                            onChange={(e) =>
                              void handleRoleChange(member.uid, e.target.value as StaffRole)
                            }
                            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                          >
                            <option value="clinician">Clinician</option>
                            <option value="staff">Staff</option>
                          </select>
                        ) : (
                          <span className="font-medium text-slate-800 capitalize">
                            {member.role}
                            {isOwnerMember ? ' · Clinic Owner' : ''}
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4">
                        {member.status === 'active' ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 whitespace-nowrap">
                            <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Active</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 font-medium text-rose-700 whitespace-nowrap">
                            <UserMinus className="w-3.5 h-3.5 text-rose-600" />
                            <span>Revoked</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-slate-500 font-mono tabular-nums">
                        {formatDateLabel(member.joinedAt)}
                      </td>

                      {isClinicOwner && (
                        <td className="py-3.5 px-4 text-right">
                          {isOwnerMember ? (
                            <span className="text-[11px] text-slate-400">Protected Owner</span>
                          ) : member.status === 'active' ? (
                            <button
                              type="button"
                              disabled={isMemberBusy}
                              onClick={() =>
                                handleRevokeMember(
                                  member.uid,
                                  member.displayName,
                                  member.email
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap"
                            >
                              <UserMinus className="w-3.5 h-3.5" />
                              <span>Revoke Access</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isMemberBusy}
                              onClick={() =>
                                void handleReactivateMember(member.uid, member.displayName)
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 disabled:opacity-50 whitespace-nowrap"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>Reactivate</span>
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {(overview?.membersHasMore || membersPageIndex > 0) && (
          <PaginationControls
            pageNumber={membersPageIndex + 1}
            itemCountOnPage={overview?.members.length ?? 0}
            hasPrevious={membersPageIndex > 0}
            hasNext={Boolean(overview?.membersHasMore && overview?.membersNextCursor)}
            loading={loading}
            error={loadError || null}
            itemLabel="members"
            note="Status filter and display sorting apply to the current member page (page-local)."
            onPrevious={() => {
              const targetIdx = Math.max(0, membersPageIndex - 1);
              void loadOverview({
                membersPageIdx: targetIdx,
                membersCursor: membersPageCursors[targetIdx] ?? null,
              });
            }}
            onNext={() => {
              if (!overview?.membersNextCursor) return;
              void loadOverview({
                membersPageIdx: membersPageIndex + 1,
                membersCursor: overview.membersNextCursor,
              });
            }}
            onRetry={() => void loadOverview()}
          />
        )}
      </section>

      {/* Owner-Only Staff Invitations Table */}
      {isClinicOwner && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Staff Invitations</h3>
              <p className="text-xs text-slate-500">
                Email-bound invitations track Pending, Accepted, Revoked, and Expired states
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'Pending', 'Accepted', 'Revoked', 'Expired'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setInviteFilter(tab)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                    inviteFilter === tab
                      ? 'bg-navy-900 text-white border-navy-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {tab === 'all' ? 'All' : tab}
                </button>
              ))}
            </div>
          </div>
          {overview?.invitationsTruncated && (
            <div
              role="status"
              className="mx-5 mt-3 px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg"
            >
              More than one page of staff invitations exists. Status filters and sorting apply to
              the current page — use Previous / Next below to view all invitations.
            </div>
          )}

          {filteredInvitations.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No staff invitations match the selected filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Invited Email</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Created</th>
                    <th className="py-3 px-4">Expires</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredInvitations.map((inv) => {
                    const isInvBusy = busyId === `inv:${inv.id}`;
                    return (
                      <tr key={inv.id} className="hover:bg-slate-50/60">
                        <td className="py-3.5 px-4">
                          <div className="font-mono font-medium text-slate-900">
                            {inv.invitedEmail}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            ID {inv.id} · Invited by {inv.invitedByName}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 capitalize font-medium text-slate-800">
                          {inv.role}
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`font-medium ${
                              inv.status === 'Accepted'
                                ? 'text-emerald-700'
                                : inv.status === 'Pending'
                                  ? 'text-teal-700'
                                  : inv.status === 'Revoked'
                                    ? 'text-rose-700'
                                    : 'text-amber-700'
                            }`}
                          >
                            {inv.status}
                          </span>
                          {inv.acceptedAtLabel && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              Accepted {inv.acceptedAtLabel}
                            </div>
                          )}
                          {inv.revokedAtLabel && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              Revoked {inv.revokedAtLabel}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-500">
                          {inv.createdAtLabel || '—'}
                        </td>
                        <td className="py-3.5 px-4 text-slate-500 font-mono tabular-nums">
                          {formatDateLabel(inv.expiresAt)}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          {inv.status === 'Pending' ? (
                            <button
                              type="button"
                              disabled={isInvBusy}
                              onClick={() => handleRevokeInvite(inv)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap"
                            >
                              <span>Revoke Invite</span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">Closed</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {(overview?.invitationsHasMore || invitationsPageIndex > 0) && (
            <PaginationControls
              pageNumber={invitationsPageIndex + 1}
              itemCountOnPage={overview?.invitations.length ?? 0}
              hasPrevious={invitationsPageIndex > 0}
              hasNext={Boolean(overview?.invitationsHasMore && overview?.invitationsNextCursor)}
              loading={loading}
              error={loadError || null}
              itemLabel="invitations"
              note="Status filter, Expired check, and date sorting apply to the current invitation page (page-local)."
              onPrevious={() => {
                const targetIdx = Math.max(0, invitationsPageIndex - 1);
                void loadOverview({
                  invitationsPageIdx: targetIdx,
                  invitationsCursor: invitationsPageCursors[targetIdx] ?? null,
                });
              }}
              onNext={() => {
                if (!overview?.invitationsNextCursor) return;
                void loadOverview({
                  invitationsPageIdx: invitationsPageIndex + 1,
                  invitationsCursor: overview.invitationsNextCursor,
                });
              }}
              onRetry={() => void loadOverview()}
            />
          )}
        </section>
      )}

      <ConfirmDialog
        isOpen={Boolean(confirmAction)}
        title={confirmAction?.title ?? ''}
        message={confirmAction?.message ?? ''}
        confirmLabel={confirmAction?.confirmLabel ?? 'Confirm'}
        onConfirm={() => {
          if (confirmAction) {
            void confirmAction.run();
          }
        }}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
};
