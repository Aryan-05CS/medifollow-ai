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
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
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
    email: email.toLowerCase(),
    displayName: `Dr. ${uid}`,
    role,
    status: 'active',
    joinedAt: serverTimestamp(),
    invitedByUid: uid,
    updatedAt: serverTimestamp(),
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
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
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
        email: 'beta@example.org',
        displayName: 'Attacker B',
        role: 'clinician',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_B_UID,
        updatedAt: serverTimestamp(),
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
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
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
        updatedAt: serverTimestamp(),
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
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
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
        updatedAt: serverTimestamp(),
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
          email: 'staff@example.org',
          displayName: 'Staff Coordinator',
          role: 'staff',
          status: 'active',
          joinedAt: serverTimestamp(),
          invitedByUid: USER_A_UID,
          updatedAt: serverTimestamp(),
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

  it('13. Phase 6A Staff Invites: owner creates atomic staff invite; non-owner, cross-clinic, list, and wrong-email reads fail', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    // Add active staff member in Clinic A (non-owner)
    await assertSucceeds(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        uid: STAFF_A_UID,
        clinicId: CLINIC_A,
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      })
    );
    const staffDb = testEnv
      .authenticatedContext(STAFF_A_UID, { email: 'staff@example.org', email_verified: true })
      .firestore();

    const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const tokenHash = sha256Hex('staff-invite-bob-secret-token');
    const invId = 'SINV-1301';

    // Non-owner cannot create staff invitations
    const nonOwnerBatch = writeBatch(staffDb);
    nonOwnerBatch.set(doc(staffDb, 'staffPublicInvites', tokenHash), {
      tokenHash,
      invitationId: invId,
      clinicId: CLINIC_A,
      clinicName: `Clinic ${CLINIC_A}`,
      invitedEmail: 'bob@example.org',
      role: 'clinician',
      invitedByUid: STAFF_A_UID,
      status: 'Pending',
      expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    nonOwnerBatch.set(doc(staffDb, 'clinics', CLINIC_A, 'staffInvitations', invId), {
      id: invId,
      clinicId: CLINIC_A,
      clinicName: `Clinic ${CLINIC_A}`,
      invitedEmail: 'bob@example.org',
      role: 'clinician',
      tokenHash,
      status: 'Pending',
      expiresAt,
      createdAtLabel: '2026-12-17 09:00 UTC',
      invitedByUid: STAFF_A_UID,
      invitedByName: 'Staff Coordinator',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertFails(nonOwnerBatch.commit());

    // Clinic B owner cannot create invite into Clinic A
    const crossBatch = writeBatch(dbB);
    crossBatch.set(doc(dbB, 'staffPublicInvites', tokenHash), {
      tokenHash,
      invitationId: invId,
      clinicId: CLINIC_A,
      clinicName: `Clinic ${CLINIC_A}`,
      invitedEmail: 'bob@example.org',
      role: 'clinician',
      invitedByUid: USER_B_UID,
      status: 'Pending',
      expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    crossBatch.set(doc(dbB, 'clinics', CLINIC_A, 'staffInvitations', invId), {
      id: invId,
      clinicId: CLINIC_A,
      clinicName: `Clinic ${CLINIC_A}`,
      invitedEmail: 'bob@example.org',
      role: 'clinician',
      tokenHash,
      status: 'Pending',
      expiresAt,
      createdAtLabel: '2026-12-17 09:00 UTC',
      invitedByUid: USER_B_UID,
      invitedByName: 'Attacker B',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertFails(crossBatch.commit());

    // Owner creates atomic 3-doc staff invite (staffPublicInvites + staffInvitations + activity)
    const ownerBatch = writeBatch(dbA);
    ownerBatch.set(doc(dbA, 'staffPublicInvites', tokenHash), {
      tokenHash,
      invitationId: invId,
      clinicId: CLINIC_A,
      clinicName: `Clinic ${CLINIC_A}`,
      invitedEmail: 'bob@example.org',
      role: 'clinician',
      invitedByUid: USER_A_UID,
      status: 'Pending',
      expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    ownerBatch.set(doc(dbA, 'clinics', CLINIC_A, 'staffInvitations', invId), {
      id: invId,
      clinicId: CLINIC_A,
      clinicName: `Clinic ${CLINIC_A}`,
      invitedEmail: 'bob@example.org',
      role: 'clinician',
      tokenHash,
      status: 'Pending',
      expiresAt,
      createdAtLabel: '2026-12-17 09:00 UTC',
      invitedByUid: USER_A_UID,
      invitedByName: `Dr. ${USER_A_UID}`,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    ownerBatch.set(doc(dbA, 'clinics', CLINIC_A, 'activities', 'ACT-SINV-1301'), {
      id: 'ACT-SINV-1301',
      clinicId: CLINIC_A,
      timestamp: '2026-12-17 09:00 UTC',
      type: 'note',
      title: 'Staff invitation created',
      detail: 'Invited bob@example.org as clinician',
      createdByUid: USER_A_UID,
      createdAt: serverTimestamp(),
    });
    await assertSucceeds(ownerBatch.commit());

    // List denied on staffPublicInvites for everyone; unauthenticated & wrong-email get denied
    await assertFails(getDocs(collection(unauthDb, 'staffPublicInvites')));
    await assertFails(getDocs(collection(dbA, 'staffPublicInvites')));
    await assertFails(getDoc(doc(unauthDb, 'staffPublicInvites', tokenHash)));

    const wrongUserDb = testEnv
      .authenticatedContext('uid-alice', { email: 'alice@example.org', email_verified: true })
      .firestore();
    await assertFails(getDoc(doc(wrongUserDb, 'staffPublicInvites', tokenHash)));

    // Non-owner Clinic A staff cannot read staffInvitations
    await assertFails(getDoc(doc(staffDb, 'clinics', CLINIC_A, 'staffInvitations', invId)));

    // Matching verified invitee can read staffPublicInvites/{tokenHash} while Pending
    const bobDb = testEnv
      .authenticatedContext('uid-bob', { email: 'bob@example.org', email_verified: true })
      .firestore();
    await assertSucceeds(getDoc(doc(bobDb, 'staffPublicInvites', tokenHash)));
    await assertFails(getDoc(doc(bobDb, 'clinics', CLINIC_A, 'staffInvitations', invId)));

    // Non-owner cannot revoke; owner can atomically revoke
    const nonOwnerRevoke = writeBatch(staffDb);
    nonOwnerRevoke.update(doc(staffDb, 'staffPublicInvites', tokenHash), {
      status: 'Revoked',
      updatedAt: serverTimestamp(),
    });
    nonOwnerRevoke.update(doc(staffDb, 'clinics', CLINIC_A, 'staffInvitations', invId), {
      status: 'Revoked',
      revokedByUid: STAFF_A_UID,
      revokedAtLabel: '2026-12-17 09:05 UTC',
      revokedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertFails(nonOwnerRevoke.commit());

    const ownerRevoke = writeBatch(dbA);
    ownerRevoke.update(doc(dbA, 'staffPublicInvites', tokenHash), {
      status: 'Revoked',
      updatedAt: serverTimestamp(),
    });
    ownerRevoke.update(doc(dbA, 'clinics', CLINIC_A, 'staffInvitations', invId), {
      status: 'Revoked',
      revokedByUid: USER_A_UID,
      revokedAtLabel: '2026-12-17 09:05 UTC',
      revokedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(ownerRevoke.commit());

    // After revocation, invitee can no longer read staffPublicInvites
    await assertFails(getDoc(doc(bobDb, 'staffPublicInvites', tokenHash)));
  });

  it('14. Phase 6A Staff Join: verified invitee atomically joins via 5-doc batch; mismatch, expired, replay, and clinic-switch attempts fail', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();

    // Seed an existing Clinic B owner whose verified email matches an invite to test single-clinic lock
    await seedClinicWithOwner(USER_B_UID, 'existing-user@example.org', CLINIC_B);

    const expiresFuture = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const bobTokenHash = sha256Hex('bob-join-secret-token-1401');
    const bobInvId = 'SINV-1401';

    const seedBobInvite = writeBatch(dbA);
    seedBobInvite.set(doc(dbA, 'staffPublicInvites', bobTokenHash), {
      tokenHash: bobTokenHash,
      invitationId: bobInvId,
      clinicId: CLINIC_A,
      clinicName: `Clinic ${CLINIC_A}`,
      invitedEmail: 'bob@example.org',
      role: 'clinician',
      invitedByUid: USER_A_UID,
      status: 'Pending',
      expiresAt: expiresFuture,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    seedBobInvite.set(doc(dbA, 'clinics', CLINIC_A, 'staffInvitations', bobInvId), {
      id: bobInvId,
      clinicId: CLINIC_A,
      clinicName: `Clinic ${CLINIC_A}`,
      invitedEmail: 'bob@example.org',
      role: 'clinician',
      tokenHash: bobTokenHash,
      status: 'Pending',
      expiresAt: expiresFuture,
      createdAtLabel: '2026-12-17 09:00 UTC',
      invitedByUid: USER_A_UID,
      invitedByName: `Dr. ${USER_A_UID}`,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(seedBobInvite.commit());

    // Wrong email cannot accept Bob's invitation
    const aliceDb = testEnv
      .authenticatedContext('uid-alice', { email: 'alice@example.org', email_verified: true })
      .firestore();
    const aliceJoin = writeBatch(aliceDb);
    aliceJoin.update(doc(aliceDb, 'staffPublicInvites', bobTokenHash), {
      status: 'Accepted',
      updatedAt: serverTimestamp(),
    });
    aliceJoin.update(doc(aliceDb, 'clinics', CLINIC_A, 'staffInvitations', bobInvId), {
      status: 'Accepted',
      acceptedByUid: 'uid-alice',
      acceptedAtLabel: '2026-12-17 09:10 UTC',
      acceptedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    aliceJoin.set(doc(aliceDb, 'clinics', CLINIC_A, 'members', 'uid-alice'), {
      uid: 'uid-alice',
      clinicId: CLINIC_A,
      email: 'alice@example.org',
      displayName: 'Alice Wrong',
      role: 'clinician',
      status: 'active',
      joinedAt: serverTimestamp(),
      invitedByUid: USER_A_UID,
      updatedAt: serverTimestamp(),
      invitationId: bobInvId,
    });
    aliceJoin.set(doc(aliceDb, 'users', 'uid-alice'), {
      uid: 'uid-alice',
      email: 'alice@example.org',
      displayName: 'Alice Wrong',
      clinicId: CLINIC_A,
      role: 'clinician',
      specialty: 'Diabetes Care',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertFails(aliceJoin.commit());

    // Existing user who already belongs to Clinic B cannot join Clinic A even with matching invited email
    const existingTokenHash = sha256Hex('existing-user-invite-1402');
    const existingInvId = 'SINV-1402';
    const seedExistingInv = writeBatch(dbA);
    seedExistingInv.set(doc(dbA, 'staffPublicInvites', existingTokenHash), {
      tokenHash: existingTokenHash,
      invitationId: existingInvId,
      clinicId: CLINIC_A,
      clinicName: `Clinic ${CLINIC_A}`,
      invitedEmail: 'existing-user@example.org',
      role: 'staff',
      invitedByUid: USER_A_UID,
      status: 'Pending',
      expiresAt: expiresFuture,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    seedExistingInv.set(doc(dbA, 'clinics', CLINIC_A, 'staffInvitations', existingInvId), {
      id: existingInvId,
      clinicId: CLINIC_A,
      clinicName: `Clinic ${CLINIC_A}`,
      invitedEmail: 'existing-user@example.org',
      role: 'staff',
      tokenHash: existingTokenHash,
      status: 'Pending',
      expiresAt: expiresFuture,
      createdAtLabel: '2026-12-17 09:00 UTC',
      invitedByUid: USER_A_UID,
      invitedByName: `Dr. ${USER_A_UID}`,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(seedExistingInv.commit());

    const existingUserDb = testEnv
      .authenticatedContext(USER_B_UID, {
        email: 'existing-user@example.org',
        email_verified: true,
      })
      .firestore();
    const switchBatch = writeBatch(existingUserDb);
    switchBatch.update(doc(existingUserDb, 'staffPublicInvites', existingTokenHash), {
      status: 'Accepted',
      updatedAt: serverTimestamp(),
    });
    switchBatch.update(doc(existingUserDb, 'clinics', CLINIC_A, 'staffInvitations', existingInvId), {
      status: 'Accepted',
      acceptedByUid: USER_B_UID,
      acceptedAtLabel: '2026-12-17 09:12 UTC',
      acceptedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    switchBatch.set(doc(existingUserDb, 'clinics', CLINIC_A, 'members', USER_B_UID), {
      uid: USER_B_UID,
      clinicId: CLINIC_A,
      email: 'existing-user@example.org',
      displayName: 'Clinic B Owner',
      role: 'staff',
      status: 'active',
      joinedAt: serverTimestamp(),
      invitedByUid: USER_A_UID,
      updatedAt: serverTimestamp(),
      invitationId: existingInvId,
    });
    await assertFails(switchBatch.commit());

    // Valid 5-doc atomic join by Bob (staffPublicInvites + staffInvitations + members + users + activities)
    const bobDb = testEnv
      .authenticatedContext('uid-bob', { email: 'bob@example.org', email_verified: true })
      .firestore();
    const bobJoin = writeBatch(bobDb);
    bobJoin.update(doc(bobDb, 'staffPublicInvites', bobTokenHash), {
      status: 'Accepted',
      updatedAt: serverTimestamp(),
    });
    bobJoin.update(doc(bobDb, 'clinics', CLINIC_A, 'staffInvitations', bobInvId), {
      status: 'Accepted',
      acceptedByUid: 'uid-bob',
      acceptedAtLabel: '2026-12-17 09:15 UTC',
      acceptedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    bobJoin.set(doc(bobDb, 'clinics', CLINIC_A, 'members', 'uid-bob'), {
      uid: 'uid-bob',
      clinicId: CLINIC_A,
      email: 'bob@example.org',
      displayName: 'Dr. Bob Lee',
      role: 'clinician',
      status: 'active',
      joinedAt: serverTimestamp(),
      invitedByUid: USER_A_UID,
      updatedAt: serverTimestamp(),
      invitationId: bobInvId,
    });
    bobJoin.set(doc(bobDb, 'users', 'uid-bob'), {
      uid: 'uid-bob',
      email: 'bob@example.org',
      displayName: 'Dr. Bob Lee',
      clinicId: CLINIC_A,
      role: 'clinician',
      specialty: 'Diabetes & Follow-Up Care',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    bobJoin.set(doc(bobDb, 'clinics', CLINIC_A, 'activities', 'ACT-JOIN-BOB'), {
      id: 'ACT-JOIN-BOB',
      clinicId: CLINIC_A,
      timestamp: '2026-12-17 09:15 UTC',
      type: 'note',
      title: 'Staff invitation accepted',
      detail: 'Dr. Bob Lee (bob@example.org) joined as clinician',
      createdByUid: 'uid-bob',
      createdAt: serverTimestamp(),
    });
    await assertSucceeds(bobJoin.commit());

    // Duplicate replay attempt on Bob's accepted invite fails
    const replayBatch = writeBatch(bobDb);
    replayBatch.update(doc(bobDb, 'staffPublicInvites', bobTokenHash), {
      status: 'Accepted',
      updatedAt: serverTimestamp(),
    });
    await assertFails(replayBatch.commit());

    // Bob now has clinic patient access, but not owner-only clinic settings or staffInvitations access
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-1401'),
        buildPatientPayload(CLINIC_A, 'MF-1401', USER_A_UID)
      )
    );
    await assertSucceeds(getDoc(doc(bobDb, 'clinics', CLINIC_A, 'patients', 'MF-1401')));
    await assertFails(getDoc(doc(bobDb, 'clinics', CLINIC_A, 'staffInvitations', bobInvId)));
    await assertFails(
      updateDoc(doc(bobDb, 'clinics', CLINIC_A), {
        clinicName: 'Renamed By Non-Owner',
        updatedAt: serverTimestamp(),
      })
    );

    // Expired staff invitation cannot be accepted even by matching verified email
    const expiredTokenHash = sha256Hex('expired-staff-invite-1403');
    const expiredInvId = 'SINV-1403';
    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      const adminDb = adminCtx.firestore();
      await setDoc(doc(adminDb, 'staffPublicInvites', expiredTokenHash), {
        tokenHash: expiredTokenHash,
        invitationId: expiredInvId,
        clinicId: CLINIC_A,
        clinicName: `Clinic ${CLINIC_A}`,
        invitedEmail: 'carol@example.org',
        role: 'staff',
        invitedByUid: USER_A_UID,
        status: 'Pending',
        expiresAt: Timestamp.fromMillis(Date.now() - 60_000),
        createdAt: Timestamp.fromMillis(Date.now() - 120_000),
        updatedAt: Timestamp.fromMillis(Date.now() - 120_000),
      });
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'staffInvitations', expiredInvId), {
        id: expiredInvId,
        clinicId: CLINIC_A,
        clinicName: `Clinic ${CLINIC_A}`,
        invitedEmail: 'carol@example.org',
        role: 'staff',
        tokenHash: expiredTokenHash,
        status: 'Pending',
        expiresAt: Timestamp.fromMillis(Date.now() - 60_000),
        createdAtLabel: '2026-12-16 09:00 UTC',
        invitedByUid: USER_A_UID,
        invitedByName: `Dr. ${USER_A_UID}`,
        createdAt: Timestamp.fromMillis(Date.now() - 120_000),
        updatedAt: Timestamp.fromMillis(Date.now() - 120_000),
      });
    });

    const carolDb = testEnv
      .authenticatedContext('uid-carol', { email: 'carol@example.org', email_verified: true })
      .firestore();
    await assertFails(getDoc(doc(carolDb, 'staffPublicInvites', expiredTokenHash)));
  });

  it('15. Phase 6A Roles & Revocation: owner updates member role + syncs users profile, owner self-revocation blocked, and revoked member loses access', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();

    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      const adminDb = adminCtx.firestore();
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        uid: STAFF_A_UID,
        clinicId: CLINIC_A,
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        role: 'clinician',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(adminDb, 'users', STAFF_A_UID), {
        uid: STAFF_A_UID,
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        clinicId: CLINIC_A,
        role: 'clinician',
        specialty: 'Care Coordination',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(
        doc(adminDb, 'clinics', CLINIC_A, 'patients', 'MF-1501'),
        buildPatientPayload(CLINIC_A, 'MF-1501', USER_A_UID)
      );
    });

    const staffDb = testEnv
      .authenticatedContext(STAFF_A_UID, { email: 'staff@example.org', email_verified: true })
      .firestore();

    // Non-owner cannot change member roles
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        role: 'staff',
        updatedAt: serverTimestamp(),
      })
    );

    // Owner atomically updates member role + syncs /users/{uid}.role
    const roleSyncBatch = writeBatch(dbA);
    roleSyncBatch.update(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
      role: 'staff',
      updatedAt: serverTimestamp(),
    });
    roleSyncBatch.update(doc(dbA, 'users', STAFF_A_UID), {
      role: 'staff',
      updatedAt: serverTimestamp(),
    });
    roleSyncBatch.set(doc(dbA, 'clinics', CLINIC_A, 'activities', 'ACT-ROLE-1501'), {
      id: 'ACT-ROLE-1501',
      clinicId: CLINIC_A,
      timestamp: '2026-12-17 09:20 UTC',
      type: 'note',
      title: 'Member role changed',
      detail: 'Changed Staff Coordinator from clinician to staff',
      createdByUid: USER_A_UID,
      createdAt: serverTimestamp(),
    });
    await assertSucceeds(roleSyncBatch.commit());

    // Owner cannot revoke or delete themselves
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'members', USER_A_UID), {
        status: 'revoked',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(deleteDoc(doc(dbA, 'clinics', CLINIC_A, 'members', USER_A_UID)));

    // Owner revokes staff member -> immediate loss of access + cannot self-reactivate
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        status: 'revoked',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(getDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-1501')));
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        status: 'active',
        updatedAt: serverTimestamp(),
      })
    );

    // Owner reactivates staff member -> access restored
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        status: 'active',
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(getDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-1501')));
  });

  it('16. Phase 6B.2 Patient Lifecycle: backward compatibility for legacy patients, active creation, owner/clinician archive & restore, and staff/revoked/delete blocks', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();

    const CLINICIAN_A_UID = 'uid-clinician-alpha';
    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      const adminDb = adminCtx.firestore();
      // Active non-owner clinician and active staff in Clinic A
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'members', CLINICIAN_A_UID), {
        uid: CLINICIAN_A_UID,
        clinicId: CLINIC_A,
        email: 'clinician@example.org',
        displayName: 'Dr. Priya Patel',
        role: 'clinician',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        uid: STAFF_A_UID,
        clinicId: CLINIC_A,
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      });
      // Legacy patient created BEFORE Stage 6B.2 (no recordStatus field)
      await setDoc(
        doc(adminDb, 'clinics', CLINIC_A, 'patients', 'MF-LEGACY-1'),
        buildPatientPayload(CLINIC_A, 'MF-LEGACY-1', USER_A_UID)
      );
      await setDoc(
        doc(adminDb, 'clinics', CLINIC_A, 'appointments', 'APT-LEGACY-1'),
        buildAppointmentPayload(CLINIC_A, 'APT-LEGACY-1', 'MF-LEGACY-1', USER_A_UID)
      );
    });

    const clinicianDb = testEnv
      .authenticatedContext(CLINICIAN_A_UID, { email: 'clinician@example.org', email_verified: true })
      .firestore();
    const staffDb = testEnv
      .authenticatedContext(STAFF_A_UID, { email: 'staff@example.org', email_verified: true })
      .firestore();

    // 1. Existing patient without recordStatus remains readable and updatable
    await assertSucceeds(getDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-LEGACY-1')));
    await assertSucceeds(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-LEGACY-1'), {
        phone: '(555) 014-9999',
        updatedAt: serverTimestamp(),
        updatedByUid: STAFF_A_UID,
      })
    );

    // 2. New patients can be created with recordStatus: 'active' (and cannot be created already archived)
    await assertSucceeds(
      setDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2'), {
        ...buildPatientPayload(CLINIC_A, 'MF-NEW-6B2', STAFF_A_UID),
        recordStatus: 'active',
      })
    );
    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-NEW-ARCH'), {
        ...buildPatientPayload(CLINIC_A, 'MF-NEW-ARCH', USER_A_UID),
        recordStatus: 'archived',
        archivedAt: serverTimestamp(),
        archivedByUid: USER_A_UID,
      })
    );

    // 5 & 6. Staff cannot archive, restore, modify archive metadata, or spoof updatedByUid
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2'), {
        recordStatus: 'archived',
        archivedAt: serverTimestamp(),
        archivedByUid: STAFF_A_UID,
        updatedAt: serverTimestamp(),
        updatedByUid: STAFF_A_UID,
      })
    );
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2'), {
        name: 'Updated By Staff',
        recordStatus: 'archived',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-LEGACY-1'), {
        phone: '(555) 014-7777',
        updatedAt: serverTimestamp(),
        updatedByUid: USER_A_UID, // spoofed updatedByUid
      })
    );

    // 3. Owner can archive and restore patients (including legacy patients without recordStatus)
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-LEGACY-1'), {
        recordStatus: 'archived',
        archivedAt: serverTimestamp(),
        archivedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
        updatedByUid: USER_A_UID,
      })
    );
    // Historical appointments remain accessible while patient is archived
    await assertSucceeds(getDoc(doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-LEGACY-1')));
    // Staff cannot restore archived patient
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-LEGACY-1'), {
        recordStatus: 'active',
        archivedAt: deleteField(),
        archivedByUid: deleteField(),
        updatedAt: serverTimestamp(),
        updatedByUid: STAFF_A_UID,
      })
    );
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-LEGACY-1'), {
        recordStatus: 'active',
        archivedAt: deleteField(),
        archivedByUid: deleteField(),
        updatedAt: serverTimestamp(),
        updatedByUid: USER_A_UID,
      })
    );

    // 4. Clinician (non-owner) can archive and restore patients, but cannot forge archivedByUid
    await assertFails(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2'), {
        recordStatus: 'archived',
        archivedAt: serverTimestamp(),
        archivedByUid: USER_A_UID, // forged actor UID
        updatedAt: serverTimestamp(),
        updatedByUid: CLINICIAN_A_UID,
      })
    );
    await assertSucceeds(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2'), {
        recordStatus: 'archived',
        archivedAt: serverTimestamp(),
        archivedByUid: CLINICIAN_A_UID,
        updatedAt: serverTimestamp(),
        updatedByUid: CLINICIAN_A_UID,
      })
    );
    await assertSucceeds(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2'), {
        recordStatus: 'active',
        archivedAt: null,
        archivedByUid: null,
        updatedAt: serverTimestamp(),
        updatedByUid: CLINICIAN_A_UID,
      })
    );

    // 7. Revoked clinician cannot archive or restore patients
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'members', CLINICIAN_A_UID), {
        status: 'revoked',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2'), {
        recordStatus: 'archived',
        archivedAt: serverTimestamp(),
        archivedByUid: CLINICIAN_A_UID,
        updatedAt: serverTimestamp(),
        updatedByUid: CLINICIAN_A_UID,
      })
    );

    // 9. Clinic isolation: Clinic B owner cannot read, archive, or modify Clinic A patient
    await assertFails(getDoc(doc(dbB, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2')));
    await assertFails(
      updateDoc(doc(dbB, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2'), {
        recordStatus: 'archived',
        archivedAt: serverTimestamp(),
        archivedByUid: USER_B_UID,
        updatedAt: serverTimestamp(),
        updatedByUid: USER_B_UID,
      })
    );

    // 8. Permanent patient deletion is disabled for EVERY role (including Owner)
    await assertFails(deleteDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2')));
    await assertFails(deleteDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2')));
    await assertFails(deleteDoc(doc(dbB, 'clinics', CLINIC_A, 'patients', 'MF-NEW-6B2')));
  });

  it('17. Phase 6B.2 Clinic Notes: validates every clinicNotes entry (not only index 0) and blocks historical note rewriting or deletion', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();

    await assertSucceeds(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        uid: STAFF_A_UID,
        clinicId: CLINIC_A,
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      })
    );
    const staffDb = testEnv
      .authenticatedContext(STAFF_A_UID, { email: 'staff@example.org', email_verified: true })
      .firestore();

    const validNote1 = {
      id: 'N-1',
      author: 'Dr. Claire Bennett, MD',
      createdAt: '2026-12-16',
      category: 'Coordination',
      text: 'Initial verified note.',
    };

    // 10. Index 0 valid, index 1 invalid (oversized text / empty author / extra field) must fail on create
    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-BAD-NOTE-IDX1'), {
        ...buildPatientPayload(CLINIC_A, 'MF-BAD-NOTE-IDX1', USER_A_UID),
        clinicNotes: [
          validNote1,
          {
            id: 'N-2',
            author: 'Staff Coordinator',
            createdAt: '2026-12-16',
            category: 'Coordination',
            text: 'Z'.repeat(1001),
          },
        ],
      })
    );
    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-BAD-NOTE-AUTH'), {
        ...buildPatientPayload(CLINIC_A, 'MF-BAD-NOTE-AUTH', USER_A_UID),
        clinicNotes: [
          validNote1,
          {
            id: 'N-2',
            author: '',
            createdAt: '2026-12-16',
            category: 'Scheduling',
            text: 'Empty author at index 1.',
          },
        ],
      })
    );

    // Valid multi-note create succeeds
    await assertSucceeds(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-NOTES-1'), {
        ...buildPatientPayload(CLINIC_A, 'MF-NOTES-1', USER_A_UID),
        clinicNotes: [validNote1],
      })
    );

    // 11. Prepending 1 valid new note while preserving existing notes verbatim succeeds
    const validNote2 = {
      id: 'N-2',
      author: 'Staff Coordinator',
      createdAt: '2026-12-17',
      category: 'Scheduling',
      text: 'Confirmed morning appointment slot.',
    };
    await assertSucceeds(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-NOTES-1'), {
        clinicNotes: [validNote2, validNote1],
        updatedAt: serverTimestamp(),
        updatedByUid: STAFF_A_UID,
      })
    );

    // Cannot rewrite historical note authorship or content (neither in-place nor while prepending)
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-NOTES-1'), {
        clinicNotes: [
          validNote2,
          { ...validNote1, author: 'Forged Author' },
        ],
        updatedAt: serverTimestamp(),
        updatedByUid: USER_A_UID,
      })
    );
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-NOTES-1'), {
        clinicNotes: [
          {
            id: 'N-3',
            author: 'Dr. Claire Bennett, MD',
            createdAt: '2026-12-17',
            category: 'Administrative',
            text: 'Adding note while tampering prior note.',
          },
          validNote2,
          { ...validNote1, text: 'Rewritten historical text!' },
        ],
        updatedAt: serverTimestamp(),
        updatedByUid: USER_A_UID,
      })
    );

    // Cannot delete historical notes
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-NOTES-1'), {
        clinicNotes: [validNote2],
        updatedAt: serverTimestamp(),
        updatedByUid: USER_A_UID,
      })
    );
  });

  it('18. Phase 6B.2 Check-In Deletion Protection: blocks non-owner members from deleting Reviewed or patient-portal check-ins while allowing owner-only deletion', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();

    const CLINICIAN_A_UID = 'uid-clinician-alpha';
    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      const adminDb = adminCtx.firestore();
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'members', CLINICIAN_A_UID), {
        uid: CLINICIAN_A_UID,
        clinicId: CLINIC_A,
        email: 'clinician@example.org',
        displayName: 'Dr. Priya Patel',
        role: 'clinician',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        uid: STAFF_A_UID,
        clinicId: CLINIC_A,
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      });
      await setDoc(
        doc(adminDb, 'clinics', CLINIC_A, 'patients', 'MF-CHK-1'),
        buildPatientPayload(CLINIC_A, 'MF-CHK-1', USER_A_UID)
      );
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'checkIns', 'CHK-REVIEWED-1'), {
        id: 'CHK-REVIEWED-1',
        clinicId: CLINIC_A,
        patientId: 'MF-CHK-1',
        patientName: 'Arthur Pendelton',
        submittedAt: '2026-12-16 09:00 AM',
        feeling: 'Feeling well',
        concernsForDoctor: 'None',
        completedCareTasks: 'Yes, all tasks',
        contactRequested: false,
        preferredContactMethod: 'No Contact Needed',
        lastScheduledVisit: '2026-11-10',
        customAnswers: {},
        reviewStatus: 'Reviewed',
        reviewedBy: 'Dr. Claire Bennett, MD',
        reviewedAt: '2026-12-16 10:00 AM',
        source: 'staff-preview',
        createdByUid: USER_A_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'checkIns', 'CHK-PORTAL-1'), {
        id: 'CHK-PORTAL-1',
        clinicId: CLINIC_A,
        patientId: 'MF-CHK-1',
        patientName: 'Arthur Pendelton',
        submittedAt: '2026-12-17 09:00 UTC',
        feeling: 'Minor concerns',
        concernsForDoctor: 'Mild morning dizziness.',
        completedCareTasks: 'Yes, all tasks',
        contactRequested: true,
        preferredContactMethod: 'Phone Call',
        lastScheduledVisit: '2026-11-10',
        customAnswers: {},
        reviewStatus: 'Awaiting Clinic Review',
        source: 'patient-portal',
        invitationId: 'INV-PORTAL-1',
        appointmentId: 'APT-PORTAL-1',
        appointmentDate: '2026-12-22',
        doctorName: 'Dr. Claire Bennett, MD',
        additionalNotes: 'Prefer morning callback.',
        createdByUid: USER_A_UID,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    const clinicianDb = testEnv
      .authenticatedContext(CLINICIAN_A_UID, { email: 'clinician@example.org', email_verified: true })
      .firestore();
    const staffDb = testEnv
      .authenticatedContext(STAFF_A_UID, { email: 'staff@example.org', email_verified: true })
      .firestore();

    // 12. Non-owner members (staff and non-owner clinician) cannot delete Reviewed check-ins
    await assertFails(deleteDoc(doc(staffDb, 'clinics', CLINIC_A, 'checkIns', 'CHK-REVIEWED-1')));
    await assertFails(deleteDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'checkIns', 'CHK-REVIEWED-1')));

    // 13. Non-owner members cannot delete patient-portal check-ins
    await assertFails(deleteDoc(doc(staffDb, 'clinics', CLINIC_A, 'checkIns', 'CHK-PORTAL-1')));
    await assertFails(deleteDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'checkIns', 'CHK-PORTAL-1')));

    // One-way Awaiting Clinic Review -> Reviewed transition still works, and cannot revert back
    await assertSucceeds(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'checkIns', 'CHK-PORTAL-1'), {
        reviewStatus: 'Reviewed',
        reviewedBy: 'Dr. Priya Patel',
        reviewedAt: '2026-12-17 10:00 UTC',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'checkIns', 'CHK-PORTAL-1'), {
        reviewStatus: 'Awaiting Clinic Review',
        reviewedBy: 'Dr. Claire Bennett, MD',
        reviewedAt: '2026-12-17 10:05 UTC',
        updatedAt: serverTimestamp(),
      })
    );

    // 14. Clinic B owner cannot delete Clinic A check-ins; Clinic A owner can delete under owner-only policy
    await assertFails(deleteDoc(doc(dbB, 'clinics', CLINIC_A, 'checkIns', 'CHK-REVIEWED-1')));
    await assertSucceeds(deleteDoc(doc(dbA, 'clinics', CLINIC_A, 'checkIns', 'CHK-REVIEWED-1')));
    await assertSucceeds(deleteDoc(doc(dbA, 'clinics', CLINIC_A, 'checkIns', 'CHK-PORTAL-1')));
  });

  it('19. Phase 7D.1 Clinic Timezone, Reminder Lead Times & Patient Reminder Consent: owner-only clinic settings, actor anti-forgery, archived patient opt-in block, legacy compatibility, and clinic isolation', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();

    const CLINICIAN_A_UID = 'uid-clinician-alpha';
    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      const adminDb = adminCtx.firestore();
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'members', CLINICIAN_A_UID), {
        uid: CLINICIAN_A_UID,
        clinicId: CLINIC_A,
        email: 'clinician@example.org',
        displayName: 'Dr. Priya Patel',
        role: 'clinician',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        uid: STAFF_A_UID,
        clinicId: CLINIC_A,
        email: 'staff@example.org',
        displayName: 'Staff Coordinator',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      });
      // Legacy patient without reminderOptIn fields
      await setDoc(
        doc(adminDb, 'clinics', CLINIC_A, 'patients', 'MF-7D1-LEGACY'),
        buildPatientPayload(CLINIC_A, 'MF-7D1-LEGACY', USER_A_UID)
      );
      // Archived patient
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'patients', 'MF-7D1-ARCHIVED'), {
        ...buildPatientPayload(CLINIC_A, 'MF-7D1-ARCHIVED', USER_A_UID),
        recordStatus: 'archived',
        archivedAt: serverTimestamp(),
        archivedByUid: USER_A_UID,
      });
    });

    const clinicianDb = testEnv
      .authenticatedContext(CLINICIAN_A_UID, { email: 'clinician@example.org', email_verified: true })
      .firestore();
    const staffDb = testEnv
      .authenticatedContext(STAFF_A_UID, { email: 'staff@example.org', email_verified: true })
      .firestore();

    // 1. Clinic owner can update timezone, reminderLeadTimes, and notification toggles
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        timezone: 'America/New_York',
        reminderLeadTimes: ['48h', '24h', 'due_today'],
        notifications: {
          upcomingReminders: true,
          overdueAlerts: true,
          contactRequestPriority: false,
          checkInQueueDigest: true,
        },
        updatedAt: serverTimestamp(),
      })
    );

    // 2. Non-owner clinician, staff, and Clinic B owner cannot update clinic timezone/lead times
    await assertFails(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A), {
        timezone: 'Asia/Dubai',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A), {
        reminderLeadTimes: ['24h'],
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(dbB, 'clinics', CLINIC_A), {
        timezone: 'Europe/London',
        updatedAt: serverTimestamp(),
      })
    );

    // 3. Invalid timezone or invalid/duplicate reminderLeadTimes are rejected even for clinic owner
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        timezone: 'InvalidZone',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        reminderLeadTimes: ['24h', '24h'],
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        reminderLeadTimes: ['72h'],
        updatedAt: serverTimestamp(),
      })
    );

    // 4. Forged consent actor attribution on create is blocked
    await assertFails(
      setDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-7D1-FORGE-CREATE'), {
        ...buildPatientPayload(CLINIC_A, 'MF-7D1-FORGE-CREATE', STAFF_A_UID),
        reminderOptIn: true,
        reminderConsentAt: serverTimestamp(),
        reminderConsentSource: 'staff-intake',
        reminderOptOutAt: null,
        reminderConsentByUid: USER_A_UID,
      })
    );

    // 5. Valid patient creation with explicit opt-in succeeds
    await assertSucceeds(
      setDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-7D1-OPTIN'), {
        ...buildPatientPayload(CLINIC_A, 'MF-7D1-OPTIN', STAFF_A_UID),
        reminderOptIn: true,
        reminderConsentAt: serverTimestamp(),
        reminderConsentSource: 'patient-registration',
        reminderOptOutAt: null,
        reminderConsentByUid: STAFF_A_UID,
      })
    );

    // 6. Legacy patient can opt in and then opt out cleanly, while forged actor attribution fails
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-7D1-LEGACY'), {
        reminderOptIn: true,
        reminderConsentAt: serverTimestamp(),
        reminderConsentSource: 'clinic-profile',
        reminderOptOutAt: null,
        reminderConsentByUid: USER_A_UID, // forged
        updatedAt: serverTimestamp(),
        updatedByUid: STAFF_A_UID,
      })
    );
    await assertSucceeds(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-7D1-LEGACY'), {
        reminderOptIn: true,
        reminderConsentAt: serverTimestamp(),
        reminderConsentSource: 'clinic-profile',
        reminderOptOutAt: null,
        reminderConsentByUid: STAFF_A_UID,
        updatedAt: serverTimestamp(),
        updatedByUid: STAFF_A_UID,
      })
    );
    await assertSucceeds(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'patients', 'MF-7D1-LEGACY'), {
        reminderOptIn: false,
        reminderOptOutAt: serverTimestamp(),
        reminderConsentSource: 'patient-request-opt-out',
        reminderConsentByUid: CLINICIAN_A_UID,
        updatedAt: serverTimestamp(),
        updatedByUid: CLINICIAN_A_UID,
      })
    );

    // 7. Archived patients cannot be opted into external reminders
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-7D1-ARCHIVED'), {
        reminderOptIn: true,
        reminderConsentAt: serverTimestamp(),
        reminderConsentSource: 'clinic-profile',
        reminderOptOutAt: null,
        reminderConsentByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
        updatedByUid: USER_A_UID,
      })
    );

    // 8. Cross-clinic isolation and revoked member block on patient consent
    await assertFails(
      updateDoc(doc(dbB, 'clinics', CLINIC_A, 'patients', 'MF-7D1-OPTIN'), {
        reminderOptIn: false,
        reminderOptOutAt: serverTimestamp(),
        reminderConsentSource: 'external-clinic',
        reminderConsentByUid: USER_B_UID,
        updatedAt: serverTimestamp(),
        updatedByUid: USER_B_UID,
      })
    );
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        status: 'revoked',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(staffDb, 'clinics', CLINIC_A, 'patients', 'MF-7D1-OPTIN'), {
        reminderOptIn: false,
        reminderOptOutAt: serverTimestamp(),
        reminderConsentSource: 'revoked-staff',
        reminderConsentByUid: STAFF_A_UID,
        updatedAt: serverTimestamp(),
        updatedByUid: STAFF_A_UID,
      })
    );
  });

  it('20. Phase 7D.3.2 Reminder Delivery Logs, Delivery Attempts & Retry Reservations: member-only historical log reads, strict client write/forgery denial, immutability, and default-deny on attempts & reservations', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();

    const CLINICIAN_A_UID = 'uid-clinician-alpha-7d32';
    const HISTORICAL_LOG_ID = 'apt-hist-1_24h_email';
    const ATTEMPT_ID = 'apt-hist-1_24h_email_attempt_1';
    const RESERVATION_ID = 'res_seeded_001';

    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      const adminDb = adminCtx.firestore();
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'members', CLINICIAN_A_UID), {
        uid: CLINICIAN_A_UID,
        clinicId: CLINIC_A,
        email: 'clinician@example.org',
        displayName: 'Dr. Priya Patel',
        role: 'clinician',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'reminderDeliveryLogs', HISTORICAL_LOG_ID), {
        clinicId: CLINIC_A,
        appointmentId: 'apt-hist-1',
        patientId: 'MF-HIST-1',
        channel: 'email',
        status: 'failed',
        success: false,
        providerReference: 'mock-hist-001',
        deliveredAt: serverTimestamp(),
        dispatchedByUid: USER_A_UID,
        createdAt: serverTimestamp(),
      });
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'reminderDeliveryAttempts', ATTEMPT_ID), {
        clinicId: CLINIC_A,
        originalLogId: HISTORICAL_LOG_ID,
        status: 'simulated',
        success: true,
        createdAt: serverTimestamp(),
      });
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'reminderRetryReservations', RESERVATION_ID), {
        clinicId: CLINIC_A,
        originalLogId: HISTORICAL_LOG_ID,
        status: 'processing',
        reservedByUid: USER_A_UID,
        createdAt: serverTimestamp(),
      });
    });

    const clinicianDb = testEnv
      .authenticatedContext(CLINICIAN_A_UID, { email: 'clinician@example.org', email_verified: true })
      .firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    // 1. Active clinic members can read (get & list) their own clinic's historical reminderDeliveryLogs
    await assertSucceeds(
      getDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderDeliveryLogs', HISTORICAL_LOG_ID))
    );
    await assertSucceeds(
      getDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'reminderDeliveryLogs', HISTORICAL_LOG_ID))
    );
    await assertSucceeds(
      getDocs(
        query(
          collection(clinicianDb, 'clinics', CLINIC_A, 'reminderDeliveryLogs'),
          where('clinicId', '==', CLINIC_A),
          limit(10)
        )
      )
    );
    await assertFails(
      getDocs(query(collection(clinicianDb, 'clinics', CLINIC_A, 'reminderDeliveryLogs'), limit(10)))
    );

    // 2. Non-members (Clinic B member and unauthenticated) cannot read Clinic A's reminderDeliveryLogs
    await assertFails(
      getDoc(doc(dbB, 'clinics', CLINIC_A, 'reminderDeliveryLogs', HISTORICAL_LOG_ID))
    );
    await assertFails(
      getDocs(
        query(
          collection(dbB, 'clinics', CLINIC_A, 'reminderDeliveryLogs'),
          where('clinicId', '==', CLINIC_A),
          limit(10)
        )
      )
    );
    await assertFails(
      getDocs(query(collection(dbB, 'clinics', CLINIC_A, 'reminderDeliveryLogs'), limit(10)))
    );
    await assertFails(
      getDoc(doc(unauthDb, 'clinics', CLINIC_A, 'reminderDeliveryLogs', HISTORICAL_LOG_ID))
    );

    // 3. Direct client create on reminderDeliveryLogs with forged successful delivery data is denied (even for owner/clinician)
    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderDeliveryLogs', 'forged-success-log'), {
        clinicId: CLINIC_A,
        appointmentId: 'apt-forged-1',
        patientId: 'MF-FORGED-1',
        channel: 'email',
        status: 'simulated',
        success: true,
        providerReference: 'forged-ref-success',
        deliveredAt: serverTimestamp(),
        dispatchedByUid: USER_A_UID,
        createdAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'reminderDeliveryLogs', 'forged-delivered-log'), {
        clinicId: CLINIC_A,
        appointmentId: 'apt-forged-2',
        patientId: 'MF-FORGED-2',
        channel: 'sms',
        status: 'delivered',
        success: true,
        providerReference: 'forged-ref-delivered',
        deliveredAt: serverTimestamp(),
        dispatchedByUid: CLINICIAN_A_UID,
        createdAt: serverTimestamp(),
      })
    );

    // 4. Direct client create on reminderDeliveryLogs with forged failed delivery data is denied
    await assertFails(
      setDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'reminderDeliveryLogs', 'forged-failed-log'), {
        clinicId: CLINIC_A,
        appointmentId: 'apt-forged-3',
        patientId: 'MF-FORGED-3',
        channel: 'email',
        status: 'failed',
        success: false,
        providerReference: 'forged-ref-failed',
        deliveredAt: serverTimestamp(),
        dispatchedByUid: CLINICIAN_A_UID,
        createdAt: serverTimestamp(),
      })
    );

    // 5. Direct client update and delete on existing historical reminderDeliveryLogs are denied (even for owner)
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderDeliveryLogs', HISTORICAL_LOG_ID), {
        status: 'delivered',
        success: true,
      })
    );
    await assertFails(
      deleteDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderDeliveryLogs', HISTORICAL_LOG_ID))
    );

    // 6. Direct client reads and writes to reminderDeliveryAttempts are denied
    await assertFails(
      getDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderDeliveryAttempts', ATTEMPT_ID))
    );
    await assertFails(
      getDocs(query(collection(dbA, 'clinics', CLINIC_A, 'reminderDeliveryAttempts'), limit(10)))
    );
    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderDeliveryAttempts', 'forged-attempt'), {
        clinicId: CLINIC_A,
        originalLogId: HISTORICAL_LOG_ID,
        status: 'simulated',
        success: true,
        createdAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderDeliveryAttempts', ATTEMPT_ID), {
        status: 'failed',
      })
    );
    await assertFails(
      deleteDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderDeliveryAttempts', ATTEMPT_ID))
    );

    // 7. Direct client reads and writes to reminderRetryReservations are denied
    await assertFails(
      getDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderRetryReservations', RESERVATION_ID))
    );
    await assertFails(
      getDocs(query(collection(dbA, 'clinics', CLINIC_A, 'reminderRetryReservations'), limit(10)))
    );
    await assertFails(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderRetryReservations', 'forged-res'), {
        clinicId: CLINIC_A,
        originalLogId: HISTORICAL_LOG_ID,
        status: 'completed',
        reservedByUid: USER_A_UID,
        createdAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderRetryReservations', RESERVATION_ID), {
        status: 'completed',
      })
    );
    await assertFails(
      deleteDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderRetryReservations', RESERVATION_ID))
    );
  });

  it('21. Phase 7D.5 Appointment Reminder Status Security: blocks Sent on Cancelled/Missed/Rescheduled, enforces clinic isolation & actor attribution, and preserves valid updates', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();
    const CLINICIAN_A_UID = 'uid-clinician-alpha-7d5';

    // Seed an active clinician member in Clinic A
    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      const adminDb = adminCtx.firestore();
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'members', CLINICIAN_A_UID), {
        uid: CLINICIAN_A_UID,
        clinicId: CLINIC_A,
        email: 'clinician@example.org',
        displayName: 'Clinician A',
        role: 'clinician',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      });
    });
    const clinicianDb = testEnv
      .authenticatedContext(CLINICIAN_A_UID, { email: 'clinician@example.org', email_verified: true })
      .firestore();

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-7D5-PAT'),
        buildPatientPayload(CLINIC_A, 'MF-7D5-PAT', USER_A_UID)
      )
    );

    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-1'),
        buildAppointmentPayload(CLINIC_A, 'APT-7D5-1', 'MF-7D5-PAT', USER_A_UID)
      )
    );

    // 1. Active clinic member can update valid reminderStatus when appointment is Scheduled
    await assertSucceeds(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-1'), {
        reminderStatus: 'Pending',
        updatedByUid: CLINICIAN_A_UID,
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-1'), {
        reminderStatus: 'Sent',
        updatedByUid: CLINICIAN_A_UID,
        updatedAt: serverTimestamp(),
      })
    );

    // 2. Non-member / cross-clinic user cannot update reminderStatus
    await assertFails(
      updateDoc(doc(dbB, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-1'), {
        reminderStatus: 'Pending',
        updatedByUid: USER_B_UID,
        updatedAt: serverTimestamp(),
      })
    );

    // 3. Cancelled, Missed, and Rescheduled appointments cannot be created or updated with reminderStatus == 'Sent'
    for (const disallowedStatus of ['Cancelled', 'Missed', 'Rescheduled'] as const) {
      await assertFails(
        setDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'appointments', `APT-BAD-${disallowedStatus}`), {
          ...buildAppointmentPayload(CLINIC_A, `APT-BAD-${disallowedStatus}`, 'MF-7D5-PAT', CLINICIAN_A_UID),
          status: disallowedStatus,
          reminderStatus: 'Sent',
        })
      );

      // Cannot move Scheduled + Sent -> disallowedStatus while keeping reminderStatus == 'Sent'
      await assertFails(
        updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-1'), {
          status: disallowedStatus,
          updatedByUid: CLINICIAN_A_UID,
          updatedAt: serverTimestamp(),
        })
      );
    }

    // Valid Cancelled appointment with non-Sent reminderStatus succeeds, and cannot subsequently be set to Sent
    await assertSucceeds(
      setDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-CANC'), {
        ...buildAppointmentPayload(CLINIC_A, 'APT-7D5-CANC', 'MF-7D5-PAT', CLINICIAN_A_UID),
        status: 'Cancelled',
        reminderStatus: 'Not Configured',
      })
    );
    await assertFails(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-CANC'), {
        reminderStatus: 'Sent',
        updatedByUid: CLINICIAN_A_UID,
        updatedAt: serverTimestamp(),
      })
    );

    // 4. Unauthorized field tampering & actor spoofing are denied
    await assertFails(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-1'), {
        createdByUid: CLINICIAN_A_UID,
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-1'), {
        reminderStatus: 'Pending',
        updatedByUid: USER_A_UID, // spoofed actor UID
        updatedAt: serverTimestamp(),
      })
    );

    // 5. Existing valid appointment updates (including Completed appointment owner update) still succeed
    await assertSucceeds(
      updateDoc(doc(clinicianDb, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-1'), {
        status: 'Completed',
        reminderStatus: 'Sent',
        completedByUid: CLINICIAN_A_UID,
        updatedByUid: CLINICIAN_A_UID,
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-7D5-1'), {
        notes: 'Owner verified completion note.',
        updatedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('22. Phase 10A Appointment Deletion Security: allows owner to delete completed appointments, blocks non-owners/inactive/cross-clinic/unauth, and preserves non-completed deletion for active staff', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const REVOKED_STAFF_UID = 'uid-staff-revoked-10a';

    // Seed active staff member and revoked (inactive) member in Clinic A
    await assertSucceeds(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'members', STAFF_A_UID), {
        uid: STAFF_A_UID,
        clinicId: CLINIC_A,
        email: 'staff@example.org',
        displayName: 'Active Staff Member',
        role: 'staff',
        status: 'active',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      setDoc(doc(dbA, 'clinics', CLINIC_A, 'members', REVOKED_STAFF_UID), {
        uid: REVOKED_STAFF_UID,
        clinicId: CLINIC_A,
        email: 'revoked-staff@example.org',
        displayName: 'Revoked Staff Member',
        role: 'staff',
        status: 'revoked',
        joinedAt: serverTimestamp(),
        invitedByUid: USER_A_UID,
        updatedAt: serverTimestamp(),
      })
    );

    const activeStaffDb = testEnv
      .authenticatedContext(STAFF_A_UID, {
        email: 'staff@example.org',
        email_verified: true,
      })
      .firestore();
    const revokedStaffDb = testEnv
      .authenticatedContext(REVOKED_STAFF_UID, {
        email: 'revoked-staff@example.org',
        email_verified: true,
      })
      .firestore();

    // Seed patient and two appointments (one Scheduled, one Completed)
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-10A-PAT'),
        buildPatientPayload(CLINIC_A, 'MF-10A-PAT', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-10A-SCHED'),
        buildAppointmentPayload(CLINIC_A, 'APT-10A-SCHED', 'MF-10A-PAT', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-10A-DONE'),
        {
          ...buildAppointmentPayload(CLINIC_A, 'APT-10A-DONE', 'MF-10A-PAT', USER_A_UID),
          status: 'Completed',
          completedByUid: USER_A_UID,
        }
      )
    );

    // 6. Unauthenticated user cannot delete either appointment
    await assertFails(
      deleteDoc(doc(unauthDb, 'clinics', CLINIC_A, 'appointments', 'APT-10A-SCHED'))
    );
    await assertFails(
      deleteDoc(doc(unauthDb, 'clinics', CLINIC_A, 'appointments', 'APT-10A-DONE'))
    );

    // 5. Member of another clinic cannot delete either appointment
    await assertFails(
      deleteDoc(doc(dbB, 'clinics', CLINIC_A, 'appointments', 'APT-10A-SCHED'))
    );
    await assertFails(
      deleteDoc(doc(dbB, 'clinics', CLINIC_A, 'appointments', 'APT-10A-DONE'))
    );

    // 4. Inactive (revoked) clinic member cannot delete either appointment
    await assertFails(
      deleteDoc(doc(revokedStaffDb, 'clinics', CLINIC_A, 'appointments', 'APT-10A-SCHED'))
    );
    await assertFails(
      deleteDoc(doc(revokedStaffDb, 'clinics', CLINIC_A, 'appointments', 'APT-10A-DONE'))
    );

    // 2. Active staff member cannot delete a Completed appointment
    await assertFails(
      deleteDoc(doc(activeStaffDb, 'clinics', CLINIC_A, 'appointments', 'APT-10A-DONE'))
    );

    // 3. Active staff member retains permitted deletion for a non-completed appointment
    await assertSucceeds(
      deleteDoc(doc(activeStaffDb, 'clinics', CLINIC_A, 'appointments', 'APT-10A-SCHED'))
    );

    // 1. Clinic owner can delete a Completed appointment
    await assertSucceeds(
      deleteDoc(doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-10A-DONE'))
    );
  });

  it('Phase 11.3A: Validates every element of staffDoctors, clinic questionnaire, and portal questionnaire snapshots', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const dbA = ctxA.firestore();

    const validDoctor = (idx: number) => ({
      id: `DR-${idx + 1}`,
      name: `Dr. Test Doctor ${idx + 1}`,
      role: 'Physician',
      specialty: 'Follow-Up Care',
      email: `dr${idx + 1}@example.org`,
    });

    const validQuestion = (idx: number) => ({
      id: `Q-${idx + 1}`,
      prompt: `Follow-up question ${idx + 1}?`,
      fieldKey: 'feeling',
      enabled: true,
      required: false,
    });

    // Valid multi-element staffDoctors and questionnaire update succeeds
    await assertSucceeds(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        staffDoctors: [validDoctor(0), validDoctor(1), validDoctor(2)],
        questionnaire: [validQuestion(0), validQuestion(1)],
        updatedAt: serverTimestamp(),
      })
    );

    // Invalid staffDoctors at index 0 fails
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        staffDoctors: [{ ...validDoctor(0), name: '' }, validDoctor(1)],
        updatedAt: serverTimestamp(),
      })
    );

    // Invalid staffDoctors at later index [1] fails
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        staffDoctors: [validDoctor(0), { ...validDoctor(1), extraField: 'unexpected' }],
        updatedAt: serverTimestamp(),
      })
    );

    // Empty or oversized (16) staffDoctors fails
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        staffDoctors: [],
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        staffDoctors: Array.from({ length: 16 }, (_, i) => validDoctor(i)),
        updatedAt: serverTimestamp(),
      })
    );

    // Invalid clinic questionnaire at later index [1] fails
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        questionnaire: [validQuestion(0), { ...validQuestion(1), fieldKey: 'invalid_key' }],
        updatedAt: serverTimestamp(),
      })
    );

    // Empty or oversized (16) clinic questionnaire fails
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        questionnaire: [],
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(dbA, 'clinics', CLINIC_A), {
        questionnaire: Array.from({ length: 16 }, (_, i) => validQuestion(i)),
        updatedAt: serverTimestamp(),
      })
    );

    // Seed patient & appointment for portal questionnaire snapshot checks
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'patients', 'MF-113-PAT'),
        buildPatientPayload(CLINIC_A, 'MF-113-PAT', USER_A_UID)
      )
    );
    await assertSucceeds(
      setDoc(
        doc(dbA, 'clinics', CLINIC_A, 'appointments', 'APT-113-1'),
        buildAppointmentPayload(CLINIC_A, 'APT-113-1', 'MF-113-PAT', USER_A_UID)
      )
    );

    // Invalid portal questionnaire snapshot at index [4] (5th item) fails
    const badTokenHash = sha256Hex('phase-11-3-bad-portal-questionnaire');
    const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const { publicInvite, privateInvitation } = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-113-BAD',
      patientId: 'MF-113-PAT',
      appointmentId: 'APT-113-1',
      tokenHash: badTokenHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const invalidSnapshot = [
      ...FIXED_PORTAL_QUESTIONS.slice(0, 4),
      { ...FIXED_PORTAL_QUESTIONS[4], prompt: '' },
    ];
    const badBatch = writeBatch(dbA);
    badBatch.set(doc(dbA, 'portalPublicInvites', badTokenHash), {
      ...publicInvite,
      questionnaire: invalidSnapshot,
    });
    badBatch.set(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-113-BAD'), {
      ...privateInvitation,
      questionnaire: invalidSnapshot,
    });
    await assertFails(badBatch.commit());

    // Oversized (6) portal questionnaire snapshot fails
    const oversizedTokenHash = sha256Hex('phase-11-3-oversized-portal-questionnaire');
    const { publicInvite: overPub, privateInvitation: overPriv } = buildPortalInvitePayloads({
      clinicId: CLINIC_A,
      invitationId: 'INV-113-OVER',
      patientId: 'MF-113-PAT',
      appointmentId: 'APT-113-1',
      tokenHash: oversizedTokenHash,
      createdByUid: USER_A_UID,
      expiresAt,
    });
    const oversizedSnapshot = [
      ...FIXED_PORTAL_QUESTIONS,
      {
        id: 'PQ-06',
        prompt: 'Extra unauthorized question?',
        fieldKey: 'additionalNotes',
        required: false,
      },
    ];
    const overBatch = writeBatch(dbA);
    overBatch.set(doc(dbA, 'portalPublicInvites', oversizedTokenHash), {
      ...overPub,
      questionnaire: oversizedSnapshot,
    });
    overBatch.set(doc(dbA, 'clinics', CLINIC_A, 'portalInvitations', 'INV-113-OVER'), {
      ...overPriv,
      questionnaire: oversizedSnapshot,
    });
    await assertFails(overBatch.commit());
  });

  it('Phase 11.3B: Enforces clinicId match on reminderDeliveryLogs get and list and blocks cross-clinic access', async () => {
    const ctxA = await seedClinicWithOwner(USER_A_UID, 'alpha@example.org', CLINIC_A);
    const ctxB = await seedClinicWithOwner(USER_B_UID, 'beta@example.org', CLINIC_B);
    const dbA = ctxA.firestore();
    const dbB = ctxB.firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const adminDb = context.firestore();
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'reminderDeliveryLogs', 'log-valid-a'), {
        clinicId: CLINIC_A,
        appointmentId: 'apt-a-1',
        patientId: 'MF-A-1',
        channel: 'email',
        status: 'failed',
        success: false,
        providerReference: 'mock-valid-a',
        deliveredAt: serverTimestamp(),
        dispatchedByUid: USER_A_UID,
        createdAt: Timestamp.fromMillis(Date.UTC(2026, 11, 20, 10, 0, 0)),
      });
      await setDoc(doc(adminDb, 'clinics', CLINIC_A, 'reminderDeliveryLogs', 'log-mismatch-b'), {
        clinicId: CLINIC_B,
        appointmentId: 'apt-b-1',
        patientId: 'MF-B-1',
        channel: 'email',
        status: 'failed',
        success: false,
        providerReference: 'mock-mismatch-b',
        deliveredAt: serverTimestamp(),
        dispatchedByUid: USER_B_UID,
        createdAt: Timestamp.fromMillis(Date.UTC(2026, 11, 20, 11, 0, 0)),
      });
    });

    // Clinic A owner can get valid Clinic A log
    await assertSucceeds(
      getDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderDeliveryLogs', 'log-valid-a'))
    );

    // Clinic A owner CANNOT get a log inside Clinic A path whose clinicId field belongs to Clinic B
    await assertFails(
      getDoc(doc(dbA, 'clinics', CLINIC_A, 'reminderDeliveryLogs', 'log-mismatch-b'))
    );

    // Clinic A owner CAN list Clinic A logs with explicit clinicId == CLINIC_A filter and createdAt DESC ordering
    const validListSnap = await assertSucceeds(
      getDocs(
        query(
          collection(dbA, 'clinics', CLINIC_A, 'reminderDeliveryLogs'),
          where('clinicId', '==', CLINIC_A),
          orderBy('createdAt', 'desc'),
          limit(10)
        )
      )
    );
    assert.deepEqual(
      validListSnap.docs.map((d) => d.id),
      ['log-valid-a']
    );

    // Clinic A owner CANNOT list without clinicId filter or with mismatched clinicId filter
    await assertFails(
      getDocs(
        query(
          collection(dbA, 'clinics', CLINIC_A, 'reminderDeliveryLogs'),
          orderBy('createdAt', 'desc'),
          limit(10)
        )
      )
    );
    await assertFails(
      getDocs(
        query(
          collection(dbA, 'clinics', CLINIC_A, 'reminderDeliveryLogs'),
          where('clinicId', '==', CLINIC_B),
          limit(10)
        )
      )
    );

    // Clinic B owner cannot get or list Clinic A reminderDeliveryLogs (filtered or unfiltered)
    await assertFails(
      getDoc(doc(dbB, 'clinics', CLINIC_A, 'reminderDeliveryLogs', 'log-valid-a'))
    );
    await assertFails(
      getDocs(
        query(
          collection(dbB, 'clinics', CLINIC_A, 'reminderDeliveryLogs'),
          where('clinicId', '==', CLINIC_A),
          limit(10)
        )
      )
    );
    await assertFails(
      getDocs(query(collection(dbB, 'clinics', CLINIC_A, 'reminderDeliveryLogs'), limit(10)))
    );

    // Unauthenticated caller cannot list Clinic A reminderDeliveryLogs
    await assertFails(
      getDocs(
        query(
          collection(unauthDb, 'clinics', CLINIC_A, 'reminderDeliveryLogs'),
          where('clinicId', '==', CLINIC_A),
          limit(10)
        )
      )
    );
  });
});
