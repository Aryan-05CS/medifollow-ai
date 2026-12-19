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
  asFirestoreTimestamp,
  encodeFirestoreFields,
  HttpFirestoreRestClient,
} from '../server/firestoreRest.ts';
import { generatePortalToken, hashPortalToken } from '../server/portalService.ts';
import { SlidingWindowRateLimiter } from '../server/rateLimit.ts';

/**
 * Phase 5A Backend Clinician Import & Dismissal Tests.
 * Note: These tests exercise Express routes and server/portalService.ts against a mocked
 * Firestore v1 REST HTTP transport (not a live Firestore Emulator instance).
 */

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
  updateTime = '2026-12-16T09:00:00.000Z'
) {
  return {
    name: `projects/test-project/databases/test-db/documents/${docPath}`,
    fields: encodeFirestoreFields(fields),
    createTime: '2026-12-16T08:00:00.000Z',
    updateTime,
  };
}

function buildBaselineRecords(tokenHash: string) {
  const clinicId = 'clinic-alpha';
  const uid = 'clinician-uid-1';
  const invitationId = 'INV-1234567890abcdef';
  const patientId = 'PAT-101';
  const appointmentId = 'APT-202';

  const memberDoc = makeFirestoreDoc(`clinics/${clinicId}/members/${uid}`, {
    uid,
    clinicId,
    displayName: 'Dr. Jordan Patel',
    role: 'doctor',
    status: 'active',
  });

  const submissionDoc = makeFirestoreDoc(
    `clinics/${clinicId}/portalSubmissions/${tokenHash}`,
    {
      tokenHash,
      clinicId,
      feeling: 'Minor concerns',
      concernsForDoctor: '  Mild afternoon dizziness after medication  ',
      completedCareTasks: 'Partially completed',
      contactRequested: true,
      preferredContactMethod: 'Phone Call',
      additionalNotes: '  Prefer afternoon call after 2pm  ',
      importStatus: 'pending',
      submittedAt: asFirestoreTimestamp('2026-12-16T08:45:00.000Z'),
      createdAt: asFirestoreTimestamp('2026-12-16T08:45:00.000Z'),
    },
    '2026-12-16T08:45:00.000Z'
  );

  const invitationDoc = makeFirestoreDoc(
    `clinics/${clinicId}/portalInvitations/${invitationId}`,
    {
      id: invitationId,
      clinicId,
      clinicName: 'MediFollow Cardiology',
      patientId,
      patientName: 'Maya Lin',
      appointmentId,
      appointmentDate: '2026-12-20',
      appointmentTime: '10:30',
      doctorName: 'Dr. Elena Rostova',
      tokenHash,
      status: 'Created',
      expiresAt: asFirestoreTimestamp('2026-12-25T23:59:59.000Z'),
      createdAtLabel: '2026-12-16 08:00 UTC',
      createdByUid: uid,
      createdByName: 'Dr. Jordan Patel',
      questionnaire: [],
    },
    '2026-12-16T08:00:00.000Z'
  );

  const patientDoc = makeFirestoreDoc(`clinics/${clinicId}/patients/${patientId}`, {
    id: patientId,
    clinicId,
    name: 'Maya Lin',
    lastAppointment: '2026-11-18',
    assignedDoctorName: 'Dr. Elena Rostova',
  });

  const appointmentDoc = makeFirestoreDoc(`clinics/${clinicId}/appointments/${appointmentId}`, {
    id: appointmentId,
    clinicId,
    patientId,
    date: '2026-12-20',
    doctorName: 'Dr. Elena Rostova',
    status: 'Scheduled',
  });

  return {
    clinicId,
    uid,
    invitationId,
    patientId,
    appointmentId,
    memberDoc,
    submissionDoc,
    invitationDoc,
    patientDoc,
    appointmentDoc,
  };
}

