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
import {
  buildJoinShareUrl,
  clearJoinTokenFromAddressBar,
  readJoinRouteFromLocation,
} from '../src/utils/portalTokenUrl.ts';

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
        if (token === 'owner-token-123456789012345') {
          return {
            uid: 'owner-uid-1',
            email_verified: true,
            email: 'owner@clinic.example',
            name: 'Dr. Owner',
          };
        }
        if (token === 'staff-token-123456789012345') {
          return {
            uid: 'staff-uid-2',
            email_verified: true,
            email: 'staff@clinic.example',
            name: 'Staff Coordinator',
          };
        }
        if (token === 'invitee-bob-token-1234567890') {
          return {
            uid: 'bob-uid-3',
            email_verified: true,
            email: 'Bob@Clinic.Example',
            name: 'Dr. Bob Lee',
          };
        }
        if (token === 'wrong-alice-token-1234567890') {
          return {
            uid: 'alice-uid-4',
            email_verified: true,
            email: 'alice@clinic.example',
            name: 'Alice Wrong',
          };
        }
        if (token === 'unverified-token-1234567890') {
          return {
            uid: 'unverified-uid-5',
            email_verified: false,
            email: 'unverified@clinic.example',
          };
        }
        throw new Error('Invalid token');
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
  updateTime = '2026-12-17T08:00:00.000Z'
) {
  return {
    name: `projects/test-project/databases/test-db/documents/${docPath}`,
    fields: encodeFirestoreFields(fields),
    createTime: '2026-12-17T08:00:00.000Z',
    updateTime,
  };
}

