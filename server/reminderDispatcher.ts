import crypto from 'node:crypto';
import { type FirestoreRestClient } from './firestoreRest.ts';
import { PortalServiceError } from './portalService.ts';
import type {
  ReminderDeliveryAdapter,
  ReminderPayload,
  DeliveryResult,
} from './reminderAdapter.ts';

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export const MAX_RETRY_ATTEMPTS_PER_DELIVERY = 2;
export const RESERVATION_STALE_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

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

function isPatientArchived(patientData: { recordStatus?: string; status?: string }): boolean {
  const recordStatus = (patientData.recordStatus ?? 'active').toLowerCase();
  const patientStatus = (patientData.status ?? 'active').toLowerCase();
  return (
    ['archived', 'deleted', 'inactive'].includes(recordStatus) ||
    ['archived', 'deleted', 'inactive'].includes(patientStatus)
  );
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
  storageType?: 'in_memory_temporary' | 'firestore_permanent';
  isInMemory?: boolean;
}

/**
 * IN-MEMORY RETRY & MOCK DISPATCH MANAGER (Server-Authoritative Concurrency Control)
 *
 * Architecture and Security Bounds:
 * 1. Under Firebase Starter Tier without Cloud Functions or Cloud Armor, Firestore REST
 *    cannot distinguish server-side writes from direct client writes when both use the clinician's
 *    Firebase ID token. To prevent clients from forging delivery logs, delivery attempt records,
 *    or retry reservations via direct calls to firestore.googleapis.com, firestore.rules denies
 *    all direct client writes to reminderDeliveryLogs, reminderDeliveryAttempts, and
 *    reminderRetryReservations.
 * 2. New mock dispatches, retry reservations, per-original-delivery retry policy state, and
 *    retry attempt records are held in server-authoritative Node.js memory.
 * 3. Retry concurrency and policy are enforced per `${clinicId}:${originalLogId}` in addition
 *    to `${clinicId}:${retryRequestId}` idempotency, preventing a client from submitting
 *    multiple retryRequestIds to bypass concurrency locks, retry caps, or outcome_unknown blocks.
 * 4. Scope and Limitations:
 *    - In-memory mock logs, reservations, policy state, and attempts do not survive server restarts.
 *    - In-memory state does not synchronize across multi-instance clusters or horizontally scaled containers.
 *    - Existing historical baseline remains read-only in Firestore's reminderDeliveryLogs.
 */

export interface InMemoryMockLog {
  id: string;
  clinicId: string;
  appointmentId: string;
  patientId: string;
  leadTime: string;
  channel: string;
  status: string;
  success: boolean;
  providerReference: string;
  deliveredAt: string;
  createdAt: string;
  dispatchedByUid: string;
  failureReasonCode?: string | null;
  failureMessage?: string | null;
  storageType: 'in_memory_temporary';
  isInMemory: true;
  isHistorical: false;
  [key: string]: unknown;
}

export interface InflightReservation {
  reservationId: string;
  clinicId: string;
  originalLogId: string;
  retryRequestId: string;
  status: 'processing' | 'completed' | 'interrupted' | 'stale';
  reservedByUid: string;
  createdAt: string; // ISO string
  completedAt?: string;
  resolvedByUid?: string;
  resolvedAt?: string;
  success?: boolean;
  attemptStatus?: string;
  attemptId?: string;
  providerReference?: string;
  [key: string]: unknown;
}

export interface OriginalDeliveryRetryState {
  clinicId: string;
  originalLogId: string;
  inFlightReservationId: string | null;
  attemptCount: number;
  terminalOutcome: 'succeeded' | 'outcome_unknown' | 'exhausted' | null;
  lastAttemptId?: string;
  lastReservationId?: string;
  updatedAt: string;
}

export interface InMemoryDeliveryAttempt {
  id: string;
  clinicId: string;
  originalLogId: string;
  appointmentId: string;
  patientId: string;
  leadTime: string;
  channel: string;
  attemptNumber: number;
  status: string;
  success: boolean;
  failureReasonCode?: string | null;
  failureMessage?: string | null;
  providerReference?: string;
  initiatedByUid: string;
  retryRequestId: string;
  createdAt: string;
  completedAt?: string;
  storageType?: 'in_memory_temporary' | 'firestore_permanent';
  isInMemory?: boolean;
  [key: string]: unknown;
}

export type ReservationAcquireFailureReason =
  | 'DUPLICATE_REQUEST_ID'
  | 'DELIVERY_IN_PROGRESS'
  | 'ALREADY_SUCCEEDED'
  | 'OUTCOME_UNKNOWN'
  | 'MAX_ATTEMPTS_REACHED';

export class InMemoryRetryManager {
  private reservationsById = new Map<string, InflightReservation>();
  private reservationsByKey = new Map<string, string>(); // `${clinicId}:${retryRequestId}` -> reservationId
  private deliveryStateByKey = new Map<string, OriginalDeliveryRetryState>(); // `${clinicId}:${originalLogId}`
  private attemptsByClinic = new Map<string, InMemoryDeliveryAttempt[]>();
  private mockLogsByClinic = new Map<string, InMemoryMockLog[]>();
  private mockLogsByKey = new Map<string, InMemoryMockLog>(); // `${clinicId}:${logId}`
  private inFlightDispatches = new Set<string>(); // `${clinicId}:${logId}`

  acquireDispatchLock(clinicId: string, logId: string): boolean {
    const key = `${clinicId}:${logId}`;
    if (this.mockLogsByKey.has(key) || this.inFlightDispatches.has(key)) {
      return false;
    }
    this.inFlightDispatches.add(key);
    return true;
  }

  releaseDispatchLock(clinicId: string, logId: string): void {
    this.inFlightDispatches.delete(`${clinicId}:${logId}`);
  }

  recordMockLog(log: InMemoryMockLog): void {
    const key = `${log.clinicId}:${log.id}`;
    const stored: InMemoryMockLog = {
      ...log,
      storageType: 'in_memory_temporary',
      isInMemory: true,
      isHistorical: false,
    };
    this.mockLogsByKey.set(key, stored);
    const list = this.mockLogsByClinic.get(log.clinicId) ?? [];
    const existingIdx = list.findIndex((item) => item.id === log.id);
    if (existingIdx >= 0) {
      list[existingIdx] = stored;
    } else {
      list.unshift(stored);
    }
    this.mockLogsByClinic.set(log.clinicId, list);
    this.inFlightDispatches.delete(key);
  }

