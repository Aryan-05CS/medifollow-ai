import React, { useState } from 'react';

interface WeeklyOverviewPoint {
  label: string;
  completed: number;
  upcoming: number;
  overdue: number;
}

interface OverviewChartProps {
  totalUpcoming: number;
  totalCompleted: number;
  totalOverdue: number;
}

export const FollowUpOverviewChart: React.FC<OverviewChartProps> = ({
  totalUpcoming,
  totalCompleted,
  totalOverdue,
}) => {
  const [timeframe, setTimeframe] = useState<'6W' | '6M'>('6W');
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const weeklyData: WeeklyOverviewPoint[] = [
    { label: 'Nov 10', completed: 14, upcoming: 2, overdue: 1 },
    { label: 'Nov 17', completed: 18, upcoming: 3, overdue: 2 },
    { label: 'Nov 24', completed: 15, upcoming: 4, overdue: 1 },
    { label: 'Dec 01', completed: 21, upcoming: 5, overdue: 2 },
    { label: 'Dec 08', completed: 19, upcoming: 6, overdue: totalOverdue },
    { label: 'Dec 15', completed: totalCompleted + 12, upcoming: totalUpcoming + 8, overdue: totalOverdue },
  ];

  const monthlyData: WeeklyOverviewPoint[] = [
    { label: 'Jul', completed: 58, upcoming: 6, overdue: 4 },
    { label: 'Aug', completed: 64, upcoming: 8, overdue: 5 },
    { label: 'Sep', completed: 61, upcoming: 7, overdue: 3 },
    { label: 'Oct', completed: 72, upcoming: 9, overdue: 4 },
    { label: 'Nov', completed: 76, upcoming: 11, overdue: 3 },
    { label: 'Dec', completed: totalCompleted + 48, upcoming: totalUpcoming + 14, overdue: totalOverdue },
  ];

  const data = timeframe === '6W' ? weeklyData : monthlyData;
  const maxVal = Math.max(
    ...data.map((d) => d.completed + d.upcoming + d.overdue),
    20
  );
  const roundedMax = Math.ceil(maxVal / 10) * 10;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Appointment &amp; Follow-Up Overview
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Completed visits, scheduled follow-ups, and overdue items across sample clinic cadence
          </p>
        </div>
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setTimeframe('6W')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              timeframe === '6W'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Last 6 Weeks
          </button>
          <button
            type="button"
            onClick={() => setTimeframe('6M')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              timeframe === '6M'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            6 Months
          </button>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-5 text-xs text-slate-600 mb-4">
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-xs bg-navy-900 inline-block" aria-hidden="true" />
          <span>Completed</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-xs bg-teal-600 inline-block" aria-hidden="true" />
          <span>Scheduled / Upcoming</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-xs bg-rose-500 inline-block" aria-hidden="true" />
          <span>Overdue</span>
        </div>
      </div>

      {/* Bar Chart */}
      <div className="relative h-56 flex items-end gap-3 sm:gap-5 pt-6 pb-7 pl-9 pr-2 border-b border-slate-200">
        {/* Horizontal Grid Lines */}
        {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
          const val = Math.round(roundedMax * ratio);
          return (
            <div
              key={ratio}
              className="absolute left-0 right-0 flex items-center pointer-events-none"
              style={{ bottom: `${28 + ratio * 172}px` }}
            >
              <span className="w-7 text-right pr-2 text-[11px] font-mono tabular-nums text-slate-400">
                {val}
              </span>
              <div className="flex-1 border-t border-dashed border-slate-100" />
            </div>
          );
        })}

        {data.map((point, idx) => {
          const total = point.completed + point.upcoming + point.overdue;
          const completedH = (point.completed / roundedMax) * 172;
          const upcomingH = (point.upcoming / roundedMax) * 172;
          const overdueH = (point.overdue / roundedMax) * 172;
          const isHovered = hoveredIndex === idx;

          return (
            <div
              key={point.label}
              onMouseEnter={() => setHoveredIndex(idx)}
              onMouseLeave={() => setHoveredIndex(null)}
              className="relative flex-1 flex flex-col items-center justify-end h-full z-10 group cursor-default"
            >
              {isHovered && (
                <div className="absolute -top-2 left-1/2 -translate-x-1/2 -translate-y-full bg-navy-950 text-white text-[11px] rounded-lg px-2.5 py-1.5 shadow-md whitespace-nowrap z-20 pointer-events-none tabular-nums">
                  <div className="font-medium text-slate-200 mb-0.5">{point.label} · {total} total</div>
                  <div>Completed: {point.completed}</div>
                  <div>Upcoming: {point.upcoming}</div>
                  <div>Overdue: {point.overdue}</div>
                </div>
              )}

              <div className="w-full max-w-[44px] flex flex-col justify-end rounded-t-md overflow-hidden transition-opacity duration-150 group-hover:opacity-90">
                {point.overdue > 0 && (
                  <div
                    style={{ height: `${Math.max(overdueH, 4)}px` }}
                    className="w-full bg-rose-500 transition-all duration-200"
                  />
                )}
                {point.upcoming > 0 && (
                  <div
                    style={{ height: `${Math.max(upcomingH, 4)}px` }}
                    className="w-full bg-teal-600 transition-all duration-200"
                  />
                )}
                {point.completed > 0 && (
                  <div
                    style={{ height: `${Math.max(completedH, 4)}px` }}
                    className="w-full bg-navy-900 transition-all duration-200"
                  />
                )}
              </div>

              <span className="absolute -bottom-6 text-[11px] font-medium text-slate-500 tabular-nums whitespace-nowrap">
                {point.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
