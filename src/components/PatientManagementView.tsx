import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  CalendarPlus,
  CheckCircle2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  User,
  X,
} from 'lucide-react';
import { CareCategory, FollowUpStatus, Patient } from '../types';
import {
  PatientRecordFilter,
  filterPatientsList,
  formatPatientArchiveTimestamp,
  isPatientArchived,
  resolvePatientArchiveActorLabel,
} from '../utils/patientHelpers';
import { StatusIndicator } from './StatusIndicator';

export interface PatientManagementViewProps {
  patients: Patient[];
  canManageLifecycle?: boolean;
  currentUid?: string | null;
  memberDirectory?: Record<string, { displayName?: string; email?: string }>;
  membersTruncated?: boolean;
  hasMorePatients?: boolean;
  patientsLoading?: boolean;
  patientsLoadingMore?: boolean;
  patientsError?: string | null;
  lifecycleBusyPatientId?: string | null;
  initialRecordFilter?: PatientRecordFilter;
  onLoadMorePatients?: () => void;
  onRetryLoadPatients?: () => void;
  onRefreshPatients?: () => void;
  onSelectPatient: (patientId: string) => void;
  onScheduleForPatient: (patientId: string) => void;
  onOpenAddPatient: () => void;
  onEditPatient: (patient: Patient) => void;
  onRequestArchivePatient?: (patient: Patient) => void;
  onRequestRestorePatient?: (patient: Patient) => void;
}

