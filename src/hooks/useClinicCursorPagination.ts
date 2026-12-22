import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_COLLECTION_PAGE_SIZE,
  canNavigateNextPage,
  canNavigatePrevPage,
  createInitialCursorPageState,
  dedupeAndSortItems,
  loadFirstCursorPage,
  loadNextCursorPage,
  loadPreviousCursorPage,
  resetCursorPageForFilter,
  type CursorPageCache,
  type CursorPageResult,
  type CursorPageState,
} from '../utils/collectionPagination';

export interface UseClinicCursorPaginationOptions<TItem extends { id: string }, TCursor = unknown> {
  enabled: boolean;
  clinicId?: string;
  filterKey?: string;
  pageSize?: number;
  compareFn?: (a: TItem, b: TItem) => number;
  fetchPage?: (params: {
    cursor: TCursor | null;
    pageSize?: number;
  }) => Promise<CursorPageResult<TItem, TCursor>>;
}

export function useClinicCursorPagination<TItem extends { id: string }, TCursor = unknown>(
  options: UseClinicCursorPaginationOptions<TItem, TCursor>
) {
  const {
    enabled,
    clinicId,
    filterKey = 'all',
    pageSize = DEFAULT_COLLECTION_PAGE_SIZE,
    compareFn,
    fetchPage,
  } = options;

  const combinedKey = `${clinicId ?? ''}:${filterKey}`;
  const [state, setState] = useState<CursorPageState<TItem, TCursor>>(() =>
    createInitialCursorPageState<TItem, TCursor>(combinedKey)
  );
  const stateRef = useRef(state);
  stateRef.current = state;

  const cacheRef = useRef<CursorPageCache<TItem, TCursor>>(new Map());
  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const prevKeyRef = useRef(combinedKey);

  if (prevKeyRef.current !== combinedKey) {
    prevKeyRef.current = combinedKey;
    cacheRef.current.clear();
  }

  const runFirst = useCallback(async () => {
    if (!fetchPage) return;
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    cacheRef.current.clear();

    const myReqId = requestSeqRef.current + 1;
    requestSeqRef.current = myReqId;
    const baseState: CursorPageState<TItem, TCursor> = {
      ...resetCursorPageForFilter(stateRef.current, combinedKey),
      loading: true,
      error: null,
      requestId: myReqId - 1,
    };
    stateRef.current = baseState;
    setState(baseState);

    try {
      const next = await loadFirstCursorPage<TItem, TCursor>({
        state: baseState,
        filterKey: combinedKey,
        cache: cacheRef.current,
        requiredClinicId: clinicId,
        compareFn,
        fetchPage: (cursor) => fetchPage({ cursor, pageSize }),
        isStale: (reqId) => reqId !== requestSeqRef.current,
      });
      if (myReqId === requestSeqRef.current) {
        stateRef.current = next;
        setState(next);
      }
    } finally {
      if (myReqId === requestSeqRef.current) {
        inFlightRef.current = false;
      }
    }
  }, [fetchPage, combinedKey, clinicId, compareFn, pageSize]);

  useEffect(() => {
    if (!enabled || !fetchPage) {
      requestSeqRef.current += 1;
      inFlightRef.current = false;
      cacheRef.current.clear();
      return;
    }
    inFlightRef.current = false;
    void runFirst();
  }, [enabled, fetchPage, combinedKey, runFirst]);

  const loadNext = useCallback(async () => {
    if (!fetchPage || inFlightRef.current || !canNavigateNextPage(stateRef.current)) {
      return;
    }
    inFlightRef.current = true;
    const myReqId = requestSeqRef.current + 1;
    requestSeqRef.current = myReqId;
    const current: CursorPageState<TItem, TCursor> = {
      ...stateRef.current,
      loading: true,
      error: null,
      requestId: myReqId - 1,
    };
    stateRef.current = current;
    setState(current);

    try {
      const next = await loadNextCursorPage<TItem, TCursor>({
        state: current,
        cache: cacheRef.current,
        requiredClinicId: clinicId,
        compareFn,
        fetchPage: (cursor) => fetchPage({ cursor, pageSize }),
        isStale: (reqId) => reqId !== requestSeqRef.current,
      });
      if (myReqId === requestSeqRef.current) {
        stateRef.current = next;
        setState(next);
      }
    } finally {
      if (myReqId === requestSeqRef.current) {
        inFlightRef.current = false;
      }
    }
  }, [fetchPage, clinicId, compareFn, pageSize]);

  const loadPrevious = useCallback(async () => {
    if (!fetchPage || inFlightRef.current || !canNavigatePrevPage(stateRef.current)) {
      return;
    }
    inFlightRef.current = true;
    const myReqId = requestSeqRef.current + 1;
    requestSeqRef.current = myReqId;
    const current: CursorPageState<TItem, TCursor> = {
      ...stateRef.current,
      loading: true,
      error: null,
      requestId: myReqId - 1,
    };
    stateRef.current = current;
    setState(current);

    try {
      const next = await loadPreviousCursorPage<TItem, TCursor>({
        state: current,
        cache: cacheRef.current,
        requiredClinicId: clinicId,
        compareFn,
        fetchPage: (cursor) => fetchPage({ cursor, pageSize }),
        isStale: (reqId) => reqId !== requestSeqRef.current,
      });
      if (myReqId === requestSeqRef.current) {
        stateRef.current = next;
        setState(next);
      }
    } finally {
      if (myReqId === requestSeqRef.current) {
        inFlightRef.current = false;
      }
    }
  }, [fetchPage, clinicId, compareFn, pageSize]);

  const retry = useCallback(() => {
    const cur = stateRef.current;
    inFlightRef.current = false;
    if (cur.pageIndex === 0) {
      void runFirst();
      return;
    }
    // Retry loading current page directly using stored cursor
    if (!fetchPage) return;
    inFlightRef.current = true;
    const myReqId = requestSeqRef.current + 1;
    requestSeqRef.current = myReqId;
    const retryState: CursorPageState<TItem, TCursor> = {
      ...cur,
      loading: true,
      error: null,
      requestId: myReqId - 1,
    };
    stateRef.current = retryState;
    setState(retryState);

    const cursor = cur.pageCursors[cur.pageIndex] ?? null;
    void fetchPage({ cursor, pageSize })
      .then((raw) => {
        if (myReqId !== requestSeqRef.current) return;
        const sanitizedItems = dedupeAndSortItems(raw.items, compareFn, clinicId);
        const next: CursorPageState<TItem, TCursor> = {
          ...retryState,
          items: sanitizedItems,
          hasMore: Boolean(raw.hasMore && raw.nextCursor !== null),
          nextCursor: raw.hasMore ? raw.nextCursor : null,
          loading: false,
          error: null,
          requestId: myReqId,
        };
        cacheRef.current.set(cur.pageIndex, {
          items: next.items,
          hasMore: next.hasMore,
          nextCursor: next.nextCursor,
        });
        stateRef.current = next;
        setState(next);
      })
      .catch((err) => {
        if (myReqId !== requestSeqRef.current) return;
        const msg =
          err instanceof Error ? err.message : 'Unable to reload this page from Cloud Firestore.';
        const next = {
          ...retryState,
          loading: false,
          error: msg,
          requestId: myReqId,
        };
        stateRef.current = next;
        setState(next);
      })
      .finally(() => {
        if (myReqId === requestSeqRef.current) {
          inFlightRef.current = false;
        }
      });
  }, [fetchPage, pageSize, runFirst, compareFn, clinicId]);

  return {
    items: state.items,
    pageNumber: state.pageIndex + 1,
    hasPrevious: canNavigatePrevPage(state),
    hasNext: canNavigateNextPage(state),
    loading: state.loading,
    error: state.error,
    loadNext,
    loadPrevious,
    refresh: runFirst,
    retry,
  };
}
