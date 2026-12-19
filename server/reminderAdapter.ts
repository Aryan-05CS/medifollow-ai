import crypto from 'node:crypto';

export interface ReminderPayload {
  clinicId: string;
  clinicName: string;
  patientId: string;
  appointmentId: string;
  appointmentDate: string; // YYYY-MM-DD
  appointmentTime: string; // HH:MM
  appointmentType: string;
  doctorName?: string;
  channel: 'email' | 'sms' | 'push' | 'whatsapp';
  destinationMasked?: string; // e.g. '***@example.com' or '***-***-1234'
}

export type DeliveryStatus = 'delivered' | 'failed' | 'simulated' | 'outcome_unknown';

export interface DeliveryResult {
  success: boolean;
  status: DeliveryStatus;
  providerReference: string;
  deliveredAt: string; // ISO string
  providerMessage?: string;
  error?: string;
}

export interface ReminderDeliveryAdapter {
  sendReminder(payload: ReminderPayload): Promise<DeliveryResult>;
}

export interface MockReminderAdapterOptions {
  simulateFailure?: boolean;
  failureRate?: number; // 0.0 to 1.0
  onSend?: (payload: ReminderPayload) => void;
}

export class MockReminderAdapter implements ReminderDeliveryAdapter {
  private simulateFailure: boolean;
  private failureRate: number;
  private onSend?: (payload: ReminderPayload) => void;

  constructor(options: MockReminderAdapterOptions = {}) {
    this.simulateFailure = options.simulateFailure ?? false;
    this.failureRate = options.failureRate ?? 0;
    this.onSend = options.onSend;
  }

  async sendReminder(payload: ReminderPayload): Promise<DeliveryResult> {
    if (!payload || !payload.clinicId || !payload.patientId || !payload.appointmentId) {
      return {
        success: false,
        status: 'failed',
        providerReference: '',
        deliveredAt: new Date().toISOString(),
        error: 'Missing required payload identifiers.',
      };
    }

    if (this.onSend) {
      try {
        this.onSend(payload);
      } catch {
        // ignore callback errors
      }
    }

    const isFailed =
      this.simulateFailure ||
      (this.failureRate > 0 && Math.random() < this.failureRate);

    const providerRef = `mock-prov-${crypto.randomBytes(8).toString('hex')}`;
    const nowIso = new Date().toISOString();

    if (isFailed) {
      return {
        success: false,
        status: 'failed',
        providerReference: providerRef,
        deliveredAt: nowIso,
        error: 'Mock reminder delivery failed due to simulated provider error.',
      };
    }

    return {
      success: true,
      status: 'simulated',
      providerReference: providerRef,
      deliveredAt: nowIso,
      providerMessage: `Successfully delivered mock ${payload.channel} reminder for appointment on ${payload.appointmentDate} at ${payload.appointmentTime}.`,
    };
  }
}
