import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  generatePortalToken,
  hashPortalToken,
  isValidRawTokenFormat,
} from '../server/portalService.ts';
import { SlidingWindowRateLimiter } from '../server/rateLimit.ts';

const ROOT = process.cwd();
const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const serverTs = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
const publicPortalTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/PublicPatientPortalView.tsx'),
  'utf8'
);
const doctorPortalTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/PatientPortalView.tsx'),
  'utf8'
);

describe('Patient Portal Security, Crypto, Rate Limiting & UI Invariants', () => {
  it('generates high-entropy URL-safe tokens and SHA-256 hex digests', () => {
    const t1 = generatePortalToken();
    const t2 = generatePortalToken();
    assert.notEqual(t1, t2);
    assert.ok(isValidRawTokenFormat(t1));
    assert.ok(t1.length >= 43);

    const h1 = hashPortalToken(t1);
    const h2 = hashPortalToken(t1);
    assert.equal(h1, h2);
    assert.match(h1, /^[a-f0-9]{64}$/);
    assert.notEqual(h1, t1);
    assert.equal(isValidRawTokenFormat('short'), false);
    assert.equal(isValidRawTokenFormat('../evil/path'), false);
  });

  it('enforces sliding-window rate limits with Retry-After recovery', () => {
    const limiter = new SlidingWindowRateLimiter({
      windowMs: 60_000,
      maxRequests: 3,
      maxBuckets: 100,
    });
    const base = 1_700_000_000_000;
    assert.equal(limiter.check('ip:1.2.3.4', base).allowed, true);
    assert.equal(limiter.check('ip:1.2.3.4', base + 1000).allowed, true);
    assert.equal(limiter.check('ip:1.2.3.4', base + 2000).allowed, true);

    const blocked = limiter.check('ip:1.2.3.4', base + 3000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds > 0);

    // Different IP stays isolated
    assert.equal(limiter.check('ip:5.6.7.8', base + 3000).allowed, true);

    // Window expires cleanly
    assert.equal(limiter.check('ip:1.2.3.4', base + 61_000).allowed, true);
  });

  it('locks down portalPublicInvites, portalInvitations, and portalSubmissions in firestore.rules', () => {
    assert.match(rules, /match \/portalTokenIndex\/\{tokenHash\}\s*\{\s*allow read, write: if false;/);
    assert.match(
      rules,
      /match \/portalPublicInvites\/\{tokenHash\}[\s\S]*allow list: if false;[\s\S]*allow delete: if false;/
    );
    assert.match(
      rules,
      /match \/portalInvitations\/\{invitationId\}[\s\S]*isClinicMember\(clinicId\)[\s\S]*allow delete: if false;/
    );
    assert.match(
      rules,
      /match \/portalSubmissions\/\{tokenHash\}[\s\S]*!exists\(\/databases\/\$\(database\)\/documents\/clinics\/\$\(clinicId\)\/portalSubmissions\/\$\(tokenHash\)\)[\s\S]*portalSubmissionAnswersImmutable\(incoming\(\), existing\(\)\)[\s\S]*allow delete: if false;/
    );
  });

  it('enforces server-side token verification, Referrer-Policy, and no-store caching in server.ts', () => {
    assert.match(serverTs, /adminAuth\.verifyIdToken/);
    assert.match(serverTs, /Referrer-Policy.*no-referrer/);
    assert.match(serverTs, /Cache-Control.*no-store/);
    assert.doesNotMatch(serverTs, /metadata\.google\.internal/);
  });

  it('includes all 5 non-diagnostic check-in questions and mobile-safe controls without window.open', () => {
    assert.match(
      publicPortalTsx,
      /How have you been feeling since your last appointment\?/
    );
    assert.match(
      publicPortalTsx,
      /Do you have any concerns you want your doctor to review\?/
    );
    assert.match(
      publicPortalTsx,
      /Have you completed the monitoring tasks recommended by your doctor\?/
    );
    assert.match(
      publicPortalTsx,
      /Would you like someone from the clinic to contact you\?/
    );
    assert.match(
      publicPortalTsx,
      /Is there anything else you would like your doctor to know\?/
    );
    assert.match(publicPortalTsx, /min-h-\[44px\]/);
    assert.doesNotMatch(publicPortalTsx, /window\.open|window\.alert/);
    assert.doesNotMatch(doctorPortalTsx, /window\.open|window\.alert/);
  });
});
