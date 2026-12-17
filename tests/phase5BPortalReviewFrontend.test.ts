import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PortalReviewView } from '../src/components/PortalReviewView.tsx';
import {
  fetchPendingPortalSubmissions,
  PortalApiError,
  requestDismissPortalSubmission,
  requestImportPortalSubmission,
} from '../src/services/portalClient.ts';
import type { CheckInSubmission, Patient, PortalSubmission } from '../src/types.ts';
import {
  createInitialPortalReviewState,
  filterPendingSubmissions,
  runDismissSubmissionAction,
  runImportSubmissionAction,
  runLoadPendingSubmissions,
  type PortalReviewState,
} from '../src/utils/portalReviewController.ts';

const ROOT = process.cwd();
const portalReviewTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/PortalReviewView.tsx'),
  'utf8'
);
const portalReviewControllerTs = fs.readFileSync(
  path.join(ROOT, 'src/utils/portalReviewController.ts'),
  'utf8'
);
const portalClientTs = fs.readFileSync(path.join(ROOT, 'src/services/portalClient.ts'), 'utf8');

function makeSampleSubmissions(): PortalSubmission[] {
  return [
    {
      tokenHash: 'a'.repeat(64),
      clinicId: 'clinic-alpha',
      feeling: 'Minor concerns',
      concernsForDoctor: 'Mild ankle swelling in the evening.',
      completedCareTasks: 'Partially completed',
      contactRequested: true,
      preferredContactMethod: 'Phone Call',
      additionalNotes: 'Prefer call after 2:00 PM.',
      importStatus: 'pending',
      submittedAt: '2026-12-16T14:20:00.000Z',
      createdAt: '2026-12-16T14:20:00.000Z',
    },
    {
      tokenHash: 'b'.repeat(64),
      clinicId: 'clinic-alpha',
      feeling: 'Feeling well',
      concernsForDoctor: '',
      completedCareTasks: 'Yes, all tasks',
      contactRequested: false,
      preferredContactMethod: 'No Contact Needed',
      additionalNotes: '',
      importStatus: 'pending',
      submittedAt: '2026-12-16T10:05:00.000Z',
      createdAt: '2026-12-16T10:05:00.000Z',
    },
  ];
}

const SAMPLE_PATIENT: Patient = {
  id: 'PAT-101',
  name: 'Maya Lin',
  age: 54,
  phone: '555-0101',
  email: 'maya.lin@example.org',
  careCategory: 'Type 2 Diabetes Care',
  assignedDoctorId: 'DOC-1',
  assignedDoctorName: 'Dr. Elena Rostova',
  lastAppointment: '2026-11-18',
  nextFollowUp: '2026-12-20',
  status: 'Awaiting Clinic Review',
  preferredChannel: 'Phone',
  clinicNotes: [],
};

const SAMPLE_IMPORTED_CHECKIN: CheckInSubmission = {
  id: 'CHK-1122334455667788',
  patientId: 'PAT-101',
  patientName: 'Maya Lin',
  submittedAt: '2026-12-15 11:00 UTC',
  feeling: 'Feeling well',
  concernsForDoctor: 'None',
  completedCareTasks: 'Yes, all tasks',
  contactRequested: false,
  preferredContactMethod: 'No Contact Needed',
  lastScheduledVisit: '2026-11-18',
  customAnswers: {},
  reviewStatus: 'Reviewed',
  reviewedBy: 'Dr. Jordan Patel',
  reviewedAt: '2026-12-15 12:30 UTC',
  source: 'patient-portal',
  invitationId: 'INV-1234',
};

