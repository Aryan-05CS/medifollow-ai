import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AddPatientModal } from '../src/components/AddPatientModal.tsx';
import { DashboardView } from '../src/components/DashboardView.tsx';
import { FollowUpSchedulerView } from '../src/components/FollowUpSchedulerView.tsx';
import { FollowUpTrackingView } from '../src/components/FollowUpTrackingView.tsx';
import { PatientProfileView } from '../src/components/PatientProfileView.tsx';
import { ReportsView } from '../src/components/ReportsView.tsx';
import { SettingsView } from '../src/components/SettingsView.tsx';
import { createEmptyClinicSettings } from '../src/utils/clinicDefaults.ts';
import type { ClinicSettings, Patient, StaffDoctor } from '../src/types.ts';
import { buildCreatePatientPayload } from '../src/utils/patientHelpers.ts';
import {
  DEFAULT_CLINIC_TIMEZONE,
  DEFAULT_REMINDER_LEAD_TIMES,
  addDaysToIsoDate,
  buildPatientReminderConsentUpdatePayload,
  formatClinicTimestampLabel,
  formatReminderLeadTimesSummary,
  getClinicDateTimeParts,
  getClinicTodayIso,
  isPatientEligibleForExternalReminders,
  isPatientReminderOptedIn,
  isValidIanaTimezone,
  normalizeClinicSettings,
  resolveClinicTimezone,
  resolveReminderLeadTimes,
  validateClinicNotificationSettings,
  validateClinicReminderSettingsInput,
  validateReminderLeadTimes,
} from '../src/utils/reminderPreferences.ts';

const initialSettings: ClinicSettings = createEmptyClinicSettings({
  clinicName: 'Test Clinic',
  clinicLocation: 'Test Location',
  clinicPhone: '(555) 010-0000',
  doctorName: 'Dr. Test Physician',
  doctorRole: 'Clinic Owner',
  doctorSpecialty: 'Endocrinology',
  doctorEmail: 'owner@example.test',
});

const ROOT = process.cwd();
const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
const firestoreRules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const firestoreRulesTest = fs.readFileSync(
  path.join(ROOT, 'firestore.rules.test.ts'),
  'utf8'
);
const blueprintJson = fs.readFileSync(
  path.join(ROOT, 'firebase-blueprint.json'),
  'utf8'
);

const SAMPLE_DOCTORS: StaffDoctor[] = [
  {
    id: 'DR-01',
    name: 'Dr. Claire Bennett, MD',
    role: 'Clinician',
    specialty: 'Endocrinology',
    email: 'c.bennett@clinic.example.org',
  },
];

function makePatient(overrides: Partial<Patient> = {}): Patient {
  return {
    id: 'MF-7D1-1',
    clinicId: 'clinic-alpha-01',
    name: 'Jordan Avery',
    age: 54,
    phone: '(555) 012-3456',
    email: 'jordan.avery@example.org',
    careCategory: 'Type 2 Diabetes Care',
    assignedDoctorId: 'DR-01',
    assignedDoctorName: 'Dr. Claire Bennett, MD',
    lastAppointment: '2026-12-01',
    nextFollowUp: '2026-12-22',
    status: 'Upcoming',
    preferredChannel: 'SMS Reminder',
    clinicNotes: [],
    recordStatus: 'active',
    ...overrides,
  };
}

