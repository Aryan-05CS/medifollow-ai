import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  allocateUniquePatientId,
  assertPatientIdAvailableForCreate,
  buildActivityWritePayload,
  buildCreatePatientPayload,
  computePatientSyncAfterAppointmentChange,
  computePatientSyncAfterAppointmentCompletion,
  generateActivityId,
  generatePatientId,
  isValidPatientIdFormat,
  prependClinicNoteSafely,
  resolveAssignedDoctorForForm,
  resolveAuthenticatedActorLabel,
  validatePatientFormInput,
} from '../src/utils/patientHelpers.ts';
import type { Appointment, ClinicianNote, Patient, StaffDoctor } from '../src/types.ts';

const ROOT = process.cwd();
const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
const clinicServiceTs = fs.readFileSync(path.join(ROOT, 'src/services/clinicService.ts'), 'utf8');
const addPatientModalTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/AddPatientModal.tsx'),
  'utf8'
);
const profileViewTsx = fs.readFileSync(
  path.join(ROOT, 'src/components/PatientProfileView.tsx'),
  'utf8'
);

const SAMPLE_DOCTORS: StaffDoctor[] = [
  {
    id: 'DR-01',
    name: 'Dr. Claire Bennett, MD',
    role: 'Lead Endocrinologist',
    specialty: 'Adult Diabetes Care',
    email: 'c.bennett@example.org',
  },
];

function makePatient(overrides: Partial<Patient> = {}): Patient {
  return {
    id: 'MF-1042',
    name: 'Jordan Avery',
    age: 54,
    phone: '(555) 014-8821',
    email: 'j.avery@example.org',
    careCategory: 'Type 2 Diabetes Care',
    assignedDoctorId: 'DR-01',
    assignedDoctorName: 'Dr. Claire Bennett, MD',
    lastAppointment: '2026-12-01',
    nextFollowUp: '2026-12-22',
    status: 'Upcoming',
    preferredChannel: 'Phone',
    clinicNotes: [
      {
        id: 'N-100',
        author: 'Dr. Original Author',
        createdAt: '2026-12-01',
        category: 'Coordination',
        text: 'Initial historical coordination note.',
      },
    ],
    ...overrides,
  };
}

