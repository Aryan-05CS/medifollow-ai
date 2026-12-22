import React, { useEffect, useState } from 'react';
import { CheckCircle2, ClipboardCheck, ShieldAlert } from 'lucide-react';
import { CheckInSubmission, Patient, QuestionnaireQuestion } from '../types';
import { type CursorPageResult } from '../utils/collectionPagination';
import { useClinicCursorPagination } from '../hooks/useClinicCursorPagination';
import { PaginationControls } from './PaginationControls';
import { StatusIndicator } from './StatusIndicator';

interface PatientCheckInViewProps {
  patients: Patient[];
  checkIns: CheckInSubmission[];
  questions: QuestionnaireQuestion[];
  clinicName: string;
  clinicId?: string;
  checkInsTruncated?: boolean;
  loadCheckInsPage?: (params: {
    cursor: unknown | null;
    pageSize?: number;
  }) => Promise<CursorPageResult<CheckInSubmission, unknown>>;
  onSubmitCheckIn: (submission: {
    patientId: string;
    feeling: CheckInSubmission['feeling'];
    concernsForDoctor: string;
    completedCareTasks: CheckInSubmission['completedCareTasks'];
    contactRequested: boolean;
    preferredContactMethod: CheckInSubmission['preferredContactMethod'];
    lastScheduledVisit: string;
    customAnswers: Record<string, string>;
  }) => void;
  onMarkReviewed: (checkInId: string) => void;
  onSelectPatient: (patientId: string) => void;
}

