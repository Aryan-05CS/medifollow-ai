import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  canNavigateNextPage,
  canNavigatePrevPage,
  clampListenerSlice,
  clampPageSize,
  createInitialCursorPageState,
  loadFirstCursorPage,
  loadNextCursorPage,
  loadPreviousCursorPage,
  resetCursorPageForFilter,
  type CursorPageCache,
  type CursorPageResult,
} from '../src/utils/collectionPagination';
import { PaginationControls } from '../src/components/PaginationControls';
import { DashboardView } from '../src/components/DashboardView';
import { ReportsView } from '../src/components/ReportsView';
import type { Appointment } from '../src/types';

interface FakeRecord {
  id: string;
  clinicId: string;
  date: string;
  status: 'Scheduled' | 'Completed';
}

function makeFakeDataset(count: number, clinicId = 'clinic-a'): FakeRecord[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = String(idx + 1).padStart(4, '0');
    const day = String(((idx % 28) + 1)).padStart(2, '0');
    return {
      id: `REC-${num}`,
      clinicId,
      date: `2026-12-${day}`,
      status: idx % 3 === 0 ? 'Completed' : 'Scheduled',
    };
  });
}

function makeCursorFetcher(records: FakeRecord[], pageSize: number, requiredClinicId: string) {
  const calls: Array<{ cursor: string | null }> = [];
  const fetchPage = async (
    cursor: string | null
  ): Promise<CursorPageResult<FakeRecord, string>> => {
    calls.push({ cursor });
    const scoped = records
      .filter((r) => r.clinicId === requiredClinicId)
      .sort((a, b) => a.id.localeCompare(b.id));
    const startIdx = cursor ? scoped.findIndex((r) => r.id === cursor) + 1 : 0;
    const window = scoped.slice(startIdx, startIdx + pageSize + 1);
    const hasMore = window.length > pageSize;
    const items = hasMore ? window.slice(0, pageSize) : window;
    const nextCursor = hasMore && items.length > 0 ? items[items.length - 1].id : null;
    return { items, hasMore, nextCursor };
  };
  return { fetchPage, calls };
}

