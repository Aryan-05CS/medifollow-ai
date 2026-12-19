import type { ClinicNotificationSettings, ClinicSettings, QuestionnaireQuestion } from '../types';
import { DEFAULT_CLINIC_TIMEZONE, DEFAULT_REMINDER_LEAD_TIMES } from './reminderPreferences';

export const DEFAULT_CLINIC_NOTIFICATIONS: ClinicNotificationSettings = {
  upcomingReminders: true,
  overdueAlerts: true,
  contactRequestPriority: true,
  checkInQueueDigest: false,
};

export const DEFAULT_CLINIC_QUESTIONNAIRE: QuestionnaireQuestion[] = [
  {
    id: 'Q-01',
    prompt: 'How have you been feeling since your last visit?',
    fieldKey: 'feeling',
    enabled: true,
    required: true,
  },
  {
    id: 'Q-02',
    prompt: 'Do you have any concerns you want your doctor to review?',
    fieldKey: 'concernsForDoctor',
    enabled: true,
    required: false,
  },
  {
    id: 'Q-03',
    prompt:
      'Have you completed the monitoring or care tasks your doctor asked you to complete?',
    fieldKey: 'completedCareTasks',
    enabled: true,
    required: true,
  },
  {
    id: 'Q-04',
    prompt: 'Would you like the clinic to contact you?',
    fieldKey: 'contactRequested',
    enabled: true,
    required: true,
  },
  {
    id: 'Q-05',
    prompt: 'When was your last scheduled visit?',
    fieldKey: 'lastScheduledVisit',
    enabled: true,
    required: false,
  },
];

export function getDisplayInitials(name?: string, fallback = 'MC'): string {
  const parts = (name ?? '')
    .replace(/,.*$/, '')
    .replace(/^Dr\.\s*/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return fallback;
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function createEmptyClinicSettings(overrides?: {
  clinicName?: string;
  clinicLocation?: string;
  clinicPhone?: string;
  doctorName?: string;
  doctorRole?: string;
  doctorSpecialty?: string;
  doctorEmail?: string;
}): ClinicSettings {
  const primaryName = (overrides?.doctorName ?? '').trim() || 'Clinic Administrator';
  const primaryRole = (overrides?.doctorRole ?? '').trim() || 'Clinic Owner';
  const primarySpecialty =
    (overrides?.doctorSpecialty ?? '').trim() || 'Care Coordination';
  const primaryEmail = (overrides?.doctorEmail ?? '').trim().toLowerCase();

  return {
    clinicName: (overrides?.clinicName ?? '').trim(),
    clinicLocation: (overrides?.clinicLocation ?? '').trim(),
    clinicPhone: (overrides?.clinicPhone ?? '').trim(),
    primaryDoctor: {
      id: 'DR-01',
      name: primaryName,
      role: primaryRole,
      specialty: primarySpecialty,
      email: primaryEmail,
      avatarUrl: '',
    },
    staffDoctors: [
      {
        id: 'DR-01',
        name: primaryName,
        role: primaryRole,
        specialty: primarySpecialty,
        email: primaryEmail,
      },
    ],
    timezone: DEFAULT_CLINIC_TIMEZONE,
    reminderLeadTimes: [...DEFAULT_REMINDER_LEAD_TIMES],
    notifications: { ...DEFAULT_CLINIC_NOTIFICATIONS },
    questionnaire: DEFAULT_CLINIC_QUESTIONNAIRE.map((q) => ({ ...q })),
  };
}
