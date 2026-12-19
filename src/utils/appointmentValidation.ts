import { Appointment, FollowUpType, RepeatFrequency, ReminderStatus } from '../types';

export interface AppointmentValidationErrors {
  patientId?: string;
  date?: string;
  time?: string;
  type?: string;
  reminderStatus?: string;
  notes?: string;
  general?: string;
}

export const REMINDER_SENT_DISALLOWED_STATUSES = [
  'Cancelled',
  'Missed',
  'Rescheduled',
] as const;

export function isReminderSentAllowedForStatus(status?: string): boolean {
  if (!status) return true;
  return !REMINDER_SENT_DISALLOWED_STATUSES.includes(
    status as (typeof REMINDER_SENT_DISALLOWED_STATUSES)[number]
  );
}

export function isValidAppointmentDateFormat(dateStr: string): boolean {
  if (!dateStr || typeof dateStr !== 'string') return false;
  // Match YYYY-MM-DD
  const regex = /^\d{4}-\d{2}-\d{2}$/;
  if (!regex.test(dateStr)) return false;
  const [year, month, day] = dateStr.split('-').map(Number);
  const dateObj = new Date(year, month - 1, day);
  return (
    dateObj.getFullYear() === year &&
    dateObj.getMonth() === month - 1 &&
    dateObj.getDate() === day
  );
}

export function validateAppointmentInput(input: {
  patientId: string;
  date: string;
  time: string;
  type: string;
  repeatFrequency: string;
  status?: string;
  reminderStatus: string;
  notes: string;
  existingAppointments?: Appointment[];
  editingAppointmentId?: string;
}): AppointmentValidationErrors {
  const errors: AppointmentValidationErrors = {};

  if (!input.patientId || input.patientId.trim().length === 0) {
    errors.patientId = 'Patient reference is required.';
  }

  if (!input.date || input.date.trim().length === 0) {
    errors.date = 'Appointment date is required.';
  } else if (!isValidAppointmentDateFormat(input.date)) {
    errors.date = 'Appointment date must be in YYYY-MM-DD format.';
  }

  if (!input.time || input.time.trim().length === 0) {
    errors.time = 'Appointment time is required.';
  } else if (input.time.length > 20) {
    errors.time = 'Appointment time cannot exceed 20 characters.';
  }

  const validTypes: FollowUpType[] = [
    'Routine Follow-Up',
    'A1C Lab Review',
    'Care Plan Check-In',
    'Annual Screening Coordination',
    'Staff Phone Follow-Up',
  ];
  if (!validTypes.includes(input.type as FollowUpType)) {
    errors.type = 'Selected appointment type is invalid.';
  }

  const validReminderStatuses: ReminderStatus[] = [
    'Scheduled',
    'Sent',
    'Pending',
    'Not Configured',
  ];
  if (!validReminderStatuses.includes(input.reminderStatus as ReminderStatus)) {
    errors.reminderStatus = 'Selected reminder workflow status is invalid.';
  } else if (
    input.reminderStatus === 'Sent' &&
    !isReminderSentAllowedForStatus(input.status)
  ) {
    errors.reminderStatus =
      'Reminder workflow status cannot be set to "Sent" when an appointment is Cancelled, Missed, or Rescheduled.';
  }

  if (input.notes && input.notes.length > 500) {
    errors.notes = 'Appointment notes must be 500 characters or fewer.';
  }

  // Duplicate / conflict protection check
  if (input.existingAppointments && input.date && input.patientId) {
    const duplicate = input.existingAppointments.find(
      (apt) =>
        apt.patientId === input.patientId &&
        apt.date === input.date &&
        apt.type === input.type &&
        apt.id !== input.editingAppointmentId &&
        apt.status !== 'Cancelled'
    );
    if (duplicate) {
      errors.general = `An active "${input.type}" appointment for this patient on ${input.date} already exists.`;
    }
  }

  return errors;
}

export function checkAppointmentConflict(
  appointments: Appointment[],
  patientId: string,
  date: string,
  time: string,
  ignoreAppointmentId?: string
): boolean {
  return appointments.some(
    (apt) =>
      apt.patientId === patientId &&
      apt.date === date &&
      apt.time === time &&
      apt.id !== ignoreAppointmentId &&
      apt.status !== 'Cancelled'
  );
}
