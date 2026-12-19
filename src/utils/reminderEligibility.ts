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

export const SUPPORTED_MOCK_REMINDER_CHANNELS = ['email', 'sms'] as const;
export type SupportedMockReminderChannel = (typeof SUPPORTED_MOCK_REMINDER_CHANNELS)[number];

const EMAIL_DESTINATION_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidEmailDestination(email: unknown): boolean {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  return EMAIL_DESTINATION_REGEX.test(trimmed);
}

export function isValidPhoneDestination(phone: unknown): boolean {
  if (typeof phone !== 'string') return false;
  const trimmed = phone.trim();
  if (!trimmed || trimmed.length > 40) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 20;
}

export interface ChannelValidationResult {
  valid: boolean;
  channel: SupportedMockReminderChannel | null;
  reasonCode:
    | 'UNSUPPORTED_CHANNEL'
    | 'CHANNEL_MISMATCH'
    | 'MISSING_CONTACT_DESTINATION'
    | null;
  reasonLabel: string;
}

/**
 * Validates mock dispatch channel selection and patient contact destination
 * without silently falling back to a different channel or exposing raw PII.
 */
export function validateMockReminderChannelForPatient(
  patient: Pick<Patient, 'preferredChannel' | 'email' | 'phone'> | null | undefined,
  requestedChannel?: string
): ChannelValidationResult {
  if (!patient) {
    return {
      valid: false,
      channel: null,
      reasonCode: 'MISSING_CONTACT_DESTINATION',
      reasonLabel: 'Patient record is missing for channel verification.',
    };
  }

  const normalizedRequested =
    typeof requestedChannel === 'string' && requestedChannel.trim().length > 0
      ? requestedChannel.trim().toLowerCase()
      : undefined;

  if (
    normalizedRequested !== undefined &&
    normalizedRequested !== 'email' &&
    normalizedRequested !== 'sms'
  ) {
    return {
      valid: false,
      channel: null,
      reasonCode: 'UNSUPPORTED_CHANNEL',
      reasonLabel: `Mock channel "${normalizedRequested}" is not supported because patient records only support email or SMS mock destinations.`,
    };
  }

  const preferred = String(patient.preferredChannel ?? '').trim();

  if (preferred === 'SMS Reminder') {
    if (normalizedRequested && normalizedRequested !== 'sms') {
      return {
        valid: false,
        channel: null,
        reasonCode: 'CHANNEL_MISMATCH',
        reasonLabel:
          'Patient preferred channel is "SMS Reminder" and does not permit email mock dispatch.',
      };
    }
    if (!isValidPhoneDestination(patient.phone)) {
      return {
        valid: false,
        channel: null,
        reasonCode: 'MISSING_CONTACT_DESTINATION',
        reasonLabel:
          'Patient prefers "SMS Reminder" but does not have a valid phone number on file.',
      };
    }
    return {
      valid: true,
      channel: 'sms',
      reasonCode: null,
      reasonLabel: 'Validated SMS mock channel and masked phone destination.',
    };
  }

  if (preferred === 'Email') {
    if (normalizedRequested && normalizedRequested !== 'email') {
      return {
        valid: false,
        channel: null,
        reasonCode: 'CHANNEL_MISMATCH',
        reasonLabel:
          'Patient preferred channel is "Email" and does not permit SMS mock dispatch.',
      };
    }
    if (!isValidEmailDestination(patient.email)) {
      return {
        valid: false,
        channel: null,
        reasonCode: 'MISSING_CONTACT_DESTINATION',
        reasonLabel:
          'Patient prefers "Email" but does not have a valid email address on file.',
      };
    }
    return {
      valid: true,
      channel: 'email',
      reasonCode: null,
      reasonLabel: 'Validated email mock channel and masked email destination.',
    };
  }

  // 'Phone' or 'Portal' (or unspecified): never map to SMS, and never map to email
  // unless a valid, explicitly supported email destination exists on the patient record.
  if (normalizedRequested === 'sms') {
    return {
      valid: false,
      channel: null,
      reasonCode: 'CHANNEL_MISMATCH',
      reasonLabel: `Patient preferred channel "${preferred || 'unspecified'}" does not permit SMS mock dispatch unless updated to "SMS Reminder".`,
    };
  }

  if (!isValidEmailDestination(patient.email)) {
    return {
      valid: false,
      channel: null,
      reasonCode: 'MISSING_CONTACT_DESTINATION',
      reasonLabel: `Patient preferred channel "${preferred || 'unspecified'}" cannot dispatch via email without a valid email address on file.`,
    };
  }

  return {
    valid: true,
    channel: 'email',
    reasonCode: null,
    reasonLabel: 'Validated email mock channel with supported email destination on file.',
  };
}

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
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(d.getTime()) ||
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return d.getTime();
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
  recommendedLeadTime: ReminderLeadTime | null;
  resolvedChannel: SupportedMockReminderChannel | null;
  reasonCode:
    | 'PATIENT_NOT_FOUND'
    | 'PATIENT_ARCHIVED'
    | 'PATIENT_CONSENT_REQUIRED'
    | 'APPOINTMENT_NOT_ELIGIBLE'
    | 'NOTIFICATIONS_DISABLED'
    | 'LEAD_TIME_DISABLED'
    | 'LEAD_TIME_NOT_ENABLED'
    | 'OUTSIDE_LEAD_TIME_WINDOW'
    | 'UNSUPPORTED_CHANNEL'
    | 'CHANNEL_MISMATCH'
    | 'MISSING_CONTACT_DESTINATION'
    | null;
  reasonLabel: string;
}

