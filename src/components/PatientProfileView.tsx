import React, { useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Bell,
  BellOff,
  CalendarPlus,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Loader2,
  Mail,
  Pencil,
  Phone,
  Plus,
  Trash2,
  XCircle,
} from 'lucide-react';
import { ActivityItem, Appointment, CheckInSubmission, Patient } from '../types';
import {
  formatPatientArchiveTimestamp,
  isPatientArchived,
  resolvePatientArchiveActorLabel,
} from '../utils/patientHelpers';
import {
  hasAppointmentScheduledDatePassed,
  isAppointmentDueToday,
} from '../utils/followUpTracking';
import {
  getClinicTodayIso,
  isPatientEligibleForExternalReminders,
  isPatientReminderOptedIn,
} from '../utils/reminderPreferences';
import { StatusIndicator } from './StatusIndicator';

export interface PatientProfileViewProps {
  patient: Patient;
  allPatients: Patient[];
  appointments: Appointment[];
  checkIns: CheckInSubmission[];
  activities?: ActivityItem[];
  activitiesTruncated?: boolean;
  membersTruncated?: boolean;
  clinicTimezone?: string;
  todayIso?: string;
  canManageLifecycle?: boolean;
  isLifecycleBusy?: boolean;
  isReminderConsentBusy?: boolean;
  currentUid?: string | null;
  memberDirectory?: Record<string, { displayName?: string; email?: string }>;
  onBackToList: () => void;
  onSelectPatient: (patientId: string) => void;
  onEditPatient: (patient: Patient) => void;
  onUpdatePatientReminderConsent?: (
    patient: Patient,
    optIn: boolean,
    source?: string
  ) => void | Promise<void>;
  onRequestArchivePatient?: (patient: Patient) => void;
  onRequestRestorePatient?: (patient: Patient) => void;
  onAddNote: (
    patientId: string,
    category: 'Coordination' | 'Scheduling' | 'Administrative',
    text: string
  ) => void;
  onScheduleForPatient: (patientId: string) => void;
  onCompleteAppointment: (appointmentId: string) => void;
  onMarkAppointmentMissed?: (appointmentId: string) => void;
  onEditAppointment: (appointment: Appointment) => void;
  onDeleteAppointment: (appointment: Appointment) => void;
  onMarkCheckInReviewed: (checkInId: string) => void;
}

