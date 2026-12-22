import type { PortalSubmission } from '../types';
import type {
  DismissPortalSubmissionResponse,
  ImportPortalSubmissionResponse,
  PendingPortalSubmissionsPageResponse,
} from '../services/portalClient';

export type PortalReviewFilter = 'all' | 'contact-requested';

export type PortalReviewActionType = 'import' | 'dismiss' | null;

export interface PortalReviewFeedback {
  type: 'success' | 'error' | 'conflict';
  message: string;
  checkInId?: string;
  patientId?: string;
  invitationId?: string;
}

export interface PortalReviewState {
  submissions: PortalSubmission[];
  selectedTokenHash: string | null;
  filter: PortalReviewFilter;
  loading: boolean;
  refreshing: boolean;
  loadError: string | null;
  actionInFlight: PortalReviewActionType;
  confirmDismissTokenHash: string | null;
  feedback: PortalReviewFeedback | null;
  hasMore?: boolean;
  nextCursor?: string | null;
  pageIndex?: number;
  pageCursors?: Array<string | null>;
}

export function createInitialPortalReviewState(): PortalReviewState {
  return {
    submissions: [],
    selectedTokenHash: null,
    filter: 'all',
    loading: false,
    refreshing: false,
    loadError: null,
    actionInFlight: null,
    confirmDismissTokenHash: null,
    feedback: null,
    hasMore: false,
    nextCursor: null,
    pageIndex: 0,
    pageCursors: [null],
  };
}

