import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildContentSecurityPolicy,
  createPortalApp,
  redactServerLogText,
  type VerifiedClinicianToken,
} from '../server.ts';
import type { DecodedFirestoreDocument, FirestoreRestClient } from '../server/firestoreRest.ts';
import { generatePortalToken, hashPortalToken } from '../server/portalService.ts';
import {
  InMemoryRetryManager,
  listClinicReminderLogs,
  resolveStaleReservation,
} from '../server/reminderDispatcher.ts';
import { ReminderDeliveryView } from '../src/components/ReminderDeliveryView.tsx';
import {
  OperationType,
  buildSafeFirestoreErrorInfo,
  handleFirestoreError,
  sanitizeErrorText,
} from '../src/firebase.ts';
import {
  buildFollowUpEventDraft,
  createGoogleCalendarEvent,
  updateGoogleCalendarEvent,
} from '../src/services/googleCalendarService.ts';
import type { Appointment } from '../src/types.ts';
import { formatReminderApiError } from '../src/utils/reminderErrors.ts';

const ROOT = process.cwd();

async function withServer(
  app: ReturnType<typeof createPortalApp>,
  fn: (baseUrl: string) => Promise<void>
) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to start test HTTP server.');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

function makeMockRestClient(
  docs: Record<string, Record<string, unknown>>,
  queryResults: Array<{ id: string; data: Record<string, unknown> }> = [],
  overrides: Partial<FirestoreRestClient> = {}
): FirestoreRestClient {
  return {
    projectId: 'test-project',
    databaseId: 'test-db',
    async getDocument<T>(docPath: string): Promise<DecodedFirestoreDocument<T> | null> {
      const data = docs[docPath];
      if (!data) return null;
      return {
        id: docPath.split('/').pop() ?? '',
        name: `projects/test-project/databases/test-db/documents/${docPath}`,
        data: data as T,
      };
    },
    async runQuery() {
      return queryResults as any;
    },
    async commitWrites() {},
    ...overrides,
  };
}

