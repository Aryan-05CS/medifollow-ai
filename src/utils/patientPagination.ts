import type { Patient } from '../types';

export const DEFAULT_PATIENT_PAGE_SIZE = 50;

export interface PatientPageResult<TCursor = unknown> {
  patients: Patient[];
  hasMore: boolean;
  nextCursor: TCursor | null;
}

export interface PatientPaginationState<TCursor = unknown> {
  patients: Patient[];
  pagesLoaded: number;
  hasMore: boolean;
  nextCursor: TCursor | null;
  loadingInitial: boolean;
  loadingMore: boolean;
  refreshing: boolean;
  error: string | null;
}

export function createInitialPatientPaginationState<TCursor = unknown>(): PatientPaginationState<TCursor> {
  return {
    patients: [],
    pagesLoaded: 0,
    hasMore: false,
    nextCursor: null,
    loadingInitial: true,
    loadingMore: false,
    refreshing: false,
    error: null,
  };
}

export function comparePatientIds(aId: string, bId: string): number {
  if (aId < bId) return -1;
  if (aId > bId) return 1;
  return 0;
}

export function mergePaginatedPatients(existing: Patient[], incoming: Patient[]): Patient[] {
  const byId = new Map<string, Patient>();
  for (const p of existing) {
    byId.set(p.id, p);
  }
  for (const p of incoming) {
    byId.set(p.id, p);
  }
  return Array.from(byId.values()).sort((a, b) => comparePatientIds(a.id, b.id));
}

export function upsertPatientInList(existing: Patient[], patient: Patient): Patient[] {
  return mergePaginatedPatients(existing, [patient]);
}

export async function loadInitialPatientPage<TCursor>(params: {
  fetchPage: (cursor: TCursor | null) => Promise<PatientPageResult<TCursor>>;
}): Promise<PatientPaginationState<TCursor>> {
  const result = await params.fetchPage(null);
  return {
    patients: mergePaginatedPatients([], result.patients),
    pagesLoaded: 1,
    hasMore: result.hasMore,
    nextCursor: result.nextCursor,
    loadingInitial: false,
    loadingMore: false,
    refreshing: false,
    error: null,
  };
}

export async function loadNextPatientPage<TCursor>(params: {
  state: PatientPaginationState<TCursor>;
  fetchPage: (cursor: TCursor | null) => Promise<PatientPageResult<TCursor>>;
}): Promise<PatientPaginationState<TCursor>> {
  const { state, fetchPage } = params;
  if (!state.hasMore || state.loadingInitial || state.loadingMore || !state.nextCursor) {
    return state;
  }

  const page = await fetchPage(state.nextCursor);
  return {
    ...state,
    patients: mergePaginatedPatients(state.patients, page.patients),
    pagesLoaded: state.pagesLoaded + 1,
    hasMore: page.hasMore,
    nextCursor: page.nextCursor,
    loadingMore: false,
    error: null,
  };
}

export async function refreshLoadedPatientPages<TCursor>(params: {
  pagesToLoad: number;
  fetchPage: (cursor: TCursor | null) => Promise<PatientPageResult<TCursor>>;
  ensurePatientId?: string | null;
  fetchPatientById?: (patientId: string) => Promise<Patient | null>;
}): Promise<PatientPaginationState<TCursor>> {
  const targetPages = Math.max(1, params.pagesToLoad);
  let collected: Patient[] = [];
  let cursor: TCursor | null = null;
  let hasMore = false;
  let pagesLoaded = 0;

  for (let i = 0; i < targetPages; i += 1) {
    const page = await params.fetchPage(cursor);
    collected = mergePaginatedPatients(collected, page.patients);
    pagesLoaded += 1;
    hasMore = page.hasMore;
    cursor = page.nextCursor;
    if (!hasMore || !cursor) {
      break;
    }
  }

  if (
    params.ensurePatientId &&
    params.fetchPatientById &&
    !collected.some((p) => p.id === params.ensurePatientId)
  ) {
    const ensured = await params.fetchPatientById(params.ensurePatientId);
    if (ensured) {
      collected = upsertPatientInList(collected, ensured);
    }
  }

  return {
    patients: collected,
    pagesLoaded,
    hasMore,
    nextCursor: cursor,
    loadingInitial: false,
    loadingMore: false,
    refreshing: false,
    error: null,
  };
}

export async function runGuardedLifecycleAction<T>(params: {
  actionLock: { current: boolean };
  execute: () => Promise<T>;
  onLocked?: () => void;
}): Promise<{ executed: boolean; result?: T }> {
  if (params.actionLock.current) {
    params.onLocked?.();
    return { executed: false };
  }

  params.actionLock.current = true;
  try {
    const result = await params.execute();
    return { executed: true, result };
  } finally {
    params.actionLock.current = false;
  }
}