  getMockLog(clinicId: string, logId: string): InMemoryMockLog | undefined {
    const log = this.mockLogsByKey.get(`${clinicId}:${logId}`);
    return log ? { ...log } : undefined;
  }

  getMockLogs(clinicId: string): InMemoryMockLog[] {
    return (this.mockLogsByClinic.get(clinicId) ?? []).map((item) => ({ ...item }));
  }

  getDeliveryState(clinicId: string, originalLogId: string): OriginalDeliveryRetryState | undefined {
    const state = this.deliveryStateByKey.get(`${clinicId}:${originalLogId}`);
    return state ? { ...state } : undefined;
  }

  getReservation(clinicId: string, retryRequestId: string): InflightReservation | undefined {
    const key = `${clinicId}:${retryRequestId}`;
    const reservationId = this.reservationsByKey.get(key);
    if (!reservationId) return undefined;
    return this.reservationsById.get(reservationId);
  }

  getReservationById(clinicId: string, reservationId: string): InflightReservation | undefined {
    const res = this.reservationsById.get(reservationId);
    if (!res || res.clinicId !== clinicId) return undefined;
    return res;
  }

  getReservations(clinicId: string): Array<{
    reservationId: string;
    clinicId: string;
    originalLogId: string;
    retryRequestId: string;
    status: InflightReservation['status'];
    isStale: boolean;
    requiresAttention: boolean;
    reservedByUid: string;
    createdAt: string;
    completedAt?: string;
    resolvedByUid?: string;
    resolvedAt?: string;
    success?: boolean;
    attemptStatus?: string;
    attemptId?: string;
    providerReference?: string;
    storageType: 'in_memory_temporary';
    isInMemory: true;
  }> {
    const nowMs = Date.now();
    const results: Array<{
      reservationId: string;
      clinicId: string;
      originalLogId: string;
      retryRequestId: string;
      status: InflightReservation['status'];
      isStale: boolean;
      requiresAttention: boolean;
      reservedByUid: string;
      createdAt: string;
      completedAt?: string;
      resolvedByUid?: string;
      resolvedAt?: string;
      success?: boolean;
      attemptStatus?: string;
      attemptId?: string;
      providerReference?: string;
      storageType: 'in_memory_temporary';
      isInMemory: true;
    }> = [];

    for (const res of this.reservationsById.values()) {
      if (res.clinicId !== clinicId) continue;
      const createdAtMs = new Date(res.createdAt).getTime();
      const ageMs = Number.isNaN(createdAtMs) ? 0 : Math.max(0, nowMs - createdAtMs);
      const isStale = res.status === 'processing' && ageMs > RESERVATION_STALE_TIMEOUT_MS;
      const requiresAttention =
        res.status === 'processing' || res.status === 'interrupted' || res.status === 'stale';

      results.push({
        reservationId: res.reservationId,
        clinicId: res.clinicId,
        originalLogId: res.originalLogId,
        retryRequestId: res.retryRequestId,
        status: res.status,
        isStale,
        requiresAttention,
        reservedByUid: res.reservedByUid,
        createdAt: res.createdAt,
        ...(res.completedAt ? { completedAt: res.completedAt } : {}),
        ...(res.resolvedByUid ? { resolvedByUid: res.resolvedByUid } : {}),
        ...(res.resolvedAt ? { resolvedAt: res.resolvedAt } : {}),
        ...(res.success !== undefined ? { success: Boolean(res.success) } : {}),
        ...(res.attemptStatus ? { attemptStatus: res.attemptStatus } : {}),
        ...(res.attemptId ? { attemptId: res.attemptId } : {}),
        ...(res.providerReference ? { providerReference: res.providerReference } : {}),
        storageType: 'in_memory_temporary',
        isInMemory: true,
      });
    }

    return results.sort((a, b) => {
      const timeA = new Date(a.createdAt).getTime();
      const timeB = new Date(b.createdAt).getTime();
      return (Number.isNaN(timeB) ? 0 : timeB) - (Number.isNaN(timeA) ? 0 : timeA);
    });
  }

  acquireReservation(res: InflightReservation): {
    acquired: boolean;
    reason?: ReservationAcquireFailureReason;
    existing?: InflightReservation;
    deliveryState?: OriginalDeliveryRetryState;
    attemptNumber?: number;
  } {
    const reqKey = `${res.clinicId}:${res.retryRequestId}`;
    const existingId = this.reservationsByKey.get(reqKey);
    if (existingId) {
      return {
        acquired: false,
        reason: 'DUPLICATE_REQUEST_ID',
        existing: this.reservationsById.get(existingId),
        deliveryState: this.getDeliveryState(res.clinicId, res.originalLogId),
      };
    }

    const deliveryKey = `${res.clinicId}:${res.originalLogId}`;
    const state: OriginalDeliveryRetryState = this.deliveryStateByKey.get(deliveryKey) ?? {
      clinicId: res.clinicId,
      originalLogId: res.originalLogId,
      inFlightReservationId: null,
      attemptCount: 0,
      terminalOutcome: null,
      updatedAt: new Date().toISOString(),
    };

    if (state.inFlightReservationId !== null) {
      return {
        acquired: false,
        reason: 'DELIVERY_IN_PROGRESS',
        existing: this.reservationsById.get(state.inFlightReservationId),
        deliveryState: { ...state },
      };
    }

    if (state.terminalOutcome === 'succeeded') {
      return {
        acquired: false,
        reason: 'ALREADY_SUCCEEDED',
        deliveryState: { ...state },
      };
    }

    if (state.terminalOutcome === 'outcome_unknown') {
      return {
        acquired: false,
        reason: 'OUTCOME_UNKNOWN',
        deliveryState: { ...state },
      };
    }

    if (state.terminalOutcome === 'exhausted' || state.attemptCount >= MAX_RETRY_ATTEMPTS_PER_DELIVERY) {
      state.terminalOutcome = 'exhausted';
      state.updatedAt = new Date().toISOString();
      this.deliveryStateByKey.set(deliveryKey, state);
      return {
        acquired: false,
        reason: 'MAX_ATTEMPTS_REACHED',
        deliveryState: { ...state },
      };
    }

    this.reservationsById.set(res.reservationId, res);
    this.reservationsByKey.set(reqKey, res.reservationId);

    state.attemptCount += 1;
    state.lastReservationId = res.reservationId;
    if (res.status === 'processing') {
      state.inFlightReservationId = res.reservationId;
    } else if (res.status === 'completed') {
      state.inFlightReservationId = null;
      state.lastAttemptId = res.attemptId;
      if (res.success || res.attemptStatus === 'simulated' || res.attemptStatus === 'delivered') {
        state.terminalOutcome = 'succeeded';
      } else if (state.attemptCount >= MAX_RETRY_ATTEMPTS_PER_DELIVERY) {
        state.terminalOutcome = 'exhausted';
      }
    } else {
      state.inFlightReservationId = null;
      state.terminalOutcome = 'outcome_unknown';
    }
    state.updatedAt = new Date().toISOString();
    this.deliveryStateByKey.set(deliveryKey, state);

    return {
      acquired: true,
      attemptNumber: 1 + state.attemptCount,
      deliveryState: { ...state },
    };
  }

