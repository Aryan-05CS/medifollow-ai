import React from 'react';
import { AlertCircle, ChevronLeft, ChevronRight, Loader2, RefreshCw } from 'lucide-react';

export interface PaginationControlsProps {
  pageNumber: number; // 1-based display
  itemCountOnPage: number;
  hasPrevious: boolean;
  hasNext: boolean;
  loading?: boolean;
  error?: string | null;
  itemLabel?: string;
  note?: string;
  onPrevious: () => void;
  onNext: () => void;
  onRetry?: () => void;
}

export const PaginationControls: React.FC<PaginationControlsProps> = ({
  pageNumber,
  itemCountOnPage,
  hasPrevious,
  hasNext,
  loading = false,
  error = null,
  itemLabel = 'records',
  note,
  onPrevious,
  onNext,
  onRetry,
}) => {
  return (
    <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/70 space-y-2.5">
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-rose-800 bg-white border border-rose-200 rounded-md hover:bg-rose-100 disabled:opacity-50"
            >
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-600 tabular-nums space-y-0.5">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-800">Page {pageNumber}</span>
            <span className="text-slate-400">·</span>
            <span>
              {itemCountOnPage === 0
                ? `No ${itemLabel} on this page`
                : `Showing ${itemCountOnPage} ${itemLabel} on this page`}
            </span>
            {loading && (
              <span className="inline-flex items-center gap-1 text-teal-700">
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                <span>Loading...</span>
              </span>
            )}
          </div>
          {note && <div className="text-[11px] text-slate-500">{note}</div>}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onPrevious}
            disabled={!hasPrevious || loading}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Previous</span>
          </button>
          <button
            type="button"
            onClick={onNext}
            disabled={!hasNext || loading}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
};
