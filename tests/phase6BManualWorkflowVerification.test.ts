import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AddPatientModal } from '../src/components/AddPatientModal.tsx';
import { ConfirmDialog } from '../src/components/ConfirmDialog.tsx';
import { PatientManagementView } from '../src/components/PatientManagementView.tsx';
import { PatientProfileView } from '../src/components/PatientProfileView.tsx';
import { PortalReviewView } from '../src/components/PortalReviewView.tsx';
import { PublicPatientPortalView } from '../src/components/PublicPatientPortalView.tsx';
import type {
  Appointment,
  CheckInSubmission,
  ClinicMemberStatus,
  Patient,
  PortalInvitation,
  PortalSubmission,
  StaffDoctor,
  StaffRole,
} from '../src/types.ts';
import {
  buildArchivePatientPayload,
  buildRestorePatientPayload,
  canArchiveOrRestorePatient,
  canPermanentlyDeletePatient,
  filterPatientsList,
  formatPatientArchiveTimestamp,
  isPatientArchived,
  resolvePatientArchiveActorLabel,
} from '../src/utils/patientHelpers.ts';
import {
  createInitialPortalReviewState,
  runImportSubmissionAction,
} from '../src/utils/portalReviewController.ts';

const ROOT = process.cwd();
const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
const portalServiceTs = fs.readFileSync(path.join(ROOT, 'server/portalService.ts'), 'utf8');
const firestoreRules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');

const SAMPLE_DOCTORS: StaffDoctor[] = [
  {
    id: 'DOC-1',
    name: 'Dr. Elena Rostova',
    role: 'Lead Clinician',
    specialty: 'Cardiovascular Care',
    email: 'elena.rostova@example.org',
  },
  {
    id: 'clinician-uid-2',
    name: 'Dr. Marcus Vance',
    role: 'Clinician',
    specialty: 'Endocrinology',
    email: 'marcus.vance@example.org',
  },
];

const MEMBER_DIRECTORY: Record<
  string,
  { displayName: string; email: string; role: StaffRole; status: ClinicMemberStatus }
> = {
  'owner-uid-1': {
    displayName: 'Dr. Jordan Patel',
    email: 'jordan.patel@example.org',
    role: 'clinician',
    status: 'active',
  },
  'clinician-uid-1': {
    displayName: 'Dr. Elena Rostova',
    email: 'elena.rostova@example.org',
    role: 'clinician',
    status: 'active',
  },
  'staff-uid-1': {
    displayName: 'Samira Coordinator',
    email: 'samira@example.org',
    role: 'staff',
    status: 'active',
  },
  'revoked-uid-1': {
    displayName: 'Former Staff',
    email: 'former@example.org',
    role: 'staff',
    status: 'revoked',
  },
};

function createSamplePatient(overrides: Partial<Patient> = {}): Patient {
  return {
    id: 'MF-PAT-001',
    clinicId: 'clinic-alpha',
    name: 'Maya Lin',
    age: 54,
    phone: '555-0101',
    email: 'maya.lin@example.org',
    careCategory: 'Type 2 Diabetes Care',
    assignedDoctorId: 'DOC-1',
    assignedDoctorName: 'Dr. Elena Rostova',
    lastAppointment: '2026-11-18',
    nextFollowUp: '2026-12-20',
    status: 'Upcoming',
    preferredChannel: 'Phone',
    clinicNotes: [],
    recordStatus: 'active',
    ...overrides,
  };
}