  completeReservation(
    reservationId: string,
    updates: {
      status: 'completed';
      success: boolean;
      attemptStatus: string;
      attemptId: string;
      providerReference?: string;
      completedAt: string;
    }
  ): boolean {
    const existing = this.reservationsById.get(reservationId);
    if (!existing) return false;
    existing.status = updates.status;
    existing.success = updates.success;
    existing.attemptStatus = updates.attemptStatus;
    existing.attemptId = updates.attemptId;
    existing.providerReference = updates.providerReference;
    existing.completedAt = updates.completedAt;

    const deliveryKey = `${existing.clinicId}:${existing.originalLogId}`;
    const state = this.deliveryStateByKey.get(deliveryKey);
    if (state) {
      if (state.inFlightReservationId === reservationId) {
        state.inFlightReservationId = null;
      }
      state.lastAttemptId = updates.attemptId;
      state.lastReservationId = reservationId;
      if (
        updates.success ||
        updates.attemptStatus === 'simulated' ||
        updates.attemptStatus === 'delivered'
      ) {
        state.terminalOutcome = 'succeeded';
      } else if (state.attemptCount >= MAX_RETRY_ATTEMPTS_PER_DELIVERY) {
        state.terminalOutcome = 'exhausted';
      }
      state.updatedAt = new Date().toISOString();
      this.deliveryStateByKey.set(deliveryKey, state);
    }

    return true;
  }

  resolveReservation(
    clinicId: string,
    reservationId: string,
    resolution: 'stale' | 'interrupted',
    resolvedByUid?: string
  ): InflightReservation {
    const existing = this.reservationsById.get(reservationId);
    if (!existing || existing.clinicId !== clinicId) {
      throw new PortalServiceError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found.');
    }
    if (existing.status === 'completed') {
      throw new PortalServiceError(
        409,
        'RESERVATION_ALREADY_COMPLETED',
        'Completed reservations cannot be resolved as stale or interrupted.'
      );
    }
    existing.status = resolution;
    existing.resolvedByUid = resolvedByUid;
    existing.resolvedAt = new Date().toISOString();

    // Resolving a stale or interrupted reservation explicitly marks the original delivery
    // as outcome_unknown and never re-enables silent or manual retries.
    const deliveryKey = `${clinicId}:${existing.originalLogId}`;
    const existingState = this.deliveryStateByKey.get(deliveryKey);
    const nextState: OriginalDeliveryRetryState = existingState ?? {
      clinicId,
      originalLogId: existing.originalLogId,
      inFlightReservationId: null,
      attemptCount: 1,
      terminalOutcome: 'outcome_unknown',
      lastReservationId: reservationId,
      updatedAt: new Date().toISOString(),
    };
    if (nextState.inFlightReservationId === reservationId) {
      nextState.inFlightReservationId = null;
    }
    nextState.terminalOutcome = 'outcome_unknown';
    nextState.lastReservationId = reservationId;
    nextState.updatedAt = new Date().toISOString();
    this.deliveryStateByKey.set(deliveryKey, nextState);

    return existing;
  }

  markInterrupted(reservationId: string): boolean {
    const existing = this.reservationsById.get(reservationId);
    if (!existing) return false;
    existing.status = 'interrupted';

    const deliveryKey = `${existing.clinicId}:${existing.originalLogId}`;
    const state = this.deliveryStateByKey.get(deliveryKey);
    if (state) {
      if (state.inFlightReservationId === reservationId) {
        state.inFlightReservationId = null;
      }
      state.terminalOutcome = 'outcome_unknown';
      state.updatedAt = new Date().toISOString();
      this.deliveryStateByKey.set(deliveryKey, state);
    }

    return true;
  }

  recordAttempt(attempt: InMemoryDeliveryAttempt): void {
    const list = this.attemptsByClinic.get(attempt.clinicId) ?? [];
    list.unshift({
      ...attempt,
      storageType: 'in_memory_temporary',
      isInMemory: true,
    });
    this.attemptsByClinic.set(attempt.clinicId, list);
  }

  getAttempts(clinicId: string): InMemoryDeliveryAttempt[] {
    return (this.attemptsByClinic.get(clinicId) ?? []).map((a) => ({ ...a }));
  }

  clear(): void {
    this.reservationsById.clear();
    this.reservationsByKey.clear();
    this.deliveryStateByKey.clear();
    this.attemptsByClinic.clear();
    this.mockLogsByClinic.clear();
    this.mockLogsByKey.clear();
    this.inFlightDispatches.clear();
  }
}

export const defaultRetryManager = new InMemoryRetryManager();

