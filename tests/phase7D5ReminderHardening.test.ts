import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createPortalApp,
  type VerifiedClinicianToken,
} from '../server.ts';
import { HttpFirestoreRestClient } from '../server/firestoreRest.ts';
import { MockReminderAdapter, type ReminderDeliveryAdapter } from '../server/reminderAdapter.ts';
import {
  InMemoryRetryManager,
  MAX_RETRY_ATTEMPTS_PER_DELIVERY,
  RESERVATION_STALE_TIMEOUT_MS,
} from '../server/reminderDispatcher.ts';
import { DashboardView } from '../src/components/DashboardView.tsx';
import { EditAppointmentModal } from '../src/components/EditAppointmentModal.tsx';
import { FollowUpSchedulerView } from '../src/components/FollowUpSchedulerView.tsx';
import { FollowUpTrackingView } from '../src/components/FollowUpTrackingView.tsx';
import { PatientProfileView } from '../src/components/PatientProfileView.tsx';
import {
  ReminderDeliveryView,
  getReservationBadgeInfo,
} from '../src/components/ReminderDeliveryView.tsx';
import { StatusIndicator } from '../src/components/StatusIndicator.tsx';
import type { Appointment, Patient } from '../src/types.ts';
import {
  isReminderSentAllowedForStatus,
  validateAppointmentInput,
} from '../src/utils/appointmentValidation.ts';
import {
  formatReminderApiError,
  formatReminderCaughtError,
} from '../src/utils/reminderErrors.ts';

interface CapturedFetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type MockFetchHandler = (call: CapturedFetchCall) => {
  status: number;
  body: unknown;
};

