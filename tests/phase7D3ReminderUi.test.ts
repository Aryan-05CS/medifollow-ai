import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createPortalApp,
  type PortalAppDependencies,
  type VerifiedClinicianToken,
} from '../server.ts';
import { HttpFirestoreRestClient } from '../server/firestoreRest.ts';
import { MockReminderAdapter, type ReminderDeliveryAdapter, type ReminderPayload } from '../server/reminderAdapter.ts';
import {
  InMemoryRetryManager,
  MAX_RETRY_ATTEMPTS_PER_DELIVERY,
} from '../server/reminderDispatcher.ts';
import { addDaysToIsoDate, getClinicTodayIso } from '../src/utils/reminderPreferences.ts';
import { FollowUpSchedulerView } from '../src/components/FollowUpSchedulerView.tsx';
import { ReminderDeliveryView } from '../src/components/ReminderDeliveryView.tsx';
import type { Appointment, Patient } from '../src/types.ts';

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
            email: 'doctor@clinic.example',
            name: 'Dr. Test',
          };
        }
        if (token === 'clinician-unverified-123456') {
          return {
            uid: 'clinician-uid-2',
            email_verified: false,
            email: 'unverified@clinic.example',
            name: 'Dr. Unverified',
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

describe('MediFollow AI Phase 7D.3.2: Reminder Delivery UI and Safe Retry (Option A)', () => {
  it('GET /api/reminders/logs returns delivery logs and in-memory attempts for active clinic members', async () => {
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
        const bodyStr = JSON.stringify(call.body ?? {});
        if (bodyStr.includes('reminderDeliveryAttempts')) {
          return { status: 200, body: [] };
        }
        return {
          status: 200,
          body: [
            {
              document: {
                name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-1',
                fields: {
                  clinicId: { stringValue: 'clinic-1' },
                  appointmentId: { stringValue: 'apt-1' },
                  patientId: { stringValue: 'pat-1' },
                  channel: { stringValue: 'email' },
                  status: { stringValue: 'failed' },
                  success: { booleanValue: false },
                },
              },
            },
          ],
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    const preSeededManager = new InMemoryRetryManager();
    preSeededManager.recordAttempt({
      id: 'log-1_attempt_seed123',
      clinicId: 'clinic-1',
      originalLogId: 'log-1',
      appointmentId: 'apt-1',
      patientId: 'pat-1',
      leadTime: '24h',
      channel: 'email',
      attemptNumber: 2,
      status: 'simulated',
      success: true,
      providerReference: 'mock-ref-seed',
      initiatedByUid: 'clinician-uid-1',
      retryRequestId: 'req-seed',
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    });

    await withTestServer({ fetchHandler, retryManager: preSeededManager }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-1`, {
        headers: {
          Authorization: 'Bearer clinician-verified-1234567890',
        },
      });

      assert.equal(res.status, 200);
      const json: any = await res.json();
      assert.ok(Array.isArray(json.logs));
      assert.equal(json.logs.length, 1);
      assert.equal(json.logs[0].id, 'log-1');
      assert.equal(json.logs[0].status, 'failed');
      assert.equal(json.logs[0].storageType, 'firestore_permanent');

      assert.ok(Array.isArray(json.attempts));
      assert.equal(json.attempts.length, 1);
      assert.equal(json.attempts[0].id, 'log-1_attempt_seed123');
      assert.equal(json.attempts[0].storageType, 'in_memory_temporary');
      assert.equal(json.attempts[0].isInMemory, true);
    });
  });

  it('POST /api/reminders/retry executes safe retry for failed reminder with in-memory reservation and consent re-check', async () => {
    const committedWrites: any[] = [];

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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              appointmentId: { stringValue: 'apt-1' },
              patientId: { stringValue: 'pat-1' },
              channel: { stringValue: 'email' },
              status: { stringValue: 'failed' },
              success: { booleanValue: false },
              leadTime: { stringValue: '24h' },
            },
          },
        };
      }
      if (call.url.endsWith('/clinics/clinic-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-1',
            fields: {
              date: { stringValue: '2026-12-30' },
              time: { stringValue: '10:00' },
              type: { stringValue: 'Review' },
              status: { stringValue: 'Scheduled' },
            },
          },
        };
      }
      if (call.url.includes(':commit') && call.method === 'POST') {
        committedWrites.push(call.body);
        return { status: 200, body: { writeResults: [{ updateTime: '2026-12-18T04:00:00Z' }] } };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler }, async (baseUrl, _calls, retryManager) => {
      const res = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-retry-123',
        }),
      });

      assert.equal(res.status, 200);
      const json: any = await res.json();
      assert.equal(json.success, true);
      assert.equal(json.alreadyRetried, false);
      assert.ok(json.reservationId);
      assert.ok(json.attemptId);

      // In Option A, retry reservations and attempts are server-authoritative in-memory.
      // Firestore commit is not invoked, ensuring clients cannot forge delivery attempt records.
      assert.equal(committedWrites.length, 0);

      // In-memory manager holds the completed reservation and recorded attempt
      const attempts = retryManager.getAttempts('clinic-1');
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0].id, json.attemptId);
      assert.equal(attempts[0].isInMemory, true);
      assert.equal(attempts[0].storageType, 'in_memory_temporary');
    });
  });

  it('Two concurrent requests with the same retryRequestId trigger only one adapter invocation', async () => {
    let adapterInvocations = 0;
    const adapter: ReminderDeliveryAdapter = {
      async sendReminder(_payload: ReminderPayload) {
        adapterInvocations++;
        // Small async delay ensuring concurrent request executes while lock is in 'processing' status
        await new Promise((resolve) => setTimeout(resolve, 30));
        return {
          success: true,
          status: 'simulated',
          providerReference: 'mock-prov-concurrent',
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-1',
            fields: {
              date: { stringValue: '2026-12-30' },
              time: { stringValue: '10:00' },
              type: { stringValue: 'Review' },
              status: { stringValue: 'Scheduled' },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, reminderAdapter: adapter }, async (baseUrl) => {
      const [res1, res2] = await Promise.all([
        fetch(`${baseUrl}/api/reminders/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-verified-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            originalLogId: 'log-failed',
            retryRequestId: 'req-concurrent-same-id',
          }),
        }),
        fetch(`${baseUrl}/api/reminders/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-verified-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            originalLogId: 'log-failed',
            retryRequestId: 'req-concurrent-same-id',
          }),
        }),
      ]);

      const json1: any = await res1.json();
      const json2: any = await res2.json();

      // Exactly one request acquires the atomic reservation and succeeds; the other is blocked
      const successfulRes = json1.success ? json1 : json2;
      const blockedRes = json1.success ? json2 : json1;

      assert.equal(successfulRes.success, true);
      assert.equal(blockedRes.status, 'processing');
      assert.ok(
        blockedRes.code === 'CONCURRENT_RETRY_BLOCKED' || blockedRes.code === 'RETRY_IN_PROGRESS',
        `Expected code to be CONCURRENT_RETRY_BLOCKED or RETRY_IN_PROGRESS, got ${blockedRes.code}`
      );

      // CRITICAL GUARANTEE: Adapter was invoked ONLY ONCE!
      assert.equal(adapterInvocations, 1);
    });
  });

  it('Duplicate requests after successful completion return cached result without adapter invocation', async () => {
    let adapterInvocations = 0;
    const adapter = new MockReminderAdapter({
      onSend: () => {
        adapterInvocations++;
      },
    });

    const preSeededManager = new InMemoryRetryManager();
    const reservationHash = 'completed1234567890123456789012';
    preSeededManager.acquireReservation({
      reservationId: `res_${reservationHash}`,
      clinicId: 'clinic-1',
      originalLogId: 'log-failed',
      retryRequestId: 'req-completed-duplicate',
      status: 'completed',
      reservedByUid: 'clinician-uid-1',
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      success: true,
      attemptStatus: 'simulated',
      attemptId: 'att-123',
      providerReference: 'mock-prov-completed',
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              appointmentId: { stringValue: 'apt-1' },
              patientId: { stringValue: 'pat-1' },
              status: { stringValue: 'failed' },
              success: { booleanValue: false },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer(
      { fetchHandler, reminderAdapter: adapter, retryManager: preSeededManager },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/reminders/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-verified-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            originalLogId: 'log-failed',
            retryRequestId: 'req-completed-duplicate',
          }),
        });

        assert.equal(res.status, 200);
        const json: any = await res.json();
        assert.equal(json.success, true);
        assert.equal(json.alreadyRetried, true);
        assert.equal(json.attemptId, 'att-123');

        // Adapter was NOT invoked
        assert.equal(adapterInvocations, 0);
      }
    );
  });

  it('Server failure after reservation but before adapter invocation returns in-progress within window', async () => {
    let adapterInvocations = 0;
    const adapter = new MockReminderAdapter({
      onSend: () => {
        adapterInvocations++;
      },
    });

    const recentIso = new Date(Date.now() - 30 * 1000).toISOString(); // 30 seconds ago
    const preSeededManager = new InMemoryRetryManager();
    preSeededManager.acquireReservation({
      reservationId: 'res_inflight123',
      clinicId: 'clinic-1',
      originalLogId: 'log-failed',
      retryRequestId: 'req-in-flight',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
      createdAt: recentIso,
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              appointmentId: { stringValue: 'apt-1' },
              patientId: { stringValue: 'pat-1' },
              status: { stringValue: 'failed' },
              success: { booleanValue: false },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer(
      { fetchHandler, reminderAdapter: adapter, retryManager: preSeededManager },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/reminders/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-verified-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            originalLogId: 'log-failed',
            retryRequestId: 'req-in-flight',
          }),
        });

        assert.equal(res.status, 409);
        const json: any = await res.json();
        assert.equal(json.success, false);
        assert.equal(json.status, 'processing');
        assert.equal(json.code, 'RETRY_IN_PROGRESS');
        assert.equal(adapterInvocations, 0);
      }
    );
  });

  it('Stale reservation (> 5 min) returns outcome_unknown and prevents silent duplicate dispatch', async () => {
    let adapterInvocations = 0;
    const adapter = new MockReminderAdapter({
      onSend: () => {
        adapterInvocations++;
      },
    });

    const staleIso = new Date(Date.now() - 10 * 60 * 1000).toISOString(); // 10 minutes ago
    const preSeededManager = new InMemoryRetryManager();
    preSeededManager.acquireReservation({
      reservationId: 'res_stale123',
      clinicId: 'clinic-1',
      originalLogId: 'log-failed',
      retryRequestId: 'req-stale',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              appointmentId: { stringValue: 'apt-1' },
              patientId: { stringValue: 'pat-1' },
              status: { stringValue: 'failed' },
              success: { booleanValue: false },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer(
      { fetchHandler, reminderAdapter: adapter, retryManager: preSeededManager },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/reminders/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-verified-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            originalLogId: 'log-failed',
            retryRequestId: 'req-stale',
          }),
        });

        assert.equal(res.status, 409);
        const json: any = await res.json();
        assert.equal(json.success, false);
        assert.equal(json.status, 'outcome_unknown');
        assert.equal(json.code, 'RESERVATION_INTERRUPTED');
        assert.equal(json.isInterrupted, true);

        // NO SILENT ADAPTER INVOCATION!
        assert.equal(adapterInvocations, 0);
      }
    );
  });

  it('Authorized operator can resolve stale reservation via POST /api/reminders/reservations/:id/resolve', async () => {
    const preSeededManager = new InMemoryRetryManager();
    preSeededManager.acquireReservation({
      reservationId: 'res-to-resolve',
      clinicId: 'clinic-1',
      originalLogId: 'log-failed',
      retryRequestId: 'req-stale-1',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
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
      if (call.url.endsWith('/clinics/clinic-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              clinicName: { stringValue: 'Clinic 1' },
              ownerUid: { stringValue: 'clinician-uid-1' },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, retryManager: preSeededManager }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/reminders/reservations/res-to-resolve/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          resolution: 'stale',
        }),
      });

      assert.equal(res.status, 200);
      const json: any = await res.json();
      assert.equal(json.success, true);
      assert.equal(json.status, 'stale');
      assert.equal(json.reservationId, 'res-to-resolve');

      const updated = preSeededManager.getReservationById('clinic-1', 'res-to-resolve');
      assert.equal(updated?.status, 'stale');
    });
  });

  it('Enforces clinic isolation and rejects cross-clinic retry attempts', async () => {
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
      if (call.url.includes('/reminderDeliveryLogs/log-clinic-2')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-clinic-2',
            fields: {
              clinicId: { stringValue: 'clinic-2' }, // Belonging to clinic 2!
              appointmentId: { stringValue: 'apt-1' },
              patientId: { stringValue: 'pat-1' },
              status: { stringValue: 'failed' },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-clinic-2',
          retryRequestId: 'req-cross-clinic',
        }),
      });

      assert.equal(res.status, 403);
      const json: any = await res.json();
      assert.equal(json.code, 'CROSS_CLINIC_FORBIDDEN');
    });
  });

  it('Server failure after adapter invocation but before final outcome recording prevents duplicate dispatch and flags uncertain outcome', async () => {
    let adapterInvocations = 0;
    const adapter = new MockReminderAdapter({
      onSend: () => {
        adapterInvocations++;
      },
    });

    const pastIso = new Date(Date.now() - 7 * 60 * 1000).toISOString(); // 7 minutes ago
    const preSeededManager = new InMemoryRetryManager();
    preSeededManager.acquireReservation({
      reservationId: 'res-interrupted',
      clinicId: 'clinic-1',
      originalLogId: 'log-failed',
      retryRequestId: 'req-post-adapter-crash',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
      createdAt: pastIso,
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              appointmentId: { stringValue: 'apt-1' },
              patientId: { stringValue: 'pat-1' },
              status: { stringValue: 'failed' },
              success: { booleanValue: false },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer(
      { fetchHandler, reminderAdapter: adapter, retryManager: preSeededManager },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/reminders/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-verified-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            originalLogId: 'log-failed',
            retryRequestId: 'req-post-adapter-crash',
          }),
        });

        assert.equal(res.status, 409);
        const json: any = await res.json();
        assert.equal(json.success, false);
        assert.equal(json.status, 'outcome_unknown');
        assert.equal(json.code, 'RESERVATION_INTERRUPTED');
        assert.equal(json.isInterrupted, true);

        // NO duplicate dispatch!
        assert.equal(adapterInvocations, 0);
      }
    );
  });

  it('Preserves original reminderDeliveryLogs and ensures attempt records remain separate and in-memory', async () => {
    let originalLogUntouched = true;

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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-1',
            fields: {
              date: { stringValue: '2026-12-30' },
              time: { stringValue: '10:00' },
              status: { stringValue: 'Scheduled' },
            },
          },
        };
      }
      if (call.url.includes(':commit') && call.method === 'POST') {
        const bodyStr = JSON.stringify(call.body);
        if (bodyStr.includes('reminderDeliveryLogs')) {
          originalLogUntouched = false; // Original log must NEVER be written to!
        }
        return { status: 200, body: { writeResults: [{ updateTime: '2026-12-18T04:00:00Z' }] } };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler }, async (baseUrl, _calls, retryManager) => {
      const res = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-immutability-check',
        }),
      });

      assert.equal(res.status, 200);
      assert.equal(originalLogUntouched, true, 'Original log document was never modified');

      const attempts = retryManager.getAttempts('clinic-1');
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0].originalLogId, 'log-failed');
      assert.equal(attempts[0].isInMemory, true);
    });
  });

  it('Reusing retryRequestId after a failed attempt returns cached failed outcome without invoking adapter again', async () => {
    let adapterInvocations = 0;
    const adapter = new MockReminderAdapter({
      simulateFailure: true,
      onSend: () => {
        adapterInvocations++;
      },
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-1',
            fields: {
              date: { stringValue: '2026-12-30' },
              time: { stringValue: '10:00' },
              status: { stringValue: 'Scheduled' },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, reminderAdapter: adapter }, async (baseUrl) => {
      const firstRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-failed-cached',
        }),
      });
      assert.equal(firstRes.status, 200);
      const firstJson: any = await firstRes.json();
      assert.equal(firstJson.success, false);
      assert.equal(firstJson.status, 'failed');
      assert.equal(firstJson.alreadyRetried, false);

      const secondRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-failed-cached',
        }),
      });
      assert.equal(secondRes.status, 200);
      const secondJson: any = await secondRes.json();
      assert.equal(secondJson.success, false);
      assert.equal(secondJson.status, 'failed');
      assert.equal(secondJson.alreadyRetried, true);
      assert.equal(secondJson.attemptId, firstJson.attemptId);

      assert.equal(adapterInvocations, 1);
    });
  });

  it('Unexpected adapter exception retains outcome_unknown uncertainty and blocks automatic repeat', async () => {
    let adapterInvocations = 0;
    const throwingAdapter: ReminderDeliveryAdapter = {
      async sendReminder() {
        adapterInvocations++;
        throw new Error('Simulated adapter crash');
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-1',
            fields: {
              date: { stringValue: '2026-12-30' },
              time: { stringValue: '10:00' },
              status: { stringValue: 'Scheduled' },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, reminderAdapter: throwingAdapter }, async (baseUrl, _calls, retryManager) => {
      const firstRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-adapter-throws',
        }),
      });
      assert.equal(firstRes.status, 409);
      const firstJson: any = await firstRes.json();
      assert.equal(firstJson.success, false);
      assert.equal(firstJson.status, 'outcome_unknown');
      assert.equal(firstJson.code, 'RESERVATION_INTERRUPTED');
      assert.equal(firstJson.isInterrupted, true);

      // Subsequent retry with same ID retains uncertainty without invoking adapter again
      const secondRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-adapter-throws',
        }),
      });
      assert.equal(secondRes.status, 409);
      const secondJson: any = await secondRes.json();
      assert.equal(secondJson.success, false);
      assert.equal(secondJson.status, 'outcome_unknown');
      assert.equal(secondJson.code, 'RESERVATION_INTERRUPTED');
      assert.equal(secondJson.isInterrupted, true);

      assert.equal(adapterInvocations, 1);
      const attempts = retryManager.getAttempts('clinic-1');
      assert.equal(attempts[0].status, 'outcome_unknown');
    });
  });

  it('Security rules enforce default-deny reads/writes on attempts/reservations and deny client create/update/delete on reminderDeliveryLogs', () => {
    const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
    const rulesContent = fs.readFileSync(rulesPath, 'utf8');

    // Rule 1: Direct client read/write to reminderDeliveryAttempts is completely denied
    assert.match(
      rulesContent,
      /match \/reminderDeliveryAttempts\/\{attemptId\}[\s\S]*allow read, write: if false;/,
      'Direct client read and write to reminderDeliveryAttempts must be denied in firestore.rules'
    );

    // Rule 2: Direct client read/write to reminderRetryReservations is completely denied
    assert.match(
      rulesContent,
      /match \/reminderRetryReservations\/\{reservationId\}[\s\S]*allow read, write: if false;/,
      'Direct client read and write to reminderRetryReservations must be denied in firestore.rules'
    );

    // Rule 3: reminderDeliveryLogs preserves clinic-member get/list (with clinicId check on both get and list) and denies client create, update, and delete
    assert.match(
      rulesContent,
      /match \/reminderDeliveryLogs\/\{logId\}[\s\S]*allow get: if isValidId\(clinicId\) && isValidId\(logId\) && isClinicMember\(clinicId\) && existing\(\)\.clinicId == clinicId;[\s\S]*allow list: if isValidId\(clinicId\) && isClinicMember\(clinicId\) && existing\(\)\.clinicId == clinicId;[\s\S]*allow create, update, delete: if false;/,
      'reminderDeliveryLogs must allow clinic-member get/list (with clinicId match on both get and list) and deny client create, update, and delete in firestore.rules'
    );
  });

  it('Submitting a different retryRequestId after a successful retry is blocked with 409 RETRY_ALREADY_SUCCEEDED and zero adapter calls', async () => {
    let adapterInvocations = 0;
    const adapter = new MockReminderAdapter({
      simulateFailure: false,
      onSend: () => {
        adapterInvocations++;
      },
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-1',
            fields: { date: { stringValue: '2026-12-30' }, time: { stringValue: '10:00' }, status: { stringValue: 'Scheduled' } },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, reminderAdapter: adapter }, async (baseUrl) => {
      const firstRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-first-success',
        }),
      });
      assert.equal(firstRes.status, 200);
      const firstJson: any = await firstRes.json();
      assert.equal(firstJson.success, true);

      // Different retryRequestId for the SAME originalLogId must be blocked
      const secondRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-second-bypass-attempt',
        }),
      });
      assert.equal(secondRes.status, 409);
      const secondJson: any = await secondRes.json();
      assert.equal(secondJson.code, 'RETRY_ALREADY_SUCCEEDED');
      assert.equal(adapterInvocations, 1);
    });
  });

  it('Concurrent requests with DIFFERENT retryRequestIds for the same originalLogId invoke the adapter only once', async () => {
    let adapterInvocations = 0;
    const slowAdapter: ReminderDeliveryAdapter = {
      async sendReminder() {
        adapterInvocations++;
        await new Promise((resolve) => setTimeout(resolve, 40));
        return {
          success: true,
          status: 'simulated',
          providerReference: 'mock-prov-diff-id-concurrent',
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-1',
            fields: { date: { stringValue: '2026-12-30' }, time: { stringValue: '10:00' }, status: { stringValue: 'Scheduled' } },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, reminderAdapter: slowAdapter }, async (baseUrl) => {
      const [resA, resB] = await Promise.all([
        fetch(`${baseUrl}/api/reminders/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-verified-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            originalLogId: 'log-failed',
            retryRequestId: 'req-concurrent-A',
          }),
        }),
        fetch(`${baseUrl}/api/reminders/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer clinician-verified-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-1',
            originalLogId: 'log-failed',
            retryRequestId: 'req-concurrent-B',
          }),
        }),
      ]);

      const jsonA: any = await resA.json();
      const jsonB: any = await resB.json();

      const winner = jsonA.success ? jsonA : jsonB;
      const loser = jsonA.success ? jsonB : jsonA;
      const loserStatus = jsonA.success ? resB.status : resA.status;

      assert.equal(winner.success, true);
      assert.equal(loserStatus, 409);
      assert.equal(loser.code, 'CONCURRENT_RETRY_BLOCKED');
      assert.equal(adapterInvocations, 1);
    });
  });

  it('Enforces maximum retry attempt policy per originalLogId across distinct retryRequestIds', async () => {
    let adapterInvocations = 0;
    const failingAdapter = new MockReminderAdapter({
      simulateFailure: true,
      onSend: () => {
        adapterInvocations++;
      },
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-1',
            fields: { date: { stringValue: '2026-12-30' }, time: { stringValue: '10:00' }, status: { stringValue: 'Scheduled' } },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, reminderAdapter: failingAdapter }, async (baseUrl) => {
      assert.equal(MAX_RETRY_ATTEMPTS_PER_DELIVERY, 2);

      // Retry #1 (Attempt 2) fails
      const r1 = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-cap-1',
        }),
      });
      assert.equal(r1.status, 200);
      const j1: any = await r1.json();
      assert.equal(j1.attemptNumber, 2);
      assert.equal(j1.remainingRetries, 1);

      // Retry #2 (Attempt 3) fails
      const r2 = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-cap-2',
        }),
      });
      assert.equal(r2.status, 200);
      const j2: any = await r2.json();
      assert.equal(j2.attemptNumber, 3);
      assert.equal(j2.remainingRetries, 0);

      // Retry #3 with new retryRequestId must be rejected by cap!
      const r3 = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-cap-3',
        }),
      });
      assert.equal(r3.status, 409);
      const j3: any = await r3.json();
      assert.equal(j3.code, 'MAX_RETRY_ATTEMPTS_REACHED');

      assert.equal(adapterInvocations, 2);
    });
  });

  it('Outcome unknown blocks further retries even with a new retryRequestId, including after operator resolution', async () => {
    let adapterInvocations = 0;
    const crashingAdapter: ReminderDeliveryAdapter = {
      async sendReminder() {
        adapterInvocations++;
        throw new Error('Network hang before provider ack');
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-1',
            fields: { date: { stringValue: '2026-12-30' }, time: { stringValue: '10:00' }, status: { stringValue: 'Scheduled' } },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, reminderAdapter: crashingAdapter }, async (baseUrl) => {
      // First attempt crashes -> outcome_unknown
      const r1 = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-unknown-1',
        }),
      });
      assert.equal(r1.status, 409);
      const j1: any = await r1.json();
      assert.equal(j1.status, 'outcome_unknown');

      // New retryRequestId for the SAME originalLogId must be permanently blocked
      const r2 = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-unknown-new-id',
        }),
      });
      assert.equal(r2.status, 409);
      const j2: any = await r2.json();
      assert.equal(j2.status, 'outcome_unknown');
      assert.equal(j2.code, 'RETRY_BLOCKED_OUTCOME_UNKNOWN');

      // Even after operator resolves the reservation as stale, retries remain blocked
      const resolveRes = await fetch(`${baseUrl}/api/reminders/reservations/${j1.reservationId}/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', resolution: 'stale' }),
      });
      assert.equal(resolveRes.status, 200);

      const r3 = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed',
          retryRequestId: 'req-unknown-after-resolve',
        }),
      });
      assert.equal(r3.status, 409);
      assert.equal(adapterInvocations, 1);
    });
  });

  it('Separate original failed deliveries maintain independent retry policies and caps', async () => {
    let adapterInvocations = 0;
    const adapter = new MockReminderAdapter({
      simulateFailure: false,
      onSend: () => {
        adapterInvocations++;
      },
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
      if (call.url.includes('/reminderDeliveryLogs/log-failed-A')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed-A',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              appointmentId: { stringValue: 'apt-A' },
              patientId: { stringValue: 'pat-1' },
              channel: { stringValue: 'email' },
              status: { stringValue: 'failed' },
              success: { booleanValue: false },
            },
          },
        };
      }
      if (call.url.includes('/reminderDeliveryLogs/log-failed-B')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed-B',
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              appointmentId: { stringValue: 'apt-B' },
              patientId: { stringValue: 'pat-1' },
              channel: { stringValue: 'sms' },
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: { status: { stringValue: 'active' }, reminderOptIn: { booleanValue: true } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-A') || call.url.includes('/appointments/apt-B')) {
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

    await withTestServer({ fetchHandler, reminderAdapter: adapter }, async (baseUrl) => {
      const resA = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed-A',
          retryRequestId: 'req-indep-A',
        }),
      });
      assert.equal(resA.status, 200);

      // Reusing same retryRequestId for a DIFFERENT originalLogId must be rejected
      const mismatchRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed-B',
          retryRequestId: 'req-indep-A',
        }),
      });
      assert.equal(mismatchRes.status, 400);
      const mismatchJson: any = await mismatchRes.json();
      assert.equal(mismatchJson.code, 'RETRY_REQUEST_ID_MISMATCH');

      // Separate originalLogId with its own retryRequestId succeeds independently
      const resB = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-failed-B',
          retryRequestId: 'req-indep-B',
        }),
      });
      assert.equal(resB.status, 200);
      assert.equal(adapterInvocations, 2);
    });
  });

  it('Enforces live patient consent, recordStatus archived check, revoked member, and appointment eligibility on retry', async () => {
    let memberStatus = 'active';
    let patientRecordStatus = 'active';
    let patientOptIn = true;
    let appointmentStatus = 'Scheduled';

    const fetchHandler: MockFetchHandler = (call) => {
      if (call.url.includes('/members/clinician-uid-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/members/clinician-uid-1',
            fields: { uid: { stringValue: 'clinician-uid-1' }, status: { stringValue: memberStatus } },
          },
        };
      }
      if (call.url.includes('/reminderDeliveryLogs/log-failed')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-failed',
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
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1',
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: {
              recordStatus: { stringValue: patientRecordStatus },
              status: { stringValue: 'Upcoming' },
              reminderOptIn: { booleanValue: patientOptIn },
            },
          },
        };
      }
      if (call.url.includes('/appointments/apt-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-1',
            fields: {
              date: { stringValue: '2026-12-30' },
              time: { stringValue: '10:00' },
              status: { stringValue: appointmentStatus },
            },
          },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler }, async (baseUrl) => {
      // 1. Archived patient via recordStatus === 'archived'
      patientRecordStatus = 'archived';
      const archivedRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', originalLogId: 'log-failed', retryRequestId: 'req-elig-1' }),
      });
      assert.equal(archivedRes.status, 400);
      assert.equal(((await archivedRes.json()) as any).code, 'PATIENT_ARCHIVED');

      // 2. Patient opted out
      patientRecordStatus = 'active';
      patientOptIn = false;
      const optOutRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', originalLogId: 'log-failed', retryRequestId: 'req-elig-2' }),
      });
      assert.equal(optOutRes.status, 403);
      assert.equal(((await optOutRes.json()) as any).code, 'PATIENT_CONSENT_REQUIRED');

      // 3. Appointment cancelled
      patientOptIn = true;
      appointmentStatus = 'Cancelled';
      const apptRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', originalLogId: 'log-failed', retryRequestId: 'req-elig-3' }),
      });
      assert.equal(apptRes.status, 400);
      assert.equal(((await apptRes.json()) as any).code, 'APPOINTMENT_NOT_ELIGIBLE');

      // 4. Revoked clinic member
      appointmentStatus = 'Scheduled';
      memberStatus = 'revoked';
      const revokedRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', originalLogId: 'log-failed', retryRequestId: 'req-elig-4' }),
      });
      assert.equal(revokedRes.status, 403);
      assert.equal(((await revokedRes.json()) as any).code, 'FORBIDDEN_CLINIC_MEMBER');
    });
  });

  it('GET /api/reminders/logs combines in-memory mock dispatches, retry attempts, and historical Firestore logs with policy metadata', async () => {
    const failingAdapter = new MockReminderAdapter({ simulateFailure: true });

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
            fields: { clinicId: { stringValue: 'clinic-1' }, clinicName: { stringValue: 'Clinic 1' } },
          },
        };
      }
      if (call.url.includes('/appointments/apt-mock-1')) {
        const tomorrowKolkata = addDaysToIsoDate(getClinicTodayIso('Asia/Kolkata'), 1);
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/appointments/apt-mock-1',
            fields: {
              patientId: { stringValue: 'pat-1' },
              date: { stringValue: tomorrowKolkata },
              time: { stringValue: '11:00' },
              status: { stringValue: 'Scheduled' },
            },
          },
        };
      }
      if (call.url.includes('/patients/pat-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/patients/pat-1',
            fields: {
              status: { stringValue: 'active' },
              preferredChannel: { stringValue: 'Portal' },
              email: { stringValue: 'pat1@example.org' },
              reminderOptIn: { booleanValue: true },
            },
          },
        };
      }
      if (call.url.includes(':runQuery')) {
        return {
          status: 200,
          body: [
            {
              document: {
                name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/hist-log-1',
                fields: {
                  clinicId: { stringValue: 'clinic-1' },
                  appointmentId: { stringValue: 'apt-hist' },
                  patientId: { stringValue: 'pat-hist' },
                  channel: { stringValue: 'email' },
                  status: { stringValue: 'failed' },
                  success: { booleanValue: false },
                },
              },
            },
          ],
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, reminderAdapter: failingAdapter }, async (baseUrl) => {
      // Dispatch new mock reminder (fails) -> stored in server memory, NOT Firestore
      const dispatchRes = await fetch(`${baseUrl}/api/reminders/dispatch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          appointmentId: 'apt-mock-1',
          leadTime: '24h',
          channel: 'email',
        }),
      });
      assert.equal(dispatchRes.status, 200);
      const dispatchJson: any = await dispatchRes.json();
      assert.equal(dispatchJson.storageType, 'in_memory_temporary');

      // Retry that in-memory mock log once
      const retryRes = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: dispatchJson.logId,
          retryRequestId: 'req-for-inmemory-log',
        }),
      });
      assert.equal(retryRes.status, 200);

      // List combined logs + attempts + policy
      const logsRes = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-1`, {
        headers: {
          Authorization: 'Bearer clinician-verified-1234567890',
        },
      });
      assert.equal(logsRes.status, 200);
      const logsJson: any = await logsRes.json();
      assert.equal(logsJson.policy.maxRetryAttempts, MAX_RETRY_ATTEMPTS_PER_DELIVERY);
      assert.equal(logsJson.policy.mode, 'mock_in_memory');

      assert.equal(logsJson.logs.length, 2);
      const mockLog = logsJson.logs.find((l: any) => l.id === dispatchJson.logId);
      const histLog = logsJson.logs.find((l: any) => l.id === 'hist-log-1');
      assert.ok(mockLog);
      assert.ok(histLog);
      assert.equal(mockLog.storageType, 'in_memory_temporary');
      assert.equal(mockLog.isInMemory, true);
      assert.equal(mockLog.retryAttemptCount, 1);
      assert.equal(mockLog.canRetry, true);

      assert.equal(histLog.storageType, 'firestore_permanent');
      assert.equal(histLog.isHistorical, true);
      assert.equal(histLog.isInMemory, false);

      assert.equal(logsJson.attempts.length, 1);
      assert.equal(logsJson.attempts[0].originalLogId, dispatchJson.logId);
      assert.equal(logsJson.attempts[0].attemptNumber, 2);
    });
  });

  it('Phase 7D.3.3: ReminderDeliveryView and FollowUpSchedulerView SSR render mock-only notices, eligibility badges, and Mock Dispatch controls', () => {
    const deliveryHtml = renderToStaticMarkup(
      React.createElement(ReminderDeliveryView, { clinicId: 'clinic-1' })
    );
    assert.match(deliveryHtml, /Reminder Delivery Center/);
    assert.match(deliveryHtml, /MockReminderAdapter/);
    assert.match(deliveryHtml, /lost on server restart/);
    assert.match(deliveryHtml, /Maximum 2 retry attempts/);

    const optedInPatient: Patient = {
      id: 'pat-opted-in',
      name: 'Alice OptIn',
      age: 42,
      phone: '555-0100',
      email: 'alice@example.com',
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

    const optedOutPatient: Patient = {
      ...optedInPatient,
      id: 'pat-opted-out',
      name: 'Bob NoOptIn',
      reminderOptIn: false,
    };

    const appointments: Appointment[] = [
      {
        id: 'apt-due-24h',
        patientId: 'pat-opted-in',
        patientName: 'Alice OptIn',
        doctorName: 'Dr. Patel',
        date: '2026-12-20',
        time: '10:30 AM',
        type: 'Routine Follow-Up',
        repeatFrequency: 'Monthly',
        status: 'Scheduled',
        reminderStatus: 'Scheduled',
        notes: '',
      },
      {
        id: 'apt-no-optin',
        patientId: 'pat-opted-out',
        patientName: 'Bob NoOptIn',
        doctorName: 'Dr. Patel',
        date: '2026-12-19',
        time: '09:30 AM',
        type: 'A1C Lab Review',
        repeatFrequency: 'One-time',
        status: 'Scheduled',
        reminderStatus: 'Scheduled',
        notes: '',
      },
    ];

    const schedulerHtml = renderToStaticMarkup(
      React.createElement(FollowUpSchedulerView, {
        patients: [optedInPatient, optedOutPatient],
        appointments,
        clinicTimezone: 'Asia/Kolkata',
        todayIso: '2026-12-19',
        reminderLeadTimes: ['24h', 'due_today'],
        upcomingRemindersEnabled: true,
        onDispatchMockReminder: () => {},
        onCreateAppointment: () => {},
        onUpdateReminder: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onSelectPatient: () => {},
      })
    );

    assert.match(schedulerHtml, /24h window/);
    assert.match(schedulerHtml, /No reminder opt-in/);
    assert.match(schedulerHtml, /Mock Dispatch/);
  });

  it('Phase 7D.3.3: resolveStaleReservation records resolvedByUid/resolvedAt, rejects completed reservations, and listClinicReminderLogs sorts newest-first without truncating short providerReferences', async () => {
    const preSeededManager = new InMemoryRetryManager();
    preSeededManager.acquireReservation({
      reservationId: 'res-completed-guard',
      clinicId: 'clinic-1',
      originalLogId: 'log-completed-guard',
      retryRequestId: 'req-completed-guard',
      status: 'completed',
      reservedByUid: 'clinician-uid-1',
      createdAt: '2026-12-19T01:00:00Z',
      completedAt: '2026-12-19T01:00:05Z',
      success: true,
    });
    preSeededManager.acquireReservation({
      reservationId: 'res-stale-audit',
      clinicId: 'clinic-1',
      originalLogId: 'log-stale-audit',
      retryRequestId: 'req-stale-audit',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
      createdAt: '2026-12-19T01:00:00Z',
    });

    let memberStatus = 'active';
    const fetchHandler: MockFetchHandler = (call) => {
      if (call.url.includes('/members/clinician-uid-1')) {
        return {
          status: 200,
          body: {
            name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/members/clinician-uid-1',
            fields: { uid: { stringValue: 'clinician-uid-1' }, status: { stringValue: memberStatus } },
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
              clinicName: { stringValue: 'Clinic 1' },
              ownerUid: { stringValue: 'clinician-uid-1' },
            },
          },
        };
      }
      if (call.url.includes(':runQuery')) {
        return {
          status: 200,
          body: [
            {
              document: {
                name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-older',
                fields: {
                  clinicId: { stringValue: 'clinic-1' },
                  appointmentId: { stringValue: 'apt-old' },
                  patientId: { stringValue: 'pat-old' },
                  channel: { stringValue: 'email' },
                  status: { stringValue: 'failed' },
                  success: { booleanValue: false },
                  providerReference: { stringValue: 'short-ref-12' },
                  createdAt: { stringValue: '2026-12-18T10:00:00Z' },
                },
              },
            },
            {
              document: {
                name: 'projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/log-newer',
                fields: {
                  clinicId: { stringValue: 'clinic-1' },
                  appointmentId: { stringValue: 'apt-new' },
                  patientId: { stringValue: 'pat-new' },
                  channel: { stringValue: 'sms' },
                  status: { stringValue: 'simulated' },
                  success: { booleanValue: true },
                  providerReference: { stringValue: '12345678901234567890123456789012345' },
                  createdAt: { stringValue: '2026-12-19T10:00:00Z' },
                },
              },
            },
          ],
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, retryManager: preSeededManager }, async (baseUrl) => {
      // Cannot resolve an already-completed reservation
      const alreadyDoneRes = await fetch(`${baseUrl}/api/reminders/reservations/res-completed-guard/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', resolution: 'stale' }),
      });
      assert.equal(alreadyDoneRes.status, 409);
      assert.equal(((await alreadyDoneRes.json()) as any).code, 'RESERVATION_ALREADY_COMPLETED');

      // Revoked member cannot resolve stale reservation
      memberStatus = 'revoked';
      const revokedRes = await fetch(`${baseUrl}/api/reminders/reservations/res-stale-audit/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', resolution: 'stale' }),
      });
      assert.equal(revokedRes.status, 403);
      assert.equal(((await revokedRes.json()) as any).code, 'FORBIDDEN_CLINIC_MEMBER');

      // Active member resolves stale reservation and records resolvedByUid / resolvedAt
      memberStatus = 'active';
      const okRes = await fetch(`${baseUrl}/api/reminders/reservations/res-stale-audit/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', resolution: 'stale' }),
      });
      assert.equal(okRes.status, 200);
      const okJson: any = await okRes.json();
      assert.equal(okJson.resolvedByUid, 'clinician-uid-1');
      assert.ok(okJson.resolvedAt);

      // Logs sorted newest-first; short providerReference is NOT suffixed with '...'
      const logsRes = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-1`, {
        headers: { Authorization: 'Bearer clinician-verified-1234567890' },
      });
      assert.equal(logsRes.status, 200);
      const logsJson: any = await logsRes.json();
      assert.equal(logsJson.logs[0].id, 'log-newer');
      assert.equal(logsJson.logs[1].id, 'log-older');
      assert.equal(logsJson.logs[1].providerReference, 'short-ref-12');
      assert.equal(logsJson.logs[0].providerReference, '123456789012345678901234567890...');
    });
  });
});

