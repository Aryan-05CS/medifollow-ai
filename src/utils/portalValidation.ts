import type { CheckInSubmission } from '../types';

export const MAX_CONCERNS_LENGTH = 1000;
export const MAX_ADDITIONAL_NOTES_LENGTH = 500;

export const ALLOWED_PORTAL_FEELINGS: ReadonlyArray<CheckInSubmission['feeling']> = [
  'Feeling well',
  'Minor concerns',
  'Needs staff check-in',
];

export const ALLOWED_PORTAL_TASK_STATUSES: ReadonlyArray<
  CheckInSubmission['completedCareTasks']
> = ['Yes, all tasks', 'Partially completed', 'Not yet'];

export const ALLOWED_PORTAL_CONTACT_METHODS: ReadonlyArray<
  Exclude<CheckInSubmission['preferredContactMethod'], 'No Contact Needed'>
> = ['Phone Call', 'Clinic Portal Message'];

export interface PortalFormDraft {
  feeling: CheckInSubmission['feeling'] | '';
  concernsForDoctor: string;
  completedCareTasks: CheckInSubmission['completedCareTasks'] | '';
  contactRequested: boolean | null;
  preferredContactMethod: CheckInSubmission['preferredContactMethod'];
  additionalNotes: string;
}

export interface ValidatedPortalSubmissionPayload {
  feeling: CheckInSubmission['feeling'];
  concernsForDoctor: string;
  completedCareTasks: CheckInSubmission['completedCareTasks'];
  contactRequested: boolean;
  preferredContactMethod: CheckInSubmission['preferredContactMethod'];
  additionalNotes: string;
}

export interface PortalValidationResult {
  valid: boolean;
  fieldErrors: Partial<
    Record<
      | 'feeling'
      | 'concernsForDoctor'
      | 'completedCareTasks'
      | 'contactRequested'
      | 'preferredContactMethod'
      | 'additionalNotes',
      string
    >
  >;
  summaryError: string;
  payload?: ValidatedPortalSubmissionPayload;
}

export function validatePortalQuestionnaire(draft: PortalFormDraft): PortalValidationResult {
  const fieldErrors: PortalValidationResult['fieldErrors'] = {};

  if (
    !draft.feeling ||
    !ALLOWED_PORTAL_FEELINGS.includes(draft.feeling as CheckInSubmission['feeling'])
  ) {
    fieldErrors.feeling = 'Please select how you have been feeling since your last visit.';
  }

  if (
    !draft.completedCareTasks ||
    !ALLOWED_PORTAL_TASK_STATUSES.includes(
      draft.completedCareTasks as CheckInSubmission['completedCareTasks']
    )
  ) {
    fieldErrors.completedCareTasks =
      'Please select your monitoring task completion status.';
  }

  if (typeof draft.contactRequested !== 'boolean') {
    fieldErrors.contactRequested =
      'Please let us know whether you would like someone from the clinic to contact you.';
  } else if (
    draft.contactRequested &&
    !ALLOWED_PORTAL_CONTACT_METHODS.includes(
      draft.preferredContactMethod as Exclude<
        CheckInSubmission['preferredContactMethod'],
        'No Contact Needed'
      >
    )
  ) {
    fieldErrors.preferredContactMethod =
      'Please choose Phone Call or Clinic Portal Message.';
  }

  const concernsTrimmed = draft.concernsForDoctor.trim();
  if (concernsTrimmed.length > MAX_CONCERNS_LENGTH) {
    fieldErrors.concernsForDoctor = `Please keep your concerns under ${MAX_CONCERNS_LENGTH} characters.`;
  }

  const notesTrimmed = draft.additionalNotes.trim();
  if (notesTrimmed.length > MAX_ADDITIONAL_NOTES_LENGTH) {
    fieldErrors.additionalNotes = `Please keep additional notes under ${MAX_ADDITIONAL_NOTES_LENGTH} characters.`;
  }

  const errorMessages = Object.values(fieldErrors).filter(Boolean);
  if (errorMessages.length > 0) {
    return {
      valid: false,
      fieldErrors,
      summaryError: errorMessages[0] ?? 'Please review the highlighted questions below.',
    };
  }

  const contactRequested = draft.contactRequested as boolean;
  const preferredContactMethod: CheckInSubmission['preferredContactMethod'] = contactRequested
    ? (draft.preferredContactMethod as Exclude<
        CheckInSubmission['preferredContactMethod'],
        'No Contact Needed'
      >)
    : 'No Contact Needed';

  return {
    valid: true,
    fieldErrors: {},
    summaryError: '',
    payload: {
      feeling: draft.feeling as CheckInSubmission['feeling'],
      concernsForDoctor: concernsTrimmed,
      completedCareTasks: draft.completedCareTasks as CheckInSubmission['completedCareTasks'],
      contactRequested,
      preferredContactMethod,
      additionalNotes: notesTrimmed,
    },
  };
}

