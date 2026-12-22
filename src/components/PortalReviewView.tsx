import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Inbox,
  Info,
  Loader2,
  PhoneCall,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type { CheckInSubmission, Patient, PortalSubmission } from '../types';
import {
  fetchPendingPortalSubmissions,
  fetchPendingPortalSubmissionsPage,
  requestDismissPortalSubmission,
  requestImportPortalSubmission,
  type DismissPortalSubmissionResponse,
  type ImportPortalSubmissionResponse,
  type PendingPortalSubmissionsPageResponse,
} from '../services/portalClient';
import {
  createInitialPortalReviewState,
  filterPendingSubmissions,
  formatSubmissionTimestamp,
  resolveSelectedSubmission,
  runDismissSubmissionAction,
  runImportSubmissionAction,
  runLoadPendingSubmissions,
  runLoadPendingSubmissionsPage,
  type PortalReviewFilter,
  type PortalReviewState,
} from '../utils/portalReviewController';
import { ConfirmDialog } from './ConfirmDialog';
import { PaginationControls } from './PaginationControls';
import { StatusIndicator } from './StatusIndicator';

export interface PortalReviewViewProps {
  clinicId: string;
  clinicName: string;
  isAuthorizedClinician: boolean;
  patients?: Patient[];
  importedCheckIns?: CheckInSubmission[];
  onNavigateToPatient?: (patientId: string) => void;
  onMarkCheckInReviewed?: (checkInId: string) => void;
  onActionFeedback?: (type: 'success' | 'error', message: string) => void;
  initialState?: PortalReviewState;
  loadPendingSubmissions?: (clinicId: string) => Promise<PortalSubmission[]>;
  loadPendingSubmissionsPage?: (
    clinicId: string,
    opts?: { cursor?: string | null }
  ) => Promise<PendingPortalSubmissionsPageResponse>;
  onImportSubmission?: (params: {
    clinicId: string;
    tokenHash: string;
  }) => Promise<ImportPortalSubmissionResponse>;
  onDismissSubmission?: (params: {
    clinicId: string;
    tokenHash: string;
  }) => Promise<DismissPortalSubmissionResponse>;
}