export const PatientCheckInView: React.FC<PatientCheckInViewProps> = ({
  patients,
  checkIns,
  questions,
  clinicName,
  clinicId,
  checkInsTruncated = false,
  loadCheckInsPage,
  onSubmitCheckIn,
  onMarkReviewed,
  onSelectPatient,
}) => {
  const [activeTab, setActiveTab] = useState<'preview' | 'queue'>('preview');
  const [browseAllMode, setBrowseAllMode] = useState(false);

  const compareCheckInsDesc = React.useCallback(
    (a: CheckInSubmission, b: CheckInSubmission) =>
      b.submittedAt.localeCompare(a.submittedAt) || a.id.localeCompare(b.id),
    []
  );

  const pager = useClinicCursorPagination<CheckInSubmission, unknown>({
    enabled: Boolean(activeTab === 'queue' && browseAllMode && loadCheckInsPage),
    clinicId,
    filterKey: 'all',
    compareFn: compareCheckInsDesc,
    fetchPage: loadCheckInsPage,
  });

  const displayedCheckIns = browseAllMode && loadCheckInsPage ? pager.items : checkIns;
  const [patientId, setPatientId] = useState(patients[0]?.id ?? '');
  const [feeling, setFeeling] = useState<CheckInSubmission['feeling']>('Feeling well');
  const [concernsForDoctor, setConcernsForDoctor] = useState('');
  const [completedCareTasks, setCompletedCareTasks] =
    useState<CheckInSubmission['completedCareTasks']>('Yes, all tasks');
  const [contactRequested, setContactRequested] = useState(false);
  const [preferredContactMethod, setPreferredContactMethod] =
    useState<CheckInSubmission['preferredContactMethod']>('Phone Call');
  const [lastScheduledVisit, setLastScheduledVisit] = useState('');
  const [customAnswers, setCustomAnswers] = useState<Record<string, string>>({});
  const [submittedNotice, setSubmittedNotice] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!patients.some((p) => p.id === patientId)) {
      setPatientId(patients[0]?.id ?? '');
    }
  }, [patients, patientId]);

  const enabledQuestions = questions.filter((q) => q.enabled);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (!patientId || !patients.some((p) => p.id === patientId)) {
      setErrorMsg('Please select a patient to preview and record a check-in.');
      return;
    }

    onSubmitCheckIn({
      patientId,
      feeling,
      concernsForDoctor: concernsForDoctor.trim(),
      completedCareTasks,
      contactRequested,
      preferredContactMethod: contactRequested
        ? preferredContactMethod
        : 'No Contact Needed',
      lastScheduledVisit,
      customAnswers,
    });

    setConcernsForDoctor('');
    setCustomAnswers({});
    setSubmittedNotice(true);
    setTimeout(() => setSubmittedNotice(false), 6000);
  };

  return (
    <div className="space-y-5">
      {/* Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setActiveTab('preview')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'preview'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Patient Form Preview
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('queue')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
              activeTab === 'queue'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Submitted Check-Ins (
            {browseAllMode
              ? `Page ${pager.pageNumber}`
              : checkInsTruncated
              ? `${checkIns.length} loaded`
              : checkIns.length}
            )
          </button>
        </div>

        <span className="text-xs text-slate-500">
          Questions are configurable in Settings · Non-diagnostic care coordination only
        </span>
      </div>

      {activeTab === 'preview' ? (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Staff Preview Controls */}
          <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Staff Preview Controls
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Simulate a patient submitting their pre-visit check-in questionnaire.
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Preview As Patient
              </label>
              <select
                value={patientId}
                onChange={(e) => {
                  setPatientId(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                disabled={patients.length === 0}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                {patients.length === 0 ? (
                  <option value="">No patients available</option>
                ) : (
                  patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.id})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 space-y-1.5">
              <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                <span>Clinical Safety Guardrail</span>
              </div>
              <p className="leading-relaxed">
                This questionnaire never interprets symptoms, provides medical advice, or
                recommends treatment changes. Submissions route directly to clinic staff for
                review.
              </p>
            </div>
          </div>

          {/* Patient-Facing Preview Form */}
          <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="bg-navy-900 text-white px-6 py-5">
              <div className="text-xs text-teal-200 font-medium">{clinicName}</div>
              <h2 className="text-lg font-semibold mt-0.5">
                Pre-Visit Patient Check-In
              </h2>
              <p className="text-xs text-slate-300 mt-1">
                Please share a brief update before your follow-up so our care team can prepare
                for your visit.
              </p>
            </div>

            <form onSubmit={handleSubmit} noValidate className="p-6 space-y-5">
              {errorMsg && (
                <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700">
                  {errorMsg}
                </div>
              )}

              {submittedNotice && (
                <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900 space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    <span>Check-in recorded for clinic staff review</span>
                  </div>
                  <p>
                    Thank you. Your responses have been added to the clinic review queue. This
                    form does not provide medical advice—if you have an urgent health concern,
                    please contact the clinic directly or emergency services.
                  </p>
                </div>
              )}

              {enabledQuestions.map((q, idx) => {
                if (q.fieldKey === 'feeling') {
                  return (
                    <div key={q.id} className="space-y-2">
                      <label className="block text-sm font-medium text-slate-900">
                        {idx + 1}. {q.prompt}
                      </label>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        {(
                          ['Feeling well', 'Minor concerns', 'Needs staff check-in'] as const
                        ).map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => setFeeling(opt)}
                            className={`px-3.5 py-2.5 text-xs font-medium rounded-lg border text-left transition-colors ${
                              feeling === opt
                                ? 'border-teal-600 bg-teal-50 text-teal-900'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                }

                if (q.fieldKey === 'concernsForDoctor') {
                  return (
                    <div key={q.id} className="space-y-1.5">
                      <label className="block text-sm font-medium text-slate-900">
                        {idx + 1}. {q.prompt}
                      </label>
                      <textarea
                        rows={3}
                        maxLength={1000}
                        value={concernsForDoctor}
                        onChange={(e) => setConcernsForDoctor(e.target.value)}
                        placeholder="Share topics, scheduling questions, or items to discuss at your visit..."
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                      />
                    </div>
                  );
                }

                if (q.fieldKey === 'completedCareTasks') {
                  return (
                    <div key={q.id} className="space-y-2">
                      <label className="block text-sm font-medium text-slate-900">
                        {idx + 1}. {q.prompt}
                      </label>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        {(['Yes, all tasks', 'Partially completed', 'Not yet'] as const).map(
                          (opt) => (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => setCompletedCareTasks(opt)}
                              className={`px-3.5 py-2.5 text-xs font-medium rounded-lg border text-left transition-colors ${
                                completedCareTasks === opt
                                  ? 'border-teal-600 bg-teal-50 text-teal-900'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {opt}
                            </button>
                          )
                        )}
                      </div>
                    </div>
                  );
                }

                if (q.fieldKey === 'contactRequested') {
                  return (
                    <div key={q.id} className="space-y-2.5">
                      <label className="block text-sm font-medium text-slate-900">
                        {idx + 1}. {q.prompt}
                      </label>
                      <div className="flex flex-wrap gap-2.5">
                        <button
                          type="button"
                          onClick={() => setContactRequested(false)}
                          className={`px-4 py-2 text-xs font-medium rounded-lg border transition-colors ${
                            !contactRequested
                              ? 'border-teal-600 bg-teal-50 text-teal-900'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          No, I can wait until my visit
                        </button>
                        <button
                          type="button"
                          onClick={() => setContactRequested(true)}
                          className={`px-4 py-2 text-xs font-medium rounded-lg border transition-colors ${
                            contactRequested
                              ? 'border-amber-600 bg-amber-50 text-amber-900'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          Yes, please have the clinic contact me
                        </button>
                      </div>

                      {contactRequested && (
                        <div className="pt-1">
                          <label className="block text-xs text-slate-600 mb-1">
                            Preferred Contact Method
                          </label>
                          <select
                            value={preferredContactMethod}
                            onChange={(e) =>
                              setPreferredContactMethod(
                                e.target.value as CheckInSubmission['preferredContactMethod']
                              )
                            }
                            className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                          >
                            <option value="Phone Call">Phone Call</option>
                            <option value="Clinic Portal Message">Clinic Portal Message</option>
                          </select>
                        </div>
                      )}
                    </div>
                  );
                }

                if (q.fieldKey === 'lastScheduledVisit') {
                  return (
                    <div key={q.id} className="space-y-1.5">
                      <label className="block text-sm font-medium text-slate-900">
                        {idx + 1}. {q.prompt}
                      </label>
                      <input
                        type="date"
                        value={lastScheduledVisit}
                        onChange={(e) => setLastScheduledVisit(e.target.value)}
                        className="px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                      />
                    </div>
                  );
                }

                return (
                  <div key={q.id} className="space-y-1.5">
                    <label className="block text-sm font-medium text-slate-900">
                      {idx + 1}. {q.prompt}
                    </label>
                    <input
                      type="text"
                      maxLength={500}
                      value={customAnswers[q.id] ?? ''}
                      onChange={(e) =>
                        setCustomAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                      }
                      placeholder="Enter response..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                    />
                  </div>
                );
              })}

              <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4">
                <p className="text-xs text-slate-500">
                  For administrative &amp; care coordination review only. No automated clinical
                  advice.
                </p>
                <button
                  type="submit"
                  disabled={patients.length === 0}
                  className="px-5 py-2.5 text-xs font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                >
                  Submit Test Check-In
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : (
        /* Submitted Check-Ins Queue */
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Patient Check-In Submissions
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Review patient responses and clear items from the awaiting review queue
                </p>
              </div>
              {loadCheckInsPage && (checkInsTruncated || browseAllMode) && (
                <button
                  type="button"
                  onClick={() => setBrowseAllMode((prev) => !prev)}
                  className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap"
                >
                  {browseAllMode ? 'Return to Live View' : 'Browse All Pages'}
                </button>
              )}
            </div>
            {checkInsTruncated && !browseAllMode && (
              <div
                role="status"
                className="px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg"
              >
                More than 100 check-in submissions exist in Firestore. Live view shows the first
                100 records — use <span className="font-semibold">Browse All Pages</span> to
                navigate all submissions.
              </div>
            )}
            {browseAllMode && loadCheckInsPage && (
              <div
                role="status"
                className="px-3 py-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg"
              >
                <span className="font-semibold">Browse All Pages (Page {pager.pageNumber}):</span>{' '}
                Submission-date sorting is page-local within each Firestore cursor page.
              </div>
            )}
          </div>

          {displayedCheckIns.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              {browseAllMode && pager.loading
                ? 'Loading check-in submissions from Cloud Firestore...'
                : 'No check-in submissions recorded yet.'}
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {displayedCheckIns.map((chk) => (
                <div
                  key={chk.id}
                  className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70"
                >
                  <div className="space-y-1.5 flex-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => onSelectPatient(chk.patientId)}
                        className="text-sm font-semibold text-slate-900 hover:text-teal-700"
                      >
                        {chk.patientName}
                      </button>
                      <span className="text-xs font-mono tabular-nums text-slate-500">
                        {chk.submittedAt}
                      </span>
                      <StatusIndicator status={chk.reviewStatus} />
                      {chk.contactRequested && <StatusIndicator status="Contact Requested" />}
                    </div>

                    <div className="text-xs text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
                      <span>Well-being: {chk.feeling}</span>
                      <span>Care tasks: {chk.completedCareTasks}</span>
                      <span className="font-mono tabular-nums">
                        Last visit: {chk.lastScheduledVisit || 'Not specified'}
                      </span>
                    </div>

                    {chk.concernsForDoctor && (
                      <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2 mt-1">
                        {chk.concernsForDoctor}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {chk.reviewStatus === 'Awaiting Clinic Review' ? (
                      <button
                        type="button"
                        onClick={() => onMarkReviewed(chk.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
                      >
                        <ClipboardCheck className="w-3.5 h-3.5" />
                        <span>Mark Reviewed</span>
                      </button>
                    ) : (
                      <span className="text-xs text-slate-500">
                        Reviewed by {chk.reviewedBy}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {browseAllMode && loadCheckInsPage && (
            <PaginationControls
              pageNumber={pager.pageNumber}
              itemCountOnPage={pager.items.length}
              hasPrevious={pager.hasPrevious}
              hasNext={pager.hasNext}
              loading={pager.loading}
              error={pager.error}
              itemLabel="check-ins"
              note="Sorted by submission date descending within each Firestore cursor page."
              onPrevious={() => void pager.loadPrevious()}
              onNext={() => void pager.loadNext()}
              onRetry={() => pager.retry()}
            />
          )}
        </div>
      )}
    </div>
  );
};
