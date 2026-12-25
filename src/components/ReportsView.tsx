import React, { useMemo, useState } from 'react';
import { AlertTriangle, Download, Eye, Printer } from 'lucide-react';
import { Appointment, CheckInSubmission, Patient, StaffDoctor } from '../types';
import {
  isAppointmentDueToday,
  isAppointmentMissed,
  isAppointmentOverdue,
  isAppointmentUpcoming,
} from '../utils/followUpTracking';
import { getClinicTodayIso } from '../utils/reminderPreferences';
import { escapeCsvCell } from '../utils/sanitization';
import { StatusIndicator } from './StatusIndicator';

export type ReportCheckInScope = 'clinic-wide' | 'doctor-filtered' | 'clinic-wide-fallback';

export interface ReportMetrics {
  filteredAppointments: Appointment[];
  filteredPatients: Patient[];
  completed: number;
  overdue: number;
  upcoming: number;
  missed: number;
  totalTrackable: number;
  completionRate: number;
  scopedCheckIns: CheckInSubmission[];
  reviewedCheckIns: number;
  awaitingCheckIns: number;
  checkInScope: ReportCheckInScope;
  checkInScopeLabel: string;
  unlinkedCheckInCount: number;
}

export function computeReportMetrics(params: {
  patients: Patient[];
  appointments: Appointment[];
  checkIns: CheckInSubmission[];
  doctorFilter: string;
  todayIso: string;
}): ReportMetrics {
  const { patients, appointments, checkIns, doctorFilter, todayIso } = params;
  const isAllDoctors = doctorFilter === 'All';

  const filteredAppointments = isAllDoctors
    ? appointments
    : appointments.filter((a) => a.doctorName === doctorFilter);

  const filteredPatients = isAllDoctors
    ? patients
    : patients.filter((p) => p.assignedDoctorName === doctorFilter);

  // Partition appointment metrics into mutually exclusive buckets aligned with followUpTracking.ts
  let completed = 0;
  let overdue = 0;
  let upcoming = 0;
  let missed = 0;

  for (const apt of filteredAppointments) {
    if (apt.status === 'Completed') {
      completed += 1;
    } else if (isAppointmentOverdue(apt, todayIso)) {
      overdue += 1;
    } else if (isAppointmentUpcoming(apt, todayIso) || isAppointmentDueToday(apt, todayIso)) {
      upcoming += 1;
    } else if (isAppointmentMissed(apt)) {
      missed += 1;
    }
  }

  const totalTrackable = completed + overdue + upcoming;
  const completionRate =
    completed + overdue > 0 ? Math.round((completed / (completed + overdue)) * 100) : 0;

  const patientDoctorById = new Map<string, string>();
  for (const patient of patients) {
    const docName = patient.assignedDoctorName?.trim();
    if (docName) {
      patientDoctorById.set(patient.id, docName);
    }
  }

  const appointmentDoctorById = new Map<string, string>();
  for (const apt of appointments) {
    const docName = apt.doctorName?.trim();
    if (docName) {
      appointmentDoctorById.set(apt.id, docName);
    }
  }

  let scopedCheckIns: CheckInSubmission[] = checkIns;
  let checkInScope: ReportCheckInScope = 'clinic-wide';
  let checkInScopeLabel = 'Clinic-wide';
  let unlinkedCheckInCount = 0;

  if (!isAllDoctors) {
    const matched: CheckInSubmission[] = [];
    for (const checkIn of checkIns) {
      const resolvedDoctor =
        checkIn.doctorName?.trim() ||
        (checkIn.appointmentId ? appointmentDoctorById.get(checkIn.appointmentId) : undefined) ||
        patientDoctorById.get(checkIn.patientId) ||
        null;

      if (!resolvedDoctor) {
        unlinkedCheckInCount += 1;
      } else if (resolvedDoctor === doctorFilter) {
        matched.push(checkIn);
      }
    }

    if (unlinkedCheckInCount > 0) {
      // Do not silently drop unlinked check-ins or mislabel partial counts as doctor-filtered.
      scopedCheckIns = checkIns;
      checkInScope = 'clinic-wide-fallback';
      checkInScopeLabel = 'Clinic-wide (doctor link unavailable for some check-ins)';
    } else {
      scopedCheckIns = matched;
      checkInScope = 'doctor-filtered';
      checkInScopeLabel = `Scoped to ${doctorFilter}`;
    }
  }

  const reviewedCheckIns = scopedCheckIns.filter((c) => c.reviewStatus === 'Reviewed').length;
  const awaitingCheckIns = scopedCheckIns.filter(
    (c) => c.reviewStatus === 'Awaiting Clinic Review'
  ).length;

  return {
    filteredAppointments,
    filteredPatients,
    completed,
    overdue,
    upcoming,
    missed,
    totalTrackable,
    completionRate,
    scopedCheckIns,
    reviewedCheckIns,
    awaitingCheckIns,
    checkInScope,
    checkInScopeLabel,
    unlinkedCheckInCount,
  };
}

