import React, { useMemo, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import type { Appointment } from '../types';
import { addDaysToIsoDate, getClinicTodayIso } from '../utils/reminderPreferences';

interface OverviewPoint {
  label: string;
  completed: number;
  upcoming: number;
  overdue: number;
}

interface OverviewChartProps {
  appointments?: Appointment[];
  todayIso?: string;
  totalUpcoming: number;
  totalCompleted: number;
  totalOverdue: number;
}

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function formatShortDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const monthIdx = Number(parts[1]) - 1;
  const day = parts[2];
  return `${MONTH_NAMES[monthIdx] ?? parts[1]} ${day}`;
}

export const FollowUpOverviewChart: React.FC<OverviewChartProps> = ({
  appointments = [],
  todayIso,
  totalUpcoming,
  totalCompleted,
  totalOverdue,
}) => {
  const [timeframe, setTimeframe] = useState<'6W' | '6M'>('6W');
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const activeTodayIso = todayIso ?? getClinicTodayIso();

  const weeklyData = useMemo<OverviewPoint[]>(() => {
    const buckets: Array<{ start: string; end: string; label: string }> = [];
    for (let i = 5; i >= 0; i -= 1) {
      const end = addDaysToIsoDate(activeTodayIso, -(i * 7));
      const start = addDaysToIsoDate(end, -6);
      buckets.push({ start, end, label: formatShortDate(end) });
    }
    return buckets.map((bucket) => {
      let completed = 0;
      let upcoming = 0;
      let overdue = 0;
      for (const apt of appointments) {
        if (!apt.date) continue;
        if (apt.date < bucket.start || apt.date > bucket.end) continue;
        if (apt.status === 'Completed') {
          completed += 1;
        } else if (apt.status === 'Overdue' || apt.status === 'Missed') {
          overdue += 1;
        } else if (apt.status === 'Scheduled') {
          upcoming += 1;
        }
      }
      return { label: bucket.label, completed, upcoming, overdue };
    });
  }, [appointments, activeTodayIso]);

  const monthlyData = useMemo<OverviewPoint[]>(() => {
    const [yearStr, monthStr] = activeTodayIso.split('-');
    const baseYear = Number(yearStr);
    const baseMonth = Number(monthStr) - 1;
    const buckets: Array<{ prefix: string; label: string }> = [];
    for (let i = 5; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(baseYear, baseMonth - i, 1));
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      buckets.push({
        prefix: `${y}-${m}`,
        label: MONTH_NAMES[d.getUTCMonth()] ?? m,
      });
    }
    return buckets.map((bucket) => {
      let completed = 0;
      let upcoming = 0;
      let overdue = 0;
      for (const apt of appointments) {
        if (!apt.date || !apt.date.startsWith(bucket.prefix)) continue;
        if (apt.status === 'Completed') {
          completed += 1;
        } else if (apt.status === 'Overdue' || apt.status === 'Missed') {
          overdue += 1;
        } else if (apt.status === 'Scheduled') {
          upcoming += 1;
        }
      }
      return { label: bucket.label, completed, upcoming, overdue };
    });
  }, [appointments, activeTodayIso]);

  const data = timeframe === '6W' ? weeklyData : monthlyData;
  const hasAnyAppointments =
    appointments.length > 0 || totalUpcoming > 0 || totalCompleted > 0 || totalOverdue > 0;
  const maxVal = Math.max(
    ...data.map((d) => d.completed + d.upcoming + d.overdue),
    4
  );
  const roundedMax = Math.ceil(maxVal / 4) * 4;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Appointment &amp; Follow-Up Overview
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Completed visits, scheduled follow-ups, and overdue items from your clinic records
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
          <span>Overdue / Missed</span>
        </div>
      </div>

      {!hasAnyAppointments ? (
        <div className="h-56 flex flex-col items-center justify-center text-center px-6 border border-dashed border-slate-200 rounded-lg bg-slate-50/50">
          <BarChart3 className="w-8 h-8 text-slate-300 mb-2.5" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-700">No appointment data yet</p>
          <p className="text-xs text-slate-500 mt-1 max-w-sm">
            Add a patient and schedule your first follow-up appointment to see real weekly and
            monthly trends here.
          </p>
        </div>
      ) : (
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
                    <div className="font-medium text-slate-200 mb-0.5">
                      {point.label} · {total} total
                    </div>
                    <div>Completed: {point.completed}</div>
                    <div>Upcoming: {point.upcoming}</div>
                    <div>Overdue / Missed: {point.overdue}</div>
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
      )}
    </div>
  );
};
