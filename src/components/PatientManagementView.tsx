import React, { useMemo, useState } from 'react';
import { CalendarPlus, Pencil, Plus, Search, Trash2, User, X } from 'lucide-react';
import { CareCategory, FollowUpStatus, Patient } from '../types';
import { StatusIndicator } from './StatusIndicator';

interface PatientManagementViewProps {
  patients: Patient[];
  onSelectPatient: (patientId: string) => void;
  onScheduleForPatient: (patientId: string) => void;
  onOpenAddPatient: () => void;
  onEditPatient: (patient: Patient) => void;
  onDeletePatient: (patient: Patient) => void;
}

export const PatientManagementView: React.FC<PatientManagementViewProps> = ({
  patients,
  onSelectPatient,
  onScheduleForPatient,
  onOpenAddPatient,
  onEditPatient,
  onDeletePatient,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CareCategory | 'All'>('All');
  const [statusFilter, setStatusFilter] = useState<FollowUpStatus | 'All'>('All');

  const filteredPatients = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return patients.filter((p) => {
      const matchesSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.assignedDoctorName.toLowerCase().includes(q) ||
        p.careCategory.toLowerCase().includes(q) ||
        p.phone.toLowerCase().includes(q) ||
        p.email.toLowerCase().includes(q);
      const matchesCategory = categoryFilter === 'All' || p.careCategory === categoryFilter;
      const matchesStatus = statusFilter === 'All' || p.status === statusFilter;
      return matchesSearch && matchesCategory && matchesStatus;
    });
  }, [patients, searchQuery, categoryFilter, statusFilter]);

  return (
    <div className="space-y-5">
      {/* Search and Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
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
            <option value="All">All Statuses</option>
            <option value="Upcoming">Upcoming</option>
            <option value="Completed">Completed</option>
            <option value="Overdue">Overdue</option>
            <option value="Contact Requested">Contact Requested</option>
            <option value="Awaiting Clinic Review">Awaiting Clinic Review</option>
          </select>
        </div>

        <button
          type="button"
          onClick={onOpenAddPatient}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>Add Patient</span>
        </button>
      </div>

      {/* Patient Directory Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 tabular-nums">
            Patient Roster ({filteredPatients.length} of {patients.length})
          </h2>
          <span className="text-xs text-slate-500">
            Click a patient row to view profile, or use action buttons to edit/delete
          </span>
        </div>

        {filteredPatients.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm text-slate-600 font-medium">
              No sample patients match your current filters.
            </p>
            {patients.length === 0 ? (
              <button
                type="button"
                onClick={onOpenAddPatient}
                className="mt-3 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors"
              >
                Add First Sample Patient
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setCategoryFilter('All');
                  setStatusFilter('All');
                }}
                className="mt-3 px-4 py-2 text-xs font-medium text-teal-700 bg-teal-50 rounded-lg hover:bg-teal-100 transition-colors"
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                  <th className="py-3 px-4 whitespace-nowrap">Patient ID</th>
                  <th className="py-3 px-4 whitespace-nowrap">Fictional Name</th>
                  <th className="py-3 px-4 whitespace-nowrap text-right">Age</th>
                  <th className="py-3 px-4 whitespace-nowrap">Contact</th>
                  <th className="py-3 px-4 whitespace-nowrap">Care Category</th>
                  <th className="py-3 px-4 whitespace-nowrap">Assigned Doctor</th>
                  <th className="py-3 px-4 whitespace-nowrap">Last Visit</th>
                  <th className="py-3 px-4 whitespace-nowrap">Next Follow-Up</th>
                  <th className="py-3 px-4 whitespace-nowrap">Status</th>
                  <th className="py-3 px-4 whitespace-nowrap text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredPatients.map((patient) => (
                  <tr
                    key={patient.id}
                    onClick={() => onSelectPatient(patient.id)}
                    className="hover:bg-slate-50/80 transition-colors cursor-pointer"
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
                    <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {patient.lastAppointment}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-800 tabular-nums whitespace-nowrap">
                      {patient.nextFollowUp ?? '—'}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <StatusIndicator status={patient.status} />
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
                          title="Edit Sample Patient"
                          aria-label={`Edit ${patient.name}`}
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeletePatient(patient)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors"
                          title="Delete Sample Patient"
                          aria-label={`Delete ${patient.name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
