import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createPortalApp, type VerifiedClinicianToken } from '../server.ts';
import type { DecodedFirestoreDocument, FirestoreRestClient } from '../server/firestoreRest.ts';
import { generatePortalToken, hashPortalToken } from '../server/portalService.ts';
import { FollowUpTrackingView } from '../src/components/FollowUpTrackingView.tsx';
import {
  HISTORICAL_ONLY_FILTER_CHANNELS,
  ReminderDeliveryView,
  SUPPORTED_MOCK_DISPATCH_CHANNELS,
  computeReminderDeliveryMetrics,
  getReminderChannelFilterNotice,
  type DeliveryLogItem,
} from '../src/components/ReminderDeliveryView.tsx';
import { ReportsView, computeReportMetrics } from '../src/components/ReportsView.tsx';
import { SettingsView } from '../src/components/SettingsView.tsx';
import type {
  Appointment,
  CheckInSubmission,
  ClinicSettings,
  Patient,
  StaffDoctor,
} from '../src/types.ts';

const ROOT = process.cwd();
const TODAY = '2026-12-22';

const DOCTORS: StaffDoctor[] = [
  {
    id: 'DOC-1',
    name: 'Dr. Alice Patel',
    role: 'Primary Physician',
    specialty: 'Diabetes Care',
    email: 'alice@clinic.test',
  },
  {
    id: 'DOC-2',
    name: 'Dr. Ben Rivera',
    role: 'Endocrinologist',
    specialty: 'Metabolic Health',
    email: 'ben@clinic.test',
  },
];

function makePatient(id: string, assignedDoctorName: string): Patient {
  return {
    id,
    clinicId: 'clinic-a',
    name: `Patient ${id}`,
    age: 45,
    phone: '555-0101',
    email: `${id.toLowerCase()}@example.test`,
    careCategory: 'Type 2 Diabetes Care',
    assignedDoctorId: assignedDoctorName === 'Dr. Alice Patel' ? 'DOC-1' : 'DOC-2',
    assignedDoctorName,
    lastAppointment: '2026-11-01',
    nextFollowUp: '2026-12-28',
    status: 'Upcoming',
    preferredChannel: 'Portal',
    clinicNotes: [],
  };
}

function makeAppointment(
  id: string,
  patientId: string,
  doctorName: string,
  date: string,
  status: Appointment['status']
): Appointment {
  return {
    id,
    clinicId: 'clinic-a',
    patientId,
    patientName: `Patient ${patientId}`,
    doctorName,
    date,
    time: '09:00 AM',
    type: 'Routine Follow-Up',
    repeatFrequency: 'One-time',
    status,
    reminderStatus: 'Scheduled',
    notes: '',
  };
}

function makeCheckIn(
  id: string,
  patientId: string,
  reviewStatus: CheckInSubmission['reviewStatus'],
  extra: Partial<CheckInSubmission> = {}
): CheckInSubmission {
  return {
    id,
    patientId,
    patientName: `Patient ${patientId}`,
    submittedAt: '2026-12-20 10:00',
    feeling: 'Feeling well',
    concernsForDoctor: '',
    completedCareTasks: 'Yes, all tasks',
    contactRequested: false,
    preferredContactMethod: 'No Contact Needed',
    lastScheduledVisit: '2026-11-01',
    customAnswers: {},
    reviewStatus,
    ...extra,
  };
}

function makeSettings(): ClinicSettings {
  return {
    clinicName: 'Metro Diabetes Clinic',
    clinicLocation: 'Suite 400',
    clinicPhone: '555-0199',
    timezone: 'Asia/Kolkata',
    reminderLeadTimes: ['24h', 'due_today'],
    primaryDoctor: {
      id: 'DOC-1',
      name: 'Dr. Alice Patel',
      role: 'Primary Physician',
      specialty: 'Diabetes Care',
      email: 'alice@clinic.test',
      avatarUrl: '',
    },
    staffDoctors: DOCTORS,
    notifications: {
      upcomingReminders: true,
      overdueAlerts: true,
      contactRequestPriority: true,
      checkInQueueDigest: true,
    },
    questionnaire: [
      {
        id: 'Q-1',
        prompt: 'How are you feeling?',
        fieldKey: 'feeling',
        enabled: true,
        required: true,
      },
      {
        id: 'Q-CUSTOM',
        prompt: 'Do you need a lab slip?',
        fieldKey: 'custom',
        enabled: true,
        required: false,
      },
    ],
  };
}

