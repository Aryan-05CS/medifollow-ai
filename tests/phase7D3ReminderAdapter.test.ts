import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import {
  createPortalApp,
  type PortalAppDependencies,
  type VerifiedClinicianToken,
} from '../server.ts';
import { HttpFirestoreRestClient } from '../server/firestoreRest.ts';
import {
  MockReminderAdapter,
  type ReminderDeliveryAdapter,
  type ReminderPayload,
} from '../server/reminderAdapter.ts';
import { dispatchAppointmentReminder, InMemoryRetryManager } from '../server/reminderDispatcher.ts';
import {
  computeAppointmentReminderEligibility,
  computeReminderLeadTimeForAppointment,
  isAppointmentStatusEligibleForReminder,
} from '../src/utils/reminderEligibility.ts';
import { addDaysToIsoDate, getClinicTodayIso } from '../src/utils/reminderPreferences.ts';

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
        if (token === 'clinician-token-123456789012345') {
          return {
            uid: 'clinician-uid-1',
            email_verified: true,
            email: 'doctor@clinic.example',
            name: 'Dr. Test',
          };
        }
        throw new Error('Invalid token');
      }),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as import('node:net').AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await fn(baseUrl, calls, retryManager);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('MediFollow AI Phase 7D.3.1: Reminder Delivery Adapter and Dispatcher', () => {
  it('MockReminderAdapter successfully simulates delivery without PII/PHI', async () => {
    const adapter = new MockReminderAdapter({ simulateFailure: false });
    const payload: ReminderPayload = {
      clinicId: 'clinic-1',
      clinicName: 'Cardio Care Clinic',
      patientId: 'patient-1',
      appointmentId: 'apt-1',
      appointmentDate: '2026-12-25',
      appointmentTime: '10:00',
      appointmentType: 'Cardiology Review',
      doctorName: 'Dr. House',
      channel: 'email',
      destinationMasked: '***@patient.example',
    };

    const result = await adapter.sendReminder(payload);
    assert.equal(result.success, true);
    assert.equal(result.status, 'simulated');
    assert.ok(result.providerReference.startsWith('mock-prov-'));
    assert.ok(result.deliveredAt);
  });

  it('MockReminderAdapter simulates failure when configured', async () => {
    const adapter = new MockReminderAdapter({ simulateFailure: true });
    const payload: ReminderPayload = {
      clinicId: 'clinic-1',
      clinicName: 'Cardio Care',
      patientId: 'patient-1',
      appointmentId: 'apt-1',
      appointmentDate: '2026-12-25',
      appointmentTime: '10:00',
      appointmentType: 'Review',
      channel: 'sms',
    };

    const result = await adapter.sendReminder(payload);
    assert.equal(result.success, false);
    assert.equal(result.status, 'failed');
    assert.ok(result.error);
  });

  it('dispatchAppointmentReminder enforces patient consent and active status', async () => {
    const fetchHandler: MockFetchHandler = (call) => {
      if (call.url.includes('/members/clinician-uid-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/members/clinician-uid-1',
            fields: {
              uid: { stringValue: 'clinician-uid-1' },
              clinicId: { stringValue: 'clinic-1' },
              status: { stringValue: 'active' },
            },
          },
        };
      }
      if (call.url.endsWith('/clinics/clinic-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              clinicName: { stringValue: 'Test Clinic' },
              timezone: { stringValue: 'Asia/Kolkata' },
            },
          },
        };
      }
      if (call.url.includes('/appointments/apt-no-consent')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-no-consent',
            fields: {
              patientId: { stringValue: 'patient-no-consent' },
              date: { stringValue: '2026-12-25' },
              time: { stringValue: '10:00' },
              status: { stringValue: 'Scheduled' },
            },
          },
        };
      }
      if (call.url.includes('/patients/patient-no-consent')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/patient-no-consent',
            fields: {
              status: { stringValue: 'active' },
              reminderOptIn: { booleanValue: false }, // No consent!
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    const { fetchImpl } = createMockFetch(fetchHandler);
    const restClient = new HttpFirestoreRestClient({
      projectId: 'test-project',
      databaseId: 'test-db',
      apiKey: 'test-web-api-key-secret',
      fetchImpl,
    });
    const adapter = new MockReminderAdapter();

    await assert.rejects(
      async () => {
        await dispatchAppointmentReminder(restClient, adapter, {
          clinicId: 'clinic-1',
          appointmentId: 'apt-no-consent',
          leadTime: '24h',
          channel: 'email',
          uid: 'clinician-uid-1',
          idToken: 'clinician-token-123456789012345',
        });
      },
      (err: any) => {
        assert.equal(err.code, 'PATIENT_CONSENT_REQUIRED');
        return true;
      }
    );
  });

  it('API POST /api/reminders/dispatch dispatches successfully when consented and active', async () => {
    let committedWrite: any = null;

    const fetchHandler: MockFetchHandler = (call) => {
      if (call.url.includes('/members/clinician-uid-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/members/clinician-uid-1',
            fields: {
              uid: { stringValue: 'clinician-uid-1' },
              clinicId: { stringValue: 'clinic-1' },
              status: { stringValue: 'active' },
            },
          },
        };
      }
      if (call.url.endsWith('/clinics/clinic-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              clinicName: { stringValue: 'Test Clinic' },
              timezone: { stringValue: 'Asia/Kolkata' },
            },
          },
        };
      }
      if (call.url.includes('/appointments/apt-ok')) {
        const tomorrowKolkata = addDaysToIsoDate(getClinicTodayIso('Asia/Kolkata'), 1);
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-ok',
            fields: {
              patientId: { stringValue: 'patient-ok' },
              date: { stringValue: tomorrowKolkata },
              time: { stringValue: '10:00' },
              type: { stringValue: 'Follow-up' },
              status: { stringValue: 'Scheduled' },
            },
          },
        };
      }
      if (call.url.includes('/patients/patient-ok')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/patient-ok',
            fields: {
              status: { stringValue: 'active' },
              preferredChannel: { stringValue: 'Portal' },
              email: { stringValue: 'patient.ok@example.org' },
              reminderOptIn: { booleanValue: true },
            },
          },
        };
      }
      if (call.url.includes('/reminderDeliveryLogs/apt-ok_24h_email')) {
        // Log doesn't exist yet
        return { status: 404, body: { error: { message: 'Not found' } } };
      }
      if (call.url.includes(':commit') && call.method === 'POST') {
        committedWrite = call.body;
        return {
          status: 200,
          body: { writeResults: [{ updateTime: '2026-12-18T04:00:00Z' }] },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler }, async (baseUrl, _calls, retryManager) => {
      const res = await fetch(`${baseUrl}/api/reminders/dispatch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-token-123456789012345',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          appointmentId: 'apt-ok',
          leadTime: '24h',
          channel: 'email',
        }),
      });

      assert.equal(res.status, 200);
      const json: any = await res.json();
      assert.equal(json.success, true);
      assert.equal(json.appointmentId, 'apt-ok');
      assert.equal(json.delivery.status, 'simulated');
      assert.equal(json.storageType, 'in_memory_temporary');
      assert.equal(json.isInMemory, true);
      // Mock dispatches must NOT write reminderDeliveryLogs to Firestore using the clinician token
      assert.equal(committedWrite, null);

      const mockLogs = retryManager.getMockLogs('clinic-1');
      assert.equal(mockLogs.length, 1);
      assert.equal(mockLogs[0].id, 'apt-ok_24h_email');
      assert.equal(mockLogs[0].storageType, 'in_memory_temporary');
    });
  });

  it('Phase 7D.3.3: Lead-time eligibility helper computes due_today/24h/48h windows and enforces consent, archive, notifications, and appointment status', () => {
    assert.equal(computeReminderLeadTimeForAppointment('2026-12-19', '2026-12-19'), 'due_today');
    assert.equal(computeReminderLeadTimeForAppointment('2026-12-20', '2026-12-19'), '24h');
    assert.equal(computeReminderLeadTimeForAppointment('2026-12-21', '2026-12-19'), '48h');
    assert.equal(computeReminderLeadTimeForAppointment('2026-12-25', '2026-12-19'), null);

    assert.equal(isAppointmentStatusEligibleForReminder('Scheduled'), true);
    assert.equal(isAppointmentStatusEligibleForReminder('Overdue'), true);
    assert.equal(isAppointmentStatusEligibleForReminder('Completed'), false);
    assert.equal(isAppointmentStatusEligibleForReminder('Cancelled'), false);
    assert.equal(isAppointmentStatusEligibleForReminder('Missed'), false);
    assert.equal(isAppointmentStatusEligibleForReminder('Rescheduled'), false);

    const optedInActivePatient = {
      recordStatus: 'active' as const,
      status: 'Upcoming' as const,
      preferredChannel: 'Portal' as const,
      email: 'optedin@example.org',
      phone: '555-0199',
      reminderOptIn: true,
    };

    const window24h = computeAppointmentReminderEligibility({
      appointment: { date: '2026-12-20', status: 'Scheduled' },
      patient: optedInActivePatient,
      clinicTimezone: 'Asia/Kolkata',
      reminderLeadTimes: ['24h', 'due_today'],
      todayIso: '2026-12-19',
    });
    assert.equal(window24h.eligible, true);
    assert.equal(window24h.inLeadTimeWindow, true);
    assert.equal(window24h.matchedLeadTime, '24h');
    assert.equal(window24h.recommendedLeadTime, '24h');
    assert.equal(window24h.resolvedChannel, 'email');

    // Appointment 2 days away, but 48h is not enabled -> rejected without silent fallback
    const outsideEnabledWindow = computeAppointmentReminderEligibility({
      appointment: { date: '2026-12-21', status: 'Scheduled' },
      patient: optedInActivePatient,
      clinicTimezone: 'Asia/Kolkata',
      reminderLeadTimes: ['24h'],
      todayIso: '2026-12-19',
    });
    assert.equal(outsideEnabledWindow.eligible, false);
    assert.equal(outsideEnabledWindow.inLeadTimeWindow, false);
    assert.equal(outsideEnabledWindow.matchedLeadTime, '48h');
    assert.equal(outsideEnabledWindow.recommendedLeadTime, null);
    assert.equal(outsideEnabledWindow.reasonCode, 'LEAD_TIME_NOT_ENABLED');

    const noConsent = computeAppointmentReminderEligibility({
      appointment: { date: '2026-12-20', status: 'Scheduled' },
      patient: { ...optedInActivePatient, reminderOptIn: false },
      todayIso: '2026-12-19',
    });
    assert.equal(noConsent.eligible, false);
    assert.equal(noConsent.reasonCode, 'PATIENT_CONSENT_REQUIRED');

    const archivedPatient = computeAppointmentReminderEligibility({
      appointment: { date: '2026-12-20', status: 'Scheduled' },
      patient: { ...optedInActivePatient, recordStatus: 'archived' },
      todayIso: '2026-12-19',
    });
    assert.equal(archivedPatient.eligible, false);
    assert.equal(archivedPatient.reasonCode, 'PATIENT_ARCHIVED');

    const missedAppt = computeAppointmentReminderEligibility({
      appointment: { date: '2026-12-20', status: 'Missed' },
      patient: optedInActivePatient,
      todayIso: '2026-12-19',
    });
    assert.equal(missedAppt.eligible, false);
    assert.equal(missedAppt.reasonCode, 'APPOINTMENT_NOT_ELIGIBLE');

    const notificationsOff = computeAppointmentReminderEligibility({
      appointment: { date: '2026-12-20', status: 'Scheduled' },
      patient: optedInActivePatient,
      todayIso: '2026-12-19',
      upcomingRemindersEnabled: false,
    });
    assert.equal(notificationsOff.eligible, false);
    assert.equal(notificationsOff.reasonCode, 'NOTIFICATIONS_DISABLED');
  });

  it('Phase 7D.3.3: dispatchAppointmentReminder enforces missed/rescheduled, archived recordStatus, disabled upcomingReminders, and unenabled leadTime', async () => {
    let clinicNotificationsEnabled = true;
    let clinicLeadTimes = ['24h'];
    let appointmentStatus = 'Missed';
    let patientRecordStatus = 'active';

    const fetchHandler: MockFetchHandler = (call) => {
      if (call.url.includes('/members/clinician-uid-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/members/clinician-uid-1',
            fields: { uid: { stringValue: 'clinician-uid-1' }, clinicId: { stringValue: 'clinic-1' }, status: { stringValue: 'active' } },
          },
        };
      }
      if (call.url.endsWith('/clinics/clinic-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              clinicName: { stringValue: 'Test Clinic' },
              notifications: {
                mapValue: {
                  fields: {
                    upcomingReminders: { booleanValue: clinicNotificationsEnabled },
                  },
                },
              },
              reminderLeadTimes: {
                arrayValue: {
                  values: clinicLeadTimes.map((lt) => ({ stringValue: lt })),
                },
              },
            },
          },
        };
      }
      if (call.url.includes('/appointments/apt-tight')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-tight',
            fields: {
              patientId: { stringValue: 'patient-tight' },
              date: { stringValue: '2026-12-25' },
              time: { stringValue: '10:00' },
              status: { stringValue: appointmentStatus },
            },
          },
        };
      }
      if (call.url.includes('/patients/patient-tight')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/patient-tight',
            fields: {
              recordStatus: { stringValue: patientRecordStatus },
              status: { stringValue: 'Upcoming' },
              reminderOptIn: { booleanValue: true },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    const { fetchImpl } = createMockFetch(fetchHandler);
    const restClient = new HttpFirestoreRestClient({
      projectId: 'test-project',
      databaseId: 'test-db',
      apiKey: 'test-web-api-key-secret',
      fetchImpl,
    });
    const adapter = new MockReminderAdapter();

    // 1. Missed appointment blocked
    await assert.rejects(
      () =>
        dispatchAppointmentReminder(restClient, adapter, {
          clinicId: 'clinic-1',
          appointmentId: 'apt-tight',
          leadTime: '24h',
          channel: 'email',
          uid: 'clinician-uid-1',
          idToken: 'clinician-token-123456789012345',
        }),
      (err: any) => err.code === 'APPOINTMENT_NOT_ELIGIBLE'
    );

    // 2. Rescheduled appointment blocked
    appointmentStatus = 'Rescheduled';
    await assert.rejects(
      () =>
        dispatchAppointmentReminder(restClient, adapter, {
          clinicId: 'clinic-1',
          appointmentId: 'apt-tight',
          leadTime: '24h',
          channel: 'email',
          uid: 'clinician-uid-1',
          idToken: 'clinician-token-123456789012345',
        }),
      (err: any) => err.code === 'APPOINTMENT_NOT_ELIGIBLE'
    );

    // 3. Archived recordStatus blocked even if status === 'Upcoming'
    appointmentStatus = 'Scheduled';
    patientRecordStatus = 'archived';
    await assert.rejects(
      () =>
        dispatchAppointmentReminder(restClient, adapter, {
          clinicId: 'clinic-1',
          appointmentId: 'apt-tight',
          leadTime: '24h',
          channel: 'email',
          uid: 'clinician-uid-1',
          idToken: 'clinician-token-123456789012345',
        }),
      (err: any) => err.code === 'PATIENT_ARCHIVED'
    );

    // 4. Disabled upcomingReminders blocked
    patientRecordStatus = 'active';
    clinicNotificationsEnabled = false;
    await assert.rejects(
      () =>
        dispatchAppointmentReminder(restClient, adapter, {
          clinicId: 'clinic-1',
          appointmentId: 'apt-tight',
          leadTime: '24h',
          channel: 'email',
          uid: 'clinician-uid-1',
          idToken: 'clinician-token-123456789012345',
        }),
      (err: any) => err.code === 'REMINDER_NOTIFICATIONS_DISABLED'
    );

    // 5. Unenabled leadTime blocked
    clinicNotificationsEnabled = true;
    clinicLeadTimes = ['48h'];
    await assert.rejects(
      () =>
        dispatchAppointmentReminder(restClient, adapter, {
          clinicId: 'clinic-1',
          appointmentId: 'apt-tight',
          leadTime: '24h',
          channel: 'email',
          uid: 'clinician-uid-1',
          idToken: 'clinician-token-123456789012345',
        }),
      (err: any) => err.code === 'LEAD_TIME_NOT_ENABLED'
    );
  });

  it('Phase 7D.3.3: Concurrent POST /api/reminders/dispatch invokes adapter only once and adapter throws record outcome_unknown', async () => {
    let adapterInvocations = 0;
    const slowAdapter: ReminderDeliveryAdapter = {
      async sendReminder() {
        adapterInvocations++;
        await new Promise((resolve) => setTimeout(resolve, 35));
        return {
          success: true,
          status: 'simulated',
          providerReference: 'mock-prov-dispatch-conc',
          deliveredAt: new Date().toISOString(),
        };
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
      if (call.url.endsWith('/clinics/clinic-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Test Clinic' } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-conc')) {
        const tomorrowKolkata = addDaysToIsoDate(getClinicTodayIso('Asia/Kolkata'), 1);
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-conc',
            fields: {
              patientId: { stringValue: 'pat-conc' },
              date: { stringValue: tomorrowKolkata },
              time: { stringValue: '10:00' },
              status: { stringValue: 'Scheduled' },
            },
          },
        };
      }
      if (call.url.includes('/patients/pat-conc')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-conc',
            fields: {
              status: { stringValue: 'Upcoming' },
              preferredChannel: { stringValue: 'Portal' },
              email: { stringValue: 'conc@example.org' },
              reminderOptIn: { booleanValue: true },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, reminderAdapter: slowAdapter }, async (baseUrl) => {
      const [res1, res2] = await Promise.all([
        fetch(`${baseUrl}/api/reminders/dispatch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-token-123456789012345',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            appointmentId: 'apt-conc',
            leadTime: '24h',
            channel: 'email',
          }),
        }),
        fetch(`${baseUrl}/api/reminders/dispatch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-token-123456789012345',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            appointmentId: 'apt-conc',
            leadTime: '24h',
            channel: 'email',
          }),
        }),
      ]);

      assert.equal(res1.status, 200);
      assert.equal(res2.status, 200);
      const j1: any = await res1.json();
      const j2: any = await res2.json();
      const skippedCount = [j1, j2].filter((j) => j.alreadyDispatched === true).length;
      assert.equal(skippedCount, 1);
      assert.equal(adapterInvocations, 1);
    });

    // Adapter throwing on dispatch records outcome_unknown in server memory and blocks repeat invocation
    let throwCount = 0;
    const throwingAdapter: ReminderDeliveryAdapter = {
      async sendReminder() {
        throwCount++;
        throw new Error('Unexpected mock transport fault');
      },
    };
    await withTestServer({ fetchHandler, reminderAdapter: throwingAdapter }, async (baseUrl, _calls, retryManager) => {
      const res = await fetch(`${baseUrl}/api/reminders/dispatch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-token-123456789012345',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          appointmentId: 'apt-conc',
          leadTime: '24h',
          channel: 'email',
        }),
      });
      assert.equal(res.status, 500);
      const logs = retryManager.getMockLogs('clinic-1');
      assert.equal(logs.length, 1);
      assert.equal(logs[0].status, 'outcome_unknown');
      assert.equal(logs[0].failureReasonCode, 'DISPATCH_INTERRUPTED');

      const repeatRes = await fetch(`${baseUrl}/api/reminders/dispatch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-token-123456789012345',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          appointmentId: 'apt-conc',
          leadTime: '24h',
          channel: 'email',
        }),
      });
      assert.equal(repeatRes.status, 409);
      const repeatJson: any = await repeatRes.json();
      assert.equal(repeatJson.success, false);
      assert.equal(repeatJson.code, 'DISPATCH_INTERRUPTED');
      assert.equal(repeatJson.alreadyDispatched, true);
      assert.equal(repeatJson.delivery.status, 'outcome_unknown');
      assert.equal(throwCount, 1);
    });
  });
});
