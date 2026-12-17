import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildArchivePatientPayload,
  buildCreatePatientPayload,
  buildRestorePatientPayload,
  canArchiveOrRestorePatient,
  canPermanentlyDeletePatient,
  getPatientRecordStatus,
  isPatientArchived,
} from '../src/utils/patientHelpers.ts';
import type { Patient } from '../src/types.ts';

const ROOT = process.cwd();
const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const rulesTests = fs.readFileSync(path.join(ROOT, 'firestore.rules.test.ts'), 'utf8');
const blueprint = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'firebase-blueprint.json'), 'utf8')
) as {
  entities: {
    PatientRecord: {
      properties: Record<string, { type?: string; enum?: string[] }>;
      required: string[];
    };
  };
};

function makeLegacyPatient(overrides: Partial<Patient> = {}): Patient {
  return {
    id: 'MF-6B2-LEGACY',
    name: 'Samira Chen',
    age: 48,
    phone: '(555) 014-8801',
    email: 's.chen@example.org',
    careCategory: 'Type 2 Diabetes Care',
    assignedDoctorId: 'DR-01',
    assignedDoctorName: 'Dr. Claire Bennett, MD',
    lastAppointment: '2026-12-01',
    nextFollowUp: '2026-12-28',
    status: 'Upcoming',
    preferredChannel: 'Phone',
    clinicNotes: [],
    ...overrides,
  };
}

describe('Phase 6B.2: Patient Archiving Lifecycle & Role-Based Security', () => {
  it('1. Treats legacy patients without recordStatus as active and emits active on new patients', () => {
    const legacy = makeLegacyPatient();
    assert.equal(getPatientRecordStatus(legacy), 'active');
    assert.equal(isPatientArchived(legacy), false);

    const active = makeLegacyPatient({ recordStatus: 'active' });
    assert.equal(getPatientRecordStatus(active), 'active');
    assert.equal(isPatientArchived(active), false);

    const archived = makeLegacyPatient({
      recordStatus: 'archived',
      archivedAt: '2026-12-17T10:00:00Z',
      archivedByUid: 'uid-clinician-1',
    });
    assert.equal(getPatientRecordStatus(archived), 'archived');
    assert.equal(isPatientArchived(archived), true);

    const createPayload = buildCreatePatientPayload({
      clinicId: 'clinic-alpha-01',
      uid: 'uid-staff-1',
      patient: legacy,
      timestampValue: 'SERVER_TS',
    });
    assert.equal(createPayload.recordStatus, 'active');
    assert.equal('archivedAt' in createPayload, false);
    assert.equal('archivedByUid' in createPayload, false);
  });

  it('2. Synchronizes PatientRecord lifecycle fields in firebase-blueprint.json without breaking backward compatibility', () => {
    const patientProps = blueprint.entities.PatientRecord.properties;
    const required = blueprint.entities.PatientRecord.required;

    assert.deepEqual(patientProps.recordStatus?.enum, ['active', 'archived']);
    assert.equal(patientProps.archivedAt?.type, 'string');
    assert.equal(patientProps.archivedByUid?.type, 'string');
    assert.equal(patientProps.updatedByUid?.type, 'string');

    // Legacy documents without lifecycle fields remain valid without migration
    assert.equal(required.includes('recordStatus'), false);
    assert.equal(required.includes('archivedAt'), false);
    assert.equal(required.includes('archivedByUid'), false);
    assert.equal(required.includes('updatedByUid'), false);
  });

  it('3. Enforces role permission helpers: owner/clinician archive & restore, staff/revoked denied, permanent delete disabled', () => {
    assert.equal(
      canArchiveOrRestorePatient({
        uid: 'uid-owner',
        clinicOwnerUid: 'uid-owner',
        memberRole: 'clinician',
        memberStatus: 'active',
      }),
      true
    );
    assert.equal(
      canArchiveOrRestorePatient({
        uid: 'uid-owner',
        clinicOwnerUid: 'uid-owner',
        memberRole: 'staff',
        memberStatus: 'active',
      }),
      true
    );
    assert.equal(
      canArchiveOrRestorePatient({
        uid: 'uid-clinician',
        clinicOwnerUid: 'uid-owner',
        memberRole: 'clinician',
        memberStatus: 'active',
      }),
      true
    );
    assert.equal(
      canArchiveOrRestorePatient({
        uid: 'uid-staff',
        clinicOwnerUid: 'uid-owner',
        memberRole: 'staff',
        memberStatus: 'active',
      }),
      false
    );
    assert.equal(
      canArchiveOrRestorePatient({
        uid: 'uid-clinician',
        clinicOwnerUid: 'uid-owner',
        memberRole: 'clinician',
        memberStatus: 'revoked',
      }),
      false
    );
    assert.equal(canPermanentlyDeletePatient(), false);

    const archivePayload = buildArchivePatientPayload({
      uid: 'uid-clinician',
      timestampValue: 'SERVER_TS',
    });
    assert.deepEqual(archivePayload, {
      recordStatus: 'archived',
      archivedAt: 'SERVER_TS',
      archivedByUid: 'uid-clinician',
      updatedAt: 'SERVER_TS',
      updatedByUid: 'uid-clinician',
    });

    const restorePayload = buildRestorePatientPayload({
      uid: 'uid-owner',
      timestampValue: 'SERVER_TS',
      clearArchiveMetadataValue: 'DELETE_FIELD',
    });
    assert.deepEqual(restorePayload, {
      recordStatus: 'active',
      archivedAt: 'DELETE_FIELD',
      archivedByUid: 'DELETE_FIELD',
      updatedAt: 'SERVER_TS',
      updatedByUid: 'uid-owner',
    });
  });

  it('4. Verifies firestore.rules enforces patient lifecycle RBAC, clinicNotes history protection, disabled patient delete, and owner-only check-in delete', () => {
    assert.match(rules, /function isClinicOwnerOrClinician\(clinicId\)/);
    assert.match(rules, /function hasValidClinicNotes\(notes\)/);
    assert.match(rules, /function isValidClinicNotesAppend\(incNotes, extNotes\)/);
    assert.match(rules, /notes\.size\(\) < 25 \|\| isValidClinicNote\(notes\[24\]\)/);
    assert.match(
      rules,
      /match \/patients\/\{patientId\}[\s\S]*isClinicOwnerOrClinician\(clinicId\)[\s\S]*incoming\(\)\.recordStatus == 'archived'[\s\S]*allow delete: if false;/
    );
    assert.match(
      rules,
      /match \/checkIns\/\{checkInId\}[\s\S]*incoming\(\)\.reviewStatus == 'Reviewed'[\s\S]*allow delete: if isValidId\(clinicId\) && isValidId\(checkInId\) && isClinicOwner\(clinicId\) && existing\(\)\.clinicId == clinicId;/
    );
  });

  it('5. Verifies firestore.rules.test.ts covers all Stage 6B.2 emulator scenarios and preserves Phase 6A tests', () => {
    assert.match(rulesTests, /13\. Phase 6A Staff Invites/);
    assert.match(rulesTests, /14\. Phase 6A Staff Join/);
    assert.match(rulesTests, /15\. Phase 6A Roles & Revocation/);
    assert.match(rulesTests, /16\. Phase 6B\.2 Patient Lifecycle/);
    assert.match(rulesTests, /17\. Phase 6B\.2 Clinic Notes/);
    assert.match(rulesTests, /18\. Phase 6B\.2 Check-In Deletion Protection/);
  });
});
