import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  Appointment,
  FollowUpType,
  ReminderStatus,
  RepeatFrequency,
} from '../types';
import {
  isReminderSentAllowedForStatus,
  validateAppointmentInput,
} from '../utils/appointmentValidation';

interface EditAppointmentModalProps {
  appointment: Appointment | null;
  onClose: () => void;
  onSave: (updated: Appointment) => void;
}

export const EditAppointmentModal: React.FC<EditAppointmentModalProps> = ({
  appointment,
  onClose,
  onSave,
}) => {
  const [date, setDate] = useState(appointment?.date ?? '');
  const [time, setTime] = useState(appointment?.time ?? '10:30 AM');
  const [type, setType] = useState<FollowUpType>(appointment?.type ?? 'Routine Follow-Up');
  const [repeatFrequency, setRepeatFrequency] = useState<RepeatFrequency>(
    appointment?.repeatFrequency ?? 'Monthly'
  );
  const [reminderStatus, setReminderStatus] = useState<ReminderStatus>(
    appointment?.reminderStatus ?? 'Scheduled'
  );
  const [status, setStatus] = useState<Appointment['status']>(
    appointment?.status ?? 'Scheduled'
  );
  const [notes, setNotes] = useState(appointment?.notes ?? '');
  const [error, setError] = useState('');

  useEffect(() => {
    if (appointment) {
      setDate(appointment.date);
      setTime(appointment.time);
      setType(appointment.type);
      setRepeatFrequency(appointment.repeatFrequency);
      setReminderStatus(appointment.reminderStatus);
      setStatus(appointment.status);
      setNotes(appointment.notes);
      setError('');
    }
  }, [appointment]);

  if (!appointment) return null;

  const sentAllowed = isReminderSentAllowedForStatus(status);

  const handleStatusChange = (nextStatus: Appointment['status']) => {
    setStatus(nextStatus);
    if (!isReminderSentAllowedForStatus(nextStatus) && reminderStatus === 'Sent') {
      setReminderStatus('Not Configured');
    }
    if (error) setError('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!date) {
      setError('Please select a valid appointment date.');
      return;
    }

    const validationErrors = validateAppointmentInput({
      patientId: appointment.patientId,
      date,
      time,
      type,
      repeatFrequency,
      status,
      reminderStatus,
      notes: notes.trim(),
    });
    const firstError =
      validationErrors.reminderStatus ||
      validationErrors.date ||
      validationErrors.time ||
      validationErrors.type ||
      validationErrors.notes ||
      validationErrors.general;
    if (firstError) {
      setError(firstError);
      return;
    }

    onSave({
      ...appointment,
      date,
      time,
      type,
      repeatFrequency,
      reminderStatus,
      status,
      notes: notes.trim(),
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-appointment-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 id="edit-appointment-title" className="text-base font-semibold text-slate-900">
              Edit Follow-Up Appointment
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {appointment.patientName} ({appointment.patientId}) · {appointment.doctorName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-6 space-y-4">
          {error && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Follow-Up Date
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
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
                <option value="10:00 AM">10:00 AM</option>
                <option value="10:30 AM">10:30 AM</option>
                <option value="11:00 AM">11:00 AM</option>
                <option value="11:15 AM">11:15 AM</option>
                <option value="01:30 PM">01:30 PM</option>
                <option value="02:00 PM">02:00 PM</option>
                <option value="02:45 PM">02:45 PM</option>
                <option value="03:15 PM">03:15 PM</option>
                <option value="04:00 PM">04:00 PM</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Appointment Status
              </label>
              <select
                value={status}
                onChange={(e) => handleStatusChange(e.target.value as Appointment['status'])}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                <option value="Scheduled">Scheduled</option>
                <option value="Completed">Completed</option>
                <option value="Overdue">Overdue</option>
                <option value="Cancelled">Cancelled</option>
                <option value="Missed">Missed</option>
                <option value="Rescheduled">Rescheduled</option>
              </select>
            </div>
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
                onChange={(e) => {
                  setReminderStatus(e.target.value as ReminderStatus);
                  if (error) setError('');
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                <option value="Scheduled">Scheduled (Workflow Label)</option>
                <option value="Sent" disabled={!sentAllowed}>
                  {sentAllowed
                    ? 'Sent (Manual Workflow Label Only)'
                    : 'Sent (Unavailable for Cancelled/Missed/Rescheduled)'}
                </option>
                <option value="Pending">Pending (Workflow Label)</option>
                <option value="Not Configured">Not Configured</option>
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Workflow Label Only — No External Message Sent. Cannot be set to Sent for Cancelled, Missed, or Rescheduled appointments.
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Coordination Notes
            </label>
            <textarea
              rows={2}
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
            >
              Save Changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
