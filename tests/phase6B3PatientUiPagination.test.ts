import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConfirmDialog } from '../src/components/ConfirmDialog.tsx';
import { PatientManagementView } from '../src/components/PatientManagementView.tsx';
import { PatientProfileView } from '../src/components/PatientProfileView.tsx';
import type { Appointment, CheckInSubmission, Patient } from '../src/types.ts';
import {
  canArchiveOrRestorePatient,
  canPermanentlyDeletePatient,
  filterPatientsList,
  formatPatientArchiveTimestamp,
  isPatientArchived,
  resolvePatientArchiveActorLabel,
} from '../src/utils/patientHelpers.ts';
import {
  createInitialPatientPaginationState,
  loadInitialPatientPage,
  loadNextPatientPage,
  refreshLoadedPatientPages,
  runGuardedLifecycleAction,
  type PatientPageResult,
} from '../src/utils/patientPagination.ts';

const ROOT = process.cwd();
const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
const clinicServiceTs = fs.readFileSync(path.join(ROOT, 'src/services/clinicService.ts'), 'utf8');
const patientManagementTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/PatientManagementView.tsx'),
  'utf8'
);
const patientProfileTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/PatientProfileView.tsx'),
  'utf8'
);

function makeFictionalPatient(overrides: Partial<Patient> = {}): Patient {
  return {
    id: 'MF-TEST-001',
    clinicId: 'clinic-demo',
    name: 'Avery Testpatient',
    age: 48,
    phone: '555-0140',
    email: 'avery.test@example.org',
    careCategory: 'Type 2 Diabetes Care',
    assignedDoctorId: 'DOC-1',
    assignedDoctorName: 'Dr. Elena Rostova',
    lastAppointment: '2026-11-12',
    nextFollowUp: '2026-12-22',
    status: 'Upcoming',
    preferredChannel: 'Phone',
    clinicNotes: [
      {
        id: 'N-1',
        author: 'Dr. Elena Rostova',
        createdAt: '2026-12-01',
        category: 'Coordination',
        text: 'Confirmed fictional morning follow-up preference.',
      },
    ],
    recordStatus: 'active',
    ...overrides,
  };
}

function makeLargeFictionalRoster(count: number): Patient[] {
  return Array.from({ length: count }, (_, idx) => {
    const padded = String(idx + 1).padStart(4, '0');
    return makeFictionalPatient({
      id: `MF-ROSTER-${padded}`,
      name: `Sample Patient ${padded}`,
      recordStatus: idx % 10 === 0 ? 'archived' : 'active',
      archivedAt: idx % 10 === 0 ? '2026-12-10T09:30:00.000Z' : null,
      archivedByUid: idx % 10 === 0 ? 'clinician-uid-1' : null,
    });
  });
}

function createFakeCursorPager(allRecords: Patient[], pageSize = 50) {
  const sorted = [...allRecords].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const calls: Array<string | null> = [];

  const fetchPage = async (cursor: string | null): Promise<PatientPageResult<string>> => {
    calls.push(cursor);
    const startIndex = cursor ? sorted.findIndex((p) => p.id === cursor) + 1 : 0;
    const slice = sorted.slice(startIndex, startIndex + pageSize + 1);
    const hasMore = slice.length > pageSize;
    const pageRows = hasMore ? slice.slice(0, pageSize) : slice;
    const nextCursor = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;
    return {
      patients: pageRows,
      hasMore,
      nextCursor,
    };
  };

  return { fetchPage, calls, sorted };
}

const MEMBER_DIRECTORY: Record<string, { displayName?: string; email?: string }> = {
  'owner-uid-1': { displayName: 'Dr. Jordan Patel', email: 'jordan.patel@example.org' },
  'clinician-uid-1': { displayName: 'Dr. Elena Rostova', email: 'elena.rostova@example.org' },
  'staff-uid-1': { displayName: 'Samira Coordinator', email: 'samira@example.org' },
};

