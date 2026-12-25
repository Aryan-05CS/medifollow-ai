export interface ReminderApiErrorPayload {
  code?: string;
  error?: string;
  message?: string;
}

const SAFE_REMINDER_ERROR_MESSAGES: Record<string, string> = {
  CONCURRENT_RETRY_BLOCKED:
    'A retry for this delivery is already in progress. Please wait for it to complete and refresh delivery history.',
  RETRY_IN_PROGRESS:
    'This retry request is currently in progress. Please wait for it to complete before taking further action.',
  MAX_RETRY_ATTEMPTS_REACHED:
    'Maximum retry attempts reached for this original delivery. No further retries are permitted.',
  RETRY_ALREADY_SUCCEEDED:
    'This mock delivery has already recorded a simulated success and cannot be retried again.',
  REMINDER_ALREADY_SUCCESSFUL:
    'Successful or simulated reminders cannot be retried.',
  RETRY_BLOCKED_OUTCOME_UNKNOWN:
    'Delivery outcome is uncertain (outcome_unknown). Further retries are permanently blocked to avoid duplicate reminders—review the delivery record manually.',
  RESERVATION_INTERRUPTED:
    'The retry attempt was interrupted before completion and its outcome is unknown (outcome_unknown). Further retries are permanently blocked.',
  DISPATCH_INTERRUPTED:
    'The mock dispatch was interrupted before completion and its outcome is unknown. Review delivery history rather than retrying.',
  INVALID_RESOLUTION:
    'Invalid reservation resolution selected. Choose either "Stale" or "Interrupted".',
  RESERVATION_ALREADY_COMPLETED:
    'This reservation has already completed and cannot be marked stale or interrupted.',
  RESERVATION_ALREADY_RESOLVED:
    'This reservation has already been resolved and cannot be modified again.',
  RESERVATION_NOT_FOUND:
    'This in-memory reservation could not be found. It may have cleared after a server restart—refresh delivery history.',
  UNAUTHENTICATED:
    'Your session has expired or is invalid. Please sign in again to continue.',
  EMAIL_NOT_VERIFIED:
    'A verified email address is required before accessing reminder delivery controls.',
  CLINIC_MEMBERSHIP_REQUIRED:
    'Active clinic membership is required to access or manage reminders for this clinic.',
  FORBIDDEN_CLINIC_MEMBER:
    'Active clinic membership is required to access or manage reminders for this clinic.',
  FORBIDDEN_CLINIC_OWNER:
    'Only the clinic owner can resolve stale or interrupted reminder reservations.',
  CROSS_CLINIC_FORBIDDEN:
    'Access denied: this reminder record belongs to a different clinic.',
  PATIENT_ARCHIVED:
    'This patient record is archived or inactive and is excluded from reminder simulations.',
  PATIENT_CONSENT_REQUIRED:
    'This patient has not recorded explicit reminder opt-in consent.',
  APPOINTMENT_NOT_ELIGIBLE:
    'This appointment status is not eligible for reminder simulation.',
  REMINDER_NOTIFICATIONS_DISABLED:
    'Upcoming appointment reminders are disabled in clinic notification settings.',
  LEAD_TIME_NOT_ENABLED:
    'The selected reminder lead time is not enabled in clinic notification settings.',
  OUTSIDE_LEAD_TIME_WINDOW:
    'This appointment date does not match the active clinic reminder lead-time window (due today, 24h, or 48h in the clinic timezone).',
  UNSUPPORTED_CHANNEL:
    'The requested reminder channel is not supported in this prototype (only email and SMS mock channels are supported).',
  INVALID_CHANNEL:
    'The requested reminder channel is invalid.',
  INVALID_LEAD_TIME:
    'The requested reminder lead-time window is invalid.',
  CHANNEL_MISMATCH:
    'The selected mock reminder channel conflicts with the patient’s preferred communication channel.',
  MISSING_CONTACT_DESTINATION:
    'The patient record does not have a valid contact destination on file for the selected mock channel.',
  RETRY_CAPACITY_EXCEEDED:
    'In-memory retry protection capacity is full while preserving active locks and uncertain deliveries. Resolve pending reservations or retry after server maintenance.',
  HISTORICAL_LOGS_UNAVAILABLE:
    'Historical Firestore reminder delivery logs could not be loaded. Temporary in-memory records are still displayed.',
  INVALID_CURSOR:
    'Invalid pagination cursor provided when loading reminder history.',
  RATE_LIMIT_EXCEEDED:
    'Too many reminder requests in a short window. Please wait a moment and try again.',
  PAYLOAD_TOO_LARGE:
    'The reminder request payload exceeded the allowed size.',
  INTERNAL_ERROR:
    'A server error occurred while processing the reminder request. Refresh delivery history to verify the current state.',
};

