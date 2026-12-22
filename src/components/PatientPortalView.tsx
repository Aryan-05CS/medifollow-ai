import React, { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  CalendarClock,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  PhoneCall,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  Appointment,
  CheckInSubmission,
  Patient,
  PortalInvitation,
  PortalInvitationStatus,
} from '../types';
import { buildPortalShareUrl } from '../utils/portalTokenUrl';
import { type CursorPageResult } from '../utils/collectionPagination';
import { useClinicCursorPagination } from '../hooks/useClinicCursorPagination';
import { PaginationControls } from './PaginationControls';

interface PatientPortalViewProps {
  clinicId: string;
  clinicName: string;
  patients: Patient[];
  appointments: Appointment[];
  invitations: PortalInvitation[];
  checkIns: CheckInSubmission[];
  invitationsTruncated?: boolean;
  loadInvitationsPage?: (params: {
    cursor: unknown | null;
    pageSize?: number;
    status?: 'Created' | 'Submitted' | 'Revoked';
  }) => Promise<CursorPageResult<PortalInvitation, unknown>>;
  onCreateInvitation: (params: {
    patientId: string;
    appointmentId: string;
    expiresAt: string;
  }) => Promise<{
    rawToken: string;
    portalUrl: string;
    expiresAt: string;
    invitationId: string;
  } | null>;
  onRevokeInvitation: (invitationId: string) => Promise<void>;
  onMarkReviewed: (checkInId: string) => void;
  onSelectPatient: (patientId: string) => void;
  onPreviewPortalToken: (rawToken: string) => void;
  onOpenPortalReview?: () => void;
}

function getEffectiveInvitationStatus(inv: PortalInvitation): PortalInvitationStatus {
  if (inv.status === 'Created') {
    const expMs = Date.parse(inv.expiresAt);
    if (!Number.isNaN(expMs) && Date.now() > expMs) {
      return 'Expired';
    }
  }
  return inv.status;
}