describe('Phase 11.3: Security and Rules Hygiene', () => {
  it('Task A: firestore.rules validates every element of staffDoctors, clinic questionnaire, and portal questionnaire snapshots', () => {
    const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');

    assert.match(rules, /function isValidStaffDoctorsList\(list\)/);
    assert.match(rules, /isValidStaffDoctor\(list\[14\]\)/);
    assert.match(rules, /function isValidQuestionList\(list\)/);
    assert.match(rules, /isValidQuestion\(list\[14\]\)/);
    assert.match(rules, /function isValidPortalQuestionSnapshotList\(list\)/);
    assert.match(rules, /isValidPortalQuestionSnapshot\(list\[4\]\)/);

    assert.match(rules, /isValidStaffDoctorsList\(data\.staffDoctors\)/);
    assert.match(rules, /isValidQuestionList\(data\.questionnaire\)/);
    assert.match(rules, /isValidPortalQuestionSnapshotList\(data\.questionnaire\)/);

    // Ensure old index-[0]-only checks on these arrays are gone
    assert.doesNotMatch(rules, /isValidStaffDoctor\(data\.staffDoctors\[0\]\)/);
    assert.doesNotMatch(rules, /isValidQuestion\(data\.questionnaire\[0\]\)/);
    assert.doesNotMatch(rules, /isValidPortalQuestionSnapshot\(data\.questionnaire\[0\]\)/);
  });

  it('Task B: reminderDeliveryLogs enforces clinicId match in rules get & list, explicit query filter, pagination, and composite index config', async () => {
    const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
    const matchBlock = rules.match(/match \/reminderDeliveryLogs\/\{logId\} \{[\s\S]*?\}/);
    assert.ok(matchBlock, 'Expected reminderDeliveryLogs match block in firestore.rules');
    assert.match(matchBlock[0], /allow get:.*existing\(\)\.clinicId == clinicId/);
    assert.match(matchBlock[0], /allow list:.*isValidId\(clinicId\) && isClinicMember\(clinicId\) && existing\(\)\.clinicId == clinicId;/);
    assert.match(matchBlock[0], /allow create, update, delete: if false;/);

    const firebaseJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8')) as {
      firestore?: { rules?: string; indexes?: string };
    };
    assert.equal(firebaseJson.firestore?.indexes, 'firestore.indexes.json');

    const indexesJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'firestore.indexes.json'), 'utf8')
    ) as {
      indexes?: Array<{
        collectionGroup?: string;
        queryScope?: string;
        fields?: Array<{ fieldPath?: string; order?: string }>;
      }>;
    };
    assert.deepEqual(indexesJson.indexes, [
      {
        collectionGroup: 'reminderDeliveryLogs',
        queryScope: 'COLLECTION',
        fields: [
          { fieldPath: 'clinicId', order: 'ASCENDING' },
          { fieldPath: 'createdAt', order: 'DESCENDING' },
        ],
      },
    ]);

    const capturedQueries: Array<Record<string, unknown>> = [];
    const sampleDocs = [
      {
        id: 'log-clinic-a-newest',
        data: {
          clinicId: 'clinic-a',
          appointmentId: 'apt-2',
          patientId: 'pat-2',
          channel: 'sms',
          status: 'simulated',
          success: true,
          createdAt: '2026-12-20T12:00:00Z',
        },
      },
      {
        id: 'log-leaked-clinic-b',
        data: {
          clinicId: 'clinic-b',
          appointmentId: 'apt-b',
          patientId: 'pat-b',
          channel: 'email',
          status: 'failed',
          success: false,
          createdAt: '2026-12-20T11:00:00Z',
        },
      },
      {
        id: 'log-clinic-a-older',
        data: {
          clinicId: 'clinic-a',
          appointmentId: 'apt-1',
          patientId: 'pat-1',
          channel: 'email',
          status: 'failed',
          success: false,
          createdAt: '2026-12-20T10:00:00Z',
        },
      },
    ];

    const restClient = makeMockRestClient(
      {
        'clinics/clinic-a/members/uid-a': {
          uid: 'uid-a',
          clinicId: 'clinic-a',
          status: 'active',
        },
        'clinics/clinic-a/members/uid-other': {
          uid: 'uid-other',
          clinicId: 'clinic-b',
          status: 'active',
        },
      },
      sampleDocs,
      {
        async runQuery(options) {
          capturedQueries.push(options as unknown as Record<string, unknown>);
          const clinicFilter = options.filters.find((f) => f.fieldPath === 'clinicId' && f.op === 'EQUAL');
          let rows = clinicFilter
            ? sampleDocs.filter((doc) => doc.data.clinicId === clinicFilter.value)
            : sampleDocs;
          if (options.startAfter?.[0]) {
            const cursorCreatedAt = String(options.startAfter[0]);
            rows = rows.filter((doc) => doc.data.createdAt < cursorCreatedAt);
          }
          return rows.slice(0, options.limit ?? 50).map((doc) => ({
            id: doc.id,
            name: `projects/test-project/databases/test-db/documents/${options.parentPath}/${options.collectionId}/${doc.id}`,
            data: doc.data as any,
          }));
        },
      }
    );

    const page1 = await listClinicReminderLogs(
      restClient,
      { clinicId: 'clinic-a', uid: 'uid-a', idToken: 'valid-token-123456', limit: 1 },
      new InMemoryRetryManager()
    );
    assert.deepEqual(capturedQueries[0]?.filters, [
      { fieldPath: 'clinicId', op: 'EQUAL', value: 'clinic-a' },
    ]);
    assert.deepEqual(capturedQueries[0]?.orderBy, [
      { fieldPath: 'createdAt', direction: 'DESCENDING' },
    ]);
    assert.equal(page1.logs.length, 1);
    assert.equal(page1.logs[0].id, 'log-clinic-a-newest');
    assert.equal(page1.pagination.hasMore, true);
    assert.ok(page1.pagination.nextCursor);

    const page2 = await listClinicReminderLogs(
      restClient,
      {
        clinicId: 'clinic-a',
        uid: 'uid-a',
        idToken: 'valid-token-123456',
        limit: 1,
        cursor: page1.pagination.nextCursor ?? undefined,
      },
      new InMemoryRetryManager()
    );
    assert.equal(page2.logs.length, 1);
    assert.equal(page2.logs[0].id, 'log-clinic-a-older');
    assert.equal(page2.pagination.hasMore, false);

    // Cross-clinic member document rejected with 403 FORBIDDEN_CLINIC_MEMBER
    await assert.rejects(
      () =>
        listClinicReminderLogs(
          restClient,
          { clinicId: 'clinic-a', uid: 'uid-other', idToken: 'valid-token-123456' },
          new InMemoryRetryManager()
        ),
      (err: any) => err.statusCode === 403 && err.code === 'FORBIDDEN_CLINIC_MEMBER'
    );
  });

  it('Task C: emits scoped CSP, security headers, removes X-Powered-By, and sends HSTS only over HTTPS in production', async () => {
    const rawToken = generatePortalToken();
    const tokenHash = hashPortalToken(rawToken);
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();

    const restClient = makeMockRestClient({
      [`portalPublicInvites/${tokenHash}`]: {
        tokenHash,
        clinicId: 'clinic-a',
        clinicName: 'Clinic Alpha',
        appointmentDate: '2026-12-28',
        doctorName: 'Clinic Clinician',
        status: 'Created',
        expiresAt: futureIso,
        questionnaire: [
          {
            id: 'PQ-01',
            prompt: 'How have you been feeling since your last appointment?',
            fieldKey: 'feeling',
            required: true,
          },
        ],
      },
    });

    const prodApp = createPortalApp({
      restClient,
      isProduction: true,
    });

    await withServer(prodApp, async (baseUrl) => {
      // Plain HTTP request: CSP + nosniff + no-referrer present, no X-Powered-By, no HSTS
      const httpRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(httpRes.status, 200);
      assert.equal(httpRes.headers.get('x-powered-by'), null);
      assert.equal(httpRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(httpRes.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(httpRes.headers.get('strict-transport-security'), null);

      const csp = httpRes.headers.get('content-security-policy') ?? '';
      assert.match(csp, /default-src 'self'/);
      assert.match(csp, /script-src 'self' https:\/\/apis\.google\.com/);
      assert.doesNotMatch(csp, /script-src[^;]*'unsafe-eval'/);
      assert.match(csp, /style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com/);
      assert.match(csp, /font-src 'self' https:\/\/fonts\.gstatic\.com/);
      assert.match(csp, /img-src 'self' data: blob: https:\/\/lh3\.googleusercontent\.com/);
      assert.match(csp, /connect-src[^;]*https:\/\/\*\.googleapis\.com/);
      assert.match(csp, /connect-src[^;]*https:\/\/accounts\.google\.com/);
      assert.match(csp, /frame-src[^;]*https:\/\/\*\.firebaseapp\.com/);
      assert.match(csp, /object-src 'none'/);
      assert.doesNotMatch(csp, /frame-ancestors 'none'/);

      // HTTPS proxied request: HSTS emitted
      const httpsRes = await fetch(`${baseUrl}/api/health`, {
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(httpsRes.status, 200);
      assert.equal(
        httpsRes.headers.get('strict-transport-security'),
        'max-age=31536000; includeSubDomains'
      );

      // Portal session endpoint continues working under CSP headers
      const sessionRes = await fetch(`${baseUrl}/api/portal/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: rawToken }),
      });
      assert.equal(sessionRes.status, 200);
      assert.ok(sessionRes.headers.get('content-security-policy'));
    });

    // Dev CSP permits Vite inline/eval/websocket resources
    const devCsp = buildContentSecurityPolicy(false);
    assert.match(devCsp, /script-src 'self' 'unsafe-inline' 'unsafe-eval'/);
    assert.match(devCsp, /connect-src 'self' ws: wss:/);
  });

  it('Task D: de-identifies Google Calendar follow-up drafts (create and update payloads) and warns against patient PII in editor copy', async () => {
    const appointment: Appointment = {
      id: 'APT-900',
      patientId: 'MF-SECRET-999',
      patientName: 'Jordan Confidential',
      date: '2026-12-28',
      time: '10:30 AM',
      type: 'Routine Follow-Up',
      status: 'Scheduled',
      repeatFrequency: 'One-time',
      reminderStatus: 'Pending',
      notes: 'Call 555-019-9999 or jordan.secret@example.org regarding A1C.',
      doctorName: 'Dr. Claire Bennett',
    };

    const draft = buildFollowUpEventDraft(appointment, 'UTC', 'Suite 410');
    const description = draft.description ?? '';
    assert.equal(draft.summary, 'MediFollow Follow-Up: Routine Follow-Up');
    assert.doesNotMatch(draft.summary, /Jordan|Confidential|MF-SECRET-999/i);
    assert.doesNotMatch(
      description,
      /Jordan|Confidential|MF-SECRET-999|555-019-9999|jordan\.secret@example\.org|A1C/i
    );
    assert.match(description, /Clinician: Dr\. Claire Bennett/);
    assert.match(description, /Do not include patient names/i);
    assert.equal(draft.location, 'Suite 410');
    assert.deepEqual(draft.attendeeEmails, []);

    const capturedBodies: Array<{ method: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      capturedBodies.push({
        method: String(init?.method ?? 'GET'),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({
          id: 'evt-1',
          summary: draft.summary,
          start: { dateTime: '2026-12-28T10:30:00', timeZone: 'UTC' },
          end: { dateTime: '2026-12-28T11:00:00', timeZone: 'UTC' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    await createGoogleCalendarEvent('mock-access-token', 'primary', draft, mockFetch);
    await updateGoogleCalendarEvent('mock-access-token', 'primary', 'evt-1', draft, mockFetch);

    assert.equal(capturedBodies.length, 2);
    assert.equal(capturedBodies[0].method, 'POST');
    assert.equal(capturedBodies[1].method, 'PATCH');
    for (const entry of capturedBodies) {
      assert.equal(entry.body.summary, 'MediFollow Follow-Up: Routine Follow-Up');
      const serialized = JSON.stringify(entry.body);
      assert.doesNotMatch(
        serialized,
        /Jordan|Confidential|MF-SECRET-999|555-019-9999|jordan\.secret@example\.org|A1C/i
      );
    }

    const calendarViewSource = fs.readFileSync(
      path.join(ROOT, 'src/components/GoogleCalendarView.tsx'),
      'utf8'
    );
    assert.match(
      calendarViewSource,
      /Avoid patient\s+names, phone numbers, emails, or clinical notes/i
    );
  });

  it('Task E: redacts tokens, credentials, emails, and phone numbers in client and server error logs', async () => {
    const secretJwt =
      'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1aWQtMTIzNDUifQ.signature12345';
    const rawMsg =
      `Auth failed for patient@clinic.org phone +1 (555) 012-3456 ` +
      `Bearer abcdef1234567890 token=${secretJwt} password=SuperSecret123!\nSecond line stack`;

    const cleanedClient = sanitizeErrorText(rawMsg);
    assert.doesNotMatch(cleanedClient, /patient@clinic\.org|555|abcdef1234567890|SuperSecret123|Second line/);
    assert.doesNotMatch(cleanedClient, /eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9/);
    assert.match(cleanedClient, /\[REDACTED_EMAIL\]/);
    assert.match(cleanedClient, /Bearer \[REDACTED\]/);

    const errInfo = buildSafeFirestoreErrorInfo(
      Object.assign(new Error(rawMsg), { code: 'permission-denied' }),
      OperationType.GET,
      'clinics/clinic-a/patients/pat-1',
      { emailVerified: true, isAnonymous: false }
    );
    assert.equal(errInfo.code, 'permission-denied');
    assert.equal(errInfo.operationType, OperationType.GET);
    assert.equal(errInfo.authInfo.isAuthenticated, true);
    assert.equal('userId' in errInfo.authInfo, false);
    assert.equal('email' in errInfo.authInfo, false);
    assert.equal('providerInfo' in errInfo.authInfo, false);
    assert.doesNotMatch(JSON.stringify(errInfo), /patient@clinic\.org|SuperSecret123|abcdef1234567890/);

    const origConsoleError = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args.map((a) => String(a)).join(' '));
    };
    try {
      assert.throws(() =>
        handleFirestoreError(
          Object.assign(new Error(rawMsg), { code: 'permission-denied' }),
          OperationType.LIST,
          'clinics/clinic-a/patients'
        )
      );
    } finally {
      console.error = origConsoleError;
    }
    assert.equal(logged.length, 1);
    assert.doesNotMatch(logged[0], /patient@clinic\.org|SuperSecret123|abcdef1234567890/);

    // Server log redactor and route unexpected error response
    const cleanedServer = redactServerLogText(rawMsg);
    assert.doesNotMatch(cleanedServer, /patient@clinic\.org|555|abcdef1234567890|SuperSecret123/);
    assert.doesNotMatch(cleanedServer, /eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9/);

    const failingRest = makeMockRestClient({}, [], {
      async getDocument() {
        throw new Error(`Boom Bearer secret-tok-999 email=admin@clinic.org api_key=MYKEY123`);
      },
    });
    const app = createPortalApp({
      restClient: failingRest,
      isProduction: true,
    });
    const serverLogs: string[] = [];
    console.error = (...args: unknown[]) => {
      serverLogs.push(args.map((a) => String(a)).join(' '));
    };
    try {
      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/portal/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: generatePortalToken() }),
        });
        assert.equal(res.status, 500);
        const body = (await res.json()) as { code?: string; error?: string };
        assert.equal(body.code, 'INTERNAL_ERROR');
        assert.doesNotMatch(body.error ?? '', /secret-tok-999|admin@clinic\.org|MYKEY123/);
      });
    } finally {
      console.error = origConsoleError;
    }
    assert.ok(serverLogs.length >= 1);
    const joined = serverLogs.join(' ');
    assert.doesNotMatch(joined, /secret-tok-999|admin@clinic\.org|MYKEY123/);
    assert.match(joined, /Bearer \[REDACTED\]/);
  });

  it('Task F: restricts resolveStaleReservation to clinic owner, blocks cross-clinic & revoked callers, and rejects concurrent duplicate resolution', async () => {
    const retryManager = new InMemoryRetryManager();
    retryManager.acquireReservation({
      reservationId: 'res-owner-test',
      clinicId: 'clinic-1',
      originalLogId: 'log-1',
      retryRequestId: 'retry-1',
      status: 'processing',
      reservedByUid: 'staff-uid',
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    });

    const memberStatuses: Record<string, string> = {
      'owner-uid': 'active',
      'staff-uid': 'active',
      'clinician-uid': 'active',
      'revoked-uid': 'revoked',
    };

    const restClient = makeMockRestClient({
      'clinics/clinic-1': { clinicId: 'clinic-1', ownerUid: 'owner-uid' },
      'clinics/clinic-2': { clinicId: 'clinic-2', ownerUid: 'owner-2-uid' },
      'clinics/clinic-1/members/owner-uid': { uid: 'owner-uid', clinicId: 'clinic-1', status: 'active' },
      'clinics/clinic-1/members/staff-uid': { uid: 'staff-uid', clinicId: 'clinic-1', status: 'active', role: 'staff' },
      'clinics/clinic-1/members/clinician-uid': { uid: 'clinician-uid', clinicId: 'clinic-1', status: 'active', role: 'clinician' },
      'clinics/clinic-1/members/revoked-uid': { uid: 'revoked-uid', clinicId: 'clinic-1', status: 'revoked' },
      'clinics/clinic-2/members/owner-2-uid': { uid: 'owner-2-uid', clinicId: 'clinic-2', status: 'active' },
    });

    const tokens: Record<string, VerifiedClinicianToken> = {
      'owner-token': { uid: 'owner-uid', email_verified: true },
      'staff-token': { uid: 'staff-uid', email_verified: true },
      'clinician-token': { uid: 'clinician-uid', email_verified: true },
      'revoked-token': { uid: 'revoked-uid', email_verified: true },
      'other-clinic-owner-token': { uid: 'owner-2-uid', email_verified: true },
    };

    const app = createPortalApp({
      restClient,
      retryManager,
      isProduction: true,
      verifyIdToken: async (token) => {
        const match = tokens[token];
        if (!match) {
          throw Object.assign(new Error('Invalid token'), { code: 'auth/invalid-id-token' });
        }
        return match;
      },
    });

    await withServer(app, async (baseUrl) => {
      // Unauthenticated rejected (401)
      const unauthRes = await fetch(`${baseUrl}/api/reminders/reservations/res-owner-test/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clinicId: 'clinic-1', resolution: 'stale' }),
      });
      assert.equal(unauthRes.status, 401);

      // Active non-owner staff rejected (403 FORBIDDEN_CLINIC_OWNER)
      const staffRes = await fetch(`${baseUrl}/api/reminders/reservations/res-owner-test/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer staff-token',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', resolution: 'stale' }),
      });
      assert.equal(staffRes.status, 403);
      assert.equal(((await staffRes.json()) as any).code, 'FORBIDDEN_CLINIC_OWNER');

      // Active non-owner clinician rejected (403 FORBIDDEN_CLINIC_OWNER)
      const clinicianRes = await fetch(`${baseUrl}/api/reminders/reservations/res-owner-test/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer clinician-token',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', resolution: 'stale' }),
      });
      assert.equal(clinicianRes.status, 403);
      assert.equal(((await clinicianRes.json()) as any).code, 'FORBIDDEN_CLINIC_OWNER');

      // Revoked member rejected (403 FORBIDDEN_CLINIC_MEMBER)
      assert.equal(memberStatuses['revoked-uid'], 'revoked');
      const revokedRes = await fetch(`${baseUrl}/api/reminders/reservations/res-owner-test/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer revoked-token',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', resolution: 'stale' }),
      });
      assert.equal(revokedRes.status, 403);
      assert.equal(((await revokedRes.json()) as any).code, 'FORBIDDEN_CLINIC_MEMBER');

      // Cross-clinic owner cannot resolve Clinic 1 reservation under Clinic 1 or Clinic 2 path
      const crossClinic1 = await fetch(`${baseUrl}/api/reminders/reservations/res-owner-test/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer other-clinic-owner-token',
        },
        body: JSON.stringify({ clinicId: 'clinic-1', resolution: 'stale' }),
      });
      assert.equal(crossClinic1.status, 403);

      const crossClinic2 = await fetch(`${baseUrl}/api/reminders/reservations/res-owner-test/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer other-clinic-owner-token',
        },
        body: JSON.stringify({ clinicId: 'clinic-2', resolution: 'stale' }),
      });
      assert.equal(crossClinic2.status, 404);

      // Reservation still untouched after all denied attempts
      assert.equal(retryManager.getReservationById('clinic-1', 'res-owner-test')?.status, 'processing');

      // Concurrent duplicate resolution by clinic owner: exactly one succeeds (200), second returns 409
      const [r1, r2] = await Promise.all([
        resolveStaleReservation(
          restClient,
          {
            clinicId: 'clinic-1',
            reservationId: 'res-owner-test',
            resolution: 'stale',
            uid: 'owner-uid',
            idToken: 'owner-token',
          },
          retryManager
        ).then(
          (val) => ({ ok: true as const, val }),
          (err: any) => ({ ok: false as const, err })
        ),
        resolveStaleReservation(
          restClient,
          {
            clinicId: 'clinic-1',
            reservationId: 'res-owner-test',
            resolution: 'interrupted',
            uid: 'owner-uid',
            idToken: 'owner-token',
          },
          retryManager
        ).then(
          (val) => ({ ok: true as const, val }),
          (err: any) => ({ ok: false as const, err })
        ),
      ]);

      const successes = [r1, r2].filter((r) => r.ok);
      const failures = [r1, r2].filter((r) => !r.ok);
      assert.equal(successes.length, 1);
      assert.equal(failures.length, 1);
      assert.equal((failures[0] as any).err.statusCode, 409);
      assert.equal((failures[0] as any).err.code, 'RESERVATION_ALREADY_RESOLVED');
      assert.equal(retryManager.getReservationById('clinic-1', 'res-owner-test')?.resolvedByUid, 'owner-uid');
    });

    // Safe friendly messages exist for new error codes
    assert.match(formatReminderApiError({ code: 'FORBIDDEN_CLINIC_OWNER' }), /clinic owner/i);
    assert.match(formatReminderApiError({ code: 'RESERVATION_ALREADY_RESOLVED' }), /already been resolved/i);

    // ReminderDeliveryView accepts isClinicOwner prop and gates Resolve button to clinic owner
    const reminderSource = fs.readFileSync(
      path.join(ROOT, 'src/components/ReminderDeliveryView.tsx'),
      'utf8'
    );
    assert.match(reminderSource, /isClinicOwner\?: boolean/);
    assert.match(reminderSource, /Clinic Owner Only/);
    const nonOwnerHtml = renderToStaticMarkup(
      React.createElement(ReminderDeliveryView, { clinicId: 'clinic-1', isClinicOwner: false })
    );
    assert.doesNotMatch(nonOwnerHtml, /Resolve Stale \/ Interrupted/);
  });
});
