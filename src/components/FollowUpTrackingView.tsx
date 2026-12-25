import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Pencil,
  PhoneCall,
  Search,
  Trash2,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { Appointment, CheckInSubmission, FollowUpStatus, Patient, StaffDoctor } from '../types';
import { StatusIndicator } from './StatusIndicator';
import {
  TrackingCategory,
  computeTrackingCategoryCounts,
  hasAppointmentScheduledDatePassed,
  hasPatientFollowUpDatePassed,
  isPatientDueToday,
  isPatientOverdue,
  matchesTrackingCategory,
} from '../utils/followUpTracking';
import { isPatientArchived } from '../utils/patientHelpers';
import {
  getClinicTodayIso,
  isPatientReminderOptedIn,
} from '../utils/reminderPreferences';

export type TrackingFilter = TrackingCategory | FollowUpStatus | 'All';

interface FollowUpTrackingViewProps {
  patients: Patient[];
  appointments: Appointment[];
  checkIns: CheckInSubmission[];
  doctors: StaffDoctor[];
  clinicTimezone?: string;
  todayIso?: string;
  initialFilter?: TrackingFilter;
  patientsTruncated?: boolean;
  appointmentsTruncated?: boolean;
  checkInsTruncated?: boolean;
  onSelectPatient: (patientId: string) => void;
  onScheduleForPatient: (patientId: string) => void;
  onUpdatePatientStatus: (patientId: string, status: FollowUpStatus) => void;
  onResolveContactRequest: (patientId: string) => void;
  onMarkCheckInReviewedByPatient: (patientId: string) => void;
  onMarkAppointmentMissed?: (appointmentId: string) => void;
  onEditAppointment: (appointment: Appointment) => void;
  onDeleteAppointment: (appointment: Appointment) => void;
}

const TRACKING_CATEGORIES: TrackingCategory[] = [
  'All',
  'Due Today',
  'Upcoming',
  'Overdue',
  'Missed',
  'Contact Requested',
  'Awaiting Clinic Review',
  'Completed',
];

