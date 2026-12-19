import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import {
  createPortalApp,
  type PortalAppDependencies,
  type VerifiedClinicianToken,
} from '../server.ts';
import { HttpFirestoreRestClient } from '../server/firestoreRest.ts';
import { MockReminderAdapter, type ReminderPayload } from '../server/reminderAdapter.ts';
import { dispatchAppointmentReminder, InMemoryRetryManager } from '../server/reminderDispatcher.ts';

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
    reminderAdapter?: MockReminderAdapter;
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
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-ok',
            fields: {
              patientId: { stringValue: 'patient-ok' },
              date: { stringValue: '2026-12-25' },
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
});
