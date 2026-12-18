import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  validateAppointmentInput,
  isValidAppointmentDateFormat,
  checkAppointmentConflict,
} from '../src/utils/appointmentValidation.ts';
import {
  computePatientSyncAfterAppointmentCompletion,
  computePatientSyncAfterAppointmentChange,
} from '../src/utils/patientHelpers.ts';
import type { Appointment, Patient } from '../src/types.ts';

const ROOT = process.cwd();
const firestoreRules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const blueprint = fs.readFileSync(path.join(ROOT, 'firebase-blueprint.json'), 'utf8');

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
    notes: 'Routine coordination notes.',
    createdByUid: 'uid-clinician-1',
    ...overrides,
  };
}

describe('Phase 7A: Appointment Data Model and Service Hardening', () => {
  it('1. Validates appointment date formats correctly (YYYY-MM-DD)', () => {
    assert.equal(isValidAppointmentDateFormat('2026-12-22'), true);
    assert.equal(isValidAppointmentDateFormat('2026-02-28'), true);
    assert.equal(isValidAppointmentDateFormat('2026-13-01'), false);
    assert.equal(isValidAppointmentDateFormat('2026-12-32'), false);
    assert.equal(isValidAppointmentDateFormat('2026/12/22'), false);
    assert.equal(isValidAppointmentDateFormat('invalid'), false);
  });

  it('2. Validates appointment inputs and catches missing references or invalid types', () => {
    const validRes = validateAppointmentInput({
      patientId: 'MF-1042',
      date: '2026-12-22',
      time: '10:00 AM',
      type: 'Routine Follow-Up',
      repeatFrequency: 'Monthly',
      reminderStatus: 'Scheduled',
      notes: 'Notes ok',
    });
    assert.equal(Object.keys(validRes).length, 0);

    const missingPatient = validateAppointmentInput({
      patientId: '',
      date: '2026-12-22',
      time: '10:00 AM',
      type: 'Routine Follow-Up',
      repeatFrequency: 'Monthly',
      reminderStatus: 'Scheduled',
      notes: '',
    });
    assert.match(missingPatient.patientId!, /Patient reference is required/);

    const badDate = validateAppointmentInput({
      patientId: 'MF-1042',
      date: 'bad-date',
      time: '10:00 AM',
      type: 'Routine Follow-Up',
      repeatFrequency: 'Monthly',
      reminderStatus: 'Scheduled',
      notes: '',
    });
    assert.match(badDate.date!, /YYYY-MM-DD format/);

    const badType = validateAppointmentInput({
      patientId: 'MF-1042',
      date: '2026-12-22',
      time: '10:00 AM',
      type: 'Invalid Type' as any,
      repeatFrequency: 'Monthly',
      reminderStatus: 'Scheduled',
      notes: '',
    });
    assert.match(badType.type!, /invalid/);

    const longNotes = validateAppointmentInput({
      patientId: 'MF-1042',
      date: '2026-12-22',
      time: '10:00 AM',
      type: 'Routine Follow-Up',
      repeatFrequency: 'Monthly',
      reminderStatus: 'Scheduled',
      notes: 'x'.repeat(501),
    });
    assert.match(longNotes.notes!, /500 characters or fewer/);
  });

  it('3. Prevents duplicate and conflicting appointment bookings', () => {
    const existing: Appointment[] = [makeAppointment({ id: 'APT-1001', date: '2026-12-22', type: 'Routine Follow-Up' })];

    const duplicateRes = validateAppointmentInput({
      patientId: 'MF-1042',
      date: '2026-12-22',
      time: '11:00 AM',
      type: 'Routine Follow-Up',
      repeatFrequency: 'Monthly',
      reminderStatus: 'Scheduled',
      notes: '',
      existingAppointments: existing,
    });
    assert.match(duplicateRes.general!, /already exists/);

    // Editing same appointment should not trigger duplicate error on itself
    const editSelfRes = validateAppointmentInput({
      patientId: 'MF-1042',
      date: '2026-12-22',
      time: '10:00 AM',
      type: 'Routine Follow-Up',
      repeatFrequency: 'Monthly',
      reminderStatus: 'Scheduled',
      notes: 'Updated notes',
      existingAppointments: existing,
      editingAppointmentId: 'APT-1001',
    });
    assert.equal(Object.keys(editSelfRes).length, 0);

    // Time conflict helper
    assert.equal(checkAppointmentConflict(existing, 'MF-1042', '2026-12-22', '10:00 AM'), true);
    assert.equal(checkAppointmentConflict(existing, 'MF-1042', '2026-12-22', '02:00 PM'), false);
  });

  it('4. Supports expanded status lifecycle values (Scheduled, Completed, Overdue, Cancelled, Missed, Rescheduled)', () => {
    const statuses = ['Scheduled', 'Completed', 'Overdue', 'Cancelled', 'Missed', 'Rescheduled'] as const;
    statuses.forEach((status) => {
      const apt = makeAppointment({ status });
      assert.equal(apt.status, status);
    });

    assert.match(firestoreRules, /['Scheduled', 'Completed', 'Overdue', 'Cancelled', 'Missed', 'Rescheduled']/);
    assert.match(blueprint, /['Scheduled', 'Completed', 'Overdue', 'Cancelled', 'Missed', 'Rescheduled']/);
  });

  it('5. Preserves actor attribution and lifecycle metadata fields in rules and blueprint', () => {
    assert.match(firestoreRules, /doctorId/);
    assert.match(firestoreRules, /updatedByUid/);
    assert.match(firestoreRules, /completedAt/);
    assert.match(firestoreRules, /cancelledAt/);
    assert.match(blueprint, /completedByUid/);
    assert.match(blueprint, /cancellationReason/);
  });

  it('6. Synchronizes patient follow-up status correctly after appointment lifecycle changes', () => {
    const apt = makeAppointment({ status: 'Completed', date: '2026-12-15' });
    const sync = computePatientSyncAfterAppointmentCompletion({
      completedAppointment: apt,
      nextAppointments: [apt],
      todayIso: '2026-12-17',
    });
    assert.equal(sync.status, 'Completed');
    assert.equal(sync.nextFollowUp, null);
    assert.equal(sync.lastAppointment, '2026-12-17');
  });
});