describe('Phase 7D.1: Reminder Preferences, Clinic Timezone, and Patient Consent', () => {
  it('1. Validates IANA timezone identifiers and defaults unconfigured clinics to Asia/Kolkata without using browser timezone', () => {
    assert.equal(DEFAULT_CLINIC_TIMEZONE, 'Asia/Kolkata');
    assert.equal(isValidIanaTimezone('Asia/Kolkata'), true);
    assert.equal(isValidIanaTimezone('Asia/Dubai'), true);
    assert.equal(isValidIanaTimezone('Europe/London'), true);
    assert.equal(isValidIanaTimezone('America/New_York'), true);
    assert.equal(isValidIanaTimezone('UTC'), true);

    assert.equal(isValidIanaTimezone(''), false);
    assert.equal(isValidIanaTimezone('   '), false);
    assert.equal(isValidIanaTimezone('Invalid/Timezone'), false);
    assert.equal(isValidIanaTimezone('Asia/Kolkata '), false);
    assert.equal(isValidIanaTimezone('EST'), false);

    // Defaults to Asia/Kolkata only when missing/invalid, preserving valid saved timezone
    assert.equal(resolveClinicTimezone(undefined), 'Asia/Kolkata');
    assert.equal(resolveClinicTimezone(null), 'Asia/Kolkata');
    assert.equal(resolveClinicTimezone('Invalid/Zone'), 'Asia/Kolkata');
    assert.equal(resolveClinicTimezone('America/New_York'), 'America/New_York');
  });

  it('2. Computes clinic-timezone-aware dates and timestamps across UTC boundary timestamps', () => {
    // 2026-12-15 20:30:00Z -> 2026-12-16 02:00 AM in Asia/Kolkata (+05:30), 2026-12-15 03:30 PM in America/New_York (-05:00)
    const boundaryInstant = new Date('2026-12-15T20:30:00.000Z');
    const istParts = getClinicDateTimeParts('Asia/Kolkata', boundaryInstant);
    const nyParts = getClinicDateTimeParts('America/New_York', boundaryInstant);
    const dubaiParts = getClinicDateTimeParts('Asia/Dubai', boundaryInstant);

    assert.equal(istParts.timezone, 'Asia/Kolkata');
    assert.equal(istParts.dateIso, '2026-12-16');
    assert.equal(getClinicTodayIso('Asia/Kolkata', boundaryInstant), '2026-12-16');
    assert.match(formatClinicTimestampLabel('Asia/Kolkata', boundaryInstant), /^2026-12-16 02:00 AM$/);

    assert.equal(nyParts.timezone, 'America/New_York');
    assert.equal(nyParts.dateIso, '2026-12-15');
    assert.equal(getClinicTodayIso('America/New_York', boundaryInstant), '2026-12-15');

    assert.equal(dubaiParts.timezone, 'Asia/Dubai');
    assert.equal(dubaiParts.dateIso, '2026-12-16');

    assert.equal(addDaysToIsoDate('2026-12-20', 14), '2027-01-03');
  });

  it('3. Validates reminder lead times and clinic notification settings while preserving legacy clinics', () => {
    const validLeads = validateReminderLeadTimes(['48h', 'due_today']);
    assert.equal(validLeads.valid, true);
    assert.deepEqual(validLeads.normalized, ['48h', 'due_today']);

    // Explicitly empty lead-time array is permitted (disabled lead-time windows)
    assert.equal(validateReminderLeadTimes([]).valid, true);

    // Rejects invalid values and duplicates
    assert.equal(validateReminderLeadTimes(['72h']).valid, false);
    assert.equal(validateReminderLeadTimes(['24h', '24h']).valid, false);
    assert.equal(validateReminderLeadTimes('24h').valid, false);

    // Legacy clinic normalization fills defaults only when fields are missing
    const legacySettings: ClinicSettings = {
      ...initialSettings,
      timezone: undefined,
      reminderLeadTimes: undefined,
    };
    const normalizedLegacy = normalizeClinicSettings(legacySettings);
    assert.equal(normalizedLegacy.timezone, 'Asia/Kolkata');
    assert.deepEqual(normalizedLegacy.reminderLeadTimes, DEFAULT_REMINDER_LEAD_TIMES);

    // Preserves explicitly configured clinic settings
    const configured = normalizeClinicSettings({
      ...initialSettings,
      timezone: 'Europe/London',
      reminderLeadTimes: ['24h'],
    });
    assert.equal(configured.timezone, 'Europe/London');
    assert.deepEqual(configured.reminderLeadTimes, ['24h']);
    assert.deepEqual(resolveReminderLeadTimes([]), []);
    assert.equal(formatReminderLeadTimesSummary(['48h', 'due_today']), '48 hours before, Due today');

    assert.equal(
      validateClinicNotificationSettings({
        upcomingReminders: true,
        overdueAlerts: false,
        contactRequestPriority: true,
        checkInQueueDigest: false,
      }).valid,
      true
    );
    assert.equal(
      validateClinicNotificationSettings({ upcomingReminders: 'yes' }).valid,
      false
    );

    const combinedErrors = validateClinicReminderSettingsInput({
      timezone: 'Bad/Zone',
      reminderLeadTimes: ['bad'],
      notifications: {},
    });
    assert.ok(combinedErrors.timezone);
    assert.ok(combinedErrors.reminderLeadTimes);
    assert.ok(combinedErrors.notifications);
  });

  it('4. Keeps patient reminder opt-in explicit, never infers consent from preferredChannel, and excludes archived patients', () => {
    const legacySmsPatient = makePatient({
      preferredChannel: 'SMS Reminder',
      reminderOptIn: undefined,
      recordStatus: 'active',
    });

    assert.equal(isPatientReminderOptedIn(legacySmsPatient), false);
    assert.equal(isPatientEligibleForExternalReminders(legacySmsPatient), false);

    const optedInActive = makePatient({
      reminderOptIn: true,
      recordStatus: 'active',
    });
    assert.equal(isPatientEligibleForExternalReminders(optedInActive), true);

    const optedInArchived = makePatient({
      reminderOptIn: true,
      recordStatus: 'archived',
    });
    assert.equal(isPatientEligibleForExternalReminders(optedInArchived), false);

    // Create payload defaults reminderOptIn strictly to false unless explicitly true
    const createDefaultPayload = buildCreatePatientPayload({
      clinicId: 'clinic-alpha-01',
      uid: 'uid-staff-1',
      patient: legacySmsPatient,
      timestampValue: 'SERVER_TIME',
    });
    assert.equal(createDefaultPayload.reminderOptIn, false);
    assert.equal(createDefaultPayload.reminderConsentAt, null);
    assert.equal(createDefaultPayload.reminderOptOutAt, null);
    assert.equal(createDefaultPayload.reminderConsentByUid, null);

    const createOptedInPayload = buildCreatePatientPayload({
      clinicId: 'clinic-alpha-01',
      uid: 'uid-staff-1',
      patient: { ...legacySmsPatient, reminderOptIn: true, reminderConsentSource: 'intake-form' },
      timestampValue: 'SERVER_TIME',
    });
    assert.equal(createOptedInPayload.reminderOptIn, true);
    assert.equal(createOptedInPayload.reminderConsentAt, 'SERVER_TIME');
    assert.equal(createOptedInPayload.reminderConsentSource, 'intake-form');
    assert.equal(createOptedInPayload.reminderConsentByUid, 'uid-staff-1');

    // Explicit opt-out records withdrawal timestamp and source
    const optOutPayload = buildPatientReminderConsentUpdatePayload({
      optIn: false,
      uid: 'uid-clinician-1',
      source: 'patient-profile',
      timestampValue: 'SERVER_TIME',
      existingRecordStatus: 'active',
      existingConsentAt: 'OLD_CONSENT_TS',
    });
    assert.equal(optOutPayload.reminderOptIn, false);
    assert.equal(optOutPayload.reminderOptOutAt, 'SERVER_TIME');
    assert.equal(optOutPayload.reminderConsentByUid, 'uid-clinician-1');
    assert.equal(optOutPayload.reminderConsentAt, 'OLD_CONSENT_TS');

    // Archived patients cannot be opted in
    assert.throws(() => {
      buildPatientReminderConsentUpdatePayload({
        optIn: true,
        uid: 'uid-clinician-1',
        source: 'patient-profile',
        timestampValue: 'SERVER_TIME',
        existingRecordStatus: 'archived',
      });
    }, /Archived patient records cannot be opted into external reminders/);
  });

  it('5. Renders SettingsView, AddPatientModal, and PatientProfileView with accurate non-misleading controls and default opt-out posture', () => {
    const ownerSettingsHtml = renderToStaticMarkup(
      React.createElement(SettingsView, {
        clinicId: 'clinic-alpha-01',
        isClinicOwner: true,
        settings: {
          ...initialSettings,
          timezone: 'Asia/Dubai',
          reminderLeadTimes: ['48h', '24h'],
        },
        onUpdateSettings: () => true,
        onRequestResetDemoData: () => {},
      })
    );

    assert.match(ownerSettingsHtml, /Clinic IANA Timezone/);
    assert.match(ownerSettingsHtml, /Asia\/Dubai/);
    assert.match(ownerSettingsHtml, /48 hours before appointment/);
    assert.match(ownerSettingsHtml, /24 hours before appointment/);
    assert.match(ownerSettingsHtml, /Due today/);
    assert.match(ownerSettingsHtml, /External SMS\/email delivery is not active in this release/);
    assert.doesNotMatch(ownerSettingsHtml, /prototype configuration only/i);

    const staffSettingsHtml = renderToStaticMarkup(
      React.createElement(SettingsView, {
        clinicId: 'clinic-alpha-01',
        isClinicOwner: false,
        settings: initialSettings,
        onUpdateSettings: () => true,
        onRequestResetDemoData: () => {},
      })
    );
    assert.match(staffSettingsHtml, /restricted to the clinic owner/);
    assert.match(staffSettingsHtml, /<select disabled=""[^>]*aria-label="Clinic IANA Timezone"/);

    // New patient modal keeps reminder opt-in unchecked by default
    const addModalHtml = renderToStaticMarkup(
      React.createElement(AddPatientModal, {
        isOpen: true,
        editingPatient: null,
        clinicTimezone: 'America/New_York',
        todayIso: '2026-12-15',
        onClose: () => {},
        doctors: SAMPLE_DOCTORS,
        onAddPatient: () => {},
      })
    );
    assert.match(addModalHtml, /External Appointment Reminder Consent \(Opt-In\)/);
    assert.match(addModalHtml, /Preferred Channel alone does not grant reminder consent/);
    assert.doesNotMatch(addModalHtml, /type="checkbox"[^>]*checked=""/);

    // PatientProfileView shows opt-in controls and uses clinic todayIso
    const profileNotOptedHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient: makePatient({ reminderOptIn: false, nextFollowUp: '2026-12-18' }),
        allPatients: [makePatient()],
        appointments: [
          {
            id: 'APT-TZ-1',
            patientId: 'MF-7D1-1',
            patientName: 'Jordan Avery',
            doctorName: 'Dr. Claire Bennett, MD',
            date: '2026-12-18',
            time: '09:30 AM',
            type: 'Routine Follow-Up',
            repeatFrequency: 'Monthly',
            status: 'Scheduled',
            reminderStatus: 'Scheduled',
            notes: '',
          },
        ],
        checkIns: [],
        clinicTimezone: 'Asia/Kolkata',
        todayIso: '2026-12-18',
        onBackToList: () => {},
        onSelectPatient: () => {},
        onEditPatient: () => {},
        onUpdatePatientReminderConsent: () => {},
        onAddNote: () => {},
        onScheduleForPatient: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onMarkCheckInReviewed: () => {},
      })
    );
    assert.match(profileNotOptedHtml, /External Reminder Consent/);
    assert.match(profileNotOptedHtml, /Not Opted In/);
    assert.match(profileNotOptedHtml, /Record Opt-In Consent/);
    assert.match(profileNotOptedHtml, /DUE TODAY/);

    const profileOptedInHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient: makePatient({
          reminderOptIn: true,
          reminderConsentSource: 'intake-form',
          reminderConsentByUid: 'uid-staff-1',
        }),
        allPatients: [makePatient()],
        appointments: [],
        checkIns: [],
        clinicTimezone: 'Asia/Kolkata',
        todayIso: '2026-12-18',
        memberDirectory: { 'uid-staff-1': { displayName: 'Coordinator Maya' } },
        onBackToList: () => {},
        onSelectPatient: () => {},
        onEditPatient: () => {},
        onUpdatePatientReminderConsent: () => {},
        onAddNote: () => {},
        onScheduleForPatient: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onMarkCheckInReviewed: () => {},
      })
    );
    assert.match(profileOptedInHtml, /Opted In/);
    assert.match(profileOptedInHtml, /Withdraw Consent \(Opt Out\)/);
    assert.match(profileOptedInHtml, /Coordinator Maya/);
    assert.match(profileOptedInHtml, /intake-form/);

    const profileArchivedHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient: makePatient({ recordStatus: 'archived', reminderOptIn: true }),
        allPatients: [makePatient()],
        appointments: [],
        checkIns: [],
        clinicTimezone: 'Asia/Kolkata',
        todayIso: '2026-12-18',
        onBackToList: () => {},
        onSelectPatient: () => {},
        onEditPatient: () => {},
        onUpdatePatientReminderConsent: () => {},
        onAddNote: () => {},
        onScheduleForPatient: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onMarkCheckInReviewed: () => {},
      })
    );
    assert.match(profileArchivedHtml, /Ineligible \(Archived\)/);
    assert.doesNotMatch(profileArchivedHtml, /Record Opt-In Consent/);
  });

  it('6. Passes clinic timezone props across DashboardView, FollowUpSchedulerView, FollowUpTrackingView, and ReportsView', () => {
    const p = makePatient({ nextFollowUp: '2026-12-18', reminderOptIn: false });
    const dashboardHtml = renderToStaticMarkup(
      React.createElement(DashboardView, {
        patients: [p],
        appointments: [],
        checkIns: [],
        activities: [],
        clinicTimezone: 'Asia/Dubai',
        todayIso: '2026-12-18',
        onNavigate: () => {},
        onSelectPatient: () => {},
        onOpenAddPatient: () => {},
        onMarkCheckInReviewed: () => {},
        onResolveContactRequest: () => {},
      })
    );
    assert.match(dashboardHtml, /2026-12-18 \(Asia\/Dubai\)/);

    const schedulerHtml = renderToStaticMarkup(
      React.createElement(FollowUpSchedulerView, {
        patients: [p],
        appointments: [],
        clinicTimezone: 'Europe/London',
        todayIso: '2026-12-18',
        reminderLeadTimes: ['48h', 'due_today'],
        onCreateAppointment: () => {},
        onUpdateReminder: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onSelectPatient: () => {},
      })
    );
    assert.match(schedulerHtml, /Clinic timezone: Europe\/London/);
    assert.match(schedulerHtml, /48 hours before, Due today/);

    const trackingHtml = renderToStaticMarkup(
      React.createElement(FollowUpTrackingView, {
        patients: [p],
        appointments: [],
        checkIns: [],
        doctors: SAMPLE_DOCTORS,
        clinicTimezone: 'Asia/Dubai',
        todayIso: '2026-12-18',
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onUpdatePatientStatus: () => {},
        onResolveContactRequest: () => {},
        onMarkCheckInReviewedByPatient: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
      })
    );
    assert.match(trackingHtml, /No reminder opt-in/);

    const reportsHtml = renderToStaticMarkup(
      React.createElement(ReportsView, {
        clinicName: 'Oakridge Clinic',
        patients: [p],
        appointments: [],
        checkIns: [],
        doctors: SAMPLE_DOCTORS,
        clinicTimezone: 'America/New_York',
        todayIso: '2026-12-18',
      })
    );
    assert.match(reportsHtml, /Generated: 2026-12-18 \(America\/New_York\)/);
  });

  it('7. Removes hardcoded TODAY_ISO from App.tsx live calculations and enforces rules + blueprint alignment', () => {
    assert.doesNotMatch(appTsx, /\bTODAY_ISO\b/);
    assert.match(appTsx, /resolveClinicTimezone\(settings\.timezone\)/);
    assert.match(appTsx, /getClinicTodayIso\(resolvedClinicTimezone\)/);
    assert.match(appTsx, /formatClinicTimestampLabel\(resolvedClinicTimezone\)/);

    assert.match(firestoreRules, /function isValidClinicTimezone\(tz\)/);
    assert.match(firestoreRules, /function isValidReminderLeadTimes\(list\)/);
    assert.match(firestoreRules, /function hasValidClinicUpdateFields\(inc, ext\)[\s\S]*'timezone', 'reminderLeadTimes'/);
    assert.match(firestoreRules, /match \/clinics\/\{clinicId\}[\s\S]*allow update:[\s\S]*isClinicOwner\(clinicId\)[\s\S]*hasValidClinicUpdateFields\(incoming\(\), existing\(\)\)/);
    assert.match(firestoreRules, /hasValidPatientConsentCreate\(incoming\(\)\)/);
    assert.match(firestoreRules, /hasValidPatientConsentUpdate\(inc, ext/);
    assert.match(firestoreRules, /inc\.reminderConsentByUid == request\.auth\.uid/);
    assert.match(firestoreRules, /inc\.reminderConsentAt == request\.time/);
    assert.match(firestoreRules, /inc\.reminderOptOutAt == request\.time/);
    assert.match(firestoreRules, /inc\.reminderConsentAt == ext\.reminderConsentAt/);
    assert.match(firestoreRules, /existingPatientRecordStatus\(ext\) == 'active'/);

    assert.match(blueprintJson, /"timezone"/);
    assert.match(blueprintJson, /"reminderLeadTimes"/);
    assert.match(blueprintJson, /"reminderOptIn"/);
    assert.match(blueprintJson, /"reminderConsentByUid"/);

    assert.match(
      firestoreRulesTest,
      /19\. Phase 7D\.1 Clinic Timezone, Reminder Lead Times & Patient Reminder Consent:/
    );
  });
});