export async function dispatchAppointmentReminder(
  restClient: FirestoreRestClient,
  adapter: ReminderDeliveryAdapter,
  req: DispatchReminderRequest,
  retryManager: InMemoryRetryManager = defaultRetryManager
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

  // 2. Fetch clinic settings for timezone, lead times, notifications & name
  const clinicDoc = await restClient.getDocument<{
    clinicName?: string;
    timezone?: string;
    reminderLeadTimes?: string[];
    notifications?: { upcomingReminders?: boolean };
  }>(`clinics/${clinicId}`, req.idToken);

  if (!clinicDoc) {
    throw new PortalServiceError(404, 'CLINIC_NOT_FOUND', 'Clinic not found.');
  }
  const clinicName = clinicDoc.data.clinicName ?? 'Clinic';
  if (clinicDoc.data.notifications?.upcomingReminders === false) {
    throw new PortalServiceError(
      400,
      'REMINDER_NOTIFICATIONS_DISABLED',
      'Upcoming appointment reminders are disabled in clinic notification settings.'
    );
  }
  if (
    Array.isArray(clinicDoc.data.reminderLeadTimes) &&
    !clinicDoc.data.reminderLeadTimes.includes(leadTime)
  ) {
    throw new PortalServiceError(
      400,
      'LEAD_TIME_NOT_ENABLED',
      `Reminder lead time "${leadTime}" is not enabled in clinic settings.`
    );
  }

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

  // Verify appointment status is eligible (Scheduled or Overdue only)
  const apptStatus = (apptData.status ?? '').toLowerCase();
  if (['cancelled', 'archived', 'completed', 'missed', 'rescheduled'].includes(apptStatus)) {
    throw new PortalServiceError(
      400,
      'APPOINTMENT_NOT_ELIGIBLE',
      `Cannot dispatch reminder for appointment with status: ${apptData.status}`
    );
  }

  // 4. Fetch patient document to check consent & status (both recordStatus and status)
  const patientDoc = await restClient.getDocument<{
    recordStatus?: string;
    status?: string;
    reminderOptIn?: boolean;
    email?: string;
    phone?: string;
  }>(`clinics/${clinicId}/patients/${patientId}`, req.idToken);

  if (!patientDoc) {
    throw new PortalServiceError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');
  }

  const patientData = patientDoc.data;
  if (isPatientArchived(patientData)) {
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

  // 6. Idempotency Check against server-authoritative in-memory mock logs & read-only Firestore logs
  const logId = `${appointmentId}_${leadTime}_${channel}`;

  const existingMockLog = retryManager.getMockLog(clinicId, logId);
  if (existingMockLog) {
    return {
      success: existingMockLog.success,
      appointmentId,
      patientId,
      leadTime,
      channel,
      delivery: {
        success: existingMockLog.success,
        status: existingMockLog.status as DeliveryResult['status'],
        providerReference: existingMockLog.providerReference,
        deliveredAt: existingMockLog.deliveredAt,
        providerMessage: 'Reminder was already dispatched in this session (idempotent skip).',
      },
      logId,
      alreadyDispatched: true,
      storageType: 'in_memory_temporary',
      isInMemory: true,
    };
  }

  const logDocPath = `clinics/${clinicId}/reminderDeliveryLogs/${logId}`;
  const existingLog = await restClient.getDocument(logDocPath, req.idToken);
  if (existingLog) {
    return {
      success: Boolean(existingLog.data.success ?? true),
      appointmentId,
      patientId,
      leadTime,
      channel,
      delivery: {
        success: Boolean(existingLog.data.success ?? true),
        status: (existingLog.data.status as DeliveryResult['status']) ?? 'simulated',
        providerReference: String(existingLog.data.providerReference ?? 'existing-log'),
        deliveredAt: String(existingLog.data.deliveredAt ?? new Date().toISOString()),
        providerMessage: 'Reminder was already dispatched previously (idempotent skip).',
      },
      logId,
      alreadyDispatched: true,
      storageType: 'firestore_permanent',
      isInMemory: false,
    };
  }

  // 7. Acquire atomic in-memory dispatch lock BEFORE invoking adapter
  // (No Firestore write using clinician token; firestore.rules denies client creates)
  if (!retryManager.acquireDispatchLock(clinicId, logId)) {
    const racedMockLog = retryManager.getMockLog(clinicId, logId);
    if (racedMockLog) {
      return {
        success: racedMockLog.success,
        appointmentId,
        patientId,
        leadTime,
        channel,
        delivery: {
          success: racedMockLog.success,
          status: racedMockLog.status as DeliveryResult['status'],
          providerReference: racedMockLog.providerReference,
          deliveredAt: racedMockLog.deliveredAt,
          providerMessage: 'Reminder was already dispatched concurrently (idempotent skip).',
        },
        logId,
        alreadyDispatched: true,
        storageType: 'in_memory_temporary',
        isInMemory: true,
      };
    }

    return {
      success: true,
      appointmentId,
      patientId,
      leadTime,
      channel,
      delivery: {
        success: true,
        status: 'simulated',
        providerReference: 'dispatch-in-flight',
        deliveredAt: new Date().toISOString(),
        providerMessage: 'Reminder dispatch is currently in progress (idempotent skip).',
      },
      logId,
      alreadyDispatched: true,
      storageType: 'in_memory_temporary',
      isInMemory: true,
    };
  }

  // 8. Invoke mock adapter and record result in server-authoritative in-memory mock logs
  let deliveryResult: DeliveryResult;
  try {
    deliveryResult = await adapter.sendReminder(payload);
  } catch (err) {
    const nowIso = new Date().toISOString();
    retryManager.recordMockLog({
      id: logId,
      clinicId,
      appointmentId,
      patientId,
      leadTime,
      channel,
      status: 'outcome_unknown',
      success: false,
      providerReference: 'dispatch-interrupted',
      deliveredAt: nowIso,
      createdAt: nowIso,
      dispatchedByUid: req.uid,
      failureReasonCode: 'DISPATCH_INTERRUPTED',
      failureMessage: err instanceof Error ? err.message : 'Mock dispatch interrupted; outcome unknown.',
      storageType: 'in_memory_temporary',
      isInMemory: true,
      isHistorical: false,
    });
    throw err;
  }

  const nowIso = new Date().toISOString();
  retryManager.recordMockLog({
    id: logId,
    clinicId,
    appointmentId,
    patientId,
    leadTime,
    channel,
    status: deliveryResult.status,
    success: deliveryResult.success,
    providerReference: deliveryResult.providerReference,
    deliveredAt: deliveryResult.deliveredAt,
    createdAt: nowIso,
    dispatchedByUid: req.uid,
    failureReasonCode: deliveryResult.success ? null : 'SIMULATED_PROVIDER_ERROR',
    failureMessage: deliveryResult.success ? null : (deliveryResult.error ?? 'Mock delivery failed'),
    storageType: 'in_memory_temporary',
    isInMemory: true,
    isHistorical: false,
  });

  return {
    success: deliveryResult.success,
    appointmentId,
    patientId,
    leadTime,
    channel,
    delivery: deliveryResult,
    logId,
    alreadyDispatched: false,
    storageType: 'in_memory_temporary',
    isInMemory: true,
  };
}

function buildRetryEligibilityMetadata(
  log: {
    id: string;
    status?: string;
    success?: boolean;
  },
  state?: OriginalDeliveryRetryState
): {
  retryAttemptCount: number;
  maxRetryAttempts: number;
  canRetry: boolean;
  retryBlockedReason: string | null;
} {
  const retryAttemptCount = state?.attemptCount ?? 0;
  const maxRetryAttempts = MAX_RETRY_ATTEMPTS_PER_DELIVERY;
  const statusLower = String(log.status ?? '').toLowerCase();

  if (log.success === true || statusLower === 'delivered' || statusLower === 'simulated') {
    return {
      retryAttemptCount,
      maxRetryAttempts,
      canRetry: false,
      retryBlockedReason: 'ALREADY_SUCCEEDED',
    };
  }
  if (statusLower === 'outcome_unknown' || state?.terminalOutcome === 'outcome_unknown') {
    return {
      retryAttemptCount,
      maxRetryAttempts,
      canRetry: false,
      retryBlockedReason: 'OUTCOME_UNKNOWN',
    };
  }
  if (state?.terminalOutcome === 'succeeded') {
    return {
      retryAttemptCount,
      maxRetryAttempts,
      canRetry: false,
      retryBlockedReason: 'ALREADY_SUCCEEDED',
    };
  }
  if (state?.inFlightReservationId) {
    return {
      retryAttemptCount,
      maxRetryAttempts,
      canRetry: false,
      retryBlockedReason: 'RETRY_IN_PROGRESS',
    };
  }
  if (state?.terminalOutcome === 'exhausted' || retryAttemptCount >= maxRetryAttempts) {
    return {
      retryAttemptCount,
      maxRetryAttempts,
      canRetry: false,
      retryBlockedReason: 'MAX_RETRY_ATTEMPTS_REACHED',
    };
  }
  if (statusLower !== 'failed') {
    return {
      retryAttemptCount,
      maxRetryAttempts,
      canRetry: false,
      retryBlockedReason: 'NOT_ELIGIBLE',
    };
  }

  return {
    retryAttemptCount,
    maxRetryAttempts,
    canRetry: true,
    retryBlockedReason: null,
  };
}

export async function listClinicReminderLogs(
  restClient: FirestoreRestClient,
  options: {
    clinicId: string;
    uid: string;
    idToken: string;
    status?: string;
    channel?: string;
    limit?: number;
  },
  retryManager: InMemoryRetryManager = defaultRetryManager
): Promise<{
  logs: Array<Record<string, unknown>>;
  attempts: Array<Record<string, unknown>>;
  reservations: Array<Record<string, unknown>>;
  policy: {
    maxRetryAttempts: number;
    mode: 'mock_in_memory';
    staleTimeoutMs: number;
  };
}> {
  const clinicId = assertValidId(options.clinicId, 'INVALID_CLINIC_ID', 'clinic ID');

  const memberDoc = await restClient.getDocument<{ status?: string }>(
    `clinics/${clinicId}/members/${options.uid}`,
    options.idToken
  );
  if (!memberDoc || memberDoc.data.status !== 'active') {
    throw new PortalServiceError(
      403,
      'FORBIDDEN_CLINIC_MEMBER',
      'Active clinic membership is required to view reminder delivery history.'
    );
  }

  const limit = Math.min(Math.max(1, options.limit ?? 50), 100);

  const logsDocs = await restClient
    .runQuery({
      parentPath: `clinics/${clinicId}`,
      collectionId: 'reminderDeliveryLogs',
      filters: [],
      limit,
      idToken: options.idToken,
    })
    .catch(() => [] as Array<{ id: string; data: Record<string, unknown> }>);

  const sanitizeHistoricalLog = (doc: { id: string; data: Record<string, unknown> }) => {
    const data = doc.data ?? {};
    const status = String(data.status ?? 'failed');
    const success = Boolean(data.success);
    const state = retryManager.getDeliveryState(clinicId, doc.id);
    const retryMeta = buildRetryEligibilityMetadata({ id: doc.id, status, success }, state);
    const rawRef = data.providerReference ? String(data.providerReference) : undefined;
    return {
      id: doc.id,
      clinicId: data.clinicId,
      appointmentId: data.appointmentId,
      patientId: data.patientId,
      leadTime: data.leadTime ?? '24h',
      channel: data.channel ?? 'email',
      status,
      success,
      providerReference: rawRef
        ? rawRef.length > 30
          ? `${rawRef.slice(0, 30)}...`
          : rawRef
        : undefined,
      deliveredAt: data.deliveredAt,
      createdAt: data.createdAt,
      dispatchedByUid: data.dispatchedByUid,
      storageType: 'firestore_permanent',
      isHistorical: true,
      isInMemory: false,
      ...retryMeta,
    };
  };

  const sanitizeMockLog = (log: InMemoryMockLog) => {
    const state = retryManager.getDeliveryState(clinicId, log.id);
    const retryMeta = buildRetryEligibilityMetadata(log, state);
    return {
      ...log,
      storageType: 'in_memory_temporary',
      isHistorical: false,
      isInMemory: true,
      ...retryMeta,
    };
  };

  const historicalLogs = logsDocs.map(sanitizeHistoricalLog);
  const inMemoryMockLogs = retryManager.getMockLogs(clinicId).map(sanitizeMockLog);

  const seenIds = new Set(inMemoryMockLogs.map((l) => l.id));
  let logs: Array<Record<string, unknown>> = [
    ...inMemoryMockLogs,
    ...historicalLogs.filter((l) => !seenIds.has(l.id)),
  ].sort((a, b) => {
    const timeA = a.createdAt ? new Date(String(a.createdAt)).getTime() : 0;
    const timeB = b.createdAt ? new Date(String(b.createdAt)).getTime() : 0;
    return (Number.isNaN(timeB) ? 0 : timeB) - (Number.isNaN(timeA) ? 0 : timeA);
  });

  let attempts: Array<Record<string, unknown>> = retryManager.getAttempts(clinicId);

  if (options.status && options.status !== 'all') {
    const st = options.status.toLowerCase();
    logs = logs.filter((l) => String(l.status).toLowerCase() === st);
    attempts = attempts.filter((a) => String(a.status).toLowerCase() === st);
  }
  if (options.channel && options.channel !== 'all') {
    const ch = options.channel.toLowerCase();
    logs = logs.filter((l) => String(l.channel).toLowerCase() === ch);
    attempts = attempts.filter((a) => String(a.channel).toLowerCase() === ch);
  }

  const reservations: Array<Record<string, unknown>> = retryManager.getReservations(clinicId);

  return {
    logs,
    attempts,
    reservations,
    policy: {
      maxRetryAttempts: MAX_RETRY_ATTEMPTS_PER_DELIVERY,
      mode: 'mock_in_memory',
      staleTimeoutMs: RESERVATION_STALE_TIMEOUT_MS,
    },
  };
}

export interface RetryReminderRequest {
  clinicId: string;
  originalLogId: string;
  retryRequestId?: string;
  uid: string;
  idToken: string;
}

export async function retryReminderDelivery(
  restClient: FirestoreRestClient,
  adapter: ReminderDeliveryAdapter,
  req: RetryReminderRequest,
  retryManager: InMemoryRetryManager = defaultRetryManager
): Promise<any> {
  const clinicId = assertValidId(req.clinicId, 'INVALID_CLINIC_ID', 'clinic ID');
  const originalLogId = assertValidId(req.originalLogId, 'INVALID_LOG_ID', 'reminder log ID');
  const retryRequestId =
    req.retryRequestId && req.retryRequestId.trim()
      ? assertValidId(req.retryRequestId.trim(), 'INVALID_RETRY_REQUEST_ID', 'retry request ID')
      : crypto.randomUUID();

  const memberDoc = await restClient.getDocument<{ status?: string }>(
    `clinics/${clinicId}/members/${req.uid}`,
    req.idToken
  );
  if (!memberDoc || memberDoc.data.status !== 'active') {
    throw new PortalServiceError(
      403,
      'FORBIDDEN_CLINIC_MEMBER',
      'Active clinic membership is required to retry reminder deliveries.'
    );
  }

  // Look up original log in server-authoritative in-memory mock logs first,
  // then fall back to read-only historical Firestore reminderDeliveryLogs.
  const inMemoryLog = retryManager.getMockLog(clinicId, originalLogId);
  let logData: {
    clinicId?: string;
    appointmentId?: string;
    patientId?: string;
    channel?: string;
    status?: string;
    success?: boolean;
    leadTime?: string;
  } | null = inMemoryLog ?? null;

  if (!logData) {
    const logDoc = await restClient.getDocument<{
      clinicId?: string;
      appointmentId?: string;
      patientId?: string;
      channel?: string;
      status?: string;
      success?: boolean;
      leadTime?: string;
    }>(`clinics/${clinicId}/reminderDeliveryLogs/${originalLogId}`, req.idToken);
    if (logDoc) {
      logData = logDoc.data;
    }
  }

  if (!logData) {
    throw new PortalServiceError(404, 'LOG_NOT_FOUND', 'Original reminder delivery log not found.');
  }

  if (logData.clinicId !== clinicId) {
    throw new PortalServiceError(403, 'CROSS_CLINIC_FORBIDDEN', 'Access denied to reminder log across clinics.');
  }

  if (logData.status === 'outcome_unknown') {
    return {
      httpStatus: 409,
      success: false,
      status: 'outcome_unknown',
      code: 'RETRY_BLOCKED_OUTCOME_UNKNOWN',
      error: 'Original delivery outcome is uncertain (outcome_unknown) and cannot be retried.',
      message: 'Original delivery outcome is uncertain (outcome_unknown) and cannot be retried.',
      originalLogId,
      retryRequestId,
      isInterrupted: true,
    };
  }

  if (logData.success === true || logData.status === 'delivered' || logData.status === 'simulated') {
    throw new PortalServiceError(
      400,
      'REMINDER_ALREADY_SUCCESSFUL',
      'Successful or simulated reminders cannot be retried.'
    );
  }

  const appointmentId = logData.appointmentId;
  const patientId = logData.patientId;
  const channel = (logData.channel ?? 'email') as ReminderPayload['channel'];
  const leadTime = logData.leadTime ?? '24h';

  if (!appointmentId || !patientId) {
    throw new PortalServiceError(
      400,
      'INVALID_LOG_DATA',
      'Original delivery log is missing appointment or patient reference.'
    );
  }

  // Deterministic reservation identity derived from clinicId and retryRequestId
  const reservationHash = crypto
    .createHash('sha256')
    .update(`${clinicId}:${retryRequestId}`)
    .digest('hex')
    .slice(0, 32);
  const reservationId = `res_${reservationHash}`;

  // 1. Check exact retryRequestId idempotency cache first
  const existingRes = retryManager.getReservation(clinicId, retryRequestId);
  if (existingRes) {
    if (existingRes.originalLogId !== originalLogId) {
      throw new PortalServiceError(
        400,
        'RETRY_REQUEST_ID_MISMATCH',
        'This retryRequestId is already associated with a different original delivery log.'
      );
    }

    if (existingRes.status === 'completed') {
      return {
        success: Boolean(existingRes.success),
        status: existingRes.attemptStatus ?? (existingRes.success ? 'simulated' : 'failed'),
        attemptId: existingRes.attemptId,
        reservationId: existingRes.reservationId,
        originalLogId,
        appointmentId,
        patientId,
        alreadyRetried: true,
        delivery: {
          success: Boolean(existingRes.success),
          status: (existingRes.attemptStatus as DeliveryResult['status']) ?? (existingRes.success ? 'simulated' : 'failed'),
          providerReference: String(existingRes.providerReference ?? 'existing-retry'),
          deliveredAt: String(existingRes.completedAt ?? new Date().toISOString()),
          providerMessage: 'Retry request was already processed previously (idempotent skip).',
        },
      };
    }

    if (existingRes.status === 'processing') {
      const createdAtMs = new Date(existingRes.createdAt).getTime();
      const ageMs = Date.now() - createdAtMs;
      if (ageMs > RESERVATION_STALE_TIMEOUT_MS) {
        retryManager.markInterrupted(existingRes.reservationId);
        return {
          success: false,
          status: 'outcome_unknown',
          code: 'RESERVATION_INTERRUPTED',
          message:
            'Previous retry attempt timed out or was interrupted. Delivery outcome is uncertain and further retries for this delivery are permanently blocked.',
          reservationId: existingRes.reservationId,
          retryRequestId,
          isInterrupted: true,
        };
      }
      return {
        success: false,
        status: 'processing',
        code: 'RETRY_IN_PROGRESS',
        message: 'A retry with this request ID is currently in progress. Please wait for it to complete.',
        reservationId: existingRes.reservationId,
        retryRequestId,
      };
    }

    // Interrupted or stale
    return {
      success: false,
      status: 'outcome_unknown',
      code: 'RESERVATION_INTERRUPTED',
      message:
        'Previous retry attempt was interrupted. Delivery outcome is uncertain and further retries for this delivery are permanently blocked.',
      reservationId: existingRes.reservationId,
      retryRequestId,
      isInterrupted: true,
    };
  }

  // 2. Enforce per-original-delivery policy BEFORE fetching live consent/appointment details
  const deliveryState = retryManager.getDeliveryState(clinicId, originalLogId);
  if (deliveryState) {
    if (deliveryState.inFlightReservationId !== null) {
      const inFlightRes = retryManager.getReservationById(clinicId, deliveryState.inFlightReservationId);
      if (inFlightRes && inFlightRes.status === 'processing') {
        const ageMs = Date.now() - new Date(inFlightRes.createdAt).getTime();
        if (ageMs > RESERVATION_STALE_TIMEOUT_MS) {
          retryManager.markInterrupted(inFlightRes.reservationId);
          return {
            httpStatus: 409,
            success: false,
            status: 'outcome_unknown',
            code: 'RETRY_BLOCKED_OUTCOME_UNKNOWN',
            error:
              'A prior retry attempt timed out (outcome_unknown). Further retries for this original delivery are permanently blocked.',
            message:
              'A prior retry attempt timed out (outcome_unknown). Further retries for this original delivery are permanently blocked.',
            reservationId: inFlightRes.reservationId,
            originalLogId,
            retryRequestId,
            isInterrupted: true,
          };
        }
      }
      return {
        httpStatus: 409,
        success: false,
        status: 'processing',
        code: 'CONCURRENT_RETRY_BLOCKED',
        error: 'A retry operation for this original delivery is already in progress.',
        message: 'A retry operation for this original delivery is already in progress.',
        reservationId: deliveryState.inFlightReservationId,
        originalLogId,
        retryRequestId,
      };
    }

    if (deliveryState.terminalOutcome === 'succeeded') {
      throw new PortalServiceError(
        409,
        'RETRY_ALREADY_SUCCEEDED',
        'This reminder delivery has already succeeded on a previous retry and cannot be retried again.'
      );
    }

    if (deliveryState.terminalOutcome === 'outcome_unknown') {
      return {
        httpStatus: 409,
        success: false,
        status: 'outcome_unknown',
        code: 'RETRY_BLOCKED_OUTCOME_UNKNOWN',
        error:
          'A previous retry attempt had an uncertain outcome (outcome_unknown). Further retries for this delivery are permanently blocked.',
        message:
          'A previous retry attempt had an uncertain outcome (outcome_unknown). Further retries for this delivery are permanently blocked.',
        originalLogId,
        retryRequestId,
        isInterrupted: true,
      };
    }

    if (
      deliveryState.terminalOutcome === 'exhausted' ||
      deliveryState.attemptCount >= MAX_RETRY_ATTEMPTS_PER_DELIVERY
    ) {
      throw new PortalServiceError(
        409,
        'MAX_RETRY_ATTEMPTS_REACHED',
        `Maximum retry policy (${MAX_RETRY_ATTEMPTS_PER_DELIVERY} retry attempts per original delivery) has been reached.`
      );
    }
  }

  // 3. Live verification of patient consent and appointment eligibility immediately before reservation
  const clinicDoc = await restClient.getDocument<{
    clinicName?: string;
    timezone?: string;
  }>(`clinics/${clinicId}`, req.idToken);
  const clinicName = clinicDoc?.data?.clinicName ?? 'Clinic';

  const patientDoc = await restClient.getDocument<{
    recordStatus?: string;
    status?: string;
    reminderOptIn?: boolean;
  }>(`clinics/${clinicId}/patients/${patientId}`, req.idToken);

  if (!patientDoc) {
    throw new PortalServiceError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');
  }
  const patientData = patientDoc.data;
  if (isPatientArchived(patientData)) {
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

  const apptDoc = await restClient.getDocument<{
    date?: string;
    time?: string;
    type?: string;
    doctorName?: string;
    status?: string;
  }>(`clinics/${clinicId}/appointments/${appointmentId}`, req.idToken);

  if (!apptDoc) {
    throw new PortalServiceError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found.');
  }
  const apptData = apptDoc.data;
  const apptStatus = (apptData.status ?? '').toLowerCase();
  if (['cancelled', 'archived', 'completed', 'missed', 'rescheduled'].includes(apptStatus)) {
    throw new PortalServiceError(
      400,
      'APPOINTMENT_NOT_ELIGIBLE',
      `Cannot retry reminder for appointment with status: ${apptData.status}`
    );
  }

  // 4. ATOMIC IN-MEMORY RESERVATION BEFORE ADAPTER EXECUTION
  // Enforces both `${clinicId}:${retryRequestId}` and `${clinicId}:${originalLogId}` locks
  const reservationRecord: InflightReservation = {
    reservationId,
    clinicId,
    originalLogId,
    retryRequestId,
    status: 'processing',
    reservedByUid: req.uid,
    createdAt: new Date().toISOString(),
  };

  const acquireResult = retryManager.acquireReservation(reservationRecord);
  if (!acquireResult.acquired) {
    if (acquireResult.reason === 'ALREADY_SUCCEEDED') {
      throw new PortalServiceError(
        409,
        'RETRY_ALREADY_SUCCEEDED',
        'This reminder delivery has already succeeded on a previous retry and cannot be retried again.'
      );
    }
    if (acquireResult.reason === 'OUTCOME_UNKNOWN') {
      return {
        httpStatus: 409,
        success: false,
        status: 'outcome_unknown',
        code: 'RETRY_BLOCKED_OUTCOME_UNKNOWN',
        error:
          'A previous retry attempt had an uncertain outcome (outcome_unknown). Further retries for this delivery are permanently blocked.',
        message:
          'A previous retry attempt had an uncertain outcome (outcome_unknown). Further retries for this delivery are permanently blocked.',
        originalLogId,
        retryRequestId,
        isInterrupted: true,
      };
    }
    if (acquireResult.reason === 'MAX_ATTEMPTS_REACHED') {
      throw new PortalServiceError(
        409,
        'MAX_RETRY_ATTEMPTS_REACHED',
        `Maximum retry policy (${MAX_RETRY_ATTEMPTS_PER_DELIVERY} retry attempts per original delivery) has been reached.`
      );
    }
    return {
      httpStatus: 409,
      success: false,
      status: 'processing',
      code: 'CONCURRENT_RETRY_BLOCKED',
      error: 'Concurrent retry reservation detected. Another request reserved this retry operation.',
      message: 'Concurrent retry reservation detected. Another request reserved this retry operation.',
      reservationId: acquireResult.existing?.reservationId ?? reservationId,
      originalLogId,
      retryRequestId,
    };
  }

  const attemptNumber = acquireResult.attemptNumber ?? 2;

  // 5. ONLY THE THREAD THAT WON THE ATOMIC RESERVATION INVOKES THE ADAPTER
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

  let deliveryResult: DeliveryResult;
  try {
    deliveryResult = await adapter.sendReminder(payload);
  } catch (err) {
    retryManager.markInterrupted(reservationId);
    const uncertainAttemptId = `${originalLogId}_attempt_${reservationHash.slice(0, 16)}`;
    retryManager.recordAttempt({
      id: uncertainAttemptId,
      clinicId,
      originalLogId,
      appointmentId,
      patientId,
      leadTime,
      channel,
      attemptNumber,
      status: 'outcome_unknown',
      success: false,
      failureReasonCode: 'RESERVATION_INTERRUPTED',
      failureMessage:
        err instanceof Error ? err.message : 'Retry execution interrupted; delivery outcome unknown.',
      initiatedByUid: req.uid,
      retryRequestId,
      createdAt: reservationRecord.createdAt,
      completedAt: new Date().toISOString(),
      storageType: 'in_memory_temporary',
      isInMemory: true,
    });
    return {
      success: false,
      status: 'outcome_unknown',
      code: 'RESERVATION_INTERRUPTED',
      message:
        'Retry attempt was interrupted before completion. Delivery outcome is unknown and further retries are permanently blocked.',
      reservationId,
      retryRequestId,
      attemptId: uncertainAttemptId,
      attemptNumber,
      isInterrupted: true,
    };
  }

  const attemptId = `${originalLogId}_attempt_${reservationHash.slice(0, 16)}`;

  const attemptRecord: InMemoryDeliveryAttempt = {
    id: attemptId,
    clinicId,
    originalLogId,
    appointmentId,
    patientId,
    leadTime,
    channel,
    attemptNumber,
    status: deliveryResult.status,
    success: deliveryResult.success,
    failureReasonCode: deliveryResult.success ? null : 'SIMULATED_PROVIDER_ERROR',
    failureMessage: deliveryResult.success ? null : (deliveryResult.error ?? 'Retry delivery failed'),
    providerReference: deliveryResult.providerReference,
    initiatedByUid: req.uid,
    retryRequestId,
    createdAt: reservationRecord.createdAt,
    completedAt: deliveryResult.deliveredAt,
    storageType: 'in_memory_temporary',
    isInMemory: true,
  };

  retryManager.recordAttempt(attemptRecord);
  retryManager.completeReservation(reservationId, {
    status: 'completed',
    success: deliveryResult.success,
    attemptStatus: deliveryResult.status,
    attemptId,
    providerReference: deliveryResult.providerReference,
    completedAt: deliveryResult.deliveredAt,
  });

  const retryCountUsed = acquireResult.deliveryState?.attemptCount ?? 1;

  return {
    success: deliveryResult.success,
    attemptId,
    attemptNumber,
    remainingRetries: Math.max(0, MAX_RETRY_ATTEMPTS_PER_DELIVERY - retryCountUsed),
    maxRetryAttempts: MAX_RETRY_ATTEMPTS_PER_DELIVERY,
    reservationId,
    originalLogId,
    appointmentId,
    patientId,
    status: deliveryResult.status,
    alreadyRetried: false,
    delivery: deliveryResult,
  };
}

export async function resolveStaleReservation(
  restClient: FirestoreRestClient,
  options: {
    clinicId: string;
    reservationId: string;
    uid: string;
    idToken: string;
    resolution?: 'stale' | 'interrupted';
  },
  retryManager: InMemoryRetryManager = defaultRetryManager
): Promise<{
  success: boolean;
  reservationId: string;
  status: string;
  resolvedByUid?: string;
  resolvedAt?: string;
}> {
  const clinicId = assertValidId(options.clinicId, 'INVALID_CLINIC_ID', 'clinic ID');
  const reservationId = assertValidId(options.reservationId, 'INVALID_RESERVATION_ID', 'reservation ID');

  const memberDoc = await restClient.getDocument<{ status?: string }>(
    `clinics/${clinicId}/members/${options.uid}`,
    options.idToken
  );
  if (!memberDoc || memberDoc.data.status !== 'active') {
    throw new PortalServiceError(
      403,
      'FORBIDDEN_CLINIC_MEMBER',
      'Active clinic membership is required to resolve reservations.'
    );
  }

  if (options.resolution !== 'stale' && options.resolution !== 'interrupted') {
    throw new PortalServiceError(
      400,
      'INVALID_RESOLUTION',
      'Resolution must be either "stale" or "interrupted".'
    );
  }
  const resolved = retryManager.resolveReservation(
    clinicId,
    reservationId,
    options.resolution,
    options.uid
  );

  return {
    success: true,
    reservationId,
    status: resolved.status,
    resolvedByUid: resolved.resolvedByUid,
    resolvedAt: resolved.resolvedAt,
  };
}
