import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Calendar,
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  Stethoscope,
} from 'lucide-react';
import {
  PublicPortalSession,
  PortalSubmitResponse,
  fetchPublicPortalSession,
  submitPublicPortalCheckIn,
} from '../services/portalClient';
import type { CheckInSubmission } from '../types';
import {
  clearPortalTokenFromAddressBar,
  isValidPortalTokenFormat,
} from '../utils/portalTokenUrl';
import {
  ALLOWED_PORTAL_CONTACT_METHODS,
  ALLOWED_PORTAL_FEELINGS,
  ALLOWED_PORTAL_TASK_STATUSES,
  FriendlyPortalError,
  MAX_ADDITIONAL_NOTES_LENGTH,
  MAX_CONCERNS_LENGTH,
  PortalFormDraft,
  PortalValidationResult,
  mapPortalErrorForPatient,
  validatePortalQuestionnaire,
} from '../utils/portalValidation';

interface PublicPatientPortalViewProps {
  initialToken: string;
  onExitPortal?: () => void;
}

const INITIAL_DRAFT: PortalFormDraft = {
  feeling: '',
  concernsForDoctor: '',
  completedCareTasks: '',
  contactRequested: null,
  preferredContactMethod: 'Phone Call',
  additionalNotes: '',
};

export const PublicPatientPortalView: React.FC<PublicPatientPortalViewProps> = ({
  initialToken,
  onExitPortal,
}) => {
  const [token, setToken] = useState(initialToken);
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<PublicPortalSession | null>(null);
  const [sessionError, setSessionError] = useState<FriendlyPortalError | null>(null);

  const [draft, setDraft] = useState<PortalFormDraft>(INITIAL_DRAFT);
  const [fieldErrors, setFieldErrors] = useState<PortalValidationResult['fieldErrors']>({});
  const [submitError, setSubmitError] = useState<FriendlyPortalError | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmation, setConfirmation] = useState<PortalSubmitResponse | null>(null);

  const submitLockRef = useRef(false);

  const loadSession = useCallback(async (activeToken: string) => {
    if (!activeToken || !isValidPortalTokenFormat(activeToken)) {
      setSessionError(
        mapPortalErrorForPatient({ code: 'INVALID_TOKEN', status: 400 }, 'session')
      );
      setToken('');
      setLoading(false);
      return;
    }

    setLoading(true);
    setSessionError(null);
    try {
      const data = await fetchPublicPortalSession(activeToken);
      setSession(data);
    } catch (err) {
      const mapped = mapPortalErrorForPatient(err, 'session');
      setSessionError(mapped);
      if (mapped.terminal) {
        setToken('');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Capture incoming token into memory, strip address bar immediately, and load session once per initialToken
  useEffect(() => {
    setToken(initialToken);
    setConfirmation(null);
    setSubmitError(null);
    setSession(null);
    setSessionError(null);
    setFieldErrors({});
    setDraft(INITIAL_DRAFT);
    if (typeof window !== 'undefined') {
      clearPortalTokenFromAddressBar(window);
    }
    loadSession(initialToken);
  }, [initialToken, loadSession]);

  // Ensure token state is wiped if component unmounts
  useEffect(() => {
    return () => {
      setToken('');
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || submitting || confirmation) {
      return;
    }

    setSubmitError(null);
    const validation = validatePortalQuestionnaire(draft);
    setFieldErrors(validation.fieldErrors);

    if (!validation.valid || !validation.payload) {
      setSubmitError({
        kind: 'invalid',
        title: 'Please Check Your Answers',
        message: validation.summaryError,
        retryable: false,
        terminal: false,
      });
      return;
    }

    if (!token || !isValidPortalTokenFormat(token)) {
      const invalidErr = mapPortalErrorForPatient(
        { code: 'INVALID_TOKEN', status: 400 },
        'submit'
      );
      setSessionError(invalidErr);
      setToken('');
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const result = await submitPublicPortalCheckIn({
        token,
        ...validation.payload,
      });
      setConfirmation(result);
      // Clear single-use token from memory immediately after confirmed submission
      setToken('');
    } catch (err) {
      const mapped = mapPortalErrorForPatient(err, 'submit');
      setSubmitError(mapped);
      if (mapped.terminal) {
        setToken('');
      }
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const getPrompt = (fieldKey: string, fallback: string) =>
    session?.questionnaire.find((q) => q.fieldKey === fieldKey)?.prompt || fallback;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Compact Top Branding Bar (<= 15% mobile viewport height) */}
      <header className="bg-navy-900 text-white border-b border-white/10 sticky top-0 z-30">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-teal-500/20 border border-teal-400/30 flex items-center justify-center shrink-0">
              <Activity className="w-4 h-4 text-teal-300" aria-hidden="true" />
            </div>
            <span className="font-display font-semibold text-sm tracking-tight whitespace-nowrap">
              MediFollow AI
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0 text-xs text-slate-200">
            <span className="hidden sm:inline-flex items-center gap-1.5 whitespace-nowrap text-slate-300">
              <Lock className="w-3.5 h-3.5 text-teal-300" aria-hidden="true" />
              Single-Use Check-In
            </span>
            {onExitPortal && (
              <button
                type="button"
                onClick={() => {
                  setToken('');
                  onExitPortal();
                }}
                className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10 border border-white/20 rounded-lg transition-colors whitespace-nowrap"
              >
                Clinic Login
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-5">
        {/* Loading State */}
        {loading && (
          <div className="bg-white border border-slate-200 rounded-2xl p-8 sm:p-10 text-center space-y-3">
            <Loader2
              className="w-7 h-7 text-teal-700 animate-spin mx-auto"
              aria-hidden="true"
            />
            <p className="text-sm font-medium text-slate-700">
              Checking your invitation link...
            </p>
          </div>
        )}

        {/* Session Error States (Invalid / Expired / Revoked / Already-Used / Network) */}
        {!loading && sessionError && (
          <section
            role="alert"
            className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 text-center space-y-4"
          >
            <div className="w-12 h-12 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center mx-auto">
              <AlertCircle className="w-6 h-6 text-rose-600" aria-hidden="true" />
            </div>
            <div className="space-y-2">
              <h1 className="text-xl font-bold text-slate-900">{sessionError.title}</h1>
              <p className="text-sm text-slate-600 max-w-md mx-auto leading-relaxed">
                {sessionError.message}
              </p>
            </div>
            {sessionError.retryable && token && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => loadSession(token)}
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-navy-900 hover:bg-navy-800 rounded-xl transition-colors"
                >
                  <RefreshCw className="w-4 h-4" aria-hidden="true" />
                  <span>Try Again</span>
                </button>
              </div>
            )}
            <p className="text-xs text-slate-500 pt-1">
              For urgent medical concerns, contact your clinic directly or call emergency services.
            </p>
          </section>
        )}

        {/* Submission Confirmation Screen */}
        {!loading && !sessionError && confirmation && (
          <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
            <div className="text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-7 h-7 text-emerald-600" aria-hidden="true" />
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
                Check-In Received by Your Clinic
              </h1>
              <p className="text-sm text-slate-600 max-w-lg mx-auto leading-relaxed">
                Thank you. Your check-in has been securely submitted to{' '}
                <strong className="text-slate-900">{confirmation.clinicName}</strong> and is
                waiting for clinic staff review before your visit. A doctor has not reviewed
                your answers yet.
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 sm:p-5 space-y-2.5 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500">Clinic</span>
                <span className="font-semibold text-slate-900">{confirmation.clinicName}</span>
              </div>
              {confirmation.appointmentDate && (
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="text-slate-500">Appointment Date</span>
                  <span className="font-semibold text-slate-900 tabular-nums">
                    {confirmation.appointmentDate}
                  </span>
                </div>
              )}
              {confirmation.doctorName && (
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="text-slate-500">Doctor</span>
                  <span className="font-semibold text-slate-900">{confirmation.doctorName}</span>
                </div>
              )}
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500">Submission Status</span>
                <span className="font-semibold text-teal-800">
                  {confirmation.submissionStatus === 'pending'
                    ? 'Pending clinic review'
                    : confirmation.submissionStatus}
                </span>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500">Submitted At</span>
                <span className="font-medium text-slate-800 tabular-nums">
                  {confirmation.submittedAt}
                </span>
              </div>
              {confirmation.contactRequested && (
                <div className="pt-2.5 border-t border-slate-200 text-xs font-medium text-amber-800">
                  Your request for clinic staff follow-up was included with your check-in.
                </div>
              )}
            </div>

            <p className="text-xs text-center text-slate-500">
              This single-use link is now complete and cannot be submitted again. You may safely
              close this page.
            </p>
          </section>
        )}

        {/* Active Welcome + 5-Question Check-In Form */}
        {!loading && !sessionError && session && !confirmation && (
          <>
            {/* A. Welcome Screen Card */}
            <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-teal-800">
                    {session.clinicName}
                  </div>
                  <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
                    Patient Follow-Up Check-In
                  </h1>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Please complete this short 5-question check-in so your care team can
                    prepare for your upcoming follow-up appointment.
                  </p>
                </div>
                <ShieldCheck
                  className="w-6 h-6 text-teal-700 shrink-0 mt-1"
                  aria-hidden="true"
                />
              </div>

              {(session.appointmentDate || session.doctorName) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-100 text-sm">
                  {session.appointmentDate && (
                    <div className="flex items-center gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                      <Calendar
                        className="w-4 h-4 text-teal-700 shrink-0"
                        aria-hidden="true"
                      />
                      <div>
                        <div className="text-xs text-slate-500">Appointment Date</div>
                        <div className="font-semibold text-slate-900 tabular-nums">
                          {session.appointmentDate}
                        </div>
                      </div>
                    </div>
                  )}
                  {session.doctorName && (
                    <div className="flex items-center gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                      <Stethoscope
                        className="w-4 h-4 text-teal-700 shrink-0"
                        aria-hidden="true"
                      />
                      <div>
                        <div className="text-xs text-slate-500">Care Provider</div>
                        <div className="font-semibold text-slate-900">{session.doctorName}</div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Safety & Privacy Guidance */}
              <div className="bg-navy-50 border border-navy-100 rounded-xl p-4 space-y-2 text-xs text-navy-900 leading-relaxed">
                <div className="flex items-start gap-2.5">
                  <Info className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <p>
                    <strong>Not an Emergency Service:</strong> This check-in shares routine
                    pre-visit updates only. If you feel acutely unwell or need urgent help,
                    contact your doctor directly or call emergency services immediately.
                  </p>
                </div>
                <div className="flex items-start gap-2.5">
                  <Clock className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <p>
                    <strong>Protect Your Privacy:</strong> Do not type your full name, patient
                    ID, phone number, email address, or date of birth into the text boxes below.
                  </p>
                </div>
              </div>
            </section>

            {/* B. Fixed 5-Field Questionnaire Form */}
            <form
              onSubmit={handleSubmit}
              noValidate
              className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-6"
            >
              {submitError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-xs sm:text-sm text-rose-900"
                >
                  <AlertCircle
                    className="w-4 h-4 shrink-0 mt-0.5 text-rose-600"
                    aria-hidden="true"
                  />
                  <div className="space-y-0.5">
                    <div className="font-semibold">{submitError.title}</div>
                    <div>{submitError.message}</div>
                  </div>
                </div>
              )}

              {/* Question 1: feeling (Required) */}
              <fieldset className="space-y-2.5">
                <legend className="text-sm font-semibold text-slate-900">
                  1. {getPrompt('feeling', 'How have you been feeling since your last appointment?')}{' '}
                  <span className="text-rose-600" aria-hidden="true">*</span>
                </legend>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {ALLOWED_PORTAL_FEELINGS.map((option) => {
                    const selected = draft.feeling === option;
                    return (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setDraft((prev) => ({ ...prev, feeling: option }));
                          setFieldErrors((prev) => ({ ...prev, feeling: undefined }));
                        }}
                        className={`min-h-[48px] px-4 py-3 text-sm font-medium rounded-xl border text-left sm:text-center transition-colors ${
                          selected
                            ? 'bg-navy-900 text-white border-navy-900'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {option}
                      </button>
                    );
                  })}
                </div>
                {fieldErrors.feeling && (
                  <p className="text-xs text-rose-700 font-medium">{fieldErrors.feeling}</p>
                )}
              </fieldset>

              {/* Question 2: concernsForDoctor (Optional, max 1000 chars) */}
              <div className="space-y-2">
                <div className="flex items-baseline justify-between gap-2">
                  <label
                    htmlFor="portal-concerns"
                    className="block text-sm font-semibold text-slate-900"
                  >
                    2.{' '}
                    {getPrompt(
                      'concernsForDoctor',
                      'Do you have any concerns you want your doctor to review?'
                    )}
                  </label>
                  <span className="text-xs text-slate-500 tabular-nums shrink-0">
                    {draft.concernsForDoctor.length} / {MAX_CONCERNS_LENGTH}
                  </span>
                </div>
                <textarea
                  id="portal-concerns"
                  rows={3}
                  maxLength={MAX_CONCERNS_LENGTH}
                  value={draft.concernsForDoctor}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDraft((prev) => ({ ...prev, concernsForDoctor: val }));
                    setFieldErrors((prev) => ({ ...prev, concernsForDoctor: undefined }));
                  }}
                  placeholder="Optional: Share questions or non-urgent topics for your doctor (avoid personal names, phone numbers, or IDs)..."
                  className="w-full px-3.5 py-2.5 text-base sm:text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
                {fieldErrors.concernsForDoctor && (
                  <p className="text-xs text-rose-700 font-medium">
                    {fieldErrors.concernsForDoctor}
                  </p>
                )}
              </div>

              {/* Question 3: completedCareTasks (Required) */}
              <fieldset className="space-y-2.5">
                <legend className="text-sm font-semibold text-slate-900">
                  3.{' '}
                  {getPrompt(
                    'completedCareTasks',
                    'Have you completed the monitoring tasks recommended by your doctor?'
                  )}{' '}
                  <span className="text-rose-600" aria-hidden="true">*</span>
                </legend>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {ALLOWED_PORTAL_TASK_STATUSES.map((option) => {
                    const selected = draft.completedCareTasks === option;
                    return (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setDraft((prev) => ({ ...prev, completedCareTasks: option }));
                          setFieldErrors((prev) => ({ ...prev, completedCareTasks: undefined }));
                        }}
                        className={`min-h-[48px] px-4 py-3 text-sm font-medium rounded-xl border text-left sm:text-center transition-colors ${
                          selected
                            ? 'bg-navy-900 text-white border-navy-900'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {option}
                      </button>
                    );
                  })}
                </div>
                {fieldErrors.completedCareTasks && (
                  <p className="text-xs text-rose-700 font-medium">
                    {fieldErrors.completedCareTasks}
                  </p>
                )}
              </fieldset>

              {/* Question 4: contactRequested + preferredContactMethod (Required) */}
              <fieldset className="space-y-3">
                <legend className="text-sm font-semibold text-slate-900">
                  4.{' '}
                  {getPrompt(
                    'contactRequested',
                    'Would you like someone from the clinic to contact you?'
                  )}{' '}
                  <span className="text-rose-600" aria-hidden="true">*</span>
                </legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    aria-pressed={draft.contactRequested === false}
                    onClick={() => {
                      setDraft((prev) => ({
                        ...prev,
                        contactRequested: false,
                        preferredContactMethod: 'No Contact Needed',
                      }));
                      setFieldErrors((prev) => ({
                        ...prev,
                        contactRequested: undefined,
                        preferredContactMethod: undefined,
                      }));
                    }}
                    className={`min-h-[48px] px-4 py-3 text-sm font-medium rounded-xl border transition-colors ${
                      draft.contactRequested === false
                        ? 'bg-navy-900 text-white border-navy-900'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    No, no contact needed
                  </button>
                  <button
                    type="button"
                    aria-pressed={draft.contactRequested === true}
                    onClick={() => {
                      setDraft((prev) => ({
                        ...prev,
                        contactRequested: true,
                        preferredContactMethod:
                          prev.preferredContactMethod === 'Clinic Portal Message'
                            ? 'Clinic Portal Message'
                            : 'Phone Call',
                      }));
                      setFieldErrors((prev) => ({ ...prev, contactRequested: undefined }));
                    }}
                    className={`min-h-[48px] px-4 py-3 text-sm font-medium rounded-xl border transition-colors ${
                      draft.contactRequested === true
                        ? 'bg-teal-700 text-white border-teal-700'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Yes, please contact me
                  </button>
                </div>
                {fieldErrors.contactRequested && (
                  <p className="text-xs text-rose-700 font-medium">
                    {fieldErrors.contactRequested}
                  </p>
                )}

                {draft.contactRequested === true && (
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                    <label
                      htmlFor="portal-contact-method"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Preferred Contact Method
                    </label>
                    <select
                      id="portal-contact-method"
                      value={
                        draft.preferredContactMethod === 'No Contact Needed'
                          ? 'Phone Call'
                          : draft.preferredContactMethod
                      }
                      onChange={(e) => {
                        const val = e.target
                          .value as CheckInSubmission['preferredContactMethod'];
                        setDraft((prev) => ({ ...prev, preferredContactMethod: val }));
                        setFieldErrors((prev) => ({
                          ...prev,
                          preferredContactMethod: undefined,
                        }));
                      }}
                      className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                    >
                      {ALLOWED_PORTAL_CONTACT_METHODS.map((method) => (
                        <option key={method} value={method}>
                          {method}
                        </option>
                      ))}
                    </select>
                    {fieldErrors.preferredContactMethod && (
                      <p className="text-xs text-rose-700 font-medium">
                        {fieldErrors.preferredContactMethod}
                      </p>
                    )}
                  </div>
                )}
              </fieldset>

              {/* Question 5: additionalNotes (Optional, max 500 chars) */}
              <div className="space-y-2">
                <div className="flex items-baseline justify-between gap-2">
                  <label
                    htmlFor="portal-additional-notes"
                    className="block text-sm font-semibold text-slate-900"
                  >
                    5.{' '}
                    {getPrompt(
                      'additionalNotes',
                      'Is there anything else you would like your doctor to know?'
                    )}
                  </label>
                  <span className="text-xs text-slate-500 tabular-nums shrink-0">
                    {draft.additionalNotes.length} / {MAX_ADDITIONAL_NOTES_LENGTH}
                  </span>
                </div>
                <textarea
                  id="portal-additional-notes"
                  rows={3}
                  maxLength={MAX_ADDITIONAL_NOTES_LENGTH}
                  value={draft.additionalNotes}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDraft((prev) => ({ ...prev, additionalNotes: val }));
                    setFieldErrors((prev) => ({ ...prev, additionalNotes: undefined }));
                  }}
                  placeholder="Optional: Scheduling notes or updates for your care team (do not include personal identifiers)..."
                  className="w-full px-3.5 py-2.5 text-base sm:text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
                {fieldErrors.additionalNotes && (
                  <p className="text-xs text-rose-700 font-medium">
                    {fieldErrors.additionalNotes}
                  </p>
                )}
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={submitting || Boolean(confirmation)}
                  className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-60 disabled:cursor-not-allowed rounded-xl transition-colors"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      <span>Submitting Check-In...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" aria-hidden="true" />
                      <span>Submit Check-In</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </>
        )}
      </main>
    </div>
  );
};