export const PortalReviewView: React.FC<PortalReviewViewProps> = ({
  clinicId,
  clinicName,
  isAuthorizedClinician,
  patients = [],
  importedCheckIns = [],
  onNavigateToPatient,
  onMarkCheckInReviewed,
  onActionFeedback,
  initialState,
  loadPendingSubmissions,
  loadPendingSubmissionsPage,
  onImportSubmission = requestImportPortalSubmission,
  onDismissSubmission = requestDismissPortalSubmission,
}) => {
  const [state, setState] = useState<PortalReviewState>(() =>
    initialState ?? createInitialPortalReviewState()
  );
  const actionLockRef = useRef(false);
  const loadSeqRef = useRef(0);
  const effectiveFetchPending = loadPendingSubmissions ?? fetchPendingPortalSubmissions;
  const effectiveFetchPendingPage =
    loadPendingSubmissionsPage ??
    (loadPendingSubmissions ? undefined : fetchPendingPortalSubmissionsPage);

  const loadQueue = useCallback(
    async (
      isRefresh = false,
      opts?: { cursor?: string | null; pageIndex?: number }
    ) => {
      const mySeq = loadSeqRef.current + 1;
      loadSeqRef.current = mySeq;
      if (effectiveFetchPendingPage) {
        const targetPageIndex = opts?.pageIndex ?? 0;
        const targetCursor = opts?.cursor ?? null;
        await runLoadPendingSubmissionsPage({
          clinicId,
          isAuthorizedClinician,
          isRefresh,
          cursor: targetCursor,
          pageIndex: targetPageIndex,
          fetchPendingPage: effectiveFetchPendingPage,
          updateState: setState,
          isStale: () => mySeq !== loadSeqRef.current,
        });
        return;
      }
      await runLoadPendingSubmissions({
        clinicId,
        isAuthorizedClinician,
        isRefresh,
        fetchPending: effectiveFetchPending,
        updateState: setState,
      });
    },
    [clinicId, isAuthorizedClinician, effectiveFetchPending, effectiveFetchPendingPage]
  );

  useEffect(() => {
    if (initialState) return;
    void loadQueue(false, { cursor: null, pageIndex: 0 });
  }, [initialState, loadQueue]);

  const filteredSubmissions = useMemo(
    () => filterPendingSubmissions(state.submissions, state.filter),
    [state.submissions, state.filter]
  );

  const selectedSubmission = useMemo(
    () => resolveSelectedSubmission(filteredSubmissions, state.selectedTokenHash),
    [filteredSubmissions, state.selectedTokenHash]
  );

  const contactRequestedCount = useMemo(
    () => state.submissions.filter((s) => s.contactRequested).length,
    [state.submissions]
  );

  const resolvePatientName = useCallback(
    (patientId: string) => patients.find((p) => p.id === patientId)?.name,
    [patients]
  );

  const handleFilterChange = (nextFilter: PortalReviewFilter) => {
    setState((prev) => {
      const nextFiltered = filterPendingSubmissions(prev.submissions, nextFilter);
      const nextSelected = resolveSelectedSubmission(nextFiltered, prev.selectedTokenHash);
      return {
        ...prev,
        filter: nextFilter,
        selectedTokenHash: nextSelected?.tokenHash ?? null,
      };
    });
  };

  const handleImport = async () => {
    if (!selectedSubmission) return;
    const result = await runImportSubmissionAction({
      clinicId,
      tokenHash: selectedSubmission.tokenHash,
      isAuthorizedClinician,
      actionLock: actionLockRef,
      importSubmission: onImportSubmission,
      fetchPending: effectiveFetchPending,
      updateState: setState,
      resolvePatientName,
    });
    if (result && onActionFeedback) {
      onActionFeedback(
        'success',
        `Imported portal submission into check-in ${result.checkInId} (Awaiting Clinic Review).`
      );
    }
  };

  const handleConfirmDismiss = async () => {
    const targetHash = state.confirmDismissTokenHash;
    if (!targetHash) return;
    const result = await runDismissSubmissionAction({
      clinicId,
      tokenHash: targetHash,
      isAuthorizedClinician,
      actionLock: actionLockRef,
      dismissSubmission: onDismissSubmission,
      fetchPending: effectiveFetchPending,
      updateState: setState,
    });
    if (result && onActionFeedback) {
      onActionFeedback('success', 'Dismissed pending portal submission.');
    }
  };

  if (!isAuthorizedClinician || !clinicId) {
    return (
      <section
        aria-label="Portal Review Access Restricted"
        className="bg-white border border-slate-200 rounded-xl p-8 max-w-2xl"
      >
        <div className="flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-slate-900">
              Clinician Authentication Required
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Verified clinician sign-in and active clinic membership are required before
              viewing or importing pending patient submissions.
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Toolbar & Summary Strip */}
      <section
        aria-label="Pending Patient Submissions Overview"
        className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4"
      >
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              Patient Submissions Review Queue
            </h2>
          </div>
          <p className="text-xs text-slate-600">
            Review patient check-ins submitted via {clinicName} portal links, inspect
            read-only answers, and import into clinic check-ins.
          </p>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 pt-1 tabular-nums">
            <span>
              <strong className="text-slate-900">{state.submissions.length}</strong> pending
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-amber-700">{contactRequestedCount}</strong> contact requested
            </span>
            <span aria-hidden="true">·</span>
            <span>Read-only patient answers</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            role="group"
            aria-label="Filter pending submissions"
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
          >
            <button
              type="button"
              onClick={() => handleFilterChange('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                state.filter === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All Pending ({state.submissions.length})
            </button>
            <button
              type="button"
              onClick={() => handleFilterChange('contact-requested')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                state.filter === 'contact-requested'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Contact Requested ({contactRequestedCount})
            </button>
          </div>

          <button
            type="button"
            disabled={state.loading || state.refreshing || state.actionInFlight !== null}
            onClick={() => void loadQueue(true, { cursor: null, pageIndex: 0 })}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${state.refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{state.refreshing ? 'Refreshing...' : 'Refresh Queue'}</span>
          </button>
        </div>
      </section>

      {(state.hasMore || (state.pageIndex ?? 0) > 0) && (
        <div
          role="status"
          className="px-4 py-2.5 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl"
        >
          More pending patient submissions exist beyond this page. The{' '}
          <span className="font-semibold">Contact Requested</span> filter and submitted-date
          sorting apply to the current page (Page {(state.pageIndex ?? 0) + 1}).
        </div>
      )}

      {/* Action Feedback Banner (Success / Conflict / Error) */}
      {state.feedback && (
        <div
          role={state.feedback.type === 'success' ? 'status' : 'alert'}
          className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs ${
            state.feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
              : state.feedback.type === 'conflict'
              ? 'bg-amber-50 border-amber-200 text-amber-950'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            {state.feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  state.feedback.type === 'conflict' ? 'text-amber-700' : 'text-rose-600'
                }`}
                aria-hidden="true"
              />
            )}
            <span className="font-medium leading-relaxed">{state.feedback.message}</span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {state.feedback.type === 'success' &&
              state.feedback.patientId &&
              onNavigateToPatient && (
                <button
                  type="button"
                  onClick={() => onNavigateToPatient(state.feedback!.patientId!)}
                  className="px-3 py-1.5 text-xs font-semibold text-teal-900 bg-white border border-emerald-300 rounded-lg hover:bg-emerald-100/60 transition-colors whitespace-nowrap"
                >
                  Open Patient Profile
                </button>
              )}
            <button
              type="button"
              onClick={() => setState((prev) => ({ ...prev, feedback: null }))}
              className="p-1 rounded hover:bg-black/5 text-current"
              aria-label="Close message"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Load Error State */}
      {state.loadError && (
        <div
          role="alert"
          className="bg-white border border-rose-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Could Not Load Pending Submissions
              </h3>
              <p className="text-xs text-rose-700 mt-0.5">{state.loadError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadQueue(true)}
            className="px-3.5 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
          >
            Try Again
          </button>
        </div>
      )}

      {/* Loading Skeleton State */}
      {state.loading ? (
        <div
          aria-busy="true"
          aria-label="Loading pending patient submissions"
          className="grid grid-cols-1 lg:grid-cols-12 gap-6"
        >
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div
                key={idx}
                className="h-20 rounded-lg border border-slate-100 bg-slate-50 animate-pulse"
              />
            ))}
          </div>
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 h-80 animate-pulse" />
        </div>
      ) : !state.loadError && filteredSubmissions.length === 0 ? (
        /* Empty State */
        <section
          aria-label="No pending patient submissions"
          className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3"
        >
          <div className="w-11 h-11 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
            <Inbox className="w-5 h-5" aria-hidden="true" />
          </div>
          <h3 className="text-sm font-semibold text-slate-900">
            {state.submissions.length === 0
              ? 'No Pending Patient Submissions'
              : 'No Submissions Match This Filter'}
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
            {state.submissions.length === 0
              ? 'All submitted patient portal check-ins for this clinic have been imported or dismissed. New submissions will appear here once patients complete their check-in links.'
              : 'No pending submissions currently request clinic contact. Switch back to All Pending to inspect other submissions.'}
          </p>
          <div className="pt-2 flex items-center justify-center gap-2.5">
            {state.submissions.length > 0 && state.filter !== 'all' && (
              <button
                type="button"
                onClick={() => handleFilterChange('all')}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                Show All Pending
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadQueue(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh Queue</span>
            </button>
          </div>
        </section>
      ) : !state.loadError && selectedSubmission ? (
        /* Populated Master-Detail Workspace */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Submission List */}
          <div
            aria-label="Pending submissions list"
            className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900">
                Pending Queue ({filteredSubmissions.length})
              </h3>
              <span className="text-[11px] text-slate-500">Select a submission to review</span>
            </div>

            <div className="divide-y divide-slate-100">
              {filteredSubmissions.map((sub, index) => {
                const isSelected = selectedSubmission.tokenHash === sub.tokenHash;
                const submittedLabel = formatSubmissionTimestamp(sub.submittedAt);
                return (
                  <button
                    key={sub.tokenHash}
                    id={`portal-submission-item-${index}`}
                    type="button"
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() =>
                      setState((prev) => ({
                        ...prev,
                        selectedTokenHash: sub.tokenHash,
                      }))
                    }
                    className={`w-full text-left px-5 py-4 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600 ${
                      isSelected ? 'bg-navy-50/80' : 'hover:bg-slate-50/80'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            Patient Submission{' '}
                            <span className="font-mono tabular-nums text-slate-500">
                              #{index + 1}
                            </span>
                          </span>
                          {isSelected && (
                            <span className="text-[11px] font-medium text-teal-700">
                              Selected
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5 tabular-nums">
                          <span>Pending Review</span>
                          <span aria-hidden="true">·</span>
                          <span>{submittedLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-700 font-medium">{sub.feeling}</span>
                        </div>
                      </div>
                    </div>

                    {sub.contactRequested ? (
                      <div className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800">
                        <PhoneCall className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
                        <span>Clinic Contact Requested ({sub.preferredContactMethod})</span>
                      </div>
                    ) : (
                      <div className="mt-2 text-[11px] text-slate-500">
                        No clinic contact requested · Linkage verified on import
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
            {(state.hasMore || (state.pageIndex ?? 0) > 0) && (
              <PaginationControls
                pageNumber={(state.pageIndex ?? 0) + 1}
                itemCountOnPage={state.submissions.length}
                hasPrevious={(state.pageIndex ?? 0) > 0}
                hasNext={Boolean(state.hasMore && state.nextCursor)}
                loading={state.loading || state.refreshing}
                error={state.loadError}
                itemLabel="submissions"
                note="Contact Requested filter and submitted-date sorting are page-local."
                onPrevious={() => {
                  const targetIdx = Math.max(0, (state.pageIndex ?? 0) - 1);
                  const targetCursor = (state.pageCursors ?? [null])[targetIdx] ?? null;
                  void loadQueue(false, { cursor: targetCursor, pageIndex: targetIdx });
                }}
                onNext={() => {
                  if (!state.nextCursor) return;
                  void loadQueue(false, {
                    cursor: state.nextCursor,
                    pageIndex: (state.pageIndex ?? 0) + 1,
                  });
                }}
                onRetry={() => {
                  const curIdx = state.pageIndex ?? 0;
                  const curCursor = (state.pageCursors ?? [null])[curIdx] ?? null;
                  void loadQueue(true, { cursor: curCursor, pageIndex: curIdx });
                }}
              />
            )}
          </div>

          {/* Submission Detail View */}
          <section
            aria-label="Selected submission details"
            className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Pending Portal Submission Detail
                </h3>
                <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-1.5 tabular-nums">
                  <span>Status: Pending Import</span>
                  <span aria-hidden="true">·</span>
                  <span>Submitted {formatSubmissionTimestamp(selectedSubmission.submittedAt)}</span>
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-800">
                <ClipboardCheck className="w-4 h-4 text-sky-700" aria-hidden="true" />
                <span>Pending Review</span>
              </span>
            </div>

            <div className="p-6 space-y-6">
              {/* Contact Request Callout (Informational Only, Non-Diagnostic) */}
              {selectedSubmission.contactRequested && (
                <div
                  role="note"
                  className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 flex items-start gap-3"
                >
                  <PhoneCall
                    className="w-4 h-4 text-amber-700 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div className="space-y-1 text-xs">
                    <div className="font-semibold text-amber-950">
                      Patient Requested Clinic Contact ({selectedSubmission.preferredContactMethod})
                    </div>
                    <p className="text-amber-900 leading-relaxed">
                      The patient requested follow-up outreach from clinic staff. This indicator
                      reflects their communication preference only and is not an automated urgency
                      or emergency assessment.
                    </p>
                  </div>
                </div>
              )}

              {/* Read-Only Patient-Submitted Answers */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                  <h4 className="text-xs font-semibold text-slate-900">
                    Patient-Submitted Answers (Read-Only)
                  </h4>
                  <span className="text-[11px] text-slate-500">
                    Preserved verbatim from patient submission
                  </span>
                </div>

                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200/80">
                    <dt className="text-[11px] font-medium text-slate-500">
                      How patient has been feeling
                    </dt>
                    <dd className="mt-1 font-semibold text-slate-900">
                      {selectedSubmission.feeling}
                    </dd>
                  </div>

                  <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200/80">
                    <dt className="text-[11px] font-medium text-slate-500">
                      Recommended monitoring tasks
                    </dt>
                    <dd className="mt-1 font-semibold text-slate-900">
                      {selectedSubmission.completedCareTasks}
                    </dd>
                  </div>

                  <div className="sm:col-span-2 p-3.5 rounded-lg bg-slate-50 border border-slate-200/80">
                    <dt className="text-[11px] font-medium text-slate-500">
                      Clinic contact preference
                    </dt>
                    <dd className="mt-1 font-semibold text-slate-900">
                      {selectedSubmission.contactRequested
                        ? `Contact Requested — ${selectedSubmission.preferredContactMethod}`
                        : 'No Contact Needed'}
                    </dd>
                  </div>

                  <div className="sm:col-span-2 p-3.5 rounded-lg bg-slate-50 border border-slate-200/80">
                    <dt className="text-[11px] font-medium text-slate-500">
                      Concerns for doctor review
                    </dt>
                    <dd className="mt-1 text-slate-800 whitespace-pre-wrap leading-relaxed">
                      {selectedSubmission.concernsForDoctor || 'No concerns reported by patient.'}
                    </dd>
                  </div>

                  <div className="sm:col-span-2 p-3.5 rounded-lg bg-slate-50 border border-slate-200/80">
                    <dt className="text-[11px] font-medium text-slate-500">
                      Additional notes
                    </dt>
                    <dd className="mt-1 text-slate-800 whitespace-pre-wrap leading-relaxed">
                      {selectedSubmission.additionalNotes || 'No additional notes provided.'}
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Clinician Review & Import Linkage Metadata (Distinct from Patient Answers) */}
              <div className="space-y-2.5 pt-2 border-t border-slate-200">
                <h4 className="text-xs font-semibold text-slate-900">
                  Clinician Review &amp; Import Verification
                </h4>
                <div className="flex items-start gap-2.5 text-xs text-slate-600 bg-navy-50/60 border border-navy-100 rounded-lg p-3.5">
                  <Info className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <p className="leading-relaxed">
                    Pending portal submissions store zero patient identifiers. Importing
                    verifies patient and appointment linkage server-side, copies the patient’s
                    answers unchanged into a new clinic check-in with status{' '}
                    <strong className="text-slate-900">Awaiting Clinic Review</strong>, and
                    closes the invitation atomically.
                  </p>
                </div>
              </div>

              {/* Action Controls */}
              <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={state.actionInFlight !== null}
                  onClick={() =>
                    setState((prev) => ({
                      ...prev,
                      confirmDismissTokenHash: selectedSubmission.tokenHash,
                    }))
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-rose-700 bg-white border border-rose-300 rounded-lg hover:bg-rose-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                >
                  {state.actionInFlight === 'dismiss' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      <span>Dismissing...</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Dismiss</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={state.actionInFlight !== null}
                  onClick={() => void handleImport()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                >
                  {state.actionInFlight === 'import' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      <span>Importing...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Import into Check-in</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {/* Recently Imported Portal Check-Ins (Clinician Review Information) */}
      {importedCheckIns.length > 0 && (
        <section
          aria-label="Imported Portal Check-Ins Clinician Review Queue"
          className="bg-white border border-slate-200 rounded-xl overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Imported Portal Check-Ins ({importedCheckIns.length})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Clinician review status for submissions already imported into clinic check-ins.
              </p>
            </div>
          </div>

          <div className="divide-y divide-slate-100">
            {importedCheckIns.slice(0, 10).map((chk) => (
              <div
                key={chk.id}
                className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {onNavigateToPatient ? (
                      <button
                        type="button"
                        onClick={() => onNavigateToPatient(chk.patientId)}
                        className="font-semibold text-navy-900 hover:text-teal-700"
                      >
                        {chk.patientName}
                      </button>
                    ) : (
                      <span className="font-semibold text-slate-900">{chk.patientName}</span>
                    )}
                    <span className="text-slate-400" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-slate-600">{chk.id}</span>
                  </div>
                  <div className="text-slate-500 flex flex-wrap items-center gap-1.5 tabular-nums">
                    <span>Submitted {chk.submittedAt}</span>
                    <span aria-hidden="true">·</span>
                    <span>{chk.feeling}</span>
                    {chk.reviewedBy && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          Reviewed by {chk.reviewedBy}
                          {chk.reviewedAt ? ` on ${chk.reviewedAt}` : ''}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <StatusIndicator status={chk.reviewStatus} />
                  {chk.reviewStatus === 'Awaiting Clinic Review' && onMarkCheckInReviewed && (
                    <button
                      type="button"
                      onClick={() => onMarkCheckInReviewed(chk.id)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors whitespace-nowrap"
                    >
                      Mark Reviewed
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Dismiss Confirmation Dialog */}
      <ConfirmDialog
        isOpen={Boolean(state.confirmDismissTokenHash)}
        title="Dismiss Pending Submission"
        message="Dismiss this pending patient portal submission? Dismissing removes it from the pending review queue without creating a clinic check-in, preserves the patient’s submitted answers unchanged, and does not modify portal invitation records."
        confirmLabel="Confirm Dismiss"
        onConfirm={() => void handleConfirmDismiss()}
        onCancel={() =>
          setState((prev) => ({
            ...prev,
            confirmDismissTokenHash: null,
          }))
        }
      />
    </div>
  );
};