interface ReportsViewProps {
  clinicName: string;
  patients: Patient[];
  appointments: Appointment[];
  checkIns: CheckInSubmission[];
  doctors: StaffDoctor[];
  clinicTimezone?: string;
  todayIso?: string;
  patientsTruncated?: boolean;
  appointmentsTruncated?: boolean;
  checkInsTruncated?: boolean;
}

export const ReportsView: React.FC<ReportsViewProps> = ({
  clinicName,
  patients,
  appointments,
  checkIns,
  doctors,
  clinicTimezone,
  todayIso,
  patientsTruncated = false,
  appointmentsTruncated = false,
  checkInsTruncated = false,
}) => {
  const activeTodayIso = todayIso ?? getClinicTodayIso(clinicTimezone);
  const [doctorFilter, setDoctorFilter] = useState<string>('All');
  const [showPrintPreview, setShowPrintPreview] = useState(false);

  const {
    filteredPatients,
    completed,
    overdue,
    upcoming,
    missed,
    totalTrackable,
    completionRate,
    scopedCheckIns,
    reviewedCheckIns,
    awaitingCheckIns,
    checkInScope,
    checkInScopeLabel,
  } = useMemo(
    () =>
      computeReportMetrics({
        patients,
        appointments,
        checkIns,
        doctorFilter,
        todayIso: activeTodayIso,
      }),
    [patients, appointments, checkIns, doctorFilter, activeTodayIso]
  );

  const handleExportCsv = () => {
    const headers = [
      'Patient ID',
      'Patient Name',
      'Care Category',
      'Assigned Doctor',
      'Last Visit',
      'Next Follow-Up',
      'Follow-Up Status',
    ];
    const rows = filteredPatients.map((p) => [
      escapeCsvCell(p.id),
      escapeCsvCell(p.name),
      escapeCsvCell(p.careCategory),
      escapeCsvCell(p.assignedDoctorName),
      escapeCsvCell(p.lastAppointment),
      escapeCsvCell(p.nextFollowUp ?? 'Unscheduled'),
      escapeCsvCell(p.status),
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `medifollow-report-${activeTodayIso}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Controls Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4 no-print">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-xs font-medium text-slate-600">Filter by Doctor:</label>
          <select
            value={doctorFilter}
            onChange={(e) => setDoctorFilter(e.target.value)}
            className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white text-slate-800"
          >
            <option value="All">All Clinic Physicians</option>
            {doctors.map((doc) => (
              <option key={doc.id} value={doc.name}>
                {doc.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowPrintPreview(!showPrintPreview)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>{showPrintPreview ? 'Close Preview' : 'Preview Formatted Report'}</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {(patientsTruncated || appointmentsTruncated || checkInsTruncated) && (
        <div
          role="status"
          className="flex items-start gap-2.5 px-4 py-3 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl no-print"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="leading-relaxed">
            <span className="font-semibold">Partial report data:</span> Counts and CSV export
            reflect only the currently loaded Firestore records (
            {[
              patientsTruncated ? 'patients' : null,
              appointmentsTruncated ? 'appointments' : null,
              checkInsTruncated ? 'check-ins' : null,
            ]
              .filter(Boolean)
              .join(', ')}{' '}
            exceed the live window). Load additional records before treating totals as complete.
          </p>
        </div>
      )}

      {/* Report Summary Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Follow-Up Completion</div>
          <div className="text-2xl font-bold font-display tabular-nums text-emerald-700 mt-2">
            {completionRate}%
          </div>
          <div className="w-full h-2 bg-slate-100 rounded-full mt-3 overflow-hidden">
            <div
              className="h-full bg-emerald-600 rounded-full"
              style={{ width: `${completionRate}%` }}
            />
          </div>
          <div className="text-xs text-slate-500 mt-2 tabular-nums">
            {completed} completed vs. {overdue} overdue
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Overdue Visits</div>
          <div className="text-2xl font-bold font-display tabular-nums text-rose-700 mt-2">
            {overdue}
          </div>
          <div className="w-full h-2 bg-slate-100 rounded-full mt-3 overflow-hidden">
            <div
              className="h-full bg-rose-500 rounded-full"
              style={{
                width: `${totalTrackable ? Math.round((overdue / totalTrackable) * 100) : 0}%`,
              }}
            />
          </div>
          <div className="text-xs text-slate-500 mt-2 tabular-nums">
            Past-due or marked overdue{missed > 0 ? ` · ${missed} missed` : ''}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Upcoming / Due Today</div>
          <div className="text-2xl font-bold font-display tabular-nums text-teal-700 mt-2">
            {upcoming}
          </div>
          <div className="w-full h-2 bg-slate-100 rounded-full mt-3 overflow-hidden">
            <div
              className="h-full bg-teal-600 rounded-full"
              style={{
                width: `${totalTrackable ? Math.round((upcoming / totalTrackable) * 100) : 0}%`,
              }}
            />
          </div>
          <div className="text-xs text-slate-500 mt-2">Scheduled today or later</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Patient Check-In Status</div>
          <div className="text-2xl font-bold font-display tabular-nums text-navy-900 mt-2">
            {scopedCheckIns.length}
          </div>
          <div className="text-xs text-slate-600 mt-3 space-y-1 tabular-nums">
            <div>Reviewed by staff: {reviewedCheckIns}</div>
            <div>Awaiting review: {awaitingCheckIns}</div>
            <div
              className={`pt-0.5 text-[11px] ${
                checkInScope === 'clinic-wide-fallback' ? 'text-amber-800 font-medium' : 'text-slate-500'
              }`}
            >
              {checkInScopeLabel}
            </div>
          </div>
        </div>
      </div>

      {/* Formatted Report Preview Sheet */}
      <div
        className={`bg-white border rounded-xl overflow-hidden ${
          showPrintPreview ? 'border-navy-900 shadow-sm' : 'border-slate-200'
        }`}
      >
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 bg-slate-50/50">
          <div>
            <div className="text-xs font-medium text-teal-700">{clinicName}</div>
            <h2 className="text-base font-semibold text-slate-900 mt-0.5">
              Care Coordination Operational Summary Report
            </h2>
          </div>
          <div className="text-right text-xs text-slate-500 font-mono tabular-nums">
            <div>
              Generated: {activeTodayIso}
              {clinicTimezone ? ` (${clinicTimezone})` : ''}
            </div>
            <div>Scope: {doctorFilter}</div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                <th className="py-3 px-4">Patient ID</th>
                <th className="py-3 px-4">Patient Name</th>
                <th className="py-3 px-4">Care Category</th>
                <th className="py-3 px-4">Assigned Doctor</th>
                <th className="py-3 px-4">Last Visit</th>
                <th className="py-3 px-4">Next Follow-Up</th>
                <th className="py-3 px-4">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredPatients.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 px-4 text-center text-sm text-slate-500">
                    No patient records available for this report yet. Add a patient to generate
                    operational summaries.
                  </td>
                </tr>
              ) : (
                filteredPatients.map((p) => (
                  <tr key={p.id}>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-600">{p.id}</td>
                    <td className="py-3 px-4 font-medium text-slate-900">{p.name}</td>
                    <td className="py-3 px-4 text-slate-700">{p.careCategory}</td>
                    <td className="py-3 px-4 text-slate-700">{p.assignedDoctorName}</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-600">
                      {p.lastAppointment}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-800">
                      {p.nextFollowUp ?? '—'}
                    </td>
                    <td className="py-3 px-4">
                      <StatusIndicator status={p.status} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-500">
          Prototype only. Not intended for clinical decision-making.
        </div>
      </div>
    </div>
  );
};
