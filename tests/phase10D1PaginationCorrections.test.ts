import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createInitialCursorPageState,
  loadFirstCursorPage,
  loadNextCursorPage,
  resetCursorPageForFilter,
  type CursorPageCache,
} from '../src/utils/collectionPagination.ts';
import {
  createInitialPortalReviewState,
  runLoadPendingSubmissionsPage,
} from '../src/utils/portalReviewController.ts';
import { DashboardView } from '../src/components/DashboardView.tsx';
import { FollowUpSchedulerView } from '../src/components/FollowUpSchedulerView.tsx';
import { PatientCheckInView } from '../src/components/PatientCheckInView.tsx';
import { PatientManagementView } from '../src/components/PatientManagementView.tsx';
import { PatientPortalView } from '../src/components/PatientPortalView.tsx';
import { PatientProfileView } from '../src/components/PatientProfileView.tsx';
import { PortalReviewView } from '../src/components/PortalReviewView.tsx';
import {
  createStaffInvitation,
  listTeamOverview,
} from '../server/staffService.ts';
import {
  listPendingPortalSubmissionsPage,
  PortalServiceError,
} from '../server/portalService.ts';
import type {
  DecodedFirestoreDocument,
  FirestoreRestClient,
  FirestoreRunQueryOptions,
} from '../server/firestoreRest.ts';
import type {
  ActivityItem,
  Appointment,
  CheckInSubmission,
  Patient,
  PortalInvitation,
  PortalSubmission,
} from '../src/types.ts';

const VALID_TOKEN = 'valid-firebase-id-token-placeholder-0001';
const CLINIC_A = 'clinic-alpha';
const CLINIC_B = 'clinic-bravo';
const OWNER_UID = 'owner-uid-001';

function sha(ch: string, idx = 0): string {
  const suffix = idx.toString(16).padStart(4, '0');
  return ch.repeat(60) + suffix;
}

function makePatient(id = 'PAT-001', clinicId = CLINIC_A): Patient {
  return {
    id,
    clinicId,
    name: 'Test Patient',
    age: 42,
    phone: '555-0100',
    email: 'patient@example.test',
    careCategory: 'Type 2 Diabetes Care',
    assignedDoctorId: 'DOC-001',
    assignedDoctorName: 'Dr. Test',
    status: 'Upcoming',
    lastAppointment: '2026-05-01',
    nextFollowUp: '2026-06-15',
    preferredChannel: 'Portal',
    reminderOptIn: false,
    clinicNotes: [],
  };
}

function makeAppointment(
  id: string,
  date: string,
  status: Appointment['status'] = 'Scheduled',
  clinicId = CLINIC_A
): Appointment {
  return {
    id,
    clinicId,
    patientId: 'PAT-001',
    patientName: 'Test Patient',
    doctorId: 'DOC-001',
    doctorName: 'Dr. Test',
    date,
    time: '09:00 AM',
    type: 'Routine Follow-Up',
    repeatFrequency: 'One-time',
    reminderStatus: 'Scheduled',
    status,
    notes: '',
  };
}

function makeCheckIn(id: string, submittedAt: string): CheckInSubmission {
  return {
    id,
    patientId: 'PAT-001',
    patientName: 'Test Patient',
    submittedAt,
    feeling: 'Feeling well',
    concernsForDoctor: '',
    completedCareTasks: 'Yes, all tasks',
    contactRequested: false,
    preferredContactMethod: 'No Contact Needed',
    lastScheduledVisit: '2026-05-01',
    customAnswers: {},
    reviewStatus: 'Awaiting Clinic Review',
    source: 'patient-portal',
  };
}