describe('Phase 5B Frontend: Clinician Portal Review Dashboard', () => {
  it('1. Renders pending submission list and hides token hashes and internal security metadata', () => {
    const submissions = makeSampleSubmissions();
    const state: PortalReviewState = {
      ...createInitialPortalReviewState(),
      submissions,
      selectedTokenHash: submissions[0].tokenHash,
    };

    const html = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: 'clinic-alpha',
        clinicName: 'MediFollow Cardiology',
        isAuthorizedClinician: true,
        patients: [SAMPLE_PATIENT],
        initialState: state,
      })
    );

    assert.match(html, /Patient Submissions Review Queue/);
    assert.match(html, /Pending Queue \(2\)/);
    assert.match(html, /Patient Submission/);
    assert.match(html, /2026-12-16 14:20 UTC/);
    assert.match(html, /2026-12-16 10:05 UTC/);
    assert.match(html, /Pending Review/);

    // Must never leak tokenHash values into rendered DOM markup
    assert.equal(html.includes('a'.repeat(64)), false);
    assert.equal(html.includes('b'.repeat(64)), false);
    assert.equal(html.includes('tokenHash'), false);
  });

  it('2. Renders useful empty state when no pending submissions exist', () => {
    const state: PortalReviewState = {
      ...createInitialPortalReviewState(),
      submissions: [],
      loading: false,
    };

    const html = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: 'clinic-alpha',
        clinicName: 'MediFollow Cardiology',
        isAuthorizedClinician: true,
        initialState: state,
      })
    );

    assert.match(html, /No Pending Patient Submissions/);
    assert.match(html, /Refresh Queue/);
  });

  it('3. Renders read-only submission details clearly separated from clinician review information', () => {
    const submissions = makeSampleSubmissions();
    const state: PortalReviewState = {
      ...createInitialPortalReviewState(),
      submissions,
      selectedTokenHash: submissions[0].tokenHash,
    };

    const html = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: 'clinic-alpha',
        clinicName: 'MediFollow Cardiology',
        isAuthorizedClinician: true,
        importedCheckIns: [SAMPLE_IMPORTED_CHECKIN],
        initialState: state,
      })
    );

    assert.match(html, /Patient-Submitted Answers \(Read-Only\)/);
    assert.match(html, /Mild ankle swelling in the evening\./);
    assert.match(html, /Partially completed/);
    assert.match(html, /Prefer call after 2:00 PM\./);
    assert.match(html, /Clinician Review &amp; Import Verification/);
    assert.match(html, /Awaiting Clinic Review/);
    assert.match(html, /Imported Portal Check-Ins \(1\)/);
    assert.match(html, /Reviewed by Dr\. Jordan Patel/);

    // Ensure answers are rendered read-only (no input/textarea controls for patient answers)
    assert.doesNotMatch(html, /<textarea|<input/);
  });

  it('4. Highlights contact requested indicator without treating it as a medical emergency', () => {
    const submissions = makeSampleSubmissions();
    const contactFiltered = filterPendingSubmissions(submissions, 'contact-requested');
    assert.equal(contactFiltered.length, 1);
    assert.equal(contactFiltered[0].contactRequested, true);

    const state: PortalReviewState = {
      ...createInitialPortalReviewState(),
      submissions,
      selectedTokenHash: submissions[0].tokenHash,
    };

    const html = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: 'clinic-alpha',
        clinicName: 'MediFollow Cardiology',
        isAuthorizedClinician: true,
        initialState: state,
      })
    );

    assert.match(html, /Clinic Contact Requested \(Phone Call\)/);
    assert.match(html, /Patient Requested Clinic Contact \(Phone Call\)/);
    assert.match(html, /not an automated urgency or emergency assessment/i);
  });

  it('5. Imports a pending submission cleanly, displays confirmation, and refreshes the pending queue', async () => {
    const submissions = makeSampleSubmissions();
    let state: PortalReviewState = {
      ...createInitialPortalReviewState(),
      submissions,
      selectedTokenHash: submissions[0].tokenHash,
    };
    const updateState = (updater: (prev: PortalReviewState) => PortalReviewState) => {
      state = updater(state);
    };
    const actionLock = { current: false };
    let refreshCalls = 0;

    const result = await runImportSubmissionAction({
      clinicId: 'clinic-alpha',
      tokenHash: submissions[0].tokenHash,
      isAuthorizedClinician: true,
      actionLock,
      importSubmission: async () => ({
        tokenHash: submissions[0].tokenHash,
        clinicId: 'clinic-alpha',
        importStatus: 'imported',
        checkInId: 'CHK-9988776655443322',
        invitationId: 'INV-1234',
        patientId: 'PAT-101',
        appointmentId: 'APT-202',
        importedAt: '2026-12-16T15:00:00.000Z',
      }),
      fetchPending: async () => {
        refreshCalls += 1;
        return [submissions[1]];
      },
      updateState,
      resolvePatientName: (pid) => (pid === 'PAT-101' ? 'Maya Lin' : undefined),
    });

    assert.ok(result);
    assert.equal(result.checkInId, 'CHK-9988776655443322');
    assert.equal(refreshCalls, 1);
    assert.equal(state.submissions.length, 1);
    assert.equal(state.selectedTokenHash, submissions[1].tokenHash);
    assert.equal(state.feedback?.type, 'success');
    assert.match(state.feedback?.message ?? '', /CHK-9988776655443322/);
    assert.match(state.feedback?.message ?? '', /Maya Lin \(PAT-101\)/);
    assert.match(state.feedback?.message ?? '', /Awaiting Clinic Review/);

    // Verify rendered confirmation banner
    const html = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: 'clinic-alpha',
        clinicName: 'MediFollow Cardiology',
        isAuthorizedClinician: true,
        onNavigateToPatient: () => {},
        initialState: state,
      })
    );
    assert.match(html, /Open Patient Profile/);
    assert.match(html, /Patient answers remain unchanged/);
  });

  it('6. Handles 409 import conflicts and generic errors gracefully and refreshes stale queue on conflict', async () => {
    const submissions = makeSampleSubmissions();
    let state: PortalReviewState = {
      ...createInitialPortalReviewState(),
      submissions,
      selectedTokenHash: submissions[0].tokenHash,
    };
    const updateState = (updater: (prev: PortalReviewState) => PortalReviewState) => {
      state = updater(state);
    };
    const actionLock = { current: false };
    let refreshCalls = 0;

    // 409 Conflict
    const conflictRes = await runImportSubmissionAction({
      clinicId: 'clinic-alpha',
      tokenHash: submissions[0].tokenHash,
      isAuthorizedClinician: true,
      actionLock,
      importSubmission: async () => {
        throw new PortalApiError(
          409,
          'ALREADY_IMPORTED',
          'This patient portal submission has already been imported.'
        );
      },
      fetchPending: async () => {
        refreshCalls += 1;
        return [submissions[1]];
      },
      updateState,
    });

    assert.equal(conflictRes, null);
    assert.equal(refreshCalls, 1);
    assert.equal(state.feedback?.type, 'conflict');
    assert.match(state.feedback?.message ?? '', /already been imported/);
    assert.equal(state.submissions.length, 1);

    // 503 / Generic Error
    const errorRes = await runImportSubmissionAction({
      clinicId: 'clinic-alpha',
      tokenHash: submissions[1].tokenHash,
      isAuthorizedClinician: true,
      actionLock,
      importSubmission: async () => {
        throw new PortalApiError(503, 'FIRESTORE_UNAVAILABLE', 'Database service unavailable.');
      },
      fetchPending: async () => [],
      updateState,
    });

    assert.equal(errorRes, null);
    assert.equal(state.feedback?.type, 'error');
    assert.match(state.feedback?.message ?? '', /Database service unavailable/);
  });

  it('7. Renders dismiss confirmation dialog before dismissing a submission', () => {
    const submissions = makeSampleSubmissions();
    const state: PortalReviewState = {
      ...createInitialPortalReviewState(),
      submissions,
      selectedTokenHash: submissions[0].tokenHash,
      confirmDismissTokenHash: submissions[0].tokenHash,
    };

    const html = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: 'clinic-alpha',
        clinicName: 'MediFollow Cardiology',
        isAuthorizedClinician: true,
        initialState: state,
      })
    );

    assert.match(html, /role="dialog"/);
    assert.match(html, /Dismiss Pending Submission/);
    assert.match(html, /without creating a clinic check-in/);
    assert.match(html, /Confirm Dismiss/);
    assert.equal(html.includes(submissions[0].tokenHash), false);
  });

  it('8. Dismisses a pending submission after confirmation, updates feedback, and refreshes queue', async () => {
    const submissions = makeSampleSubmissions();
    let state: PortalReviewState = {
      ...createInitialPortalReviewState(),
      submissions,
      selectedTokenHash: submissions[0].tokenHash,
      confirmDismissTokenHash: submissions[0].tokenHash,
    };
    const updateState = (updater: (prev: PortalReviewState) => PortalReviewState) => {
      state = updater(state);
    };
    const actionLock = { current: false };
    let refreshCalls = 0;

    const res = await runDismissSubmissionAction({
      clinicId: 'clinic-alpha',
      tokenHash: submissions[0].tokenHash,
      isAuthorizedClinician: true,
      actionLock,
      dismissSubmission: async () => ({
        tokenHash: submissions[0].tokenHash,
        clinicId: 'clinic-alpha',
        importStatus: 'dismissed',
        importedByUid: 'clinician-uid-1',
        importedAt: '2026-12-16T15:05:00.000Z',
      }),
      fetchPending: async () => {
        refreshCalls += 1;
        return [submissions[1]];
      },
      updateState,
    });

    assert.ok(res);
    assert.equal(res.importStatus, 'dismissed');
    assert.equal(state.confirmDismissTokenHash, null);
    assert.equal(refreshCalls, 1);
    assert.equal(state.submissions.length, 1);
    assert.equal(state.feedback?.type, 'success');
    assert.match(state.feedback?.message ?? '', /invitation records were not modified/i);
  });

  it('9. Renders loading state and blocks duplicate import/dismiss clicks while in flight', async () => {
    const loadingState: PortalReviewState = {
      ...createInitialPortalReviewState(),
      loading: true,
    };
    const loadingHtml = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: 'clinic-alpha',
        clinicName: 'MediFollow Cardiology',
        isAuthorizedClinician: true,
        initialState: loadingState,
      })
    );
    assert.match(loadingHtml, /aria-busy="true"/);

    const submissions = makeSampleSubmissions();
    const inFlightState: PortalReviewState = {
      ...createInitialPortalReviewState(),
      submissions,
      selectedTokenHash: submissions[0].tokenHash,
      actionInFlight: 'import',
    };
    const inFlightHtml = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: 'clinic-alpha',
        clinicName: 'MediFollow Cardiology',
        isAuthorizedClinician: true,
        initialState: inFlightState,
      })
    );
    assert.match(inFlightHtml, /Importing\.\.\./);

    // Concurrent second call while actionLock is held must be ignored
    let state = { ...createInitialPortalReviewState(), submissions };
    const updateState = (updater: (prev: PortalReviewState) => PortalReviewState) => {
      state = updater(state);
    };
    const actionLock = { current: false };
    let apiCalls = 0;
    let resolveFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });

    const p1 = runImportSubmissionAction({
      clinicId: 'clinic-alpha',
      tokenHash: submissions[0].tokenHash,
      isAuthorizedClinician: true,
      actionLock,
      importSubmission: async () => {
        apiCalls += 1;
        await firstGate;
        return {
          tokenHash: submissions[0].tokenHash,
          clinicId: 'clinic-alpha',
          importStatus: 'imported',
          checkInId: 'CHK-1',
          invitationId: 'INV-1',
          patientId: 'PAT-1',
          appointmentId: 'APT-1',
          importedAt: '2026-12-16T15:10:00.000Z',
        };
      },
      fetchPending: async () => [],
      updateState,
    });

    const p2 = runImportSubmissionAction({
      clinicId: 'clinic-alpha',
      tokenHash: submissions[0].tokenHash,
      isAuthorizedClinician: true,
      actionLock,
      importSubmission: async () => {
        apiCalls += 1;
        return {
          tokenHash: submissions[0].tokenHash,
          clinicId: 'clinic-alpha',
          importStatus: 'imported',
          checkInId: 'CHK-2',
          invitationId: 'INV-1',
          patientId: 'PAT-1',
          appointmentId: 'APT-1',
          importedAt: '2026-12-16T15:10:00.000Z',
        };
      },
      fetchPending: async () => [],
      updateState,
    });

    assert.equal(await p2, null);
    resolveFirst();
    const res1 = await p1;
    assert.ok(res1);
    assert.equal(apiCalls, 1);
    assert.equal(actionLock.current, false);
  });

  it('10. Rejects unauthenticated/unauthorized users cleanly and never queries Firestore directly', async () => {
    let state = createInitialPortalReviewState();
    const updateState = (updater: (prev: PortalReviewState) => PortalReviewState) => {
      state = updater(state);
    };
    let fetchAttempted = false;

    const loaded = await runLoadPendingSubmissions({
      clinicId: 'clinic-alpha',
      isAuthorizedClinician: false,
      fetchPending: async () => {
        fetchAttempted = true;
        return [];
      },
      updateState,
    });

    assert.deepEqual(loaded, []);
    assert.equal(fetchAttempted, false);
    assert.match(state.loadError ?? '', /Verified clinician authentication/);

    const restrictedHtml = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: 'clinic-alpha',
        clinicName: 'MediFollow Cardiology',
        isAuthorizedClinician: false,
        initialState: state,
      })
    );
    assert.match(restrictedHtml, /Clinician Authentication Required/);

    // Verify portalClient rejects when unauthenticated and never uses direct Firestore SDK
    await assert.rejects(
      () => fetchPendingPortalSubmissions('clinic-alpha'),
      (err: unknown) => err instanceof PortalApiError && err.status === 401
    );
    await assert.rejects(
      () =>
        requestImportPortalSubmission({
          clinicId: 'clinic-alpha',
          tokenHash: 'a'.repeat(64),
        }),
      (err: unknown) => err instanceof PortalApiError && err.status === 401
    );
    await assert.rejects(
      () =>
        requestDismissPortalSubmission({
          clinicId: 'clinic-alpha',
          tokenHash: 'a'.repeat(64),
        }),
      (err: unknown) => err instanceof PortalApiError && err.status === 401
    );
  });

  it('11. Enforces Phase 5B security invariants across UI, controller, and API client modules', () => {
    for (const source of [portalReviewTsx, portalReviewControllerTs, portalClientTs]) {
      assert.doesNotMatch(source, /firebase\/firestore/);
      assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
      assert.doesNotMatch(source, /dangerouslySetInnerHTML|\.innerHTML\s*=|window\.open\(|window\.alert\(/);
    }

    // Confirm portalClient calls exact Phase 5A backend API routes
    assert.match(portalClientTs, /\/api\/portal\/submissions\/pending\?clinicId=/);
    assert.match(portalClientTs, /\/api\/portal\/submissions\/\$\{encodeURIComponent\(params\.tokenHash\)\}\/import/);
    assert.match(portalClientTs, /\/api\/portal\/submissions\/\$\{encodeURIComponent\(params\.tokenHash\)\}\/dismiss/);

    // Confirm zero diagnostic/risk-scoring language in PortalReviewView
    assert.doesNotMatch(portalReviewTsx, /riskScore|diagnosis|triageScore|prescribe/i);
  });
});
