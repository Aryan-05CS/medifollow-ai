import React, { useEffect, useMemo, useState } from 'react';
import { CalendarPlus, CheckCircle2, Pencil, PhoneCall, Search, Trash2, User, X } from 'lucide-react';
import { Appointment, CheckInSubmission, FollowUpStatus, Patient, StaffDoctor } from '../types';
import { StatusIndicator } from './StatusIndicator';

interface FollowUpTrackingViewProps {
  patients: Patient[];
  appointments: Appointment[];
  checkIns: CheckInSubmission[];
  doctors: StaffDoctor[];
  initialFilter?: FollowUpStatus | 'All';
  onSelectPatient: (patientId: string) => void;
  onScheduleForPatient: (patientId: string) => void;
  onUpdatePatientStatus: (patientId: string, status: FollowUpStatus) => void;
  onResolveContactRequest: (patientId: string) => void;
  onMarkCheckInReviewedByPatient: (patientId: string) => void;
  onEditAppointment: (appointment: Appointment) => void;
  onDeleteAppointment: (appointment: Appointment) => void;
}

const TRACKING_STATUSES: Array<FollowUpStatus | 'All'> = [
  'All',
  'Upcoming',
  'Completed',
  'Overdue',
  'Contact Requested',
  'Awaiting Clinic Review',
];

export const FollowUpTrackingView: React.FC<FollowUpTrackingViewProps> = ({
  patients,
  appointments,
  checkIns,
  doctors,
  initialFilter = 'All',
  onSelectPatient,
  onScheduleForPatient,
  onUpdatePatientStatus,
  onResolveContactRequest,
  onMarkCheckInReviewedByPatient,
  onEditAppointment,
  onDeleteAppointment,
}) => {
  const [statusFilter, setStatusFilter] = useState<FollowUpStatus | 'All'>(initialFilter);
  const [searchQuery, setSearchQuery] = useState('');
  const [doctorFilter, setDoctorFilter] = useState('All');

  useEffect(() => {
    setStatusFilter(initialFilter);
  }, [initialFilter]);

  const counts = useMemo(() => {
    return TRACKING_STATUSES.reduce((acc, st) => {
      acc[st] =
        st === 'All' ? patients.length : patients.filter((p) => p.status === st).length;
      return acc;
    }, {} as Record<FollowUpStatus | 'All', number>);
  }, [patients]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return patients.filter((p) => {
      const matchesStatus = statusFilter === 'All' || p.status === statusFilter;
      const matchesDoctor =
        doctorFilter === 'All' || p.assignedDoctorName === doctorFilter;
      const matchesSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.careCategory.toLowerCase().includes(q);
      return matchesStatus && matchesDoctor && matchesSearch;
    });
  }, [patients, statusFilter, doctorFilter, searchQuery]);

  return (
    <div className="space-y-5">
      {/* Status Tabs + Search/Doctor Filter */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {TRACKING_STATUSES.map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap tabular-nums ${
                statusFilter === st
                  ? 'bg-navy-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {st} ({counts[st]})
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
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Follow-Up Status Board
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Track patients, scheduled appointments, overdue outreach, contact requests, and
              review queues
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            Showing {filtered.length} records
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            <p>No sample records match your selected tracking filter.</p>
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
                  <th className="py-3 px-4 whitespace-nowrap">Next Follow-Up &amp; Type</th>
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
                  const activeApt = appointments
                    .filter(
                      (a) =>
                        a.patientId === patient.id &&
                        (a.status === 'Scheduled' || a.status === 'Overdue')
                    )
                    .sort((a, b) => a.date.localeCompare(b.date))[0];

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
                        <div className="font-mono text-xs tabular-nums text-slate-800">
                          {patient.nextFollowUp ?? '—'}
                          {activeApt ? ` · ${activeApt.time}` : ''}
                        </div>
                        {activeApt && (
                          <div className="text-[11px] text-slate-500">
                            {activeApt.type} ({activeApt.reminderStatus})
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                        {patient.preferredChannel} ·{' '}
                        <span className="font-mono tabular-nums">{patient.phone}</span>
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
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Mark Reviewed</span>
                            </button>
                          )}
                          {patient.status === 'Overdue' && (
                            <button
                              type="button"
                              onClick={() => onScheduleForPatient(patient.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-md hover:bg-rose-100 transition-colors"
                            >
                              <CalendarPlus className="w-3 h-3" />
                              <span>Reschedule</span>
                            </button>
                          )}
                          {patient.status === 'Upcoming' && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdatePatientStatus(patient.id, 'Completed')
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 transition-colors"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Complete</span>
                            </button>
                          )}
                          {activeApt && (
                            <>
                              <button
                                type="button"
                                onClick={() => onEditAppointment(activeApt)}
                                className="p-1.5 text-slate-500 hover:text-navy-900 hover:bg-slate-100 rounded-md transition-colors"
                                title="Edit Active Appointment"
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