export const PatientProfileView: React.FC<PatientProfileViewProps> = ({
  patient,
  allPatients,
  appointments,
  checkIns,
  activities = [],
  activitiesTruncated = false,
  membersTruncated = false,
  clinicTimezone,
  todayIso,
  canManageLifecycle = false,
  isLifecycleBusy = false,
  isReminderConsentBusy = false,
  currentUid = null,
  memberDirectory,
  onBackToList,
  onSelectPatient,
  onEditPatient,
  onUpdatePatientReminderConsent,
  onRequestArchivePatient,
  onRequestRestorePatient,
  onAddNote,
  onScheduleForPatient,
  onCompleteAppointment,
  onMarkAppointmentMissed,
  onEditAppointment,
  onDeleteAppointment,
  onMarkCheckInReviewed,
}) => {
  const activeTodayIso = todayIso ?? getClinicTodayIso(clinicTimezone);
  const [noteText, setNoteText] = useState('');
  const [noteError, setNoteError] = useState('');
  const [noteCategory, setNoteCategory] = useState<
    'Coordination' | 'Scheduling' | 'Administrative'
  >('Coordination');
  const [historyFilter, setHistoryFilter] = useState<
    'All' | 'Previous' | 'Completed' | 'Missed' | 'Cancelled' | 'Rescheduled'
  >('All');

  const archived = isPatientArchived(patient);
  const optedIn = isPatientReminderOptedIn(patient);
  const eligibleForReminders = isPatientEligibleForExternalReminders(patient);
  const consentDate = formatPatientArchiveTimestamp(patient.reminderConsentAt);
  const optOutDate = formatPatientArchiveTimestamp(patient.reminderOptOutAt);
  const consentActor = resolvePatientArchiveActorLabel(
    patient.reminderConsentByUid,
    memberDirectory,
    currentUid
  );
  const archiveDate = archived
    ? formatPatientArchiveTimestamp(patient.archivedAt)
    : null;
  const archiveActor = archived
    ? resolvePatientArchiveActorLabel(
        patient.archivedByUid,
        memberDirectory,
        currentUid
      )
    : null;

  const patientAppointments = appointments
    .filter((a) => a.patientId === patient.id)
    .sort((a, b) => b.date.localeCompare(a.date));

  const upcomingAppointments = patientAppointments.filter(
    (a) => a.status === 'Scheduled' || a.status === 'Overdue'
  );
  const pastAppointments = patientAppointments.filter(
    (a) =>
      a.status === 'Completed' ||
      a.status === 'Cancelled' ||
      a.status === 'Missed' ||
      a.status === 'Rescheduled'
  );
  const previousAppointments = patientAppointments.filter(
    (a) =>
      a.date < activeTodayIso ||
      a.status === 'Completed' ||
      a.status === 'Cancelled' ||
      a.status === 'Missed' ||
      a.status === 'Rescheduled'
  );

  const filteredHistoryAppointments =
    historyFilter === 'All'
      ? pastAppointments
      : historyFilter === 'Previous'
      ? previousAppointments
      : pastAppointments.filter((a) => a.status === historyFilter);

  const patientCheckIns = checkIns.filter((c) => c.patientId === patient.id);
  const patientActivities = activities.filter((act) => act.patientId === patient.id);

  const resolveAppointmentActor = (uid?: string | null) =>
    resolvePatientArchiveActorLabel(uid, memberDirectory, currentUid);

  // Build unified chronological follow-up timeline
  const timelineEvents = [
    ...patientAppointments.map((a) => {
      const completedActor = resolveAppointmentActor(a.completedByUid);
      const cancelledActor = resolveAppointmentActor(a.cancelledByUid);
      const updatedActor = resolveAppointmentActor(a.updatedByUid);
      const actorPart =
        a.status === 'Completed' && completedActor
          ? ` · Completed by ${completedActor}`
          : a.status === 'Cancelled' && cancelledActor
          ? ` · Cancelled by ${cancelledActor}`
          : updatedActor
          ? ` · Updated by ${updatedActor}`
          : '';
      return {
        id: `tl-${a.id}`,
        date: a.date,
        title: `${a.type} (${a.status})`,
        detail: `${a.time} · ${a.doctorName} · Repeat: ${a.repeatFrequency}${actorPart}`,
        kind: 'Appointment',
      };
    }),
    ...patientActivities.map((act) => {
      const actActor = resolveAppointmentActor(act.createdByUid);
      return {
        id: `tl-act-${act.id}`,
        date: act.timestamp.split(' ')[0] || act.timestamp,
        title: act.title,
        detail: actActor ? `${act.detail} (Actor: ${actActor})` : act.detail,
        kind: 'Follow-Up Log',
      };
    }),
    ...patientCheckIns.map((c) => ({
      id: `tl-${c.id}`,
      date: c.submittedAt.split(' ')[0],
      title: `Patient Check-In Submitted (${c.reviewStatus})`,
      detail: `Status: ${c.feeling} · Tasks: ${c.completedCareTasks}`,
      kind: 'Check-In',
    })),
    ...patient.clinicNotes.map((n) => ({
      id: `tl-${n.id}`,
      date: n.createdAt,
      title: `${n.category} Note by ${n.author}`,
      detail: n.text,
      kind: 'Note',
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  const handleNoteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteText.trim()) {
      setNoteError('Please enter a coordination note before saving.');
      return;
    }
    setNoteError('');
    onAddNote(patient.id, noteCategory, noteText.trim());
    setNoteText('');
  };

  return (
    <div className="space-y-6">
      {/* Profile Navigation & Patient Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBackToList}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>All Patients</span>
          </button>

          <select
            value={patient.id}
            onChange={(e) => onSelectPatient(e.target.value)}
            aria-label="Switch patient profile"
            className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
          >
            {allPatients.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id} — {p.name}
                {isPatientArchived(p) ? ' (Archived)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onEditPatient(patient)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Pencil className="w-3.5 h-3.5" />
            <span>Edit Patient</span>
          </button>

          {canManageLifecycle && !archived && onRequestArchivePatient && (
            <button
              type="button"
              disabled={isLifecycleBusy}
              onClick={() => onRequestArchivePatient(patient)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              {isLifecycleBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Archive className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{isLifecycleBusy ? 'Archiving...' : 'Archive Patient'}</span>
            </button>
          )}

          {canManageLifecycle && archived && onRequestRestorePatient && (
            <button
              type="button"
              disabled={isLifecycleBusy}
              onClick={() => onRequestRestorePatient(patient)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              {isLifecycleBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ArchiveRestore className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{isLifecycleBusy ? 'Restoring...' : 'Restore Patient'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onScheduleForPatient(patient.id)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap shrink-0"
          >
            <CalendarPlus className="w-4 h-4" />
            <span>Schedule Follow-Up</span>
          </button>
        </div>
      </div>

      {/* Basic Patient Summary Header Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-xl font-bold text-slate-900">{patient.name}</h2>
              <StatusIndicator status={patient.status} />
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono tabular-nums text-slate-700">{patient.id}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">Age {patient.age}</span>
              <span aria-hidden="true">·</span>
              <span>{patient.careCategory}</span>
              <span aria-hidden="true">·</span>
              {archived ? (
                <span className="inline-flex items-center gap-1 font-medium text-amber-800">
                  <Archive className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
                  <span>Record Status: Archived</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Record Status: Active</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
              <Phone className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              {patient.phone}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Mail className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              {patient.email || 'No email on file'}
            </span>
          </div>
        </div>

        {membersTruncated && (
          <div
            role="status"
            className="bg-amber-50/70 border border-amber-200 rounded-lg px-4 py-2.5 text-xs text-amber-900"
          >
            Member directory exceeds 100 loaded records. Staff actor names shown on consent,
            archive, and appointment entries may fall back to member IDs.
          </div>
        )}

        {archived && (
          <div className="bg-amber-50/70 border border-amber-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
            <div className="flex items-center gap-2">
              <Archive className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
              <span>
                This patient record is archived. Historical appointments, check-ins, and
                coordination notes remain preserved.
              </span>
            </div>
            {(archiveDate || archiveActor) && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-amber-900 font-mono tabular-nums">
                {archiveDate && <span>Archived: {archiveDate}</span>}
                {archiveDate && archiveActor && <span aria-hidden="true">·</span>}
                {archiveActor && <span className="font-sans">By: {archiveActor}</span>}
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div>
            <div className="text-xs text-slate-500">Assigned Doctor</div>
            <div className="text-sm font-semibold text-slate-900 mt-0.5">
              {patient.assignedDoctorName}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Last Appointment</div>
            <div className="text-sm font-mono tabular-nums font-medium text-slate-900 mt-0.5">
              {patient.lastAppointment}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Next Follow-Up</div>
            <div className="text-sm font-mono tabular-nums font-medium text-teal-700 mt-0.5">
              {patient.nextFollowUp ?? 'Not scheduled'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Preferred Outreach</div>
            <div className="text-sm font-medium text-slate-900 mt-0.5">
              {patient.preferredChannel}
            </div>
          </div>
        </div>

        {/* External Reminder Consent Status & Opt-In/Opt-Out Controls */}
        <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {optedIn ? (
                <Bell className="w-4 h-4 text-teal-700 shrink-0" aria-hidden="true" />
              ) : (
                <BellOff className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
              )}
              <span className="text-xs font-semibold text-slate-900">
                External Reminder Consent:
              </span>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                  archived
                    ? 'bg-amber-100 text-amber-800'
                    : eligibleForReminders
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-slate-200 text-slate-700'
                }`}
              >
                {archived
                  ? 'Ineligible (Archived)'
                  : optedIn
                  ? 'Opted In'
                  : 'Not Opted In'}
              </span>
            </div>
            <p className="text-[11px] text-slate-600">
              {archived
                ? 'Archived patients are excluded from external reminders.'
                : optedIn
                ? 'Patient explicitly opted in for future external appointment reminders.'
                : 'Consent is required before future external reminders can be sent (never inferred from Preferred Outreach).'}
            </p>
            {(consentDate || optOutDate || patient.reminderConsentSource || consentActor) && (
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                {optedIn && consentDate && <span>Opted in: {consentDate}</span>}
                {!optedIn && optOutDate && <span>Opted out: {optOutDate}</span>}
                {patient.reminderConsentSource && (
                  <span className="font-sans">Source: {patient.reminderConsentSource}</span>
                )}
                {consentActor && <span className="font-sans">By: {consentActor}</span>}
              </div>
            )}
          </div>

          {onUpdatePatientReminderConsent && !archived && (
            <div className="flex items-center gap-2 shrink-0">
              {optedIn ? (
                <button
                  type="button"
                  disabled={isReminderConsentBusy}
                  onClick={() =>
                    onUpdatePatientReminderConsent(patient, false, 'patient-profile-opt-out')
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  <BellOff className="w-3.5 h-3.5" />
                  <span>Withdraw Consent (Opt Out)</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isReminderConsentBusy}
                  onClick={() =>
                    onUpdatePatientReminderConsent(patient, true, 'patient-profile-opt-in')
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>Record Opt-In Consent</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left Column: Upcoming & History + Check-Ins */}
        <div className="xl:col-span-7 space-y-6">
          {/* Upcoming Follow-Ups */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 tabular-nums">
                Upcoming &amp; Active Follow-Ups ({upcomingAppointments.length})
              </h3>
            </div>
            {upcomingAppointments.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">
                No upcoming follow-ups scheduled for this patient.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {upcomingAppointments.map((apt) => {
                  const dueToday = isAppointmentDueToday(apt, activeTodayIso);
                  const datePassed = hasAppointmentScheduledDatePassed(apt, activeTodayIso);
                  const updatedActor = resolveAppointmentActor(apt.updatedByUid);
                  return (
                    <div
                      key={apt.id}
                      className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="text-sm font-medium text-slate-900">{apt.type}</span>
                          <StatusIndicator status={apt.status} />
                          {dueToday && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded">
                              DUE TODAY
                            </span>
                          )}
                          {datePassed && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 bg-rose-100 text-rose-800 rounded">
                              DATE PASSED
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                          {apt.date} · {apt.time} · {apt.doctorName} · {apt.repeatFrequency} · Reminder Workflow:{' '}
                          {apt.reminderStatus} (Workflow Label Only)
                        </div>
                        {updatedActor && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Updated by {updatedActor}
                          </div>
                        )}
                      </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onCompleteAppointment(apt.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Complete</span>
                      </button>
                      {apt.date <= activeTodayIso && onMarkAppointmentMissed && (
                        <button
                          type="button"
                          onClick={() => onMarkAppointmentMissed(apt.id)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-rose-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-rose-50 transition-colors whitespace-nowrap"
                          title="Mark appointment as missed"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Mark Missed</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onEditAppointment(apt)}
                        className="p-1.5 text-slate-500 hover:text-navy-900 hover:bg-slate-100 rounded-md transition-colors"
                        title="Edit Appointment"
                        aria-label={`Edit appointment on ${apt.date}`}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteAppointment(apt)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors"
                        title="Delete Appointment"
                        aria-label={`Delete appointment on ${apt.date}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Check-In History */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900 tabular-nums">
                Patient-Submitted Check-In History ({patientCheckIns.length})
              </h3>
            </div>
            {patientCheckIns.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">
                No check-in questionnaires submitted yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {patientCheckIns.map((chk) => (
                  <div key={chk.id} className="p-5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className="text-xs font-mono tabular-nums text-slate-500">
                          {chk.submittedAt}
                        </span>
                        <StatusIndicator status={chk.reviewStatus} />
                      </div>
                      {chk.reviewStatus === 'Awaiting Clinic Review' && (
                        <button
                          type="button"
                          onClick={() => onMarkCheckInReviewed(chk.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-navy-900 bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200/70 transition-colors whitespace-nowrap"
                        >
                          <ClipboardCheck className="w-3.5 h-3.5" />
                          <span>Mark Reviewed</span>
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-slate-700 bg-slate-50 p-3 rounded-lg">
                      <div>
                        <span className="text-slate-500 block">Well-being</span>
                        <span className="font-medium">{chk.feeling}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Care Tasks</span>
                        <span className="font-medium">{chk.completedCareTasks}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Contact Requested</span>
                        <span className="font-medium">
                          {chk.contactRequested ? chk.preferredContactMethod : 'No'}
                        </span>
                      </div>
                    </div>
                    {chk.concernsForDoctor && (
                      <p className="text-xs text-slate-700 leading-relaxed">
                        <span className="font-medium text-slate-900">Patient Note: </span>
                        {chk.concernsForDoctor}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Appointment History */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-slate-900 tabular-nums">
                Completed &amp; Past Appointment History ({pastAppointments.length})
              </h3>
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { key: 'All', label: `All (${pastAppointments.length})` },
                    { key: 'Previous', label: `Previous (${previousAppointments.length})` },
                    {
                      key: 'Completed',
                      label: `Completed (${pastAppointments.filter((a) => a.status === 'Completed').length})`,
                    },
                    {
                      key: 'Missed',
                      label: `Missed (${pastAppointments.filter((a) => a.status === 'Missed').length})`,
                    },
                    {
                      key: 'Cancelled',
                      label: `Cancelled (${pastAppointments.filter((a) => a.status === 'Cancelled').length})`,
                    },
                    {
                      key: 'Rescheduled',
                      label: `Rescheduled (${pastAppointments.filter((a) => a.status === 'Rescheduled').length})`,
                    },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setHistoryFilter(tab.key)}
                    className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors tabular-nums ${
                      historyFilter === tab.key
                        ? 'bg-navy-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
            {filteredHistoryAppointments.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">
                No appointment records in "{historyFilter}" history view.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredHistoryAppointments.map((apt) => {
                  const completedActor = resolveAppointmentActor(apt.completedByUid);
                  const cancelledActor = resolveAppointmentActor(apt.cancelledByUid);
                  const updatedActor = resolveAppointmentActor(apt.updatedByUid);
                  const completedTs = formatPatientArchiveTimestamp(apt.completedAt);
                  const cancelledTs = formatPatientArchiveTimestamp(apt.cancelledAt);
                  const updatedTs = formatPatientArchiveTimestamp(apt.updatedAt);

                  return (
                    <div
                      key={apt.id}
                      className="px-5 py-3 flex items-center justify-between gap-4 text-xs"
                    >
                      <div>
                        <span className="font-medium text-slate-900">{apt.type}</span>
                        <div className="text-slate-500 mt-0.5 font-mono tabular-nums">
                          {apt.date} · {apt.time} · {apt.doctorName}
                        </div>
                        {(completedTs || completedActor) && (
                          <div className="text-[11px] text-emerald-700 mt-0.5">
                            Completed{completedTs ? ` ${completedTs}` : ''}
                            {completedActor ? ` · By ${completedActor}` : ''}
                          </div>
                        )}
                        {(cancelledTs || cancelledActor) && (
                          <div className="text-[11px] text-rose-700 mt-0.5">
                            Cancelled{cancelledTs ? ` ${cancelledTs}` : ''}
                            {cancelledActor ? ` · By ${cancelledActor}` : ''}
                          </div>
                        )}
                        {!completedActor && !cancelledActor && (updatedActor || updatedTs) && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Updated{updatedTs ? ` ${updatedTs}` : ''}
                            {updatedActor ? ` · By ${updatedActor}` : ''}
                          </div>
                        )}
                        {apt.cancellationReason && (
                          <div className="text-[11px] text-rose-600 mt-0.5">
                            Reason: {apt.cancellationReason}
                          </div>
                        )}
                        {apt.notes && (
                          <div className="text-[11px] text-slate-500 mt-0.5 italic">
                            {apt.notes}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <StatusIndicator status={apt.status} />
                        <button
                          type="button"
                          onClick={() => onEditAppointment(apt)}
                          className="p-1 text-slate-400 hover:text-navy-900 rounded"
                          title="Edit Appointment"
                          aria-label={`Edit appointment on ${apt.date}`}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteAppointment(apt)}
                          className="p-1 text-slate-400 hover:text-rose-600 rounded"
                          title="Delete Appointment"
                          aria-label={`Delete appointment on ${apt.date}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Clinician Notes & Follow-Up Timeline */}
        <div className="xl:col-span-5 space-y-6">
          {/* Clinician Notes */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-slate-400" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Clinician Coordination Notes
                </h3>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {patient.clinicNotes.length}/25
              </span>
            </div>

            {patient.clinicNotes.length >= 25 ? (
              <div className="p-4 border-b border-slate-100 bg-amber-50/70 text-xs text-amber-900 leading-relaxed">
                This patient has reached the 25 embedded coordination note limit. Historical notes
                are preserved and will not be overwritten.
              </div>
            ) : (
              <form
                onSubmit={handleNoteSubmit}
                noValidate
                className="p-5 border-b border-slate-100 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-700">
                    Add Coordination Note
                  </label>
                  <select
                    value={noteCategory}
                    onChange={(e) =>
                      setNoteCategory(
                        e.target.value as 'Coordination' | 'Scheduling' | 'Administrative'
                      )
                    }
                    className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white text-slate-700"
                  >
                    <option value="Coordination">Coordination</option>
                    <option value="Scheduling">Scheduling</option>
                    <option value="Administrative">Administrative</option>
                  </select>
                </div>
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={noteText}
                  onChange={(e) => {
                    setNoteText(e.target.value);
                    if (noteError) setNoteError('');
                  }}
                  placeholder="Record scheduling preferences, outreach outcomes, or visit prep reminders (non-diagnostic)..."
                  className={`w-full px-3 py-2 text-xs border rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 ${
                    noteError ? 'border-rose-400 bg-rose-50/40' : 'border-slate-300'
                  }`}
                />
                {noteError && <p className="text-[11px] text-rose-600">{noteError}</p>}
                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Save Note</span>
                  </button>
                </div>
              </form>
            )}

            <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {patient.clinicNotes.map((note) => (
                <div key={note.id} className="px-5 py-3.5">
                  <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                    <span className="font-medium text-slate-800">
                      {note.author} · {note.category}
                    </span>
                    <span className="font-mono tabular-nums">{note.createdAt}</span>
                  </div>
                  <p className="text-xs text-slate-700 leading-relaxed">{note.text}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Follow-Up Timeline */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 space-y-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Follow-Up Timeline</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Chronological care coordination log
                </p>
              </div>
              {activitiesTruncated && (
                <div
                  role="status"
                  className="px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg"
                >
                  Only the first 50 clinic activity records are loaded in the live window; older
                  activity log entries may not appear in this timeline.
                </div>
              )}
            </div>
            <div className="p-5 space-y-4">
              {timelineEvents.map((ev, index) => (
                <div key={ev.id} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    <div className="w-2 h-2 rounded-full bg-teal-600 mt-1.5 shrink-0" />
                    {index < timelineEvents.length - 1 && (
                      <div className="w-px flex-1 bg-slate-200 my-1" />
                    )}
                  </div>
                  <div className="pb-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono tabular-nums text-slate-500">{ev.date}</span>
                      <span aria-hidden="true" className="text-slate-300">
                        ·
                      </span>
                      <span className="font-medium text-slate-700">{ev.kind}</span>
                    </div>
                    <div className="text-xs font-semibold text-slate-900 mt-0.5">{ev.title}</div>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{ev.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
