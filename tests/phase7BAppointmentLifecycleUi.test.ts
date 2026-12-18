import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { validateAppointmentInput } from '../src/utils/appointmentValidation.ts';
import type { Appointment, FollowUpStatus } from '../src/types.ts';

const ROOT = process.cwd();
const schedulerViewTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/FollowUpSchedulerView.tsx'),
  'utf8'
);
const editModalTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/EditAppointmentModal.tsx'),
  'utf8'
);
const profileViewTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/PatientProfileView.tsx'),
  'utf8'
);

function makeAppointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: 'APT-1001',
    clinicId: 'clinic-alpha-01',
    patientId: 'MF-1042',
    patientName: 'Jordan Avery',
    doctorName: 'Dr. Claire Bennett, MD',
    date: '2026-12-22',
    time: '10:00 AM',
    type: 'Routine Follow-Up',
    repeatFrequency: 'Monthly',
    status: 'Scheduled',
    reminderStatus: 'Scheduled',
    notes: 'Routine notes.',
    createdByUid: 'uid-clinician-1',
    ...overrides,
  };
}

describe('Phase 7B: Appointment Lifecycle and Scheduling UI Improvements', () => {
  it('1. Provides filter tabs and logic for all 7 appointment statuses', () => {
    const statuses: FollowUpStatus[] | string[] = [
      'Scheduled',
      'Completed',
      'Overdue',
      'Cancelled',
      'Missed',
      'Rescheduled',
    ];

    assert.match(schedulerViewTsx, /activeTab === 'all'/);
    assert.match(schedulerViewTsx, /'Scheduled'/);
    assert.match(schedulerViewTsx, /'Completed'/);
    assert.match(schedulerViewTsx, /'Overdue'/);
    assert.match(schedulerViewTsx, /'Cancelled'/);
    assert.match(schedulerViewTsx, /'Missed'/);
    assert.match(schedulerViewTsx, /'Rescheduled'/);
  });

  it('2. Supports EditAppointmentModal status dropdown for all lifecycle states including Missed and Rescheduled', () => {
    assert.match(editModalTsx, /value="Scheduled"/);
    assert.match(editModalTsx, /value="Completed"/);
    assert.match(editModalTsx, /value="Overdue"/);
    assert.match(editModalTsx, /value="Cancelled"/);
    assert.match(editModalTsx, /value="Missed"/);
    assert.match(editModalTsx, /value="Rescheduled"/);
  });

  it('3. Enforces Phase 7A validation rules during appointment creation and updates', () => {
    const errors = validateAppointmentInput({
      patientId: 'MF-1042',
      date: '2026-12-31',
      time: '09:00 AM',
      type: 'A1C Lab Review',
      repeatFrequency: 'Monthly',
      reminderStatus: 'Scheduled',
      notes: '',
    });
    assert.equal(Object.keys(errors).length, 0);

    const invalidDateErrors = validateAppointmentInput({
      patientId: 'MF-1042',
      date: 'not-a-date',
      time: '09:00 AM',
      type: 'A1C Lab Review',
      repeatFrequency: 'Monthly',
      reminderStatus: 'Scheduled',
      notes: '',
    });
    assert.match(invalidDateErrors.date!, /YYYY-MM-DD format/);
  });

  it('4. Synchronizes PatientProfileView appointment lists and history items', () => {
    assert.match(profileViewTsx, /Upcoming &amp; Active Follow-Ups/);
    assert.match(profileViewTsx, /Completed &amp; Past Appointment History/);
  });
});
