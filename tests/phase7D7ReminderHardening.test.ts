import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  createPortalApp,
  type VerifiedClinicianToken,
} from '../server.ts';
import {
  FirestoreRestError,
  HttpFirestoreRestClient,
} from '../server/firestoreRest.ts';
import {
  MockReminderAdapter,
  type ReminderDeliveryAdapter,
  type ReminderPayload,
} from '../server/reminderAdapter.ts';
import {
  dispatchAppointmentReminder,
  InMemoryRetryManager,
  MAX_RETRY_ATTEMPTS_PER_DELIVERY,
  RESERVATION_STALE_TIMEOUT_MS,
} from '../server/reminderDispatcher.ts';
import { computeAppointmentReminderEligibility } from '../src/utils/reminderEligibility.ts';
import { formatReminderApiError } from '../src/utils/reminderErrors.ts';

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

describe('Phase 7D.7: Starter-Tier Reminder Reliability and Validation Hardening', () => {
  it('Stage 1: Historical Firestore query failure returns structured error metadata while preserving in-memory records', async () => {
    const manager = new InMemoryRetryManager();
    manager.recordMockLog({
      id: 'apt-mem_24h_email',
      clinicId: 'clinic-1',
      appointmentId: 'apt-mem',
      patientId: 'pat-mem',
      leadTime: '24h',
      channel: 'email',
      status: 'simulated',
      success: true,
      providerReference: 'mock-prov-in-mem',
      deliveredAt: '2026-12-19T02:00:00Z',
      createdAt: '2026-12-19T02:00:00Z',
      dispatchedByUid: 'clinician-uid-1',
      storageType: 'in_memory_temporary',
      isInMemory: true,
      isHistorical: false,
    });
    manager.recordAttempt({
      id: 'att-mem-1',
      clinicId: 'clinic-1',
      originalLogId: 'hist-1',
      appointmentId: 'apt-h1',
      patientId: 'pat-h1',
      leadTime: '24h',
      channel: 'email',
      attemptNumber: 2,
      status: 'failed',
      success: false,
      initiatedByUid: 'clinician-uid-1',
      retryRequestId: 'req-mem-1',
      createdAt: '2026-12-19T01:30:00Z',
      storageType: 'in_memory_temporary',
      isInMemory: true,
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
        return {
          status: 503,
          body: { error: { status: 'UNAVAILABLE', message: 'Internal secret URL https://internal.firestore.example/secret' } },
        };
      }
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, retryManager: manager }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-1`, {
        headers: { Authorization: 'Bearer clinician-verified-1234567890' },
      });
      assert.equal(res.status, 200);
      const json: any = await res.json();

      assert.equal(json.historicalLogsAvailable, false);
      assert.equal(json.historicalLoadError, true);
      assert.equal(json.historicalLoadErrorCode, 'HISTORICAL_LOGS_UNAVAILABLE');
      assert.match(json.historicalLoadWarning, /Historical Firestore/i);
      assert.doesNotMatch(JSON.stringify(json), /internal\.firestore\.example|Bearer|secret/);

      // In-memory logs and attempts remain preserved
      assert.equal(json.logs.length, 1);
      assert.equal(json.logs[0].id, 'apt-mem_24h_email');
      assert.equal(json.attempts.length, 1);
      assert.equal(json.attempts[0].id, 'att-mem-1');
    });

    const viewSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/components/ReminderDeliveryView.tsx'),
      'utf8'
    );
    assert.match(viewSrc, /Historical Firestore Delivery Logs Unavailable/);
    assert.match(viewSrc, /Historical Firestore delivery logs could not be loaded/);
  });

  it('Stage 2: runQuery validates orderBy/cursor allowlists and listClinicReminderLogs paginates >50 records ordered by createdAt DESC without duplicates or skipped records', async () => {
    const totalDocs = 75;
    const allHistoricalDocs = Array.from({ length: totalDocs }, (_, idx) => {
      const createdAt = new Date(Date.UTC(2026, 11, 19, 12, 0, totalDocs - idx)).toISOString();
      return {
        id: `hist-doc-${String(idx + 1).padStart(3, '0')}`,
        createdAt,
        name: `projects/test-project/databases/test-db/documents/clinics/clinic-1/reminderDeliveryLogs/hist-doc-${String(idx + 1).padStart(3, '0')}`,
        fields: {
          clinicId: { stringValue: 'clinic-1' },
          appointmentId: { stringValue: `apt-${idx + 1}` },
          patientId: { stringValue: `pat-${idx + 1}` },
          channel: { stringValue: 'email' },
          status: { stringValue: 'simulated' },
          success: { booleanValue: true },
          createdAt: { timestampValue: createdAt },
        },
      };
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
        const sq = (call.body as any).structuredQuery;
        assert.deepEqual(sq.where, {
          fieldFilter: {
            field: { fieldPath: 'clinicId' },
            op: 'EQUAL',
            value: { stringValue: 'clinic-1' },
          },
        });
        assert.deepEqual(sq.orderBy, [
          { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
        ]);
        const clinicFilterValue: string | undefined = sq.where?.fieldFilter?.value?.stringValue;
        const clinicFiltered = clinicFilterValue
          ? allHistoricalDocs.filter((d) => d.fields.clinicId.stringValue === clinicFilterValue)
          : allHistoricalDocs;
        const limit = Number(sq.limit ?? 100);
        const startAfterCreatedAt: string | undefined = sq.startAt?.values?.[0]?.timestampValue ?? sq.startAt?.values?.[0]?.stringValue;
        const filtered = startAfterCreatedAt
          ? clinicFiltered.filter((d) => d.createdAt < startAfterCreatedAt)
          : clinicFiltered;
        return {
          status: 200,
          body: filtered.slice(0, limit).map((d) => ({
            document: { name: d.name, fields: d.fields },
          })),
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

    // Reject invalid orderBy fieldPath or direction
    await assert.rejects(
      () =>
        restClient.runQuery({
          parentPath: 'clinics/clinic-1',
          collectionId: 'reminderDeliveryLogs',
          filters: [],
          orderBy: [{ fieldPath: 'bad$field', direction: 'DESCENDING' }],
        }),
      (err: unknown) => err instanceof FirestoreRestError && err.httpStatus === 400
    );
    await assert.rejects(
      () =>
        restClient.runQuery({
          parentPath: 'clinics/clinic-1',
          collectionId: 'reminderDeliveryLogs',
          filters: [],
          orderBy: [{ fieldPath: 'createdAt', direction: 'SIDEWAYS' as any }],
        }),
      (err: unknown) => err instanceof FirestoreRestError && err.httpStatus === 400
    );

    // Backward-compatible runQuery without orderBy still works
    const { fetchImpl: simpleFetch } = createMockFetch(() => ({ status: 200, body: [] }));
    const simpleClient = new HttpFirestoreRestClient({
      projectId: 'test-project',
      databaseId: 'test-db',
      apiKey: 'test-web-api-key-secret',
      fetchImpl: simpleFetch,
    });
    const emptyRows = await simpleClient.runQuery({
      parentPath: 'clinics/clinic-1',
      collectionId: 'patients',
      filters: [],
    });
    assert.deepEqual(emptyRows, []);

    // Paginate >50 historical logs cleanly without duplicates or skips
    await withTestServer({ fetchHandler }, async (baseUrl) => {
      const page1Res = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-1&limit=50`, {
        headers: { Authorization: 'Bearer clinician-verified-1234567890' },
      });
      assert.equal(page1Res.status, 200);
      const page1: any = await page1Res.json();
      assert.equal(page1.historicalLogsAvailable, true);
      assert.equal(page1.historicalLoadError, false);
      assert.equal(page1.logs.length, 50);
      assert.equal(page1.pagination.hasMore, true);
      assert.ok(page1.pagination.nextCursor);
      assert.equal(page1.logs[0].id, 'hist-doc-001');
      assert.equal(page1.logs[49].id, 'hist-doc-050');

      const page2Res = await fetch(
        `${baseUrl}/api/reminders/logs?clinicId=clinic-1&limit=50&cursor=${encodeURIComponent(page1.pagination.nextCursor)}`,
        {
          headers: { Authorization: 'Bearer clinician-verified-1234567890' },
        }
      );
      assert.equal(page2Res.status, 200);
      const page2: any = await page2Res.json();
      assert.equal(page2.logs.length, 25);
      assert.equal(page2.pagination.hasMore, false);
      assert.equal(page2.pagination.nextCursor, null);
      assert.equal(page2.logs[0].id, 'hist-doc-051');
      assert.equal(page2.logs[24].id, 'hist-doc-075');

      const combinedIds = [...page1.logs, ...page2.logs].map((l: any) => l.id);
      assert.equal(new Set(combinedIds).size, totalDocs);

      // Invalid cursor returns 400 INVALID_CURSOR
      const badCursorRes = await fetch(
        `${baseUrl}/api/reminders/logs?clinicId=clinic-1&cursor=not-a-valid-cursor`,
        {
          headers: { Authorization: 'Bearer clinician-verified-1234567890' },
        }
      );
      assert.equal(badCursorRes.status, 400);
      assert.equal(((await badCursorRes.json()) as any).code, 'INVALID_CURSOR');
    });
  });

  it('Stage 3: Interrupted and outcome_unknown retry paths consistently return non-200 HTTP 409 and never allow retry after outcome_unknown', async () => {
    const manager = new InMemoryRetryManager();
    manager.acquireReservation({
      reservationId: 'res-already-interrupted',
      clinicId: 'clinic-1',
      originalLogId: 'log-int-1',
      retryRequestId: 'req-int-1',
      status: 'interrupted',
      reservedByUid: 'clinician-uid-1',
      createdAt: new Date(Date.now() - RESERVATION_STALE_TIMEOUT_MS - 10_000).toISOString(),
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
      if (call.url.includes('/reminderDeliveryLogs/log-int-1')) {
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
      return { status: 404, body: { error: { message: 'Not found' } } };
    };

    await withTestServer({ fetchHandler, retryManager: manager }, async (baseUrl) => {
      const res1 = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-int-1',
          retryRequestId: 'req-int-1',
        }),
      });
      assert.equal(res1.status, 409);
      const j1: any = await res1.json();
      assert.equal(j1.success, false);
      assert.equal(j1.status, 'outcome_unknown');
      assert.equal(j1.code, 'RESERVATION_INTERRUPTED');

      // Different retryRequestId for the same delivery also gets 409 RETRY_BLOCKED_OUTCOME_UNKNOWN
      const res2 = await fetch(`${baseUrl}/api/reminders/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-verified-1234567890',
        },
        body: JSON.stringify({
          clinicId: 'clinic-1',
          originalLogId: 'log-int-1',
          retryRequestId: 'req-int-2',
        }),
      });
      assert.equal(res2.status, 409);
      const j2: any = await res2.json();
      assert.equal(j2.success, false);
      assert.equal(j2.status, 'outcome_unknown');
      assert.equal(j2.code, 'RETRY_BLOCKED_OUTCOME_UNKNOWN');
    });
  });

  it('Stage 4: Bounded in-memory capacity prunes old completed display records while preserving active locks, outcome_unknown states, and retry caps', async () => {
    const manager = new InMemoryRetryManager({
      maxMockLogsPerClinic: 2,
      maxAttemptsPerClinic: 2,
      maxCompletedReservationsPerClinic: 1,
      maxProtectedDeliveryStatesPerClinic: 2,
    });

    // Record an outcome_unknown mock log + 3 completed logs: outcome_unknown must NEVER be evicted
    manager.recordMockLog({
      id: 'log-unknown',
      clinicId: 'clinic-1',
      appointmentId: 'apt-u',
      patientId: 'pat-u',
      leadTime: '24h',
      channel: 'email',
      status: 'outcome_unknown',
      success: false,
      providerReference: 'ref-u',
      deliveredAt: '2026-12-19T00:00:00Z',
      createdAt: '2026-12-19T00:00:00Z',
      dispatchedByUid: 'u1',
      storageType: 'in_memory_temporary',
      isInMemory: true,
      isHistorical: false,
    });
    for (let i = 1; i <= 3; i += 1) {
      manager.recordMockLog({
        id: `log-done-${i}`,
        clinicId: 'clinic-1',
        appointmentId: `apt-${i}`,
        patientId: `pat-${i}`,
        leadTime: '24h',
        channel: 'email',
        status: 'simulated',
        success: true,
        providerReference: `ref-${i}`,
        deliveredAt: `2026-12-19T01:0${i}:00Z`,
        createdAt: `2026-12-19T01:0${i}:00Z`,
        dispatchedByUid: 'u1',
        storageType: 'in_memory_temporary',
        isInMemory: true,
        isHistorical: false,
      });
    }
    const remainingLogs = manager.getMockLogs('clinic-1');
    assert.equal(remainingLogs.length, 2);
    assert.ok(remainingLogs.some((l) => l.id === 'log-unknown'));

    // Retry log-cap-1 twice (hitting max 2 retries), even though maxAttemptsPerClinic=2 prunes older display attempts
    for (let i = 1; i <= 2; i += 1) {
      const acq = manager.acquireReservation({
        reservationId: `res-cap-${i}`,
        clinicId: 'clinic-1',
        originalLogId: 'log-cap-1',
        retryRequestId: `req-cap-${i}`,
        status: 'processing',
        reservedByUid: 'clinician-uid-1',
        createdAt: new Date().toISOString(),
      });
      assert.equal(acq.acquired, true);
      manager.recordAttempt({
        id: `att-cap-${i}`,
        clinicId: 'clinic-1',
        originalLogId: 'log-cap-1',
        appointmentId: 'apt-c',
        patientId: 'pat-c',
        leadTime: '24h',
        channel: 'email',
        attemptNumber: i + 1,
        status: 'failed',
        success: false,
        initiatedByUid: 'clinician-uid-1',
        retryRequestId: `req-cap-${i}`,
        createdAt: new Date().toISOString(),
      });
      manager.completeReservation(`res-cap-${i}`, {
        status: 'completed',
        success: false,
        attemptStatus: 'failed',
        attemptId: `att-cap-${i}`,
        completedAt: new Date().toISOString(),
      });
    }

    // Add attempts for a second delivery so attemptsByClinic prunes earlier display entries
    const acq2 = manager.acquireReservation({
      reservationId: 'res-other-1',
      clinicId: 'clinic-1',
      originalLogId: 'log-other-2',
      retryRequestId: 'req-other-1',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
      createdAt: new Date().toISOString(),
    });
    assert.equal(acq2.acquired, true);
    manager.recordAttempt({
      id: 'att-other-1',
      clinicId: 'clinic-1',
      originalLogId: 'log-other-2',
      appointmentId: 'apt-o',
      patientId: 'pat-o',
      leadTime: '24h',
      channel: 'email',
      attemptNumber: 2,
      status: 'failed',
      success: false,
      initiatedByUid: 'clinician-uid-1',
      retryRequestId: 'req-other-1',
      createdAt: new Date().toISOString(),
    });
    assert.equal(manager.getAttempts('clinic-1').length, 2);

    // Retry cap on log-cap-1 MUST still be enforced via deliveryStateByKey!
    const thirdCap = manager.acquireReservation({
      reservationId: 'res-cap-3',
      clinicId: 'clinic-1',
      originalLogId: 'log-cap-1',
      retryRequestId: 'req-cap-3',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
      createdAt: new Date().toISOString(),
    });
    assert.equal(thirdCap.acquired, false);
    assert.equal(thirdCap.reason, 'MAX_ATTEMPTS_REACHED');

    // Protected delivery state capacity is now 2/2 -> brand new originalLogId fails safely with CAPACITY_EXCEEDED
    const overCapacity = manager.acquireReservation({
      reservationId: 'res-new-over',
      clinicId: 'clinic-1',
      originalLogId: 'log-brand-new-3',
      retryRequestId: 'req-new-3',
      status: 'processing',
      reservedByUid: 'clinician-uid-1',
      createdAt: new Date().toISOString(),
    });
    assert.equal(overCapacity.acquired, false);
    assert.equal(overCapacity.reason, 'CAPACITY_EXCEEDED');

    // Completed reservations pruned to 1 while unresolved reservation on log-other-2 remains untouched
    const stats = manager.getCapacityStats('clinic-1');
    assert.equal(stats.unresolvedReservations, 1);
    assert.equal(stats.protectedDeliveryStates, 2);
  });

  it('Stage 5: Manual dispatch validates clinic timezone calendar day, lead-time window, channel compatibility, and contact destination without leaking PII', async () => {
    let clinicTimezone = 'America/New_York';
    let appointmentDate = '2026-12-19';
    let patientPreferredChannel = 'Portal';
    let patientEmail = 'patient.secret@example.org';
    let patientPhone = '555-0199-8888';

    const capturedPayloads: ReminderPayload[] = [];
    const adapter: ReminderDeliveryAdapter = {
      async sendReminder(payload) {
        capturedPayloads.push(payload);
        return {
          success: true,
          status: 'simulated',
          providerReference: 'mock-prov-stage5',
          deliveredAt: '2026-12-19T12:00:00Z',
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
            name: call.url,
            fields: {
              clinicId: { stringValue: 'clinic-1' },
              clinicName: { stringValue: 'Timezone Clinic' },
              timezone: { stringValue: clinicTimezone },
              reminderLeadTimes: {
                arrayValue: {
                  values: [
                    { stringValue: 'due_today' },
                    { stringValue: '24h' },
                    { stringValue: '48h' },
                  ],
                },
              },
            },
          },
        };
      }
      if (call.url.includes('/appointments/apt-s5')) {
        return {
          status: 200,
          body: {
            name: call.url,
            fields: {
              patientId: { stringValue: 'pat-s5' },
              date: { stringValue: appointmentDate },
              time: { stringValue: '10:00 AM' },
              status: { stringValue: 'Scheduled' },
            },
          },
        };
      }
      if (call.url.includes('/patients/pat-s5')) {
        return {
          status: 200,
          body: {
            name: call.url,
            fields: {
              status: { stringValue: 'active' },
              preferredChannel: { stringValue: patientPreferredChannel },
              email: { stringValue: patientEmail },
              phone: { stringValue: patientPhone },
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

    // At 2026-12-20T02:00:00Z:
    // - In America/New_York (UTC-5), it is 2026-12-19 21:00 -> 2026-12-19 is 'due_today'!
    // - In Asia/Kolkata (UTC+5:30), it is 2026-12-20 07:30 -> 2026-12-19 is in the past (outside window)!
    const utcMidnightBoundary = new Date('2026-12-20T02:00:00Z');

    clinicTimezone = 'America/New_York';
    appointmentDate = '2026-12-19';
    const nyOk = await dispatchAppointmentReminder(
      restClient,
      adapter,
      {
        clinicId: 'clinic-1',
        appointmentId: 'apt-s5',
        leadTime: 'due_today',
        channel: 'email',
        uid: 'clinician-uid-1',
        idToken: 'clinician-verified-1234567890',
        now: utcMidnightBoundary,
      },
      new InMemoryRetryManager()
    );
    assert.equal(nyOk.success, true);
    assert.equal(nyOk.leadTime, 'due_today');
    assert.equal(nyOk.channel, 'email');
    // PII masked in adapter payload and response
    assert.equal(capturedPayloads[0].destinationMasked, '***@patient.mock');
    assert.doesNotMatch(JSON.stringify({ nyOk, payload: capturedPayloads[0] }), /patient\.secret|555-0199-8888/);

    // Same instant in Asia/Kolkata -> 2026-12-19 is yesterday -> OUTSIDE_LEAD_TIME_WINDOW
    clinicTimezone = 'Asia/Kolkata';
    await assert.rejects(
      () =>
        dispatchAppointmentReminder(
          restClient,
          adapter,
          {
            clinicId: 'clinic-1',
            appointmentId: 'apt-s5',
            leadTime: 'due_today',
            channel: 'email',
            uid: 'clinician-uid-1',
            idToken: 'clinician-verified-1234567890',
            now: utcMidnightBoundary,
          },
          new InMemoryRetryManager()
        ),
      (err: any) => err.code === 'OUTSIDE_LEAD_TIME_WINDOW'
    );

    // Mismatched leadTime (appointment is '24h' on 2026-12-21 in Kolkata, caller asks for '48h')
    appointmentDate = '2026-12-21';
    await assert.rejects(
      () =>
        dispatchAppointmentReminder(
          restClient,
          adapter,
          {
            clinicId: 'clinic-1',
            appointmentId: 'apt-s5',
            leadTime: '48h',
            channel: 'email',
            uid: 'clinician-uid-1',
            idToken: 'clinician-verified-1234567890',
            now: utcMidnightBoundary,
          },
          new InMemoryRetryManager()
        ),
      (err: any) => err.code === 'OUTSIDE_LEAD_TIME_WINDOW'
    );

    // Unsupported channel 'push' and 'whatsapp' rejected cleanly
    for (const badChannel of ['push', 'whatsapp'] as const) {
      await assert.rejects(
        () =>
          dispatchAppointmentReminder(
            restClient,
            adapter,
            {
              clinicId: 'clinic-1',
              appointmentId: 'apt-s5',
              leadTime: '24h',
              channel: badChannel,
              uid: 'clinician-uid-1',
              idToken: 'clinician-verified-1234567890',
              now: utcMidnightBoundary,
            },
            new InMemoryRetryManager()
          ),
        (err: any) => err.code === 'UNSUPPORTED_CHANNEL'
      );
    }

    // Do NOT map Portal or Phone to email without a valid email destination
    patientPreferredChannel = 'Portal';
    patientEmail = '';
    await assert.rejects(
      () =>
        dispatchAppointmentReminder(
          restClient,
          adapter,
          {
            clinicId: 'clinic-1',
            appointmentId: 'apt-s5',
            leadTime: '24h',
            channel: 'email',
            uid: 'clinician-uid-1',
            idToken: 'clinician-verified-1234567890',
            now: utcMidnightBoundary,
          },
          new InMemoryRetryManager()
        ),
      (err: any) => err.code === 'MISSING_CONTACT_DESTINATION'
    );

    // Channel mismatch: SMS Reminder patient cannot be dispatched via email; invalid phone blocked
    patientPreferredChannel = 'SMS Reminder';
    patientEmail = 'patient.secret@example.org';
    await assert.rejects(
      () =>
        dispatchAppointmentReminder(
          restClient,
          adapter,
          {
            clinicId: 'clinic-1',
            appointmentId: 'apt-s5',
            leadTime: '24h',
            channel: 'email',
            uid: 'clinician-uid-1',
            idToken: 'clinician-verified-1234567890',
            now: utcMidnightBoundary,
          },
          new InMemoryRetryManager()
        ),
      (err: any) => err.code === 'CHANNEL_MISMATCH'
    );

    patientPhone = '123'; // too short
    await assert.rejects(
      () =>
        dispatchAppointmentReminder(
          restClient,
          adapter,
          {
            clinicId: 'clinic-1',
            appointmentId: 'apt-s5',
            leadTime: '24h',
            channel: 'sms',
            uid: 'clinician-uid-1',
            idToken: 'clinician-verified-1234567890',
            now: utcMidnightBoundary,
          },
          new InMemoryRetryManager()
        ),
      (err: any) => err.code === 'MISSING_CONTACT_DESTINATION'
    );

    // Client eligibility mirror check
    const eligMissingEmail = computeAppointmentReminderEligibility({
      appointment: { date: '2026-12-20', status: 'Scheduled' },
      patient: {
        recordStatus: 'active',
        status: 'Upcoming',
        reminderOptIn: true,
        preferredChannel: 'Portal',
        email: '',
        phone: '555-0199-8888',
      },
      clinicTimezone: 'Asia/Kolkata',
      todayIso: '2026-12-19',
      reminderLeadTimes: ['24h'],
    });
    assert.equal(eligMissingEmail.eligible, false);
    assert.equal(eligMissingEmail.reasonCode, 'MISSING_CONTACT_DESTINATION');

    const eligOutsideWindow = computeAppointmentReminderEligibility({
      appointment: { date: '2026-12-25', status: 'Scheduled' },
      patient: {
        recordStatus: 'active',
        status: 'Upcoming',
        reminderOptIn: true,
        preferredChannel: 'Portal',
        email: 'valid@example.org',
        phone: '555-0199-8888',
      },
      clinicTimezone: 'Asia/Kolkata',
      todayIso: '2026-12-19',
      reminderLeadTimes: ['due_today', '24h', '48h'],
    });
    assert.equal(eligOutsideWindow.eligible, false);
    assert.equal(eligOutsideWindow.reasonCode, 'OUTSIDE_LEAD_TIME_WINDOW');

    // Error formatter covers all new Stage 1-5 codes safely
    for (const code of [
      'OUTSIDE_LEAD_TIME_WINDOW',
      'UNSUPPORTED_CHANNEL',
      'CHANNEL_MISMATCH',
      'MISSING_CONTACT_DESTINATION',
      'RETRY_CAPACITY_EXCEEDED',
      'HISTORICAL_LOGS_UNAVAILABLE',
      'INVALID_CURSOR',
    ]) {
      const msg = formatReminderApiError({ code });
      assert.ok(msg.length > 20);
      assert.doesNotMatch(msg, /http:\/\/|https:\/\/|Bearer/i);
    }
  });
});
