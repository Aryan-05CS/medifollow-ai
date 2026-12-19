import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  createPortalApp,
  type PortalAppDependencies,
  type VerifiedClinicianToken,
} from '../server.ts';
import {
  HttpFirestoreRestClient,
  encodeFirestoreFields,
  asFirestoreTimestamp,
} from '../server/firestoreRest.ts';
import { generatePortalToken, hashPortalToken } from '../server/portalService.ts';
import { SlidingWindowRateLimiter } from '../server/rateLimit.ts';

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
    if (resData.body === '__RAW_INVALID_JSON__') {
      return new Response('<html>502 Bad Gateway</html>', {
        status: resData.status,
        headers: { 'Content-Type': 'text/html' },
      });
    }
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
    verifyIdToken?: (token: string) => Promise<VerifiedClinicianToken>;
    limiters?: PortalAppDependencies['limiters'];
  },
  fn: (baseUrl: string, calls: CapturedFetchCall[]) => Promise<void>
) {
  const { fetchImpl, calls } = createMockFetch(options.fetchHandler);
  const restClient = new HttpFirestoreRestClient({
    projectId: 'test-project',
    databaseId: 'test-db',
    apiKey: 'test-web-api-key-secret',
    fetchImpl,
  });

  const app = createPortalApp({
    restClient,
    verifyIdToken:
      options.verifyIdToken ??
      (async (token) => {
        if (token === 'valid-clinician-token-1234567890') {
          return { uid: 'clinician-uid-1', email_verified: true };
        }
        if (token === 'unverified-clinician-token-123456') {
          return { uid: 'clinician-uid-2', email_verified: false };
        }
        throw Object.assign(new Error('Invalid token'), {
          code: 'auth/invalid-id-token',
        });
      }),
    limiters: options.limiters,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await fn(baseUrl, calls);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

function makeFirestoreDoc(
  docPath: string,
  fields: Record<string, unknown>,
  updateTime = '2026-12-16T08:00:00.000Z'
) {
  return {
    name: `projects/test-project/databases/test-db/documents/${docPath}`,
    fields: encodeFirestoreFields(fields),
    createTime: '2026-12-16T08:00:00.000Z',
    updateTime,
  };
}

describe('Phase 2 Backend: Firestore v1 REST Migration & Express Security', () => {
  it('contains zero firebase-admin/firestore imports in runtime backend files', () => {
    const root = process.cwd();
    for (const rel of ['server.ts', 'server/portalService.ts', 'server/firestoreRest.ts']) {
      const content = fs.readFileSync(path.join(root, rel), 'utf8');
      assert.doesNotMatch(content, /firebase-admin\/firestore/);
    }
  });

  it('rejects missing, invalid, and unverified clinician ID tokens across clinician routes', async () => {
    await withTestServer(
      {
        fetchHandler: () => ({ status: 500, body: {} }),
      },
      async (baseUrl, calls) => {
        const resMissing = await fetch(`${baseUrl}/api/portal/invitations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(resMissing.status, 401);

        const resInvalid = await fetch(`${baseUrl}/api/portal/invitations/INV-1/revoke`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer bad-token',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(resInvalid.status, 401);

        const resUnverified = await fetch(
          `${baseUrl}/api/portal/submissions/pending?clinicId=clinic-alpha`,
          {
            headers: {
              Authorization: 'Bearer unverified-clinician-token-123456',
            },
          }
        );
        assert.equal(resUnverified.status, 403);
        const body = (await resUnverified.json()) as { code: string };
        assert.equal(body.code, 'EMAIL_NOT_VERIFIED');

        const resStatusNoAuth = await fetch(
          `${baseUrl}/api/portal/invitations/INV-1/status?clinicId=clinic-alpha`
        );
        assert.equal(resStatusNoAuth.status, 401);
        assert.equal(calls.length, 0);
      }
    );
  });

  it('creates an invitation via Firestore REST with clinician Bearer token, SHA-256 hash, zero PII in public invite, and #token= fragment URL', async () => {
    const futureExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await withTestServer(
      {
        fetchHandler: ({ url, method }) => {
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/members/clinician-uid-1')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/members/clinician-uid-1', {
                uid: 'clinician-uid-1',
                clinicId: 'clinic-alpha',
                displayName: 'Dr. Elena Rostova',
                role: 'clinician',
                status: 'active',
              }),
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha', {
                clinicId: 'clinic-alpha',
                clinicName: 'Metro Diabetes Clinic',
                questionnaire: [
                  {
                    id: 'PQ-01',
                    prompt: 'How have you been feeling since your last appointment?',
                    fieldKey: 'feeling',
                    enabled: true,
                    required: true,
                  },
                  {
                    id: 'PQ-CUSTOM',
                    prompt: 'Custom disallowed question',
                    fieldKey: 'custom',
                    enabled: true,
                    required: false,
                  },
                ],
              }),
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/patients/PAT-101')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/patients/PAT-101', {
                id: 'PAT-101',
                clinicId: 'clinic-alpha',
                name: 'Fictional Test Patient',
                assignedDoctorName: 'Dr. Elena Rostova',
              }),
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/appointments/APT-202')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/appointments/APT-202', {
                id: 'APT-202',
                clinicId: 'clinic-alpha',
                patientId: 'PAT-101',
                doctorName: 'Dr. Elena Rostova',
                date: '2026-12-24',
                time: '10:30 AM',
              }),
            };
          }
          if (method === 'POST' && url.endsWith('/documents:commit')) {
            return { status: 200, body: { writeResults: [{}, {}, {}] } };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/api/portal/invitations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-alpha',
            patientId: 'PAT-101',
            appointmentId: 'APT-202',
            expiresAt: futureExpiry,
          }),
        });

        assert.equal(res.status, 201);
        const json = (await res.json()) as {
          invitationId: string;
          rawToken: string;
          portalUrl: string;
          expiresAt: string;
        };

        assert.ok(json.invitationId.startsWith('INV-'));
        assert.ok(json.rawToken.length >= 43);
        assert.equal(json.portalUrl, `/portal#token=${json.rawToken}`);
        assert.doesNotMatch(json.portalUrl, /\?token=/);

        const expectedHash = hashPortalToken(json.rawToken);

        // Every Firestore REST call used the clinician's verified Bearer token
        assert.ok(calls.length >= 5);
        for (const call of calls) {
          assert.equal(
            call.headers.authorization,
            'Bearer valid-clinician-token-1234567890'
          );
        }

        const commitCall = calls.find((c) => c.url.endsWith('/documents:commit'));
        assert.ok(commitCall);
        const commitBody = commitCall.body as {
          writes: Array<{
            update: { name: string; fields: Record<string, unknown> };
            updateTransforms?: Array<{ fieldPath: string; setToServerValue: string }>;
            currentDocument?: { exists?: boolean };
          }>;
        };
        assert.equal(commitBody.writes.length, 3);

        const publicWrite = commitBody.writes[0];
        assert.ok(publicWrite.update.name.endsWith(`/portalPublicInvites/${expectedHash}`));
        assert.equal(publicWrite.currentDocument?.exists, false);
        assert.deepEqual(publicWrite.updateTransforms, [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ]);
        // Ensure zero rawToken and zero PII fields in portalPublicInvites
        const serializedPublic = JSON.stringify(publicWrite.update.fields);
        assert.equal(serializedPublic.includes(json.rawToken), false);
        assert.equal('patientId' in publicWrite.update.fields, false);
        assert.equal('patientName' in publicWrite.update.fields, false);
        assert.equal('appointmentTime' in publicWrite.update.fields, false);
        assert.equal(serializedPublic.includes('"custom"'), false);

        // ExpiresAt is a Firestore timestampValue, not a plain string
        assert.ok(
          'timestampValue' in
            (publicWrite.update.fields.expiresAt as Record<string, unknown>)
        );

        // Verify status and pending endpoints forward clinician token and omit rawToken
        assert.ok(commitBody.writes[1].update.name.includes(`/portalInvitations/${json.invitationId}`));
      }
    );
  });

  it('denies cross-clinic access when Firestore REST returns PERMISSION_DENIED and lists pending submissions via runQuery', async () => {
    await withTestServer(
      {
        fetchHandler: ({ url, method }) => {
          if (method === 'GET' && url.includes('/clinics/clinic-other/')) {
            return {
              status: 403,
              body: { error: { status: 'PERMISSION_DENIED', message: 'Missing permissions' } },
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/members/clinician-uid-1')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/members/clinician-uid-1', {
                uid: 'clinician-uid-1',
                clinicId: 'clinic-alpha',
                displayName: 'Dr. Elena Rostova',
                role: 'clinician',
                status: 'active',
              }),
            };
          }
          if (
            method === 'POST' &&
            url.endsWith('/clinics/clinic-alpha:runQuery')
          ) {
            const sampleHash = 'a'.repeat(64);
            return {
              status: 200,
              body: [
                {
                  document: makeFirestoreDoc(
                    `clinics/clinic-alpha/portalSubmissions/${sampleHash}`,
                    {
                      tokenHash: sampleHash,
                      clinicId: 'clinic-alpha',
                      feeling: 'Minor concerns',
                      concernsForDoctor: 'Mild morning glucose spike',
                      completedCareTasks: 'Yes, all tasks',
                      contactRequested: true,
                      preferredContactMethod: 'Phone Call',
                      additionalNotes: '',
                      importStatus: 'pending',
                      submittedAt: asFirestoreTimestamp('2026-12-16T08:10:00.000Z'),
                      createdAt: asFirestoreTimestamp('2026-12-16T08:10:00.000Z'),
                    }
                  ),
                },
              ],
            };
          }
          if (
            method === 'GET' &&
            url.endsWith('/clinics/clinic-alpha/portalInvitations/INV-100')
          ) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/portalInvitations/INV-100', {
                id: 'INV-100',
                clinicId: 'clinic-alpha',
                patientId: 'PAT-101',
                appointmentId: 'APT-202',
                appointmentDate: '2026-12-24',
                doctorName: 'Dr. Elena Rostova',
                tokenHash: 'b'.repeat(64),
                status: 'Created',
                expiresAt: asFirestoreTimestamp(new Date(Date.now() + 86_400_000)),
                createdAtLabel: '2026-12-16 08:00 UTC',
              }),
            };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl) => {
        const crossRes = await fetch(
          `${baseUrl}/api/portal/submissions/pending?clinicId=clinic-other`,
          {
            headers: {
              Authorization: 'Bearer valid-clinician-token-1234567890',
            },
          }
        );
        assert.equal(crossRes.status, 403);
        const crossJson = (await crossRes.json()) as { code: string };
        assert.equal(crossJson.code, 'FORBIDDEN_CLINIC_ACCESS');

        const pendingRes = await fetch(
          `${baseUrl}/api/portal/submissions/pending?clinicId=clinic-alpha`,
          {
            headers: {
              Authorization: 'Bearer valid-clinician-token-1234567890',
            },
          }
        );
        assert.equal(pendingRes.status, 200);
        const pendingJson = (await pendingRes.json()) as {
          submissions: Array<{ clinicId: string; importStatus: string }>;
        };
        assert.equal(pendingJson.submissions.length, 1);
        assert.equal(pendingJson.submissions[0].clinicId, 'clinic-alpha');
        assert.equal(pendingJson.submissions[0].importStatus, 'pending');

        const statusRes = await fetch(
          `${baseUrl}/api/portal/invitations/INV-100/status?clinicId=clinic-alpha`,
          {
            headers: {
              Authorization: 'Bearer valid-clinician-token-1234567890',
            },
          }
        );
        assert.equal(statusRes.status, 200);
        const statusJson = (await statusRes.json()) as Record<string, unknown>;
        assert.equal(statusJson.status, 'Created');
        assert.equal('rawToken' in statusJson, false);
        assert.equal('tokenHash' in statusJson, false);
      }
    );
  });

  it('rejects invalid token formats, unknown tokens, expired invitations, and revoked invitations', async () => {
    const expiredToken = generatePortalToken();
    const expiredHash = hashPortalToken(expiredToken);
    const revokedToken = generatePortalToken();
    const revokedHash = hashPortalToken(revokedToken);
    const unknownToken = generatePortalToken();

    await withTestServer(
      {
        fetchHandler: ({ url, method }) => {
          if (method === 'GET' && url.endsWith(`/portalPublicInvites/${expiredHash}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`portalPublicInvites/${expiredHash}`, {
                tokenHash: expiredHash,
                clinicId: 'clinic-alpha',
                clinicName: 'Metro Diabetes Clinic',
                appointmentDate: '2026-12-24',
                doctorName: 'Dr. Elena Rostova',
                status: 'Created',
                expiresAt: asFirestoreTimestamp('2020-01-01T00:00:00.000Z'),
                questionnaire: [],
              }),
            };
          }
          if (method === 'GET' && url.endsWith(`/portalPublicInvites/${revokedHash}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`portalPublicInvites/${revokedHash}`, {
                tokenHash: revokedHash,
                clinicId: 'clinic-alpha',
                clinicName: 'Metro Diabetes Clinic',
                appointmentDate: '2026-12-24',
                doctorName: 'Dr. Elena Rostova',
                status: 'Revoked',
                expiresAt: asFirestoreTimestamp('2099-01-01T00:00:00.000Z'),
                questionnaire: [],
              }),
            };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl, calls) => {
        const badFormat = await fetch(`${baseUrl}/api/portal/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: 'short-invalid' }),
        });
        assert.equal(badFormat.status, 400);

        const unknownRes = await fetch(`${baseUrl}/api/portal/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: unknownToken }),
        });
        assert.equal(unknownRes.status, 404);

        const expiredRes = await fetch(`${baseUrl}/api/portal/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: expiredToken }),
        });
        assert.equal(expiredRes.status, 410);
        assert.equal(((await expiredRes.json()) as { code: string }).code, 'INVITATION_EXPIRED');

        const revokedRes = await fetch(`${baseUrl}/api/portal/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: revokedToken,
            feeling: 'Feeling well',
            concernsForDoctor: '',
            completedCareTasks: 'Yes, all tasks',
            contactRequested: false,
            preferredContactMethod: 'No Contact Needed',
            additionalNotes: '',
          }),
        });
        assert.equal(revokedRes.status, 410);
        assert.equal(((await revokedRes.json()) as { code: string }).code, 'INVITATION_REVOKED');

        // Public requests NEVER send Authorization headers to Firestore REST
        for (const call of calls) {
          assert.equal(call.headers.authorization, undefined);
        }
      }
    );
  });

  it('allows clinician revocation once and blocks double-revoke or revoking a submitted invite', async () => {
    await withTestServer(
      {
        fetchHandler: ({ url, method }) => {
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/members/clinician-uid-1')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/members/clinician-uid-1', {
                uid: 'clinician-uid-1',
                clinicId: 'clinic-alpha',
                displayName: 'Dr. Elena Rostova',
                role: 'clinician',
                status: 'active',
              }),
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/portalInvitations/INV-OK')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/portalInvitations/INV-OK', {
                id: 'INV-OK',
                clinicId: 'clinic-alpha',
                patientId: 'PAT-1',
                status: 'Created',
                tokenHash: 'c'.repeat(64),
              }),
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/portalInvitations/INV-REVOKED')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/portalInvitations/INV-REVOKED', {
                id: 'INV-REVOKED',
                clinicId: 'clinic-alpha',
                patientId: 'PAT-1',
                status: 'Revoked',
                tokenHash: 'd'.repeat(64),
              }),
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/portalInvitations/INV-HAS-SUB')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/portalInvitations/INV-HAS-SUB', {
                id: 'INV-HAS-SUB',
                clinicId: 'clinic-alpha',
                patientId: 'PAT-1',
                status: 'Created',
                tokenHash: 'e'.repeat(64),
              }),
            };
          }
          if (method === 'GET' && url.endsWith(`/clinics/clinic-alpha/portalSubmissions/${'e'.repeat(64)}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/clinic-alpha/portalSubmissions/${'e'.repeat(64)}`, {
                importStatus: 'pending',
              }),
            };
          }
          if (method === 'POST' && url.endsWith('/documents:commit')) {
            return { status: 200, body: { writeResults: [{}, {}, {}] } };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl) => {
        const okRes = await fetch(`${baseUrl}/api/portal/invitations/INV-OK/revoke`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(okRes.status, 200);
        assert.deepEqual(await okRes.json(), { invitationId: 'INV-OK', status: 'Revoked' });

        const doubleRes = await fetch(`${baseUrl}/api/portal/invitations/INV-REVOKED/revoke`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(doubleRes.status, 409);
        assert.equal(((await doubleRes.json()) as { code: string }).code, 'ALREADY_REVOKED');

        const hasSubRes = await fetch(`${baseUrl}/api/portal/invitations/INV-HAS-SUB/revoke`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(hasSubRes.status, 409);
        assert.equal(((await hasSubRes.json()) as { code: string }).code, 'ALREADY_SUBMITTED');
      }
    );
  });

  it('commits a single write-once public submission and blocks duplicate concurrent submissions', async () => {
    const rawToken = generatePortalToken();
    const tokenHash = hashPortalToken(rawToken);
    let submissionCommitted = false;

    await withTestServer(
      {
        fetchHandler: ({ url, method }) => {
          if (method === 'GET' && url.endsWith(`/portalPublicInvites/${tokenHash}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`portalPublicInvites/${tokenHash}`, {
                tokenHash,
                clinicId: 'clinic-alpha',
                clinicName: 'Metro Diabetes Clinic',
                appointmentDate: '2026-12-28',
                doctorName: 'Dr. Elena Rostova',
                status: 'Created',
                expiresAt: asFirestoreTimestamp('2099-01-01T00:00:00.000Z'),
                questionnaire: [],
              }),
            };
          }
          if (method === 'POST' && url.endsWith('/documents:commit')) {
            if (submissionCommitted) {
              return {
                status: 409,
                body: { error: { status: 'ALREADY_EXISTS', message: 'Doc exists' } },
              };
            }
            submissionCommitted = true;
            return { status: 200, body: { writeResults: [{}] } };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl, calls) => {
        const payload = {
          token: rawToken,
          feeling: 'Minor concerns',
          concernsForDoctor: 'Checking fasting morning readings.',
          completedCareTasks: 'Partially completed',
          contactRequested: true,
          preferredContactMethod: 'Clinic Portal Message',
          additionalNotes: 'No other issues.',
        };

        const first = await fetch(`${baseUrl}/api/portal/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        assert.equal(first.status, 201);
        const firstJson = (await first.json()) as Record<string, unknown>;
        assert.equal(firstJson.submissionStatus, 'pending');
        assert.equal(firstJson.clinicName, 'Metro Diabetes Clinic');
        assert.equal('clinicId' in firstJson, false);
        assert.equal('tokenHash' in firstJson, false);

        const commitCall = calls.find((c) => c.url.endsWith('/documents:commit'));
        assert.ok(commitCall);
        assert.equal(commitCall.headers.authorization, undefined);
        const commitBody = commitCall.body as {
          writes: Array<{
            update: { name: string; fields: Record<string, unknown> };
            updateTransforms: Array<{ fieldPath: string; setToServerValue: string }>;
            currentDocument: { exists: boolean };
          }>;
        };
        assert.equal(commitBody.writes.length, 1);
        assert.ok(
          commitBody.writes[0].update.name.endsWith(
            `/clinics/clinic-alpha/portalSubmissions/${tokenHash}`
          )
        );
        assert.equal(commitBody.writes[0].currentDocument.exists, false);
        assert.deepEqual(commitBody.writes[0].updateTransforms, [
          { fieldPath: 'submittedAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
        ]);

        // Duplicate concurrent attempt fails with 409 DUPLICATE_SUBMISSION
        const second = await fetch(`${baseUrl}/api/portal/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        assert.equal(second.status, 409);
        assert.equal(((await second.json()) as { code: string }).code, 'DUPLICATE_SUBMISSION');
      }
    );
  });

  it('rejects unexpected identity/customAnswers fields, bad types, contact mismatches, and oversized text', async () => {
    const rawToken = generatePortalToken();

    await withTestServer(
      {
        fetchHandler: () => ({ status: 500, body: {} }),
      },
      async (baseUrl, calls) => {
        const baseValid = {
          token: rawToken,
          feeling: 'Feeling well',
          concernsForDoctor: '',
          completedCareTasks: 'Yes, all tasks',
          contactRequested: false,
          preferredContactMethod: 'No Contact Needed',
          additionalNotes: '',
        };

        for (const extra of [
          { customAnswers: { extra: 'nope' } },
          { clinicId: 'evil-clinic' },
          { tokenHash: 'a'.repeat(64) },
          { patientId: 'PAT-999' },
          { patientName: 'Real Name Leak' },
          { email: 'patient@example.com' },
          { importStatus: 'imported' },
        ]) {
          const res = await fetch(`${baseUrl}/api/portal/submit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...baseValid, ...extra }),
          });
          assert.equal(res.status, 400);
          assert.equal(((await res.json()) as { code: string }).code, 'UNEXPECTED_FIELDS');
        }

        // Mismatched contact method
        const badContact1 = await fetch(`${baseUrl}/api/portal/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...baseValid,
            contactRequested: true,
            preferredContactMethod: 'No Contact Needed',
          }),
        });
        assert.equal(badContact1.status, 400);

        const badContact2 = await fetch(`${baseUrl}/api/portal/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...baseValid,
            contactRequested: false,
            preferredContactMethod: 'Phone Call',
          }),
        });
        assert.equal(badContact2.status, 400);

        // Invalid field types
        const badType = await fetch(`${baseUrl}/api/portal/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...baseValid,
            concernsForDoctor: 12345,
          }),
        });
        assert.equal(badType.status, 400);

        // Oversized text (>1000 concerns, >500 notes)
        const tooLongConcerns = await fetch(`${baseUrl}/api/portal/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...baseValid,
            concernsForDoctor: 'x'.repeat(1001),
          }),
        });
        assert.equal(tooLongConcerns.status, 400);
        assert.equal(((await tooLongConcerns.json()) as { code: string }).code, 'TEXT_TOO_LONG');

        const tooLongNotes = await fetch(`${baseUrl}/api/portal/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...baseValid,
            additionalNotes: 'y'.repeat(501),
          }),
        });
        assert.equal(tooLongNotes.status, 400);
        assert.equal(((await tooLongNotes.json()) as { code: string }).code, 'TEXT_TOO_LONG');

        // None of these malformed payloads ever hit Firestore REST
        assert.equal(calls.length, 0);
      }
    );
  });

  it('handles Firestore REST timeouts, 503 unavailability, and non-JSON responses without leaking secrets', async () => {
    const rawToken = generatePortalToken();

    await withTestServer(
      {
        fetchHandler: () => ({ status: 503, body: '__RAW_INVALID_JSON__' }),
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/portal/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: rawToken }),
        });
        assert.equal(res.status, 503);
        const text = await res.text();
        assert.equal(text.includes('test-web-api-key-secret'), false);
        assert.equal(text.includes('<html>'), false);
      }
    );

    const timeoutToken = generatePortalToken();
    const timeoutClient = new HttpFirestoreRestClient({
      projectId: 'test-project',
      databaseId: 'test-db',
      apiKey: 'test-web-api-key-secret',
      fetchImpl: async () => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      },
    });
    const timeoutApp = createPortalApp({ restClient: timeoutClient });
    const timeoutServer = http.createServer(timeoutApp);
    await new Promise<void>((resolve) => timeoutServer.listen(0, '127.0.0.1', resolve));
    const addr = timeoutServer.address();
    assert.ok(addr && typeof addr === 'object');
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/portal/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: timeoutToken }),
      });
      assert.equal(res.status, 504);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, 'FIRESTORE_UNAVAILABLE');
    } finally {
      await new Promise<void>((resolve, reject) =>
        timeoutServer.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('enforces per-route rate limiting with HTTP 429 and Retry-After headers', async () => {
    const rawToken = generatePortalToken();
    const tokenHash = hashPortalToken(rawToken);

    await withTestServer(
      {
        fetchHandler: ({ url, method }) => {
          if (method === 'GET' && url.endsWith(`/portalPublicInvites/${tokenHash}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`portalPublicInvites/${tokenHash}`, {
                tokenHash,
                clinicId: 'clinic-alpha',
                clinicName: 'Metro Diabetes Clinic',
                appointmentDate: '2026-12-28',
                doctorName: 'Dr. Elena Rostova',
                status: 'Created',
                expiresAt: asFirestoreTimestamp('2099-01-01T00:00:00.000Z'),
                questionnaire: [],
              }),
            };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
        limiters: {
          publicSessionIpLimiter: new SlidingWindowRateLimiter({
            windowMs: 60_000,
            maxRequests: 2,
          }),
        },
      },
      async (baseUrl) => {
        for (let i = 0; i < 2; i += 1) {
          const ok = await fetch(`${baseUrl}/api/portal/session`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: rawToken }),
          });
          assert.equal(ok.status, 200);
        }

        const limited = await fetch(`${baseUrl}/api/portal/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: rawToken }),
        });
        assert.equal(limited.status, 429);
        assert.ok(Number(limited.headers.get('retry-after')) >= 1);
        assert.equal(((await limited.json()) as { code: string }).code, 'RATE_LIMIT_EXCEEDED');
      }
    );
  });

  it('clamps patientId to 64 chars in activity writes to satisfy isValidActivity rule', async () => {
    const longPatientId = `PAT-${'X'.repeat(80)}`;
    const futureExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await withTestServer(
      {
        fetchHandler: ({ url, method }) => {
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/members/clinician-uid-1')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/members/clinician-uid-1', {
                uid: 'clinician-uid-1',
                clinicId: 'clinic-alpha',
                displayName: 'Dr. Elena Rostova',
                role: 'clinician',
                status: 'active',
              }),
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha', {
                clinicId: 'clinic-alpha',
                clinicName: 'Metro Diabetes Clinic',
                questionnaire: [],
              }),
            };
          }
          if (method === 'GET' && url.endsWith(`/clinics/clinic-alpha/patients/${longPatientId}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/clinic-alpha/patients/${longPatientId}`, {
                id: longPatientId,
                clinicId: 'clinic-alpha',
                name: 'Fictional Long ID Patient',
                assignedDoctorName: 'Dr. Elena Rostova',
              }),
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/appointments/APT-LONG-1')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/appointments/APT-LONG-1', {
                id: 'APT-LONG-1',
                clinicId: 'clinic-alpha',
                patientId: longPatientId,
                doctorName: 'Dr. Elena Rostova',
                date: '2026-12-28',
                time: '09:00',
              }),
            };
          }
          if (method === 'POST' && url.endsWith('/documents:commit')) {
            return { status: 200, body: { writeResults: [{}, {}, {}] } };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/api/portal/invitations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-alpha',
            patientId: longPatientId,
            appointmentId: 'APT-LONG-1',
            expiresAt: futureExpiry,
          }),
        });
        assert.equal(res.status, 201);

        const commitCall = calls.find((c) => c.url.endsWith('/documents:commit'));
        assert.ok(commitCall);
        const writes = (
          commitCall.body as {
            writes: Array<{
              update: { fields: { patientId?: { stringValue: string } } };
            }>;
          }
        ).writes;
        const activityPatientId = writes[2].update.fields.patientId?.stringValue ?? '';
        assert.equal(activityPatientId.length, 64);
      }
    );
  });

  it('maps revocation PERMISSION_DENIED to 409 ALREADY_SUBMITTED only when a concurrent submission won the race', async () => {
    const raceHash = 'f'.repeat(64);
    let submissionChecks = 0;

    await withTestServer(
      {
        fetchHandler: ({ url, method }) => {
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/members/clinician-uid-1')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/members/clinician-uid-1', {
                uid: 'clinician-uid-1',
                clinicId: 'clinic-alpha',
                displayName: 'Dr. Elena Rostova',
                role: 'clinician',
                status: 'active',
              }),
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/portalInvitations/INV-RACE')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/portalInvitations/INV-RACE', {
                id: 'INV-RACE',
                clinicId: 'clinic-alpha',
                patientId: 'PAT-1',
                status: 'Created',
                tokenHash: raceHash,
              }),
            };
          }
          if (
            method === 'GET' &&
            url.endsWith(`/clinics/clinic-alpha/portalSubmissions/${raceHash}`)
          ) {
            submissionChecks += 1;
            if (submissionChecks === 1) {
              return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
            }
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/clinic-alpha/portalSubmissions/${raceHash}`, {
                importStatus: 'pending',
              }),
            };
          }
          if (method === 'POST' && url.endsWith('/documents:commit')) {
            return {
              status: 403,
              body: { error: { status: 'PERMISSION_DENIED' } },
            };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/portal/invitations/INV-RACE/revoke`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(res.status, 409);
        assert.equal(((await res.json()) as { code: string }).code, 'ALREADY_SUBMITTED');
      }
    );

    // Real authorization denial during commit (with no submission doc) remains 403 FORBIDDEN_CLINIC_ACCESS
    await withTestServer(
      {
        fetchHandler: ({ url, method }) => {
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/members/clinician-uid-1')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/members/clinician-uid-1', {
                uid: 'clinician-uid-1',
                clinicId: 'clinic-alpha',
                displayName: 'Dr. Elena Rostova',
                role: 'clinician',
                status: 'active',
              }),
            };
          }
          if (method === 'GET' && url.endsWith('/clinics/clinic-alpha/portalInvitations/INV-DENIED')) {
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/portalInvitations/INV-DENIED', {
                id: 'INV-DENIED',
                clinicId: 'clinic-alpha',
                patientId: 'PAT-1',
                status: 'Created',
                tokenHash: '9'.repeat(64),
              }),
            };
          }
          if (method === 'GET' && url.includes('/portalSubmissions/')) {
            return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
          }
          if (method === 'POST' && url.endsWith('/documents:commit')) {
            return { status: 403, body: { error: { status: 'PERMISSION_DENIED' } } };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/portal/invitations/INV-DENIED/revoke`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(res.status, 403);
        assert.equal(((await res.json()) as { code: string }).code, 'FORBIDDEN_CLINIC_ACCESS');
      }
    );
  });
});