export type PortalErrorKind =
  | 'invalid'
  | 'expired'
  | 'revoked'
  | 'already-used'
  | 'network'
  | 'rate-limited'
  | 'unknown';

export interface FriendlyPortalError {
  kind: PortalErrorKind;
  title: string;
  message: string;
  retryable: boolean;
  terminal: boolean;
}

export function mapPortalErrorForPatient(
  err: unknown,
  phase: 'session' | 'submit'
): FriendlyPortalError {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
      ? err.code
      : '';
  const status =
    err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
      ? err.status
      : 0;

  if (code === 'NETWORK_ERROR' || (err instanceof TypeError && status === 0)) {
    return {
      kind: 'network',
      title: 'Connection Interrupted',
      message:
        'We could not reach the check-in service. Please check your internet connection and try again.',
      retryable: true,
      terminal: false,
    };
  }

  if (code === 'RATE_LIMIT_EXCEEDED' || status === 429) {
    return {
      kind: 'rate-limited',
      title: 'Please Wait a Moment',
      message:
        'Too many requests were sent in a short time. Please wait a minute and try again.',
      retryable: true,
      terminal: false,
    };
  }

  if (code === 'INVITATION_EXPIRED') {
    return {
      kind: 'expired',
      title: 'Check-In Link Expired',
      message:
        'This check-in invitation has passed its expiration date. Please contact your clinic to request a new check-in link.',
      retryable: false,
      terminal: true,
    };
  }

  if (code === 'INVITATION_REVOKED') {
    return {
      kind: 'revoked',
      title: 'Check-In Link Cancelled',
      message:
        'This check-in link was cancelled by your clinic. Please reach out to your care team if you need assistance.',
      retryable: false,
      terminal: true,
    };
  }

  if (code === 'ALREADY_SUBMITTED' || code === 'DUPLICATE_SUBMISSION' || status === 409) {
    return {
      kind: 'already-used',
      title: 'Check-In Already Submitted',
      message:
        'A check-in response has already been submitted with this link. Each link can only be used once.',
      retryable: false,
      terminal: true,
    };
  }

  if (code === 'INVITATION_UNAVAILABLE') {
    return {
      kind: 'already-used',
      title: 'Check-In Link No Longer Active',
      message:
        'This check-in link is no longer active—it may have expired, been cancelled by the clinic, or already been used.',
      retryable: false,
      terminal: true,
    };
  }

  if (code === 'INVALID_TOKEN' || status === 400 || status === 404) {
    return {
      kind: 'invalid',
      title: 'Invalid Check-In Link',
      message:
        'This check-in link is missing or does not appear to be valid. Please ask your clinic to send you a new link.',
      retryable: false,
      terminal: true,
    };
  }

  return {
    kind: 'unknown',
    title: phase === 'session' ? 'Unable to Open Check-In' : 'Submission Not Completed',
    message:
      phase === 'session'
        ? 'We could not load your check-in right now. Please try again in a moment or contact your clinic.'
        : 'We could not submit your check-in right now. Your answers are still on this page—please try again in a moment.',
    retryable: true,
    terminal: false,
  };
}