function createMockFetch(handler: MockFetchHandler) {
  const calls: CapturedFetchCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      headers[k.toLowerCase()] = v;
    }
    const body =
      typeof init?.body === 'string' && init.body.length > 0
        ? JSON.parse(init.body)
        : undefined;

    const captured: CapturedFetchCall = { url, method, headers, body };
    calls.push(captured);

    const resData = handler(captured);
    return new Response(JSON.stringify(resData.body), {
      status: resData.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { fetchImpl, calls };
}

async function withTestServer(
  options: {
    fetchHandler: MockFetchHandler;
    reminderAdapter?: ReminderDeliveryAdapter;
    retryManager?: InMemoryRetryManager;
    verifyIdToken?: (token: string) => Promise<VerifiedClinicianToken>;
  },
  fn: (baseUrl: string, calls: CapturedFetchCall[], retryManager: InMemoryRetryManager) => Promise<void>
) {
  const { fetchImpl, calls } = createMockFetch(options.fetchHandler);
  const restClient = new HttpFirestoreRestClient({
    projectId: 'test-project',
    databaseId: 'test-db',
    apiKey: 'test-web-api-key-secret',
    fetchImpl,
  });

  const retryManager = options.retryManager ?? new InMemoryRetryManager();

  const app = createPortalApp({
    restClient,
    reminderAdapter: options.reminderAdapter ?? new MockReminderAdapter(),
    retryManager,
    verifyIdToken:
      options.verifyIdToken ??
      (async (token) => {
        if (token === 'clinician-verified-1234567890') {
          return {
            uid: 'clinician-uid-1',
            email_verified: true,
            email: 'clinician@medifollow.test',
          };
        }
        throw new Error('Invalid token');
      }),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await fn(baseUrl, calls, retryManager);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const ROOT = process.cwd();

describe('Phase 7D.5: Starter-Tier Reminder Security and Workflow Hardening', () => {
  it('1. Rejects reminderStatus = Sent when appointment status is Cancelled, Missed, or Rescheduled', () => {
    for (const disallowedStatus of ['Cancelled', 'Missed', 'Rescheduled'] as const) {
      assert.equal(isReminderSentAllowedForStatus(disallowedStatus), false);
      const errors = validateAppointmentInput({
        patientId: 'MF-1001',
        date: '2026-12-25',
        time: '10:00 AM',
        type: 'Routine Follow-Up',
        repeatFrequency: 'Monthly',
        status: disallowedStatus,
        reminderStatus: 'Sent',
        notes: 'Test note',
      });
      assert.match(
        errors.reminderStatus ?? '',
        /cannot be set to "Sent" when an appointment is Cancelled, Missed, or Rescheduled/
      );
    }

    for (const allowedStatus of ['Scheduled', 'Overdue', 'Completed'] as const) {
      assert.equal(isReminderSentAllowedForStatus(allowedStatus), true);
      const errors = validateAppointmentInput({
        patientId: 'MF-1001',
        date: '2026-12-25',
        time: '10:00 AM',
        type: 'Routine Follow-Up',
        repeatFrequency: 'Monthly',
        status: allowedStatus,
        reminderStatus: 'Sent',
        notes: 'Test note',
      });
      assert.equal(errors.reminderStatus, undefined);
    }

    const clinicServiceSrc = fs.readFileSync(path.join(ROOT, 'src/services/clinicService.ts'), 'utf8');
    assert.match(
      clinicServiceSrc,
      /apt\.reminderStatus === 'Sent' &&[\s\S]*\['Cancelled', 'Missed', 'Rescheduled'\]\.includes\(apt\.status\)/
    );
  });

  it('2. Option 1: MockReminderAdapter dispatch success does NOT write appointment.reminderStatus = Sent', () => {
    const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
    const dispatchStart = appSrc.indexOf('const handleDispatchMockReminder');
    const dispatchEnd = appSrc.indexOf('const handleCompleteAppointment');
    assert.ok(dispatchStart > 0 && dispatchEnd > dispatchStart);
    const dispatchBlock = appSrc.slice(dispatchStart, dispatchEnd);

    assert.doesNotMatch(dispatchBlock, /updateAppointmentDoc\(/);
    assert.doesNotMatch(dispatchBlock, /reminderStatus:\s*['"]Sent['"]/);
    assert.match(dispatchBlock, /Mock Dispatch Successful \(Simulated Only\)/);
    assert.match(dispatchBlock, /No External Message Sent/);
  });

  it('3. Distinguishes workflow-only reminder labels from external delivery across UI components', () => {
    const sentIndicatorHtml = renderToStaticMarkup(
      React.createElement(StatusIndicator, { status: 'Sent' })
    );
    assert.match(sentIndicatorHtml, /Sent \(Workflow Label\)/);

    const completedIndicatorHtml = renderToStaticMarkup(
      React.createElement(StatusIndicator, { status: 'Completed' })
    );
    assert.match(completedIndicatorHtml, />Completed</);
    assert.doesNotMatch(completedIndicatorHtml, /Sent/);

    const patient: Patient = {
      id: 'pat-1',
      name: 'Alice Workflow',
      age: 45,
      phone: '555-0100',
      email: 'alice@example.org',
      careCategory: 'Type 2 Diabetes Care',
      assignedDoctorId: 'doc-1',
      assignedDoctorName: 'Dr. Patel',
      lastAppointment: '2026-11-01',
      nextFollowUp: '2026-12-20',
      status: 'Upcoming',
      preferredChannel: 'SMS Reminder',
      clinicNotes: [],
      recordStatus: 'active',
      reminderOptIn: true,
    };

    const apt: Appointment = {
      id: 'apt-1',
      patientId: 'pat-1',
      patientName: 'Alice Workflow',
      doctorName: 'Dr. Patel',
      date: '2026-12-20',
      time: '10:30 AM',
      type: 'Routine Follow-Up',
      repeatFrequency: 'Monthly',
      status: 'Scheduled',
      reminderStatus: 'Sent',
      notes: '',
    };

    const schedulerHtml = renderToStaticMarkup(
      React.createElement(FollowUpSchedulerView, {
        patients: [patient],
        appointments: [apt],
        clinicTimezone: 'UTC',
        todayIso: '2026-12-19',
        onDispatchMockReminder: () => {},
        onCreateAppointment: () => {},
        onUpdateReminder: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onSelectPatient: () => {},
      })
    );
    assert.match(schedulerHtml, /Workflow Label Only — No External Message Sent/);
    assert.match(schedulerHtml, /Sent \(Manual Workflow Label Only\)/);
    assert.match(schedulerHtml, /Sent \(Workflow Label\)/);

    const editModalHtml = renderToStaticMarkup(
      React.createElement(EditAppointmentModal, {
        appointment: { ...apt, status: 'Cancelled', reminderStatus: 'Not Configured' },
        onClose: () => {},
        onSave: () => {},
      })
    );
    assert.match(editModalHtml, /Workflow Label Only — No External Message Sent/);
    assert.match(editModalHtml, /Unavailable for Cancelled\/Missed\/Rescheduled/);

    const dashboardHtml = renderToStaticMarkup(
      React.createElement(DashboardView, {
        patients: [patient],
        appointments: [{ ...apt, date: '2026-12-19' }],
        checkIns: [],
        activities: [],
        clinicTimezone: 'UTC',
        todayIso: '2026-12-19',
        onNavigate: () => {},
        onSelectPatient: () => {},
        onOpenAddPatient: () => {},
        onMarkCheckInReviewed: () => {},
        onResolveContactRequest: () => {},
      })
    );
    assert.match(dashboardHtml, /Workflow Label Only/);
    assert.match(dashboardHtml, /Sent \(Workflow Label\)/);

    const trackingHtml = renderToStaticMarkup(
      React.createElement(FollowUpTrackingView, {
        patients: [patient],
        appointments: [apt],
        checkIns: [],
        doctors: [{ id: 'doc-1', name: 'Dr. Patel', role: 'Clinician', specialty: 'Endo', email: 'd@c.org' }],
        clinicTimezone: 'UTC',
        todayIso: '2026-12-19',
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onUpdatePatientStatus: () => {},
        onResolveContactRequest: () => {},
        onMarkCheckInReviewedByPatient: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
      })
    );
    assert.match(trackingHtml, /Workflow Label: Sent/);

    const profileHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient,
        allPatients: [patient],
        appointments: [apt],
        checkIns: [],
        activities: [],
        clinicTimezone: 'UTC',
        todayIso: '2026-12-19',
        onBackToList: () => {},
        onSelectPatient: () => {},
        onEditPatient: () => {},
        onAddNote: () => {},
        onScheduleForPatient: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onMarkCheckInReviewed: () => {},
      })
    );
    assert.match(profileHtml, /Reminder Workflow: Sent \(Workflow Label Only\)/);
  });

  it('4 & 5. GET /api/reminders/logs exposes clinic-scoped sanitized reservations with distinct status badges and zero PII/PHI/tokens', async () => {
    const manager = new InMemoryRetryManager();
    const staleIso = new Date(Date.now() - RESERVATION_STALE_TIMEOUT_MS - 60_000).toISOString();
    const freshIso = new Date().toISOString();

    manager.acquireReservation({
      reservationId: 'res-a-processing',
      clinicId: 'clinic-1',
      originalLogId: 'log-a-1',
      retryRequestId: 'req-a-1',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
      createdAt: freshIso,
    });
    manager.acquireReservation({
      reservationId: 'res-a-stale',
      clinicId: 'clinic-1',
      originalLogId: 'log-a-2',
      retryRequestId: 'req-a-2',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
      createdAt: staleIso,
    });
    manager.acquireReservation({
      reservationId: 'res-b-other-clinic',
      clinicId: 'clinic-2',
      originalLogId: 'log-b-1',
      retryRequestId: 'req-b-1',
      status: 'processing',
      reservedByUid: 'clinician-uid-2',
      createdAt: staleIso,
    });

    const fetchHandler: MockFetchHandler = (call) => {
      if (call.url.includes('/members/clinician-uid-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/members/clinician-uid-1',
            fields: { uid: { stringValue: 'clinician-uid-1' }, status: { stringValue: 'active' } },
          },
        };
      }
      if (call.url.includes(':runQuery')) {
        return { status: 200, body: [] };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, retryManager: manager }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-1`, {
        headers: { Authorization: 'Bearer clinician-verified-1234567890' },
      });
      assert.equal(res.status, 200);
      const json: any = await res.json();

      assert.equal(json.reservations.length, 2);
      assert.ok(json.reservations.every((r: any) => r.clinicId === 'clinic-1'));
      assert.ok(!json.reservations.some((r: any) => r.clinicId === 'clinic-2'));

      const serialized = JSON.stringify(json.reservations);
      assert.doesNotMatch(serialized, /patientName|email|phone|idToken|Bearer|notes/);

      const processingRes = json.reservations.find((r: any) => r.reservationId === 'res-a-processing');
      const staleRes = json.reservations.find((r: any) => r.reservationId === 'res-a-stale');
      assert.equal(processingRes.isStale, false);
      assert.equal(staleRes.isStale, true);

      assert.equal(getReservationBadgeInfo(processingRes).label, 'Processing');
      assert.equal(getReservationBadgeInfo(staleRes).label, 'Stale (>5m Timeout)');
      assert.equal(
        getReservationBadgeInfo({ ...staleRes, status: 'interrupted' }).label,
        'Interrupted (Resolved)'
      );
      assert.equal(
        getReservationBadgeInfo({ ...staleRes, status: 'stale' }).label,
        'Stale (Resolved)'
      );
      assert.equal(
        getReservationBadgeInfo({ ...staleRes, status: 'completed' }).label,
        'Completed'
      );
    });
  });

  it('6, 7, 8, 9 & 10. Validates reservation resolution strictly, marks outcome_unknown, blocks further retries, and preserves max 2 retry limit', async () => {
    const manager = new InMemoryRetryManager();
    manager.acquireReservation({
      reservationId: 'res-stale-validation',
      clinicId: 'clinic-1',
      originalLogId: 'log-failed-res',
      retryRequestId: 'req-stale-val',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
      createdAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    });

    const failingAdapter = new MockReminderAdapter({ simulateFailure: true });
    let adapterCalls = 0;
    const countingAdapter: ReminderDeliveryAdapter = {
      async sendReminder(payload) {
        adapterCalls++;
        return failingAdapter.sendReminder(payload);
      },
    };

    const fetchHandler: MockFetchHandler = (call) => {
      if (call.url.includes('/members/clinician-uid-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/members/clinician-uid-1',
            fields: { uid: { stringValue: 'clinician-uid-1' }, status: { stringValue: 'active' } },
          },
        };
      }
      if (call.url.includes('/reminderDeliveryLogs/log-failed-res') || call.url.includes('/reminderDeliveryLogs/log-failed-cap')) {
        return {
          status: 200,
          body: {
            name: call.url,
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              appointmentId: { stringValue: 'apt-1' },
              patientId: { stringValue: 'pat-1' },
              channel: { stringValue: 'email' },
              status: { stringValue: 'failed' },
              success: { booleanValue: false },
            },
          },
        };
      }
      if (call.url.endsWith('/clinics/clinic-1')) {
        return {
          status: 200,
          body: {
            name: call.url,
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              clinicName: { stringValue: 'Clinic 1' },
              ownerUid: { stringValue: 'clinician-uid-1' },
            },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: call.url,
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: call.url,
            fields: { date: { stringValue: '2026-12-30' }, time: { stringValue: '10:00' }, status: { stringValue: 'Scheduled' } },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer(
      { fetchHandler, retryManager: manager, reminderAdapter: countingAdapter },
      async (baseUrl) => {
        // Invalid resolution must return 400 (NOT silently default to 'stale')
        for (const badResolution of ['completed', 'retry', '', null]) {
          const badRes = await fetch(
            `${baseUrl}/api/reminders/reservations/res-stale-validation/resolve`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer clinician-verified-1234567890',
              },
              body: JSON.stringify({ clinicId: 'clinic-1', resolution: badResolution }),
            }
          );
          assert.equal(badRes.status, 400);
          const badJson: any = await badRes.json();
          assert.equal(badJson.code, 'INVALID_RESOLUTION');
        }

        // Valid 'interrupted' resolution marks outcome_unknown and permanently blocks retries
        const okRes = await fetch(
          `${baseUrl}/api/reminders/reservations/res-stale-validation/resolve`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer clinician-verified-1234567890',
            },
            body: JSON.stringify({ clinicId: 'clinic-1', resolution: 'interrupted' }),
          }
        );
        assert.equal(okRes.status, 200);
        const okJson: any = await okRes.json();
        assert.equal(okJson.status, 'interrupted');

        const retryBlockedRes = await fetch(`${baseUrl}/api/reminders/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-verified-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            originalLogId: 'log-failed-res',
            retryRequestId: 'new-req-after-interrupted',
          }),
        });
        assert.equal(retryBlockedRes.status, 409);
        const retryBlockedJson: any = await retryBlockedRes.json();
        assert.equal(retryBlockedJson.status, 'outcome_unknown');
        assert.equal(retryBlockedJson.code, 'RETRY_BLOCKED_OUTCOME_UNKNOWN');

        // Separate failed delivery still enforces MAX_RETRY_ATTEMPTS_PER_DELIVERY === 2
        assert.equal(MAX_RETRY_ATTEMPTS_PER_DELIVERY, 2);
        for (let i = 1; i <= 2; i += 1) {
          const r = await fetch(`${baseUrl}/api/reminders/retry`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer clinician-verified-1234567890',
            },
            body: JSON.stringify({
              clinicId: 'clinic-1',
              originalLogId: 'log-failed-cap',
              retryRequestId: `cap-req-${i}`,
            }),
          });
          assert.equal(r.status, 200);
        }
        const capped = await fetch(`${baseUrl}/api/reminders/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-verified-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            originalLogId: 'log-failed-cap',
            retryRequestId: 'cap-req-3',
          }),
        });
        assert.equal(capped.status, 409);
        assert.equal(((await capped.json()) as any).code, 'MAX_RETRY_ATTEMPTS_REACHED');
        assert.equal(adapterCalls, 2);
      }
    );

    const deliveryViewSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/ReminderDeliveryView.tsx'),
      'utf8'
    );
    assert.match(deliveryViewSrc, /In-Memory Reservations Requiring Attention/);
    assert.match(deliveryViewSrc, /Confirm Reservation Resolution/);
    assert.match(deliveryViewSrc, /does not prove delivery/);
    assert.match(deliveryViewSrc, /Confirm & Mark outcome_unknown/);
  });

  it('11. Structured error formatting handles all required codes safely without leaking stack traces, URLs, or tokens', () => {
    const codes = [
      'CONCURRENT_RETRY_BLOCKED',
      'MAX_RETRY_ATTEMPTS_REACHED',
      'RETRY_ALREADY_SUCCEEDED',
      'RETRY_BLOCKED_OUTCOME_UNKNOWN',
      'DISPATCH_INTERRUPTED',
      'UNAUTHENTICATED',
      'EMAIL_NOT_VERIFIED',
      'CLINIC_MEMBERSHIP_REQUIRED',
      'FORBIDDEN_CLINIC_MEMBER',
    ] as const;

    for (const code of codes) {
      const msg = formatReminderApiError({ code });
      assert.ok(msg.length > 20, `Missing message for ${code}`);
      assert.doesNotMatch(msg, /http:\/\/|https:\/\/|Bearer |firestore\.googleapis/i);
    }

    const unknownMsg = formatReminderApiError({ code: 'RETRY_BLOCKED_OUTCOME_UNKNOWN' });
    assert.match(unknownMsg, /permanently blocked/i);
    assert.doesNotMatch(unknownMsg, /try again|retry later/i);

    const sessionMsg = formatReminderCaughtError(new Error('Firebase: auth/id-token-expired Bearer secret'));
    assert.match(sessionMsg, /session has expired/i);
    assert.doesNotMatch(sessionMsg, /secret|Bearer/);

    const netMsg = formatReminderCaughtError(new TypeError('Failed to fetch https://internal.example.com/api'));
    assert.match(netMsg, /Network connection error/i);
    assert.doesNotMatch(netMsg, /internal\.example\.com/);

    const serverMsg = formatReminderApiError({
      status: 500,
      error: 'TypeError at /srv/server.ts:42 Bearer xyz123',
    });
    assert.match(serverMsg, /server error occurred/i);
    assert.doesNotMatch(serverMsg, /server\.ts|xyz123|Bearer/);
  });

  it('12. Preserves deny rules for direct client writes to logs/attempts/reservations and reads on attempts/reservations', () => {
    const rulesSrc = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
    assert.match(
      rulesSrc,
      /match \/reminderDeliveryLogs\/\{logId\}[\s\S]*allow create, update, delete: if false;/
    );
    assert.match(
      rulesSrc,
      /match \/reminderDeliveryAttempts\/\{attemptId\}[\s\S]*allow read, write: if false;/
    );
    assert.match(
      rulesSrc,
      /match \/reminderRetryReservations\/\{reservationId\}[\s\S]*allow read, write: if false;/
    );
  });
});