function makeInvitation(
  id: string,
  status: PortalInvitation['status'],
  expiresAt = '2027-01-01T00:00:00.000Z'
): PortalInvitation {
  return {
    id,
    clinicId: CLINIC_A,
    clinicName: 'Alpha Care Clinic',
    patientId: 'PAT-001',
    patientName: 'Test Patient',
    appointmentId: 'APT-001',
    appointmentDate: '2026-06-15',
    appointmentTime: '09:00 AM',
    doctorName: 'Dr. Test',
    tokenHash: sha('a', 1),
    status,
    expiresAt,
    createdAtLabel: '2026-05-01 09:00 UTC',
    createdByUid: OWNER_UID,
    createdByName: 'Clinic Owner',
    questionnaire: [],
  };
}

function makeActivity(id: string, patientId = 'PAT-001'): ActivityItem {
  return {
    id,
    clinicId: CLINIC_A,
    patientId,
    timestamp: '2026-05-01 10:00 UTC',
    type: 'note',
    title: 'Follow-up note added',
    detail: 'Confirmed next visit window.',
    createdByUid: OWNER_UID,
  };
}

function makeSubmission(tokenHash: string, clinicId = CLINIC_A, contactRequested = false): PortalSubmission {
  return {
    tokenHash,
    clinicId,
    feeling: 'Minor concerns',
    concernsForDoctor: 'Question about schedule',
    completedCareTasks: 'Partially completed',
    contactRequested,
    preferredContactMethod: contactRequested ? 'Phone Call' : 'No Contact Needed',
    additionalNotes: '',
    importStatus: 'pending',
    submittedAt: '2026-05-02T10:00:00.000Z',
    createdAt: '2026-05-02T10:00:00.000Z',
  };
}

function createFakeRest(handlers: {
  getDocument?: (docPath: string) => Promise<DecodedFirestoreDocument | null>;
  runQuery?: (options: FirestoreRunQueryOptions) => Promise<Array<DecodedFirestoreDocument>>;
  commitWrites?: () => Promise<void>;
}): FirestoreRestClient & { queries: FirestoreRunQueryOptions[] } {
  const queries: FirestoreRunQueryOptions[] = [];
  return {
    projectId: 'test-project',
    databaseId: '(default)',
    queries,
    async getDocument<T = Record<string, unknown>>(docPath: string) {
      if (handlers.getDocument) {
        return (await handlers.getDocument(docPath)) as DecodedFirestoreDocument<T> | null;
      }
      if (docPath === `clinics/${CLINIC_A}/members/${OWNER_UID}`) {
        return {
          name: `projects/test-project/databases/(default)/documents/${docPath}`,
          id: OWNER_UID,
          data: {
            uid: OWNER_UID,
            clinicId: CLINIC_A,
            displayName: 'Clinic Owner',
            email: 'owner@clinic.test',
            role: 'clinician',
            status: 'active',
          } as T,
        };
      }
      if (docPath === `clinics/${CLINIC_A}`) {
        return {
          name: `projects/test-project/databases/(default)/documents/${docPath}`,
          id: CLINIC_A,
          data: {
            clinicName: 'Alpha Care Clinic',
            ownerUid: OWNER_UID,
          } as T,
        };
      }
      return null;
    },
    async runQuery<T = Record<string, unknown>>(options: FirestoreRunQueryOptions) {
      queries.push(options);
      if (handlers.runQuery) {
        return (await handlers.runQuery(options)) as Array<DecodedFirestoreDocument<T>>;
      }
      return [];
    },
    async commitWrites() {
      if (handlers.commitWrites) {
        await handlers.commitWrites();
      }
    },
  };
}