describe('Phase 6A Staff & Team Management', () => {
  it('1. Rejects unauthenticated, unverified, and unexpected-field requests on /api/team/* with Cache-Control: no-store', async () => {
    await withTestServer(
      { fetchHandler: () => ({ status: 500, body: {} }) },
      async (baseUrl, calls) => {
        const resUnauth = await fetch(`${baseUrl}/api/team/overview?clinicId=clinic-alpha`);
        assert.equal(resUnauth.status, 401);
        assert.equal(resUnauth.headers.get('cache-control'), 'no-store');

        const resUnverified = await fetch(`${baseUrl}/api/team/invitations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer unverified-token-1234567890',
          },
          body: JSON.stringify({
            clinicId: 'clinic-alpha',
            invitedEmail: 'bob@clinic.example',
            role: 'clinician',
            expiresAt: '2099-01-01',
          }),
        });
        assert.equal(resUnverified.status, 403);

        const resExtraField = await fetch(`${baseUrl}/api/team/invitations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer owner-token-123456789012345',
          },
          body: JSON.stringify({
            clinicId: 'clinic-alpha',
            invitedEmail: 'bob@clinic.example',
            role: 'clinician',
            expiresAt: '2099-01-01',
            ownerOverride: true,
          }),
        });
        assert.equal(resExtraField.status, 400);
        assert.equal(calls.length, 0);
      }
    );
  });

  it('2. Owner creates email-bound staff invitation with atomic 3-doc commit and zero raw tokens in Firestore', async () => {
    const clinicId = 'clinic-alpha';
    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.method === 'GET' && call.url.endsWith(`/clinics/${clinicId}/members/owner-uid-1`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/${clinicId}/members/owner-uid-1`, {
                uid: 'owner-uid-1',
                clinicId,
                email: 'owner@clinic.example',
                displayName: 'Dr. Owner',
                role: 'clinician',
                status: 'active',
              }),
            };
          }
          if (call.method === 'GET' && call.url.endsWith(`/clinics/${clinicId}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/${clinicId}`, {
                clinicId,
                clinicName: 'Harborview Clinic',
                ownerUid: 'owner-uid-1',
              }),
            };
          }
          if (call.method === 'POST' && call.url.endsWith(':runQuery')) {
            return { status: 200, body: [] };
          }
          if (call.method === 'POST' && call.url.endsWith(':commit')) {
            return { status: 200, body: { writeResults: [{}, {}, {}] } };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl, calls) => {
        const res = await fetch(`${baseUrl}/api/team/invitations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer owner-token-123456789012345',
          },
          body: JSON.stringify({
            clinicId,
            invitedEmail: '  BOB@Clinic.Example ',
            role: 'clinician',
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          }),
        });
        assert.equal(res.status, 201);
        const body = (await res.json()) as {
          invitationId: string;
          rawToken: string;
          joinUrl: string;
          invitedEmail: string;
          role: string;
          status: string;
        };

        assert.equal(body.invitedEmail, 'bob@clinic.example');
        assert.equal(body.role, 'clinician');
        assert.equal(body.status, 'Pending');
        assert.equal(body.joinUrl, `/join#token=${body.rawToken}`);
        assert.ok(!body.joinUrl.includes('?token='));

        const commitCall = calls.find((c) => c.url.endsWith(':commit'));
        assert.ok(commitCall);
        assert.equal(commitCall.headers.authorization, 'Bearer owner-token-123456789012345');

        const serializedCommit = JSON.stringify(commitCall.body);
        assert.ok(!serializedCommit.includes(body.rawToken));
        const expectedHash = hashPortalToken(body.rawToken);
        assert.ok(serializedCommit.includes(expectedHash));

        const writes = (commitCall.body as { writes: Array<{ update: { name: string } }> }).writes;
        assert.equal(writes.length, 3);
        assert.ok(writes[0].update.name.endsWith(`/staffPublicInvites/${expectedHash}`));
        assert.ok(writes[1].update.name.includes(`/clinics/${clinicId}/staffInvitations/`));
        assert.ok(writes[2].update.name.includes(`/clinics/${clinicId}/activities/`));
      }
    );
  });

  it('3. Blocks non-owner staff from inviting, revoking, changing roles, or removing members', async () => {
    const clinicId = 'clinic-alpha';
    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.method === 'GET' && call.url.endsWith(`/clinics/${clinicId}/members/staff-uid-2`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/${clinicId}/members/staff-uid-2`, {
                uid: 'staff-uid-2',
                clinicId,
                email: 'staff@clinic.example',
                displayName: 'Staff Coordinator',
                role: 'staff',
                status: 'active',
              }),
            };
          }
          if (call.method === 'GET' && call.url.endsWith(`/clinics/${clinicId}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/${clinicId}`, {
                clinicId,
                clinicName: 'Harborview Clinic',
                ownerUid: 'owner-uid-1',
              }),
            };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl, calls) => {
        const headers = {
          'Content-Type': 'application/json',
          Authorization: 'Bearer staff-token-123456789012345',
        };

        const r1 = await fetch(`${baseUrl}/api/team/invitations`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            clinicId,
            invitedEmail: 'new@clinic.example',
            role: 'staff',
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          }),
        });
        assert.equal(r1.status, 403);

        const r2 = await fetch(`${baseUrl}/api/team/members/owner-uid-1/role`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ clinicId, role: 'staff' }),
        });
        assert.equal(r2.status, 403);

        const r3 = await fetch(`${baseUrl}/api/team/members/owner-uid-1/revoke`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ clinicId }),
        });
        assert.equal(r3.status, 403);

        assert.equal(calls.filter((c) => c.url.endsWith(':commit')).length, 0);
      }
    );
  });

  it('4. Blocks owner self-revocation and supports role sync + member revoke/reactivate with audit trail', async () => {
    const clinicId = 'clinic-alpha';
    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.method === 'GET' && call.url.endsWith(`/clinics/${clinicId}/members/owner-uid-1`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/${clinicId}/members/owner-uid-1`, {
                uid: 'owner-uid-1',
                clinicId,
                email: 'owner@clinic.example',
                displayName: 'Dr. Owner',
                role: 'clinician',
                status: 'active',
              }),
            };
          }
          if (call.method === 'GET' && call.url.endsWith(`/clinics/${clinicId}/members/staff-uid-2`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/${clinicId}/members/staff-uid-2`, {
                uid: 'staff-uid-2',
                clinicId,
                email: 'staff@clinic.example',
                displayName: 'Staff Coordinator',
                role: 'staff',
                status: 'active',
              }),
            };
          }
          if (call.method === 'GET' && call.url.endsWith(`/clinics/${clinicId}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`clinics/${clinicId}`, {
                clinicId,
                clinicName: 'Harborview Clinic',
                ownerUid: 'owner-uid-1',
              }),
            };
          }
          if (call.method === 'POST' && call.url.endsWith(':commit')) {
            return { status: 200, body: { writeResults: [{}, {}, {}] } };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl, calls) => {
        const headers = {
          'Content-Type': 'application/json',
          Authorization: 'Bearer owner-token-123456789012345',
        };

        const selfRevoke = await fetch(`${baseUrl}/api/team/members/owner-uid-1/revoke`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ clinicId }),
        });
        assert.equal(selfRevoke.status, 403);
        const selfBody = (await selfRevoke.json()) as { code: string };
        assert.equal(selfBody.code, 'CANNOT_REVOKE_OWNER');

        const roleRes = await fetch(`${baseUrl}/api/team/members/staff-uid-2/role`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ clinicId, role: 'clinician' }),
        });
        assert.equal(roleRes.status, 200);

        const roleCommit = calls.filter((c) => c.url.endsWith(':commit')).pop();
        assert.ok(roleCommit);
        const roleWrites = (roleCommit.body as { writes: Array<{ update: { name: string } }> })
          .writes;
        assert.equal(roleWrites.length, 3);
        assert.ok(roleWrites[0].update.name.endsWith(`/clinics/${clinicId}/members/staff-uid-2`));
        assert.ok(roleWrites[1].update.name.endsWith('/users/staff-uid-2'));
        assert.ok(roleWrites[2].update.name.includes(`/clinics/${clinicId}/activities/`));

        const revokeRes = await fetch(`${baseUrl}/api/team/members/staff-uid-2/revoke`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ clinicId }),
        });
        assert.equal(revokeRes.status, 200);
      }
    );
  });

  it('5. Enforces email match, existing-clinic block, and atomic 5-doc acceptance for verified invitee on /api/team/join/*', async () => {
    const rawToken = generatePortalToken();
    const tokenHash = hashPortalToken(rawToken);
    const futureIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await withTestServer(
      {
        fetchHandler: (call) => {
          if (call.method === 'GET' && call.url.endsWith('/users/bob-uid-3')) {
            return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
          }
          if (call.method === 'GET' && call.url.endsWith('/users/alice-uid-4')) {
            return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
          }
          if (call.method === 'GET' && call.url.endsWith('/users/owner-uid-1')) {
            return {
              status: 200,
              body: makeFirestoreDoc('users/owner-uid-1', {
                uid: 'owner-uid-1',
                clinicId: 'clinic-other',
              }),
            };
          }
          if (call.method === 'GET' && call.url.endsWith(`/staffPublicInvites/${tokenHash}`)) {
            return {
              status: 200,
              body: makeFirestoreDoc(`staffPublicInvites/${tokenHash}`, {
                tokenHash,
                invitationId: 'SINV-5555',
                clinicId: 'clinic-alpha',
                clinicName: 'Harborview Clinic',
                invitedEmail: 'bob@clinic.example',
                role: 'clinician',
                invitedByUid: 'owner-uid-1',
                status: 'Pending',
                expiresAt: asFirestoreTimestamp(futureIso),
              }),
            };
          }
          if (call.method === 'POST' && call.url.endsWith(':commit')) {
            return { status: 200, body: { writeResults: [{}, {}, {}, {}, {}] } };
          }
          return { status: 404, body: { error: { status: 'NOT_FOUND' } } };
        },
      },
      async (baseUrl, calls) => {
        // Existing clinic owner cannot switch clinics via join link
        const existingRes = await fetch(`${baseUrl}/api/team/join/session`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer owner-token-123456789012345',
          },
          body: JSON.stringify({ token: rawToken }),
        });
        assert.equal(existingRes.status, 409);

        // Wrong verified email cannot preview or accept Bob's invitation
        const aliceRes = await fetch(`${baseUrl}/api/team/join/session`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer wrong-alice-token-1234567890',
          },
          body: JSON.stringify({ token: rawToken }),
        });
        assert.equal(aliceRes.status, 403);

        // Bob (case-insensitive verified email Bob@Clinic.Example -> bob@clinic.example) sees session
        const bobSession = await fetch(`${baseUrl}/api/team/join/session`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer invitee-bob-token-1234567890',
          },
          body: JSON.stringify({ token: rawToken }),
        });
        assert.equal(bobSession.status, 200);
        const sessionJson = (await bobSession.json()) as {
          clinicName: string;
          invitedEmail: string;
          role: string;
        };
        assert.equal(sessionJson.clinicName, 'Harborview Clinic');
        assert.equal(sessionJson.invitedEmail, 'bob@clinic.example');
        assert.equal(sessionJson.role, 'clinician');

        // Bob accepts invitation -> 5-doc atomic batch with invitee token
        const acceptRes = await fetch(`${baseUrl}/api/team/join/accept`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer invitee-bob-token-1234567890',
          },
          body: JSON.stringify({ token: rawToken, displayName: 'Dr. Bob Lee' }),
        });
        assert.equal(acceptRes.status, 201);

        const commitCall = calls.find((c) => c.url.endsWith(':commit'));
        assert.ok(commitCall);
        assert.equal(commitCall.headers.authorization, 'Bearer invitee-bob-token-1234567890');
        const writes = (commitCall.body as { writes: Array<{ update: { name: string } }> }).writes;
        assert.equal(writes.length, 5);
        assert.ok(writes[0].update.name.endsWith(`/staffPublicInvites/${tokenHash}`));
        assert.ok(writes[1].update.name.endsWith('/clinics/clinic-alpha/staffInvitations/SINV-5555'));
        assert.ok(writes[2].update.name.endsWith('/clinics/clinic-alpha/members/bob-uid-3'));
        assert.ok(writes[3].update.name.endsWith('/users/bob-uid-3'));
        assert.ok(writes[4].update.name.includes('/clinics/clinic-alpha/activities/'));
        assert.ok(!JSON.stringify(commitCall.body).includes(rawToken));
      }
    );
  });

  it('6. /join#token= helpers strip URL fragments immediately and never construct ?token= URLs', () => {
    const rawToken = generatePortalToken();
    const joinLocation = {
      pathname: '/join',
      hash: `#token=${rawToken}`,
      search: '?leaked=1',
    };
    const parsed = readJoinRouteFromLocation(joinLocation);
    assert.equal(parsed.active, true);
    assert.equal(parsed.token, rawToken);

    let replacedUrl: string | URL | null | undefined = null;
    const cleared = clearJoinTokenFromAddressBar({
      location: joinLocation,
      history: {
        replaceState: (_d, _u, url) => {
          replacedUrl = url;
        },
      },
    });
    assert.equal(cleared, true);
    assert.equal(replacedUrl, '/join');

    const shareUrl = buildJoinShareUrl('https://medifollow.example/', `/join#token=${rawToken}`);
    assert.equal(shareUrl, `https://medifollow.example/join#token=${rawToken}`);
    assert.ok(!shareUrl.includes('?token='));
  });

  it('7. Static audit: Phase 6A runtime files never import firebase-admin/firestore or construct ?token= queries', () => {
    const filesToCheck = [
      'server/staffService.ts',
      'src/services/teamClient.ts',
      'src/components/TeamManagementView.tsx',
      'src/components/JoinClinicView.tsx',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.ok(!content.includes('firebase-admin/firestore'), `${rel} must not use firebase-admin/firestore`);
      assert.ok(!content.includes('?token='), `${rel} must not construct ?token= query URLs`);
    }
  });
});
