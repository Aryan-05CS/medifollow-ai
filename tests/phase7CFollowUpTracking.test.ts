import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DashboardView } from '../src/components/DashboardView.tsx';
import { FollowUpTrackingView } from '../src/components/FollowUpTrackingView.tsx';
import { PatientProfileView } from '../src/components/PatientProfileView.tsx';
import type { ActivityItem, Appointment, CheckInSubmission, Patient } from '../src/types.ts';
import {
  computeTrackingCategoryCounts,
  getRecentlyCompletedAppointments,
  hasAppointmentScheduledDatePassed,
  hasPatientFollowUpDatePassed,
  isAppointmentDueToday,
  isAppointmentMissed,
  isAppointmentOverdue,
  isAppointmentUpcoming,
  isPatientDueToday,
  isPatientMissed,
  isPatientOverdue,
  isPatientUpcoming,
  matchesTrackingCategory,
} from '../src/utils/followUpTracking.ts';
import {
  computePatientSyncAfterAppointmentChange,
  computePatientSyncAfterAppointmentCompletion,
} from '../src/utils/patientHelpers.ts';

const TODAY_ISO = '2026-12-15';
const ROOT = process.cwd();
const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
const firestoreRules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');

function makePatient(overrides: Partial<Patient> = {}): Patient {
  return {
    id: 'MF-7C-1',
    clinicId: 'clinic-alpha-01',
    name: 'Jordan Avery',
    age: 54,
    phone: '(555) 012-3456',
    email: 'jordan.avery@example.org',
    careCategory: 'Type 2 Diabetes Care',
    assignedDoctorId: 'DR-01',
    assignedDoctorName: 'Dr. Claire Bennett, MD',
    lastAppointment: '2026-12-01',
    nextFollowUp: '2026-12-22',
    status: 'Upcoming',
    preferredChannel: 'Phone',
    clinicNotes: [],
    recordStatus: 'active',
    ...overrides,
  };
}

function makeAppointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: 'APT-7C-1',
    clinicId: 'clinic-alpha-01',
    patientId: 'MF-7C-1',
    patientName: 'Jordan Avery',
    doctorName: 'Dr. Claire Bennett, MD',
    date: '2026-12-22',
    time: '10:30 AM',
    type: 'Routine Follow-Up',
    repeatFrequency: 'Monthly',
    status: 'Scheduled',
    reminderStatus: 'Scheduled',
    notes: '',
    ...overrides,
  };
}