export function formatSubmissionTimestamp(rawIso: string | undefined): string {
  if (!rawIso || typeof rawIso !== 'string' || !rawIso.trim()) {
    return 'Timestamp unavailable';
  }
  const parsed = new Date(rawIso);
  if (Number.isNaN(parsed.getTime())) {
    return 'Timestamp unavailable';
  }
  const iso = parsed.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function filterPendingSubmissions(
  submissions: PortalSubmission[],
  filter: PortalReviewFilter
): PortalSubmission[] {
  if (filter === 'contact-requested') {
    return submissions.filter((s) => s.contactRequested);
  }
  return submissions;
}

export function resolveSelectedSubmission(
  submissions: PortalSubmission[],
  selectedTokenHash: string | null
): PortalSubmission | null {
  if (submissions.length === 0) return null;
  if (selectedTokenHash) {
    const matched = submissions.find((s) => s.tokenHash === selectedTokenHash);
    if (matched) return matched;
  }
  return submissions[0];
}

export function formatPortalReviewError(
  err: unknown,
  action: 'load' | 'import' | 'dismiss'
): { message: string; isConflict: boolean } {
  const status =
    err && typeof err === 'object' && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : 0;
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const rawMessage = err instanceof Error ? err.message : '';

  if (status === 401 || code === 'UNAUTHENTICATED') {
    return {
      message: 'Your clinician session has expired. Please sign in again to continue.',
      isConflict: false,
    };
  }

  if (status === 403 || code === 'EMAIL_NOT_VERIFIED' || code === 'FORBIDDEN_CLINIC_ACCESS' || code === 'INACTIVE_MEMBERSHIP' || code === 'CROSS_CLINIC_DENIED') {
    return {
      message:
        rawMessage ||
        'Access denied. Verified clinician authentication and active clinic membership are required.',
      isConflict: false,
    };
  }

  if (
    status === 409 ||
    code === 'ALREADY_IMPORTED' ||
    code === 'ALREADY_DISMISSED' ||
    code === 'SUBMISSION_STATE_CHANGED' ||
    code === 'INVITATION_REVOKED' ||
    code === 'CONFLICT'
  ) {
    const conflictFallback =
      code === 'ALREADY_IMPORTED'
        ? 'This submission was already imported into a clinic check-in.'
        : code === 'ALREADY_DISMISSED'
        ? 'This submission has already been dismissed.'
        : code === 'INVITATION_REVOKED'
        ? 'The linked invitation was revoked before this submission could be imported.'
        : 'This submission was already updated by another clinician. The queue has been refreshed.';
    return {
      message: rawMessage || conflictFallback,
      isConflict: true,
    };
  }

  if (status === 429 || code === 'RATE_LIMIT_EXCEEDED') {
    return {
      message: 'Too many requests right now. Please wait a moment before trying again.',
      isConflict: false,
    };
  }

  const fallbackByAction: Record<typeof action, string> = {
    load: 'Unable to load pending patient submissions right now.',
    import: 'Unable to import submission into a clinic check-in right now.',
    dismiss: 'Unable to dismiss submission right now.',
  };

  return {
    message: rawMessage || fallbackByAction[action],
    isConflict: false,
  };
}

export async function runLoadPendingSubmissions(params: {
  clinicId: string;
  isAuthorizedClinician: boolean;
  isRefresh?: boolean;
  fetchPending: (clinicId: string) => Promise<PortalSubmission[]>;
  updateState: (updater: (prev: PortalReviewState) => PortalReviewState) => void;
}): Promise<PortalSubmission[]> {
  const { clinicId, isAuthorizedClinician, isRefresh = false, fetchPending, updateState } = params;

  if (!isAuthorizedClinician || !clinicId) {
    updateState((prev) => ({
      ...prev,
      submissions: [],
      selectedTokenHash: null,
      loading: false,
      refreshing: false,
      loadError: 'Verified clinician authentication and active clinic membership are required.',
    }));
    return [];
  }

  updateState((prev) => ({
    ...prev,
    loading: !isRefresh,
    refreshing: isRefresh,
    loadError: null,
  }));

  try {
    const submissions = await fetchPending(clinicId);
    updateState((prev) => {
      const nextSelected = resolveSelectedSubmission(submissions, prev.selectedTokenHash);
      return {
        ...prev,
        submissions,
        selectedTokenHash: nextSelected?.tokenHash ?? null,
        loading: false,
        refreshing: false,
        loadError: null,
      };
    });
    return submissions;
  } catch (err) {
    const { message } = formatPortalReviewError(err, 'load');
    updateState((prev) => ({
      ...prev,
      loading: false,
      refreshing: false,
      loadError: message,
    }));
    return [];
  }
}

export async function runLoadPendingSubmissionsPage(params: {
  clinicId: string;
  isAuthorizedClinician: boolean;
  isRefresh?: boolean;
  cursor?: string | null;
  pageIndex?: number;
  fetchPendingPage: (
    clinicId: string,
    opts?: { cursor?: string | null }
  ) => Promise<PendingPortalSubmissionsPageResponse>;
  updateState: (updater: (prev: PortalReviewState) => PortalReviewState) => void;
  isStale?: () => boolean;
}): Promise<PendingPortalSubmissionsPageResponse | null> {
  const {
    clinicId,
    isAuthorizedClinician,
    isRefresh = false,
    cursor = null,
    pageIndex = 0,
    fetchPendingPage,
    updateState,
    isStale,
  } = params;

  if (!isAuthorizedClinician || !clinicId) {
    updateState((prev) => ({
      ...prev,
      submissions: [],
      selectedTokenHash: null,
      loading: false,
      refreshing: false,
      hasMore: false,
      nextCursor: null,
      pageIndex: 0,
      pageCursors: [null],
      loadError: 'Verified clinician authentication and active clinic membership are required.',
    }));
    return null;
  }

  updateState((prev) => ({
    ...prev,
    loading: !isRefresh,
    refreshing: isRefresh,
    loadError: null,
  }));

  try {
    const page = await fetchPendingPage(clinicId, { cursor });
    if (isStale?.()) return null;
    updateState((prev) => {
      const nextSelected = resolveSelectedSubmission(page.submissions, prev.selectedTokenHash);
      const prevCursors = prev.pageCursors ?? [null];
      const nextCursors = prevCursors.slice(0, pageIndex + 1);
      nextCursors[pageIndex] = cursor;
      return {
        ...prev,
        submissions: page.submissions,
        selectedTokenHash: nextSelected?.tokenHash ?? null,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        pageIndex,
        pageCursors: nextCursors,
        loading: false,
        refreshing: false,
        loadError: null,
      };
    });
    return page;
  } catch (err) {
    if (isStale?.()) return null;
    const { message } = formatPortalReviewError(err, 'load');
    updateState((prev) => ({
      ...prev,
      loading: false,
      refreshing: false,
      loadError: message,
    }));
    return null;
  }
}

export async function runImportSubmissionAction(params: {
  clinicId: string;
  tokenHash: string;
  isAuthorizedClinician: boolean;
  actionLock: { current: boolean };
  importSubmission: (req: {
    clinicId: string;
    tokenHash: string;
  }) => Promise<ImportPortalSubmissionResponse>;
  fetchPending: (clinicId: string) => Promise<PortalSubmission[]>;
  updateState: (updater: (prev: PortalReviewState) => PortalReviewState) => void;
  resolvePatientName?: (patientId: string) => string | undefined;
}): Promise<ImportPortalSubmissionResponse | null> {
  const {
    clinicId,
    tokenHash,
    isAuthorizedClinician,
    actionLock,
    importSubmission,
    fetchPending,
    updateState,
    resolvePatientName,
  } = params;

  if (!isAuthorizedClinician || !clinicId || !tokenHash) {
    updateState((prev) => ({
      ...prev,
      feedback: {
        type: 'error',
        message: 'Verified clinician authentication and active clinic membership are required.',
      },
    }));
    return null;
  }

  if (actionLock.current) {
    return null;
  }
  actionLock.current = true;

  updateState((prev) => ({
    ...prev,
    actionInFlight: 'import',
    confirmDismissTokenHash: null,
    feedback: null,
  }));

  try {
    const result = await importSubmission({ clinicId, tokenHash });
    let nextSubmissions: PortalSubmission[] | null = null;
    try {
      nextSubmissions = await fetchPending(clinicId);
    } catch {
      // Fall back to removing the imported item locally if post-import refresh temporarily fails
    }

    const patientLabel = resolvePatientName?.(result.patientId);
    const patientSummary = patientLabel
      ? `${patientLabel} (${result.patientId})`
      : result.patientId;

    updateState((prev) => {
      const updatedList =
        nextSubmissions ?? prev.submissions.filter((s) => s.tokenHash !== tokenHash);
      const nextSelected = resolveSelectedSubmission(updatedList, null);
      return {
        ...prev,
        submissions: updatedList,
        selectedTokenHash: nextSelected?.tokenHash ?? null,
        actionInFlight: null,
        feedback: {
          type: 'success',
          message: `Imported into check-in ${result.checkInId} for ${patientSummary}. Patient answers remain unchanged and the check-in is now Awaiting Clinic Review.`,
          checkInId: result.checkInId,
          patientId: result.patientId,
          invitationId: result.invitationId,
        },
      };
    });

    return result;
  } catch (err) {
    const { message, isConflict } = formatPortalReviewError(err, 'import');
    let refreshedSubmissions: PortalSubmission[] | null = null;
    if (isConflict) {
      try {
        refreshedSubmissions = await fetchPending(clinicId);
      } catch {
        // Preserve conflict error even if refresh fails
      }
    }

    updateState((prev) => {
      const updatedList = refreshedSubmissions ?? prev.submissions;
      const nextSelected = resolveSelectedSubmission(updatedList, prev.selectedTokenHash);
      return {
        ...prev,
        submissions: updatedList,
        selectedTokenHash: nextSelected?.tokenHash ?? null,
        actionInFlight: null,
        feedback: {
          type: isConflict ? 'conflict' : 'error',
          message,
        },
      };
    });
    return null;
  } finally {
    actionLock.current = false;
  }
}

export async function runDismissSubmissionAction(params: {
  clinicId: string;
  tokenHash: string;
  isAuthorizedClinician: boolean;
  actionLock: { current: boolean };
  dismissSubmission: (req: {
    clinicId: string;
    tokenHash: string;
  }) => Promise<DismissPortalSubmissionResponse>;
  fetchPending: (clinicId: string) => Promise<PortalSubmission[]>;
  updateState: (updater: (prev: PortalReviewState) => PortalReviewState) => void;
}): Promise<DismissPortalSubmissionResponse | null> {
  const {
    clinicId,
    tokenHash,
    isAuthorizedClinician,
    actionLock,
    dismissSubmission,
    fetchPending,
    updateState,
  } = params;

  if (!isAuthorizedClinician || !clinicId || !tokenHash) {
    updateState((prev) => ({
      ...prev,
      confirmDismissTokenHash: null,
      feedback: {
        type: 'error',
        message: 'Verified clinician authentication and active clinic membership are required.',
      },
    }));
    return null;
  }

  if (actionLock.current) {
    return null;
  }
  actionLock.current = true;

  updateState((prev) => ({
    ...prev,
    actionInFlight: 'dismiss',
    confirmDismissTokenHash: null,
    feedback: null,
  }));

  try {
    const result = await dismissSubmission({ clinicId, tokenHash });
    let nextSubmissions: PortalSubmission[] | null = null;
    try {
      nextSubmissions = await fetchPending(clinicId);
    } catch {
      // Fall back to removing the dismissed item locally if refresh fails
    }

    updateState((prev) => {
      const updatedList =
        nextSubmissions ?? prev.submissions.filter((s) => s.tokenHash !== tokenHash);
      const nextSelected = resolveSelectedSubmission(updatedList, null);
      return {
        ...prev,
        submissions: updatedList,
        selectedTokenHash: nextSelected?.tokenHash ?? null,
        actionInFlight: null,
        feedback: {
          type: 'success',
          message:
            'Submission dismissed from the pending queue. Patient answers were preserved unchanged and invitation records were not modified.',
        },
      };
    });

    return result;
  } catch (err) {
    const { message, isConflict } = formatPortalReviewError(err, 'dismiss');
    let refreshedSubmissions: PortalSubmission[] | null = null;
    if (isConflict) {
      try {
        refreshedSubmissions = await fetchPending(clinicId);
      } catch {
        // Preserve conflict error
      }
    }

    updateState((prev) => {
      const updatedList = refreshedSubmissions ?? prev.submissions;
      const nextSelected = resolveSelectedSubmission(updatedList, prev.selectedTokenHash);
      return {
        ...prev,
        submissions: updatedList,
        selectedTokenHash: nextSelected?.tokenHash ?? null,
        actionInFlight: null,
        feedback: {
          type: isConflict ? 'conflict' : 'error',
          message,
        },
      };
    });
    return null;
  } finally {
    actionLock.current = false;
  }
}
