import React, { useEffect, useState } from 'react';
import { Check, Clock, Globe, Lock, Plus, Trash2 } from 'lucide-react';
import {
  ClinicSettings,
  QuestionnaireQuestion,
  ReminderLeadTime,
} from '../types';
import { getDisplayInitials } from '../utils/clinicDefaults';
import {
  CLINIC_TIMEZONE_OPTIONS,
  REMINDER_LEAD_TIME_OPTIONS,
  getClinicDateTimeParts,
  resolveClinicTimezone,
  resolveReminderLeadTimes,
  validateClinicReminderSettingsInput,
} from '../utils/reminderPreferences';

interface SettingsViewProps {
  clinicId: string;
  isClinicOwner?: boolean;
  settings: ClinicSettings;
  onUpdateSettings: (updated: ClinicSettings) => Promise<boolean> | boolean | void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  clinicId,
  isClinicOwner = true,
  settings,
  onUpdateSettings,
}) => {
  const [clinicName, setClinicName] = useState(settings.clinicName);
  const [clinicLocation, setClinicLocation] = useState(settings.clinicLocation);
  const [clinicPhone, setClinicPhone] = useState(settings.clinicPhone);
  const [timezone, setTimezone] = useState(resolveClinicTimezone(settings.timezone));
  const [reminderLeadTimes, setReminderLeadTimes] = useState<ReminderLeadTime[]>(
    resolveReminderLeadTimes(settings.reminderLeadTimes)
  );

  const [doctorName, setDoctorName] = useState(settings.primaryDoctor.name);
  const [doctorRole, setDoctorRole] = useState(settings.primaryDoctor.role);
  const [doctorSpecialty, setDoctorSpecialty] = useState(settings.primaryDoctor.specialty);
  const [doctorEmail, setDoctorEmail] = useState(settings.primaryDoctor.email);
  const [avatarFailed, setAvatarFailed] = useState(false);

  const [notifications, setNotifications] = useState(settings.notifications);
  const [questionnaire, setQuestionnaire] = useState<QuestionnaireQuestion[]>(
    settings.questionnaire
  );
  const [newQuestionPrompt, setNewQuestionPrompt] = useState('');
  const [savedBanner, setSavedBanner] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setClinicName(settings.clinicName);
    setClinicLocation(settings.clinicLocation);
    setClinicPhone(settings.clinicPhone);
    setTimezone(resolveClinicTimezone(settings.timezone));
    setReminderLeadTimes(resolveReminderLeadTimes(settings.reminderLeadTimes));
    setDoctorName(settings.primaryDoctor.name);
    setDoctorRole(settings.primaryDoctor.role);
    setDoctorSpecialty(settings.primaryDoctor.specialty);
    setDoctorEmail(settings.primaryDoctor.email);
    setNotifications(settings.notifications);
    setQuestionnaire(settings.questionnaire);
  }, [settings]);

  const handleSaveAll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isClinicOwner) {
      setErrorMsg('Only the clinic owner can update workspace settings.');
      return;
    }
    if (!clinicName.trim() || !doctorName.trim()) {
      setErrorMsg('Clinic name and primary clinician name cannot be empty.');
      return;
    }
    const validationErrors = validateClinicReminderSettingsInput({
      timezone,
      reminderLeadTimes,
      notifications,
    });
    const firstValidationError = Object.values(validationErrors)[0];
    if (firstValidationError) {
      setErrorMsg(firstValidationError);
      return;
    }
    setErrorMsg('');

    const updatedStaff = settings.staffDoctors.map((doc) =>
      doc.id === settings.primaryDoctor.id
        ? {
            ...doc,
            name: doctorName.trim(),
            role: doctorRole.trim(),
            specialty: doctorSpecialty.trim(),
            email: doctorEmail.trim(),
          }
        : doc
    );

    const result = await onUpdateSettings({
      ...settings,
      clinicName: clinicName.trim(),
      clinicLocation: clinicLocation.trim() || settings.clinicLocation,
      clinicPhone: clinicPhone.trim() || settings.clinicPhone,
      timezone,
      reminderLeadTimes,
      primaryDoctor: {
        ...settings.primaryDoctor,
        name: doctorName.trim(),
        role: doctorRole.trim() || settings.primaryDoctor.role,
        specialty: doctorSpecialty.trim() || settings.primaryDoctor.specialty,
        email: doctorEmail.trim() || settings.primaryDoctor.email,
      },
      staffDoctors: updatedStaff,
      notifications,
      questionnaire,
    });

    if (result !== false) {
      setSavedBanner(true);
      setTimeout(() => setSavedBanner(false), 3000);
    } else {
      setErrorMsg('Failed to save clinic settings to Cloud Firestore.');
    }
  };

  const handleToggleLeadTime = (value: ReminderLeadTime) => {
    setReminderLeadTimes((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]
    );
  };

  const timezoneOptions = CLINIC_TIMEZONE_OPTIONS.some((opt) => opt.value === timezone)
    ? CLINIC_TIMEZONE_OPTIONS
    : [{ value: timezone, label: `${timezone} (Configured IANA)` }, ...CLINIC_TIMEZONE_OPTIONS];
  const clinicTimePreview = getClinicDateTimeParts(timezone);

  const handleAddQuestion = () => {
    if (!isClinicOwner) return;
    const prompt = newQuestionPrompt.trim();
    if (!prompt) return;
    setQuestionnaire((prev) => [
      ...prev,
      {
        id: `Q-${Date.now()}`,
        prompt,
        fieldKey: 'custom',
        enabled: true,
        required: false,
      },
    ]);
    setNewQuestionPrompt('');
  };

  const handleToggleQuestion = (id: string) => {
    if (!isClinicOwner) return;
    setQuestionnaire((prev) =>
      prev.map((q) => (q.id === id ? { ...q, enabled: !q.enabled } : q))
    );
  };

  const handleUpdateQuestionPrompt = (id: string, prompt: string) => {
    if (!isClinicOwner) return;
    setQuestionnaire((prev) =>
      prev.map((q) => (q.id === id ? { ...q, prompt } : q))
    );
  };

  const handleDeleteCustomQuestion = (id: string) => {
    if (!isClinicOwner) return;
    setQuestionnaire((prev) => prev.filter((q) => q.id !== id));
  };

  return (
    <form onSubmit={handleSaveAll} noValidate className="space-y-6 max-w-5xl">
      {!isClinicOwner && (
        <div className="flex items-start gap-2.5 px-4 py-3 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-xl">
          <Lock className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
          <span>
            Workspace settings are restricted to the clinic owner.
            You can view the current configuration below.
          </span>
        </div>
      )}
      {errorMsg && (
        <div className="px-4 py-3 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-xl">
          {errorMsg}
        </div>
      )}
      {savedBanner && (
        <div className="flex items-center gap-2 px-4 py-3 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl">
          <Check className="w-4 h-4 text-emerald-700" />
          <span>Clinic settings saved to Cloud Firestore and applied across the workspace.</span>
        </div>
      )}

      {/* Clinic Profile + Primary Doctor Profile */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Clinic Name &amp; Profile
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Appears on the workspace sidebar, check-in header, and exported reports
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Assigned Clinic ID
            </label>
            <input
              type="text"
              value={clinicId}
              readOnly
              className="w-full px-3 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-600 rounded-lg font-mono cursor-not-allowed"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Clinic Name
            </label>
            <input
              type="text"
              value={clinicName}
              disabled={!isClinicOwner}
              onChange={(e) => setClinicName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Facility Location
            </label>
            <input
              type="text"
              value={clinicLocation}
              disabled={!isClinicOwner}
              onChange={(e) => setClinicLocation(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Front Desk Phone (Placeholder)
            </label>
            <input
              type="text"
              value={clinicPhone}
              disabled={!isClinicOwner}
              onChange={(e) => setClinicPhone(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums disabled:bg-slate-50 disabled:text-slate-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            />
          </div>
        </div>

        {/* Doctor Profile */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-4">
            {!avatarFailed && settings.primaryDoctor.avatarUrl ? (
              <img
                src={settings.primaryDoctor.avatarUrl}
                alt={doctorName}
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="w-14 h-14 rounded-full object-cover border border-slate-200 shrink-0"
              />
            ) : (
              <div className="w-14 h-14 rounded-full bg-navy-900 text-white flex items-center justify-center text-sm font-semibold shrink-0">
                {getDisplayInitials(doctorName)}
              </div>
            )}
            <div>
              <h2 className="text-base font-semibold text-slate-900">Doctor Profile</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Primary clinician workspace identity
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Clinician Name
              </label>
              <input
                type="text"
                value={doctorName}
                disabled={!isClinicOwner}
                onChange={(e) => setDoctorName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
              <input
                type="text"
                value={doctorRole}
                disabled={!isClinicOwner}
                onChange={(e) => setDoctorRole(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Specialty Focus
              </label>
              <input
                type="text"
                value={doctorSpecialty}
                disabled={!isClinicOwner}
                onChange={(e) => setDoctorSpecialty(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Clinic Email
              </label>
              <input
                type="email"
                value={doctorEmail}
                disabled={!isClinicOwner}
                onChange={(e) => setDoctorEmail(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Clinic Timezone & Reminder Lead-Time Preferences */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Clinic Timezone &amp; Reminder Preferences
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Persisted clinic preferences used for timezone-aware follow-up dates, coordination queues, and future reminder eligibility. External SMS/email delivery is not active in this release.
            </p>
          </div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono tabular-nums text-teal-900 bg-teal-50 border border-teal-200 rounded-md">
            <Clock className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
            <span>Clinic date: {clinicTimePreview.timestampLabel}</span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="space-y-1.5">
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <Globe className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              <span>Clinic IANA Timezone</span>
            </label>
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              disabled={!isClinicOwner}
              aria-label="Clinic IANA Timezone"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            >
              {timezoneOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-500">
              Used for clinic calendar calculations instead of browser local time. Legacy clinics without a configured timezone default to Asia/Kolkata.
            </p>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-700">
              Reminder Lead-Time Windows
            </div>
            <div className="space-y-2">
              {REMINDER_LEAD_TIME_OPTIONS.map((opt) => {
                const checked = reminderLeadTimes.includes(opt.value);
                return (
                  <label
                    key={opt.value}
                    className={`flex items-start justify-between gap-3 p-3 border border-slate-200 rounded-lg ${
                      isClinicOwner ? 'cursor-pointer hover:bg-slate-50/60' : 'opacity-75'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-semibold text-slate-900">{opt.label}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">{opt.description}</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!isClinicOwner}
                      onChange={() => handleToggleLeadTime(opt.value)}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                    />
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Notification Preferences */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Clinic Coordination &amp; Alert Preferences
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Saved in Cloud Firestore for workspace coordination views and reminder scheduling readiness (owner-editable only)
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {(
            [
              {
                key: 'upcomingReminders',
                title: 'Upcoming Appointment Reminders',
                desc: 'Enable reminder readiness tracking for upcoming scheduled follow-ups',
              },
              {
                key: 'overdueAlerts',
                title: 'Overdue Follow-Up Alerts',
                desc: 'Highlight missed and overdue follow-ups in clinic coordination views',
              },
              {
                key: 'contactRequestPriority',
                title: 'Patient Contact Request Priority',
                desc: 'Surface callback requests at the top of clinic staff tracking',
              },
              {
                key: 'checkInQueueDigest',
                title: 'Daily Check-In Queue Summary',
                desc: 'Group unreviewed pre-visit forms for morning triage',
              },
            ] as const
          ).map((item) => {
            const checked = notifications[item.key];
            return (
              <label
                key={item.key}
                className={`flex items-start justify-between gap-4 p-3.5 border border-slate-200 rounded-lg ${
                  isClinicOwner ? 'cursor-pointer hover:bg-slate-50/60' : 'opacity-75'
                }`}
              >
                <div>
                  <div className="text-xs font-semibold text-slate-900">{item.title}</div>
                  <div className="text-xs text-slate-500 mt-0.5">{item.desc}</div>
                </div>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!isClinicOwner}
                  onChange={() =>
                    setNotifications((prev) => ({
                      ...prev,
                      [item.key]: !prev[item.key],
                    }))
                  }
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                />
              </label>
            );
          })}
        </div>
      </div>

      {/* Patient Questionnaire Settings */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Patient Check-In Questionnaire Settings
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Customize non-diagnostic check-in prompts displayed in the Patient Check-In preview
          </p>
        </div>

        <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
          {questionnaire.map((q, idx) => (
            <div key={q.id} className="p-3.5 flex items-center gap-3">
              <input
                type="checkbox"
                checked={q.enabled}
                disabled={!isClinicOwner}
                onChange={() => handleToggleQuestion(q.id)}
                aria-label={`Enable question ${idx + 1}`}
                className="h-4 w-4 rounded border-slate-300 text-teal-700 disabled:cursor-not-allowed focus:ring-teal-600 shrink-0"
              />
              <input
                type="text"
                value={q.prompt}
                disabled={!isClinicOwner}
                onChange={(e) => handleUpdateQuestionPrompt(q.id, e.target.value)}
                className={`flex-1 px-2.5 py-1.5 text-xs border border-slate-200 rounded-md disabled:cursor-not-allowed focus:outline-none focus:border-teal-600 ${
                  q.enabled && isClinicOwner ? 'text-slate-900 bg-white' : 'text-slate-500 bg-slate-50'
                }`}
              />
              {q.fieldKey === 'custom' && isClinicOwner && (
                <button
                  type="button"
                  onClick={() => handleDeleteCustomQuestion(q.id)}
                  className="p-1.5 text-slate-400 hover:text-rose-600 rounded-md"
                  aria-label="Remove custom question"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}
        </div>

        {isClinicOwner && (
          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <input
              type="text"
              value={newQuestionPrompt}
              onChange={(e) => setNewQuestionPrompt(e.target.value)}
              placeholder="Add a custom coordination question (e.g., Do you need lab requisition forms?)..."
              className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            />
            <button
              type="button"
              onClick={handleAddQuestion}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Question</span>
            </button>
          </div>
        )}
      </div>

      {/* Cloud Firestore Workspace Info */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Cloud Firestore Clinic Database
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Patients, appointments, check-ins, and settings are isolated in Cloud Firestore
            under Clinic ID <span className="font-mono text-slate-700">{clinicId}</span>.
          </p>
        </div>
      </div>

      {isClinicOwner && (
        <div className="flex justify-end">
          <button
            type="submit"
            className="px-5 py-2.5 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
          >
            Save Clinic Settings
          </button>
        </div>
      )}
    </form>
  );
};