describe('Phase 10D: Data Reliability & Cursor Pagination', () => {
  it('1-4. Loads first page, navigates Next and Previous using cursors and cache, and stops cleanly on last page', async () => {
    const dataset = makeFakeDataset(65);
    const { fetchPage, calls } = makeCursorFetcher(dataset, 25, 'clinic-a');
    const cache: CursorPageCache<FakeRecord, string> = new Map();
    const sortById = (a: FakeRecord, b: FakeRecord) => a.id.localeCompare(b.id);

    // First page
    let state = createInitialCursorPageState<FakeRecord, string>('all');
    state = await loadFirstCursorPage({
      state,
      filterKey: 'all',
      cache,
      requiredClinicId: 'clinic-a',
      compareFn: sortById,
      fetchPage,
    });
    assert.equal(state.pageIndex, 0);
    assert.equal(state.items.length, 25);
    assert.equal(state.items[0].id, 'REC-0001');
    assert.equal(state.items[24].id, 'REC-0025');
    assert.equal(canNavigatePrevPage(state), false);
    assert.equal(canNavigateNextPage(state), true);

    // Next -> Page 2
    state = await loadNextCursorPage({
      state,
      cache,
      requiredClinicId: 'clinic-a',
      compareFn: sortById,
      fetchPage,
    });
    assert.equal(state.pageIndex, 1);
    assert.equal(state.items.length, 25);
    assert.equal(state.items[0].id, 'REC-0026');
    assert.equal(state.items[24].id, 'REC-0050');
    assert.equal(canNavigatePrevPage(state), true);
    assert.equal(canNavigateNextPage(state), true);

    // Next -> Page 3 (last page)
    state = await loadNextCursorPage({
      state,
      cache,
      requiredClinicId: 'clinic-a',
      compareFn: sortById,
      fetchPage,
    });
    assert.equal(state.pageIndex, 2);
    assert.equal(state.items.length, 15);
    assert.equal(state.items[0].id, 'REC-0051');
    assert.equal(state.items[14].id, 'REC-0065');
    assert.equal(canNavigatePrevPage(state), true);
    assert.equal(canNavigateNextPage(state), false);
    assert.equal(calls.length, 3);

    // Previous -> Page 2 served from cache (no redundant Firestore read)
    state = await loadPreviousCursorPage({
      state,
      cache,
      requiredClinicId: 'clinic-a',
      compareFn: sortById,
      fetchPage,
    });
    assert.equal(state.pageIndex, 1);
    assert.equal(state.items[0].id, 'REC-0026');
    assert.equal(calls.length, 3);
  });

  it('5. Handles empty collections cleanly', async () => {
    const { fetchPage } = makeCursorFetcher([], 25, 'clinic-a');
    const state = await loadFirstCursorPage({
      state: createInitialCursorPageState<FakeRecord, string>('all'),
      filterKey: 'all',
      requiredClinicId: 'clinic-a',
      fetchPage,
    });
    assert.equal(state.items.length, 0);
    assert.equal(state.pageIndex, 0);
    assert.equal(state.hasMore, false);
    assert.equal(state.nextCursor, null);
    assert.equal(canNavigateNextPage(state), false);
    assert.equal(canNavigatePrevPage(state), false);
    assert.equal(state.error, null);
  });

  it('6. Traverses collections larger than the previous fixed 100/50 caps with zero omissions or duplicates', async () => {
    const dataset = makeFakeDataset(135);
    const { fetchPage } = makeCursorFetcher(dataset, 50, 'clinic-a');
    const seen = new Set<string>();
    const cache: CursorPageCache<FakeRecord, string> = new Map();

    let state = await loadFirstCursorPage({
      state: createInitialCursorPageState<FakeRecord, string>('all'),
      filterKey: 'all',
      cache,
      requiredClinicId: 'clinic-a',
      fetchPage,
    });
    for (const r of state.items) seen.add(r.id);

    while (canNavigateNextPage(state)) {
      state = await loadNextCursorPage({
        state,
        cache,
        requiredClinicId: 'clinic-a',
        fetchPage,
      });
      for (const r of state.items) {
        assert.equal(seen.has(r.id), false, `Duplicate record encountered: ${r.id}`);
        seen.add(r.id);
      }
    }

    assert.equal(seen.size, 135);
    assert.equal(seen.has('REC-0135'), true);
  });

  it('7. Resets pagination to Page 1 when filters change', () => {
    const current = {
      ...createInitialCursorPageState<FakeRecord, string>('all'),
      pageIndex: 2,
      hasMore: true,
      nextCursor: 'REC-0050',
      pageCursors: [null, 'REC-0025', 'REC-0050'],
      requestId: 3,
    };
    const reset = resetCursorPageForFilter(current, 'Scheduled');
    assert.equal(reset.pageIndex, 0);
    assert.deepEqual(reset.pageCursors, [null]);
    assert.equal(reset.hasMore, false);
    assert.equal(reset.nextCursor, null);
    assert.equal(reset.filterKey, 'Scheduled');
    assert.equal(reset.requestId, 4);
  });

  it('8. Deduplicates overlapping records and enforces deterministic sorting', async () => {
    const overlapFetch = async (): Promise<CursorPageResult<FakeRecord, string>> => ({
      items: [
        { id: 'REC-0002', clinicId: 'clinic-a', date: '2026-12-01', status: 'Scheduled' },
        { id: 'REC-0001', clinicId: 'clinic-a', date: '2026-12-10', status: 'Completed' },
        { id: 'REC-0002', clinicId: 'clinic-a', date: '2026-12-01', status: 'Scheduled' },
      ],
      hasMore: false,
      nextCursor: null,
    });

    const state = await loadFirstCursorPage({
      state: createInitialCursorPageState<FakeRecord, string>('all'),
      filterKey: 'all',
      requiredClinicId: 'clinic-a',
      compareFn: (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
      fetchPage: overlapFetch,
    });
    assert.deepEqual(
      state.items.map((r) => r.id),
      ['REC-0001', 'REC-0002']
    );
  });

  it('9. Preserves clinic isolation across pages and filters out foreign clinicId records', async () => {
    const leakedFetch = async (): Promise<CursorPageResult<FakeRecord, string>> => ({
      items: [
        { id: 'REC-A1', clinicId: 'clinic-a', date: '2026-12-05', status: 'Scheduled' },
        { id: 'REC-B1', clinicId: 'clinic-b', date: '2026-12-06', status: 'Scheduled' },
      ],
      hasMore: false,
      nextCursor: null,
    });

    const state = await loadFirstCursorPage({
      state: createInitialCursorPageState<FakeRecord, string>('all'),
      filterKey: 'all',
      requiredClinicId: 'clinic-a',
      fetchPage: leakedFetch,
    });
    assert.deepEqual(
      state.items.map((r) => r.id),
      ['REC-A1']
    );

    const clinicServiceSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/services/clinicService.ts'),
      'utf8'
    );
    assert.match(clinicServiceSrc, /where\('clinicId', '==', params\.clinicId\)/);
    assert.match(clinicServiceSrc, /orderBy\(documentId\(\)\)/);
    assert.match(clinicServiceSrc, /startAfter\(params\.cursor\)/);
    assert.match(clinicServiceSrc, /limit\(pageSize \+ 1\)/);
  });

  it('10. Handles errors gracefully and ignores stale out-of-order responses', async () => {
    const failingFetch = async (): Promise<CursorPageResult<FakeRecord, string>> => {
      throw new Error('Network error while loading page');
    };
    const errorState = await loadFirstCursorPage({
      state: createInitialCursorPageState<FakeRecord, string>('all'),
      filterKey: 'all',
      fetchPage: failingFetch,
    });
    assert.equal(errorState.error, 'Network error while loading page');
    assert.equal(errorState.items.length, 0);

    // Stale response ignored
    const baseState = {
      ...createInitialCursorPageState<FakeRecord, string>('all'),
      items: [{ id: 'REC-CURRENT', clinicId: 'clinic-a', date: '2026-12-01', status: 'Scheduled' as const }],
      requestId: 5,
    };
    const staleResult = await loadFirstCursorPage({
      state: baseState,
      filterKey: 'Completed',
      fetchPage: async () => ({
        items: [{ id: 'REC-STALE', clinicId: 'clinic-a', date: '2026-12-02', status: 'Completed' }],
        hasMore: false,
        nextCursor: null,
      }),
      isStale: () => true,
    });
    assert.deepEqual(staleResult.items.map((r) => r.id), ['REC-CURRENT']);
  });

  it('clamps page sizes, detects listener truncation (limit N+1), and renders truncation notices in DashboardView/ReportsView/PaginationControls', () => {
    assert.equal(clampPageSize(0), 1);
    assert.equal(clampPageSize(250), 100);
    assert.equal(clampPageSize(undefined, 25), 25);

    const exact100 = makeFakeDataset(100);
    assert.equal(clampListenerSlice(exact100, 100).truncated, false);
    assert.equal(clampListenerSlice(exact100, 100).items.length, 100);

    const over100 = makeFakeDataset(101);
    assert.equal(clampListenerSlice(over100, 100).truncated, true);
    assert.equal(clampListenerSlice(over100, 100).items.length, 100);

    const over50 = makeFakeDataset(51);
    assert.equal(clampListenerSlice(over50, 50).truncated, true);
    assert.equal(clampListenerSlice(over50, 50).items.length, 50);

    const pagerHtml = renderToStaticMarkup(
      React.createElement(PaginationControls, {
        pageNumber: 2,
        itemCountOnPage: 25,
        hasPrevious: true,
        hasNext: false,
        itemLabel: 'appointments',
        onPrevious: () => {},
        onNext: () => {},
      })
    );
    assert.match(pagerHtml, /Page 2/);
    assert.match(pagerHtml, /Showing 25 appointments on this page/);
    assert.match(pagerHtml, /Previous/);
    assert.match(pagerHtml, /Next/);

    const apt: Appointment[] = [];
    const dashboardHtml = renderToStaticMarkup(
      React.createElement(DashboardView, {
        patients: [],
        appointments: apt,
        checkIns: [],
        activities: [],
        appointmentsTruncated: true,
        onNavigate: () => {},
        onSelectPatient: () => {},
        onOpenAddPatient: () => {},
        onMarkCheckInReviewed: () => {},
        onResolveContactRequest: () => {},
      })
    );
    assert.match(dashboardHtml, /Partial totals shown:/);
    assert.match(dashboardHtml, /appointments/);

    const reportsHtml = renderToStaticMarkup(
      React.createElement(ReportsView, {
        clinicName: 'Test Clinic',
        patients: [],
        appointments: [],
        checkIns: [],
        doctors: [],
        checkInsTruncated: true,
      })
    );
    assert.match(reportsHtml, /Partial report data:/);
    assert.match(reportsHtml, /check-ins/);
  });
});
