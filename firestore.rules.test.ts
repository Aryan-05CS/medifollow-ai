import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  RulesTestEnvironment,
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-medifollow-audit';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');

let testEnv: RulesTestEnvironment;

const CLINIC_A = 'clinic-alpha-01';
const CLINIC_B = 'clinic-beta-02';

const USER_A_UID = 'uid-doctor-alpha';
const USER_B_UID = 'uid-doctor-beta';
const STAFF_A_UID = 'uid-staff-alpha';
const UNVERIFIED_UID = 'uid-unverified-user';

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

const FIXED_PORTAL_QUESTIONS = [
  {
    id: 'PQ-01',
    prompt: 'How have you been feeling since your last appointment?',
    fieldKey: 'feeling',
    required: true,
  },
  {
    id: 'PQ-02',
    prompt: 'Do you have any concerns you want your doctor to review?',
    fieldKey: 'concernsForDoctor',
    required: false,
  },
  {
    id: 'PQ-03',
    prompt: 'Have you completed the monitoring tasks recommended by your doctor?',
    fieldKey: 'completedCareTasks',
    required: true,
  },
  {
    id: 'PQ-04',
    prompt: 'Would you like someone from the clinic to contact you?',
    fieldKey: 'contactRequested',
    required: true,
  },
  {
    id: 'PQ-05',
    prompt: 'Is there anything else you would like your doctor to know?',
    fieldKey: 'additionalNotes',
    required: false,
  },
];

