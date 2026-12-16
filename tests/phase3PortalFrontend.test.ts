import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PublicPatientPortalView } from '../src/components/PublicPatientPortalView.tsx';
import {
  PortalApiError,
  fetchPublicPortalSession,
  submitPublicPortalCheckIn,
} from '../src/services/portalClient.ts';
import {
  buildPortalShareUrl,
  clearPortalTokenFromAddressBar,
  extractPortalTokenFromHash,
  isValidPortalTokenFormat,
  readPortalRouteFromLocation,
} from '../src/utils/portalTokenUrl.ts';
import {
  MAX_ADDITIONAL_NOTES_LENGTH,
  MAX_CONCERNS_LENGTH,
  mapPortalErrorForPatient,
  validatePortalQuestionnaire,
} from '../src/utils/portalValidation.ts';

const ROOT = process.cwd();
const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
const patientPortalViewTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/PatientPortalView.tsx'),
  'utf8'
);
const publicPortalViewTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/PublicPatientPortalView.tsx'),
  'utf8'
);
const portalClientTs = fs.readFileSync(path.join(ROOT, 'src/services/portalClient.ts'), 'utf8');
const portalTokenUrlTs = fs.readFileSync(path.join(ROOT, 'src/utils/portalTokenUrl.ts'), 'utf8');
const portalValidationTs = fs.readFileSync(
  path.join(ROOT, 'src/utils/portalValidation.ts'),
  'utf8'
);