export const PatientManagementView: React.FC<PatientManagementViewProps> = ({
  patients,
  canManageLifecycle = false,
  currentUid = null,
  memberDirectory,
  membersTruncated = false,
  hasMorePatients = false,
  patientsLoading = false,
  patientsLoadingMore = false,
  patientsError = null,
  lifecycleBusyPatientId = null,
  initialRecordFilter = 'active',
  onLoadMorePatients,
  onRetryLoadPatients,
  onRefreshPatients,
  onSelectPatient,
  onScheduleForPatient,
  onOpenAddPatient,
  onEditPatient,
  onRequestArchivePatient,
  onRequestRestorePatient,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CareCategory | 'All'>('All');
  const [statusFilter, setStatusFilter] = useState<FollowUpStatus | 'All'>('All');
  const [recordFilter, setRecordFilter] = useState<PatientRecordFilter>(initialRecordFilter);

  const activeLoadedCount = useMemo(
    () => patients.filter((p) => !isPatientArchived(p)).length,
    [patients]
  );
  const archivedLoadedCount = useMemo(
    () => patients.filter((p) => isPatientArchived(p)).length,
    [patients]
  );

  const filteredPatients = useMemo(
    () =>
      filterPatientsList(patients, {
        searchQuery,
        categoryFilter,
        statusFilter,
        recordFilter,
      }),
    [patients, searchQuery, categoryFilter, statusFilter, recordFilter]
  );

  const resetAllFilters = () => {
    setSearchQuery('');
    setCategoryFilter('All');
    setStatusFilter('All');
    setRecordFilter('active');
  };

  return (
    <div className="space-y-5">
      {/* Search, Record Lifecycle Filter, and Care Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 flex-1">
            <div className="relative flex-1 max-w-md">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search ID, patient name, phone, or doctor..."
                className="w-full pl-9 pr-8 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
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
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as CareCategory | 'All')}
              aria-label="Filter by diabetes care category"
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            >
              <option value="All">All Care Categories</option>
              <option value="Type 2 Diabetes Care">Type 2 Diabetes Care</option>
              <option value="Type 1 Diabetes Care">Type 1 Diabetes Care</option>
              <option value="Gestational Care">Gestational Care</option>
              <option value="Preventive Metabolic">Preventive Metabolic</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as FollowUpStatus | 'All')}
              aria-label="Filter by follow-up status"
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            >
              <option value="All">All Follow-Up Statuses</option>
              <option value="Upcoming">Upcoming</option>
              <option value="Completed">Completed</option>
              <option value="Overdue">Overdue</option>
              <option value="Contact Requested">Contact Requested</option>
              <option value="Awaiting Clinic Review">Awaiting Clinic Review</option>
            </select>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onRefreshPatients && (
              <button
                type="button"
                disabled={patientsLoading || patientsLoadingMore}
                onClick={onRefreshPatients}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${patientsLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenAddPatient}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span>Add Patient</span>
            </button>
          </div>
        </div>

        {/* Record Lifecycle Segmented Filter */}
        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-slate-500">Record Status:</span>
            <div
              className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
              role="group"
              aria-label="Filter by patient record status"
            >
              {(
                [
                  { id: 'active', label: `Active Patients (${activeLoadedCount})` },
                  { id: 'archived', label: `Archived Patients (${archivedLoadedCount})` },
                  { id: 'all', label: `All Patients (${patients.length})` },
                ] as const
              ).map((tab) => {
                const isSelected = recordFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setRecordFilter(tab.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors tabular-nums whitespace-nowrap shrink-0 ${
                      isSelected
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <span className="text-xs text-slate-500 tabular-nums">
            {hasMorePatients
              ? `${patients.length} loaded · more records available`
              : `${patients.length} total loaded`}
          </span>
        </div>
      </div>

      {/* Patient Directory Error State */}
      {patientsError && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-rose-800"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" aria-hidden="true" />
            <span>{patientsError}</span>
          </div>
          {onRetryLoadPatients && (
            <button
              type="button"
              onClick={onRetryLoadPatients}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-900 bg-white border border-rose-300 rounded-lg hover:bg-rose-100/60 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {/* Patient Directory Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 tabular-nums">
            Patient Roster ({filteredPatients.length} matching of {patients.length} loaded)
          </h2>
          <span className="text-xs text-slate-500">
            Click a patient row to view profile, or use action buttons
          </span>
        </div>

        {membersTruncated && (
          <div
            role="status"
            className="mx-5 mt-3 px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg"
          >
            More than 100 clinic members exist — archive actor names reflect the first 100 loaded
            directory entries.
          </div>
        )}

        {patientsLoading && patients.length === 0 ? (
          <div className="divide-y divide-slate-100" aria-busy="true" aria-label="Loading patients">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div key={idx} className="px-5 py-3.5 flex items-center gap-4 animate-pulse">
                <div className="h-3.5 w-28 bg-slate-200 rounded" />
                <div className="h-3.5 w-36 bg-slate-200 rounded" />
                <div className="h-3.5 w-24 bg-slate-200 rounded" />
                <div className="h-3.5 w-32 bg-slate-200 rounded ml-auto" />
              </div>
            ))}
          </div>
        ) : filteredPatients.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm text-slate-600 font-medium">
              {patients.length === 0
                ? 'No patients are currently saved in this clinic. Add your first patient to get started.'
                : hasMorePatients
                  ? `No matching patients found in the ${patients.length} loaded records. Additional records exist in Cloud Firestore.`
                  : 'No patients match your current filters.'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {patients.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenAddPatient}
                  className="px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
                >
                  Add First Patient
                </button>
              ) : (
                <>
                  {hasMorePatients && onLoadMorePatients && (
                    <button
                      type="button"
                      disabled={patientsLoadingMore}
                      onClick={onLoadMorePatients}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-60 transition-colors whitespace-nowrap"
                    >
                      {patientsLoadingMore && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      )}
                      <span>{patientsLoadingMore ? 'Loading more...' : 'Load More Patients'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    className="px-4 py-2 text-xs font-medium text-teal-700 bg-teal-50 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap"
                  >
                    Reset Filters
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                    <th className="py-3 px-4 whitespace-nowrap">Patient ID</th>
                    <th className="py-3 px-4 whitespace-nowrap">Patient Name</th>
                    <th className="py-3 px-4 whitespace-nowrap text-right">Age</th>
                    <th className="py-3 px-4 whitespace-nowrap">Contact</th>
                    <th className="py-3 px-4 whitespace-nowrap">Care Category</th>
                    <th className="py-3 px-4 whitespace-nowrap">Assigned Doctor</th>
                    <th className="py-3 px-4 whitespace-nowrap">Next Follow-Up</th>
                    <th className="py-3 px-4 whitespace-nowrap">Follow-Up Status</th>
                    <th className="py-3 px-4 whitespace-nowrap">Record</th>
                    <th className="py-3 px-4 whitespace-nowrap text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredPatients.map((patient) => {
                    const archived = isPatientArchived(patient);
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
                    const isRowBusy = lifecycleBusyPatientId === patient.id;

                    return (
                      <tr
                        key={patient.id}
                        onClick={() => onSelectPatient(patient.id)}
                        className={`hover:bg-slate-50/80 transition-colors cursor-pointer ${
                          archived ? 'bg-slate-50/40' : ''
                        }`}
                      >
                        <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {patient.id}
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">
                          {patient.name}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs text-slate-700 tabular-nums">
                          {patient.age}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {patient.phone}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                          {patient.careCategory}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                          {patient.assignedDoctorName}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-800 tabular-nums whitespace-nowrap">
                          {patient.nextFollowUp ?? '—'}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <StatusIndicator status={patient.status} />
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {archived ? (
                            <div className="space-y-0.5">
                              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800">
                                <Archive className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
                                <span>Archived</span>
                              </span>
                              {(archiveDate || archiveActor) && (
                                <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                                  {archiveDate ?? 'Archived'}
                                  {archiveActor ? ` · ${archiveActor}` : ''}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                              <span>Active</span>
                            </span>
                          )}
                        </td>
                        <td
                          className="py-3 px-4 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onSelectPatient(patient.id)}
                              className="p-1.5 text-slate-500 hover:text-navy-900 hover:bg-slate-100 rounded-md transition-colors"
                              title="View Patient Profile"
                              aria-label={`View profile for ${patient.name}`}
                            >
                              <User className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onScheduleForPatient(patient.id)}
                              className="p-1.5 text-teal-700 hover:text-teal-900 hover:bg-teal-50 rounded-md transition-colors"
                              title="Schedule Follow-Up"
                              aria-label={`Schedule follow-up for ${patient.name}`}
                            >
                              <CalendarPlus className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onEditPatient(patient)}
                              className="p-1.5 text-slate-500 hover:text-navy-900 hover:bg-slate-100 rounded-md transition-colors"
                              title="Edit Patient"
                              aria-label={`Edit ${patient.name}`}
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            {canManageLifecycle && !archived && onRequestArchivePatient && (
                              <button
                                type="button"
                                disabled={Boolean(lifecycleBusyPatientId)}
                                onClick={() => onRequestArchivePatient(patient)}
                                className="p-1.5 text-slate-500 hover:text-amber-700 hover:bg-amber-50 disabled:opacity-50 rounded-md transition-colors"
                                title="Archive Patient"
                                aria-label={`Archive ${patient.name}`}
                              >
                                {isRowBusy ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                  <Archive className="w-4 h-4" />
                                )}
                              </button>
                            )}
                            {canManageLifecycle && archived && onRequestRestorePatient && (
                              <button
                                type="button"
                                disabled={Boolean(lifecycleBusyPatientId)}
                                onClick={() => onRequestRestorePatient(patient)}
                                className="p-1.5 text-teal-700 hover:text-teal-900 hover:bg-teal-50 disabled:opacity-50 rounded-md transition-colors"
                                title="Restore Patient"
                                aria-label={`Restore ${patient.name}`}
                              >
                                {isRowBusy ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                  <ArchiveRestore className="w-4 h-4" />
                                )}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/50 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-600 tabular-nums">
                {hasMorePatients
                  ? `Showing ${filteredPatients.length} matching · ${patients.length} loaded from Cloud Firestore`
                  : `End of patient list · All ${patients.length} patient records loaded`}
              </div>

              {hasMorePatients && onLoadMorePatients && (
                <button
                  type="button"
                  disabled={patientsLoadingMore}
                  onClick={onLoadMorePatients}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                >
                  {patientsLoadingMore && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  )}
                  <span>{patientsLoadingMore ? 'Loading more patients...' : 'Load More Patients'}</span>
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