describe('Phase 6B.1: Data Model, Attribution & Patient Service Hardening', () => {
  it('1. Generates collision-resistant patient IDs independent of loaded 100-patient state and rejects existing IDs', () => {
    const generated = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const id = generatePatientId();
      assert.equal(isValidPatientIdFormat(id), true);
      assert.ok(id.startsWith('MF-'));
      assert.ok(id.length >= 10 && id.length <= 64);
      generated.add(id);
    }
    assert.equal(generated.size, 100);

    // Allocator skips collisions and resolves the next unique ID
    const existing = new Set(['MF-COLLIDE-1', 'MF-COLLIDE-2']);
    const candidates = ['MF-COLLIDE-1', 'MF-COLLIDE-2', 'MF-UNIQUE-3'];
    let cursor = 0;
    const allocated = allocateUniquePatientId(existing, () => candidates[cursor++]);
    assert.equal(allocated, 'MF-UNIQUE-3');

    assert.throws(
      () => allocateUniquePatientId(existing, () => 'MF-COLLIDE-1', 3),
      /Unable to allocate a unique patient ID/
    );

    assert.throws(
      () => assertPatientIdAvailableForCreate('MF-COLLIDE-1', existing),
      /already exists/
    );
    assert.doesNotThrow(() => assertPatientIdAvailableForCreate('MF-UNIQUE-3', existing));

    // App.tsx no longer derives MF-(maxNum + 1) from the 100-patient React list
    assert.doesNotMatch(appTsx, /MF-\$\{maxNum \+ 1\}/);
    assert.match(appTsx, /allocateUniquePatientId\(/);
  });

  it('2. Supports optional backward-compatible Patient metadata and preserves null nextFollowUp', () => {
    const legacyPatient = makePatient({ nextFollowUp: null, status: 'Completed' });
    const hydratedPatient = makePatient({
      clinicId: 'clinic-alpha-01',
      createdByUid: 'uid-clinician-1',
      createdAt: '2026-12-16T09:00:00Z',
      updatedAt: '2026-12-17T09:00:00Z',
      updatedByUid: 'uid-staff-2',
      nextFollowUp: null,
      email: '',
    });

    assert.equal(legacyPatient.clinicId, undefined);
    assert.equal(legacyPatient.nextFollowUp, null);
    assert.equal(hydratedPatient.updatedByUid, 'uid-staff-2');

    const createPayload = buildCreatePatientPayload({
      clinicId: 'clinic-alpha-01',
      uid: 'uid-clinician-1',
      patient: hydratedPatient,
      timestampValue: 'SERVER_TS',
    });

    assert.equal(createPayload.clinicId, 'clinic-alpha-01');
    assert.equal(createPayload.createdByUid, 'uid-clinician-1');
    assert.equal(createPayload.nextFollowUp, null);
    assert.equal(createPayload.email, '');
    assert.equal(createPayload.createdAt, 'SERVER_TS');
    assert.equal(createPayload.updatedAt, 'SERVER_TS');
    // Must omit updatedByUid while firestore.rules is frozen in Stage 6B.1
    assert.equal('updatedByUid' in createPayload, false);
  });

  it('3. Attributes notes, contact resolutions, and check-in reviews to authenticated user without rewriting history', () => {
    assert.equal(
      resolveAuthenticatedActorLabel({
        displayName: '  Dr. Bob Lee  ',
        email: 'bob@example.org',
        uid: 'uid-bob',
      }),
      'Dr. Bob Lee'
    );
    assert.equal(
      resolveAuthenticatedActorLabel({
        displayName: '',
        email: 'coordinator@example.org',
        uid: 'uid-coord',
      }),
      'coordinator'
    );
    assert.equal(
      resolveAuthenticatedActorLabel({ displayName: '', email: '', uid: 'uid-123' }),
      'User uid-123'
    );

    const existingNotes: ClinicianNote[] = [
      {
        id: 'N-HIST',
        author: 'Dr. Historical Author',
        createdAt: '2026-12-01',
        category: 'Coordination',
        text: 'Preserved historical note.',
      },
    ];
    const added = prependClinicNoteSafely(existingNotes, {
      id: 'N-NEW',
      author: resolveAuthenticatedActorLabel({ displayName: 'Nurse Priya Patel' }),
      createdAt: '2026-12-17',
      category: 'Scheduling',
      text: 'Confirmed morning slot.',
    });
    assert.equal(added.ok, true);
    if (added.ok) {
      assert.equal(added.notes[0].author, 'Nurse Priya Patel');
      assert.equal(added.notes[1].author, 'Dr. Historical Author');
    }

    // Ensure App.tsx no longer stamps hardcoded primaryDoctor.name or 'Clinic Coordinator' on new records
    assert.doesNotMatch(appTsx, /author:\s*settings\.primaryDoctor\.name/);
    assert.doesNotMatch(appTsx, /author:\s*'Clinic Coordinator'/);
    assert.doesNotMatch(appTsx, /Marked reviewed by \$\{settings\.primaryDoctor\.name\}/);
  });

  it('4. Builds valid atomic activity payloads with patientId and authenticated actor UID', () => {
    const actId = generateActivityId();
    assert.ok(actId.startsWith('ACT-'));
    assert.ok(actId.length <= 64);

    const payload = buildActivityWritePayload({
      clinicId: 'clinic-alpha-01',
      uid: 'uid-actor-9',
      activity: {
        id: actId,
        timestamp: '2026-12-17 09:30 AM',
        type: 'patient',
        title: 'T'.repeat(250),
        detail: 'D'.repeat(700),
        patientId: 'P'.repeat(80),
      },
      timestampValue: 'SERVER_TS',
    });

    assert.equal(payload.clinicId, 'clinic-alpha-01');
    assert.equal(payload.createdByUid, 'uid-actor-9');
    assert.equal(payload.createdAt, 'SERVER_TS');
    assert.equal(String(payload.title).length, 200);
    assert.equal(String(payload.detail).length, 600);
    assert.equal(String(payload.patientId).length, 64);

    // clinicService uses writeBatch for updatePatientNotesAndStatusDoc and accepts atomic activity options
    assert.match(clinicServiceTs, /export async function updatePatientNotesAndStatusDoc[\s\S]*writeBatch\(db\)/);
    assert.match(appTsx, /deletePatientCascadeDoc\([\s\S]*activity/);
    assert.match(appTsx, /updatePatientDoc\([\s\S]*activity/);
  });

  it('5. Clears nextFollowUp to null when completing the final scheduled appointment instead of keeping stale date', () => {
    const completedApt: Appointment = {
      id: 'APT-1',
      patientId: 'MF-1042',
      patientName: 'Jordan Avery',
      doctorName: 'Dr. Claire Bennett, MD',
      date: '2026-12-15',
      time: '10:00 AM',
      type: 'Routine Follow-Up',
      repeatFrequency: 'Monthly',
      status: 'Completed',
      reminderStatus: 'Sent',
      notes: 'Done.',
    };

    const finalSync = computePatientSyncAfterAppointmentCompletion({
      completedAppointment: completedApt,
      nextAppointments: [completedApt],
      todayIso: '2026-12-17',
    });
    assert.equal(finalSync.nextFollowUp, null);
    assert.equal(finalSync.status, 'Completed');
    assert.equal(finalSync.lastAppointment, '2026-12-17');

    // When another future scheduled appointment remains, pick earliest remaining scheduled date
    const nextApt: Appointment = {
      ...completedApt,
      id: 'APT-2',
      date: '2027-01-10',
      status: 'Scheduled',
    };
    const multiSync = computePatientSyncAfterAppointmentCompletion({
      completedAppointment: completedApt,
      nextAppointments: [completedApt, nextApt],
      todayIso: '2026-12-17',
    });
    assert.equal(multiSync.nextFollowUp, '2027-01-10');
    assert.equal(multiSync.status, 'Upcoming');

    // When only an overdue appointment remains, surface overdue date instead of null or old completed date
    const overdueApt: Appointment = {
      ...completedApt,
      id: 'APT-3',
      date: '2026-12-02',
      status: 'Overdue',
    };
    const overdueSync = computePatientSyncAfterAppointmentCompletion({
      completedAppointment: completedApt,
      nextAppointments: [completedApt, overdueApt],
      todayIso: '2026-12-17',
    });
    assert.equal(overdueSync.nextFollowUp, '2026-12-02');
    assert.equal(overdueSync.status, 'Overdue');

    // computePatientSyncAfterAppointmentChange defaults to null when no scheduled/overdue appointments remain
    const changeSync = computePatientSyncAfterAppointmentChange({
      patientId: 'MF-1042',
      patients: [makePatient({ status: 'Upcoming', nextFollowUp: '2026-12-15' })],
      nextAppointments: [completedApt],
    });
    assert.equal(changeSync.nextFollowUp, null);
    assert.equal(changeSync.status, 'Completed');
  });

  it('6. Handles empty doctor lists safely, enforces Firestore field bounds, and stops auto-inserting @example.org emails', () => {
    const emptyDoctorsErrors = validatePatientFormInput({
      name: 'Samira Chen',
      age: '44',
      phone: '(555) 018-1122',
      email: '',
      doctorId: '',
      lastAppointment: '2026-12-15',
      nextFollowUp: '',
      doctors: [],
    });
    assert.match(emptyDoctorsErrors.doctorId, /No clinic doctors are configured/);
    assert.equal(emptyDoctorsErrors.email, undefined);
    assert.equal(
      resolveAssignedDoctorForForm({ doctorId: '', doctors: [] }),
      null
    );

    // Editing an existing patient whose assigned doctor is preserved still works safely
    const editPatient = makePatient();
    const editErrors = validatePatientFormInput({
      name: 'Samira Chen',
      age: '44',
      phone: '(555) 018-1122',
      email: '',
      doctorId: 'DR-01',
      lastAppointment: '2026-12-15',
      nextFollowUp: '',
      doctors: [],
      editingPatient: editPatient,
    });
    assert.equal(Object.keys(editErrors).length, 0);

    // Field length bounds aligned with firestore.rules (name 120, phone 40, email 160)
    const lengthErrors = validatePatientFormInput({
      name: 'A'.repeat(121),
      age: '44',
      phone: '5'.repeat(41),
      email: `${'e'.repeat(150)}@example.org`,
      doctorId: 'DR-01',
      lastAppointment: '2026-12-15',
      nextFollowUp: '2026-12-29',
      doctors: SAMPLE_DOCTORS,
    });
    assert.match(lengthErrors.name, /120 characters or fewer/);
    assert.match(lengthErrors.phone, /40 characters or fewer/);
    assert.match(lengthErrors.email, /160 characters or fewer/);

    // Verify AddPatientModal no longer auto-synthesizes fake @example.org emails
    assert.doesNotMatch(addPatientModalTsx, /@example\.org`/);
    assert.doesNotMatch(addPatientModalTsx, /doctors\[0\]\.id\s*\?\?\s*'DR-01'/);
  });

  it('7. Preserves all 25 historical patient notes instead of silently discarding via FIFO truncation', () => {
    const twentyFiveNotes: ClinicianNote[] = Array.from({ length: 25 }, (_, i) => ({
      id: `N-${i + 1}`,
      author: `Clinician ${i + 1}`,
      createdAt: '2026-12-10',
      category: 'Coordination',
      text: `Historical note ${i + 1}`,
    }));

    const res = prependClinicNoteSafely(twentyFiveNotes, {
      author: 'Dr. Bob Lee',
      createdAt: '2026-12-17',
      category: 'Scheduling',
      text: '26th note attempt',
    });

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, 'CLINIC_NOTES_LIMIT_REACHED');
      assert.equal(res.notes.length, 25);
      assert.equal(res.notes[24].id, 'N-25');
      assert.equal(res.notes[0].id, 'N-1');
    }

    assert.doesNotMatch(appTsx, /\.\.\.patient\.clinicNotes[\s\S]{0,60}\.slice\(0,\s*25\)/);
    assert.match(profileViewTsx, /patient\.clinicNotes\.length >= 25/);
  });
});
