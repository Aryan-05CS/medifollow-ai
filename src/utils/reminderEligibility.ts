import type { Appointment, Patient, ReminderLeadTime } from '../types';
import { isPatientArchived } from './patientHelpers';
import {
  getClinicTodayIso,
  isPatientReminderOptedIn,
  resolveClinicTimezone,
  resolveReminderLeadTimes,
} from './reminderPreferences';

const INELIGIBLE_APPOINTMENT_STATUSES = new Set([
  'cancelled',
  'archived',
  'completed',
  'missed',
  'rescheduled',
]);

export function isAppointmentStatusEligibleForReminder(
  status: string | undefined
): boolean {
  const normalized = (status ?? '').trim().toLowerCase();
  if (!normalized) return false;
  return !INELIGIBLE_APPOINTMENT_STATUSES.has(normalized);
}

function parseIsoDateUtcMs(isoDate: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Computes which lead-time bucket ('due_today', '24h', '48h') matches an appointment date
 * relative to the clinic's current calendar date (`clinicTodayIso`).
 */
export function computeReminderLeadTimeForAppointment(
  appointmentDateIso: string,
  clinicTodayIso: string
): ReminderLeadTime | null {
  const apptMs = parseIsoDateUtcMs(appointmentDateIso);
  const todayMs = parseIsoDateUtcMs(clinicTodayIso);
  if (apptMs === null || todayMs === null) return null;

  const diffDays = Math.round((apptMs - todayMs) / (24 * 60 * 60 * 1000));
  if (diffDays === 0) return 'due_today';
  if (diffDays === 1) return '24h';
  if (diffDays === 2) return '48h';
  return null;
}

export interface AppointmentReminderEligibility {
  eligible: boolean;
  inLeadTimeWindow: boolean;
  matchedLeadTime: ReminderLeadTime | null;
  recommendedLeadTime: ReminderLeadTime;
  reasonCode:
    | 'PATIENT_NOT_FOUND'
    | 'PATIENT_ARCHIVED'
    | 'PATIENT_CONSENT_REQUIRED'
    | 'APPOINTMENT_NOT_ELIGIBLE'
    | 'NOTIFICATIONS_DISABLED'
    | 'LEAD_TIME_DISABLED'
    | null;
  reasonLabel: string;
}

export function computeAppointmentReminderEligibility(params: {
  appointment: Pick<Appointment, 'date' | 'status'>;
  patient: Pick<Patient, 'recordStatus' | 'status' | 'reminderOptIn'> | null | undefined;
  clinicTimezone?: string;
  reminderLeadTimes?: ReminderLeadTime[];
  todayIso?: string;
  upcomingRemindersEnabled?: boolean;
}): AppointmentReminderEligibility {
  const {
    appointment,
    patient,
    clinicTimezone,
    reminderLeadTimes,
    todayIso,
    upcomingRemindersEnabled = true,
  } = params;
  const resolvedTz = resolveClinicTimezone(clinicTimezone);
  const activeTodayIso = todayIso ?? getClinicTodayIso(resolvedTz);
  const enabledLeadTimes = resolveReminderLeadTimes(reminderLeadTimes);
  const matchedLeadTime = computeReminderLeadTimeForAppointment(
    appointment.date,
    activeTodayIso
  );
  const inLeadTimeWindow = Boolean(
    matchedLeadTime && enabledLeadTimes.includes(matchedLeadTime)
  );
  const recommendedLeadTime: ReminderLeadTime =
    inLeadTimeWindow && matchedLeadTime
      ? matchedLeadTime
      : enabledLeadTimes[0] ?? '24h';

  if (!patient) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime,
      reasonCode: 'PATIENT_NOT_FOUND',
      reasonLabel: 'Patient record not found.',
    };
  }

  if (isPatientArchived(patient)) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime,
      reasonCode: 'PATIENT_ARCHIVED',
      reasonLabel: 'Archived patients cannot receive external reminders.',
    };
  }

  if (!isPatientReminderOptedIn(patient)) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime,
      reasonCode: 'PATIENT_CONSENT_REQUIRED',
      reasonLabel: 'Patient has not opted in to external reminders.',
    };
  }

  if (!isAppointmentStatusEligibleForReminder(appointment.status)) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime,
      reasonCode: 'APPOINTMENT_NOT_ELIGIBLE',
      reasonLabel: `Appointments with status "${appointment.status}" are not eligible for reminders.`,
    };
  }

  if (!upcomingRemindersEnabled) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime,
      reasonCode: 'NOTIFICATIONS_DISABLED',
      reasonLabel: 'Upcoming reminder notifications are disabled in Clinic Settings.',
    };
  }

  if (enabledLeadTimes.length === 0) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime,
      reasonCode: 'LEAD_TIME_DISABLED',
      reasonLabel: 'No reminder lead-time windows are enabled in clinic settings.',
    };
  }

  return {
    eligible: true,
    inLeadTimeWindow,
    matchedLeadTime,
    recommendedLeadTime,
    reasonCode: null,
    reasonLabel: inLeadTimeWindow
      ? `Matches clinic "${matchedLeadTime}" reminder window (${resolvedTz}).`
      : `Eligible for mock dispatch (${recommendedLeadTime}; outside active lead-time window).`,
  };
}
