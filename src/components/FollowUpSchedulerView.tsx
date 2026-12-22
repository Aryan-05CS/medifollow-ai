import React, { useEffect, useState } from 'react';
import { Bell, CalendarPlus, CheckCircle2, Clock, AlertCircle, RefreshCw, XCircle, Pencil, Trash2 } from 'lucide-react';
import {
  Appointment,
  FollowUpType,
  Patient,
  ReminderLeadTime,
  ReminderStatus,
  RepeatFrequency,
} from '../types';
import {
  addDaysToIsoDate,
  formatReminderLeadTimesSummary,
  getClinicTodayIso,
  resolveClinicTimezone,
} from '../utils/reminderPreferences';
import { computeAppointmentReminderEligibility } from '../utils/reminderEligibility';
import { type CursorPageResult } from '../utils/collectionPagination';
import { useClinicCursorPagination } from '../hooks/useClinicCursorPagination';
import { PaginationControls } from './PaginationControls';
import { StatusIndicator } from './StatusIndicator';

interface FollowUpSchedulerViewProps {
  patients: Patient[];
  appointments: Appointment[];
  preselectedPatientId?: string | null;
  clinicTimezone?: string;
  todayIso?: string;
  reminderLeadTimes?: ReminderLeadTime[];
  upcomingRemindersEnabled?: boolean;
  dispatchingAppointmentId?: string | null;
  clinicId?: string;
  appointmentsTruncated?: boolean;
  loadAppointmentsPage?: (params: {
    cursor: unknown | null;
    pageSize?: number;
    status?: Appointment['status'];
  }) => Promise<CursorPageResult<Appointment, unknown>>;
  onDispatchMockReminder?: (
    appointment: Appointment,
    leadTime: ReminderLeadTime,
    channel?: 'email' | 'sms'
  ) => Promise<void> | void;
  onCreateAppointment: (input: {
    patientId: string;
    date: string;
    time: string;
    type: FollowUpType;
    repeatFrequency: RepeatFrequency;
    reminderStatus: ReminderStatus;
    notes: string;
  }) => void;
  onUpdateReminder: (appointmentId: string, reminderStatus: ReminderStatus) => void;
  onCompleteAppointment: (appointmentId: string) => void;
  onEditAppointment: (appointment: Appointment) => void;
  onDeleteAppointment: (appointment: Appointment) => void;
  onSelectPatient: (patientId: string) => void;
}

type AppointmentFilterTab = 'all' | 'Scheduled' | 'Completed' | 'Overdue' | 'Cancelled' | 'Missed' | 'Rescheduled';

