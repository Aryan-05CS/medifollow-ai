import {
  DocumentData,
  QueryConstraint,
  QueryDocumentSnapshot,
  collection,
  deleteField,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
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
  PortalInvitation,
  StaffRole,
  ClinicMemberStatus,
} from '../types';
import {
  DEFAULT_PATIENT_PAGE_SIZE,
  type PatientPageResult,
} from '../utils/patientPagination';
import {
  clampPageSize,
  type CursorPageResult,
} from '../utils/collectionPagination';
import { createEmptyClinicSettings } from '../utils/clinicDefaults';
import { OperationType, db, handleFirestoreError } from '../firebase';
import {
  clampStr,
  sanitizeClinicNotes,
  sanitizeCustomAnswers,
  sanitizeId,
} from '../utils/sanitization';
import {
  MAX_EMBEDDED_CLINIC_NOTES,
  assertPatientIdAvailableForCreate,
  buildActivityWritePayload,
  buildArchivePatientPayload,
  buildCreatePatientPayload,
  buildRestorePatientPayload,
} from '../utils/patientHelpers';
import {
  DEFAULT_CLINIC_TIMEZONE,
  DEFAULT_REMINDER_LEAD_TIMES,
  buildPatientReminderConsentUpdatePayload,
  normalizeClinicSettings,
  normalizeReminderConsentSource,
  resolveClinicTimezone,
  resolveReminderLeadTimes,
  validateClinicReminderSettingsInput,
} from '../utils/reminderPreferences';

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
      settings: normalizeClinicSettings({
        clinicName: data.clinicName,
        clinicLocation: data.clinicLocation,
        clinicPhone: data.clinicPhone,
        timezone:
          typeof data.timezone === 'string'
            ? resolveClinicTimezone(data.timezone)
            : DEFAULT_CLINIC_TIMEZONE,
        reminderLeadTimes: resolveReminderLeadTimes(data.reminderLeadTimes),
        primaryDoctor: data.primaryDoctor,
        staffDoctors: data.staffDoctors,
        notifications: data.notifications,
        questionnaire: data.questionnaire,
      }),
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
  clinicLocation?: string;
  clinicPhone?: string;
  role: 'clinician' | 'staff';
  specialty: string;
}): Promise<{ profile: UserClinicProfile; settings: ClinicSettings; ownerUid: string }> {
  const { user, clinicId, clinicName, clinicLocation, clinicPhone, role, specialty } = params;
  const cleanClinicId = sanitizeId(clinicId);
  const displayName = clampStr(
    user.displayName || user.email?.split('@')[0] || 'Clinic Clinician',
    120
  );
  const userEmail = clampStr((user.email || '').toLowerCase(), 160);
  const cleanSpecialty = clampStr(specialty || 'Diabetes Care Coordination', 160);

  const baseSettings = createEmptyClinicSettings({
    clinicName: clampStr(clinicName, 120),
    clinicLocation: clampStr(clinicLocation ?? '', 160),
    clinicPhone: clampStr(clinicPhone ?? '', 40),
    doctorName: displayName,
    doctorRole: role === 'clinician' ? 'Primary Clinician' : 'Clinic Owner',
    doctorSpecialty: cleanSpecialty,
    doctorEmail: userEmail,
  });

  const settingsPayload: ClinicSettings = {
    ...baseSettings,
    timezone: resolveClinicTimezone(baseSettings.timezone),
    reminderLeadTimes: resolveReminderLeadTimes(baseSettings.reminderLeadTimes),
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
    timezone: settingsPayload.timezone ?? DEFAULT_CLINIC_TIMEZONE,
    reminderLeadTimes: settingsPayload.reminderLeadTimes ?? [...DEFAULT_REMINDER_LEAD_TIMES],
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

export const PATIENT_PAGE_SIZE = DEFAULT_PATIENT_PAGE_SIZE;

export type PatientFirestoreCursor = QueryDocumentSnapshot<DocumentData>;

export async function fetchPatientsPage(params: {
  clinicId: string;
  pageSize?: number;
  cursor?: PatientFirestoreCursor | null;
}): Promise<PatientPageResult<PatientFirestoreCursor>> {
  const path = `clinics/${params.clinicId}/patients`;
  const pageSize = Math.min(
    Math.max(1, params.pageSize ?? PATIENT_PAGE_SIZE),
    100
  );
  const constraints: QueryConstraint[] = [
    where('clinicId', '==', params.clinicId),
    orderBy(documentId()),
  ];
  if (params.cursor) {
    constraints.push(startAfter(params.cursor));
  }
  constraints.push(limit(pageSize + 1));

  try {
    const snap = await getDocs(query(collection(db, path), ...constraints));
    const hasMore = snap.docs.length > pageSize;
    const pageDocs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    const patients = pageDocs.map((d) => d.data() as Patient);
    const nextCursor =
      hasMore && pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null;
    return {
      patients,
      hasMore,
      nextCursor,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchPatientById(
  clinicId: string,
  patientId: string
): Promise<Patient | null> {
  const path = `clinics/${clinicId}/patients/${patientId}`;
  try {
    const snap = await getDoc(doc(db, 'clinics', clinicId, 'patients', patientId));
    if (!snap.exists()) return null;
    return snap.data() as Patient;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export interface AtomicActivityOptions {
  uid?: string;
  activity?: ActivityItem;
}

export async function createPatientDoc(
  clinicId: string,
  uid: string,
  patient: Patient,
  initialApt?: Appointment,
  options?: {
    existingPatientIds?: ReadonlySet<string>;
    activity?: ActivityItem;
  }
): Promise<void> {
  assertPatientIdAvailableForCreate(patient.id, options?.existingPatientIds);

  const batch = writeBatch(db);
  const patientRef = doc(db, 'clinics', clinicId, 'patients', patient.id);

  // Note: firestore.rules patients allow update requires createdAt == existing().createdAt
  // and mutually exclusive affectedKeys() groups, preventing silent overwrite of existing
  // patient documents even without changing rules. (Single-doc get() on non-existent docs
  // is disallowed by existing().clinicId == clinicId in current rules.)
  batch.set(
    patientRef,
    buildCreatePatientPayload({
      clinicId,
      uid,
      patient,
      timestampValue: serverTimestamp(),
    })
  );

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

  if (options?.activity) {
    const activityRef = doc(db, 'clinics', clinicId, 'activities', options.activity.id);
    batch.set(
      activityRef,
      buildActivityWritePayload({
        clinicId,
        uid,
        activity: { ...options.activity, patientId: options.activity.patientId ?? patient.id },
        timestampValue: serverTimestamp(),
      })
    );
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
  relatedCheckIns: CheckInSubmission[],
  options?: AtomicActivityOptions & {
    previousReminderOptIn?: boolean;
  }
): Promise<void> {
  const batch = writeBatch(db);
  const patientRef = doc(db, 'clinics', clinicId, 'patients', updated.id);

  const patientUpdatePayload: Record<string, unknown> = {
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
  };

  if (options?.uid) {
    patientUpdatePayload.updatedByUid = options.uid;
    const prevOptIn = options.previousReminderOptIn === true;
    const nextOptIn = updated.reminderOptIn === true;
    if (nextOptIn !== prevOptIn) {
      const consentPayload = buildPatientReminderConsentUpdatePayload({
        optIn: nextOptIn,
        uid: options.uid,
        source:
          normalizeReminderConsentSource(updated.reminderConsentSource) ??
          'patient-edit-modal',
        timestampValue: serverTimestamp(),
        existingRecordStatus: updated.recordStatus,
        existingConsentAt: updated.reminderConsentAt,
      });
      Object.assign(patientUpdatePayload, consentPayload);
    }
  }

  batch.update(patientRef, patientUpdatePayload);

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

  if (options?.activity && options?.uid) {
    const activityRef = doc(db, 'clinics', clinicId, 'activities', options.activity.id);
    batch.set(
      activityRef,
      buildActivityWritePayload({
        clinicId,
        uid: options.uid,
        activity: { ...options.activity, patientId: options.activity.patientId ?? updated.id },
        timestampValue: serverTimestamp(),
      })
    );
  }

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
  checkInIds: string[],
  options?: AtomicActivityOptions
): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'clinics', clinicId, 'patients', patientId));
  appointmentIds.forEach((id) =>
    batch.delete(doc(db, 'clinics', clinicId, 'appointments', id))
  );
  checkInIds.forEach((id) =>
    batch.delete(doc(db, 'clinics', clinicId, 'checkIns', id))
  );

  if (options?.activity && options?.uid) {
    const activityRef = doc(db, 'clinics', clinicId, 'activities', options.activity.id);
    batch.set(
      activityRef,
      buildActivityWritePayload({
        clinicId,
        uid: options.uid,
        activity: { ...options.activity, patientId: options.activity.patientId ?? patientId },
        timestampValue: serverTimestamp(),
      })
    );
  }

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
  patientStatus: FollowUpStatus,
  activity?: ActivityItem
): Promise<void> {
  if (
    apt.reminderStatus === 'Sent' &&
    ['Cancelled', 'Missed', 'Rescheduled'].includes(apt.status)
  ) {
    throw new Error(
      'Reminder workflow status cannot be set to "Sent" when appointment status is Cancelled, Missed, or Rescheduled.'
    );
  }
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
    updatedByUid: uid,
  });

  if (activity) {
    const activityRef = doc(db, 'clinics', clinicId, 'activities', activity.id);
    batch.set(
      activityRef,
      buildActivityWritePayload({
        clinicId,
        uid,
        activity: { ...activity, patientId: activity.patientId ?? apt.patientId },
        timestampValue: serverTimestamp(),
      })
    );
  }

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
  },
  options?: AtomicActivityOptions
): Promise<void> {
  if (
    apt.reminderStatus === 'Sent' &&
    ['Cancelled', 'Missed', 'Rescheduled'].includes(apt.status)
  ) {
    throw new Error(
      'Reminder workflow status cannot be set to "Sent" when appointment status is Cancelled, Missed, or Rescheduled.'
    );
  }
  const batch = writeBatch(db);
  const aptRef = doc(db, 'clinics', clinicId, 'appointments', apt.id);

  const aptUpdatePayload: Record<string, unknown> = {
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
  };
  if (apt.doctorId) {
    aptUpdatePayload.doctorId = clampStr(apt.doctorId, 64);
  }
  if (options?.uid) {
    aptUpdatePayload.updatedByUid = options.uid;
  }
  if (apt.completedAt) {
    aptUpdatePayload.completedAt = clampStr(apt.completedAt, 40);
  }
  if (apt.completedByUid) {
    aptUpdatePayload.completedByUid = clampStr(apt.completedByUid, 128);
  }
  if (apt.cancelledAt) {
    aptUpdatePayload.cancelledAt = clampStr(apt.cancelledAt, 40);
  }
  if (apt.cancelledByUid) {
    aptUpdatePayload.cancelledByUid = clampStr(apt.cancelledByUid, 128);
  }
  if (apt.cancellationReason) {
    aptUpdatePayload.cancellationReason = clampStr(apt.cancellationReason, 300);
  }

  batch.update(aptRef, aptUpdatePayload);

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
    if (options?.uid) {
      updatePayload.updatedByUid = options.uid;
    }
    batch.update(patientRef, updatePayload);
  }

  if (options?.activity && options?.uid) {
    const activityRef = doc(db, 'clinics', clinicId, 'activities', options.activity.id);
    batch.set(
      activityRef,
      buildActivityWritePayload({
        clinicId,
        uid: options.uid,
        activity: { ...options.activity, patientId: options.activity.patientId ?? apt.patientId },
        timestampValue: serverTimestamp(),
      })
    );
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
  },
  options?: AtomicActivityOptions
): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'clinics', clinicId, 'appointments', appointmentId));

  if (patientSync) {
    const patientUpdate: Record<string, unknown> = {
      nextFollowUp: patientSync.nextFollowUp
        ? clampStr(patientSync.nextFollowUp, 20)
        : null,
      status: patientSync.status,
      updatedAt: serverTimestamp(),
    };
    if (options?.uid) {
      patientUpdate.updatedByUid = options.uid;
    }
    batch.update(doc(db, 'clinics', clinicId, 'patients', patientSync.patientId), patientUpdate);
  }

  if (options?.activity && options?.uid) {
    const activityRef = doc(db, 'clinics', clinicId, 'activities', options.activity.id);
    batch.set(
      activityRef,
      buildActivityWritePayload({
        clinicId,
        uid: options.uid,
        activity: options.activity,
        timestampValue: serverTimestamp(),
      })
    );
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
  },
  options?: AtomicActivityOptions
): Promise<void> {
  const path = `clinics/${clinicId}/patients/${patientId}`;
  if (
    payload.clinicNotes !== undefined &&
    payload.clinicNotes.length > MAX_EMBEDDED_CLINIC_NOTES
  ) {
    throw new Error(
      `Cannot save more than ${MAX_EMBEDDED_CLINIC_NOTES} embedded coordination notes without truncating history.`
    );
  }

  try {
    const batch = writeBatch(db);
    const updateFields: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (payload.clinicNotes !== undefined) {
      updateFields.clinicNotes = sanitizeClinicNotes(payload.clinicNotes);
    }
    if (payload.status !== undefined) {
      updateFields.status = payload.status;
    }
    if (options?.uid) {
      updateFields.updatedByUid = options.uid;
    }
    batch.update(doc(db, 'clinics', clinicId, 'patients', patientId), updateFields);

    if (options?.activity && options?.uid) {
      const activityRef = doc(db, 'clinics', clinicId, 'activities', options.activity.id);
      batch.set(
        activityRef,
        buildActivityWritePayload({
          clinicId,
          uid: options.uid,
          activity: { ...options.activity, patientId: options.activity.patientId ?? patientId },
          timestampValue: serverTimestamp(),
        })
      );
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createCheckInDoc(
  clinicId: string,
  uid: string,
  checkIn: CheckInSubmission,
  nextPatientStatus: FollowUpStatus,
  activity?: ActivityItem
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
    updatedByUid: uid,
  });

  if (activity) {
    const activityRef = doc(db, 'clinics', clinicId, 'activities', activity.id);
    batch.set(
      activityRef,
      buildActivityWritePayload({
        clinicId,
        uid,
        activity: { ...activity, patientId: activity.patientId ?? checkIn.patientId },
        timestampValue: serverTimestamp(),
      })
    );
  }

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
  nextPatientStatus?: FollowUpStatus,
  options?: AtomicActivityOptions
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
    const patientUpdate: Record<string, unknown> = {
      status: nextPatientStatus,
      updatedAt: serverTimestamp(),
    };
    if (options?.uid) {
      patientUpdate.updatedByUid = options.uid;
    }
    batch.update(doc(db, 'clinics', clinicId, 'patients', patientId), patientUpdate);
  }

  if (options?.activity && options?.uid) {
    const activityRef = doc(db, 'clinics', clinicId, 'activities', options.activity.id);
    batch.set(
      activityRef,
      buildActivityWritePayload({
        clinicId,
        uid: options.uid,
        activity: {
          ...options.activity,
          patientId: options.activity.patientId ?? patientId,
        },
        timestampValue: serverTimestamp(),
      })
    );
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

export async function archivePatientDoc(
  clinicId: string,
  uid: string,
  patientId: string,
  activity?: ActivityItem
): Promise<void> {
  const path = `clinics/${clinicId}/patients/${patientId}`;
  const batch = writeBatch(db);
  batch.update(
    doc(db, 'clinics', clinicId, 'patients', patientId),
    buildArchivePatientPayload({ uid, timestampValue: serverTimestamp() })
  );

  if (activity) {
    batch.set(
      doc(db, 'clinics', clinicId, 'activities', activity.id),
      buildActivityWritePayload({
        clinicId,
        uid,
        activity: { ...activity, patientId: activity.patientId ?? patientId },
        timestampValue: serverTimestamp(),
      })
    );
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function restorePatientDoc(
  clinicId: string,
  uid: string,
  patientId: string,
  activity?: ActivityItem
): Promise<void> {
  const path = `clinics/${clinicId}/patients/${patientId}`;
  const batch = writeBatch(db);
  batch.update(
    doc(db, 'clinics', clinicId, 'patients', patientId),
    buildRestorePatientPayload({
      uid,
      timestampValue: serverTimestamp(),
      clearArchiveMetadataValue: deleteField(),
    })
  );

  if (activity) {
    batch.set(
      doc(db, 'clinics', clinicId, 'activities', activity.id),
      buildActivityWritePayload({
        clinicId,
        uid,
        activity: { ...activity, patientId: activity.patientId ?? patientId },
        timestampValue: serverTimestamp(),
      })
    );
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createActivityDoc(
  clinicId: string,
  uid: string,
  activity: ActivityItem
): Promise<void> {
  const path = `clinics/${clinicId}/activities/${activity.id}`;
  try {
    await setDoc(
      doc(db, 'clinics', clinicId, 'activities', activity.id),
      buildActivityWritePayload({
        clinicId,
        uid,
        activity,
        timestampValue: serverTimestamp(),
      })
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updatePatientReminderConsentDoc(
  clinicId: string,
  uid: string,
  patient: Patient,
  optIn: boolean,
  source?: string | null,
  activity?: ActivityItem
): Promise<void> {
  const path = `clinics/${clinicId}/patients/${patient.id}`;
  const batch = writeBatch(db);
  batch.update(
    doc(db, 'clinics', clinicId, 'patients', patient.id),
    buildPatientReminderConsentUpdatePayload({
      optIn,
      uid,
      source: source ?? 'patient-profile',
      timestampValue: serverTimestamp(),
      existingRecordStatus: patient.recordStatus,
      existingConsentAt: patient.reminderConsentAt,
    })
  );

  if (activity) {
    batch.set(
      doc(db, 'clinics', clinicId, 'activities', activity.id),
      buildActivityWritePayload({
        clinicId,
        uid,
        activity: { ...activity, patientId: activity.patientId ?? patient.id },
        timestampValue: serverTimestamp(),
      })
    );
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateClinicSettingsDoc(
  clinicId: string,
  settings: ClinicSettings
): Promise<void> {
  const path = `clinics/${clinicId}`;
  const resolvedTimezone = resolveClinicTimezone(settings.timezone);
  const resolvedLeadTimes = resolveReminderLeadTimes(settings.reminderLeadTimes);
  const validationErrors = validateClinicReminderSettingsInput({
    timezone: settings.timezone ?? resolvedTimezone,
    reminderLeadTimes: settings.reminderLeadTimes ?? resolvedLeadTimes,
    notifications: settings.notifications,
  });
  if (Object.keys(validationErrors).length > 0) {
    throw new Error(Object.values(validationErrors)[0]);
  }

  try {
    await updateDoc(doc(db, 'clinics', clinicId), {
      clinicName: clampStr(settings.clinicName, 120),
      clinicLocation: clampStr(settings.clinicLocation, 160),
      clinicPhone: clampStr(settings.clinicPhone, 40),
      timezone: resolvedTimezone,
      reminderLeadTimes: resolvedLeadTimes,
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

export type CollectionFirestoreCursor = QueryDocumentSnapshot<DocumentData>;

async function fetchClinicSubcollectionPage<TItem extends { id: string }>(params: {
  clinicId: string;
  subcollection: 'appointments' | 'checkIns' | 'portalInvitations' | 'activities' | 'members';
  pageSize?: number;
  cursor?: CollectionFirestoreCursor | null;
  statusFilter?: string;
  mapDoc?: (snap: QueryDocumentSnapshot<DocumentData>) => TItem;
}): Promise<CursorPageResult<TItem, CollectionFirestoreCursor>> {
  const path = `clinics/${params.clinicId}/${params.subcollection}`;
  const pageSize = clampPageSize(params.pageSize);
  // Multi-equality clinicId + status paired with __name__ cursor ordering avoids requiring
  // secondary-field range composite indexes. Any display sorting by date/label stays page-local.
  const constraints: QueryConstraint[] = [
    where('clinicId', '==', params.clinicId),
  ];
  if (params.statusFilter) {
    constraints.push(where('status', '==', params.statusFilter));
  }
  constraints.push(orderBy(documentId()));
  if (params.cursor) {
    constraints.push(startAfter(params.cursor));
  }
  constraints.push(limit(pageSize + 1));

  try {
    const snap = await getDocs(query(collection(db, path), ...constraints));
    const hasMore = snap.docs.length > pageSize;
    const pageDocs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    const items = pageDocs.map((d) =>
      params.mapDoc ? params.mapDoc(d) : ({ ...(d.data() as TItem), id: (d.data() as { id?: string }).id || d.id })
    );
    const nextCursor =
      hasMore && pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null;
    return {
      items,
      hasMore,
      nextCursor,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchAppointmentsPage(params: {
  clinicId: string;
  pageSize?: number;
  cursor?: CollectionFirestoreCursor | null;
  status?: Appointment['status'];
}): Promise<CursorPageResult<Appointment, CollectionFirestoreCursor>> {
  return fetchClinicSubcollectionPage<Appointment>({
    ...params,
    subcollection: 'appointments',
    statusFilter: params.status,
  });
}

export async function fetchCheckInsPage(params: {
  clinicId: string;
  pageSize?: number;
  cursor?: CollectionFirestoreCursor | null;
}): Promise<CursorPageResult<CheckInSubmission, CollectionFirestoreCursor>> {
  return fetchClinicSubcollectionPage<CheckInSubmission>({
    ...params,
    subcollection: 'checkIns',
  });
}

export async function fetchPortalInvitationsPage(params: {
  clinicId: string;
  pageSize?: number;
  cursor?: CollectionFirestoreCursor | null;
  status?: 'Created' | 'Submitted' | 'Revoked';
}): Promise<CursorPageResult<PortalInvitation, CollectionFirestoreCursor>> {
  return fetchClinicSubcollectionPage<PortalInvitation>({
    ...params,
    subcollection: 'portalInvitations',
    statusFilter: params.status,
  });
}

export async function fetchActivitiesPage(params: {
  clinicId: string;
  pageSize?: number;
  cursor?: CollectionFirestoreCursor | null;
}): Promise<CursorPageResult<ActivityItem, CollectionFirestoreCursor>> {
  return fetchClinicSubcollectionPage<ActivityItem>({
    ...params,
    subcollection: 'activities',
  });
}

export interface ClinicMemberDirectoryItem {
  id: string;
  uid: string;
  clinicId: string;
  displayName: string;
  email: string;
  role: StaffRole;
  status: ClinicMemberStatus;
}

export async function fetchClinicMembersPage(params: {
  clinicId: string;
  pageSize?: number;
  cursor?: CollectionFirestoreCursor | null;
}): Promise<CursorPageResult<ClinicMemberDirectoryItem, CollectionFirestoreCursor>> {
  return fetchClinicSubcollectionPage<ClinicMemberDirectoryItem>({
    ...params,
    subcollection: 'members',
    mapDoc: (d) => {
      const data = d.data() as {
        uid?: string;
        clinicId?: string;
        displayName?: string;
        email?: string;
        role?: StaffRole;
        status?: ClinicMemberStatus;
      };
      const uid = typeof data.uid === 'string' && data.uid ? data.uid : d.id;
      return {
        id: uid,
        uid,
        clinicId: typeof data.clinicId === 'string' ? data.clinicId : params.clinicId,
        displayName: typeof data.displayName === 'string' ? data.displayName : '',
        email: typeof data.email === 'string' ? data.email : '',
        role: data.role === 'staff' ? 'staff' : 'clinician',
        status: data.status === 'active' ? 'active' : 'revoked',
      };
    },
  });
}

