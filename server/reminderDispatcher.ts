import {
  asFirestoreTimestamp,
  FirestoreRestError,
  type FirestoreRestClient,
} from './firestoreRest.ts';
import { PortalServiceError } from './portalService.ts';
import type {
  ReminderDeliveryAdapter,
  ReminderPayload,
  DeliveryResult,
} from './reminderAdapter.ts';

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function assertValidId(value: unknown, code: string, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > 128 ||
    !VALID_ID_REGEX.test(value)
  ) {
    throw new PortalServiceError(400, code, `Invalid ${label}.`);
  }
  return value;
}

export interface DispatchReminderRequest {
  clinicId: string;
  appointmentId: string;
  leadTime?: '48h' | '24h' | 'due_today';
  channel?: 'email' | 'sms' | 'push' | 'whatsapp';
  uid: string;
  idToken: string;
}

export interface DispatchReminderResult {
  success: boolean;
  appointmentId: string;
  patientId: string;
  leadTime: string;
  channel: string;
  delivery: DeliveryResult;
  logId: string;
  alreadyDispatched?: boolean;
}

export async function dispatchAppointmentReminder(
  restClient: FirestoreRestClient,
  adapter: ReminderDeliveryAdapter,
  req: DispatchReminderRequest
): Promise<DispatchReminderResult> {
  const clinicId = assertValidId(req.clinicId, 'INVALID_CLINIC_ID', 'clinic ID');
  const appointmentId = assertValidId(req.appointmentId, 'INVALID_APPOINTMENT_ID', 'appointment ID');
  const leadTime = req.leadTime ?? '24h';
  if (!['48h', '24h', 'due_today'].includes(leadTime)) {
    throw new PortalServiceError(400, 'INVALID_LEAD_TIME', 'Invalid reminder lead time.');
  }
  const channel = req.channel ?? 'email';
  if (!['email', 'sms', 'push', 'whatsapp'].includes(channel)) {
    throw new PortalServiceError(400, 'INVALID_CHANNEL', 'Invalid reminder channel.');
  }

  // 1. Verify caller is active clinic member
  const memberDoc = await restClient.getDocument<{ status?: string; clinicId?: string }>(
    `clinics/${clinicId}/members/${req.uid}`,
    req.idToken
  );
  if (!memberDoc || memberDoc.data.status !== 'active') {
    throw new PortalServiceError(
      403,
      'FORBIDDEN_CLINIC_MEMBER',
      'Active clinic membership is required to dispatch reminders.'
    );
  }

  // 2. Fetch clinic settings for timezone & name
  const clinicDoc = await restClient.getDocument<{
    clinicName?: string;
    timezone?: string;
    reminderLeadTimes?: string[];
  }>(`clinics/${clinicId}`, req.idToken);

  if (!clinicDoc) {
    throw new PortalServiceError(404, 'CLINIC_NOT_FOUND', 'Clinic not found.');
  }
  const clinicName = clinicDoc.data.clinicName ?? 'Clinic';

  // 3. Fetch appointment document
  const apptDoc = await restClient.getDocument<{
    patientId?: string;
    date?: string; // YYYY-MM-DD
    time?: string; // HH:MM
    type?: string;
    doctorName?: string;
    status?: string;
    reminderStatus?: string;
  }>(`clinics/${clinicId}/appointments/${appointmentId}`, req.idToken);

  if (!apptDoc) {
    throw new PortalServiceError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found.');
  }

  const apptData = apptDoc.data;
  const patientId = apptData.patientId;
  if (!patientId || typeof patientId !== 'string') {
    throw new PortalServiceError(400, 'INVALID_APPOINTMENT', 'Appointment is missing patient reference.');
  }

  // Verify appointment status is not cancelled or archived
  const apptStatus = (apptData.status ?? '').toLowerCase();
  if (['cancelled', 'archived', 'completed'].includes(apptStatus)) {
    throw new PortalServiceError(
      400,
      'APPOINTMENT_NOT_ELIGIBLE',
      `Cannot dispatch reminder for appointment with status: ${apptData.status}`
    );
  }

  // 4. Fetch patient document to check consent & status
  const patientDoc = await restClient.getDocument<{
    status?: string;
    reminderOptIn?: boolean;
    email?: string;
    phone?: string;
  }>(`clinics/${clinicId}/patients/${patientId}`, req.idToken);

  if (!patientDoc) {
    throw new PortalServiceError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');
  }

  const patientData = patientDoc.data;
  const patientStatus = (patientData.status ?? 'active').toLowerCase();
  if (['archived', 'deleted', 'inactive'].includes(patientStatus)) {
    throw new PortalServiceError(
      400,
      'PATIENT_ARCHIVED',
      'Archived or inactive patients cannot receive external reminders.'
    );
  }

  if (patientData.reminderOptIn !== true) {
    throw new PortalServiceError(
      403,
      'PATIENT_CONSENT_REQUIRED',
      'Patient has not explicitly opted in to external reminders.'
    );
  }

  // 5. Construct payload (ensuring NO PII/PHI like diagnoses, symptoms, or clinical notes)
  const payload: ReminderPayload = {
    clinicId,
    clinicName,
    patientId,
    appointmentId,
    appointmentDate: apptData.date ?? new Date().toISOString().slice(0, 10),
    appointmentTime: apptData.time ?? '09:00',
    appointmentType: apptData.type ?? 'General Follow-Up',
    doctorName: apptData.doctorName,
    channel,
    destinationMasked: channel === 'email' ? '***@patient.mock' : '***-***-MOCK',
  };

  // 6. Idempotency Check via Firestore REST log existence or commit precondition
  const logId = `${appointmentId}_${leadTime}_${channel}`;
  const logDocPath = `clinics/${clinicId}/reminderDeliveryLogs/${logId}`;

  // Check if log already exists
  const existingLog = await restClient.getDocument(logDocPath, req.idToken);
  if (existingLog) {
    return {
      success: true,
      appointmentId,
      patientId,
      leadTime,
      channel,
      delivery: {
        success: true,
        status: (existingLog.data.status as any) ?? 'simulated',
        providerReference: String(existingLog.data.providerReference ?? 'existing-log'),
        deliveredAt: String(existingLog.data.deliveredAt ?? new Date().toISOString()),
        providerMessage: 'Reminder was already dispatched previously (idempotent skip).',
      },
      logId,
      alreadyDispatched: true,
    };
  }

  // 7. Send via adapter
  const deliveryResult = await adapter.sendReminder(payload);

  // 8. Atomically write delivery log with currentDocument exists: false for concurrency safety
  const logRecord = {
    clinicId,
    appointmentId,
    patientId,
    channel,
    status: deliveryResult.status,
    success: deliveryResult.success,
    providerReference: deliveryResult.providerReference,
    deliveredAt: asFirestoreTimestamp(deliveryResult.deliveredAt),
    dispatchedByUid: req.uid,
    createdAt: asFirestoreTimestamp(new Date()),
  };

  try {
    await restClient.commitWrites(
      [
        {
          docPath: logDocPath,
          fields: logRecord,
          currentDocument: { exists: false },
        },
      ],
      req.idToken
    );
  } catch (err) {
    if (err instanceof FirestoreRestError && (err.firestoreStatus === 'ALREADY_EXISTS' || err.firestoreStatus === 'FAILED_PRECONDITION')) {
      // Concurrent dispatch happened; treat as idempotently successful
      return {
        success: true,
        appointmentId,
        patientId,
        leadTime,
        channel,
        delivery: deliveryResult,
        logId,
        alreadyDispatched: true,
      };
    }
    throw err;
  }

  return {
    success: deliveryResult.success,
    appointmentId,
    patientId,
    leadTime,
    channel,
    delivery: deliveryResult,
    logId,
    alreadyDispatched: false,
  };
}