function buildClinicPayload(clinicId: string, ownerUid: string) {
  return {
    clinicId,
    ownerUid,
    clinicName: `Clinic ${clinicId}`,
    clinicLocation: 'Suite 410, Medical Pavilion',
    clinicPhone: '(555) 019-4400',
    primaryDoctor: {
      id: 'DR-01',
      name: 'Dr. Claire Bennett, MD',
      role: 'Lead Endocrinologist',
      specialty: 'Adult Diabetes Care Coordination',
      email: 'c.bennett@example.org',
      avatarUrl: '/src/assets/images/doctor_profile_avatar_1797353379202.jpg',
    },
    staffDoctors: [
      {
        id: 'DR-01',
        name: 'Dr. Claire Bennett, MD',
        role: 'Lead Endocrinologist',
        specialty: 'Adult Diabetes Care Coordination',
        email: 'c.bennett@example.org',
      },
    ],
    notifications: {
      upcomingReminders: true,
      overdueAlerts: true,
      contactRequestPriority: true,
      checkInQueueDigest: false,
    },
    questionnaire: [
      {
        id: 'Q-01',
        prompt: 'How have you been feeling since your last visit?',
        fieldKey: 'feeling',
        enabled: true,
        required: true,
      },
    ],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function buildPatientPayload(clinicId: string, patientId: string, createdByUid: string) {
  return {
    id: patientId,
    clinicId,
    name: 'Arthur Pendelton',
    age: 62,
    phone: '(555) 014-2281',
    email: 'a.pendelton@example.org',
    careCategory: 'Type 2 Diabetes Care',
    assignedDoctorId: 'DR-01',
    assignedDoctorName: 'Dr. Claire Bennett, MD',
    lastAppointment: '2026-11-10',
    nextFollowUp: '2026-12-22',
    status: 'Upcoming',
    preferredChannel: 'Phone',
    clinicNotes: [
      {
        id: 'N-101',
        author: 'Dr. Claire Bennett, MD',
        createdAt: '2026-12-16',
        category: 'Coordination',
        text: 'Routine coordination note.',
      },
    ],
    createdByUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function buildAppointmentPayload(
  clinicId: string,
  appointmentId: string,
  patientId: string,
  createdByUid: string
) {
  return {
    id: appointmentId,
    clinicId,
    patientId,
    patientName: 'Arthur Pendelton',
    doctorName: 'Dr. Claire Bennett, MD',
    date: '2026-12-22',
    time: '10:00 AM',
    type: 'Routine Follow-Up',
    repeatFrequency: 'Monthly',
    status: 'Scheduled',
    reminderStatus: 'Scheduled',
    notes: 'Scheduled routine visit.',
    createdByUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function buildPortalInvitePayloads(params: {
  clinicId: string;
  invitationId: string;
  patientId: string;
  appointmentId: string;
  tokenHash: string;
  createdByUid: string;
  expiresAt: Timestamp;
}) {
  return {
    publicInvite: {
      tokenHash: params.tokenHash,
      clinicId: params.clinicId,
      clinicName: `Clinic ${params.clinicId}`,
      appointmentDate: '2026-12-22',
      doctorName: 'Dr. Claire Bennett, MD',
      questionnaire: FIXED_PORTAL_QUESTIONS,
      status: 'Created',
      expiresAt: params.expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    },
    privateInvitation: {
      id: params.invitationId,
      clinicId: params.clinicId,
      clinicName: `Clinic ${params.clinicId}`,
      patientId: params.patientId,
      patientName: 'Arthur Pendelton',
      appointmentId: params.appointmentId,
      appointmentDate: '2026-12-22',
      appointmentTime: '10:00 AM',
      doctorName: 'Dr. Claire Bennett, MD',
      tokenHash: params.tokenHash,
      status: 'Created',
      expiresAt: params.expiresAt,
      createdAtLabel: '2026-12-16 09:00 UTC',
      createdByUid: params.createdByUid,
      createdByName: `Dr. ${params.createdByUid}`,
      questionnaire: FIXED_PORTAL_QUESTIONS,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    },
  };
}

function buildPortalSubmissionPayload(
  clinicId: string,
  tokenHash: string,
  overrides: Record<string, unknown> = {}
) {
  return {
    tokenHash,
    clinicId,
    feeling: 'Minor concerns',
    concernsForDoctor: 'Mild morning dizziness twice this week.',
    completedCareTasks: 'Yes, all tasks',
    contactRequested: true,
    preferredContactMethod: 'Phone Call',
    additionalNotes: 'Prefer morning callback.',
    importStatus: 'pending',
    submittedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    ...overrides,
  };
}

async function seedClinicWithOwner(
  uid: string,
  email: string,
  clinicId: string,
  role: 'clinician' | 'staff' = 'clinician'
) {
  const ctx = testEnv.authenticatedContext(uid, {
    email,
    email_verified: true,
  });
  const db = ctx.firestore();
  const batch = writeBatch(db);
  batch.set(doc(db, 'clinics', clinicId), buildClinicPayload(clinicId, uid));
  batch.set(doc(db, 'clinics', clinicId, 'members', uid), {
    uid,
    clinicId,
    displayName: `Dr. ${uid}`,
    role,
    status: 'active',
    joinedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'users', uid), {
    uid,
    email,
    displayName: `Dr. ${uid}`,
    clinicId,
    role,
    specialty: 'Endocrinology',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await assertSucceeds(batch.commit());
  return ctx;
}

describe('MediFollow AI Firestore Security Rules (Emulator Suite)', () => {
  before(async () => {
    const rules = fs.readFileSync(RULES_PATH, 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  after(async () => {
    await testEnv.cleanup();
  });

  it('1. Denies unauthenticated reads/writes across all collections', async () => {
    await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await assertFails(getDoc(doc(unauthDb, 'users', USER_A_UID)));
    await assertFails(getDocs(collection(unauthDb, 'users')));
    await assertFails(getDoc(doc(unauthDb, 'clinics', CLINIC_A)));
    await assertFails(getDocs(collection(unauthDb, 'clinics', CLINIC_A, 'patients')));
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'patients', 'MF-9001'),
        buildPatientPayload(CLINIC_A, 'MF-9001', 'anon')
      )
    );
  });

  it('2. Denies unverified email accounts from creating clinics or reading records', async () => {
    const unverifiedDb = testEnv
      .authenticatedContext(UNVERIFIED_UID, {
        email: 'unverified@example.org',
        email_verified: false,
      })
      .firestore();

    await assertFails(
      setDoc(
        doc(unverifiedDb, 'clinics', 'clinic-unverified'),
        buildClinicPayload('clinic-unverified', UNVERIFIED_UID)
      )
    );
    await assertFails(getDoc(doc(unverifiedDb, 'users', UNVERIFIED_UID)));
  });

  it('3. Enforces strict two-clinic isolation (Clinic A cannot read/write Clinic B)', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1001'),
        buildPatientPayload(CLINIC_A, 'MF-1001', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbB, 'clinics', CLINIC_B, 'patients', 'MF-2001'),
        buildPatientPayload(CLINIC_B, 'MF-2001', USER_B_UID)
      )
    );

    await assertFails(getDoc(doc(dbA, 'clinics', CLINIC_B)));
    await assertFails(getDoc(doc(dbA, 'clinics', CLINIC_B, 'patients', 'MF-2001')));
    await assertFails(
      getDocs(
        query(
          collection(dbA, 'clinics', CLINIC_B, 'patients'),
          where('clinicId', '==', CLINIC_B),
          limit(20)
        )
      )
    );

    await assertFails(
      setDoc(
        doc(dbA, 'clinics', CLINIC_B, 'patients', 'MF-2002'),
        buildPatientPayload(CLINIC_B, 'MF-2002', USER_A_UID)
      )
    );
    await assertFails(deleteDoc(doc(dbA, 'clinics', CLINIC_B, 'patients', 'MF-2001')));

    await assertFails(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1002'),
        buildPatientPayload(CLINIC_B, 'MF-1002', USER_A_UID)
      )
    );

    await assertFails(getDocs(collection(dbA, 'users')));
    await assertFails(getDoc(doc(dbA, 'users', USER_B_UID)));
  });

  it('4. Blocks self-privilege escalation, role spoofing, and unauthorized clinic takeover', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();

    await assertSucceeds(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        uid: STAFF_A_UID,
        clinicId: CLINIC_A,
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
      })
    );

    const staffCtx = testEnv.authenticatedContext(STAFF_A_UID, {
      email: 'staff@example.org',
      email_verified: true,
    });
    const staffDb = staffCtx.firestore();

    await assertFails(
      setDoc(doc(staffDb, 'users', STAFF_A_UID), {
        uid: STAFF_A_UID,
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        clinicId: CLINIC_A,
        role: 'clinician',
        specialty: 'Coordination',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(staffDb, 'users', STAFF_A_UID), {
        uid: STAFF_A_UID,
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        clinicId: CLINIC_A,
        role: 'owner',
        specialty: 'Coordination',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    await assertSucceeds(
      setDoc(doc(staffDb, 'users', STAFF_A_UID), {
        uid: STAFF_A_UID,
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        clinicId: CLINIC_A,
        role: 'staff',
        specialty: 'Coordination',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    await assertFails(
      updateDoc(doc(staffDb, 'users', STAFF_A_UID), {
        role: 'clinician',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(staffDb, 'users', STAFF_A_UID), {
        clinicId: CLINIC_B,
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        role: 'clinician',
      })
    );
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A), {
        clinicName: 'Hijacked Clinic',
        updatedAt: serverTimestamp(),
      })
    );

    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    await assertFails(
      setDoc(doc(ctxB.firestore(), 'clinics', CLINIC_A, 'members', USER_B_UID), {
        uid: USER_B_UID,
        clinicId: CLINIC_A,
        displayName: 'Attacker B',
        role: 'clinician',
        status: 'active',
        joinedAt: serverTimestamp(),
      })
    );
  });

  it('5. Immediately revokes all clinic access when member status becomes revoked', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();

    await assertSucceeds(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        uid: STAFF_A_UID,
        clinicId: CLINIC_A,
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1001'),
        buildPatientPayload(CLINIC_A, 'MF-1001', USER_A_UID)
      )
    );

    const staffDb = testEnv
      .authenticatedContext(STAFF_A_UID, { email: 'staff@example.org', email_verified: true })
      .firestore();

    await assertSucceeds(getDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-1001')));

    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        status: 'revoked',
      })
    );

    await assertFails(getDoc(doc(staffDb, 'clinics', CLINIC_A)));
    await assertFails(getDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-1001')));
    await assertFails(
      getDocs(
        query(
          collection(staffDb, 'clinics', CLINIC_A, 'patients'),
          where('clinicId', '==', CLINIC_A),
          limit(10)
        )
      )
    );
    await assertFails(
      setDoc(
        doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-1009'),
        buildPatientPayload(CLINIC_A, 'MF-1009', STAFF_A_UID)
      )
    );
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        status: 'active',
      })
    );
  });

  it('6. Rejects ghost fields, oversized payloads, invalid IDs, forged timestamps, and orphaned writes', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();

    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-BAD-1'), {
        ...buildPatientPayload(CLINIC_A, 'MF-BAD-1', USER_A_UID),
        adminOverride: true,
      })
    );

    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-BAD-2'), {
        ...buildPatientPayload(CLINIC_A, 'MF-BAD-2', USER_A_UID),
        name: 'A'.repeat(121),
      })
    );

    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-BAD-3'), {
        ...buildPatientPayload(CLINIC_A, 'MF-BAD-3', USER_A_UID),
        clinicNotes: [
          {
            id: 'N-1',
            author: 'Dr. Claire Bennett, MD',
            createdAt: '2026-12-16',
            category: 'Coordination',
            text: 'X'.repeat(1001),
          },
        ],
      })
    );

    await assertFails(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'P'.repeat(129)),
        buildPatientPayload(CLINIC_A, 'P'.repeat(129), USER_A_UID)
      )
    );

    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-BAD-4'), {
        ...buildPatientPayload(CLINIC_A, 'MF-BAD-4', USER_A_UID),
        createdAt: new Date('2020-01-01T00:00:00Z'),
      })
    );

    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-ORPHAN'), {
        id: 'APT-ORPHAN',
        clinicId: CLINIC_A,
        patientId: 'MF-DOES-NOT-EXIST',
        patientName: 'Ghost Patient',
        doctorName: 'Dr. Claire Bennett, MD',
        date: '2026-12-29',
        time: '10:00 AM',
        type: 'Routine Follow-Up',
        repeatFrequency: 'Monthly',
        status: 'Scheduled',
        reminderStatus: 'Scheduled',
        notes: 'Orphaned slot',
        createdByUid: USER_A_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1001'),
        buildPatientPayload(CLINIC_A, 'MF-1001', USER_A_UID)
      )
    );
    const oversizedCustomAnswers: Record<string, string> = {};
    for (let i = 0; i < 16; i += 1) {
      oversizedCustomAnswers[`Q-${i}`] = 'Answer';
    }
    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'checkIns', 'CHK-BAD-1'), {
        id: 'CHK-BAD-1',
        clinicId: CLINIC_A,
        patientId: 'MF-1001',
        patientName: 'Arthur Pendelton',
        submittedAt: '2026-12-16 09:00 AM',
        feeling: 'Feeling well',
        concernsForDoctor: 'None',
        completedCareTasks: 'Yes, all tasks',
        contactRequested: false,
        preferredContactMethod: 'No Contact Needed',
        lastScheduledVisit: '2026-11-10',
        customAnswers: oversizedCustomAnswers,
        reviewStatus: 'Awaiting Clinic Review',
        createdByUid: USER_A_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('7. Phase 1 Portal: enforces zero-PII public lookup, single-use submission, and denies unauthenticated private reads', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1001'),
        buildPatientPayload(CLINIC_A, 'MF-1001', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-1001'),
        buildAppointmentPayload(CLINIC_A, 'APT-1001', 'MF-1001', USER_A_UID)
      )
    );

    const tokenHash = sha256Hex('valid-portal-token-alpha-0001');
    const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const { publicInvite, privateInvitation } = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-1001',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });

    // Dangling private invitation without public invite fails getAfter()
    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-ORPHAN'), privateInvitation)
    );

    // Atomic clinician invitation creation succeeds
    const createBatch = writeBatch(dbA);
    createBatch.set(doc(dbA, 'portalPublicInvites', tokenHash), publicInvite);
    createBatch.set(
      doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1001'),
      privateInvitation
    );
    await assertSucceeds(createBatch.commit());

    // Unauthenticated caller cannot list portalPublicInvites or read private clinic collections
    await assertFails(getDocs(collection(unauthDb, 'portalPublicInvites')));
    await assertFails(getDoc(doc(unauthDb, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1001')));
    await assertFails(getDocs(collection(unauthDb, 'clinics', CLINIC_A, 'portalInvitations')));
    await assertFails(getDocs(collection(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions')));
    await assertFails(getDoc(doc(unauthDb, 'portalTokenIndex', tokenHash)));

    // Valid unauthenticated single-document GET on portalPublicInvites succeeds and contains no patient PII
    const pubSnap = await assertSucceeds(getDoc(doc(unauthDb, 'portalPublicInvites', tokenHash)));
    assert.equal(pubSnap.data()?.clinicName, `Clinic ${CLINIC_A}`);
    assert.equal('patientId' in (pubSnap.data() ?? {}), false);
    assert.equal('patientName' in (pubSnap.data() ?? {}), false);
    assert.equal('appointmentId' in (pubSnap.data() ?? {}), false);

    // Unauthenticated patient creates write-once sealed submission
    await assertSucceeds(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_A, tokenHash)
      )
    );

    // Immediately after submission: public lookup AND duplicate submission are rejected
    await assertFails(getDoc(doc(unauthDb, 'portalPublicInvites', tokenHash)));
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_A, tokenHash, { feeling: 'Feeling well' })
      )
    );

    // Unauthenticated caller cannot read back or modify their own submission
    await assertFails(getDoc(doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash)));
    await assertFails(
      updateDoc(doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash), {
        concernsForDoctor: 'Tampered',
      })
    );
    await assertFails(deleteDoc(doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash)));
  });

  it('8. Phase 1 Portal: enforces atomic 4-doc clinician import, immutable patient answers, and terminal import/dismiss lock', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1001'),
        buildPatientPayload(CLINIC_A, 'MF-1001', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-1001'),
        buildAppointmentPayload(CLINIC_A, 'APT-1001', 'MF-1001', USER_A_UID)
      )
    );

    const tokenHash = sha256Hex('valid-portal-token-alpha-0002');
    const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const { publicInvite, privateInvitation } = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-1002',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });

    const createBatch = writeBatch(dbA);
    createBatch.set(doc(dbA, 'portalPublicInvites', tokenHash), publicInvite);
    createBatch.set(
      doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1002'),
      privateInvitation
    );
    await assertSucceeds(createBatch.commit());

    await assertSucceeds(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_A, tokenHash)
      )
    );

    // Clinician cannot modify patient answers inside portalSubmissions
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash), {
        feeling: 'Feeling well',
        importStatus: 'dismissed',
        importedByUid: USER_A_UID,
        importedAt: serverTimestamp(),
      })
    );

    // Incomplete import batch (missing checkIns/portalInvitations/portalPublicInvites) fails
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash), {
        importStatus: 'imported',
        importedByUid: USER_A_UID,
        importedCheckInId: 'CHK-IMP-1',
        importedAt: serverTimestamp(),
      })
    );

    // Incomplete import batch altering answers while copying to checkIns fails
    const badAnswerBatch = writeBatch(dbA);
    badAnswerBatch.set(doc(dbA, 'clinics', CLINIC_A, 'checkIns', 'CHK-IMP-BAD'), {
      id: 'CHK-IMP-BAD',
      clinicId: CLINIC_A,
      patientId: 'MF-1001',
      patientName: 'Arthur Pendelton',
      submittedAt: '2026-12-16 09:05 UTC',
      feeling: 'Feeling well', // altered!
      concernsForDoctor: 'Mild morning dizziness twice this week.',
      completedCareTasks: 'Yes, all tasks',
      contactRequested: true,
      preferredContactMethod: 'Phone Call',
      lastScheduledVisit: '2026-11-10',
      customAnswers: {},
      reviewStatus: 'Reviewed',
      reviewedBy: 'Dr. Claire Bennett, MD',
      reviewedAt: '2026-12-16 09:10 UTC',
      source: 'patient-portal',
      invitationId: 'INV-1002',
      appointmentId: 'APT-1001',
      appointmentDate: '2026-12-22',
      doctorName: 'Dr. Claire Bennett, MD',
      additionalNotes: 'Prefer morning callback.',
      createdByUid: USER_A_UID,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    badAnswerBatch.update(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1002'), {
      status: 'Submitted',
      submittedAtLabel: '2026-12-16 09:05 UTC',
      submissionId: 'CHK-IMP-BAD',
      updatedAt: serverTimestamp(),
    });
    badAnswerBatch.update(doc(dbA, 'portalPublicInvites', tokenHash), {
      status: 'Submitted',
      updatedAt: serverTimestamp(),
    });
    badAnswerBatch.update(doc(dbA, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash), {
      importStatus: 'imported',
      importedByUid: USER_A_UID,
      importedCheckInId: 'CHK-IMP-BAD',
      importedAt: serverTimestamp(),
    });
    await assertFails(badAnswerBatch.commit());

    // Complete 4-doc atomic clinician import succeeds
    const validImportBatch = writeBatch(dbA);
    validImportBatch.set(doc(dbA, 'clinics', CLINIC_A, 'checkIns', 'CHK-IMP-1'), {
      id: 'CHK-IMP-1',
      clinicId: CLINIC_A,
      patientId: 'MF-1001',
      patientName: 'Arthur Pendelton',
      submittedAt: '2026-12-16 09:05 UTC',
      feeling: 'Minor concerns',
      concernsForDoctor: 'Mild morning dizziness twice this week.',
      completedCareTasks: 'Yes, all tasks',
      contactRequested: true,
      preferredContactMethod: 'Phone Call',
      lastScheduledVisit: '2026-11-10',
      customAnswers: {},
      reviewStatus: 'Reviewed',
      reviewedBy: 'Dr. Claire Bennett, MD',
      reviewedAt: '2026-12-16 09:10 UTC',
      source: 'patient-portal',
      invitationId: 'INV-1002',
      appointmentId: 'APT-1001',
      appointmentDate: '2026-12-22',
      doctorName: 'Dr. Claire Bennett, MD',
      additionalNotes: 'Prefer morning callback.',
      createdByUid: USER_A_UID,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    validImportBatch.update(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1002'), {
      status: 'Submitted',
      submittedAtLabel: '2026-12-16 09:05 UTC',
      submissionId: 'CHK-IMP-1',
      updatedAt: serverTimestamp(),
    });
    validImportBatch.update(doc(dbA, 'portalPublicInvites', tokenHash), {
      status: 'Submitted',
      updatedAt: serverTimestamp(),
    });
    validImportBatch.update(doc(dbA, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash), {
      importStatus: 'imported',
      importedByUid: USER_A_UID,
      importedCheckInId: 'CHK-IMP-1',
      importedAt: serverTimestamp(),
    });
    await assertSucceeds(validImportBatch.commit());

    // Terminal lock: imported submission cannot be updated or deleted again
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash), {
        importStatus: 'dismissed',
        importedByUid: USER_A_UID,
        importedAt: serverTimestamp(),
      })
    );
    await assertFails(deleteDoc(doc(dbA, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash)));

    // Dismissed submission also becomes permanently terminal
    const tokenHash2 = sha256Hex('valid-portal-token-alpha-0003');
    const invite2 = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-1003',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash: tokenHash2,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const b2 = writeBatch(dbA);
    b2.set(doc(dbA, 'portalPublicInvites', tokenHash2), invite2.publicInvite);
    b2.set(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1003'), invite2.privateInvitation);
    await assertSucceeds(b2.commit());
    await assertSucceeds(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash2),
        buildPortalSubmissionPayload(CLINIC_A, tokenHash2)
      )
    );
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash2), {
        importStatus: 'dismissed',
        importedByUid: USER_A_UID,
        importedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash2), {
        importStatus: 'pending',
      })
    );
  });

  it('9. Phase 1 Portal: rejects expired invitations, revoked invitations, and post-submission revocations', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1001'),
        buildPatientPayload(CLINIC_A, 'MF-1001', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-1001'),
        buildAppointmentPayload(CLINIC_A, 'APT-1001', 'MF-1001', USER_A_UID)
      )
    );

    // Seed an already-expired invitation using security-rules-disabled helper
    const expiredHash = sha256Hex('expired-portal-token-0001');
    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      const adminFs = adminCtx.firestore();
      const pastTs = Timestamp.fromMillis(Date.now() - 120_000);
      await setDoc(doc(adminFs, 'portalPublicInvites', expiredHash), {
        tokenHash: expiredHash,
        clinicId: CLINIC_A,
        clinicName: `Clinic ${CLINIC_A}`,
        appointmentDate: '2026-12-22',
        doctorName: 'Dr. Claire Bennett, MD',
        questionnaire: FIXED_PORTAL_QUESTIONS,
        status: 'Created',
        expiresAt: pastTs,
        createdAt: pastTs,
        updatedAt: pastTs,
      });
    });

    // Expired link rejected for both GET and submission CREATE
    await assertFails(getDoc(doc(unauthDb, 'portalPublicInvites', expiredHash)));
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', expiredHash),
        buildPortalSubmissionPayload(CLINIC_A, expiredHash)
      )
    );

    // Revoked invitation blocks public GET and submission CREATE
    const revHash = sha256Hex('revoked-portal-token-0001');
    const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const { publicInvite, privateInvitation } = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-REV-1',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash: revHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const createBatch = writeBatch(dbA);
    createBatch.set(doc(dbA, 'portalPublicInvites', revHash), publicInvite);
    createBatch.set(
      doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-REV-1'),
      privateInvitation
    );
    await assertSucceeds(createBatch.commit());

    const revokeBatch = writeBatch(dbA);
    revokeBatch.update(doc(dbA, 'portalPublicInvites', revHash), {
      status: 'Revoked',
      updatedAt: serverTimestamp(),
    });
    revokeBatch.update(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-REV-1'), {
      status: 'Revoked',
      revokedAtLabel: '2026-12-16 09:05 UTC',
      revokedByUid: USER_A_UID,
      revokedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(revokeBatch.commit());

    await assertFails(getDoc(doc(unauthDb, 'portalPublicInvites', revHash)));
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', revHash),
        buildPortalSubmissionPayload(CLINIC_A, revHash)
      )
    );

    // Cannot revoke after patient submission already exists
    const postSubHash = sha256Hex('post-submit-revoke-token-0001');
    const postInvite = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-POST-1',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash: postSubHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const b2 = writeBatch(dbA);
    b2.set(doc(dbA, 'portalPublicInvites', postSubHash), postInvite.publicInvite);
    b2.set(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-POST-1'), postInvite.privateInvitation);
    await assertSucceeds(b2.commit());
    await assertSucceeds(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', postSubHash),
        buildPortalSubmissionPayload(CLINIC_A, postSubHash)
      )
    );

    const lateRevoke = writeBatch(dbA);
    lateRevoke.update(doc(dbA, 'portalPublicInvites', postSubHash), {
      status: 'Revoked',
      updatedAt: serverTimestamp(),
    });
    lateRevoke.update(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-POST-1'), {
      status: 'Revoked',
      revokedAtLabel: '2026-12-16 09:05 UTC',
      revokedByUid: USER_A_UID,
      revokedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertFails(lateRevoke.commit());
  });

  it('10. Phase 1 Portal: rejects cross-clinic manipulation, forged clinic IDs, and unexpected or PII-like submission fields', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1001'),
        buildPatientPayload(CLINIC_A, 'MF-1001', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-1001'),
        buildAppointmentPayload(CLINIC_A, 'APT-1001', 'MF-1001', USER_A_UID)
      )
    );

    const tokenHash = sha256Hex('clinic-a-portal-token-0001');
    const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const { publicInvite, privateInvitation } = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-X-1',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const createBatch = writeBatch(dbA);
    createBatch.set(doc(dbA, 'portalPublicInvites', tokenHash), publicInvite);
    createBatch.set(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-X-1'), privateInvitation);
    await assertSucceeds(createBatch.commit());

    // Cross-clinic reads, creations, updates, and revocations denied
    await assertFails(getDoc(doc(dbB, 'clinics', CLINIC_A, 'portalInvitations', 'INV-X-1')));
    await assertFails(getDocs(collection(dbB, 'clinics', CLINIC_A, 'portalInvitations')));
    await assertFails(getDocs(collection(dbB, 'clinics', CLINIC_A, 'portalSubmissions')));
    await assertFails(
      updateDoc(doc(dbB, 'portalPublicInvites', tokenHash), {
        status: 'Revoked',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(
        doc(dbB, 'portalPublicInvites', sha256Hex('forged-clinic-b-token')),
        {
          ...publicInvite,
          tokenHash: sha256Hex('forged-clinic-b-token'),
          clinicId: CLINIC_A,
        }
      )
    );

    // Forged clinicId route/body on public submission denied
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_B, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_B, tokenHash)
      )
    );
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_B, tokenHash)
      )
    );

    // Unexpected fields, identity fields, customAnswers, invalid hash, pre-imported status, and invalid sizes rejected
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_A, tokenHash, { customAnswers: { q1: 'oops' } })
      )
    );
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_A, tokenHash, { patientName: 'Arthur Pendelton' })
      )
    );
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_A, tokenHash, { importStatus: 'imported' })
      )
    );
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_A, tokenHash, {
          contactRequested: false,
          preferredContactMethod: 'Phone Call',
        })
      )
    );
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_A, tokenHash, { concernsForDoctor: 'C'.repeat(1001) })
      )
    );
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', 'not-a-sha256-hash'),
        buildPortalSubmissionPayload(CLINIC_A, 'not-a-sha256-hash')
      )
    );
  });

  it('11. Phase 4 Audit: denies unauthenticated enumeration/writes, cross-clinic hijacks, and revoked member portal access', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1001'),
        buildPatientPayload(CLINIC_A, 'MF-1001', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-1001'),
        buildAppointmentPayload(CLINIC_A, 'APT-1001', 'MF-1001', USER_A_UID)
      )
    );

    const tokenHash = sha256Hex('phase4-audit-token-0011');
    const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const { publicInvite, privateInvitation } = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-1101',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const seedBatch = writeBatch(dbA);
    seedBatch.set(doc(dbA, 'portalPublicInvites', tokenHash), publicInvite);
    seedBatch.set(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1101'), privateInvitation);
    await assertSucceeds(seedBatch.commit());

    // Unauthenticated users cannot list or modify any private or public collections
    await assertFails(getDocs(collection(unauthDb, 'clinics', CLINIC_A, 'appointments')));
    await assertFails(getDocs(collection(unauthDb, 'clinics', CLINIC_A, 'checkIns')));
    await assertFails(getDocs(collection(unauthDb, 'clinics', CLINIC_A, 'activities')));
    await assertFails(getDocs(collection(unauthDb, 'clinics', CLINIC_A, 'members')));
    await assertFails(getDoc(doc(unauthDb, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1101')));
    await assertFails(getDocs(collection(unauthDb, 'clinics', CLINIC_A, 'portalInvitations')));
    await assertFails(getDocs(collection(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions')));
    await assertFails(getDocs(collection(unauthDb, 'portalPublicInvites')));
    await assertFails(
      setDoc(doc(unauthDb, 'portalPublicInvites', sha256Hex('unauth-create-token')), {
        ...publicInvite,
        tokenHash: sha256Hex('unauth-create-token'),
      })
    );
    await assertFails(
      updateDoc(doc(unauthDb, 'portalPublicInvites', tokenHash), {
        status: 'Revoked',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(deleteDoc(doc(unauthDb, 'portalPublicInvites', tokenHash)));
    await assertFails(
      updateDoc(doc(unauthDb, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1101'), {
        status: 'Revoked',
        updatedAt: serverTimestamp(),
      })
    );

    // Public patient submits check-in to Clinic A
    await assertSucceeds(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash),
        buildPortalSubmissionPayload(CLINIC_A, tokenHash)
      )
    );

    // Cross-clinic clinician (Clinic B) cannot dismiss, import, create check-ins, or create invitations in Clinic A
    await assertFails(
      updateDoc(doc(dbB, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash), {
        importStatus: 'dismissed',
        importedByUid: USER_B_UID,
        importedAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(dbB, 'clinics', CLINIC_A, 'checkIns', 'CHK-CROSS-HIJACK'), {
        id: 'CHK-CROSS-HIJACK',
        clinicId: CLINIC_A,
        patientId: 'MF-1001',
        patientName: 'Arthur Pendelton',
        submittedAt: '2026-12-16 09:05 UTC',
        feeling: 'Minor concerns',
        concernsForDoctor: 'Mild morning dizziness twice this week.',
        completedCareTasks: 'Yes, all tasks',
        contactRequested: true,
        preferredContactMethod: 'Phone Call',
        lastScheduledVisit: '2026-11-10',
        customAnswers: {},
        reviewStatus: 'Awaiting Clinic Review',
        source: 'staff-preview',
        createdByUid: USER_B_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    const crossHash = sha256Hex('cross-clinic-hijack-token');
    const crossPayloads = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-HIJACK',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash: crossHash,
      createdByUid: USER_B_UID,
      expiresAt,
    });
    const crossBatch = writeBatch(dbB);
    crossBatch.set(doc(dbB, 'portalPublicInvites', crossHash), crossPayloads.publicInvite);
    crossBatch.set(
      doc(dbB, 'clinics', CLINIC_A, 'portalInvitations', 'INV-HIJACK'),
      crossPayloads.privateInvitation
    );
    await assertFails(crossBatch.commit());

    // Revoked clinic member immediately loses portal read/write access
    await assertSucceeds(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        uid: STAFF_A_UID,
        clinicId: CLINIC_A,
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
      })
    );
    const staffDb = testEnv
      .authenticatedContext(STAFF_A_UID, {
        email: 'staff@example.org',
        email_verified: true,
      })
      .firestore();

    await assertSucceeds(getDoc(doc(staffDb, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1101')));
    await assertSucceeds(getDoc(doc(staffDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash)));

    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        status: 'revoked',
      })
    );
    await assertFails(getDoc(doc(staffDb, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1101')));
    await assertFails(getDocs(collection(staffDb, 'clinics', CLINIC_A, 'portalSubmissions')));
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'portalSubmissions', tokenHash), {
        importStatus: 'dismissed',
        importedByUid: STAFF_A_UID,
        importedAt: serverTimestamp(),
      })
    );
  });

  it('12. Phase 4 Audit: enforces portal zero-PII/schema invariants, timestamp integrity, and existing clinic write guards', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID),
        {
          uid: STAFF_A_UID,
          clinicId: CLINIC_A,
          displayName: 'Staff Coordinator',
          role: 'staff',
          status: 'active',
          joinedAt: serverTimestamp(),
        }
      )
    );
    const staffDb = testEnv
      .authenticatedContext(STAFF_A_UID, {
        email: 'staff@example.org',
        email_verified: true,
      })
      .firestore();

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1001'),
        buildPatientPayload(CLINIC_A, 'MF-1001', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1002'),
        buildPatientPayload(CLINIC_A, 'MF-1002', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-1001'),
        buildAppointmentPayload(CLINIC_A, 'APT-1001', 'MF-1001', USER_A_UID)
      )
    );

    const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);

    // portalPublicInvites rejects ghost PII fields and 'custom' question key
    const piiHash = sha256Hex('ghost-pii-invite-token');
    const piiInvite = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-PII',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash: piiHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const piiBatch = writeBatch(dbA);
    piiBatch.set(doc(dbA, 'portalPublicInvites', piiHash), {
      ...piiInvite.publicInvite,
      patientName: 'Arthur Pendelton',
    });
    piiBatch.set(
      doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-PII'),
      piiInvite.privateInvitation
    );
    await assertFails(piiBatch.commit());

    const customQHash = sha256Hex('custom-q-invite-token');
    const customQInvite = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-CUSTOMQ',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash: customQHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const customQBatch = writeBatch(dbA);
    customQBatch.set(doc(dbA, 'portalPublicInvites', customQHash), {
      ...customQInvite.publicInvite,
      questionnaire: [
        {
          id: 'PQ-C',
          prompt: 'Custom prompt',
          fieldKey: 'custom',
          required: false,
        },
      ],
    });
    customQBatch.set(
      doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-CUSTOMQ'),
      customQInvite.privateInvitation
    );
    await assertFails(customQBatch.commit());

    // portalInvitations rejects mismatched patientId/appointmentId linkage
    const mismatchHash = sha256Hex('mismatch-patient-appt-token');
    const mismatchInvite = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-MISMATCH',
      patientId: 'MF-1002',
      appointmentId: 'APT-1001', // belongs to MF-1001
      tokenHash: mismatchHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const mismatchBatch = writeBatch(dbA);
    mismatchBatch.set(doc(dbA, 'portalPublicInvites', mismatchHash), mismatchInvite.publicInvite);
    mismatchBatch.set(
      doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-MISMATCH'),
      mismatchInvite.privateInvitation
    );
    await assertFails(mismatchBatch.commit());

    // Valid invitation for submission validation edge cases
    const validHash = sha256Hex('phase4-submission-edge-token');
    const validInvite = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-1201',
      patientId: 'MF-1001',
      appointmentId: 'APT-1001',
      tokenHash: validHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const okSeed = writeBatch(dbA);
    okSeed.set(doc(dbA, 'portalPublicInvites', validHash), validInvite.publicInvite);
    okSeed.set(
      doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1201'),
      validInvite.privateInvitation
    );
    await assertSucceeds(okSeed.commit());

    // Forged client timestamps, oversized notes, inconsistent contactMethod, invalid enum rejected
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', validHash),
        buildPortalSubmissionPayload(CLINIC_A, validHash, {
          submittedAt: Timestamp.fromMillis(Date.now() - 60_000),
        })
      )
    );
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', validHash),
        buildPortalSubmissionPayload(CLINIC_A, validHash, {
          additionalNotes: 'N'.repeat(501),
        })
      )
    );
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', validHash),
        buildPortalSubmissionPayload(CLINIC_A, validHash, {
          contactRequested: true,
          preferredContactMethod: 'No Contact Needed',
        })
      )
    );
    await assertFails(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', validHash),
        buildPortalSubmissionPayload(CLINIC_A, validHash, {
          feeling: 'Critical',
        })
      )
    );

    // Valid submission succeeds; altering concernsForDoctor during import fails
    await assertSucceeds(
      setDoc(
        doc(unauthDb, 'clinics', CLINIC_A, 'portalSubmissions', validHash),
        buildPortalSubmissionPayload(CLINIC_A, validHash)
      )
    );

    const badConcernsBatch = writeBatch(dbA);
    badConcernsBatch.set(doc(dbA, 'clinics', CLINIC_A, 'checkIns', 'CHK-IMP-MOD'), {
      id: 'CHK-IMP-MOD',
      clinicId: CLINIC_A,
      patientId: 'MF-1001',
      patientName: 'Arthur Pendelton',
      submittedAt: '2026-12-16 09:05 UTC',
      feeling: 'Minor concerns',
      concernsForDoctor: 'Modified by staff!',
      completedCareTasks: 'Yes, all tasks',
      contactRequested: true,
      preferredContactMethod: 'Phone Call',
      lastScheduledVisit: '2026-11-10',
      customAnswers: {},
      reviewStatus: 'Reviewed',
      reviewedBy: 'Dr. Claire Bennett, MD',
      reviewedAt: '2026-12-16 09:10 UTC',
      source: 'patient-portal',
      invitationId: 'INV-1201',
      appointmentId: 'APT-1001',
      appointmentDate: '2026-12-22',
      doctorName: 'Dr. Claire Bennett, MD',
      additionalNotes: 'Prefer morning callback.',
      createdByUid: USER_A_UID,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    badConcernsBatch.update(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-1201'), {
      status: 'Submitted',
      submittedAtLabel: '2026-12-16 09:05 UTC',
      submissionId: 'CHK-IMP-MOD',
      updatedAt: serverTimestamp(),
    });
    badConcernsBatch.update(doc(dbA, 'portalPublicInvites', validHash), {
      status: 'Submitted',
      updatedAt: serverTimestamp(),
    });
    badConcernsBatch.update(doc(dbA, 'clinics', CLINIC_A, 'portalSubmissions', validHash), {
      importStatus: 'imported',
      importedByUid: USER_A_UID,
      importedCheckInId: 'CHK-IMP-MOD',
      importedAt: serverTimestamp(),
    });
    await assertFails(badConcernsBatch.commit());

    // Existing protections: activities append-only & owner-delete, checkIns review lock, completed appointment owner-only update
    await assertSucceeds(
      setDoc(doc(staffDb, 'clinics', CLINIC_A, 'activities', 'ACT-1201'), {
        id: 'ACT-1201',
        clinicId: CLINIC_A,
        timestamp: '2026-12-16 09:10 UTC',
        type: 'appointment',
        title: 'Follow-up scheduled',
        detail: 'Created routine appointment.',
        patientId: 'MF-1001',
        createdByUid: STAFF_A_UID,
        createdAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'activities', 'ACT-1201'), {
        title: 'Tampered activity',
      })
    );
    await assertFails(deleteDoc(doc(staffDb, 'clinics', CLINIC_A, 'activities', 'ACT-1201')));
    await assertSucceeds(deleteDoc(doc(dbA, 'clinics', CLINIC_A, 'activities', 'ACT-1201')));

    await assertSucceeds(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'appointments', 'APT-1001'), {
        status: 'Completed',
        reminderStatus: 'Sent',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'appointments', 'APT-1001'), {
        status: 'Scheduled',
        reminderStatus: 'Pending',
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-1001'), {
        status: 'Scheduled',
        reminderStatus: 'Pending',
        updatedAt: serverTimestamp(),
      })
    );
  });
});

