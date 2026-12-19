import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createPortalApp, type VerifiedClinicianToken } from '../server.ts';
import {
  FirestoreRestError,
  type DecodedFirestoreDocument,
  type FirestoreRestClient,
} from '../server/firestoreRest.ts';
import { generatePortalToken, hashPortalToken } from '../server/portalService.ts';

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
    throw new Error('Failed to obtain ephemeral server port');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function makeDoc<T extends Record<string, unknown>>(
  docPath: string,
  data: T
): DecodedFirestoreDocument<T> {
  const id = docPath.split('/').pop() ?? docPath;
  return {
    name: `projects/test-project/databases/test-db/documents/${docPath}`,
    id,
    data,
  };
}

function createMockRestClient(
  docs: Record<string, Record<string, unknown> | Error>
): FirestoreRestClient {
  return {
    projectId: 'test-project',
    databaseId: 'test-db',
    async getDocument<T = Record<string, unknown>>(docPath: string) {
      const entry = docs[docPath];
      if (entry instanceof Error) throw entry;
      if (!entry) return null;
      return makeDoc(docPath, entry) as unknown as DecodedFirestoreDocument<T>;
    },
    async runQuery<T = Record<string, unknown>>() {
      return [] as DecodedFirestoreDocument<T>[];
    },
    async commitWrites() {
      return;
    },
  };
}

const VALID_TOKEN = 'valid-firebase-id-token-0123456789';

const verifiedOwnerToken: VerifiedClinicianToken = {
  uid: 'owner-uid',
  email_verified: true,
  email: 'owner@clinic.test',
  name: 'Clinic Owner',
};

const verifiedStaffToken: VerifiedClinicianToken = {
  uid: 'staff-uid',
  email_verified: true,
  email: 'staff@clinic.test',
  name: 'Clinic Staff',
};

