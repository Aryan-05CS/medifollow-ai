import React from 'react';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  PhoneCall,
} from 'lucide-react';
import { FollowUpStatus, ReminderStatus } from '../types';

interface StatusIndicatorProps {
  status: FollowUpStatus | ReminderStatus | 'Scheduled' | 'Cancelled' | 'Reviewed' | 'Missed' | 'Rescheduled';
}

export const StatusIndicator: React.FC<StatusIndicatorProps> = ({ status }) => {
  switch (status) {
    case 'Completed':
    case 'Reviewed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
          <span>{status}</span>
        </span>
      );
    case 'Sent':
      return (
        <span
          className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap"
          title="Workflow label only — No External Message Sent"
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
          <span>Sent (Workflow Label)</span>
        </span>
      );
    case 'Upcoming':
    case 'Scheduled':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 whitespace-nowrap">
          <CalendarClock className="w-3.5 h-3.5 text-teal-600 shrink-0" aria-hidden="true" />
          <span>{status}</span>
        </span>
      );
    case 'Overdue':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" aria-hidden="true" />
          <span>{status}</span>
        </span>
      );
    case 'Contact Requested':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <PhoneCall className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
          <span>{status}</span>
        </span>
      );
    case 'Awaiting Clinic Review':
    case 'Pending':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-800 whitespace-nowrap">
          <ClipboardCheck className="w-3.5 h-3.5 text-sky-700 shrink-0" aria-hidden="true" />
          <span>{status}</span>
        </span>
      );
    case 'Cancelled':
    case 'Not Configured':
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
          <span>{status}</span>
        </span>
      );
  }
};