function sanitizeRawErrorSummary(raw: string): string {
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? '';
  if (!firstLine) {
    return 'Unable to complete the reminder request. Please refresh and check delivery history.';
  }
  const lower = firstLine.toLowerCase();
  if (
    lower.includes('bearer ') ||
    lower.includes('http://') ||
    lower.includes('https://') ||
    lower.includes('firestore.googleapis.com') ||
    lower.includes('firebase') ||
    lower.includes('stack') ||
    lower.includes('at ') ||
    firstLine.length > 220
  ) {
    return 'Unable to complete the reminder request. Please refresh delivery history to verify the current state.';
  }
  return firstLine;
}

export function formatReminderApiError(options: {
  status?: number;
  code?: string;
  error?: string;
  message?: string;
  fallback?: string;
}): string {
  const normalizedCode = typeof options.code === 'string' ? options.code.trim().toUpperCase() : '';
  if (normalizedCode && SAFE_REMINDER_ERROR_MESSAGES[normalizedCode]) {
    return SAFE_REMINDER_ERROR_MESSAGES[normalizedCode];
  }

  if (options.status === 401) {
    return SAFE_REMINDER_ERROR_MESSAGES.UNAUTHENTICATED;
  }
  if (options.status === 403) {
    return SAFE_REMINDER_ERROR_MESSAGES.CLINIC_MEMBERSHIP_REQUIRED;
  }
  if (options.status === 429) {
    return SAFE_REMINDER_ERROR_MESSAGES.RATE_LIMIT_EXCEEDED;
  }
  if (typeof options.status === 'number' && options.status >= 500) {
    return SAFE_REMINDER_ERROR_MESSAGES.INTERNAL_ERROR;
  }

  const candidate = options.error || options.message || options.fallback;
  if (candidate) {
    return sanitizeRawErrorSummary(candidate);
  }
  return 'Unable to complete the reminder request. Please refresh delivery history.';
}

export function formatReminderCaughtError(
  err: unknown,
  fallback = 'Unable to complete the reminder request. Please refresh delivery history.'
): string {
  if (err && typeof err === 'object') {
    const record = err as { code?: unknown; status?: unknown; message?: unknown };
    const code = typeof record.code === 'string' ? record.code : undefined;
    const status = typeof record.status === 'number' ? record.status : undefined;
    const msg = typeof record.message === 'string' ? record.message : '';

    if (code && SAFE_REMINDER_ERROR_MESSAGES[code.trim().toUpperCase()]) {
      return SAFE_REMINDER_ERROR_MESSAGES[code.trim().toUpperCase()];
    }

    const lower = msg.toLowerCase();
    if (
      lower.includes('signed in') ||
      lower.includes('id-token-expired') ||
      lower.includes('user-token-expired') ||
      lower.includes('invalid session') ||
      lower.includes('session expired') ||
      lower.includes('auth/')
    ) {
      return SAFE_REMINDER_ERROR_MESSAGES.UNAUTHENTICATED;
    }

    if (
      lower.includes('failed to fetch') ||
      lower.includes('networkerror') ||
      lower.includes('network request failed') ||
      lower.includes('load failed') ||
      lower.includes('err_network') ||
      lower.includes('econnrefused') ||
      lower.includes('fetch failed')
    ) {
      return 'Network connection error while reaching the reminder service. Refresh delivery history to verify whether the action completed.';
    }

    if (status || code) {
      return formatReminderApiError({ status, code, message: msg, fallback });
    }
    if (msg) {
      return sanitizeRawErrorSummary(msg);
    }
  }

  return fallback;
}