export const FollowUpSchedulerView: React.FC<FollowUpSchedulerViewProps> = ({
  patients,
  appointments,
  preselectedPatientId,
  clinicTimezone,
  todayIso,
  reminderLeadTimes,
  upcomingRemindersEnabled = true,
  dispatchingAppointmentId,
  clinicId,
  appointmentsTruncated = false,
  loadAppointmentsPage,
  onDispatchMockReminder,
  onCreateAppointment,
  onUpdateReminder,
  onCompleteAppointment,
  onEditAppointment,
  onDeleteAppointment,
  onSelectPatient,
}) => {
  const resolvedTz = resolveClinicTimezone(clinicTimezone);
  const activeTodayIso = todayIso ?? getClinicTodayIso(resolvedTz);
  const [patientId, setPatientId] = useState(
    preselectedPatientId || patients[0]?.id || ''
  );
  const [date, setDate] = useState(() => addDaysToIsoDate(activeTodayIso, 6));
  const [time, setTime] = useState('10:30 AM');
  const [type, setType] = useState<FollowUpType>('Routine Follow-Up');
  const [repeatFrequency, setRepeatFrequency] = useState<RepeatFrequency>('Monthly');
  const [reminderStatus, setReminderStatus] = useState<ReminderStatus>('Scheduled');
  const [notes, setNotes] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [activeTab, setActiveTab] = useState<AppointmentFilterTab>('all');
  const [browseAllMode, setBrowseAllMode] = useState(false);

  const compareAppointmentsDesc = React.useCallback(
    (a: Appointment, b: Appointment) =>
      b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
    []
  );

  const fetchAppointmentsWithStatus = React.useCallback(
    (params: { cursor: unknown | null; pageSize?: number }) => {
      if (!loadAppointmentsPage) {
        return Promise.resolve({ items: [], hasMore: false, nextCursor: null });
      }
      return loadAppointmentsPage({
        ...params,
        ...(activeTab !== 'all' ? { status: activeTab } : {}),
      });
    },
    [loadAppointmentsPage, activeTab]
  );

  const pager = useClinicCursorPagination<Appointment, unknown>({
    enabled: Boolean(browseAllMode && loadAppointmentsPage),
    clinicId,
    filterKey: activeTab,
    compareFn: compareAppointmentsDesc,
    fetchPage: loadAppointmentsPage ? fetchAppointmentsWithStatus : undefined,
  });

  const activeAppointments = browseAllMode && loadAppointmentsPage ? pager.items : appointments;

  useEffect(() => {
    if (preselectedPatientId && patients.some((p) => p.id === preselectedPatientId)) {
      setPatientId(preselectedPatientId);
    } else if (!patients.some((p) => p.id === patientId)) {
      setPatientId(patients[0]?.id || '');
    }
  }, [preselectedPatientId, patients, patientId]);

  const allList = [...activeAppointments].sort(compareAppointmentsDesc);
  const scheduledList = activeAppointments.filter((a) => a.status === 'Scheduled');
  const completedList = activeAppointments.filter((a) => a.status === 'Completed');
  const overdueList = activeAppointments.filter((a) => a.status === 'Overdue');
  const cancelledList = activeAppointments.filter((a) => a.status === 'Cancelled');
  const missedList = activeAppointments.filter((a) => a.status === 'Missed');
  const rescheduledList = activeAppointments.filter((a) => a.status === 'Rescheduled');

  const visibleList =
    activeTab === 'all'
      ? allList
      : activeTab === 'Scheduled'
      ? scheduledList
      : activeTab === 'Completed'
      ? completedList
      : activeTab === 'Overdue'
      ? overdueList
      : activeTab === 'Cancelled'
      ? cancelledList
      : activeTab === 'Missed'
      ? missedList
      : rescheduledList;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!patientId || !patients.some((p) => p.id === patientId)) {
      setErrorMsg('Please select a patient before scheduling an appointment.');
      return;
    }
    if (!date) {
      setErrorMsg('Please select a follow-up date.');
      return;
    }

    onCreateAppointment({
      patientId,
      date,
      time,
      type,
      repeatFrequency,
      reminderStatus,
      notes: notes.trim(),
    });

    const pName = patients.find((p) => p.id === patientId)?.name ?? 'Patient';
    setSuccessMsg(
      `Follow-up scheduled for ${pName} on ${date} at ${time}. Patient next follow-up date updated.`
    );
    setNotes('');
    setActiveTab('Scheduled');
    setTimeout(() => setSuccessMsg(''), 4500);
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Create Appointment Form */}
      <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <CalendarPlus className="w-4 h-4 text-teal-700" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Schedule Follow-Up Appointment
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Clinic timezone: {resolvedTz} · Lead times: {formatReminderLeadTimesSummary(reminderLeadTimes)}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-5 space-y-4">
          {errorMsg && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2.5">
              {errorMsg}
            </div>
          )}
          {successMsg && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2.5">
              {successMsg}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Select Patient <span className="text-rose-600">*</span>
            </label>
            <select
              value={patientId}
              onChange={(e) => {
                setPatientId(e.target.value);
                if (errorMsg) setErrorMsg('');
              }}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              disabled={patients.length === 0}
            >
              {patients.length === 0 ? (
                <option value="">No patients available — add a patient first</option>
              ) : (
                patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.id}) · {p.assignedDoctorName}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Follow-Up Date <span className="text-rose-600">*</span>
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Time Slot
              </label>
              <select
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                <option value="09:00 AM">09:00 AM</option>
                <option value="09:30 AM">09:30 AM</option>
                <option value="10:30 AM">10:30 AM</option>
                <option value="11:15 AM">11:15 AM</option>
                <option value="01:30 PM">01:30 PM</option>
                <option value="02:00 PM">02:00 PM</option>
                <option value="03:15 PM">03:15 PM</option>
                <option value="04:00 PM">04:00 PM</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Follow-Up Type
            </label>
            <select
              value={type}
              onChange={(e) => setType(e.target.value as FollowUpType)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            >
              <option value="Routine Follow-Up">Routine Follow-Up</option>
              <option value="A1C Lab Review">A1C Lab Review</option>
              <option value="Care Plan Check-In">Care Plan Check-In</option>
              <option value="Annual Screening Coordination">
                Annual Screening Coordination
              </option>
              <option value="Staff Phone Follow-Up">Staff Phone Follow-Up</option>
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Repeat Frequency
              </label>
              <select
                value={repeatFrequency}
                onChange={(e) => setRepeatFrequency(e.target.value as RepeatFrequency)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                <option value="One-time">One-time</option>
                <option value="Weekly">Weekly</option>
                <option value="Bi-weekly">Bi-weekly</option>
                <option value="Monthly">Monthly</option>
                <option value="Quarterly">Quarterly</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Reminder Workflow Status
              </label>
              <select
                value={reminderStatus}
                onChange={(e) => setReminderStatus(e.target.value as ReminderStatus)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                <option value="Scheduled">Scheduled (Workflow Label)</option>
                <option value="Sent">Sent (Manual Workflow Label Only)</option>
                <option value="Pending">Pending (Workflow Label)</option>
                <option value="Not Configured">Not Configured</option>
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Workflow Label Only — No External Message Sent. Mock dispatch simulations are tracked separately in Reminder Delivery Center.
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Coordination Notes (Optional)
            </label>
            <textarea
              rows={2}
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Confirm pre-visit questionnaire completion or preferred callback time..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            />
          </div>

          <button
            type="submit"
            disabled={patients.length === 0}
            className="w-full py-2.5 px-4 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
          >
            Create Follow-Up Appointment
          </button>
        </form>
      </div>

      {/* Appointments Queue with 7 Status Filters */}
      <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
        <div className="px-5 py-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Follow-Up Appointment Queue
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Filter by lifecycle status, manage reminders, or modify appointments
              </p>
            </div>
            {loadAppointmentsPage && (appointmentsTruncated || browseAllMode) && (
              <button
                type="button"
                onClick={() => setBrowseAllMode((prev) => !prev)}
                className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap"
              >
                {browseAllMode ? 'Return to Live View' : 'Browse All Pages'}
              </button>
            )}
          </div>
          {appointmentsTruncated && !browseAllMode && (
            <div
              role="status"
              className="px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg"
            >
              More than 100 appointments exist in Firestore. Live view shows the first 100
              records — use <span className="font-semibold">Browse All Pages</span> for
              cursor-based Previous / Next navigation.
            </div>
          )}

          {browseAllMode && loadAppointmentsPage && (
            <div
              role="status"
              className="px-3 py-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg"
            >
              <span className="font-semibold">Browse All Pages (Page {pager.pageNumber}):</span>{' '}
              Status tabs filter matching appointments across Cloud Firestore pages. Date sorting is
              page-local within each cursor page; tab totals are hidden here because full
              collection counts are not loaded.
            </div>
          )}

          {/* Filter Tabs for All 7 Statuses */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                {
                  key: 'all',
                  label: browseAllMode ? 'All' : `All (${allList.length})`,
                },
                {
                  key: 'Scheduled',
                  label: browseAllMode ? 'Scheduled' : `Scheduled (${scheduledList.length})`,
                },
                {
                  key: 'Completed',
                  label: browseAllMode ? 'Completed' : `Completed (${completedList.length})`,
                },
                {
                  key: 'Overdue',
                  label: browseAllMode ? 'Overdue' : `Overdue (${overdueList.length})`,
                },
                {
                  key: 'Cancelled',
                  label: browseAllMode ? 'Cancelled' : `Cancelled (${cancelledList.length})`,
                },
                {
                  key: 'Missed',
                  label: browseAllMode ? 'Missed' : `Missed (${missedList.length})`,
                },
                {
                  key: 'Rescheduled',
                  label: browseAllMode ? 'Rescheduled' : `Rescheduled (${rescheduledList.length})`,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                  activeTab === tab.key
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {visibleList.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            {browseAllMode && pager.loading
              ? 'Loading appointments page from Cloud Firestore...'
              : activeAppointments.length === 0
              ? 'No follow-up appointments scheduled yet. Use the form to schedule your first appointment.'
              : `No appointments found for filter "${activeTab}"${browseAllMode ? ' on this page' : ''}.`}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {visibleList.map((apt) => {
              const patient = patients.find((p) => p.id === apt.patientId);
              const eligibility = computeAppointmentReminderEligibility({
                appointment: apt,
                patient,
                clinicTimezone: resolvedTz,
                reminderLeadTimes,
                todayIso: activeTodayIso,
                upcomingRemindersEnabled,
              });
              const isDispatching = dispatchingAppointmentId === apt.id;
              const windowBadgeLabel = eligibility.eligible
                ? eligibility.matchedLeadTime === 'due_today'
                  ? 'Due today window'
                  : eligibility.matchedLeadTime === '24h'
                  ? '24h window'
                  : '48h window'
                : eligibility.reasonCode === 'PATIENT_CONSENT_REQUIRED'
                ? 'No reminder opt-in'
                : eligibility.reasonCode === 'PATIENT_ARCHIVED'
                ? 'Archived patient'
                : eligibility.reasonCode === 'NOTIFICATIONS_DISABLED'
                ? 'Reminders disabled'
                : eligibility.reasonCode === 'OUTSIDE_LEAD_TIME_WINDOW'
                ? 'Outside reminder window'
                : eligibility.reasonCode === 'LEAD_TIME_NOT_ENABLED' ||
                  eligibility.reasonCode === 'LEAD_TIME_DISABLED'
                ? 'Window disabled'
                : eligibility.reasonCode === 'MISSING_CONTACT_DESTINATION'
                ? 'Missing valid contact'
                : eligibility.reasonCode === 'CHANNEL_MISMATCH' ||
                  eligibility.reasonCode === 'UNSUPPORTED_CHANNEL'
                ? 'Unsupported channel'
                : 'Ineligible';

              return (
              <div
                key={apt.id}
                className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => onSelectPatient(apt.patientId)}
                      className="text-sm font-semibold text-slate-900 hover:text-teal-700"
                    >
                      {apt.patientName}
                    </button>
                    <StatusIndicator status={apt.status} />
                  </div>

                  <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 font-mono tabular-nums text-slate-800">
                      <Clock className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                      {apt.date} · {apt.time}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{apt.type}</span>
                    <span aria-hidden="true">·</span>
                    <span>Repeat: {apt.repeatFrequency}</span>
                  </div>

                  <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
                    <span>{apt.doctorName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1">
                      Reminder Workflow: <StatusIndicator status={apt.reminderStatus} />
                      <span className="text-[10px] text-slate-400">(Workflow Label Only)</span>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      title={eligibility.reasonLabel}
                      className={
                        eligibility.eligible && eligibility.inLeadTimeWindow
                          ? 'text-teal-700 font-medium'
                          : eligibility.eligible
                          ? 'text-slate-600'
                          : 'text-amber-700'
                      }
                    >
                      {windowBadgeLabel}
                    </span>
                  </div>

                  {apt.notes && (
                    <p className="text-xs text-slate-500 pt-0.5">{apt.notes}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {apt.status !== 'Completed' && (
                    onDispatchMockReminder ? (
                      <button
                        type="button"
                        disabled={
                          !eligibility.eligible ||
                          !eligibility.matchedLeadTime ||
                          !eligibility.resolvedChannel ||
                          isDispatching
                        }
                        onClick={() => {
                          if (eligibility.matchedLeadTime && eligibility.resolvedChannel) {
                            onDispatchMockReminder(
                              apt,
                              eligibility.matchedLeadTime,
                              eligibility.resolvedChannel
                            );
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 disabled:border-slate-200 transition-colors whitespace-nowrap"
                        title={`${eligibility.reasonLabel} (Simulated Only — No External Message Sent)`}
                      >
                        <Bell className="w-3.5 h-3.5" />
                        <span>
                          {isDispatching
                            ? 'Simulating...'
                            : eligibility.resolvedChannel
                            ? `Mock Dispatch (${eligibility.resolvedChannel === 'sms' ? 'SMS' : 'Email'})`
                            : 'Mock Dispatch'}
                        </span>
                      </button>
                    ) : (
                      !['Cancelled', 'Missed', 'Rescheduled'].includes(apt.status) &&
                      apt.reminderStatus !== 'Sent' && (
                        <button
                          type="button"
                          onClick={() => onUpdateReminder(apt.id, 'Sent')}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap"
                          title="Mark manual workflow label (No External Message Sent)"
                        >
                          <Bell className="w-3.5 h-3.5" />
                          <span>Workflow: Sent</span>
                        </button>
                      )
                    )
                  )}
                  {apt.status !== 'Completed' && apt.status !== 'Cancelled' && (
                    <button
                      type="button"
                      onClick={() => onCompleteAppointment(apt.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors whitespace-nowrap"
                      title="Complete Appointment"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Complete</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onEditAppointment(apt)}
                    className="p-1.5 text-slate-500 hover:text-navy-900 hover:bg-slate-100 rounded-md transition-colors"
                    title="Edit or Reschedule Appointment"
                    aria-label={`Edit appointment for ${apt.patientName}`}
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteAppointment(apt)}
                    className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors"
                    title="Delete Appointment"
                    aria-label={`Delete appointment for ${apt.patientName}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
              );
            })}
          </div>
        )}

        {browseAllMode && loadAppointmentsPage && (
          <PaginationControls
            pageNumber={pager.pageNumber}
            itemCountOnPage={pager.items.length}
            hasPrevious={pager.hasPrevious}
            hasNext={pager.hasNext}
            loading={pager.loading}
            error={pager.error}
            itemLabel="appointments"
            note={
              activeTab === 'all'
                ? 'Sorted by date descending within each Firestore cursor page (page-local sorting).'
                : `Status filter "${activeTab}" queries Cloud Firestore across pages and resets to Page 1 when changed. Date sorting is page-local.`
            }
            onPrevious={() => void pager.loadPrevious()}
            onNext={() => void pager.loadNext()}
            onRetry={() => pager.retry()}
          />
        )}
      </div>
    </div>
  );
};