describe('Phase 10D.1 Pagination and Data Reliability Corrections', () => {
  it('1. Filters appointments across multiple cursor pages and resets cache on filter change', async () => {
    const allAppointments = [
      makeAppointment('APT-01', '2026-05-01', 'Scheduled'),
      makeAppointment('APT-02', '2026-05-02', 'Completed'),
      makeAppointment('APT-03', '2026-05-03', 'Scheduled'),
      makeAppointment('APT-04', '2026-05-04', 'Scheduled'),
    ];
    const compareDesc = (a: Appointment, b: Appointment) =>
      b.date.localeCompare(a.date) || a.id.localeCompare(b.id);

    const cache: CursorPageCache<Appointment, number> = new Map();
    const fetchFiltered = async (cursor: number | null, status?: Appointment['status']) => {
      const matching = status
        ? allAppointments.filter((a) => a.status === status)
        : allAppointments;
      const start = cursor ?? 0;
      const slice = matching.slice(start, start + 2);
      const hasMore = start + 2 < matching.length;
      return { items: slice, hasMore, nextCursor: hasMore ? start + 2 : null };
    };

    const initial = createInitialCursorPageState<Appointment, number>(`${CLINIC_A}:Scheduled`);
    const page1 = await loadFirstCursorPage({
      state: initial,
      filterKey: `${CLINIC_A}:Scheduled`,
      cache,
      requiredClinicId: CLINIC_A,
      compareFn: compareDesc,
      fetchPage: (cursor) => fetchFiltered(cursor, 'Scheduled'),
    });
    assert.deepEqual(
      page1.items.map((a) => a.id),
      ['APT-03', 'APT-01']
    );
    assert.equal(page1.hasMore, true);

    const page2 = await loadNextCursorPage({
      state: page1,
      cache,
      requiredClinicId: CLINIC_A,
      compareFn: compareDesc,
      fetchPage: (cursor) => fetchFiltered(cursor, 'Scheduled'),
    });
    assert.deepEqual(
      page2.items.map((a) => a.id),
      ['APT-04']
    );
    assert.equal(page2.hasMore, false);

    // Switching filter resets page history & cache cleanly
    const reset = resetCursorPageForFilter(page2, `${CLINIC_A}:Completed`);
    assert.equal(reset.pageIndex, 0);
    assert.deepEqual(reset.items, []);
    assert.deepEqual(reset.pageCursors, [null]);
    const completedPage1 = await loadFirstCursorPage({
      state: reset,
      filterKey: `${CLINIC_A}:Completed`,
      cache,
      requiredClinicId: CLINIC_A,
      compareFn: compareDesc,
      fetchPage: (cursor) => fetchFiltered(cursor, 'Completed'),
    });
    assert.deepEqual(
      completedPage1.items.map((a) => a.id),
      ['APT-02']
    );
    assert.equal(cache.size, 1);
  });

  it('2. Renders honest loaded/page-local labels on Scheduler, Check-In, Portal, and Portal Review views', () => {
    const schedulerHtml = renderToStaticMarkup(
      React.createElement(FollowUpSchedulerView, {
        patients: [makePatient()],
        appointments: [makeAppointment('APT-01', '2026-05-01')],
        clinicId: CLINIC_A,
        appointmentsTruncated: true,
        loadAppointmentsPage: async () => ({ items: [], hasMore: false, nextCursor: null }),
        onCreateAppointment: () => {},
        onUpdateReminder: () => {},
        onCompleteAppointment: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onSelectPatient: () => {},
      })
    );
    assert.match(schedulerHtml, /More than 100 appointments exist in Firestore/);
    assert.match(schedulerHtml, /Browse All Pages/);

    const checkInHtml = renderToStaticMarkup(
      React.createElement(PatientCheckInView, {
        patients: [makePatient()],
        checkIns: [makeCheckIn('CHK-01', '2026-05-01 09:00 UTC')],
        questions: [],
        clinicName: 'Alpha Care',
        clinicId: CLINIC_A,
        checkInsTruncated: true,
        loadCheckInsPage: async () => ({ items: [], hasMore: false, nextCursor: null }),
        onSubmitCheckIn: () => {},
        onMarkReviewed: () => {},
        onSelectPatient: () => {},
      })
    );
    assert.match(checkInHtml, /Submitted Check-Ins \(1 loaded\)/);

    const portalHtml = renderToStaticMarkup(
      React.createElement(PatientPortalView, {
        clinicId: CLINIC_A,
        clinicName: 'Alpha Care',
        patients: [makePatient()],
        appointments: [makeAppointment('APT-01', '2026-05-01')],
        invitations: [makeInvitation('INV-01', 'Created')],
        checkIns: [],
        invitationsTruncated: true,
        loadInvitationsPage: async () => ({ items: [], hasMore: false, nextCursor: null }),
        onCreateInvitation: async () => null,
        onRevokeInvitation: async () => {},
        onMarkReviewed: () => {},
        onSelectPatient: () => {},
        onPreviewPortalToken: () => {},
      })
    );
    assert.match(portalHtml, /Active Links \(loaded\)/);
    assert.match(portalHtml, /Check-In Invitations \(1 in loaded window\)/);

    const reviewState = {
      ...createInitialPortalReviewState(),
      submissions: [makeSubmission(sha('b', 1), CLINIC_A, true)],
      selectedTokenHash: sha('b', 1),
      hasMore: true,
      nextCursor: sha('b', 1),
      pageIndex: 0,
      pageCursors: [null],
    };
    const reviewHtml = renderToStaticMarkup(
      React.createElement(PortalReviewView, {
        clinicId: CLINIC_A,
        clinicName: 'Alpha Care',
        isAuthorizedClinician: true,
        initialState: reviewState,
      })
    );
    assert.match(reviewHtml, /More pending patient submissions exist beyond this page/);
    assert.match(reviewHtml, /page-local/);
  });

  it('3. Keeps sorting consistent inside each cursor page without duplicate records', async () => {
    const rawItems = [
      makeAppointment('APT-10', '2026-05-02'),
      makeAppointment('APT-10', '2026-05-02'),
      makeAppointment('APT-11', '2026-05-09'),
      makeAppointment('APT-09', '2026-05-09'),
    ];
    const compareDesc = (a: Appointment, b: Appointment) =>
      b.date.localeCompare(a.date) || a.id.localeCompare(b.id);

    const state = await loadFirstCursorPage({
      state: createInitialCursorPageState<Appointment, string>(`${CLINIC_A}:all`),
      filterKey: `${CLINIC_A}:all`,
      cache: new Map(),
      requiredClinicId: CLINIC_A,
      compareFn: compareDesc,
      fetchPage: async () => ({ items: rawItems, hasMore: false, nextCursor: null }),
    });
    assert.deepEqual(
      state.items.map((i) => i.id),
      ['APT-09', 'APT-11', 'APT-10']
    );
  });

  it('4. Paginates backend listTeamOverview members & invitations and listPendingPortalSubmissionsPage', async () => {
    const memberDocs: DecodedFirestoreDocument[] = ['m-01', 'm-02', 'm-03'].map((id) => ({
      name: `projects/test-project/databases/(default)/documents/clinics/${CLINIC_A}/members/${id}`,
      id,
      data: {
        uid: id,
        clinicId: CLINIC_A,
        email: `${id}@clinic.test`,
        displayName: `Member ${id}`,
        role: 'staff',
        status: 'active',
      },
    }));
    const invDocs: DecodedFirestoreDocument[] = ['inv-01', 'inv-02', 'inv-03'].map((id, i) => ({
      name: `projects/test-project/databases/(default)/documents/clinics/${CLINIC_A}/staffInvitations/${id}`,
      id,
      data: {
        id,
        clinicId: CLINIC_A,
        clinicName: 'Alpha Care Clinic',
        invitedEmail: `${id}@clinic.test`,
        role: 'staff',
        status: 'Pending',
        expiresAt: '2027-01-01T00:00:00.000Z',
        createdAtLabel: `2026-05-0${i + 1} 09:00 UTC`,
        invitedByUid: OWNER_UID,
        invitedByName: 'Clinic Owner',
      },
    }));
    const subDocs: DecodedFirestoreDocument[] = [sha('c', 1), sha('c', 2), sha('c', 3)].map(
      (hash, i) => ({
        name: `projects/test-project/databases/(default)/documents/clinics/${CLINIC_A}/portalSubmissions/${hash}`,
        id: hash,
        data: makeSubmission(hash, CLINIC_A, i === 0) as unknown as Record<string, unknown>,
      })
    );

    const rest = createFakeRest({
      runQuery: async (opts) => {
        const source =
          opts.collectionId === 'members'
            ? memberDocs
            : opts.collectionId === 'staffInvitations'
            ? invDocs
            : subDocs;
        const startRef = opts.startAfter?.[0];
        let startIdx = 0;
        if (startRef && typeof startRef === 'object' && '__firestoreReferenceValue' in startRef) {
          const refPath = startRef.__firestoreReferenceValue;
          const lastIdx = source.findIndex((d) => d.name === refPath);
          startIdx = lastIdx >= 0 ? lastIdx + 1 : source.length;
        }
        return source.slice(startIdx, startIdx + (opts.limit ?? source.length));
      },
    });

    const teamPage1 = await listTeamOverview(rest, {
      clinicId: CLINIC_A,
      uid: OWNER_UID,
      idToken: VALID_TOKEN,
      membersLimit: 2,
      invitationsLimit: 2,
    });
    assert.equal(teamPage1.members.length, 2);
    assert.equal(teamPage1.membersHasMore, true);
    assert.equal(teamPage1.membersNextCursor, 'm-02');
    assert.equal(teamPage1.membersTruncated, true);
    assert.equal(teamPage1.invitations.length, 2);
    assert.equal(teamPage1.invitationsHasMore, true);
    assert.equal(teamPage1.invitationsNextCursor, 'inv-02');

    const teamPage2 = await listTeamOverview(rest, {
      clinicId: CLINIC_A,
      uid: OWNER_UID,
      idToken: VALID_TOKEN,
      membersLimit: 2,
      membersCursor: teamPage1.membersNextCursor,
      invitationsLimit: 2,
      invitationsCursor: teamPage1.invitationsNextCursor,
    });
    assert.deepEqual(
      teamPage2.members.map((m) => m.uid),
      ['m-03']
    );
    assert.equal(teamPage2.membersHasMore, false);
    assert.equal(teamPage2.membersNextCursor, null);
    assert.deepEqual(
      teamPage2.invitations.map((i) => i.id),
      ['inv-03']
    );
    assert.equal(teamPage2.invitationsHasMore, false);

    const subPage1 = await listPendingPortalSubmissionsPage(rest, {
      clinicId: CLINIC_A,
      uid: OWNER_UID,
      idToken: VALID_TOKEN,
      pageSize: 2,
    });
    assert.equal(subPage1.submissions.length, 2);
    assert.equal(subPage1.hasMore, true);
    assert.equal(subPage1.nextCursor, sha('c', 2));

    const subPage2 = await listPendingPortalSubmissionsPage(rest, {
      clinicId: CLINIC_A,
      uid: OWNER_UID,
      idToken: VALID_TOKEN,
      pageSize: 2,
      cursor: subPage1.nextCursor,
    });
    assert.equal(subPage2.submissions.length, 1);
    assert.equal(subPage2.hasMore, false);
    assert.equal(subPage2.nextCursor, null);
  });

  it('5. Handles empty backend result sets cleanly', async () => {
    const rest = createFakeRest({ runQuery: async () => [] });
    const team = await listTeamOverview(rest, {
      clinicId: CLINIC_A,
      uid: OWNER_UID,
      idToken: VALID_TOKEN,
    });
    assert.deepEqual(team.members, []);
    assert.deepEqual(team.invitations, []);
    assert.equal(team.membersHasMore, false);
    assert.equal(team.membersNextCursor, null);
    assert.equal(team.invitationsHasMore, false);
    assert.equal(team.invitationsNextCursor, null);

    const pending = await listPendingPortalSubmissionsPage(rest, {
      clinicId: CLINIC_A,
      uid: OWNER_UID,
      idToken: VALID_TOKEN,
    });
    assert.deepEqual(pending.submissions, []);
    assert.equal(pending.hasMore, false);
    assert.equal(pending.nextCursor, null);
    assert.equal(pending.truncated, false);
  });

  it('6. Displays activitiesTruncated warnings in DashboardView and PatientProfileView', () => {
    const dashboardHtml = renderToStaticMarkup(
      React.createElement(DashboardView, {
        patients: [makePatient()],
        appointments: [],
        checkIns: [],
        activities: [makeActivity('ACT-1')],
        activitiesTruncated: true,
        onNavigate: () => {},
        onSelectPatient: () => {},
        onOpenAddPatient: () => {},
        onMarkCheckInReviewed: () => {},
        onResolveContactRequest: () => {},
      })
    );
    assert.match(dashboardHtml, /Only the first 50 activity records are loaded/);

    const profileHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient: makePatient(),
        allPatients: [makePatient()],
        appointments: [],
        checkIns: [],
        activities: [makeActivity('ACT-1')],
        activitiesTruncated: true,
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
    assert.match(profileHtml, /Only the first 50 clinic activity records are loaded/);
  });

  it('7. Displays membersTruncated warnings in PatientManagementView and PatientProfileView', () => {
    const patientsHtml = renderToStaticMarkup(
      React.createElement(PatientManagementView, {
        patients: [makePatient()],
        membersTruncated: true,
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onOpenAddPatient: () => {},
        onEditPatient: () => {},
      })
    );
    assert.match(patientsHtml, /More than 100 clinic members exist/);

    const profileHtml = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient: makePatient(),
        allPatients: [makePatient()],
        appointments: [],
        checkIns: [],
        membersTruncated: true,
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
    assert.match(profileHtml, /Member directory exceeds 100 loaded records/);
  });

  it('8. Enforces clinic isolation on backend pages and blocks cross-clinic cursor injection', async () => {
    const validHash = sha('d', 1);
    const rest = createFakeRest({
      runQuery: async (opts) => {
        if (opts.collectionId === 'members') {
          return [
            {
              name: `projects/test-project/databases/(default)/documents/clinics/${CLINIC_B}/members/foreign-user`,
              id: 'foreign-user',
              data: { uid: 'foreign-user', clinicId: CLINIC_B, email: 'bad@other.test', status: 'active' },
            },
          ];
        }
        return [
          {
            name: `projects/test-project/databases/(default)/documents/clinics/${CLINIC_B}/portalSubmissions/${validHash}`,
            id: validHash,
            data: makeSubmission(validHash, CLINIC_B) as unknown as Record<string, unknown>,
          },
        ];
      },
    });

    const team = await listTeamOverview(rest, {
      clinicId: CLINIC_A,
      uid: OWNER_UID,
      idToken: VALID_TOKEN,
    });
    assert.equal(team.members.length, 0);

    const pending = await listPendingPortalSubmissionsPage(rest, {
      clinicId: CLINIC_A,
      uid: OWNER_UID,
      idToken: VALID_TOKEN,
    });
    assert.equal(pending.submissions.length, 0);

    // Path traversal / cross-clinic full resource path cursors are rejected with 400
    await assert.rejects(
      () =>
        listTeamOverview(rest, {
          clinicId: CLINIC_A,
          uid: OWNER_UID,
          idToken: VALID_TOKEN,
          membersCursor: `clinics/${CLINIC_B}/members/u1`,
        }),
      (err: unknown) => err instanceof PortalServiceError && err.statusCode === 400 && err.code === 'INVALID_CURSOR'
    );

    await assert.rejects(
      () =>
        listPendingPortalSubmissionsPage(rest, {
          clinicId: CLINIC_A,
          uid: OWNER_UID,
          idToken: VALID_TOKEN,
          cursor: `clinics/${CLINIC_B}/portalSubmissions/${validHash}`,
        }),
      (err: unknown) => err instanceof PortalServiceError && err.statusCode === 400 && err.code === 'INVALID_CURSOR'
    );
  });

  it('9. Tracks cursor history and ignores stale responses in portal review pagination', async () => {
    let state = createInitialPortalReviewState();
    const updateState = (fn: (prev: typeof state) => typeof state) => {
      state = fn(state);
    };

    const page1 = await runLoadPendingSubmissionsPage({
      clinicId: CLINIC_A,
      isAuthorizedClinician: true,
      pageIndex: 0,
      cursor: null,
      fetchPendingPage: async () => ({
        submissions: [makeSubmission(sha('e', 1))],
        hasMore: true,
        nextCursor: sha('e', 1),
        truncated: true,
      }),
      updateState,
    });
    assert.ok(page1);
    assert.equal(state.pageIndex, 0);
    assert.equal(state.hasMore, true);
    assert.deepEqual(state.pageCursors, [null]);

    // Stale response should be discarded
    const staleResult = await runLoadPendingSubmissionsPage({
      clinicId: CLINIC_A,
      isAuthorizedClinician: true,
      pageIndex: 1,
      cursor: sha('e', 1),
      isStale: () => true,
      fetchPendingPage: async () => ({
        submissions: [makeSubmission(sha('e', 9))],
        hasMore: false,
        nextCursor: null,
        truncated: true,
      }),
      updateState,
    });
    assert.equal(staleResult, null);
    assert.equal(state.pageIndex, 0);
    assert.equal(state.submissions[0].tokenHash, sha('e', 1));
  });

  it('10. Fails explicitly on invalid limits and duplicate-scan safety cap exceeded', async () => {
    const rest = createFakeRest({
      runQuery: async (opts) => {
        // Always return limit docs so scanSubcollectionAll hits MAX_DUPLICATE_SCAN_PAGES
        const count = opts.limit ?? 101;
        return Array.from({ length: count }, (_, idx) => ({
          name: `projects/test-project/databases/(default)/documents/clinics/${CLINIC_A}/members/m-${opts.startAfter ? 'next-' : ''}${idx}`,
          id: `m-${Math.random().toString(36).slice(2, 10)}-${idx}`,
          data: {
            uid: `u-${idx}`,
            clinicId: CLINIC_A,
            email: `user-${idx}@clinic.test`,
            status: 'active',
          },
        }));
      },
    });

    await assert.rejects(
      () =>
        listTeamOverview(rest, {
          clinicId: CLINIC_A,
          uid: OWNER_UID,
          idToken: VALID_TOKEN,
          membersLimit: 0,
        }),
      (err: unknown) => err instanceof PortalServiceError && err.statusCode === 400 && err.code === 'INVALID_LIMIT'
    );

    await assert.rejects(
      () =>
        listPendingPortalSubmissionsPage(rest, {
          clinicId: CLINIC_A,
          uid: OWNER_UID,
          idToken: VALID_TOKEN,
          pageSize: -5,
        }),
      (err: unknown) => err instanceof PortalServiceError && err.statusCode === 400 && err.code === 'INVALID_LIMIT'
    );

    await assert.rejects(
      () =>
        createStaffInvitation(rest, {
          clinicId: CLINIC_A,
          uid: OWNER_UID,
          idToken: VALID_TOKEN,
          invitedEmail: 'new.staff@clinic.test',
          role: 'staff',
          expiresAt: '2027-01-01',
        }),
      (err: unknown) => err instanceof PortalServiceError && err.statusCode === 503 && err.code === 'SCAN_LIMIT_EXCEEDED'
    );
  });
});
