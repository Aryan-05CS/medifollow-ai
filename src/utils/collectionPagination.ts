/**
 * Reusable cursor-based pagination utilities for clinic-scoped Firestore collections.
 *
 * Security & reliability invariants:
 * - Always uses Firestore cursor navigation (startAfter + limit), never offset pagination.
 * - Deduplicates records by ID across page boundaries.
 * - Guards against stale out-of-order responses and duplicate in-flight loads.
 * - Resets pagination state cleanly when clinic or filter key changes.
 * - Filters out any record whose clinicId does not match the active clinicId when provided.
 */

export const DEFAULT_COLLECTION_PAGE_SIZE = 25;
export const MAX_COLLECTION_PAGE_SIZE = 100;

export interface CursorPageResult<TItem, TCursor = unknown> {
  items: TItem[];
  hasMore: boolean;
  nextCursor: TCursor | null;
}

export interface CursorPageState<TItem, TCursor = unknown> {
  items: TItem[];
  pageIndex: number; // 0-based
  hasMore: boolean;
  nextCursor: TCursor | null;
  /** Cursor to fetch page i is stored at pageCursors[i] (pageCursors[0] is always null). */
  pageCursors: Array<TCursor | null>;
  loading: boolean;
  error: string | null;
  filterKey: string;
  requestId: number;
}

export type CursorPageCache<TItem, TCursor = unknown> = Map<
  number,
  CursorPageResult<TItem, TCursor>
>;

export function clampPageSize(
  requested?: number,
  fallback = DEFAULT_COLLECTION_PAGE_SIZE
): number {
  const numeric = typeof requested === 'number' && Number.isFinite(requested) ? requested : fallback;
  return Math.min(Math.max(1, Math.floor(numeric)), MAX_COLLECTION_PAGE_SIZE);
}

export function createInitialCursorPageState<TItem, TCursor = unknown>(
  filterKey = 'all'
): CursorPageState<TItem, TCursor> {
  return {
    items: [],
    pageIndex: 0,
    hasMore: false,
    nextCursor: null,
    pageCursors: [null],
    loading: false,
    error: null,
    filterKey,
    requestId: 0,
  };
}

export function canNavigatePrevPage<TItem, TCursor>(
  state: CursorPageState<TItem, TCursor>
): boolean {
  return !state.loading && state.pageIndex > 0;
}

export function canNavigateNextPage<TItem, TCursor>(
  state: CursorPageState<TItem, TCursor>
): boolean {
  return !state.loading && state.hasMore && state.nextCursor !== null;
}

export function dedupeAndSortItems<TItem extends { id: string }>(
  items: TItem[],
  compareFn?: (a: TItem, b: TItem) => number,
  requiredClinicId?: string
): TItem[] {
  const byId = new Map<string, TItem>();
  for (const item of items) {
    if (
      requiredClinicId &&
      typeof (item as { clinicId?: unknown }).clinicId === 'string' &&
      (item as { clinicId?: string }).clinicId !== requiredClinicId
    ) {
      continue;
    }
    byId.set(item.id, item);
  }
  const unique = Array.from(byId.values());
  if (compareFn) {
    unique.sort(compareFn);
  }
  return unique;
}

/**
 * Slices a live listener snapshot fetched with limit(cap + 1) to detect silent truncation
 * without performing extra count queries.
 */
export function clampListenerSlice<TItem>(
  items: TItem[],
  cap: number
): { items: TItem[]; truncated: boolean } {
  const safeCap = Math.max(1, Math.floor(cap));
  if (items.length > safeCap) {
    return {
      items: items.slice(0, safeCap),
      truncated: true,
    };
  }
  return {
    items,
    truncated: false,
  };
}

/**
 * Pure controller helper for loading page 0 (initial load or filter/clinic change).
 */
export async function loadFirstCursorPage<TItem extends { id: string }, TCursor>(params: {
  state: CursorPageState<TItem, TCursor>;
  filterKey: string;
  cache?: CursorPageCache<TItem, TCursor>;
  requiredClinicId?: string;
  compareFn?: (a: TItem, b: TItem) => number;
  fetchPage: (cursor: TCursor | null) => Promise<CursorPageResult<TItem, TCursor>>;
  isStale?: (requestId: number) => boolean;
}): Promise<CursorPageState<TItem, TCursor>> {
  const nextRequestId = params.state.requestId + 1;
  params.cache?.clear();

  try {
    const raw = await params.fetchPage(null);
    if (params.isStale?.(nextRequestId)) {
      return params.state;
    }
    const items = dedupeAndSortItems(raw.items, params.compareFn, params.requiredClinicId);
    const sanitizedPage: CursorPageResult<TItem, TCursor> = {
      items,
      hasMore: Boolean(raw.hasMore && raw.nextCursor !== null),
      nextCursor: raw.hasMore ? raw.nextCursor : null,
    };
    params.cache?.set(0, sanitizedPage);

    return {
      items: sanitizedPage.items,
      pageIndex: 0,
      hasMore: sanitizedPage.hasMore,
      nextCursor: sanitizedPage.nextCursor,
      pageCursors: sanitizedPage.hasMore ? [null, sanitizedPage.nextCursor] : [null],
      loading: false,
      error: null,
      filterKey: params.filterKey,
      requestId: nextRequestId,
    };
  } catch (err) {
    if (params.isStale?.(nextRequestId)) {
      return params.state;
    }
    const message =
      err instanceof Error ? err.message : 'Unable to load records from Cloud Firestore.';
    return {
      ...createInitialCursorPageState<TItem, TCursor>(params.filterKey),
      error: message,
      requestId: nextRequestId,
    };
  }
}