describe('Phase 3 Frontend: Patient Portal Fragment Security, Contracts & Validation', () => {
  it('extracts invitation tokens strictly from URL fragments and ignores query parameters', () => {
    const validToken = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789-_';
    assert.equal(isValidPortalTokenFormat(validToken), true);
    assert.equal(isValidPortalTokenFormat('too-short'), false);
    assert.equal(isValidPortalTokenFormat('../bad/token/012345678901234567890123'), false);

    assert.equal(extractPortalTokenFromHash(`#token=${validToken}`), validToken);
    assert.equal(extractPortalTokenFromHash(''), '');
    assert.equal(extractPortalTokenFromHash('#other=123'), '');

    const fromFragment = readPortalRouteFromLocation({
      pathname: '/portal',
      hash: `#token=${validToken}`,
      search: '',
    });
    assert.deepEqual(fromFragment, { active: true, token: validToken });

    // Query parameter ?token= MUST NOT be accepted
    const fromQueryOnly = readPortalRouteFromLocation({
      pathname: '/portal',
      hash: '',
      search: `?token=${validToken}`,
    });
    assert.deepEqual(fromQueryOnly, { active: true, token: '' });

    // Non-portal path stays inactive
    const nonPortal = readPortalRouteFromLocation({
      pathname: '/dashboard',
      hash: `#token=${validToken}`,
    });
    assert.deepEqual(nonPortal, { active: false, token: '' });
  });

  it('immediately removes URL fragments or stray query params via history.replaceState', () => {
    const replaceCalls: Array<{ url: string }> = [];
    const mockWin = {
      location: {
        pathname: '/portal',
        hash: '#token=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789-_',
        search: '',
      },
      history: {
        replaceState: (_data: unknown, _unused: string, url?: string | URL | null) => {
          replaceCalls.push({ url: String(url ?? '') });
          mockWin.location.hash = '';
          mockWin.location.search = '';
        },
      },
    };

    const changed = clearPortalTokenFromAddressBar(mockWin);
    assert.equal(changed, true);
    assert.deepEqual(replaceCalls, [{ url: '/portal' }]);
    assert.equal(clearPortalTokenFromAddressBar(mockWin), false);
  });

  it('uses backend portalUrl (#token=) and never leaks raw tokens in query params or preview URLs', () => {
    const rawToken = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789-_';
    const shareUrl = buildPortalShareUrl(
      'https://medifollow.example.com/',
      `/portal#token=${rawToken}`
    );
    assert.equal(shareUrl, `https://medifollow.example.com/portal#token=${rawToken}`);
    assert.doesNotMatch(shareUrl, /\?token=/);

    // Ensure frontend components never build or read ?token= query parameters
    for (const source of [appTsx, patientPortalViewTsx, publicPortalViewTsx]) {
      assert.doesNotMatch(source, /\?token=/);
    }
    assert.doesNotMatch(appTsx, /window\.location\.search/);
    assert.match(patientPortalViewTsx, /buildPortalShareUrl\(window\.location\.origin,\s*result\.portalUrl\)/);
    assert.match(appTsx, /handlePreviewPortalToken[\s\S]*window\.history\.pushState\(\{\},\s*'',\s*'\/portal'\)/);
  });

  it('aligns portalClient.ts DTOs with Phase 2 backend and handles network failures safely', async () => {
    const originalFetch = globalThis.fetch;
    const sampleToken = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789-_';

    try {
      globalThis.fetch = (async (input) => {
        const url = String(input);
        if (url === '/api/portal/session') {
          return new Response(
            JSON.stringify({
              clinicName: 'Metro Diabetes Clinic',
              appointmentDate: '2026-12-28',
              doctorName: 'Dr. Elena Rostova',
              expiresAt: '2027-01-05T23:59:59.999Z',
              questionnaire: [
                {
                  id: 'PQ-01',
                  prompt: 'How have you been feeling since your last appointment?',
                  fieldKey: 'feeling',
                  required: true,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/portal/submit') {
          return new Response(
            JSON.stringify({
              submissionStatus: 'pending',
              submittedAt: '2026-12-16T08:40:00.000Z',
              clinicName: 'Metro Diabetes Clinic',
              appointmentDate: '2026-12-28',
              doctorName: 'Dr. Elena Rostova',
              contactRequested: true,
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const session = await fetchPublicPortalSession(sampleToken);
      assert.equal(session.clinicName, 'Metro Diabetes Clinic');
      assert.equal('appointmentTime' in session, false);

      const submitted = await submitPublicPortalCheckIn({
        token: sampleToken,
        feeling: 'Minor concerns',
        concernsForDoctor: 'Checking fasting reading',
        completedCareTasks: 'Yes, all tasks',
        contactRequested: true,
        preferredContactMethod: 'Phone Call',
        additionalNotes: '',
      });
      assert.equal(submitted.submissionStatus, 'pending');
      assert.equal('submissionId' in submitted, false);

      // Network failure does not expose raw token or internal details
      globalThis.fetch = (async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;

      await assert.rejects(
        () => fetchPublicPortalSession(sampleToken),
        (err: unknown) => {
          assert.ok(err instanceof PortalApiError);
          assert.equal(err.code, 'NETWORK_ERROR');
          assert.equal(err.message.includes(sampleToken), false);
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.doesNotMatch(publicPortalViewTsx, /appointmentTime/);
    assert.match(portalClientTs, /portalUrl:\s*string/);
    assert.match(portalClientTs, /submissionStatus:\s*'pending'/);
  });

  it('validates the 5 approved questionnaire fields and rejects invalid or oversized inputs', () => {
    const empty = validatePortalQuestionnaire({
      feeling: '',
      concernsForDoctor: '',
      completedCareTasks: '',
      contactRequested: null,
      preferredContactMethod: 'Phone Call',
      additionalNotes: '',
    });
    assert.equal(empty.valid, false);
    assert.ok(empty.fieldErrors.feeling);
    assert.ok(empty.fieldErrors.completedCareTasks);
    assert.ok(empty.fieldErrors.contactRequested);

    const invalidMethod = validatePortalQuestionnaire({
      feeling: 'Feeling well',
      concernsForDoctor: '',
      completedCareTasks: 'Yes, all tasks',
      contactRequested: true,
      preferredContactMethod: 'No Contact Needed',
      additionalNotes: '',
    });
    assert.equal(invalidMethod.valid, false);
    assert.ok(invalidMethod.fieldErrors.preferredContactMethod);

    const tooLong = validatePortalQuestionnaire({
      feeling: 'Feeling well',
      concernsForDoctor: 'a'.repeat(MAX_CONCERNS_LENGTH + 1),
      completedCareTasks: 'Yes, all tasks',
      contactRequested: false,
      preferredContactMethod: 'No Contact Needed',
      additionalNotes: 'b'.repeat(MAX_ADDITIONAL_NOTES_LENGTH + 1),
    });
    assert.equal(tooLong.valid, false);
    assert.ok(tooLong.fieldErrors.concernsForDoctor);
    assert.ok(tooLong.fieldErrors.additionalNotes);

    const validNoContact = validatePortalQuestionnaire({
      feeling: 'Feeling well',
      concernsForDoctor: '  Routine update  ',
      completedCareTasks: 'Partially completed',
      contactRequested: false,
      preferredContactMethod: 'Phone Call',
      additionalNotes: '  Morning check  ',
    });
    assert.equal(validNoContact.valid, true);
    assert.deepEqual(validNoContact.payload, {
      feeling: 'Feeling well',
      concernsForDoctor: 'Routine update',
      completedCareTasks: 'Partially completed',
      contactRequested: false,
      preferredContactMethod: 'No Contact Needed',
      additionalNotes: 'Morning check',
    });
  });

  it('maps invalid, expired, revoked, already-used, network, and submission errors cleanly without leaking tokens', () => {
    const invalid = mapPortalErrorForPatient({ code: 'INVALID_TOKEN', status: 400 }, 'session');
    assert.equal(invalid.kind, 'invalid');
    assert.equal(invalid.terminal, true);

    const expired = mapPortalErrorForPatient({ code: 'INVITATION_EXPIRED', status: 410 }, 'session');
    assert.equal(expired.kind, 'expired');
    assert.equal(expired.terminal, true);

    const revoked = mapPortalErrorForPatient({ code: 'INVITATION_REVOKED', status: 410 }, 'session');
    assert.equal(revoked.kind, 'revoked');
    assert.equal(revoked.terminal, true);

    const duplicate = mapPortalErrorForPatient({ code: 'DUPLICATE_SUBMISSION', status: 409 }, 'submit');
    assert.equal(duplicate.kind, 'already-used');
    assert.equal(duplicate.terminal, true);

    const unavailable = mapPortalErrorForPatient({ code: 'INVITATION_UNAVAILABLE', status: 410 }, 'session');
    assert.equal(unavailable.kind, 'already-used');
    assert.equal(unavailable.terminal, true);

    const network = mapPortalErrorForPatient({ code: 'NETWORK_ERROR', status: 0 }, 'session');
    assert.equal(network.kind, 'network');
    assert.equal(network.retryable, true);
    assert.equal(network.terminal, false);

    const submitFail = mapPortalErrorForPatient({ code: 'INTERNAL_ERROR', status: 500 }, 'submit');
    assert.equal(submitFail.kind, 'unknown');
    assert.equal(submitFail.retryable, true);
    assert.equal(submitFail.terminal, false);
  });

  it('renders PublicPatientPortalView safely without PII inputs, customAnswers, or persistent storage', () => {
    const html = renderToStaticMarkup(
      React.createElement(PublicPatientPortalView, { initialToken: '' })
    );
    assert.match(html, /MediFollow AI/);

    // Verify zero customAnswers, zero persistent browser storage, and duplicate-submit lock in portal modules
    for (const source of [
      appTsx,
      patientPortalViewTsx,
      publicPortalViewTsx,
      portalClientTs,
      portalTokenUrlTs,
      portalValidationTs,
    ]) {
      assert.doesNotMatch(source, /localStorage|sessionStorage/);
    }
    assert.doesNotMatch(publicPortalViewTsx, /customAnswers/);
    assert.match(publicPortalViewTsx, /Not an Emergency Service/);
    assert.match(publicPortalViewTsx, /Protect Your Privacy/);
    assert.match(publicPortalViewTsx, /A doctor has not reviewed\s+your answers yet/);
    assert.match(publicPortalViewTsx, /submitLockRef/);
  });
});