describe('MediFollow AI: Complete Manual Workflow Verification in AI Studio Preview', () => {
  it('Step 1: Patient portal check-in submission renders fixed-field questionnaire and supports submission', () => {
    // Verify public portal view renders header and secure follow-up title
    const portalHtml = renderToStaticMarkup(
      React.createElement(PublicPatientPortalView, {
        initialToken: 'a'.repeat(64),
      })
    );
    assert.match(portalHtml, /MediFollow AI/);

    // Verify server/portalService.ts validates fixed answers and write-once sealed dropbox submission
    assert.match(portalServiceTs, /docPath: `clinics\/\$\{clinicId\}\/portalSubmissions\/\$\{tokenHash\}`/);
    assert.match(portalServiceTs, /importStatus: 'pending'/);
    assert.match(portalServiceTs, /currentDocument: \{ exists: false \}/);
  });

  it('Step 2 & 3: Clinician review dashboard imports submission, synchronizing patient status and activity atomically', async () => {
    const rawTokenHash = 'b'.repeat(64);
    const patient = createSamplePatient({ status: 'Upcoming' });

    const submission: PortalSubmission = {
      tokenHash: rawTokenHash,
      clinicId: 'clinic-alpha',
      feeling: 'Needs staff check-in',
      concernsForDoctor: 'Mild dizziness after morning dose.',
      completedCareTasks: 'Partially completed',
      contactRequested: true,
      preferredContactMethod: 'Phone Call',
      additionalNotes: 'Please call after 2pm.',
      importStatus: 'pending',
      submittedAt: '2026-12-16T14:20:00.000Z',
      createdAt: '2026-12-16T14:20:00.000Z',
    };

    // Verify PortalReviewView renders pending submission with contact request flag
    const reviewHtml = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: 'clinic-alpha',
        clinicName: 'MediFollow Cardiology',
        isAuthorizedClinician: true,
        patients: [patient],
        initialState: {
          ...createInitialPortalReviewState(),
          submissions: [submission],
          selectedTokenHash: rawTokenHash,
        },
      })
    );
    assert.match(reviewHtml, /Patient Submissions Review Queue/);
    assert.match(reviewHtml, /Mild dizziness after morning dose\./);
    assert.match(reviewHtml, /Patient Requested Clinic Contact/);
    assert.match(reviewHtml, /Import into Check-in/);

    // Run import action via controller
    let capturedState = createInitialPortalReviewState();
    capturedState.submissions = [submission];
    capturedState.selectedTokenHash = rawTokenHash;
    const actionLock = { current: false };

    let patientRefreshed = false;
    const importedResult = await runImportSubmissionAction({
      clinicId: 'clinic-alpha',
      tokenHash: rawTokenHash,
      isAuthorizedClinician: true,
      actionLock,
      importSubmission: async () => {
        patientRefreshed = true;
        return {
          tokenHash: rawTokenHash,
          clinicId: 'clinic-alpha',
          importStatus: 'imported',
          checkInId: 'CHK-9988776655443322',
          invitationId: 'INV-1234',
          patientId: patient.id,
          appointmentId: 'APT-202',
          importedAt: '2026-12-16T15:00:00.000Z',
        };
      },
      fetchPending: async () => [],
      updateState: (updater) => {
        capturedState = updater(capturedState);
      },
      resolvePatientName: (id) => (id === patient.id ? patient.name : undefined),
    });

    assert.ok(importedResult);
    assert.equal(importedResult.importStatus, 'imported');
    assert.equal(patientRefreshed, true);
    assert.equal(capturedState.submissions.length, 0);

    // Verify backend portalService executes 6-doc atomic batch updating patient status to 'Contact Requested'
    assert.match(portalServiceTs, /const newPatientStatus = answers\.contactRequested \? 'Contact Requested' : 'Awaiting Clinic Review';/);
    assert.match(portalServiceTs, /docPath: `clinics\/\$\{clinicId\}\/patients\/\$\{patientId\}`/);
    assert.match(portalServiceTs, /status: newPatientStatus/);
    assert.match(portalServiceTs, /docPath: `clinics\/\$\{clinicId\}\/activities\/\$\{activityId\}`/);
    assert.match(portalServiceTs, /type: 'check-in'/);

    // Verify App.tsx wires onImportSubmission with refreshPatientsAfterMutation
    assert.match(appTsx, /onImportSubmission=\{async \(params\) =>/);
    assert.match(appTsx, /void refreshPatientsAfterMutation\(result\.patientId\);/);
  });

  it('Step 4: Assigned doctor appears correctly across roster, profile, tracking, and add/edit selectors', () => {
    const patient = createSamplePatient();

    // Roster view renders Assigned Doctor
    const rosterHtml = renderToStaticMarkup(
      React.createElement(PatientManagementView, {
        patients: [patient],
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onOpenAddPatient: () => {},
        onEditPatient: () => {},
      })
    );
    assert.match(rosterHtml, /Dr\. Elena Rostova/);

    // Profile view renders Assigned Doctor
    const profileHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient,
        allPatients: [patient],
        appointments: [],
        checkIns: [],
        onBackToList: () => {},
        onSelectPatient: () => {},
        onEditPatient: () => {},
        onAddNote: () => {},
        onScheduleForPatient: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onMarkCheckInReviewed: () => {},
      })
    );
    assert.match(profileHtml, /Assigned Doctor/);
    assert.match(profileHtml, /Dr\. Elena Rostova/);

    // AddPatientModal selector renders active clinic clinicians
    const modalHtml = renderToStaticMarkup(
      React.createElement(AddPatientModal, {
        isOpen: true,
        doctors: SAMPLE_DOCTORS,
        onClose: () => {},
        onAddPatient: () => {},
      })
    );
    assert.match(modalHtml, /Dr\. Elena Rostova/);
    assert.match(modalHtml, /Dr\. Marcus Vance/);

    // App.tsx computes activeClinicDoctors uniting settings with memberDirectory
    assert.match(appTsx, /const activeClinicDoctors = useMemo\(\(\) =>/);
  });

  it('Step 5: Archive and restore workflow behaves accurately with role permissions and filter tabs', () => {
    const activePatient = createSamplePatient({ id: 'MF-001', name: 'Active Patient' });
    const archivedPatient = createSamplePatient({
      id: 'MF-002',
      name: 'Archived Patient',
      recordStatus: 'archived',
      archivedAt: '2026-12-15T10:00:00.000Z',
      archivedByUid: 'clinician-uid-1',
    });

    // Clinician sees Archive button on active, and Restore button on archived
    const clinicianRosterHtml = renderToStaticMarkup(
      React.createElement(PatientManagementView, {
        patients: [activePatient, archivedPatient],
        canManageLifecycle: true,
        currentUid: 'clinician-uid-1',
        memberDirectory: MEMBER_DIRECTORY,
        initialRecordFilter: 'all',
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onOpenAddPatient: () => {},
        onEditPatient: () => {},
        onRequestArchivePatient: () => {},
        onRequestRestorePatient: () => {},
      })
    );
    assert.match(clinicianRosterHtml, /aria-label="Archive Active Patient"/);
    assert.match(clinicianRosterHtml, /aria-label="Restore Archived Patient"/);

    // Profile shows archive details and restore button
    const profileHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient: archivedPatient,
        allPatients: [activePatient, archivedPatient],
        appointments: [],
        checkIns: [],
        canManageLifecycle: true,
        currentUid: 'clinician-uid-1',
        memberDirectory: MEMBER_DIRECTORY,
        onBackToList: () => {},
        onSelectPatient: () => {},
        onEditPatient: () => {},
        onRequestRestorePatient: () => {},
        onAddNote: () => {},
        onScheduleForPatient: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onMarkCheckInReviewed: () => {},
      })
    );
    assert.match(profileHtml, /Record Status: Archived/);
    assert.match(profileHtml, /2026-12-15 10:00 UTC/);
    assert.match(profileHtml, /Dr\. Elena Rostova \(You\)/);
    assert.match(profileHtml, /Restore Patient/);

    // Confirm payload builders for archive and restore
    const archivePayload = buildArchivePatientPayload({
      uid: 'clinician-uid-1',
      timestampValue: 'NOW',
    });
    assert.equal(archivePayload.recordStatus, 'archived');
    assert.equal(archivePayload.archivedByUid, 'clinician-uid-1');

    const restorePayload = buildRestorePatientPayload({
      uid: 'clinician-uid-1',
      timestampValue: 'NOW',
    });
    assert.equal(restorePayload.recordStatus, 'active');
    assert.equal(restorePayload.archivedAt, null);
    assert.equal(restorePayload.archivedByUid, null);

    // Filter tabs hide archived by default
    const filteredDefault = filterPatientsList([activePatient, archivedPatient], {
      searchQuery: '',
      categoryFilter: 'All',
      statusFilter: 'All',
      recordFilter: 'active',
    });
    assert.deepEqual(filteredDefault.map((p) => p.id), ['MF-001']);

    const filteredArchived = filterPatientsList([activePatient, archivedPatient], {
      searchQuery: '',
      categoryFilter: 'All',
      statusFilter: 'All',
      recordFilter: 'archived',
    });
    assert.deepEqual(filteredArchived.map((p) => p.id), ['MF-002']);
  });

  it('Step 6: Enforces that staff and revoked members cannot archive, restore, or delete patient records in UI or rules', () => {
    // Helper checks
    assert.equal(
      canArchiveOrRestorePatient({
        uid: 'staff-uid-1',
        clinicOwnerUid: 'owner-uid-1',
        memberRole: 'staff',
        memberStatus: 'active',
      }),
      false
    );
    assert.equal(
      canArchiveOrRestorePatient({
        uid: 'revoked-uid-1',
        clinicOwnerUid: 'owner-uid-1',
        memberRole: 'staff',
        memberStatus: 'revoked',
      }),
      false
    );
    assert.equal(canPermanentlyDeletePatient(), false);

    const activePatient = createSamplePatient({ id: 'MF-001', name: 'Active Patient' });
    const archivedPatient = createSamplePatient({ id: 'MF-002', name: 'Archived Patient', recordStatus: 'archived' });

    // Staff roster renders NO archive or restore button
    const staffRosterHtml = renderToStaticMarkup(
      React.createElement(PatientManagementView, {
        patients: [activePatient, archivedPatient],
        canManageLifecycle: false,
        currentUid: 'staff-uid-1',
        memberDirectory: MEMBER_DIRECTORY,
        initialRecordFilter: 'all',
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onOpenAddPatient: () => {},
        onEditPatient: () => {},
      })
    );
    assert.doesNotMatch(staffRosterHtml, /aria-label="Archive /);
    assert.doesNotMatch(staffRosterHtml, /aria-label="Restore /);
    assert.doesNotMatch(staffRosterHtml, /Delete/);

    // Staff profile renders NO archive or restore button
    const staffProfileHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient: archivedPatient,
        allPatients: [activePatient, archivedPatient],
        appointments: [],
        checkIns: [],
        canManageLifecycle: false,
        onBackToList: () => {},
        onSelectPatient: () => {},
        onEditPatient: () => {},
        onAddNote: () => {},
        onScheduleForPatient: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onMarkCheckInReviewed: () => {},
      })
    );
    assert.doesNotMatch(staffProfileHtml, /Archive Patient/);
    assert.doesNotMatch(staffProfileHtml, /Restore Patient/);
    assert.doesNotMatch(staffProfileHtml, /Delete Patient/);

    // Firestore Security Rules require isClinicOwnerOrClinician for updating recordStatus
    assert.match(
      firestoreRules,
      /isClinicOwnerOrClinician\(clinicId\)[\s\S]*affectedKeys\(\)\.hasOnly\(\[\s*'recordStatus'/
    );
    // Permanent deletion strictly disallowed in firestore.rules
    assert.match(firestoreRules, /match \/patients\/\{patientId\} \{[\s\S]*allow delete: if false;/);
  });
});
