import {
  ClinicNotificationSettings,
  ClinicSettings,
  FirestoreTimestampLike,
  Patient,
  PatientRecordStatus,
  ReminderLeadTime,
} from '../types';
import { isPatientArchived } from './patientHelpers';
import { clampStr } from './sanitization';

export const DEFAULT_CLINIC_TIMEZONE = 'Asia/Kolkata';
export const CLINIC_TIMEZONE_MAX_LEN = 80;
export const REMINDER_CONSENT_SOURCE_MAX_LEN = 120;

export const CLINIC_TIMEZONE_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: 'Asia/Kolkata', label: 'Asia/Kolkata (IST, UTC+05:30)' },
  { value: 'Asia/Dubai', label: 'Asia/Dubai (GST, UTC+04:00)' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
  { value: 'America/New_York', label: 'America/New_York (ET)' },
  { value: 'America/Chicago', label: 'America/Chicago (CT)' },
  { value: 'America/Denver', label: 'America/Denver (MT)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (PT)' },
  { value: 'Asia/Singapore', label: 'Asia/Singapore (SGT, UTC+08:00)' },
  { value: 'Australia/Sydney', label: 'Australia/Sydney (AEST/AEDT)' },
  { value: 'UTC', label: 'UTC' },
];

export const REMINDER_LEAD_TIME_OPTIONS: ReadonlyArray<{
  value: ReminderLeadTime;
  label: string;
  description: string;
}> = [
  {
    value: '48h',
    label: '48 hours before appointment',
    description: 'Mark upcoming reminders eligible 48 hours ahead of scheduled date',
  },
  {
    value: '24h',
    label: '24 hours before appointment',
    description: 'Mark upcoming reminders eligible 24 hours ahead of scheduled date',
  },
  {
    value: 'due_today',
    label: 'Due today',
    description: 'Highlight same-day follow-up reminder eligibility in clinic timezone',
  },
];

export const DEFAULT_REMINDER_LEAD_TIMES: ReminderLeadTime[] = [
  '48h',
  '24h',
  'due_today',
];

const ALLOWED_LEAD_TIME_SET = new Set<string>(
  REMINDER_LEAD_TIME_OPTIONS.map((o) => o.value)
);

const ALLOWED_NOTIFICATION_KEYS = [
  'upcomingReminders',
  'overdueAlerts',
  'contactRequestPriority',
  'checkInQueueDigest',
] as const;

export function isValidIanaTimezone(timezone: unknown): timezone is string {
  if (typeof timezone !== 'string') return false;
  if (
    !timezone ||
    timezone !== timezone.trim() ||
    timezone.length < 3 ||
    timezone.length > CLINIC_TIMEZONE_MAX_LEN
  ) {
    return false;
  }
  if (/\s/.test(timezone) || !/^[A-Za-z0-9_+\-/]+$/.test(timezone)) {
    return false;
  }
  if (timezone !== 'UTC' && !timezone.includes('/')) {
    return false;
  }
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date('2026-06-15T12:00:00Z'));
    return /^\d{4}-\d{2}-\d{2}$/.test(formatted);
  } catch {
    return false;
  }
}