describe('Phase 8B: Starter Tier-Compatible Backend Authentication', () => {
  it('1. Allows valid verified clinician tokens for active clinic members', async () => {
    const rest = createMockRestClient({
      'clinics/clinic-a/members/owner-uid': {
        uid: 'owner-uid',
        clinicId: 'clinic-a',
        email: 'owner@clinic.test',
        displayName: 'Clinic Owner',
        role: 'clinician',
        status: 'active',
      },
      'clinics/clinic-a': {
        clinicId: 'clinic-a',
        clinicName: 'Clinic A',
        ownerUid: 'owner-uid',
      },
    });

    const app = createPortalApp({
      restClient: rest,
      verifyIdToken: async (token) => {
        if (token === VALID_TOKEN) return verifiedOwnerToken;
        throw Object.assign(new Error('invalid'), { code: 'auth/invalid-id-token' });
      },
    });

    await withServer(app, async (baseUrl) => {
      const teamRes = await fetch(`${baseUrl}/api/team/overview?clinicId=clinic-a`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` },
      });
      assert.equal(teamRes.status, 200);
      const teamBody = (await teamRes.json()) as { isClinicOwner?: boolean };
      assert.equal(teamBody.isClinicOwner, true);

      const logsRes = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-a`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` },
      });
      assert.equal(logsRes.status, 200);
    });
  });

  it('2. Rejects missing, malformed, and invalid tokens with HTTP 401 UNAUTHENTICATED', async () => {
    const app = createPortalApp({
      restClient: createMockRestClient({}),
      verifyIdToken: async (token) => {
        if (token === 'arg-err-token') {
          throw Object.assign(new Error('Decoding Firebase ID token failed.'), {
            code: 'auth/argument-error',
          });
        }
        if (token === 'no-uid-token') {
          return { uid: '' } as VerifiedClinicianToken;
        }
        throw Object.assign(new Error('Invalid ID token.'), {
          code: 'auth/invalid-id-token',
        });
      },
    });

    await withServer(app, async (baseUrl) => {
      for (const headers of [
        {},
        { Authorization: 'Basic abc123' },
        { Authorization: 'Bearer   ' },
        { Authorization: 'Bearer arg-err-token' },
        { Authorization: 'Bearer invalid-token' },
        { Authorization: 'Bearer no-uid-token' },
      ] as Record<string, string>[]) {
        const res = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-a`, {
          headers,
        });
        assert.equal(res.status, 401);
        const body = (await res.json()) as { code?: string; error?: string };
        assert.equal(body.code, 'UNAUTHENTICATED');
        assert.doesNotMatch(JSON.stringify(body), /arg-err-token|invalid-token|no-uid-token|abc123/);
      }
    });
  });

  it('3. Rejects expired tokens with HTTP 401 UNAUTHENTICATED and expiry message', async () => {
    const app = createPortalApp({
      restClient: createMockRestClient({}),
      verifyIdToken: async () => {
        throw Object.assign(new Error('Firebase ID token has expired.'), {
          code: 'auth/id-token-expired',
        });
      },
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/portal/submissions/pending?clinicId=clinic-a`, {
        headers: { Authorization: `Bearer expired-sample-token-xyz` },
      });
      assert.equal(res.status, 401);
      const body = (await res.json()) as { code?: string; error?: string };
      assert.equal(body.code, 'UNAUTHENTICATED');
      assert.match(body.error ?? '', /expired/i);
      assert.doesNotMatch(JSON.stringify(body), /expired-sample-token-xyz/);
    });
  });

  it('4. Rejects valid tokens with unverified email with HTTP 403 EMAIL_NOT_VERIFIED', async () => {
    const app = createPortalApp({
      restClient: createMockRestClient({}),
      verifyIdToken: async () => ({
        uid: 'unverified-uid',
        email_verified: false,
        email: 'unverified@clinic.test',
      }),
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/team/overview?clinicId=clinic-a`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` },
      });
      assert.equal(res.status, 403);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'EMAIL_NOT_VERIFIED');
    });
  });

  it('5. Rejects inactive, revoked, archived, and removed clinic memberships with HTTP 403', async () => {
    const statuses: Array<Record<string, unknown> | null> = [
      { uid: 'staff-uid', clinicId: 'clinic-a', role: 'staff', status: 'inactive' },
      { uid: 'staff-uid', clinicId: 'clinic-a', role: 'staff', status: 'revoked' },
      { uid: 'staff-uid', clinicId: 'clinic-a', role: 'staff', status: 'archived' },
      null,
    ];

    for (const memberDoc of statuses) {
      const docs: Record<string, Record<string, unknown>> = {};
      if (memberDoc) {
        docs['clinics/clinic-a/members/staff-uid'] = memberDoc;
      }
      const app = createPortalApp({
        restClient: createMockRestClient(docs),
        verifyIdToken: async () => verifiedStaffToken,
      });

      await withServer(app, async (baseUrl) => {
        const portalRes = await fetch(
          `${baseUrl}/api/portal/submissions/pending?clinicId=clinic-a`,
          { headers: { Authorization: `Bearer ${VALID_TOKEN}` } }
        );
        assert.equal(portalRes.status, 403);

        const teamRes = await fetch(`${baseUrl}/api/team/overview?clinicId=clinic-a`, {
          headers: { Authorization: `Bearer ${VALID_TOKEN}` },
        });
        assert.equal(teamRes.status, 403);

        const logsRes = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-a`, {
          headers: { Authorization: `Bearer ${VALID_TOKEN}` },
        });
        assert.equal(logsRes.status, 403);
      });
    }
  });

  it('6. Blocks cross-clinic access and mismatched member clinicId with HTTP 403', async () => {
    const rest = createMockRestClient({
      'clinics/clinic-a/members/staff-uid': {
        uid: 'staff-uid',
        clinicId: 'clinic-a',
        role: 'staff',
        status: 'active',
      },
      // Simulate corrupted/cross-clinic member document stored under clinic-b path
      'clinics/clinic-b/members/staff-uid': {
        uid: 'staff-uid',
        clinicId: 'clinic-a',
        role: 'staff',
        status: 'active',
      },
    });

    const app = createPortalApp({
      restClient: rest,
      verifyIdToken: async () => verifiedStaffToken,
    });

    await withServer(app, async (baseUrl) => {
      // Accessing clinic-c where user has no membership doc
      const noDocRes = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-c`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` },
      });
      assert.equal(noDocRes.status, 403);

      // Accessing clinic-b where memberDoc.clinicId mismatches path clinicId
      const mismatchRes = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-b`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` },
      });
      assert.equal(mismatchRes.status, 403);

      const mismatchPortalRes = await fetch(
        `${baseUrl}/api/portal/submissions/pending?clinicId=clinic-b`,
        { headers: { Authorization: `Bearer ${VALID_TOKEN}` } }
      );
      assert.equal(mismatchPortalRes.status, 403);
    });
  });

  it('7. Enforces clinic owner vs. staff role authorization', async () => {
    const rest = createMockRestClient({
      'clinics/clinic-a/members/staff-uid': {
        uid: 'staff-uid',
        clinicId: 'clinic-a',
        email: 'staff@clinic.test',
        displayName: 'Clinic Staff',
        role: 'staff',
        status: 'active',
      },
      'clinics/clinic-a': {
        clinicId: 'clinic-a',
        clinicName: 'Clinic A',
        ownerUid: 'owner-uid',
      },
    });

    const app = createPortalApp({
      restClient: rest,
      verifyIdToken: async () => verifiedStaffToken,
    });

    await withServer(app, async (baseUrl) => {
      // Active staff can view team overview (non-owner flag false)
      const overviewRes = await fetch(`${baseUrl}/api/team/overview?clinicId=clinic-a`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` },
      });
      assert.equal(overviewRes.status, 200);
      const overviewBody = (await overviewRes.json()) as { isClinicOwner?: boolean };
      assert.equal(overviewBody.isClinicOwner, false);

      // Staff cannot create staff invitations (owner-only)
      const inviteRes = await fetch(`${baseUrl}/api/team/invitations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${VALID_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          clinicId: 'clinic-a',
          invitedEmail: 'new@clinic.test',
          role: 'staff',
          expiresAt: new Date(Date.now() + 86_400_000 * 3).toISOString(),
        }),
      });
      assert.equal(inviteRes.status, 403);
      const inviteBody = (await inviteRes.json()) as { code?: string };
      assert.equal(inviteBody.code, 'OWNER_ONLY');

      // Staff cannot revoke another team member (owner-only)
      const revokeRes = await fetch(`${baseUrl}/api/team/members/other-uid/revoke`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${VALID_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ clinicId: 'clinic-a' }),
      });
      assert.equal(revokeRes.status, 403);
      const revokeBody = (await revokeRes.json()) as { code?: string };
      assert.equal(revokeBody.code, 'OWNER_ONLY');
    });
  });

  it('8. Returns safe HTTP 503 for authentication and membership infrastructure failures without leaking secrets', async () => {
    const infraErrors = [
      Object.assign(
        new Error(
          '//console.developers.google.com/apis/api/identitytoolkit.googleapis.com/overview?project=930165755703'
        ),
        { code: 'auth/internal-error' }
      ),
      Object.assign(new Error('Network request failed while fetching certs'), {
        code: 'auth/network-request-failed',
      }),
      new Error('Unexpected upstream crash Bearer super-secret-token'),
    ];

    for (const infraError of infraErrors) {
      const app = createPortalApp({
        restClient: createMockRestClient({}),
        verifyIdToken: async () => {
          throw infraError;
        },
      });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/team/overview?clinicId=clinic-a`, {
          headers: { Authorization: `Bearer ${VALID_TOKEN}` },
        });
        assert.equal(res.status, 503);
        const body = (await res.json()) as { code?: string; error?: string };
        assert.equal(body.code, 'AUTH_SERVICE_UNAVAILABLE');
        assert.doesNotMatch(
          JSON.stringify(body),
          /930165755703|identitytoolkit|super-secret-token|valid-firebase-id-token|stack/i
        );
      });
    }

    // Firestore UNAVAILABLE during reminder membership check should return 503 (not 500 or 401)
    const restUnavailable = createMockRestClient({
      'clinics/clinic-a/members/owner-uid': new FirestoreRestError(
        503,
        'UNAVAILABLE',
        'Firestore temporarily unavailable'
      ),
    });
    const appRestDown = createPortalApp({
      restClient: restUnavailable,
      verifyIdToken: async () => verifiedOwnerToken,
    });
    await withServer(appRestDown, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/reminders/logs?clinicId=clinic-a`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` },
      });
      assert.equal(res.status, 503);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'SERVICE_UNAVAILABLE');
    });
  });

  it('9. Routes all 18 protected endpoints through requireVerifiedClinician without checkRevoked=true', () => {
    const serverSource = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
    assert.match(serverSource, /adminAuth\.verifyIdToken\(\s*token\s*\)/);
    assert.doesNotMatch(serverSource, /adminAuth\.verifyIdToken\(\s*token\s*,\s*true\s*\)/);

    const calls = serverSource.match(/await requireVerifiedClinician\(/g) ?? [];
    assert.equal(calls.length, 18);

    // Ensure no direct route calls authenticateClinician outside requireVerifiedClinician
    const rawAuthCalls = serverSource.match(/await authenticateClinician\(/g) ?? [];
    assert.equal(rawAuthCalls.length, 1);
  });

  it('10. Preserves unauthenticated public patient portal token-hash authentication flow', async () => {
    const rawToken = generatePortalToken();
    const tokenHash = hashPortalToken(rawToken);
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();

    const rest = createMockRestClient({
      [`portalPublicInvites/${tokenHash}`]: {
        tokenHash,
        clinicId: 'clinic-a',
        clinicName: 'Clinic A',
        appointmentDate: '2026-12-28',
        doctorName: 'Clinic Clinician',
        questionnaire: [
          {
            id: 'PQ-01',
            prompt: 'How have you been feeling since your last appointment?',
            fieldKey: 'feeling',
            required: true,
          },
        ],
        status: 'Created',
        expiresAt: futureIso,
      },
    });

    const app = createPortalApp({
      restClient: rest,
      verifyIdToken: async () => {
        throw Object.assign(new Error('Should not be called for public portal'), {
          code: 'auth/internal-error',
        });
      },
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/portal/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: rawToken }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { clinicName?: string };
      assert.equal(body.clinicName, 'Clinic A');
    });
  });
});