describe('Phase 7C: Follow-Up Tracking and Overdue Appointment Management', () => {
  it('1. Identifies due today, upcoming, overdue, missed, and recently completed follow-ups without category duplication', () => {
    const dueTodayPatient = makePatient({
      id: 'MF-TODAY',
      name: 'Taylor Today',
      nextFollowUp: TODAY_ISO,
      status: 'Upcoming',
    });
    const upcomingPatient = makePatient({
      id: 'MF-UP',
      name: 'Sam Upcoming',
      nextFollowUp: '2026-12-22',
      status: 'Upcoming',
    });
    const overdueAptPatient = makePatient({
      id: 'MF-OVR-APT',
      name: 'Morgan OverdueApt',
      nextFollowUp: '2026-12-10',
      status: 'Upcoming',
    });
    const overdueDateOnlyPatient = makePatient({
      id: 'MF-OVR-PAT',
      name: 'Casey LegacyOverdue',
      nextFollowUp: '2026-12-09',
      status: 'Upcoming',
    });
    const missedPatient = makePatient({
      id: 'MF-MISSED',
      name: 'Alex Missed',
      nextFollowUp: null,
      status: 'Overdue',
    });
    const contactPatient = makePatient({
      id: 'MF-CONTACT',
      name: 'Jamie Contact',
      nextFollowUp: null,
      status: 'Contact Requested',
    });
    const completedPatient = makePatient({
      id: 'MF-DONE',
      name: 'Pat Completed',
      nextFollowUp: null,
      status: 'Completed',
    });

    const patients = [
      dueTodayPatient,
      upcomingPatient,
      overdueAptPatient,
      overdueDateOnlyPatient,
      missedPatient,
      contactPatient,
      completedPatient,
    ];

    const appointments: Appointment[] = [
      makeAppointment({
        id: 'APT-TODAY',
        patientId: 'MF-TODAY',
        patientName: 'Taylor Today',
        date: TODAY_ISO,
        status: 'Scheduled',
      }),
      makeAppointment({
        id: 'APT-UP',
        patientId: 'MF-UP',
        patientName: 'Sam Upcoming',
        date: '2026-12-22',
        status: 'Scheduled',
      }),
      makeAppointment({
        id: 'APT-OVR',
        patientId: 'MF-OVR-APT',
        patientName: 'Morgan OverdueApt',
        date: '2026-12-10',
        status: 'Scheduled',
      }),
      makeAppointment({
        id: 'APT-MISSED',
        patientId: 'MF-MISSED',
        patientName: 'Alex Missed',
        date: '2026-12-11',
        status: 'Missed',
      }),
      makeAppointment({
        id: 'APT-DONE',
        patientId: 'MF-DONE',
        patientName: 'Pat Completed',
        date: '2026-12-14',
        status: 'Completed',
        completedAt: '2026-12-14T16:30:00Z',
      }),
    ];

    // Due today patient is NOT duplicated into Upcoming or Overdue
    assert.equal(isPatientDueToday(dueTodayPatient, [appointments[0]], TODAY_ISO), true);
    assert.equal(isPatientUpcoming(dueTodayPatient, [appointments[0]], TODAY_ISO), false);
    assert.equal(isPatientOverdue(dueTodayPatient, [appointments[0]], TODAY_ISO), false);

    // Missed patient with null nextFollowUp is NOT falsely placed in Upcoming
    assert.equal(isPatientMissed(missedPatient, [appointments[3]]), true);
    assert.equal(isPatientUpcoming(missedPatient, [appointments[3]], TODAY_ISO), false);

    // Past scheduled appointment is flagged as scheduled-date-passed & overdue, never auto-converted to Missed
    assert.equal(hasAppointmentScheduledDatePassed(appointments[2], TODAY_ISO), true);
    assert.equal(isAppointmentOverdue(appointments[2], TODAY_ISO), true);
    assert.equal(isAppointmentMissed(appointments[2]), false);

    // Legacy patient with passed nextFollowUp and no appointment record is detected via patient date helper
    assert.equal(hasPatientFollowUpDatePassed(overdueDateOnlyPatient, TODAY_ISO), true);
    assert.equal(isPatientOverdue(overdueDateOnlyPatient, [], TODAY_ISO), true);

    const counts = computeTrackingCategoryCounts(patients, appointments, TODAY_ISO);
    assert.equal(counts.all, 7);
    assert.equal(counts.dueToday, 1);
    assert.equal(counts.upcoming, 1);
    assert.equal(counts.overdue, 3); // overdueAptPatient + overdueDateOnlyPatient + missedPatient(status Overdue)
    assert.equal(counts.missed, 1);
    assert.equal(counts.contactRequested, 1);
    assert.equal(counts.completed, 1);

    assert.equal(matchesTrackingCategory('Due Today', dueTodayPatient, appointments, TODAY_ISO), true);
    assert.equal(matchesTrackingCategory('Upcoming', dueTodayPatient, appointments, TODAY_ISO), false);

    const recentCompleted = getRecentlyCompletedAppointments(appointments, 5);
    assert.equal(recentCompleted.length, 1);
    assert.equal(recentCompleted[0].id, 'APT-DONE');
  });

  it('2. Distinguishes Completed, Cancelled, Missed, and Rescheduled appointments from Overdue', () => {
    const pastDate = '2026-12-08';
    const statuses = ['Completed', 'Cancelled', 'Missed', 'Rescheduled'] as const;
    for (const status of statuses) {
      const apt = makeAppointment({ date: pastDate, status });
      assert.equal(isAppointmentOverdue(apt, TODAY_ISO), false);
      assert.equal(isAppointmentDueToday(apt, TODAY_ISO), false);
      assert.equal(isAppointmentUpcoming(apt, TODAY_ISO), false);
      assert.equal(hasAppointmentScheduledDatePassed(apt, TODAY_ISO), false);
      assert.equal(isAppointmentMissed(apt), status === 'Missed');
    }
  });

  it('3. Synchronizes Patient.nextFollowUp and status accurately across multi-appointment completion, cancellation, rescheduling, and missed marking', () => {
    const patient = makePatient({
      id: 'MF-MULTI',
      status: 'Upcoming',
      nextFollowUp: '2026-12-16',
    });
    const aptSoon = makeAppointment({
      id: 'APT-SOON',
      patientId: 'MF-MULTI',
      date: '2026-12-16',
      status: 'Scheduled',
    });
    const aptLater = makeAppointment({
      id: 'APT-LATER',
      patientId: 'MF-MULTI',
      date: '2026-12-28',
      status: 'Scheduled',
    });

    // Completing aptSoon advances nextFollowUp to aptLater instead of null or stale date
    const afterCompleteOne = computePatientSyncAfterAppointmentCompletion({
      completedAppointment: { ...aptSoon, status: 'Completed' },
      nextAppointments: [{ ...aptSoon, status: 'Completed' }, aptLater],
      todayIso: TODAY_ISO,
    });
    assert.equal(afterCompleteOne.lastAppointment, TODAY_ISO);
    assert.equal(afterCompleteOne.nextFollowUp, '2026-12-28');
    assert.equal(afterCompleteOne.status, 'Upcoming');

    // Completing the final remaining appointment clears nextFollowUp to null
    const afterCompleteAll = computePatientSyncAfterAppointmentCompletion({
      completedAppointment: { ...aptLater, status: 'Completed' },
      nextAppointments: [
        { ...aptSoon, status: 'Completed' },
        { ...aptLater, status: 'Completed' },
      ],
      todayIso: TODAY_ISO,
    });
    assert.equal(afterCompleteAll.nextFollowUp, null);
    assert.equal(afterCompleteAll.status, 'Completed');

    // Cancelling aptSoon preserves unrelated future appointment aptLater
    const afterCancelOne = computePatientSyncAfterAppointmentChange({
      patientId: 'MF-MULTI',
      patients: [patient],
      nextAppointments: [{ ...aptSoon, status: 'Cancelled' }, aptLater],
      todayIso: TODAY_ISO,
    });
    assert.equal(afterCancelOne.nextFollowUp, '2026-12-28');
    assert.equal(afterCancelOne.status, 'Upcoming');

    // Rescheduling aptSoon to 2026-12-30 promotes aptLater (2026-12-28) as earliest nextFollowUp
    const afterReschedule = computePatientSyncAfterAppointmentChange({
      patientId: 'MF-MULTI',
      patients: [patient],
      nextAppointments: [{ ...aptSoon, date: '2026-12-30', status: 'Scheduled' }, aptLater],
      todayIso: TODAY_ISO,
    });
    assert.equal(afterReschedule.nextFollowUp, '2026-12-28');
    assert.equal(afterReschedule.status, 'Upcoming');

    // Marking sole appointment Missed clears nextFollowUp and moves patient out of Upcoming
    const afterMissedOnly = computePatientSyncAfterAppointmentChange({
      patientId: 'MF-MULTI',
      patients: [patient],
      nextAppointments: [{ ...aptSoon, status: 'Missed' }],
      todayIso: TODAY_ISO,
    });
    assert.equal(afterMissedOnly.nextFollowUp, null);
    assert.equal(afterMissedOnly.status, 'Overdue');
  });

  it('4. Renders PatientProfileView with full history categories, actor attribution, and follow-up date change logs', () => {
    const patient = makePatient({ id: 'MF-HIST', name: 'Elena Rostova' });
    const appointments: Appointment[] = [
      makeAppointment({
        id: 'APT-UPCOMING',
        patientId: 'MF-HIST',
        date: TODAY_ISO,
        status: 'Scheduled',
      }),
      makeAppointment({
        id: 'APT-COMP',
        patientId: 'MF-HIST',
        date: '2026-12-01',
        status: 'Completed',
        completedAt: '2026-12-01T14:20:00Z',
        completedByUid: 'uid-clinician-1',
      }),
      makeAppointment({
        id: 'APT-MISS',
        patientId: 'MF-HIST',
        date: '2026-11-20',
        status: 'Missed',
        updatedByUid: 'uid-staff-1',
      }),
      makeAppointment({
        id: 'APT-CANC',
        patientId: 'MF-HIST',
        date: '2026-11-10',
        status: 'Cancelled',
        cancelledAt: '2026-11-09T09:00:00Z',
        cancelledByUid: 'uid-staff-1',
        cancellationReason: 'Patient requested reschedule',
      }),
      makeAppointment({
        id: 'APT-RESCH',
        patientId: 'MF-HIST',
        date: '2026-11-05',
        status: 'Rescheduled',
      }),
    ];
    const activities: ActivityItem[] = [
      {
        id: 'ACT-7C-1',
        timestamp: '2026-12-12 09:15 AM',
        type: 'appointment',
        title: 'Follow-up date updated for Elena Rostova',
        detail: 'Changed date from 2026-12-14 to 2026-12-15 at 10:30 AM.',
        patientId: 'MF-HIST',
        createdByUid: 'uid-clinician-1',
      },
    ];
    const checkIns: CheckInSubmission[] = [];

    const html = renderToStaticMarkup(
      React.createElement(PatientProfileView, {
        patient,
        allPatients: [patient],
        appointments,
        checkIns,
        activities,
        todayIso: TODAY_ISO,
        currentUid: 'uid-clinician-1',
        memberDirectory: {
          'uid-clinician-1': { displayName: 'Dr. Claire Bennett' },
          'uid-staff-1': { displayName: 'Coordinator Maya Lin' },
        },
        onBackToList: () => {},
        onSelectPatient: () => {},
        onEditPatient: () => {},
        onAddNote: () => {},
        onScheduleForPatient: () => {},
        onCompleteAppointment: () => {},
        onMarkAppointmentMissed: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
        onMarkCheckInReviewed: () => {},
      })
    );

    assert.match(html, /Upcoming &amp; Active Follow-Ups \(1\)/);
    assert.match(html, /Completed &amp; Past Appointment History \(4\)/);
    assert.match(html, /DUE TODAY/);
    assert.match(html, /Previous \(4\)/);
    assert.match(html, /Completed \(1\)/);
    assert.match(html, /Missed \(1\)/);
    assert.match(html, /Cancelled \(1\)/);
    assert.match(html, /Rescheduled \(1\)/);
    assert.match(html, /Dr\. Claire Bennett \(You\)/);
    assert.match(html, /Coordinator Maya Lin/);
    assert.match(html, /Patient requested reschedule/);
    assert.match(html, /Follow-up date updated for Elena Rostova/);
  });

  it('5. Renders DashboardView and FollowUpTrackingView clearly distinguishing due today, passed dates, overdue, missed, and completed records', () => {
    const p1 = makePatient({
      id: 'MF-D1',
      name: 'Taylor Today',
      nextFollowUp: TODAY_ISO,
      status: 'Upcoming',
    });
    const p2 = makePatient({
      id: 'MF-D2',
      name: 'Morgan DatePassed',
      nextFollowUp: '2026-12-10',
      status: 'Upcoming',
    });
    const p3 = makePatient({
      id: 'MF-D3',
      name: 'Casey PatientDateOnly',
      nextFollowUp: '2026-12-08',
      status: 'Upcoming',
    });
    const p4 = makePatient({
      id: 'MF-D4',
      name: 'Alex Missed',
      nextFollowUp: null,
      status: 'Overdue',
    });

    const appointments: Appointment[] = [
      makeAppointment({
        id: 'A-1',
        patientId: 'MF-D1',
        patientName: 'Taylor Today',
        date: TODAY_ISO,
        status: 'Scheduled',
      }),
      makeAppointment({
        id: 'A-2',
        patientId: 'MF-D2',
        patientName: 'Morgan DatePassed',
        date: '2026-12-10',
        status: 'Scheduled',
      }),
      makeAppointment({
        id: 'A-4',
        patientId: 'MF-D4',
        patientName: 'Alex Missed',
        date: '2026-12-09',
        status: 'Missed',
      }),
      makeAppointment({
        id: 'A-5',
        patientId: 'MF-D1',
        patientName: 'Taylor Today',
        date: '2026-12-01',
        status: 'Completed',
      }),
    ];

    const dashboardHtml = renderToStaticMarkup(
      React.createElement(DashboardView, {
        patients: [p1, p2, p3, p4],
        appointments,
        checkIns: [],
        activities: [],
        todayIso: TODAY_ISO,
        onNavigate: () => {},
        onSelectPatient: () => {},
        onOpenAddPatient: () => {},
        onMarkCheckInReviewed: () => {},
        onResolveContactRequest: () => {},
      })
    );

    assert.match(dashboardHtml, /Due Today/);
    assert.match(dashboardHtml, /Overdue Follow-Ups/);
    assert.match(dashboardHtml, /Missed Appointments/);
    assert.match(dashboardHtml, /Recently Completed Follow-Ups/);
    assert.match(dashboardHtml, /Scheduled date passed \(2026-12-10\)/);
    assert.match(dashboardHtml, /Follow-up date passed \(2026-12-08\)/);
    assert.match(dashboardHtml, /Marked missed 2026-12-09/);
    assert.doesNotMatch(dashboardHtml, /urgent/i);

    const trackingHtml = renderToStaticMarkup(
      React.createElement(FollowUpTrackingView, {
        patients: [p1, p2, p3, p4],
        appointments,
        checkIns: [],
        doctors: [{ id: 'DR-01', name: 'Dr. Claire Bennett, MD', role: 'Clinician', specialty: 'Endocrinology', email: 'c@clinic.org' }],
        todayIso: TODAY_ISO,
        initialFilter: 'All',
        onSelectPatient: () => {},
        onScheduleForPatient: () => {},
        onUpdatePatientStatus: () => {},
        onResolveContactRequest: () => {},
        onMarkCheckInReviewedByPatient: () => {},
        onMarkAppointmentMissed: () => {},
        onEditAppointment: () => {},
        onDeleteAppointment: () => {},
      })
    );

    assert.match(trackingHtml, /Due Today \(1\)/);
    assert.match(trackingHtml, /Overdue \(3\)/);
    assert.match(trackingHtml, /Missed \(1\)/);
    assert.match(trackingHtml, /DUE TODAY/);
    assert.match(trackingHtml, /OVERDUE/);
    assert.match(trackingHtml, /MISSED/);
    assert.match(trackingHtml, /Mark Missed/);
  });

  it('6. Preserves confirmation dialog for Mark Missed, clinic isolation, and active membership security rules', () => {
    assert.match(appTsx, /const handleMarkAppointmentMissed = \(appointmentId: string\) =>/);
    assert.match(appTsx, /title: 'Mark Appointment Missed'/);
    assert.match(appTsx, /onMarkAppointmentMissed=\{handleMarkAppointmentMissed\}/);

    // Existing Firestore clinic isolation & active membership protections remain intact
    assert.match(firestoreRules, /match \/clinics\/\{clinicId\}/);
    assert.match(firestoreRules, /match \/appointments\/\{appointmentId\}/);
    assert.match(firestoreRules, /function isClinicMember\(clinicId\)/);
    assert.match(firestoreRules, /\.data\.status == 'active'/);
    assert.match(firestoreRules, /'Scheduled', 'Completed', 'Overdue', 'Cancelled', 'Missed', 'Rescheduled'/);
  });
});