export function computeAppointmentReminderEligibility(params: {
  appointment: Pick<Appointment, 'date' | 'status'>;
  patient:
    | Pick<
        Patient,
        'recordStatus' | 'status' | 'reminderOptIn' | 'preferredChannel' | 'email' | 'phone'
      >
    | null
    | undefined;
  clinicTimezone?: string;
  reminderLeadTimes?: ReminderLeadTime[];
  todayIso?: string;
  upcomingRemindersEnabled?: boolean;
  requestedChannel?: string;
}): AppointmentReminderEligibility {
  const {
    appointment,
    patient,
    clinicTimezone,
    reminderLeadTimes,
    todayIso,
    upcomingRemindersEnabled = true,
    requestedChannel,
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
  const recommendedLeadTime: ReminderLeadTime | null =
    inLeadTimeWindow && matchedLeadTime ? matchedLeadTime : null;

  if (!patient) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime: null,
      resolvedChannel: null,
      reasonCode: 'PATIENT_NOT_FOUND',
      reasonLabel: 'Patient record not found.',
    };
  }

  if (isPatientArchived(patient)) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime: null,
      resolvedChannel: null,
      reasonCode: 'PATIENT_ARCHIVED',
      reasonLabel: 'Archived patients cannot receive external reminders.',
    };
  }

  if (!isPatientReminderOptedIn(patient)) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime: null,
      resolvedChannel: null,
      reasonCode: 'PATIENT_CONSENT_REQUIRED',
      reasonLabel: 'Patient has not opted in to external reminders.',
    };
  }

  if (!isAppointmentStatusEligibleForReminder(appointment.status)) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime: null,
      resolvedChannel: null,
      reasonCode: 'APPOINTMENT_NOT_ELIGIBLE',
      reasonLabel: `Appointments with status "${appointment.status}" are not eligible for reminders.`,
    };
  }

  if (!upcomingRemindersEnabled) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime: null,
      resolvedChannel: null,
      reasonCode: 'NOTIFICATIONS_DISABLED',
      reasonLabel: 'Upcoming reminder notifications are disabled in Clinic Settings.',
    };
  }

  if (enabledLeadTimes.length === 0) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime: null,
      resolvedChannel: null,
      reasonCode: 'LEAD_TIME_DISABLED',
      reasonLabel: 'No reminder lead-time windows are enabled in clinic settings.',
    };
  }

  if (!matchedLeadTime) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime: null,
      recommendedLeadTime: null,
      resolvedChannel: null,
      reasonCode: 'OUTSIDE_LEAD_TIME_WINDOW',
      reasonLabel: `Appointment date (${appointment.date}) is outside active reminder windows (due today, 24h, 48h in ${resolvedTz}).`,
    };
  }

  if (!enabledLeadTimes.includes(matchedLeadTime)) {
    return {
      eligible: false,
      inLeadTimeWindow: false,
      matchedLeadTime,
      recommendedLeadTime: null,
      resolvedChannel: null,
      reasonCode: 'LEAD_TIME_NOT_ENABLED',
      reasonLabel: `Appointment falls in the "${matchedLeadTime}" window, which is disabled in clinic settings.`,
    };
  }

  const channelCheck = validateMockReminderChannelForPatient(patient, requestedChannel);
  if (!channelCheck.valid || !channelCheck.channel) {
    return {
      eligible: false,
      inLeadTimeWindow: true,
      matchedLeadTime,
      recommendedLeadTime,
      resolvedChannel: null,
      reasonCode: channelCheck.reasonCode,
      reasonLabel: channelCheck.reasonLabel,
    };
  }

  return {
    eligible: true,
    inLeadTimeWindow: true,
    matchedLeadTime,
    recommendedLeadTime,
    resolvedChannel: channelCheck.channel,
    reasonCode: null,
    reasonLabel: `Eligible for ${channelCheck.channel.toUpperCase()} mock dispatch in "${matchedLeadTime}" window (${resolvedTz}).`,
  };
}
