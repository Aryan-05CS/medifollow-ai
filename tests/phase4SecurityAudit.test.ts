import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createPortalApp } from '../server.ts';
import type { DecodedFirestoreDocument, FirestoreRestClient } from '../server/firestoreRest.ts';
import { generatePortalToken, hashPortalToken } from '../server/portalService.ts';
import { readPortalRouteFromLocation, buildPortalShareUrl } from '../src/utils/portalTokenUrl.ts';

const ROOT = process.cwd();

function collectSourceFiles(dirPath: string): string[] {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1');
}

function createNoopRestClient(): FirestoreRestClient {
  return {
    projectId: 'test-project',
    databaseId: '(default)',
    async getDocument() {
      return null;
    },
    async runQuery() {
      return [];
    },
    async commitWrites() {
      return;
    },
  };
}

async function withServer(
  app: ReturnType<typeof createPortalApp>,
  fn: (baseUrl: string) => Promise<void>
) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral HTTP server');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Phase 4 Security Audit & Hardening Verification', () => {
  it('enforces 413 PAYLOAD_TOO_LARGE, 400 INVALID_JSON, and strict security headers without stack leaks', async () => {
    const app = createPortalApp({
      restClient: createNoopRestClient(),
    });

    await withServer(app, async (baseUrl) => {
      // >32KB body triggers JSON 413 PAYLOAD_TOO_LARGE (no HTML error page or stack trace)
      const oversizedPayload = JSON.stringify({
        token: generatePortalToken(),
        concernsForDoctor: 'A'.repeat(40_000),
      });
      const res413 = await fetch(`${baseUrl}/api/portal/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: oversizedPayload,
      });
      assert.equal(res413.status, 413);
      assert.equal(res413.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res413.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(res413.headers.get('cache-control'), 'no-store');
      const body413 = (await res413.json()) as { code?: string; error?: string };
      assert.equal(body413.code, 'PAYLOAD_TOO_LARGE');
      assert.doesNotMatch(JSON.stringify(body413), /stack|Error:|express/i);

      // Malformed JSON triggers 400 INVALID_JSON cleanly with security headers
      const res400 = await fetch(`${baseUrl}/api/portal/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"token": "bad-json',
      });
      assert.equal(res400.status, 400);
      assert.equal(res400.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res400.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(res400.headers.get('cache-control'), 'no-store');
      const body400 = (await res400.json()) as { code?: string };
      assert.equal(body400.code, 'INVALID_JSON');
    });
  });

  it('rejects revoked or disabled clinician tokens cleanly with 401 and uses Starter Tier-compatible verifyIdToken(token) in server.ts', async () => {
    const serverSource = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
    assert.match(serverSource, /adminAuth\.verifyIdToken\(\s*token\s*\)/);
    assert.doesNotMatch(serverSource, /adminAuth\.verifyIdToken\(\s*token\s*,\s*true\s*\)/);

    const app = createPortalApp({
      restClient: createNoopRestClient(),
      verifyIdToken: async () => {
        const err = new Error('The Firebase ID token has been revoked.');
        (err as { code?: string }).code = 'auth/id-token-revoked';
        throw err;
      },
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/portal/submissions/pending?clinicId=clinic-01`, {
        headers: { Authorization: 'Bearer revoked-token-sample' },
      });
      assert.equal(res.status, 401);
      const body = (await res.json()) as { code?: string; error?: string };
      assert.equal(body.code, 'UNAUTHENTICATED');
      assert.doesNotMatch(JSON.stringify(body), /revoked-token-sample|stack/i);
    });
  });

  it('guarantees zero PII in public portal session lookup HTTP response', async () => {
    const rawToken = generatePortalToken();
    const tokenHash = hashPortalToken(rawToken);
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();

    const mockRest: FirestoreRestClient = {
      projectId: 'test-project',
      databaseId: '(default)',
      async getDocument<T = Record<string, unknown>>(docPath: string) {
        if (docPath === `portalPublicInvites/${tokenHash}`) {
          const decoded: DecodedFirestoreDocument<Record<string, unknown>> = {
            name: `projects/p/databases/d/documents/portalPublicInvites/${tokenHash}`,
            id: tokenHash,
            data: {
              tokenHash,
              clinicId: 'clinic-01',
              clinicName: 'Harborview Diabetes & Endocrine Clinic',
              appointmentDate: '2026-12-22',
              doctorName: 'Dr. Claire Bennett, MD',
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
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          };
          return decoded as DecodedFirestoreDocument<T>;
        }
        return null;
      },
      async runQuery() {
        return [];
      },
      async commitWrites() {
        return;
      },
    };

    const app = createPortalApp({ restClient: mockRest });
    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/portal/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: rawToken }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.deepEqual(
        Object.keys(body).sort(),
        ['appointmentDate', 'clinicName', 'doctorName', 'expiresAt', 'questionnaire'].sort()
      );
      for (const forbidden of [
        'patientName',
        'patientId',
        'appointmentTime',
        'appointmentId',
        'clinicId',
        'tokenHash',
        'phone',
        'email',
      ]) {
        assert.equal(forbidden in body, false, `Unexpected field ${forbidden} exposed to public session`);
      }
    });
  });

  it('verifies Starter Tier architectural, URL fragment, and DOM safety invariants across codebase', () => {
    const runtimeFiles = [
      path.join(ROOT, 'server.ts'),
      ...collectSourceFiles(path.join(ROOT, 'server')),
      ...collectSourceFiles(path.join(ROOT, 'src')),
    ];

    for (const file of runtimeFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const codeOnly = stripComments(content);
      assert.doesNotMatch(content, /firebase-admin\/firestore/, `${file} must not import firebase-admin/firestore`);
      assert.doesNotMatch(codeOnly, /dangerouslySetInnerHTML|\.innerHTML\s*=|eval\(|new Function\(/, `${file} must not use unsafe DOM/eval sinks`);
      assert.doesNotMatch(codeOnly, /window\.open\(|window\.alert\(/, `${file} must not call window.open/alert`);
      assert.doesNotMatch(codeOnly, /['"`][^'"`]*\?token=/, `${file} must never emit or read ?token= query URLs`);
    }

    // Server must never contain hardcoded AIza API keys
    for (const serverFile of [path.join(ROOT, 'server.ts'), ...collectSourceFiles(path.join(ROOT, 'server'))]) {
      const content = fs.readFileSync(serverFile, 'utf8');
      assert.doesNotMatch(content, /AIza[0-9A-Za-z_-]{20,}/, `${serverFile} must not hardcode Google API keys`);
    }

    // Phase 5A clinician import/dismiss must use clinician Bearer tokens and atomic commitWrites (never Admin SDK)
    const portalService = fs.readFileSync(path.join(ROOT, 'server/portalService.ts'), 'utf8');
    assert.match(portalService, /export async function importPortalSubmission\(/);
    assert.match(portalService, /export async function dismissPortalSubmission\(/);
    assert.doesNotMatch(portalService, /firebase-admin\/firestore/);

    // Public portal modules must not touch persistent storage, cookies, or customAnswers
    const publicPortalFiles = [
      'src/utils/portalTokenUrl.ts',
      'src/utils/portalValidation.ts',
      'src/services/portalClient.ts',
      'src/components/PublicPatientPortalView.tsx',
    ];
    for (const rel of publicPortalFiles) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.doesNotMatch(content, /localStorage|sessionStorage|document\.cookie|gtag|analytics/);
    }
    const publicPortalUi = fs.readFileSync(path.join(ROOT, 'src/components/PublicPatientPortalView.tsx'), 'utf8');
    assert.doesNotMatch(publicPortalUi, /customAnswers|appointmentTime/);

    // Confirm URL helper strictly ignores query tokens and generates #token= share URLs
    const sampleToken = generatePortalToken();
    const queryOnly = readPortalRouteFromLocation({
      pathname: '/portal',
      search: `?token=${sampleToken}`,
      hash: '',
    });
    assert.equal(queryOnly.active, true);
    assert.equal(queryOnly.token, '');
    assert.equal(
      buildPortalShareUrl('https://medifollow.example', `/portal#token=${sampleToken}`),
      `https://medifollow.example/portal#token=${sampleToken}`
    );
  });
});