export const FollowUpTrackingView: React.FC<FollowUpTrackingViewProps> = ({
  patients,
  appointments,
  checkIns,
  doctors,
  clinicTimezone,
  todayIso,
  initialFilter = 'All',
  patientsTruncated = false,
  appointmentsTruncated = false,
  checkInsTruncated = false,
  onSelectPatient,
  onScheduleForPatient,
  onUpdatePatientStatus,
  onResolveContactRequest,
  onMarkCheckInReviewedByPatient,
  onMarkAppointmentMissed,
  onEditAppointment,
  onDeleteAppointment,
}) => {
  const activeTodayIso = todayIso ?? getClinicTodayIso(clinicTimezone);
  const [statusFilter, setStatusFilter] = useState<TrackingCategory>(
    (initialFilter as TrackingCategory) || 'All'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [doctorFilter, setDoctorFilter] = useState('All');

  useEffect(() => {
    if (initialFilter) {
      setStatusFilter(initialFilter as TrackingCategory);
    }
  }, [initialFilter]);

  const counts = useMemo(() => {
    return computeTrackingCategoryCounts(patients, appointments, activeTodayIso);
  }, [patients, appointments, activeTodayIso]);

  const categoryCountMap: Record<TrackingCategory, number> = {
    All: counts.all,
    'Due Today': counts.dueToday,
    Upcoming: counts.upcoming,
    Overdue: counts.overdue,
    Missed: counts.missed,
    'Contact Requested': counts.contactRequested,
    'Awaiting Clinic Review': counts.awaitingReview,
    Completed: counts.completed,
  };

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return patients.filter((p) => {
      const matchesCategory = matchesTrackingCategory(
        statusFilter,
        p,
        appointments,
        activeTodayIso
      );
      const matchesDoctor =
        doctorFilter === 'All' || p.assignedDoctorName === doctorFilter;
      const matchesSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.careCategory.toLowerCase().includes(q);
      return matchesCategory && matchesDoctor && matchesSearch;
    });
  }, [patients, appointments, statusFilter, doctorFilter, searchQuery, activeTodayIso]);

  const truncatedSources = [
    patientsTruncated ? 'patients' : null,
    appointmentsTruncated ? 'appointments' : null,
    checkInsTruncated ? 'check-ins' : null,
  ].filter(Boolean) as string[];

  return (
    <div className="space-y-5">
      {truncatedSources.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-2.5 px-4 py-3 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="leading-relaxed">
            <span className="font-semibold">Partial tracking totals:</span> Category counts and
            displayed rows reflect only the currently loaded Firestore records (
            {truncatedSources.join(', ')} exceed the live loaded window). These figures are not
            complete clinic-wide totals—load additional records in the corresponding list view to
            inspect all items.
          </p>
        </div>
      )}

      {/* Status Category Tabs + Search/Doctor Filter */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {TRACKING_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setStatusFilter(cat)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap tabular-nums ${
                statusFilter === cat
                  ? 'bg-navy-900 text-white font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {cat} ({categoryCountMap[cat]})
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-2 border-t border-slate-100">
          <div className="relative flex-1 max-w-sm">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter tracking by patient name or ID..."
              className="w-full pl-9 pr-8 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <select
            value={doctorFilter}
            onChange={(e) => setDoctorFilter(e.target.value)}
            aria-label="Filter tracking by assigned doctor"
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
          >
            <option value="All">All Physicians</option>
            {doctors.map((doc) => (
              <option key={doc.id} value={doc.name}>
                {doc.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Tracking Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Follow-Up Status Board
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Track due-today visits, upcoming schedules, overdue outreach, missed appointments, and triage queues
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            Showing {filtered.length} records
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            <p>
              {patients.length === 0
                ? 'No patients are currently registered in this clinic. Add your first patient to begin follow-up tracking.'
                : `No records match your selected tracking filter "${statusFilter}".`}
            </p>
            {(searchQuery || doctorFilter !== 'All' || statusFilter !== 'All') && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('All');
                  setSearchQuery('');
                  setDoctorFilter('All');
                }}
                className="mt-3 px-4 py-2 text-xs font-medium text-teal-700 bg-teal-50 rounded-lg hover:bg-teal-100 transition-colors"
              >
                Reset Tracking Filters
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                  <th className="py-3 px-4 whitespace-nowrap">Patient</th>
                  <th className="py-3 px-4 whitespace-nowrap">Assigned Doctor</th>
                  <th className="py-3 px-4 whitespace-nowrap">Next Follow-Up &amp; Timing</th>
                  <th className="py-3 px-4 whitespace-nowrap">Preferred Contact</th>
                  <th className="py-3 px-4 whitespace-nowrap">Current Status</th>
                  <th className="py-3 px-4 whitespace-nowrap">Latest Check-In</th>
                  <th className="py-3 px-4 whitespace-nowrap text-right">Workflow Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((patient) => {
                  const latestCheckIn = checkIns.find(
                    (c) => c.patientId === patient.id
                  );
                  const patientApts = appointments.filter(
                    (a) => a.patientId === patient.id
                  );
                  const activeApt = patientApts
                    .filter(
                      (a) =>
                        a.status === 'Scheduled' || a.status === 'Overdue'
                    )
                    .sort((a, b) => a.date.localeCompare(b.date))[0];

                  const missedApt = patientApts.find((a) => a.status === 'Missed');
                  const isDueToday = isPatientDueToday(patient, patientApts, activeTodayIso);
                  const isOverdue = isPatientOverdue(patient, patientApts, activeTodayIso);
                  const scheduledDatePassed =
                    Boolean(activeApt && hasAppointmentScheduledDatePassed(activeApt, activeTodayIso));
                  const followUpDatePassed =
                    !activeApt && hasPatientFollowUpDatePassed(patient, activeTodayIso);
                  const archived = isPatientArchived(patient);
                  const optedIn = isPatientReminderOptedIn(patient);

                  return (
                    <tr key={patient.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onSelectPatient(patient.id)}
                          className="font-medium text-slate-900 hover:text-teal-700 text-left"
                        >
                          {patient.name}
                        </button>
                        <div className="text-xs font-mono tabular-nums text-slate-500">
                          {patient.id} · {patient.careCategory}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-700 whitespace-nowrap">
                        {patient.assignedDoctorName}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 font-mono text-xs tabular-nums text-slate-800">
                          <span>{patient.nextFollowUp ?? '—'}</span>
                          {activeApt ? ` · ${activeApt.time}` : ''}
                          {isDueToday && (
                            <span className="text-[10px] font-sans font-bold px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded">
                              DUE TODAY
                            </span>
                          )}
                          {!isDueToday && isOverdue && (
                            <span className="text-[10px] font-sans font-bold px-1.5 py-0.5 bg-rose-100 text-rose-800 rounded">
                              OVERDUE
                            </span>
                          )}
                          {missedApt && !activeApt && (
                            <span className="text-[10px] font-sans font-bold px-1.5 py-0.5 bg-slate-200 text-slate-700 rounded">
                              MISSED
                            </span>
                          )}
                        </div>
                        {activeApt && (
                          <div className="text-[11px] text-slate-500">
                            {scheduledDatePassed
                              ? `Scheduled date passed (${activeApt.date}) · ${activeApt.type}`
                              : `${activeApt.type} (Workflow Label: ${activeApt.reminderStatus})`}
                          </div>
                        )}
                        {followUpDatePassed && (
                          <div className="text-[11px] text-rose-700">
                            Follow-up date passed ({patient.nextFollowUp})
                          </div>
                        )}
                        {!activeApt && missedApt && (
                          <div className="text-[11px] text-slate-500">
                            Marked missed by staff: {missedApt.date} ({missedApt.type})
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                        <div>
                          {patient.preferredChannel} ·{' '}
                          <span className="font-mono tabular-nums">{patient.phone}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {archived
                            ? 'Archived · reminders excluded'
                            : optedIn
                              ? 'Reminder opt-in recorded'
                              : 'No reminder opt-in'}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <StatusIndicator status={patient.status} />
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                        {latestCheckIn
                          ? `${latestCheckIn.submittedAt.split(' ')[0]} (${latestCheckIn.reviewStatus})`
                          : 'None recorded'}
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {patient.status === 'Contact Requested' && (
                            <button
                              type="button"
                              onClick={() => onResolveContactRequest(patient.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-md hover:bg-teal-100 transition-colors"
                              title="Log patient contact completed"
                            >
                              <PhoneCall className="w-3 h-3" />
                              <span>Log Contacted</span>
                            </button>
                          )}
                          {patient.status === 'Awaiting Clinic Review' && (
                            <button
                              type="button"
                              onClick={() => onMarkCheckInReviewedByPatient(patient.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-navy-900 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200 transition-colors"
                              title="Mark questionnaire reviewed"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Mark Reviewed</span>
                            </button>
                          )}
                          {(patient.status === 'Overdue' || isOverdue || (!activeApt && missedApt)) && (
                            <button
                              type="button"
                              onClick={() => onScheduleForPatient(patient.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-md hover:bg-rose-100 transition-colors"
                              title="Reschedule overdue or missed follow-up"
                            >
                              <CalendarPlus className="w-3 h-3" />
                              <span>Reschedule</span>
                            </button>
                          )}
                          {(patient.status === 'Upcoming' || isDueToday) && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdatePatientStatus(patient.id, 'Completed')
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 transition-colors"
                              title="Complete patient follow-up cycle"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Complete</span>
                            </button>
                          )}
                          {activeApt && activeApt.date <= activeTodayIso && onMarkAppointmentMissed && (
                            <button
                              type="button"
                              onClick={() => onMarkAppointmentMissed(activeApt.id)}
                              className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded-md border border-slate-200 transition-colors"
                              title="Mark appointment as missed"
                            >
                              <XCircle className="w-3 h-3 text-slate-400 hover:text-rose-600" />
                              <span>Mark Missed</span>
                            </button>
                          )}
                          {activeApt && (
                            <>
                              <button
                                type="button"
                                onClick={() => onEditAppointment(activeApt)}
                                className="p-1.5 text-slate-500 hover:text-navy-900 hover:bg-slate-100 rounded-md transition-colors"
                                title="Edit or Reschedule Active Appointment"
                                aria-label={`Edit appointment for ${patient.name}`}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeleteAppointment(activeApt)}
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors"
                                title="Delete Active Appointment"
                                aria-label={`Delete appointment for ${patient.name}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => onSelectPatient(patient.id)}
                            className="p-1.5 text-slate-500 hover:text-navy-900 hover:bg-slate-100 rounded-md transition-colors"
                            title="View Patient Profile"
                            aria-label={`View profile for ${patient.name}`}
                          >
                            <User className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