describe('Phase 5A Backend: Clinician Submission Import & Dismissal', () => {
  it('1. Rejects missing Bearer token on both /import and /dismiss with 401 and zero Firestore calls', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    await withTestServer(
      { fetchHandler: () => ({ status: 500, body: {} }) },
      async (baseUrl, calls) => {
        const resImport = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(resImport.status, 401);

        const resDismiss = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/dismiss`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(resDismiss.status, 401);
        assert.equal(calls.length, 0);
      }
    );
  });

  it('2. Rejects invalid or expired Firebase ID tokens on both routes with 401', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    await withTestServer(
      { fetchHandler: () => ({ status: 500, body: {} }) },
      async (baseUrl, calls) => {
        const resImport = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer invalid-expired-token',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(resImport.status, 401);

        const resDismiss = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/dismiss`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer invalid-expired-token',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(resDismiss.status, 401);
        assert.equal(calls.length, 0);
      }
    );
  });

  it('3. Rejects unverified clinician email with 403 EMAIL_NOT_VERIFIED on both routes', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    await withTestServer(
      { fetchHandler: () => ({ status: 500, body: {} }) },
      async (baseUrl, calls) => {
        for (const action of ['import', 'dismiss']) {
          const res = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/${action}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer unverified-clinician-token-123456',
            },
            body: JSON.stringify({ clinicId: 'clinic-alpha' }),
          });
          assert.equal(res.status, 403);
          const body = (await res.json()) as { code: string };
          assert.equal(body.code, 'EMAIL_NOT_VERIFIED');
        }
        assert.equal(calls.length, 0);
      }
    );
  });

  it('4. Rejects unexpected body fields, non-object bodies, invalid tokenHash, and invalid clinicId with 400', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    await withTestServer(
      { fetchHandler: () => ({ status: 500, body: {} }) },
      async (baseUrl, calls) => {
        const resExtraImport = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-alpha',
            patientId: 'PAT-SPOOFED',
            feeling: 'Feeling well',
          }),
        });
        assert.equal(resExtraImport.status, 400);
        assert.equal(((await resExtraImport.json()) as { code: string }).code, 'UNEXPECTED_FIELDS');

        const resExtraDismiss = await fetch(
          `${baseUrl}/api/portal/submissions/${tokenHash}/dismiss`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer valid-clinician-token-1234567890',
            },
            body: JSON.stringify({
              clinicId: 'clinic-alpha',
              importedByUid: 'spoofed-uid',
            }),
          }
        );
        assert.equal(resExtraDismiss.status, 400);
        assert.equal(((await resExtraDismiss.json()) as { code: string }).code, 'UNEXPECTED_FIELDS');

        const resArrayBody = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify(['clinic-alpha']),
        });
        assert.equal(resArrayBody.status, 400);
        assert.equal(((await resArrayBody.json()) as { code: string }).code, 'INVALID_PAYLOAD');

        const resBadHash = await fetch(`${baseUrl}/api/portal/submissions/not-a-sha256/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(resBadHash.status, 400);
        assert.equal(((await resBadHash.json()) as { code: string }).code, 'INVALID_TOKEN_HASH');

        const resBadClinic = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/dismiss`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'x' }),
        });
        assert.equal(resBadClinic.status, 400);
        assert.equal(((await resBadClinic.json()) as { code: string }).code, 'INVALID_CLINIC_ID');
        assert.equal(calls.length, 0);
      }
    );
  });

  it('5. Rejects non-member and inactive clinic members with 403', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    let mode: 'missing' | 'inactive' = 'missing';

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.includes('/members/clinician-uid-1')) {
            if (mode === 'missing') {
              return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
            }
            return {
              status: 200,
              body: makeFirestoreDoc('clinics/clinic-alpha/members/clinician-uid-1', {
                uid: 'clinician-uid-1',
                clinicId: 'clinic-alpha',
                status: 'revoked',
              }),
            };
          }
          return { status: 500, body: {} };
        },
      },
      async (baseUrl) => {
        const resNonMember = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(resNonMember.status, 403);
        assert.equal(((await resNonMember.json()) as { code: string }).code, 'FORBIDDEN_CLINIC_ACCESS');

        mode = 'inactive';
        const resInactive = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/dismiss`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(resInactive.status, 403);
        assert.equal(((await resInactive.json()) as { code: string }).code, 'INACTIVE_MEMBERSHIP');
      }
    );
  });

  it('6. Enforces cross-clinic isolation when submission, invitation, patient, or appointment clinicId mismatches', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const base = buildBaselineRecords(tokenHash);
    let mismatchTarget: 'submission' | 'invitation' | 'patient' | 'appointment' = 'submission';

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.endsWith(`/members/${base.uid}`)) {
            return { status: 200, body: base.memberDoc };
          }
          if (call.url.endsWith(`/portalSubmissions/${tokenHash}`)) {
            if (mismatchTarget === 'submission') {
              return {
                status: 200,
                body: makeFirestoreDoc(`clinics/${base.clinicId}/portalSubmissions/${tokenHash}`, {
                  ...base.submissionDoc,
                  tokenHash,
                  clinicId: 'clinic-beta',
                  feeling: 'Feeling well',
                  concernsForDoctor: '',
                  completedCareTasks: 'Yes, all tasks',
                  contactRequested: false,
                  preferredContactMethod: 'No Contact Needed',
                  additionalNotes: '',
                  importStatus: 'pending',
                }),
              };
            }
            return { status: 200, body: base.submissionDoc };
          }
          if (call.url.endsWith(':runQuery')) {
            if (mismatchTarget === 'invitation') {
              return {
                status: 200,
                body: [
                  {
                    document: makeFirestoreDoc(
                      `clinics/${base.clinicId}/portalInvitations/${base.invitationId}`,
                      {
                        id: base.invitationId,
                        clinicId: 'clinic-beta',
                        tokenHash,
                        status: 'Created',
                        patientId: base.patientId,
                        appointmentId: base.appointmentId,
                      }
                    ),
                  },
                ],
              };
            }
            return { status: 200, body: [{ document: base.invitationDoc }] };
          }
          if (call.url.endsWith(`/patients/${base.patientId}`)) {
            if (mismatchTarget === 'patient') {
              return {
                status: 200,
                body: makeFirestoreDoc(`clinics/${base.clinicId}/patients/${base.patientId}`, {
                  id: base.patientId,
                  clinicId: 'clinic-beta',
                  name: 'Wrong Clinic Patient',
                }),
              };
            }
            return { status: 200, body: base.patientDoc };
          }
          if (call.url.endsWith(`/appointments/${base.appointmentId}`)) {
            if (mismatchTarget === 'appointment') {
              return {
                status: 200,
                body: makeFirestoreDoc(
                  `clinics/${base.clinicId}/appointments/${base.appointmentId}`,
                  {
                    id: base.appointmentId,
                    clinicId: 'clinic-beta',
                    patientId: base.patientId,
                    date: '2026-12-20',
                    doctorName: 'Dr. Other',
                  }
                ),
              };
            }
            return { status: 200, body: base.appointmentDoc };
          }
          return { status: 500, body: {} };
        },
      },
      async (baseUrl, calls) => {
        for (const target of ['submission', 'invitation', 'patient', 'appointment'] as const) {
          mismatchTarget = target;
          const res = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer valid-clinician-token-1234567890',
            },
            body: JSON.stringify({ clinicId: base.clinicId }),
          });
          assert.equal(res.status, 403, `Expected 403 for ${target} clinic mismatch`);
          assert.equal(((await res.json()) as { code: string }).code, 'CROSS_CLINIC_DENIED');
        }
        assert.equal(calls.some((c) => c.url.endsWith(':commit')), false);
      }
    );
  });

  it('7. Returns 404 when submission, matching invitation, patient, or appointment is missing', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const base = buildBaselineRecords(tokenHash);
    let missingTarget: 'submission' | 'invitation' | 'patient' | 'appointment' = 'submission';

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.endsWith(`/members/${base.uid}`)) {
            return { status: 200, body: base.memberDoc };
          }
          if (call.url.endsWith(`/portalSubmissions/${tokenHash}`)) {
            return missingTarget === 'submission'
              ? { status: 404, body: { error: { status: 'NOT_FOUND' } } }
              : { status: 200, body: base.submissionDoc };
          }
          if (call.url.endsWith(':runQuery')) {
            return missingTarget === 'invitation'
              ? { status: 200, body: [{ readTime: '2026-12-16T09:00:00Z' }] }
              : { status: 200, body: [{ document: base.invitationDoc }] };
          }
          if (call.url.endsWith(`/patients/${base.patientId}`)) {
            return missingTarget === 'patient'
              ? { status: 404, body: { error: { status: 'NOT_FOUND' } } }
              : { status: 200, body: base.patientDoc };
          }
          if (call.url.endsWith(`/appointments/${base.appointmentId}`)) {
            return missingTarget === 'appointment'
              ? { status: 404, body: { error: { status: 'NOT_FOUND' } } }
              : { status: 200, body: base.appointmentDoc };
          }
          return { status: 500, body: {} };
        },
      },
      async (baseUrl) => {
        const expectedCodes: Record<typeof missingTarget, string> = {
          submission: 'SUBMISSION_NOT_FOUND',
          invitation: 'INVITATION_NOT_FOUND',
          patient: 'PATIENT_NOT_FOUND',
          appointment: 'APPOINTMENT_NOT_FOUND',
        };
        for (const target of ['submission', 'invitation', 'patient', 'appointment'] as const) {
          missingTarget = target;
          const res = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer valid-clinician-token-1234567890',
            },
            body: JSON.stringify({ clinicId: base.clinicId }),
          });
          assert.equal(res.status, 404);
          assert.equal(((await res.json()) as { code: string }).code, expectedCodes[target]);
        }
      }
    );
  });

  it('8. Rejects appointment-patient mismatch with 403 APPOINTMENT_PATIENT_MISMATCH before commit', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const base = buildBaselineRecords(tokenHash);

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.endsWith(`/members/${base.uid}`)) return { status: 200, body: base.memberDoc };
          if (call.url.endsWith(`/portalSubmissions/${tokenHash}`))
            return { status: 200, body: base.submissionDoc };
          if (call.url.endsWith(':runQuery'))
            return { status: 200, body: [{ document: base.invitationDoc }] };
          if (call.url.endsWith(`/patients/${base.patientId}`))
            return { status: 200, body: base.patientDoc };
          if (call.url.endsWith(`/appointments/${base.appointmentId}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(
                `clinics/${base.clinicId}/appointments/${base.appointmentId}`,
                {
                  id: base.appointmentId,
                  clinicId: base.clinicId,
                  patientId: 'PAT-DIFFERENT-999',
                  date: '2026-12-20',
                  doctorName: 'Dr. Elena Rostova',
                }
              ),
            };
          }
          return { status: 500, body: {} };
        },
      },
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: base.clinicId }),
        });
        assert.equal(res.status, 403);
        assert.equal(
          ((await res.json()) as { code: string }).code,
          'APPOINTMENT_PATIENT_MISMATCH'
        );
        assert.equal(calls.some((c) => c.url.endsWith(':commit')), false);
      }
    );
  });

  it('9. Rejects import when linked invitation is Revoked or already Submitted with 409', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const base = buildBaselineRecords(tokenHash);
    let invStatus: 'Revoked' | 'Submitted' = 'Revoked';

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.endsWith(`/members/${base.uid}`)) return { status: 200, body: base.memberDoc };
          if (call.url.endsWith(`/portalSubmissions/${tokenHash}`))
            return { status: 200, body: base.submissionDoc };
          if (call.url.endsWith(':runQuery')) {
            return {
              status: 200,
              body: [
                {
                  document: makeFirestoreDoc(
                    `clinics/${base.clinicId}/portalInvitations/${base.invitationId}`,
                    {
                      id: base.invitationId,
                      clinicId: base.clinicId,
                      patientId: base.patientId,
                      appointmentId: base.appointmentId,
                      tokenHash,
                      status: invStatus,
                    }
                  ),
                },
              ],
            };
          }
          return { status: 500, body: {} };
        },
      },
      async (baseUrl) => {
        const resRevoked = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: base.clinicId }),
        });
        assert.equal(resRevoked.status, 409);
        assert.equal(((await resRevoked.json()) as { code: string }).code, 'INVITATION_REVOKED');

        invStatus = 'Submitted';
        const resSubmitted = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: base.clinicId }),
        });
        assert.equal(resSubmitted.status, 409);
        assert.equal(((await resSubmitted.json()) as { code: string }).code, 'ALREADY_IMPORTED');
      }
    );
  });

  it('10. Performs atomic 4-document import with clinician Bearer token and exact unmodified patient answers', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const base = buildBaselineRecords(tokenHash);

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.endsWith(`/members/${base.uid}`)) return { status: 200, body: base.memberDoc };
          if (call.url.endsWith(`/portalSubmissions/${tokenHash}`))
            return { status: 200, body: base.submissionDoc };
          if (call.url.endsWith(':runQuery'))
            return { status: 200, body: [{ document: base.invitationDoc }] };
          if (call.url.endsWith(`/patients/${base.patientId}`))
            return { status: 200, body: base.patientDoc };
          if (call.url.endsWith(`/appointments/${base.appointmentId}`))
            return { status: 200, body: base.appointmentDoc };
          if (call.url.endsWith(':commit')) return { status: 200, body: { writeResults: [] } };
          return { status: 500, body: {} };
        },
      },
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: base.clinicId }),
        });
        assert.equal(res.status, 200);
        const json = (await res.json()) as {
          tokenHash: string;
          clinicId: string;
          importStatus: string;
          checkInId: string;
          invitationId: string;
          patientId: string;
          appointmentId: string;
          importedAt: string;
        };

        assert.equal(json.tokenHash, tokenHash);
        assert.equal(json.clinicId, base.clinicId);
        assert.equal(json.importStatus, 'imported');
        assert.match(json.checkInId, /^CHK-[a-f0-9]{16}$/);
        assert.equal(json.invitationId, base.invitationId);
        assert.equal(json.patientId, base.patientId);
        assert.equal(json.appointmentId, base.appointmentId);

        // Must never GET portalPublicInvites/{tokenHash} once submission exists (blocked by security rules)
        assert.equal(
          calls.some((c) => c.method === 'GET' && c.url.includes('portalPublicInvites')),
          false
        );

        const commitCall = calls.find((c) => c.url.endsWith(':commit'));
        assert.ok(commitCall);
        assert.equal(
          commitCall.headers.authorization,
          'Bearer valid-clinician-token-1234567890'
        );

        const commitBody = commitCall.body as {
          writes: Array<{
            update: { name: string; fields: Record<string, { stringValue?: string; booleanValue?: boolean; mapValue?: { fields?: Record<string, unknown> } }> };
            updateMask?: { fieldPaths: string[] };
            updateTransforms?: Array<{ fieldPath: string; setToServerValue: string }>;
            currentDocument?: { exists?: boolean; updateTime?: string };
          }>;
        };
        assert.equal(commitBody.writes.length, 6);

        const [chkWrite, invWrite, pubWrite, subWrite, patientWrite, activityWrite] = commitBody.writes;
        assert.ok(chkWrite.update.name.endsWith(`/clinics/${base.clinicId}/checkIns/${json.checkInId}`));
        assert.deepEqual(chkWrite.currentDocument, { exists: false });
        assert.equal(chkWrite.update.fields.source.stringValue, 'patient-portal');
        assert.equal(chkWrite.update.fields.invitationId.stringValue, base.invitationId);
        assert.equal(chkWrite.update.fields.appointmentId.stringValue, base.appointmentId);
        assert.equal(chkWrite.update.fields.patientId.stringValue, base.patientId);
        assert.equal(chkWrite.update.fields.patientName.stringValue, 'Maya Lin');
        assert.equal(chkWrite.update.fields.doctorName.stringValue, 'Dr. Elena Rostova');
        assert.equal(chkWrite.update.fields.appointmentDate.stringValue, '2026-12-20');
        assert.equal(chkWrite.update.fields.lastScheduledVisit.stringValue, '2026-11-18');
        assert.equal(chkWrite.update.fields.submittedAt.stringValue, '2026-12-16 08:45 UTC');
        assert.equal(chkWrite.update.fields.reviewStatus.stringValue, 'Awaiting Clinic Review');
        assert.equal(chkWrite.update.fields.createdByUid.stringValue, base.uid);
        assert.deepEqual(chkWrite.update.fields.customAnswers, { mapValue: { fields: {} } });
        // Patient answers preserved verbatim without trimming/alteration
        assert.equal(chkWrite.update.fields.feeling.stringValue, 'Minor concerns');
        assert.equal(
          chkWrite.update.fields.concernsForDoctor.stringValue,
          '  Mild afternoon dizziness after medication  '
        );
        assert.equal(chkWrite.update.fields.completedCareTasks.stringValue, 'Partially completed');
        assert.equal(chkWrite.update.fields.contactRequested.booleanValue, true);
        assert.equal(chkWrite.update.fields.preferredContactMethod.stringValue, 'Phone Call');
        assert.equal(
          chkWrite.update.fields.additionalNotes.stringValue,
          '  Prefer afternoon call after 2pm  '
        );
        assert.deepEqual(
          chkWrite.updateTransforms?.map((t) => t.fieldPath),
          ['createdAt', 'updatedAt']
        );

        assert.ok(
          invWrite.update.name.endsWith(`/clinics/${base.clinicId}/portalInvitations/${base.invitationId}`)
        );
        assert.equal(invWrite.update.fields.status.stringValue, 'Submitted');
        assert.equal(invWrite.update.fields.submissionId.stringValue, json.checkInId);
        assert.equal(invWrite.update.fields.submittedAtLabel.stringValue, '2026-12-16 08:45 UTC');
        assert.deepEqual(invWrite.updateMask?.fieldPaths, ['status', 'submittedAtLabel', 'submissionId']);
        assert.deepEqual(invWrite.currentDocument, { updateTime: '2026-12-16T08:00:00.000Z' });

        assert.ok(pubWrite.update.name.endsWith(`/portalPublicInvites/${tokenHash}`));
        assert.equal(pubWrite.update.fields.status.stringValue, 'Submitted');
        assert.deepEqual(pubWrite.updateMask?.fieldPaths, ['status']);
        assert.deepEqual(pubWrite.currentDocument, { exists: true });

        assert.ok(subWrite.update.name.endsWith(`/clinics/${base.clinicId}/portalSubmissions/${tokenHash}`));
        assert.equal(subWrite.update.fields.importStatus.stringValue, 'imported');
        assert.equal(subWrite.update.fields.importedByUid.stringValue, base.uid);
        assert.equal(subWrite.update.fields.importedCheckInId.stringValue, json.checkInId);
        assert.deepEqual(subWrite.updateMask?.fieldPaths, [
          'importStatus',
          'importedByUid',
          'importedCheckInId',
        ]);
        assert.deepEqual(
          subWrite.updateTransforms?.map((t) => t.fieldPath),
          ['importedAt']
        );
        assert.deepEqual(subWrite.currentDocument, { updateTime: '2026-12-16T08:45:00.000Z' });

        assert.ok(patientWrite.update.name.endsWith(`/clinics/${base.clinicId}/patients/${base.patientId}`));
        assert.equal(patientWrite.update.fields.status.stringValue, 'Contact Requested');
        assert.equal(patientWrite.update.fields.updatedByUid.stringValue, base.uid);
        assert.deepEqual(patientWrite.updateMask?.fieldPaths, ['status', 'updatedByUid', 'updatedAt']);

        assert.ok(activityWrite.update.name.includes(`/clinics/${base.clinicId}/activities/`));
        assert.equal(activityWrite.update.fields.type.stringValue, 'check-in');
        assert.equal(activityWrite.update.fields.patientId.stringValue, base.patientId);
      }
    );
  });

  it('11. Dismisses a pending submission cleanly without creating checkIns or touching invitations', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const base = buildBaselineRecords(tokenHash);

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.endsWith(`/members/${base.uid}`)) return { status: 200, body: base.memberDoc };
          if (call.url.endsWith(`/portalSubmissions/${tokenHash}`))
            return { status: 200, body: base.submissionDoc };
          if (call.url.endsWith(':commit')) return { status: 200, body: { writeResults: [] } };
          return { status: 500, body: {} };
        },
      },
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/dismiss`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: base.clinicId }),
        });
        assert.equal(res.status, 200);
        const json = (await res.json()) as {
          tokenHash: string;
          clinicId: string;
          importStatus: string;
          importedByUid: string;
        };
        assert.equal(json.tokenHash, tokenHash);
        assert.equal(json.clinicId, base.clinicId);
        assert.equal(json.importStatus, 'dismissed');
        assert.equal(json.importedByUid, base.uid);

        const commitCall = calls.find((c) => c.url.endsWith(':commit'));
        assert.ok(commitCall);
        const commitBody = commitCall.body as {
          writes: Array<{
            update: { name: string; fields: Record<string, { stringValue?: string }> };
            updateMask?: { fieldPaths: string[] };
            updateTransforms?: Array<{ fieldPath: string }>;
            currentDocument?: { updateTime?: string };
          }>;
        };
        assert.equal(commitBody.writes.length, 1);
        const [dismissWrite] = commitBody.writes;
        assert.ok(
          dismissWrite.update.name.endsWith(`/clinics/${base.clinicId}/portalSubmissions/${tokenHash}`)
        );
        assert.equal(dismissWrite.update.fields.importStatus.stringValue, 'dismissed');
        assert.equal(dismissWrite.update.fields.importedByUid.stringValue, base.uid);
        assert.equal('importedCheckInId' in dismissWrite.update.fields, false);
        assert.deepEqual(dismissWrite.updateMask?.fieldPaths, ['importStatus', 'importedByUid']);
        assert.deepEqual(
          dismissWrite.updateTransforms?.map((t) => t.fieldPath),
          ['importedAt']
        );
        assert.deepEqual(dismissWrite.currentDocument, { updateTime: '2026-12-16T08:45:00.000Z' });
      }
    );
  });

  it('12. Rejects importing an already-imported or already-dismissed submission with 409', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const base = buildBaselineRecords(tokenHash);
    let currentStatus: 'imported' | 'dismissed' = 'imported';

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.endsWith(`/members/${base.uid}`)) return { status: 200, body: base.memberDoc };
          if (call.url.endsWith(`/portalSubmissions/${tokenHash}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/${base.clinicId}/portalSubmissions/${tokenHash}`, {
                tokenHash,
                clinicId: base.clinicId,
                feeling: 'Feeling well',
                concernsForDoctor: '',
                completedCareTasks: 'Yes, all tasks',
                contactRequested: false,
                preferredContactMethod: 'No Contact Needed',
                additionalNotes: '',
                importStatus: currentStatus,
              }),
            };
          }
          if (call.url.endsWith(':runQuery')) {
            return { status: 200, body: [{ document: base.invitationDoc }] };
          }
          return { status: 500, body: {} };
        },
      },
      async (baseUrl) => {
        const resImported = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: base.clinicId }),
        });
        assert.equal(resImported.status, 409);
        assert.equal(((await resImported.json()) as { code: string }).code, 'ALREADY_IMPORTED');

        currentStatus = 'dismissed';
        const resDismissed = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: base.clinicId }),
        });
        assert.equal(resDismissed.status, 409);
        assert.equal(((await resDismissed.json()) as { code: string }).code, 'ALREADY_DISMISSED');
      }
    );
  });

  it('13. Rejects dismissing an already-imported or already-dismissed submission with 409', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const base = buildBaselineRecords(tokenHash);
    let currentStatus: 'imported' | 'dismissed' = 'imported';

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.endsWith(`/members/${base.uid}`)) return { status: 200, body: base.memberDoc };
          if (call.url.endsWith(`/portalSubmissions/${tokenHash}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/${base.clinicId}/portalSubmissions/${tokenHash}`, {
                tokenHash,
                clinicId: base.clinicId,
                importStatus: currentStatus,
              }),
            };
          }
          return { status: 500, body: {} };
        },
      },
      async (baseUrl) => {
        const resImported = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/dismiss`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: base.clinicId }),
        });
        assert.equal(resImported.status, 409);
        assert.equal(((await resImported.json()) as { code: string }).code, 'ALREADY_IMPORTED');

        currentStatus = 'dismissed';
        const resDismissed = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/dismiss`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: base.clinicId }),
        });
        assert.equal(resDismissed.status, 409);
        assert.equal(((await resDismissed.json()) as { code: string }).code, 'ALREADY_DISMISSED');
      }
    );
  });

  it('14. Maps concurrency preconditions and race PERMISSION_DENIED to 409 while preserving genuine 403 denials', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const base = buildBaselineRecords(tokenHash);
    let scenario: 'precondition' | 'aborted' | 'race_imported' | 'genuine_denied' = 'precondition';
    let commitAttempted = false;

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.endsWith(`/members/${base.uid}`)) return { status: 200, body: base.memberDoc };
          if (call.url.endsWith(`/portalSubmissions/${tokenHash}`)) {
            if (commitAttempted && scenario === 'race_imported') {
              return {
                status: 200,
                body: makeFirestoreDoc(`clinics/${base.clinicId}/portalSubmissions/${tokenHash}`, {
                  tokenHash,
                  clinicId: base.clinicId,
                  importStatus: 'imported',
                }),
              };
            }
            return { status: 200, body: base.submissionDoc };
          }
          if (call.url.endsWith(':runQuery'))
            return { status: 200, body: [{ document: base.invitationDoc }] };
          if (call.url.endsWith(`/portalInvitations/${base.invitationId}`))
            return { status: 200, body: base.invitationDoc };
          if (call.url.endsWith(`/patients/${base.patientId}`))
            return { status: 200, body: base.patientDoc };
          if (call.url.endsWith(`/appointments/${base.appointmentId}`))
            return { status: 200, body: base.appointmentDoc };
          if (call.url.endsWith(':commit')) {
            commitAttempted = true;
            if (scenario === 'precondition') {
              return { status: 400, body: { error: { status: 'FAILED_PRECONDITION' } } };
            }
            if (scenario === 'aborted') {
              return { status: 409, body: { error: { status: 'ABORTED' } } };
            }
            return { status: 403, body: { error: { status: 'PERMISSION_DENIED' } } };
          }
          return { status: 500, body: {} };
        },
      },
      async (baseUrl) => {
        for (const [mode, expectedStatus, expectedCode] of [
          ['precondition', 409, 'SUBMISSION_STATE_CHANGED'],
          ['aborted', 409, 'SUBMISSION_STATE_CHANGED'],
          ['race_imported', 409, 'ALREADY_IMPORTED'],
          ['genuine_denied', 403, 'FORBIDDEN_CLINIC_ACCESS'],
        ] as const) {
          scenario = mode;
          commitAttempted = false;
          const res = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer valid-clinician-token-1234567890',
            },
            body: JSON.stringify({ clinicId: base.clinicId }),
          });
          assert.equal(res.status, expectedStatus, `Unexpected status for ${mode}`);
          assert.equal(((await res.json()) as { code: string }).code, expectedCode);
        }
      }
    );
  });

  it('15. Rejects stored submissions with corrupted/mismatched answer fields before commit', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const base = buildBaselineRecords(tokenHash);

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.url.endsWith(`/members/${base.uid}`)) return { status: 200, body: base.memberDoc };
          if (call.url.endsWith(`/portalSubmissions/${tokenHash}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/${base.clinicId}/portalSubmissions/${tokenHash}`, {
                tokenHash,
                clinicId: base.clinicId,
                feeling: 'Minor concerns',
                concernsForDoctor: 'Need callback',
                completedCareTasks: 'Yes, all tasks',
                contactRequested: true,
                preferredContactMethod: 'No Contact Needed',
                additionalNotes: '',
                importStatus: 'pending',
              }),
            };
          }
          if (call.url.endsWith(':runQuery'))
            return { status: 200, body: [{ document: base.invitationDoc }] };
          return { status: 500, body: {} };
        },
      },
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: base.clinicId }),
        });
        assert.equal(res.status, 422);
        assert.equal(((await res.json()) as { code: string }).code, 'INVALID_SUBMISSION_DATA');
        assert.equal(calls.some((c) => c.url.endsWith(':commit')), false);
      }
    );
  });

  it('16. Enforces clinicActionLimiter 429 throttling and preserves zero firebase-admin/firestore imports', async () => {
    const tokenHash = hashPortalToken(generatePortalToken());
    const root = process.cwd();
    for (const rel of ['server.ts', 'server/portalService.ts', 'server/firestoreRest.ts']) {
      const content = fs.readFileSync(path.join(root, rel), 'utf8');
      assert.doesNotMatch(content, /firebase-admin\/firestore/);
    }

    await withTestServer(
      {
        fetchHandler: () => ({ status: 404, body: { error: { status: 'NOT_FOUND' } } }),
        limiters: {
          clinicActionLimiter: new SlidingWindowRateLimiter({
            windowMs: 60_000,
            maxRequests: 1,
          }),
        },
      },
      async (baseUrl) => {
        const first = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/dismiss`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(first.status, 403); // non-member from 404 member lookup, consumes 1 request per ip & uid bucket

        const throttled = await fetch(`${baseUrl}/api/portal/submissions/${tokenHash}/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-clinician-token-1234567890',
          },
          body: JSON.stringify({ clinicId: 'clinic-alpha' }),
        });
        assert.equal(throttled.status, 429);
        assert.equal(((await throttled.json()) as { code: string }).code, 'RATE_LIMIT_EXCEEDED');
      }
    );
  });
});