function addDaysIso(days: number): string {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

const INVITATION_STATUS_STYLES: Record<PortalInvitationStatus, string> = {
  Created: 'bg-sky-50 text-sky-800 border-sky-200',
  Submitted: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  Expired: 'bg-amber-50 text-amber-800 border-amber-200',
  Revoked: 'bg-rose-50 text-rose-800 border-rose-200',
};

export const PatientPortalView: React.FC<PatientPortalViewProps> = ({
  clinicId,
  clinicName,
  patients,
  appointments,
  invitations,
  checkIns,
  invitationsTruncated = false,
  loadInvitationsPage,
  onCreateInvitation,
  onRevokeInvitation,
  onMarkReviewed,
  onSelectPatient,
  onPreviewPortalToken,
  onOpenPortalReview,
}) => {
  const [selectedPatientId, setSelectedPatientId] = useState(patients[0]?.id ?? '');
  const [selectedAppointmentId, setSelectedAppointmentId] = useState('');
  const [expirationDate, setExpirationDate] = useState(() => addDaysIso(7));
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [generatedInvite, setGeneratedInvite] = useState<{
    invitationId: string;
    rawToken: string;
    url: string;
    expiresAt: string;
    patientName: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [invFilter, setInvFilter] = useState<'All' | PortalInvitationStatus>('All');
  const [browseAllInvitations, setBrowseAllInvitations] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<
    'Awaiting Clinic Review' | 'Contact Requested' | 'Reviewed' | 'All'
  >('Awaiting Clinic Review');

  const compareInvitationsDesc = React.useCallback(
    (a: PortalInvitation, b: PortalInvitation) =>
      (b.createdAtLabel || '').localeCompare(a.createdAtLabel || '') ||
      a.id.localeCompare(b.id),
    []
  );

  const fetchInvitationsWithStatus = React.useCallback(
    (params: { cursor: unknown | null; pageSize?: number }) => {
      if (!loadInvitationsPage) {
        return Promise.resolve({ items: [], hasMore: false, nextCursor: null });
      }
      // "Expired" is computed client-side from status === "Created" && expiresAt < now,
      // so we narrow to "Created" server-side and finish expiration filtering on each page.
      const queryStatus: 'Created' | 'Submitted' | 'Revoked' | undefined =
        invFilter === 'All'
          ? undefined
          : invFilter === 'Expired'
          ? 'Created'
          : invFilter;
      return loadInvitationsPage({
        ...params,
        ...(queryStatus ? { status: queryStatus } : {}),
      });
    },
    [loadInvitationsPage, invFilter]
  );

  const invPager = useClinicCursorPagination<PortalInvitation, unknown>({
    enabled: Boolean(browseAllInvitations && loadInvitationsPage),
    clinicId,
    filterKey: invFilter,
    compareFn: compareInvitationsDesc,
    fetchPage: loadInvitationsPage ? fetchInvitationsWithStatus : undefined,
  });

  const activeInvitations =
    browseAllInvitations && loadInvitationsPage ? invPager.items : invitations;

  useEffect(() => {
    if (!patients.some((p) => p.id === selectedPatientId)) {
      setSelectedPatientId(patients[0]?.id ?? '');
    }
  }, [patients, selectedPatientId]);

  const patientAppointments = useMemo(() => {
    return appointments
      .filter((a) => a.patientId === selectedPatientId && a.status !== 'Cancelled')
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [appointments, selectedPatientId]);

  useEffect(() => {
    if (!patientAppointments.some((a) => a.id === selectedAppointmentId)) {
      setSelectedAppointmentId(patientAppointments[0]?.id ?? '');
    }
  }, [patientAppointments, selectedAppointmentId]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!selectedPatientId) {
      setFormError('Please select a patient.');
      return;
    }
    if (!selectedAppointmentId) {
      setFormError(
        'Selected patient needs a scheduled or overdue appointment before generating a portal check-in link.'
      );
      return;
    }
    if (!expirationDate) {
      setFormError('Please select a link expiration date.');
      return;
    }

    setCreating(true);
    try {
      const result = await onCreateInvitation({
        patientId: selectedPatientId,
        appointmentId: selectedAppointmentId,
        expiresAt: expirationDate,
      });
      if (result) {
        const patientName =
          patients.find((p) => p.id === selectedPatientId)?.name ?? 'Patient';
        const url = buildPortalShareUrl(window.location.origin, result.portalUrl);
        setGeneratedInvite({
          invitationId: result.invitationId,
          rawToken: result.rawToken,
          url,
          expiresAt: result.expiresAt,
          patientName,
        });
        setCopied(false);
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Unable to generate check-in invitation.'
      );
    } finally {
      setCreating(false);
    }
  };

  const handleCopyLink = async () => {
    if (!generatedInvite) return;
    try {
      await navigator.clipboard.writeText(generatedInvite.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } catch {
      setFormError('Clipboard access was unavailable. Please copy the link manually.');
    }
  };

  const handleRevoke = async (invitationId: string) => {
    setRevokingId(invitationId);
    try {
      await onRevokeInvitation(invitationId);
    } finally {
      setRevokingId(null);
    }
  };

  const normalizedInvitations = useMemo(() => {
    return activeInvitations.map((inv) => ({
      ...inv,
      effectiveStatus: getEffectiveInvitationStatus(inv),
    }));
  }, [activeInvitations]);

  const filteredInvitations = useMemo(() => {
    if (invFilter === 'All') return normalizedInvitations;
    return normalizedInvitations.filter((inv) => inv.effectiveStatus === invFilter);
  }, [normalizedInvitations, invFilter]);

  const portalAndAllSubmissions = useMemo(() => {
    const portalFirst = checkIns.filter(
      (c) => c.source === 'patient-portal' || Boolean(c.invitationId)
    );
    const list = portalFirst.length > 0 ? portalFirst : checkIns;
    return list.filter((c) => {
      if (reviewFilter === 'All') return true;
      if (reviewFilter === 'Contact Requested') return c.contactRequested;
      return c.reviewStatus === reviewFilter;
    });
  }, [checkIns, reviewFilter]);

  const pendingPortalCount = checkIns.filter(
    (c) =>
      (c.source === 'patient-portal' || Boolean(c.invitationId)) &&
      c.reviewStatus === 'Awaiting Clinic Review'
  ).length;

  return (
    <div className="space-y-6">
      {/* Top Grid: Generate Secure Invitation + Security Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Create Patient Check-In Invitation
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Generate a single-use, time-limited check-in link for {clinicName}. Only a
                cryptographic hash is stored on the server; patient names are never placed in URLs.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-teal-50 text-teal-800 border border-teal-200 shrink-0">
              <ShieldCheck className="w-3.5 h-3.5" />
              Token-Hashed
            </span>
          </div>

          <form onSubmit={handleGenerate} className="mt-5 space-y-4">
            {formError && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800"
              >
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{formError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Select Patient
                </label>
                <select
                  value={selectedPatientId}
                  onChange={(e) => setSelectedPatientId(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                >
                  {patients.length === 0 && <option value="">No patients available</option>}
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.id})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Select Follow-Up Appointment
                </label>
                <select
                  value={selectedAppointmentId}
                  onChange={(e) => setSelectedAppointmentId(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                >
                  {patientAppointments.length === 0 ? (
                    <option value="">No active appointments for this patient</option>
                  ) : (
                    patientAppointments.map((apt) => (
                      <option key={apt.id} value={apt.id}>
                        {apt.date} · {apt.time} — {apt.doctorName} ({apt.status})
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Link Expiration Date
                </label>
                <input
                  type="date"
                  value={expirationDate}
                  min={addDaysIso(1)}
                  max={addDaysIso(90)}
                  onChange={(e) => setExpirationDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {[3, 7, 14].map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => setExpirationDate(addDaysIso(days))}
                    className="px-3 py-2 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors"
                  >
                    +{days} days
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
              <p className="text-[11px] text-slate-500">
                Includes the 5 clinician-approved non-diagnostic check-in questions.
              </p>
              <button
                type="submit"
                disabled={creating || !selectedPatientId || !selectedAppointmentId}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors"
              >
                {creating ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Generating Link...</span>
                  </>
                ) : (
                  <>
                    <Link2 className="w-4 h-4" />
                    <span>Generate Check-In Link</span>
                  </>
                )}
              </button>
            </div>
          </form>

          {generatedInvite && (
            <div className="mt-5 p-4 rounded-xl bg-teal-50/70 border border-teal-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-teal-950">
                  One-Time Invitation Link Ready for {generatedInvite.patientName}
                </div>
                <span className="text-[11px] text-teal-800 font-medium">
                  Expires {generatedInvite.expiresAt.slice(0, 10)} · ID{' '}
                  {generatedInvite.invitationId}
                </span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  value={generatedInvite.url}
                  aria-label="Generated patient portal link"
                  className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-teal-300 rounded-lg text-slate-700 select-all"
                />
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-teal-300 text-teal-900 hover:bg-teal-100 rounded-lg transition-colors shrink-0"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Link</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onPreviewPortalToken(generatedInvite.rawToken)}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-teal-700 text-white hover:bg-teal-800 rounded-lg transition-colors shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Open Patient Portal</span>
                </button>
              </div>
              <p className="text-[11px] text-teal-900">
                Save or copy this link now—for security, the raw token is never stored and cannot
                be retrieved later.
              </p>
            </div>
          )}
        </div>

        {/* Security & Workflow Overview Card */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <ShieldCheck className="w-4 h-4 text-teal-700" />
            <span>Portal Security Controls</span>
          </div>
          <ul className="space-y-2.5 text-xs text-slate-600">
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>256-bit cryptographic tokens generated server-side; only SHA-256 hashes persist in Firestore.</span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>Unauthenticated patients never query Firestore directly and cannot read clinic rosters.</span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>Transactional single-use enforcement blocks duplicate submissions, expired links, and revoked tokens.</span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>Coordination-only questions—zero automated diagnosis, treatment advice, or risk scoring.</span>
            </li>
          </ul>
          <div className="pt-3 border-t border-slate-100 grid grid-cols-2 gap-3 text-center">
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-lg font-bold text-slate-900">
                {normalizedInvitations.filter((i) => i.effectiveStatus === 'Created').length}
              </div>
              <div className="text-[11px] text-slate-500">
                Active Links
                {browseAllInvitations
                  ? ' (this page)'
                  : invitationsTruncated
                  ? ' (loaded)'
                  : ''}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-lg font-bold text-amber-700">{pendingPortalCount}</div>
              <div className="text-[11px] text-slate-500">Awaiting Review</div>
            </div>
          </div>
        </div>
      </div>

      {/* Invitation Status Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Check-In Invitations ({filteredInvitations.length}
              {browseAllInvitations
                ? ' on page'
                : invitationsTruncated
                ? ' in loaded window'
                : ''}
              )
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Track link lifecycle across Created, Submitted, Expired, and Revoked states.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(['All', 'Created', 'Submitted', 'Expired', 'Revoked'] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setInvFilter(status)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                  invFilter === status
                    ? 'bg-navy-900 text-white border-navy-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {status}
              </button>
            ))}
            {loadInvitationsPage && (invitationsTruncated || browseAllInvitations) && (
              <button
                type="button"
                onClick={() => setBrowseAllInvitations((prev) => !prev)}
                className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap"
              >
                {browseAllInvitations ? 'Live View' : 'Browse All Pages'}
              </button>
            )}
          </div>
        </div>
        {invitationsTruncated && !browseAllInvitations && (
          <div
            role="status"
            className="mx-5 mt-4 px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg"
          >
            More than 100 portal invitations exist in Firestore. Live view shows the first 100
            records — click <span className="font-semibold">Browse All Pages</span> to page
            through all invitations.
          </div>
        )}
        {browseAllInvitations && loadInvitationsPage && (
          <div
            role="status"
            className="mx-5 mt-4 px-3 py-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg"
          >
            <span className="font-semibold">Browse All Pages (Page {invPager.pageNumber}):</span>{' '}
            {invFilter === 'Expired'
              ? 'Expired status is computed client-side from Created invitations on this page (page-local filter).'
              : invFilter === 'All'
              ? 'Creation-date sorting is page-local within each Firestore cursor page.'
              : `Status "${invFilter}" queries Cloud Firestore across pages and resets to Page 1 when changed. Creation-date sorting is page-local.`}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="px-5 py-3">Patient</th>
                <th className="px-5 py-3">Appointment & Doctor</th>
                <th className="px-5 py-3">Created</th>
                <th className="px-5 py-3">Expires</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredInvitations.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                    {browseAllInvitations && invPager.loading
                      ? 'Loading invitations page from Cloud Firestore...'
                      : 'No invitations match the selected filter. Generate a secure check-in link above to begin.'}
                  </td>
                </tr>
              ) : (
                filteredInvitations.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5">
                      <button
                        type="button"
                        onClick={() => onSelectPatient(inv.patientId)}
                        className="font-semibold text-navy-900 hover:text-teal-700"
                      >
                        {inv.patientName}
                      </button>
                      <div className="text-[11px] text-slate-500">{inv.id}</div>
                    </td>
                    <td className="px-5 py-3.5 text-slate-700">
                      <div className="flex items-center gap-1.5 font-medium">
                        <CalendarClock className="w-3.5 h-3.5 text-teal-700" />
                        <span>
                          {inv.appointmentDate} · {inv.appointmentTime}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">{inv.doctorName}</div>
                    </td>
                    <td className="px-5 py-3.5 text-slate-600">{inv.createdAtLabel}</td>
                    <td className="px-5 py-3.5 text-slate-600">
                      {inv.expiresAt.slice(0, 10)}
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-medium border ${
                          INVITATION_STATUS_STYLES[inv.effectiveStatus]
                        }`}
                      >
                        {inv.effectiveStatus}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      {inv.effectiveStatus === 'Created' ? (
                        <button
                          type="button"
                          disabled={revokingId === inv.id}
                          onClick={() => handleRevoke(inv.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg disabled:opacity-50"
                        >
                          {revokingId === inv.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Ban className="w-3.5 h-3.5" />
                          )}
                          <span>Revoke</span>
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">
                          {inv.effectiveStatus === 'Submitted' && inv.submittedAtLabel
                            ? `Submitted ${inv.submittedAtLabel}`
                            : inv.effectiveStatus === 'Revoked' && inv.revokedAtLabel
                            ? `Revoked ${inv.revokedAtLabel}`
                            : 'Closed'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {browseAllInvitations && loadInvitationsPage && (
          <PaginationControls
            pageNumber={invPager.pageNumber}
            itemCountOnPage={invPager.items.length}
            hasPrevious={invPager.hasPrevious}
            hasNext={invPager.hasNext}
            loading={invPager.loading}
            error={invPager.error}
            itemLabel="invitations"
            note={
              invFilter === 'All'
                ? 'Sorted by creation date descending within each Firestore cursor page (page-local sorting).'
                : invFilter === 'Expired'
                ? 'Queries Created invitations across pages, then filters Expired entries on the current page (page-local).'
                : `Status filter "${invFilter}" queries Cloud Firestore across pages and resets to Page 1 when changed. Creation-date sorting is page-local.`
            }
            onPrevious={() => void invPager.loadPrevious()}
            onNext={() => void invPager.loadNext()}
            onRetry={() => invPager.retry()}
          />
        )}
      </div>

      {/* Dedicated Doctor Review Section (Part D) */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Patient Portal Submission Review Queue
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Review patient-submitted responses, prioritize clinic contact requests, and mark
              submissions as Reviewed.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenPortalReview && (
              <button
                type="button"
                onClick={onOpenPortalReview}
                className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap"
              >
                Open Pending Portal Review
              </button>
            )}
            <div className="flex flex-wrap gap-1.5">
              {(
                ['Awaiting Clinic Review', 'Contact Requested', 'Reviewed', 'All'] as const
              ).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setReviewFilter(tab)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                    reviewFilter === tab
                      ? 'bg-navy-900 text-white border-navy-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>
        </div>

        {portalAndAllSubmissions.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            No patient submissions match the "{reviewFilter}" view.
          </div>
        ) : (
          <div className="space-y-4">
            {portalAndAllSubmissions.map((sub) => (
              <div
                key={sub.id}
                className="border border-slate-200 rounded-xl p-4 sm:p-5 bg-slate-50/40 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectPatient(sub.patientId)}
                        className="text-sm font-semibold text-navy-900 hover:text-teal-700"
                      >
                        {sub.patientName}
                      </button>
                      <span className="px-2 py-0.5 text-[11px] font-medium rounded bg-teal-50 text-teal-800 border border-teal-200">
                        {sub.source === 'patient-portal' ? 'Patient Portal' : 'Staff Check-In'}
                      </span>
                      {sub.contactRequested && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200">
                          <PhoneCall className="w-3 h-3" />
                          Contact Requested ({sub.preferredContactMethod})
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 mt-1">
                      Submitted: <strong className="text-slate-700">{sub.submittedAt}</strong>
                      {sub.appointmentDate && (
                        <> · Appointment: {sub.appointmentDate}</>
                      )}
                      {sub.doctorName && <> · {sub.doctorName}</>}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {sub.reviewStatus === 'Awaiting Clinic Review' ? (
                      <button
                        type="button"
                        onClick={() => onMarkReviewed(sub.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
                      >
                        <ClipboardCheck className="w-3.5 h-3.5" />
                        <span>Mark as Reviewed</span>
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Reviewed
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs bg-white border border-slate-200 rounded-lg p-3.5">
                  <div>
                    <div className="text-[11px] font-medium text-slate-500">
                      1. How patient has been feeling
                    </div>
                    <div className="font-semibold text-slate-800 mt-0.5">{sub.feeling}</div>
                  </div>
                  <div>
                    <div className="text-[11px] font-medium text-slate-500">
                      3. Recommended monitoring tasks
                    </div>
                    <div className="font-semibold text-slate-800 mt-0.5">
                      {sub.completedCareTasks}
                    </div>
                  </div>
                  <div className="md:col-span-2">
                    <div className="text-[11px] font-medium text-slate-500">
                      2. Concerns for doctor review
                    </div>
                    <div className="text-slate-700 mt-0.5">
                      {sub.concernsForDoctor || 'No concerns reported.'}
                    </div>
                  </div>
                  {(sub.additionalNotes || sub.customAnswers?.additional_notes) && (
                    <div className="md:col-span-2">
                      <div className="text-[11px] font-medium text-slate-500">
                        5. Additional notes for doctor
                      </div>
                      <div className="text-slate-700 mt-0.5">
                        {sub.additionalNotes || sub.customAnswers?.additional_notes}
                      </div>
                    </div>
                  )}
                </div>

                {sub.reviewStatus === 'Reviewed' && sub.reviewedBy && (
                  <div className="text-[11px] text-slate-500">
                    Reviewed by {sub.reviewedBy}
                    {sub.reviewedAt ? ` on ${sub.reviewedAt}` : ''}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