export function resolveClinicTimezone(timezone?: unknown): string {
  if (typeof timezone === 'string') {
    const trimmed = timezone.trim();
    if (isValidIanaTimezone(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_CLINIC_TIMEZONE;
}

export function validateReminderLeadTimes(leadTimes: unknown): {
  valid: boolean;
  normalized: ReminderLeadTime[];
  error?: string;
} {
  if (!Array.isArray(leadTimes)) {
    return {
      valid: false,
      normalized: [],
      error: 'Reminder lead times must be provided as a list.',
    };
  }
  if (leadTimes.length > REMINDER_LEAD_TIME_OPTIONS.length) {
    return {
      valid: false,
      normalized: [],
      error: `Select at most ${REMINDER_LEAD_TIME_OPTIONS.length} reminder lead times.`,
    };
  }

  const seen = new Set<string>();
  const normalized: ReminderLeadTime[] = [];

  for (const item of leadTimes) {
    if (typeof item !== 'string' || !ALLOWED_LEAD_TIME_SET.has(item)) {
      return {
        valid: false,
        normalized: [],
        error: `Unsupported reminder lead time: "${String(item)}".`,
      };
    }
    if (seen.has(item)) {
      return {
        valid: false,
        normalized: [],
        error: `Duplicate reminder lead time "${item}" is not allowed.`,
      };
    }
    seen.add(item);
    normalized.push(item as ReminderLeadTime);
  }

  return {
    valid: true,
    normalized,
  };
}

export function resolveReminderLeadTimes(leadTimes?: unknown): ReminderLeadTime[] {
  if (leadTimes === undefined || leadTimes === null) {
    return [...DEFAULT_REMINDER_LEAD_TIMES];
  }
  const checked = validateReminderLeadTimes(leadTimes);
  return checked.valid ? checked.normalized : [...DEFAULT_REMINDER_LEAD_TIMES];
}

export function validateClinicNotificationSettings(notifications: unknown): {
  valid: boolean;
  normalized?: ClinicNotificationSettings;
  error?: string;
} {
  if (!notifications || typeof notifications !== 'object' || Array.isArray(notifications)) {
    return {
      valid: false,
      error: 'Notification preferences must be an object.',
    };
  }
  const record = notifications as Record<string, unknown>;
  const keys = Object.keys(record);
  if (
    keys.length !== ALLOWED_NOTIFICATION_KEYS.length ||
    !ALLOWED_NOTIFICATION_KEYS.every(
      (key) => key in record && typeof record[key] === 'boolean'
    )
  ) {
    return {
      valid: false,
      error: 'Notification preferences contain invalid or incomplete toggles.',
    };
  }
  return {
    valid: true,
    normalized: {
      upcomingReminders: Boolean(record.upcomingReminders),
      overdueAlerts: Boolean(record.overdueAlerts),
      contactRequestPriority: Boolean(record.contactRequestPriority),
      checkInQueueDigest: Boolean(record.checkInQueueDigest),
    },
  };
}

export function validateClinicReminderSettingsInput(input: {
  timezone: unknown;
  reminderLeadTimes: unknown;
  notifications: unknown;
}): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!isValidIanaTimezone(input.timezone)) {
    errors.timezone =
      'Select a valid IANA timezone identifier (e.g., Asia/Kolkata, Asia/Dubai, Europe/London, America/New_York).';
  }
  const leadCheck = validateReminderLeadTimes(input.reminderLeadTimes);
  if (!leadCheck.valid) {
    errors.reminderLeadTimes =
      leadCheck.error ?? 'Invalid reminder lead-time configuration.';
  }
  const notifCheck = validateClinicNotificationSettings(input.notifications);
  if (!notifCheck.valid) {
    errors.notifications =
      notifCheck.error ?? 'Invalid notification settings.';
  }
  return errors;
}

export function normalizeClinicSettings(
  settings: ClinicSettings
): ClinicSettings {
  return {
    ...settings,
    timezone: resolveClinicTimezone(settings.timezone),
    reminderLeadTimes: resolveReminderLeadTimes(settings.reminderLeadTimes),
  };
}

export function getClinicDateTimeParts(
  timezone?: unknown,
  now: Date = new Date()
): {
  timezone: string;
  dateIso: string;
  timeLabel: string;
  timestampLabel: string;
} {
  const resolvedTz = resolveClinicTimezone(timezone);
  const dateFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: resolvedTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const dateParts = dateFormatter.formatToParts(now);
  const year = dateParts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = dateParts.find((p) => p.type === 'month')?.value ?? '01';
  const day = dateParts.find((p) => p.type === 'day')?.value ?? '01';
  const dateIso = `${year}-${month}-${day}`;

  const timeFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: resolvedTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const timeParts = timeFormatter.formatToParts(now);
  const hour = (timeParts.find((p) => p.type === 'hour')?.value ?? '12').padStart(2, '0');
  const minute = (timeParts.find((p) => p.type === 'minute')?.value ?? '00').padStart(2, '0');
  const dayPeriod = (timeParts.find((p) => p.type === 'dayPeriod')?.value ?? 'AM').toUpperCase();
  const timeLabel = `${hour}:${minute} ${dayPeriod}`;

  return {
    timezone: resolvedTz,
    dateIso,
    timeLabel,
    timestampLabel: `${dateIso} ${timeLabel}`,
  };
}

export function getClinicTodayIso(
  timezone?: unknown,
  now: Date = new Date()
): string {
  return getClinicDateTimeParts(timezone, now).dateIso;
}

export function formatClinicTimestampLabel(
  timezone?: unknown,
  now: Date = new Date()
): string {
  return getClinicDateTimeParts(timezone, now).timestampLabel;
}

export function addDaysToIsoDate(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return isoDate;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  return utc.toISOString().slice(0, 10);
}

export function isPatientReminderOptedIn(
  patient: Pick<Patient, 'reminderOptIn'> | null | undefined
): boolean {
  return patient?.reminderOptIn === true;
}

export function isPatientEligibleForExternalReminders(
  patient: Pick<Patient, 'recordStatus' | 'reminderOptIn'> | null | undefined
): boolean {
  if (!patient) return false;
  if (isPatientArchived(patient)) return false;
  return isPatientReminderOptedIn(patient);
}

export function normalizeReminderConsentSource(
  source?: string | null
): string | null {
  if (typeof source !== 'string') return null;
  const clean = clampStr(source, REMINDER_CONSENT_SOURCE_MAX_LEN);
  return clean || null;
}

export function buildPatientReminderConsentUpdatePayload<TTimestamp, TClear = null>(params: {
  optIn: boolean;
  uid: string;
  source?: string | null;
  timestampValue: TTimestamp;
  clearTimestampValue?: TClear;
  existingRecordStatus?: PatientRecordStatus;
  existingConsentAt?: FirestoreTimestampLike | null;
}): Record<string, unknown> {
  const {
    optIn,
    uid,
    source,
    timestampValue,
    clearTimestampValue,
    existingRecordStatus,
    existingConsentAt,
  } = params;

  if (!uid || !uid.trim()) {
    throw new Error('Authenticated actor UID is required to update reminder consent.');
  }

  if (optIn && existingRecordStatus === 'archived') {
    throw new Error('Archived patient records cannot be opted into external reminders.');
  }

  const cleanSource =
    normalizeReminderConsentSource(source) ??
    (optIn ? 'clinic-staff-recorded' : 'clinic-staff-opt-out');

  const clearVal =
    clearTimestampValue !== undefined ? clearTimestampValue : null;

  if (optIn) {
    return {
      reminderOptIn: true,
      reminderConsentAt: timestampValue,
      reminderConsentSource: cleanSource,
      reminderOptOutAt: clearVal,
      reminderConsentByUid: uid,
      updatedAt: timestampValue,
      updatedByUid: uid,
    };
  }

  const payload: Record<string, unknown> = {
    reminderOptIn: false,
    reminderOptOutAt: timestampValue,
    reminderConsentSource: cleanSource,
    reminderConsentByUid: uid,
    updatedAt: timestampValue,
    updatedByUid: uid,
  };
  if (existingConsentAt !== undefined) {
    payload.reminderConsentAt = existingConsentAt;
  }
  return payload;
}

export function formatReminderLeadTimesSummary(
  leadTimes?: ReminderLeadTime[]
): string {
  const resolved = resolveReminderLeadTimes(leadTimes);
  if (resolved.length === 0) return 'No lead-time windows selected';
  return resolved
    .map((lt) => {
      if (lt === '48h') return '48 hours before';
      if (lt === '24h') return '24 hours before';
      return 'Due today';
    })
    .join(', ');
}