/**
 * Pure controller helper for moving to the next page using Firestore startAfter cursor.
 */
export async function loadNextCursorPage<TItem extends { id: string }, TCursor>(params: {
  state: CursorPageState<TItem, TCursor>;
  cache?: CursorPageCache<TItem, TCursor>;
  requiredClinicId?: string;
  compareFn?: (a: TItem, b: TItem) => number;
  fetchPage: (cursor: TCursor | null) => Promise<CursorPageResult<TItem, TCursor>>;
  isStale?: (requestId: number) => boolean;
}): Promise<CursorPageState<TItem, TCursor>> {
  const { state } = params;
  if (!canNavigateNextPage(state)) {
    return state;
  }

  const targetPageIndex = state.pageIndex + 1;
  const cursorToUse = state.pageCursors[targetPageIndex] ?? state.nextCursor;
  if (cursorToUse === null || cursorToUse === undefined) {
    return state;
  }

  const nextRequestId = state.requestId + 1;
  const cached = params.cache?.get(targetPageIndex);
  if (cached) {
    return {
      ...state,
      items: cached.items,
      pageIndex: targetPageIndex,
      hasMore: cached.hasMore,
      nextCursor: cached.nextCursor,
      loading: false,
      error: null,
      requestId: nextRequestId,
    };
  }

  try {
    const raw = await params.fetchPage(cursorToUse);
    if (params.isStale?.(nextRequestId)) {
      return state;
    }
    const items = dedupeAndSortItems(raw.items, params.compareFn, params.requiredClinicId);
    const hasMore = Boolean(raw.hasMore && raw.nextCursor !== null);
    const nextCursor = hasMore ? raw.nextCursor : null;
    const sanitizedPage: CursorPageResult<TItem, TCursor> = {
      items,
      hasMore,
      nextCursor,
    };
    params.cache?.set(targetPageIndex, sanitizedPage);

    const nextCursors = state.pageCursors.slice(0, targetPageIndex + 1);
    if (hasMore && nextCursor !== null) {
      nextCursors[targetPageIndex + 1] = nextCursor;
    }

    return {
      ...state,
      items,
      pageIndex: targetPageIndex,
      hasMore,
      nextCursor,
      pageCursors: nextCursors,
      loading: false,
      error: null,
      requestId: nextRequestId,
    };
  } catch (err) {
    if (params.isStale?.(nextRequestId)) {
      return state;
    }
    const message =
      err instanceof Error ? err.message : 'Unable to load the next page of records.';
    return {
      ...state,
      loading: false,
      error: message,
      requestId: nextRequestId,
    };
  }
}

/**
 * Pure controller helper for moving to the previous page using the stored cursor stack.
 * Serves from page cache when available to avoid unnecessary Firestore reads.
 */
export async function loadPreviousCursorPage<TItem extends { id: string }, TCursor>(params: {
  state: CursorPageState<TItem, TCursor>;
  cache?: CursorPageCache<TItem, TCursor>;
  requiredClinicId?: string;
  compareFn?: (a: TItem, b: TItem) => number;
  fetchPage: (cursor: TCursor | null) => Promise<CursorPageResult<TItem, TCursor>>;
  isStale?: (requestId: number) => boolean;
}): Promise<CursorPageState<TItem, TCursor>> {
  const { state } = params;
  if (!canNavigatePrevPage(state)) {
    return state;
  }

  const targetPageIndex = state.pageIndex - 1;
  const nextRequestId = state.requestId + 1;

  const cached = params.cache?.get(targetPageIndex);
  if (cached) {
    return {
      ...state,
      items: cached.items,
      pageIndex: targetPageIndex,
      hasMore: cached.hasMore,
      nextCursor: cached.nextCursor,
      loading: false,
      error: null,
      requestId: nextRequestId,
    };
  }

  const cursorToUse = targetPageIndex === 0 ? null : (state.pageCursors[targetPageIndex] ?? null);
  try {
    const raw = await params.fetchPage(cursorToUse);
    if (params.isStale?.(nextRequestId)) {
      return state;
    }
    const items = dedupeAndSortItems(raw.items, params.compareFn, params.requiredClinicId);
    const hasMore = Boolean(raw.hasMore && raw.nextCursor !== null);
    const nextCursor = hasMore ? raw.nextCursor : null;
    const sanitizedPage: CursorPageResult<TItem, TCursor> = {
      items,
      hasMore,
      nextCursor,
    };
    params.cache?.set(targetPageIndex, sanitizedPage);

    return {
      ...state,
      items,
      pageIndex: targetPageIndex,
      hasMore,
      nextCursor,
      loading: false,
      error: null,
      requestId: nextRequestId,
    };
  } catch (err) {
    if (params.isStale?.(nextRequestId)) {
      return state;
    }
    const message =
      err instanceof Error ? err.message : 'Unable to load the previous page of records.';
    return {
      ...state,
      loading: false,
      error: message,
      requestId: nextRequestId,
    };
  }
}

/**
 * Helper to derive a reset state when a filter changes while in paginated mode.
 */
export function resetCursorPageForFilter<TItem, TCursor>(
  state: CursorPageState<TItem, TCursor>,
  nextFilterKey: string
): CursorPageState<TItem, TCursor> {
  if (state.filterKey === nextFilterKey) return state;
  return {
    ...createInitialCursorPageState<TItem, TCursor>(nextFilterKey),
    requestId: state.requestId + 1,
  };
}
