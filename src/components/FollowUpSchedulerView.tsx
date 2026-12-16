import React, { useEffect, useState } from 'react';
import { Bell, CalendarPlus, CheckCircle2, Clock, Pencil, Trash2 } from 'lucide-react';
import {
  Appointment,
  FollowUpType,
  Patient,
  ReminderStatus,
  RepeatFrequency,
} from '../types';
import { TODAY_ISO } from '../data/mockData';
import { StatusIndicator } from './StatusIndicator';

interface FollowUpSchedulerViewProps {
  patients: Patient[];
  appointments: Appointment[];
  preselectedPatientId?: string | null;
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

export const FollowUpSchedulerView: React.FC<FollowUpSchedulerViewProps> = ({
  patients,
  appointments,
  preselectedPatientId,
  onCreateAppointment,
  onUpdateReminder,
  onCompleteAppointment,
  onEditAppointment,
  onDeleteAppointment,
  onSelectPatient,
}) => {
  const [patientId, setPatientId] = useState(
    preselectedPatientId || patients[0]?.id || ''
  );
  const [date, setDate] = useState('2026-12-21');
  const [time, setTime] = useState('10:30 AM');
  const [type, setType] = useState<FollowUpType>('Routine Follow-Up');
  const [repeatFrequency, setRepeatFrequency] = useState<RepeatFrequency>('Monthly');
  const [reminderStatus, setReminderStatus] = useState<ReminderStatus>('Scheduled');
  const [notes, setNotes] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [activeTab, setActiveTab] = useState<'upcoming' | 'overdue' | 'completed'>('upcoming');

  useEffect(() => {
    if (preselectedPatientId && patients.some((p) => p.id === preselectedPatientId)) {
      setPatientId(preselectedPatientId);
    } else if (!patients.some((p) => p.id === patientId)) {
      setPatientId(patients[0]?.id || '');
    }
  }, [preselectedPatientId, patients, patientId]);

  const upcomingList = appointments
    .filter((a) => a.status === 'Scheduled')
    .sort((a, b) => a.date.localeCompare(b.date));
  const overdueList = appointments
    .filter((a) => a.status === 'Overdue')
    .sort((a, b) => a.date.localeCompare(b.date));
  const completedList = appointments
    .filter((a) => a.status === 'Completed' || a.status === 'Cancelled')
    .sort((a, b) => b.date.localeCompare(a.date));

  const visibleList =
    activeTab === 'upcoming'
      ? upcomingList
      : activeTab === 'overdue'
      ? overdueList
      : completedList;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!patientId || !patients.some((p) => p.id === patientId)) {
      setErrorMsg('Please select a sample patient before scheduling an appointment.');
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
    setActiveTab(date < TODAY_ISO ? 'overdue' : 'upcoming');
    setTimeout(() => setSuccessMsg(''), 4500);
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Create Appointment Form */}
      <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <CalendarPlus className="w-4 h-4 text-teal-700" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Schedule Follow-Up Appointment
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Updates patient next follow-up date, tracking, and dashboard metrics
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
              Select Sample Patient <span className="text-rose-600">*</span>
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
                <option value="">No sample patients available — add a patient first</option>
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
                Reminder Status
              </label>
              <select
                value={reminderStatus}
                onChange={(e) => setReminderStatus(e.target.value as ReminderStatus)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                <option value="Scheduled">Scheduled</option>
                <option value="Sent">Sent</option>
                <option value="Pending">Pending</option>
                <option value="Not Configured">Not Configured</option>
              </select>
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

      {/* Appointments Queue */}
      <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Follow-Up Appointment Queue
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Manage reminders, edit slots, or remove sample appointments
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTab('upcoming')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                activeTab === 'upcoming'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Upcoming ({upcomingList.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('overdue')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                activeTab === 'overdue'
                  ? 'bg-white text-rose-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Overdue ({overdueList.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('completed')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                activeTab === 'completed'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Completed ({completedList.length})
            </button>
          </div>
        </div>

        {visibleList.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No appointments in this queue.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {visibleList.map((apt) => (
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
                      Reminder: <StatusIndicator status={apt.reminderStatus} />
                    </span>
                  </div>

                  {apt.notes && (
                    <p className="text-xs text-slate-500 pt-0.5">{apt.notes}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {apt.status !== 'Completed' && apt.reminderStatus !== 'Sent' && (
                    <button
                      type="button"
                      onClick={() => onUpdateReminder(apt.id, 'Sent')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap"
                    >
                      <Bell className="w-3.5 h-3.5" />
                      <span>Send Reminder</span>
                    </button>
                  )}
                  {apt.status !== 'Completed' && apt.status !== 'Cancelled' && (
                    <button
                      type="button"
                      onClick={() => onCompleteAppointment(apt.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Complete</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onEditAppointment(apt)}
                    className="p-1.5 text-slate-500 hover:text-navy-900 hover:bg-slate-100 rounded-md transition-colors"
                    title="Edit Appointment"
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
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
