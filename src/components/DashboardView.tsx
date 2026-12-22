import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarCheck2,
  CheckCircle2,
  ClipboardList,
  Clock,
  PhoneCall,
  Plus,
  Users,
  XCircle,
} from 'lucide-react';
import {
  ActivityItem,
  Appointment,
  CheckInSubmission,
  ModuleId,
  Patient,
} from '../types';
import { getClinicTodayIso } from '../utils/reminderPreferences';
import { FollowUpOverviewChart } from './ClinicCharts';
import { StatusIndicator } from './StatusIndicator';
import type { TrackingFilter } from './FollowUpTrackingView';
import {
  getRecentlyCompletedAppointments,
  hasAppointmentScheduledDatePassed,
  hasPatientFollowUpDatePassed,
  isAppointmentDueToday,
  isAppointmentMissed,
  isAppointmentOverdue,
  isAppointmentUpcoming,
} from '../utils/followUpTracking';

interface DashboardViewProps {
  patients: Patient[];
  appointments: Appointment[];
  checkIns: CheckInSubmission[];
  activities: ActivityItem[];
  clinicTimezone?: string;
  todayIso?: string;
  patientsTruncated?: boolean;
  appointmentsTruncated?: boolean;
  checkInsTruncated?: boolean;
  activitiesTruncated?: boolean;
  onNavigate: (module: ModuleId, filter?: TrackingFilter) => void;
  onSelectPatient: (patientId: string) => void;
  onOpenAddPatient: () => void;
  onMarkCheckInReviewed: (checkInId: string) => void;
  onResolveContactRequest: (patientId: string) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  patients,
  appointments,
  checkIns,
  activities,
  clinicTimezone,
  todayIso,
  patientsTruncated = false,
  appointmentsTruncated = false,
  checkInsTruncated = false,
  activitiesTruncated = false,
  onNavigate,
  onSelectPatient,
  onOpenAddPatient,
  onMarkCheckInReviewed,
  onResolveContactRequest,
}) => {
  const activeTodayIso = todayIso ?? getClinicTodayIso(clinicTimezone);
  const totalPatients = patients.length;
  const followUpsToday = appointments.filter((a) => isAppointmentDueToday(a, activeTodayIso));
  const upcomingAppointments = appointments.filter((a) =>
    isAppointmentUpcoming(a, activeTodayIso)
  );
  const overdueFollowUps = appointments.filter((a) =>
    isAppointmentOverdue(a, activeTodayIso)
  );
  const overdueAppointmentPatientIds = new Set(
    overdueFollowUps.map((a) => a.patientId)
  );
  const overduePatientDateOnly = patients.filter(
    (p) =>
      !overdueAppointmentPatientIds.has(p.id) &&
      hasPatientFollowUpDatePassed(p, activeTodayIso)
  );
  const totalOverdueCount = overdueFollowUps.length + overduePatientDateOnly.length;
  const missedAppointments = appointments.filter((a) => isAppointmentMissed(a));
  const completedCount = appointments.filter((a) => a.status === 'Completed').length;
  const recentlyCompleted = getRecentlyCompletedAppointments(appointments, 4);
  const awaitingReviewCheckIns = checkIns.filter(
    (c) => c.reviewStatus === 'Awaiting Clinic Review'
  );
  const contactRequests = patients.filter((p) => p.status === 'Contact Requested');

  const kpis = [
    {
      label: 'Total Registered Patients',
      value: totalPatients,
      detail: 'Registered clinic roster',
      icon: Users,
      accent: 'text-navy-900',
      onClick: () => onNavigate('patients', 'All'),
    },
    {
      label: 'Due Today',
      value: followUpsToday.length,
      detail: clinicTimezone ? `${activeTodayIso} (${clinicTimezone})` : activeTodayIso,
      icon: CalendarCheck2,
      accent: 'text-teal-700',
      onClick: () => onNavigate('tracking', 'Due Today'),
    },
    {
      label: 'Upcoming Follow-Ups',
      value: upcomingAppointments.length,
      detail: 'Future scheduled visits',
      icon: Clock,
      accent: 'text-teal-700',
      onClick: () => onNavigate('tracking', 'Upcoming'),
    },
    {
      label: 'Overdue Follow-Ups',
      value: totalOverdueCount,
      detail: 'Date passed / marked overdue',
      icon: Clock,
      accent: 'text-rose-700',
      onClick: () => onNavigate('tracking', 'Overdue'),
    },
    {
      label: 'Missed Appointments',
      value: missedAppointments.length,
      detail: 'Marked missed by staff',
      icon: XCircle,
      accent: 'text-slate-700',
      onClick: () => onNavigate('tracking', 'Missed'),
    },
    {
      label: 'Awaiting Clinic Contact',
      value: contactRequests.length,
      detail: 'Callbacks & outreach',
      icon: PhoneCall,
      accent: 'text-amber-700',
      onClick: () => onNavigate('tracking', 'Contact Requested'),
    },
    {
      label: 'Check-Ins Awaiting Review',
      value: awaitingReviewCheckIns.length,
      detail: 'Staff review queue',
      icon: ClipboardList,
      accent: 'text-sky-800',
      onClick: () => onNavigate('tracking', 'Awaiting Clinic Review'),
    },
    {
      label: 'Recently Completed',
      value: completedCount,
      detail: 'Completed follow-ups',
      icon: CheckCircle2,
      accent: 'text-emerald-700',
      onClick: () => onNavigate('tracking', 'Completed'),
    },
  ];

  const truncatedSources = [
    patientsTruncated ? 'patients' : null,
    appointmentsTruncated ? 'appointments' : null,
    checkInsTruncated ? 'check-ins' : null,
  ].filter(Boolean) as string[];

  return (
    <div className="space-y-6">
      {truncatedSources.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-2.5 px-4 py-3 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="leading-relaxed">
            <span className="font-semibold">Partial totals shown:</span> More{' '}
            {truncatedSources.join(', ')} exist in Firestore than are currently loaded in the
            live dashboard window. Use the corresponding list view&apos;s Previous / Next
            pagination controls (or Load More Patients) to browse all records.
          </p>
        </div>
      )}

      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <button
              key={kpi.label}
              type="button"
              onClick={kpi.onClick}
              className="text-left bg-white border border-slate-200 rounded-xl p-4 hover:border-teal-600/50 hover:bg-slate-50/40 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
            >
              <div className="flex items-center justify-between gap-2 mb-3">
                <span className="text-xs font-medium text-slate-500 leading-snug">
                  {kpi.label}
                </span>
                <Icon className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
              </div>
              <div className={`text-2xl font-bold font-display tabular-nums ${kpi.accent}`}>
                {kpi.value}
              </div>
              <div className="text-xs text-slate-500 mt-1 tabular-nums">{kpi.detail}</div>
            </button>
          );
        })}
      </div>

      {/* Main Split: Overview Chart + Today's Schedule */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7">
          <FollowUpOverviewChart
            appointments={appointments}
            todayIso={activeTodayIso}
            totalUpcoming={upcomingAppointments.length}
            totalCompleted={completedCount}
            totalOverdue={totalOverdueCount}
          />
        </div>

        {/* Today's Follow-Ups Panel */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Today&apos;s Follow-Up Schedule
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                {activeTodayIso}
                {clinicTimezone ? ` (${clinicTimezone})` : ''} · {followUpsToday.length} scheduled
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('scheduler')}
              className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-900 whitespace-nowrap"
            >
              <span>Open Scheduler</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {followUpsToday.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              {appointments.length === 0
                ? 'No appointments scheduled yet. Add a patient and schedule your first follow-up.'
                : 'No appointments remaining for today.'}
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {followUpsToday.map((apt) => (
                <div
                  key={apt.id}
                  className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onSelectPatient(apt.patientId)}
                      className="text-sm font-semibold text-slate-900 hover:text-teal-700 truncate block text-left"
                    >
                      {apt.patientName}
                    </button>
                    <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                      <span className="font-mono tabular-nums text-slate-700">{apt.time}</span>
                      <span aria-hidden="true">·</span>
                      <span>{apt.type}</span>
                      <span aria-hidden="true">·</span>
                      <span>{apt.doctorName}</span>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <StatusIndicator status={apt.reminderStatus} />
                    <div className="text-[10px] text-slate-400">Workflow Label Only</div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
            <span className="text-xs text-slate-500">Need to register a new patient?</span>
            <button
              type="button"
              onClick={onOpenAddPatient}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-navy-900 hover:text-teal-700 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Patient</span>
            </button>
          </div>
        </div>
      </div>

      {/* Bottom Split: Action Queue (Check-ins + Overdue + Contact Requests) & Recent Activity */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Clinic Staff Action Queue */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Care Coordination Action Queue
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Overdue visits, contact requests, and check-ins awaiting clinic review
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('tracking', 'All')}
              className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-900 whitespace-nowrap"
            >
              <span>View All Tracking</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-100">
            {contactRequests.map((patient) => (
              <div
                key={`contact-${patient.id}`}
                className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onSelectPatient(patient.id)}
                      className="text-sm font-semibold text-slate-900 hover:text-teal-700"
                    >
                      {patient.name}
                    </button>
                    <StatusIndicator status="Contact Requested" />
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {patient.assignedDoctorName} · Preferred: {patient.preferredChannel} ({patient.phone})
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onResolveContactRequest(patient.id)}
                    className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap"
                  >
                    Mark Contacted
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectPatient(patient.id)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
                  >
                    Profile
                  </button>
                </div>
              </div>
            ))}

            {awaitingReviewCheckIns.map((chk) => (
              <div
                key={chk.id}
                className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onSelectPatient(chk.patientId)}
                      className="text-sm font-semibold text-slate-900 hover:text-teal-700"
                    >
                      {chk.patientName}
                    </button>
                    <StatusIndicator status="Awaiting Clinic Review" />
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 truncate max-w-xl">
                    Check-in ({chk.feeling}): &ldquo;{chk.concernsForDoctor || 'No notes provided'}&rdquo;
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onMarkCheckInReviewed(chk.id)}
                    className="px-3 py-1.5 text-xs font-medium text-navy-900 bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200/70 transition-colors whitespace-nowrap"
                  >
                    Mark Reviewed
                  </button>
                </div>
              </div>
            ))}

            {overdueFollowUps.map((apt) => (
              <div
                key={apt.id}
                className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onSelectPatient(apt.patientId)}
                      className="text-sm font-semibold text-slate-900 hover:text-teal-700"
                    >
                      {apt.patientName}
                    </button>
                    <StatusIndicator status="Overdue" />
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    {hasAppointmentScheduledDatePassed(apt, activeTodayIso)
                      ? `Scheduled date passed (${apt.date})`
                      : `Overdue since ${apt.date}`}{' '}
                    ({apt.type}) · {apt.doctorName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('scheduler')}
                  className="px-3 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 transition-colors whitespace-nowrap shrink-0"
                >
                  Reschedule
                </button>
              </div>
            ))}

            {overduePatientDateOnly.map((patient) => (
              <div
                key={`overdue-pat-${patient.id}`}
                className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onSelectPatient(patient.id)}
                      className="text-sm font-semibold text-slate-900 hover:text-teal-700"
                    >
                      {patient.name}
                    </button>
                    <StatusIndicator status="Overdue" />
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    Follow-up date passed ({patient.nextFollowUp}) · {patient.assignedDoctorName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('scheduler')}
                  className="px-3 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 transition-colors whitespace-nowrap shrink-0"
                >
                  Reschedule
                </button>
              </div>
            ))}

            {missedAppointments.map((apt) => (
              <div
                key={`missed-${apt.id}`}
                className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onSelectPatient(apt.patientId)}
                      className="text-sm font-semibold text-slate-900 hover:text-teal-700"
                    >
                      {apt.patientName}
                    </button>
                    <StatusIndicator status="Missed" />
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    Marked missed {apt.date} ({apt.type}) · {apt.doctorName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('scheduler')}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
                >
                  Reschedule
                </button>
              </div>
            ))}

            {contactRequests.length === 0 &&
              awaitingReviewCheckIns.length === 0 &&
              overdueFollowUps.length === 0 &&
              overduePatientDateOnly.length === 0 &&
              missedAppointments.length === 0 && (
                <div className="p-6 text-center space-y-2.5">
                  <p className="text-sm text-slate-500">
                    {totalPatients === 0 && appointments.length === 0
                      ? 'Your clinic workspace is empty. Add your first patient to start tracking follow-ups.'
                      : 'All follow-up coordination queues are up to date.'}
                  </p>
                  {totalPatients === 0 && (
                    <button
                      type="button"
                      onClick={onOpenAddPatient}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add First Patient</span>
                    </button>
                  )}
                </div>
              )}
          </div>

          {recentlyCompleted.length > 0 && (
            <div className="border-t border-slate-200 bg-slate-50/60 px-5 py-3.5">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-semibold text-slate-700">
                  Recently Completed Follow-Ups
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('tracking', 'Completed')}
                  className="text-xs font-medium text-teal-700 hover:text-teal-900"
                >
                  View Completed
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {recentlyCompleted.map((apt) => (
                  <button
                    key={`completed-${apt.id}`}
                    type="button"
                    onClick={() => onSelectPatient(apt.patientId)}
                    className="text-left bg-white border border-slate-200 rounded-lg px-3 py-2 hover:border-teal-600/40 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900 truncate">
                        {apt.patientName}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-emerald-700 shrink-0">
                        {apt.date}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 truncate mt-0.5">
                      {apt.type} · {apt.doctorName}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Recent Activity Feed */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 space-y-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Recent Clinic Activity</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live log of scheduling, check-ins, and coordination updates
              </p>
            </div>
            {activitiesTruncated && (
              <div
                role="status"
                className="flex items-start gap-2 px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg"
              >
                <AlertTriangle
                  className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <span>
                  Only the first 50 activity records are loaded in the live window; showing up to
                  8 entries here.
                </span>
              </div>
            )}
          </div>
          <div className="divide-y divide-slate-100 max-h-[380px] overflow-y-auto">
            {activities.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">
                No activity history yet. Adding patients, scheduling appointments, and reviewing
                check-ins will appear here.
              </div>
            ) : (
              activities.slice(0, 8).map((item) => (
                <div key={item.id} className="px-5 py-3.5 hover:bg-slate-50/60 transition-colors">
                  <div className="flex items-baseline justify-between gap-2">
                    {item.patientId ? (
                      <button
                        type="button"
                        onClick={() => onSelectPatient(item.patientId!)}
                        className="text-sm font-medium text-slate-900 hover:text-teal-700 text-left"
                      >
                        {item.title}
                      </button>
                    ) : (
                      <span className="text-sm font-medium text-slate-900">{item.title}</span>
                    )}
                    <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                      {item.timestamp}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{item.detail}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
