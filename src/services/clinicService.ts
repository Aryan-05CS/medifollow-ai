import {
  collection,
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
import { User } from 'firebase/auth';
import {
  ActivityItem,
  Appointment,
  CheckInSubmission,
  ClinicSettings,
  FollowUpStatus,
  Patient,
} from '../types';
import {
  initialActivity,
  initialAppointments,
  initialCheckIns,
  initialPatients,
  initialSettings,
} from '../data/mockData';
import { OperationType, db, handleFirestoreError } from '../firebase';
import {
  clampStr,
  sanitizeClinicNotes,
  sanitizeCustomAnswers,
  sanitizeId,
} from '../utils/sanitization';

export { sanitizeId, sanitizeClinicNotes, sanitizeCustomAnswers };

export interface UserClinicProfile {
  uid: string;
  email: string;
  displayName: string;
  clinicId: string;
  role: 'clinician' | 'staff';
  specialty: string;
}

export async function fetchUserClinicProfile(
  uid: string
): Promise<UserClinicProfile | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    const data = snap.data() as UserClinicProfile;
    return data;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function fetchClinicWorkspaceContext(
  clinicId: string
): Promise<{ settings: ClinicSettings; ownerUid: string } | null> {
  const path = `clinics/${clinicId}`;
  try {
    const snap = await getDoc(doc(db, 'clinics', clinicId));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      ownerUid: typeof data.ownerUid === 'string' ? data.ownerUid : '',
      settings: {
        clinicName: data.clinicName,
        clinicLocation: data.clinicLocation,
        clinicPhone: data.clinicPhone,
        primaryDoctor: data.primaryDoctor,
        staffDoctors: data.staffDoctors,
        notifications: data.notifications,
        questionnaire: data.questionnaire,
      },
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function fetchClinicSettings(
  clinicId: string
): Promise<ClinicSettings | null> {
  const ctx = await fetchClinicWorkspaceContext(clinicId);
  return ctx ? ctx.settings : null;
}

export async function syncUserProfileRole(
  uid: string,
  role: 'clinician' | 'staff'
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      role,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createClinicWorkspace(params: {
  user: User;
  clinicId: string;
  clinicName: string;
  role: 'clinician' | 'staff';
  specialty: string;
  seedSampleData: boolean;
}): Promise<{ profile: UserClinicProfile; settings: ClinicSettings; ownerUid: string }> {
  const { user, clinicId, clinicName, role, specialty, seedSampleData } = params;
  const cleanClinicId = sanitizeId(clinicId);
  const displayName = clampStr(
    user.displayName || user.email?.split('@')[0] || 'Clinic Clinician',
    120
  );
  const userEmail = clampStr((user.email || 'clinician@example.org').toLowerCase(), 160);

  const settingsPayload: ClinicSettings = {
    ...initialSettings,
    clinicName: clampStr(clinicName, 120),
    primaryDoctor: {
      ...initialSettings.primaryDoctor,
      name: role === 'clinician' ? displayName : initialSettings.primaryDoctor.name,
      email: role === 'clinician' ? userEmail : initialSettings.primaryDoctor.email,
      specialty: clampStr(specialty || initialSettings.primaryDoctor.specialty, 160),
    },
  };

  // Batch 1: Atomically create Clinic, active Membership Gate, and User Profile
  const setupBatch = writeBatch(db);
  const clinicRef = doc(db, 'clinics', cleanClinicId);
  const memberRef = doc(db, 'clinics', cleanClinicId, 'members', user.uid);
  const userRef = doc(db, 'users', user.uid);

  setupBatch.set(clinicRef, {
    clinicId: cleanClinicId,
    ownerUid: user.uid,
    clinicName: settingsPayload.clinicName,
    clinicLocation: clampStr(settingsPayload.clinicLocation, 160),
    clinicPhone: clampStr(settingsPayload.clinicPhone, 40),
    primaryDoctor: settingsPayload.primaryDoctor,
    staffDoctors: settingsPayload.staffDoctors.slice(0, 15),
    notifications: settingsPayload.notifications,
    questionnaire: settingsPayload.questionnaire.slice(0, 15),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  setupBatch.set(memberRef, {
    uid: user.uid,
    clinicId: cleanClinicId,
    email: userEmail,
    displayName,
    role,
    status: 'active',
    invitedByUid: user.uid,
    joinedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  setupBatch.set(userRef, {
    uid: user.uid,
    email: userEmail,
    displayName,
    clinicId: cleanClinicId,
    role,
    specialty: clampStr(specialty || 'Diabetes Care Coordination', 120),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await setupBatch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `clinics/${cleanClinicId}`);
  }

  // Batch 2: Optionally seed fictional sample records once membership is committed
  if (seedSampleData) {
    await seedClinicSampleRecords(cleanClinicId, user.uid);
  }

  return {
    ownerUid: user.uid,
    profile: {
      uid: user.uid,
      email: userEmail,
      displayName,
      clinicId: cleanClinicId,
      role,
      specialty: clampStr(specialty || 'Diabetes Care Coordination', 120),
    },
    settings: settingsPayload,
  };
}

export async function seedClinicSampleRecords(
  clinicId: string,
  uid: string
): Promise<void> {
  const seedBatch = writeBatch(db);

  initialPatients.forEach((p) => {
    const pRef = doc(db, 'clinics', clinicId, 'patients', p.id);
    seedBatch.set(pRef, {
      ...p,
      clinicId,
      clinicNotes: p.clinicNotes.slice(0, 25),
      createdByUid: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  initialAppointments.forEach((a) => {
    const aRef = doc(db, 'clinics', clinicId, 'appointments', a.id);
    seedBatch.set(aRef, {
      ...a,
      clinicId,
      createdByUid: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  initialCheckIns.forEach((c) => {
    const cRef = doc(db, 'clinics', clinicId, 'checkIns', c.id);
    seedBatch.set(cRef, {
      ...c,
      clinicId,
      createdByUid: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  initialActivity.forEach((act) => {
    const actRef = doc(db, 'clinics', clinicId, 'activities', act.id);
    seedBatch.set(actRef, {
      ...act,
      clinicId,
      createdByUid: uid,
      createdAt: serverTimestamp(),
    });
  });

  try {
    await seedBatch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `clinics/${clinicId}/patients`);
  }
}

export async function resetClinicSampleRecords(
  clinicId: string,
  uid: string
): Promise<void> {
  const subcollections = ['patients', 'appointments', 'checkIns', 'activities'] as const;
  try {
    const deleteBatch = writeBatch(db);
    for (const sub of subcollections) {
      const q = query(
        collection(db, 'clinics', clinicId, sub),
        where('clinicId', '==', clinicId),
        limit(100)
      );
      const snap = await getDocs(q);
      snap.docs.forEach((d) => deleteBatch.delete(d.ref));
    }
    await deleteBatch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `clinics/${clinicId}`);
  }

  await seedClinicSampleRecords(clinicId, uid);
}

export async function createPatientDoc(
  clinicId: string,
  uid: string,
  patient: Patient,
  initialApt?: Appointment
): Promise<void> {
  const batch = writeBatch(db);
  const patientRef = doc(db, 'clinics', clinicId, 'patients', patient.id);

  batch.set(patientRef, {
    id: patient.id,
    clinicId,
    name: clampStr(patient.name, 120),
    age: patient.age,
    phone: clampStr(patient.phone, 40),
    email: clampStr(patient.email, 160),
    careCategory: patient.careCategory,
    assignedDoctorId: clampStr(patient.assignedDoctorId, 64),
    assignedDoctorName: clampStr(patient.assignedDoctorName, 120),
    lastAppointment: clampStr(patient.lastAppointment, 20),
    nextFollowUp: patient.nextFollowUp ? clampStr(patient.nextFollowUp, 20) : null,
    status: patient.status,
    preferredChannel: patient.preferredChannel,
    clinicNotes: sanitizeClinicNotes(patient.clinicNotes),
    createdByUid: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  if (initialApt) {
    const aptRef = doc(db, 'clinics', clinicId, 'appointments', initialApt.id);
    batch.set(aptRef, {
      ...initialApt,
      clinicId,
      patientName: clampStr(initialApt.patientName, 120),
      doctorName: clampStr(initialApt.doctorName, 120),
      notes: clampStr(initialApt.notes, 500),
      createdByUid: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.CREATE,
      `clinics/${clinicId}/patients/${patient.id}`
    );
  }
}

export async function updatePatientDoc(
  clinicId: string,
  updated: Patient,
  relatedAppointments: Appointment[],
  relatedCheckIns: CheckInSubmission[]
): Promise<void> {
  const batch = writeBatch(db);
  const patientRef = doc(db, 'clinics', clinicId, 'patients', updated.id);

  batch.update(patientRef, {
    name: clampStr(updated.name, 120),
    age: updated.age,
    phone: clampStr(updated.phone, 40),
    email: clampStr(updated.email, 160),
    careCategory: updated.careCategory,
    assignedDoctorId: clampStr(updated.assignedDoctorId, 64),
    assignedDoctorName: clampStr(updated.assignedDoctorName, 120),
    lastAppointment: clampStr(updated.lastAppointment, 20),
    nextFollowUp: updated.nextFollowUp ? clampStr(updated.nextFollowUp, 20) : null,
    status: updated.status,
    preferredChannel: updated.preferredChannel,
    updatedAt: serverTimestamp(),
  });

  relatedAppointments
    .filter((apt) => apt.status !== 'Completed')
    .forEach((apt) => {
      const aptRef = doc(db, 'clinics', clinicId, 'appointments', apt.id);
      batch.update(aptRef, {
        patientName: clampStr(updated.name, 120),
        doctorName: clampStr(updated.assignedDoctorName, 120),
        updatedAt: serverTimestamp(),
      });
    });

  // Note: checkIns rules lock updates once Reviewed; patientName remains a historical snapshot
  void relatedCheckIns;

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `clinics/${clinicId}/patients/${updated.id}`
    );
  }
}

export async function deletePatientCascadeDoc(
  clinicId: string,
  patientId: string,
  appointmentIds: string[],
  checkInIds: string[]
): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'clinics', clinicId, 'patients', patientId));
  appointmentIds.forEach((id) =>
    batch.delete(doc(db, 'clinics', clinicId, 'appointments', id))
  );
  checkInIds.forEach((id) =>
    batch.delete(doc(db, 'clinics', clinicId, 'checkIns', id))
  );

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `clinics/${clinicId}/patients/${patientId}`
    );
  }
}

export async function createAppointmentDoc(
  clinicId: string,
  uid: string,
  apt: Appointment,
  patientNextFollowUp: string,
  patientStatus: FollowUpStatus
): Promise<void> {
  const batch = writeBatch(db);
  const aptRef = doc(db, 'clinics', clinicId, 'appointments', apt.id);
  const patientRef = doc(db, 'clinics', clinicId, 'patients', apt.patientId);

  batch.set(aptRef, {
    ...apt,
    clinicId,
    patientName: clampStr(apt.patientName, 120),
    doctorName: clampStr(apt.doctorName, 120),
    notes: clampStr(apt.notes, 500),
    createdByUid: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.update(patientRef, {
    nextFollowUp: clampStr(patientNextFollowUp, 20),
    status: patientStatus,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.CREATE,
      `clinics/${clinicId}/appointments/${apt.id}`
    );
  }
}

export async function updateAppointmentDoc(
  clinicId: string,
  apt: Appointment,
  patientSync?: {
    patientId: string;
    nextFollowUp: string | null;
    status: FollowUpStatus;
    lastAppointment?: string;
  }
): Promise<void> {
  const batch = writeBatch(db);
  const aptRef = doc(db, 'clinics', clinicId, 'appointments', apt.id);

  batch.update(aptRef, {
    patientName: clampStr(apt.patientName, 120),
    doctorName: clampStr(apt.doctorName, 120),
    date: clampStr(apt.date, 20),
    time: clampStr(apt.time, 20),
    type: apt.type,
    repeatFrequency: apt.repeatFrequency,
    status: apt.status,
    reminderStatus: apt.reminderStatus,
    notes: clampStr(apt.notes, 500),
    updatedAt: serverTimestamp(),
  });

  if (patientSync) {
    const patientRef = doc(db, 'clinics', clinicId, 'patients', patientSync.patientId);
    const updatePayload: Record<string, unknown> = {
      nextFollowUp: patientSync.nextFollowUp
        ? clampStr(patientSync.nextFollowUp, 20)
        : null,
      status: patientSync.status,
      updatedAt: serverTimestamp(),
    };
    if (patientSync.lastAppointment) {
      updatePayload.lastAppointment = clampStr(patientSync.lastAppointment, 20);
    }
    batch.update(patientRef, updatePayload);
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `clinics/${clinicId}/appointments/${apt.id}`
    );
  }
}

export async function deleteAppointmentDoc(
  clinicId: string,
  appointmentId: string,
  patientSync?: {
    patientId: string;
    nextFollowUp: string | null;
    status: FollowUpStatus;
  }
): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'clinics', clinicId, 'appointments', appointmentId));

  if (patientSync) {
    batch.update(doc(db, 'clinics', clinicId, 'patients', patientSync.patientId), {
      nextFollowUp: patientSync.nextFollowUp
        ? clampStr(patientSync.nextFollowUp, 20)
        : null,
      status: patientSync.status,
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `clinics/${clinicId}/appointments/${appointmentId}`
    );
  }
}

export async function updatePatientNotesAndStatusDoc(
  clinicId: string,
  patientId: string,
  payload: {
    clinicNotes?: Patient['clinicNotes'];
    status?: FollowUpStatus;
  }
): Promise<void> {
  const path = `clinics/${clinicId}/patients/${patientId}`;
  try {
    const updateFields: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (payload.clinicNotes !== undefined) {
      updateFields.clinicNotes = sanitizeClinicNotes(payload.clinicNotes);
    }
    if (payload.status !== undefined) {
      updateFields.status = payload.status;
    }
    await updateDoc(doc(db, 'clinics', clinicId, 'patients', patientId), updateFields);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createCheckInDoc(
  clinicId: string,
  uid: string,
  checkIn: CheckInSubmission,
  nextPatientStatus: FollowUpStatus
): Promise<void> {
  const batch = writeBatch(db);
  const checkInRef = doc(db, 'clinics', clinicId, 'checkIns', checkIn.id);
  const patientRef = doc(db, 'clinics', clinicId, 'patients', checkIn.patientId);

  batch.set(checkInRef, {
    ...checkIn,
    clinicId,
    patientName: clampStr(checkIn.patientName, 120),
    concernsForDoctor: clampStr(checkIn.concernsForDoctor, 1000),
    customAnswers: sanitizeCustomAnswers(checkIn.customAnswers),
    createdByUid: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.update(patientRef, {
    status: nextPatientStatus,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.CREATE,
      `clinics/${clinicId}/checkIns/${checkIn.id}`
    );
  }
}

export async function markCheckInReviewedDoc(
  clinicId: string,
  checkInId: string,
  reviewedBy: string,
  reviewedAt: string,
  patientId?: string,
  nextPatientStatus?: FollowUpStatus
): Promise<void> {
  const batch = writeBatch(db);
  const checkInRef = doc(db, 'clinics', clinicId, 'checkIns', checkInId);

  batch.update(checkInRef, {
    reviewStatus: 'Reviewed',
    reviewedBy: clampStr(reviewedBy, 120),
    reviewedAt: clampStr(reviewedAt, 40),
    updatedAt: serverTimestamp(),
  });

  if (patientId && nextPatientStatus) {
    batch.update(doc(db, 'clinics', clinicId, 'patients', patientId), {
      status: nextPatientStatus,
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `clinics/${clinicId}/checkIns/${checkInId}`
    );
  }
}

export async function createActivityDoc(
  clinicId: string,
  uid: string,
  activity: ActivityItem
): Promise<void> {
  const path = `clinics/${clinicId}/activities/${activity.id}`;
  try {
    const payload: Record<string, unknown> = {
      id: activity.id,
      clinicId,
      timestamp: clampStr(activity.timestamp, 40),
      type: activity.type,
      title: clampStr(activity.title, 200),
      detail: clampStr(activity.detail, 600),
      createdByUid: uid,
      createdAt: serverTimestamp(),
    };
    if (activity.patientId) {
      payload.patientId = clampStr(activity.patientId, 64);
    }
    await setDoc(doc(db, 'clinics', clinicId, 'activities', activity.id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateClinicSettingsDoc(
  clinicId: string,
  settings: ClinicSettings
): Promise<void> {
  const path = `clinics/${clinicId}`;
  try {
    await updateDoc(doc(db, 'clinics', clinicId), {
      clinicName: clampStr(settings.clinicName, 120),
      clinicLocation: clampStr(settings.clinicLocation, 160),
      clinicPhone: clampStr(settings.clinicPhone, 40),
      primaryDoctor: {
        id: clampStr(settings.primaryDoctor.id, 64),
        name: clampStr(settings.primaryDoctor.name, 120),
        role: clampStr(settings.primaryDoctor.role, 120),
        specialty: clampStr(settings.primaryDoctor.specialty, 160),
        email: clampStr(settings.primaryDoctor.email, 160),
        avatarUrl: clampStr(settings.primaryDoctor.avatarUrl, 300),
      },
      staffDoctors: settings.staffDoctors.slice(0, 15),
      notifications: settings.notifications,
      questionnaire: settings.questionnaire.slice(0, 15),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