async function withServer(
  app: ReturnType<typeof createPortalApp>,
  fn: (baseUrl: string) => Promise<void>
) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral port');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function createNoOpRestClient(
  docs: Record<string, Record<string, unknown>> = {}
): { client: FirestoreRestClient; callCount: () => number } {
  let count = 0;
  const client: FirestoreRestClient = {
    projectId: 'secret-test-project-id',
    databaseId: 'secret-test-db-id',
    async getDocument<T = Record<string, unknown>>(docPath: string) {
      count += 1;
      const entry = docs[docPath];
      if (!entry) return null;
      return {
        name: `projects/secret-test-project-id/databases/secret-test-db-id/documents/${docPath}`,
        id: docPath.split('/').pop() ?? docPath,
        data: entry as T,
      } as DecodedFirestoreDocument<T>;
    },
    async runQuery<T = Record<string, unknown>>() {
      count += 1;
      return [] as DecodedFirestoreDocument<T>[];
    },
    async commitWrites() {
      count += 1;
    },
  };
  return { client, callCount: () => count };
}

describe('Phase 11.2: Quick Reliability and Accuracy Fixes', () => {
  it('Task 1: FollowUpTrackingView shows partial-totals banner only when collections are truncated and receives flags from App.tsx', () => {
    const baseProps = {
      patients: [makePatient('P-1', 'Dr. Alice Patel')],
      appointments: [makeAppointment('A-1', 'P-1', 'Dr. Alice Patel', '2026-12-25', 'Scheduled')],
      checkIns: [],
      doctors: DOCTORS,
      todayIso: TODAY,
      onSelectPatient: () => {},
      onScheduleForPatient: () => {},
      onUpdatePatientStatus: () => {},
      onResolveContactRequest: () => {},
      onMarkCheckInReviewedByPatient: () => {},
      onEditAppointment: () => {},
      onDeleteAppointment: () => {},
    };

    const cleanHtml = renderToStaticMarkup(React.createElement(FollowUpTrackingView, baseProps));
    assert.doesNotMatch(cleanHtml, /Partial tracking totals/i);

    const partialHtml = renderToStaticMarkup(
      React.createElement(FollowUpTrackingView, {
        ...baseProps,
        patientsTruncated: true,
        appointmentsTruncated: true,
        checkInsTruncated: true,
      })
    );
    const statusMatches = partialHtml.match(/Partial tracking totals/gi) ?? [];
    assert.equal(statusMatches.length, 1);
    assert.match(partialHtml, /patients, appointments, check-ins/);
    assert.match(partialHtml, /not complete clinic-wide totals/i);

    const singleHtml = renderToStaticMarkup(
      React.createElement(FollowUpTrackingView, {
        ...baseProps,
        appointmentsTruncated: true,
      })
    );
    assert.match(singleHtml, /\(appointments exceed the live loaded window\)/);

    const appSource = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
    const trackingBlockMatch = appSource.match(
      /activeModule === 'tracking' && \(\s*<FollowUpTrackingView[\s\S]*?\/>/
    );
    assert.ok(trackingBlockMatch, 'FollowUpTrackingView render block must exist in App.tsx');
    assert.match(trackingBlockMatch[0], /patientsTruncated=\{patientPagination\.hasMore\}/);
    assert.match(trackingBlockMatch[0], /appointmentsTruncated=\{appointmentsTruncated\}/);
    assert.match(trackingBlockMatch[0], /checkInsTruncated=\{checkInsTruncated\}/);
  });

  it('Task 2: ReportsView aligns overdue calculations with followUpTracking.ts without double-counting', () => {
    const patients = [makePatient('P-1', 'Dr. Alice Patel')];
    const appointments: Appointment[] = [
      makeAppointment('A-COMP', 'P-1', 'Dr. Alice Patel', '2026-12-10', 'Completed'),
      makeAppointment('A-MARKED-OD', 'P-1', 'Dr. Alice Patel', TODAY, 'Overdue'),
      makeAppointment('A-PAST-SCHED', 'P-1', 'Dr. Alice Patel', '2026-12-20', 'Scheduled'),
      makeAppointment('A-TODAY-SCHED', 'P-1', 'Dr. Alice Patel', TODAY, 'Scheduled'),
      makeAppointment('A-FUTURE-SCHED', 'P-1', 'Dr. Alice Patel', '2026-12-30', 'Scheduled'),
      makeAppointment('A-MISSED', 'P-1', 'Dr. Alice Patel', '2026-12-15', 'Missed'),
      makeAppointment('A-CANCELLED', 'P-1', 'Dr. Alice Patel', '2026-12-12', 'Cancelled'),
      makeAppointment('A-RESCHED', 'P-1', 'Dr. Alice Patel', '2026-12-14', 'Rescheduled'),
    ];

    const metrics = computeReportMetrics({
      patients,
      appointments,
      checkIns: [],
      doctorFilter: 'All',
      todayIso: TODAY,
    });

    assert.equal(metrics.completed, 1);
    assert.equal(metrics.overdue, 2); // A-MARKED-OD + A-PAST-SCHED
    assert.equal(metrics.upcoming, 2); // A-TODAY-SCHED + A-FUTURE-SCHED
    assert.equal(metrics.missed, 1); // A-MISSED tracked separately, not conflated into overdue
    assert.equal(metrics.totalTrackable, 5); // 1 + 2 + 2 (no double-counting!)
    assert.equal(metrics.completionRate, 33); // round(1 / (1 + 2) * 100)
  });

  it('Task 2: ReportsView scopes check-ins by doctor when linked and falls back to clinic-wide when link is missing', () => {
    const patients = [
      makePatient('P-ALICE', 'Dr. Alice Patel'),
      makePatient('P-BEN', 'Dr. Ben Rivera'),
    ];
    const appointments = [
      makeAppointment('A-ALICE', 'P-ALICE', 'Dr. Alice Patel', '2026-12-25', 'Scheduled'),
      makeAppointment('A-BEN', 'P-BEN', 'Dr. Ben Rivera', '2026-12-25', 'Scheduled'),
    ];
    const linkedCheckIns = [
      makeCheckIn('C-1', 'P-ALICE', 'Reviewed'),
      makeCheckIn('C-2', 'P-ALICE', 'Awaiting Clinic Review'),
      makeCheckIn('C-3', 'P-BEN', 'Reviewed'),
      makeCheckIn('C-4', 'P-UNKNOWN', 'Awaiting Clinic Review', {
        doctorName: 'Dr. Ben Rivera',
      }),
    ];

    const aliceMetrics = computeReportMetrics({
      patients,
      appointments,
      checkIns: linkedCheckIns,
      doctorFilter: 'Dr. Alice Patel',
      todayIso: TODAY,
    });
    assert.equal(aliceMetrics.checkInScope, 'doctor-filtered');
    assert.equal(aliceMetrics.checkInScopeLabel, 'Scoped to Dr. Alice Patel');
    assert.equal(aliceMetrics.scopedCheckIns.length, 2);
    assert.equal(aliceMetrics.reviewedCheckIns, 1);
    assert.equal(aliceMetrics.awaitingCheckIns, 1);

    // If any check-in lacks a resolvable doctor (e.g., patient not in loaded page), fall back to clinic-wide
    const unlinkedCheckIns = [
      ...linkedCheckIns,
      makeCheckIn('C-ORPHAN', 'P-NOT-LOADED', 'Reviewed'),
    ];
    const fallbackMetrics = computeReportMetrics({
      patients,
      appointments,
      checkIns: unlinkedCheckIns,
      doctorFilter: 'Dr. Alice Patel',
      todayIso: TODAY,
    });
    assert.equal(fallbackMetrics.checkInScope, 'clinic-wide-fallback');
    assert.match(fallbackMetrics.checkInScopeLabel, /Clinic-wide/i);
    assert.equal(fallbackMetrics.unlinkedCheckInCount, 1);
    assert.equal(fallbackMetrics.scopedCheckIns.length, 5);
    assert.equal(fallbackMetrics.reviewedCheckIns, 3);
    assert.equal(fallbackMetrics.awaitingCheckIns, 2);

    const html = renderToStaticMarkup(
      React.createElement(ReportsView, {
        clinicName: 'Metro Diabetes Clinic',
        patients,
        appointments,
        checkIns: linkedCheckIns,
        doctors: DOCTORS,
        todayIso: TODAY,
      })
    );
    assert.match(html, /Overdue Visits/);
    assert.match(html, /Upcoming \/ Due Today/);
    assert.match(html, /Clinic-wide/);
  });

  it('Task 3: ReminderDeliveryView discloses partial-count semantics and email/SMS-only mock dispatch support', () => {
    assert.deepEqual([...SUPPORTED_MOCK_DISPATCH_CHANNELS], ['email', 'sms']);
    assert.deepEqual([...HISTORICAL_ONLY_FILTER_CHANNELS], ['push', 'whatsapp']);

    const sampleItems: DeliveryLogItem[] = [
      {
        id: 'L-1',
        clinicId: 'clinic-a',
        appointmentId: 'A-1',
        patientId: 'P-1',
        leadTime: '24h',
        channel: 'email',
        status: 'simulated',
        success: true,
      },
      {
        id: 'L-2',
        clinicId: 'clinic-a',
        appointmentId: 'A-2',
        patientId: 'P-2',
        leadTime: '24h',
        channel: 'sms',
        status: 'failed',
        success: false,
      },
      {
        id: 'L-3',
        clinicId: 'clinic-a',
        appointmentId: 'A-3',
        patientId: 'P-3',
        leadTime: '24h',
        channel: 'email',
        status: 'outcome_unknown',
        success: false,
      },
    ];
    const summary = computeReminderDeliveryMetrics(sampleItems);
    assert.deepEqual(summary, {
      total: 3,
      successful: 1,
      failed: 1,
      uncertain: 1,
      simulated: 1,
    });

    const notice = getReminderChannelFilterNotice();
    assert.match(notice, /email and SMS only/i);
    assert.match(notice, /no external messages are sent/i);
    assert.match(notice, /Push and WhatsApp are not supported for dispatch/i);

    const html = renderToStaticMarkup(
      React.createElement(ReminderDeliveryView, { clinicId: 'clinic-a' })
    );
    assert.match(html, /Only <span class="font-semibold">email<\/span> and <span class="font-semibold">SMS<\/span> mock dispatch channels are supported/);
    assert.match(html, /push and WhatsApp dispatch are not supported/i);
    assert.match(html, /Push \(historical logs only — dispatch unsupported\)/);
    assert.match(html, /WhatsApp \(historical logs only — dispatch unsupported\)/);
    assert.match(html, /Total Loaded/);
    assert.doesNotMatch(html, /Total Records/);

    const viewSource = fs.readFileSync(
      path.join(ROOT, 'src/components/ReminderDeliveryView.tsx'),
      'utf8'
    );
    assert.match(viewSource, /hasMoreHistorical && \(/);
    assert.match(viewSource, /Partial delivery counts shown:/);
    assert.match(viewSource, /not lifetime totals/i);
  });

  it('Task 4 & 5: /api/health returns minimal 200 JSON without auth and unknown /api/* returns JSON 404 without intercepting valid routes', async () => {
    const rawToken = generatePortalToken();
    const tokenHash = hashPortalToken(rawToken);
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();

    const { client: restClient, callCount } = createNoOpRestClient({
      [`portalPublicInvites/${tokenHash}`]: {
        tokenHash,
        clinicId: 'clinic-a',
        clinicName: 'Clinic A',
        appointmentDate: '2026-12-28',
        doctorName: 'Dr. Alice Patel',
        questionnaire: [
          {
            id: 'PQ-01',
            prompt: 'How are you feeling?',
            fieldKey: 'feeling',
            required: true,
          },
        ],
        status: 'Created',
        expiresAt: futureIso,
      },
    });

    let verifyCalls = 0;
    const app = createPortalApp({
      restClient,
      verifyIdToken: async (): Promise<VerifiedClinicianToken> => {
        verifyCalls += 1;
        throw new Error('Should not verify token for health or 404 routes');
      },
    });

    await withServer(app, async (baseUrl) => {
      // 1. Minimal unauthenticated health check
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get('cache-control'), 'no-store');
      const healthText = await healthRes.text();
      assert.deepEqual(JSON.parse(healthText), { ok: true });
      assert.doesNotMatch(
        healthText,
        /secret-test-project-id|secret-test-db-id|env|service|email|uid|password|token/i
      );
      assert.equal(verifyCalls, 0);
      assert.equal(callCount(), 0);

      // 2. Unknown /api/* routes return structured JSON 404 (not SPA HTML)
      const unknownGet = await fetch(`${baseUrl}/api/nonexistent-endpoint`);
      assert.equal(unknownGet.status, 404);
      assert.match(unknownGet.headers.get('content-type') ?? '', /application\/json/);
      assert.equal(unknownGet.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await unknownGet.json(), {
        code: 'API_ROUTE_NOT_FOUND',
        error: 'API route not found.',
      });

      const unknownPost = await fetch(`${baseUrl}/api/portal/unknown-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(unknownPost.status, 404);
      assert.match(unknownPost.headers.get('content-type') ?? '', /application\/json/);
      assert.deepEqual(await unknownPost.json(), {
        code: 'API_ROUTE_NOT_FOUND',
        error: 'API route not found.',
      });

      // 3. Valid existing public portal route still works
      const validPortal = await fetch(`${baseUrl}/api/portal/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: rawToken }),
      });
      assert.equal(validPortal.status, 200);
      const portalBody = (await validPortal.json()) as { clinicName?: string };
      assert.equal(portalBody.clinicName, 'Clinic A');

      // 4. Valid existing protected route still enforces auth (401, not 404)
      const protectedUnauth = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-a`);
      assert.equal(protectedUnauth.status, 401);
      assert.match(protectedUnauth.headers.get('content-type') ?? '', /application\/json/);
    });
  });

  it('Task 6: SettingsView renders read-only disabled controls for non-owners and enabled controls for owners', () => {
    const settings = makeSettings();

    const nonOwnerHtml = renderToStaticMarkup(
      React.createElement(SettingsView, {
        clinicId: 'clinic-a',
        isClinicOwner: false,
        settings,
        onUpdateSettings: () => true,
      })
    );

    assert.match(nonOwnerHtml, /Workspace settings are restricted to the clinic owner/i);
    assert.doesNotMatch(nonOwnerHtml, /Save Clinic Settings/);
    assert.doesNotMatch(nonOwnerHtml, /Add Question/);
    assert.doesNotMatch(nonOwnerHtml, /Remove custom question/);

    // Every input/select except the readOnly Assigned Clinic ID input must be disabled
    const inputTags = nonOwnerHtml.match(/<input\b[^>]*>/g) ?? [];
    assert.ok(inputTags.length >= 10, 'Expected clinic, doctor, notification, and questionnaire inputs');
    for (const tag of inputTags) {
      const isReadOnlyClinicId = tag.includes('value="clinic-a"') && /readonly=""/i.test(tag);
      if (!isReadOnlyClinicId) {
        assert.match(tag, /\bdisabled=""/, `Expected non-owner input to be disabled: ${tag}`);
      }
    }
    const selectTags = nonOwnerHtml.match(/<select\b[^>]*>/g) ?? [];
    assert.ok(selectTags.length >= 1);
    for (const tag of selectTags) {
      assert.match(tag, /\bdisabled=""/, `Expected non-owner select to be disabled: ${tag}`);
    }

    const ownerHtml = renderToStaticMarkup(
      React.createElement(SettingsView, {
        clinicId: 'clinic-a',
        isClinicOwner: true,
        settings,
        onUpdateSettings: () => true,
      })
    );

    assert.doesNotMatch(ownerHtml, /Workspace settings are restricted to the clinic owner/i);
    assert.match(ownerHtml, /Save Clinic Settings/);
    assert.match(ownerHtml, /Add Question/);
    assert.match(ownerHtml, /Remove custom question/);

    const ownerInputTags = ownerHtml.match(/<input\b[^>]*>/g) ?? [];
    const ownerEditableCount = ownerInputTags.filter(
      (tag) => !/readonly=""/i.test(tag) && !tag.includes('disabled=""')
    ).length;
    assert.ok(ownerEditableCount >= 10, 'Expected owner inputs to be enabled');
  });
});