describe('Phase 6B.3: Patient Management UI & Cursor Pagination', () => {
  it('1. Enforces Owner/Clinician vs Staff/inactive lifecycle permissions in helpers and views', () => {
    assert.equal(
      canArchiveOrRestorePatient({
        uid: 'owner-uid-1',
        clinicOwnerUid: 'owner-uid-1',
        memberRole: 'staff',
        memberStatus: 'active',
      }),
      true
    );
    assert.equal(
      canArchiveOrRestorePatient({
        uid: 'clinician-uid-1',
        clinicOwnerUid: 'owner-uid-1',
        memberRole: 'clinician',
        memberStatus: 'active',
      }),
      true
    );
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
        uid: 'clinician-uid-1',
        clinicOwnerUid: 'owner-uid-1',
        memberRole: 'clinician',
        memberStatus: 'revoked',
      }),
      false
    );
    assert.equal(canPermanentlyDeletePatient(), false);

    const activePatient = makeFictionalPatient({ id: 'MF-ACTIVE-1', name: 'Active Fictional' });
    const archivedPatient = makeFictionalPatient({
      id: 'MF-ARCH-1',
      name: 'Archived Fictional',
      recordStatus: 'archived',
      archivedAt: '2026-12-12T14:15:00.000Z',
      archivedByUid: 'clinician-uid-1',
    });

    // Owner/Clinician view shows Archive on active & Restore on archived, and NO Delete
    const clinicianListHtml = renderToStaticMarkup(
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
    assert.match(clinicianListHtml, /aria-label="Archive Active Fictional"/);
    assert.match(clinicianListHtml, /aria-label="Restore Archived Fictional"/);
    assert.doesNotMatch(clinicianListHtml, /Delete Sample Patient|Delete Patient|aria-label="Delete /);

    // Staff/revoked view hides Archive and Restore buttons while retaining View, Schedule, Edit, Add
    const staffListHtml = renderToStaticMarkup(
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
        onRequestArchivePatient: () => {},
        onRequestRestorePatient: () => {},
      })
    );
    assert.doesNotMatch(staffListHtml, /aria-label="Archive /);
    assert.doesNotMatch(staffListHtml, /aria-label="Restore /);
    assert.match(staffListHtml, /aria-label="Edit Active Fictional"/);
    assert.match(staffListHtml, /Add Patient/);

    // Profile view role gating
    const clinicianProfileHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient: activePatient,
        allPatients: [activePatient, archivedPatient],
        appointments: [],
        checkIns: [],
        canManageLifecycle: true,
        onBackToList: () => {},
        onSelectPatient: () => {},
        onEditPatient: () => {},
        onRequestArchivePatient: () => {},
        onRequestRestorePatient: () => {},
        onAddNote: () => {},
        onScheduleForPatient: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onMarkCheckInReviewed: () => {},
      })
    );
    assert.match(clinicianProfileHtml, /Archive Patient/);
    assert.match(clinicianProfileHtml, /Record Status: Active/);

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
        onRequestArchivePatient: () => {},
        onRequestRestorePatient: () => {},
        onAddNote: () => {},
        onScheduleForPatient: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onMarkCheckInReviewed: () => {},
      })
    );
    assert.doesNotMatch(staffProfileHtml, /Archive Patient|Restore Patient|Delete Patient/);
    assert.match(staffProfileHtml, /Record Status: Archived/);
    assert.match(staffProfileHtml, /Edit Patient/);
  });

  it('2. Filters Active (default), Archived, and All patients and treats legacy records without recordStatus as Active', () => {
    const legacyPatient = makeFictionalPatient({
      id: 'MF-LEGACY-1',
      name: 'Legacy Fictional',
      recordStatus: undefined,
    });
    const activePatient = makeFictionalPatient({
      id: 'MF-ACT-1',
      name: 'Active Fictional',
      careCategory: 'Type 1 Diabetes Care',
      status: 'Overdue',
      recordStatus: 'active',
    });
    const archivedPatient = makeFictionalPatient({
      id: 'MF-ARCH-1',
      name: 'Archived Fictional',
      recordStatus: 'archived',
      archivedAt: '2026-12-11T08:00:00.000Z',
    });
    const all = [legacyPatient, activePatient, archivedPatient];

    assert.equal(isPatientArchived(legacyPatient), false);
    assert.deepEqual(
      filterPatientsList(all, {
        searchQuery: '',
        categoryFilter: 'All',
        statusFilter: 'All',
        recordFilter: 'active',
      }).map((p) => p.id),
      ['MF-LEGACY-1', 'MF-ACT-1']
    );
    assert.deepEqual(
      filterPatientsList(all, {
        searchQuery: '',
        categoryFilter: 'All',
        statusFilter: 'All',
        recordFilter: 'archived',
      }).map((p) => p.id),
      ['MF-ARCH-1']
    );
    assert.deepEqual(
      filterPatientsList(all, {
        searchQuery: '',
        categoryFilter: 'All',
        statusFilter: 'All',
        recordFilter: 'all',
      }).map((p) => p.id),
      ['MF-LEGACY-1', 'MF-ACT-1', 'MF-ARCH-1']
    );

    // Preserves category, status, and search filters alongside record filter
    assert.deepEqual(
      filterPatientsList(all, {
        searchQuery: 'active',
        categoryFilter: 'Type 1 Diabetes Care',
        statusFilter: 'Overdue',
        recordFilter: 'active',
      }).map((p) => p.id),
      ['MF-ACT-1']
    );

    // Default UI view shows Active patients & excludes Archived patient until Archived/All tab selected
    const defaultListHtml = renderToStaticMarkup(
      React.createElement(PatientManagementView, {
        patients: all,
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onOpenAddPatient: () => {},
        onEditPatient: () => {},
      })
    );
    assert.match(defaultListHtml, /Active Patients \(2\)/);
    assert.match(defaultListHtml, /Archived Patients \(1\)/);
    assert.match(defaultListHtml, /All Patients \(3\)/);
    assert.match(defaultListHtml, /Legacy Fictional/);
    assert.match(defaultListHtml, /Active Fictional/);
    assert.doesNotMatch(defaultListHtml, /Archived Fictional/);
  });

  it('3. Paginates safely beyond 100 patients using cursors without duplicates or skipped records', async () => {
    const roster = makeLargeFictionalRoster(125);
    const { fetchPage, calls } = createFakeCursorPager(roster, 50);

    const page1 = await loadInitialPatientPage({ fetchPage });
    assert.equal(page1.patients.length, 50);
    assert.equal(page1.pagesLoaded, 1);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.nextCursor, 'MF-ROSTER-0050');

    const page2 = await loadNextPatientPage({ state: page1, fetchPage });
    assert.equal(page2.patients.length, 100);
    assert.equal(page2.pagesLoaded, 2);
    assert.equal(page2.hasMore, true);
    assert.equal(page2.nextCursor, 'MF-ROSTER-0100');

    const page3 = await loadNextPatientPage({ state: page2, fetchPage });
    assert.equal(page3.patients.length, 125);
    assert.equal(page3.pagesLoaded, 3);
    assert.equal(page3.hasMore, false);
    assert.equal(page3.nextCursor, null);
    assert.deepEqual(calls, [null, 'MF-ROSTER-0050', 'MF-ROSTER-0100']);

    // Verify zero duplicate IDs and full coverage of all 125 IDs
    const uniqueIds = new Set(page3.patients.map((p) => p.id));
    assert.equal(uniqueIds.size, 125);
    assert.equal(page3.patients[124].id, 'MF-ROSTER-0125');

    // Calling loadNextPatientPage after end-of-list is a no-op
    const extraCallCountBefore = calls.length;
    const afterEnd = await loadNextPatientPage({ state: page3, fetchPage });
    assert.equal(calls.length, extraCallCountBefore);
    assert.equal(afterEnd.patients.length, 125);

    // Refreshing loaded pages preserves page depth and ensures records beyond page 1 when requested
    const refreshed = await refreshLoadedPatientPages({
      pagesToLoad: 1,
      fetchPage,
      ensurePatientId: 'MF-ROSTER-0122',
      fetchPatientById: async (id) => roster.find((p) => p.id === id) ?? null,
    });
    assert.equal(refreshed.patients.length, 51);
    assert.ok(refreshed.patients.some((p) => p.id === 'MF-ROSTER-0122'));
  });

  it('4. Renders loading, empty, error, and pagination footer states accurately', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(PatientManagementView, {
        patients: [],
        patientsLoading: true,
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onOpenAddPatient: () => {},
        onEditPatient: () => {},
      })
    );
    assert.match(loadingHtml, /aria-busy="true"/);

    const emptyHtml = renderToStaticMarkup(
      React.createElement(PatientManagementView, {
        patients: [],
        patientsLoading: false,
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onOpenAddPatient: () => {},
        onEditPatient: () => {},
      })
    );
    assert.match(emptyHtml, /No sample patients are currently saved in this clinic\./);
    assert.match(emptyHtml, /Add First Sample Patient/);

    // Filter empty state when more Firestore pages remain unloaded must offer Load More Patients
    const archivedOnly = [
      makeFictionalPatient({
        id: 'MF-ARCH-ONLY',
        name: 'Archived Page One',
        recordStatus: 'archived',
      }),
    ];
    const emptyWithMorePagesHtml = renderToStaticMarkup(
      React.createElement(PatientManagementView, {
        patients: archivedOnly,
        hasMorePatients: true,
        onLoadMorePatients: () => {},
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onOpenAddPatient: () => {},
        onEditPatient: () => {},
      })
    );
    assert.match(
      emptyWithMorePagesHtml,
      /Additional records exist in Cloud Firestore\./
    );
    assert.match(emptyWithMorePagesHtml, /Load More Patients/);

    const errorWithMoreHtml = renderToStaticMarkup(
      React.createElement(PatientManagementView, {
        patients: [makeFictionalPatient()],
        patientsError: 'Unable to load patients from Cloud Firestore.',
        hasMorePatients: true,
        onRetryLoadPatients: () => {},
        onLoadMorePatients: () => {},
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onOpenAddPatient: () => {},
        onEditPatient: () => {},
      })
    );
    assert.match(errorWithMoreHtml, /role="alert"/);
    assert.match(errorWithMoreHtml, /Unable to load patients from Cloud Firestore\./);
    assert.match(errorWithMoreHtml, /Retry/);
    assert.match(errorWithMoreHtml, /Load More Patients/);

    const endOfListHtml = renderToStaticMarkup(
      React.createElement(PatientManagementView, {
        patients: [makeFictionalPatient()],
        hasMorePatients: false,
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onOpenAddPatient: () => {},
        onEditPatient: () => {},
      })
    );
    assert.match(endOfListHtml, /End of patient list · All 1 patient records loaded/);
  });

  it('5. Displays archive metadata, confirmation dialog, and prevents duplicate in-flight submissions', async () => {
    const formatted = formatPatientArchiveTimestamp('2026-12-15T18:45:00.000Z');
    assert.equal(formatted, '2026-12-15 18:45 UTC');

    const actorYou = resolvePatientArchiveActorLabel(
      'clinician-uid-1',
      MEMBER_DIRECTORY,
      'clinician-uid-1'
    );
    assert.equal(actorYou, 'Dr. Elena Rostova (You)');

    const actorOther = resolvePatientArchiveActorLabel(
      'owner-uid-1',
      MEMBER_DIRECTORY,
      'clinician-uid-1'
    );
    assert.equal(actorOther, 'Dr. Jordan Patel');

    const archivedPatient = makeFictionalPatient({
      id: 'MF-ARCH-META',
      name: 'Archived Metadata Patient',
      recordStatus: 'archived',
      archivedAt: '2026-12-15T18:45:00.000Z',
      archivedByUid: 'clinician-uid-1',
    });

    const sampleApt: Appointment = {
      id: 'APT-101',
      patientId: archivedPatient.id,
      patientName: archivedPatient.name,
      doctorName: 'Dr. Elena Rostova',
      type: 'Routine Follow-Up',
      date: '2026-12-28',
      time: '09:30',
      repeatFrequency: 'One-time',
      status: 'Scheduled',
      reminderStatus: 'Pending',
      notes: 'Fictional follow-up note',
    };
    const sampleCheckIn: CheckInSubmission = {
      id: 'CHK-101',
      patientId: archivedPatient.id,
      patientName: archivedPatient.name,
      submittedAt: '2026-12-14 10:00 UTC',
      feeling: 'Feeling well',
      concernsForDoctor: 'None',
      completedCareTasks: 'Yes, all tasks',
      contactRequested: false,
      preferredContactMethod: 'No Contact Needed',
      lastScheduledVisit: '2026-11-12',
      customAnswers: {},
      reviewStatus: 'Awaiting Clinic Review',
    };

    const profileHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient: archivedPatient,
        allPatients: [archivedPatient],
        appointments: [sampleApt],
        checkIns: [sampleCheckIn],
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
    assert.match(profileHtml, /Archived: 2026-12-15 18:45 UTC/);
    assert.match(profileHtml, /By: Dr\. Elena Rostova \(You\)/);
    assert.match(profileHtml, /Restore Patient/);
    // Preserves appointments, check-ins, notes, and timeline
    assert.match(profileHtml, /Routine Follow-Up/);
    assert.match(profileHtml, /Mark Reviewed/);
    assert.match(profileHtml, /Clinician Coordination Notes/);
    assert.match(profileHtml, /Follow-Up Timeline/);

    // Confirmation dialog renders warning & busy states
    const confirmHtml = renderToStaticMarkup(
      React.createElement(ConfirmDialog, {
        isOpen: true,
        title: 'Archive Patient Record',
        message: 'Archive Archived Metadata Patient?',
        confirmLabel: 'Archive Patient',
        tone: 'warning',
        isBusy: true,
        onConfirm: () => {},
        onCancel: () => {},
      })
    );
    assert.match(confirmHtml, /role="dialog"/);
    assert.match(confirmHtml, /Archive Patient Record/);
    assert.match(confirmHtml, /Processing\.\.\./);

    // Guarded lifecycle lock prevents concurrent duplicate archive/restore mutations
    const actionLock = { current: false };
    let executions = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const firstRun = runGuardedLifecycleAction({
      actionLock,
      execute: async () => {
        executions += 1;
        await gate;
        return 'ok';
      },
    });
    const duplicateRun = await runGuardedLifecycleAction({
      actionLock,
      execute: async () => {
        executions += 1;
        return 'duplicate';
      },
    });
    assert.equal(duplicateRun.executed, false);
    release();
    const completedFirst = await firstRun;
    assert.equal(completedFirst.executed, true);
    assert.equal(completedFirst.result, 'ok');
    assert.equal(executions, 1);
    assert.equal(actionLock.current, false);
  });

  it('6. Preserves architectural boundaries: cursor queries in clinicService, no limit(100) patient listener, and reuses Phase 6B.2 helpers', () => {
    const initial = createInitialPatientPaginationState();
    assert.equal(initial.loadingInitial, true);
    assert.deepEqual(initial.patients, []);

    // Confirm clinicService uses cursor-based pagination over documentId()
    assert.match(clinicServiceTs, /export async function fetchPatientsPage/);
    assert.match(clinicServiceTs, /orderBy\(documentId\(\)\)/);
    assert.match(clinicServiceTs, /startAfter\(params\.cursor\)/);
    assert.match(clinicServiceTs, /limit\(pageSize \+ 1\)/);

    // Confirm App.tsx no longer uses limit(100) snapshot on patients and uses Phase 6B.2 service helpers
    assert.doesNotMatch(
      appTsx,
      /collection\(db,\s*'patients'\)[\s\S]{0,120}limit\(100\)/
    );
    assert.match(appTsx, /fetchPatientsPage/);
    assert.match(appTsx, /fetchPatientById/);
    assert.match(appTsx, /archivePatientDoc/);
    assert.match(appTsx, /restorePatientDoc/);
    assert.match(appTsx, /canArchiveOrRestorePatient/);
    assert.match(appTsx, /refreshPatientsAfterMutation/);

    // Confirm UI components reuse helpers and have zero direct Firestore SDK imports or delete buttons
    for (const source of [patientManagementTsx, patientProfileTsx]) {
      assert.doesNotMatch(source, /firebase\/firestore/);
      assert.doesNotMatch(source, /deletePatient/i);
    }
  });
});
