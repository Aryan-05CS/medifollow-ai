import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  Mail,
  MessageSquare,
  RefreshCcw,
  Send,
  ShieldAlert,
  Smartphone,
  XCircle,
} from 'lucide-react';
import { auth } from '../firebase';
import {
  formatReminderApiError,
  formatReminderCaughtError,
} from '../utils/reminderErrors';

interface ReminderDeliveryViewProps {
  clinicId: string;
  isClinicOwner?: boolean;
}

export interface DeliveryLogItem {
  id: string;
  clinicId: string;
  appointmentId: string;
  patientId: string;
  leadTime: string;
  channel: string;
  status: string;
  success: boolean;
  providerReference?: string;
  deliveredAt?: any;
  createdAt?: any;
  dispatchedByUid?: string;
  originalLogId?: string;
  attemptNumber?: number;
  failureReasonCode?: string | null;
  failureMessage?: string | null;
  isAttempt?: boolean;
  isHistorical?: boolean;
  storageType?: 'in_memory_temporary' | 'firestore_permanent';
  isInMemory?: boolean;
  retryAttemptCount?: number;
  maxRetryAttempts?: number;
  canRetry?: boolean;
  retryBlockedReason?: string | null;
}

export interface ReservationItem {
  reservationId: string;
  clinicId: string;
  originalLogId: string;
  retryRequestId: string;
  status: 'processing' | 'completed' | 'interrupted' | 'stale';
  isStale?: boolean;
  requiresAttention?: boolean;
  reservedByUid: string;
  createdAt: string;
  completedAt?: string;
  resolvedByUid?: string;
  resolvedAt?: string;
  success?: boolean;
  attemptStatus?: string;
  attemptId?: string;
  providerReference?: string;
  storageType?: 'in_memory_temporary';
  isInMemory?: boolean;
}

function getBlockedReasonLabel(item: DeliveryLogItem): string {
  switch (item.retryBlockedReason) {
    case 'OUTCOME_UNKNOWN':
      return 'Retry Blocked (Outcome Unknown)';
    case 'MAX_RETRY_ATTEMPTS_REACHED':
      return `Max Retries Reached (${item.retryAttemptCount ?? item.maxRetryAttempts ?? 2}/${item.maxRetryAttempts ?? 2})`;
    case 'ALREADY_SUCCEEDED':
      return 'Already Succeeded';
    case 'RETRY_IN_PROGRESS':
      return 'Retry In Progress';
    default:
      return item.status === 'outcome_unknown' ? 'Retry Blocked (Outcome Unknown)' : 'Not Eligible';
  }
}

export function getReservationBadgeInfo(res: ReservationItem): {
  label: string;
  badgeClass: string;
} {
  if (res.status === 'completed') {
    return {
      label: 'Completed',
      badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    };
  }
  if (res.status === 'interrupted') {
    return {
      label: 'Interrupted (Resolved)',
      badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  }
  if (res.status === 'stale') {
    return {
      label: 'Stale (Resolved)',
      badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  }
  if (res.isStale) {
    return {
      label: 'Stale (>5m Timeout)',
      badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
    };
  }
  return {
    label: 'Processing',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
  };
}

export const SUPPORTED_MOCK_DISPATCH_CHANNELS = ['email', 'sms'] as const;
export const HISTORICAL_ONLY_FILTER_CHANNELS = ['push', 'whatsapp'] as const;

export function computeReminderDeliveryMetrics(items: DeliveryLogItem[]) {
  const total = items.length;
  const successful = items.filter(
    (item) => item.success || item.status === 'delivered' || item.status === 'simulated'
  ).length;
  const failed = items.filter((item) => !item.success && item.status === 'failed').length;
  const uncertain = items.filter((item) => item.status === 'outcome_unknown').length;
  const simulated = items.filter((item) => item.status === 'simulated').length;
  return { total, successful, failed, uncertain, simulated };
}

export function getReminderChannelFilterNotice(): string {
  return 'Mock dispatch supports email and SMS only (no external messages are sent). Push and WhatsApp are not supported for dispatch and remain selectable below strictly for filtering historical logs.';
}

export const ReminderDeliveryView: React.FC<ReminderDeliveryViewProps> = ({
  clinicId,
  isClinicOwner = false,
}) => {
  const [logs, setLogs] = useState<DeliveryLogItem[]>([]);
  const [attempts, setAttempts] = useState<DeliveryLogItem[]>([]);
  const [reservations, setReservations] = useState<ReservationItem[]>([]);
  const [maxRetryPolicy, setMaxRetryPolicy] = useState<number>(2);
  const [historicalLoadWarning, setHistoricalLoadWarning] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMoreHistorical, setHasMoreHistorical] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('All');
  const [channelFilter, setChannelFilter] = useState('All');
  const [retryTarget, setRetryTarget] = useState<DeliveryLogItem | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryResultMsg, setRetryResultMsg] = useState<{ success: boolean; text: string } | null>(null);

  const [resolveTarget, setResolveTarget] = useState<ReservationItem | null>(null);
  const [resolutionChoice, setResolutionChoice] = useState<'stale' | 'interrupted'>('stale');
  const [resolving, setResolving] = useState(false);
  const [resolveResultMsg, setResolveResultMsg] = useState<{ success: boolean; text: string } | null>(null);

  const fetchLogs = useCallback(async () => {
    if (!clinicId) return;
    setLoading(true);
    setError(null);
    setHistoricalLoadWarning(null);
    try {
      const user = auth.currentUser;
      if (!user) {
        setError(
          formatReminderApiError({
            status: 401,
            code: 'UNAUTHENTICATED',
          })
        );
        return;
      }
      const idToken = await user.getIdToken();

      const res = await fetch(`/api/reminders/logs?clinicId=${encodeURIComponent(clinicId)}`, {
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        setError(
          formatReminderApiError({
            status: res.status,
            code: errJson.code,
            error: errJson.error,
            message: errJson.message,
            fallback: 'Failed to load reminder delivery logs.',
          })
        );
        return;
      }
      const data = await res.json();
      setLogs(data.logs ?? []);
      setAttempts(data.attempts ?? []);
      setReservations(data.reservations ?? []);
      setHasMoreHistorical(Boolean(data.pagination?.hasMore && data.pagination?.nextCursor));
      setNextCursor(typeof data.pagination?.nextCursor === 'string' ? data.pagination.nextCursor : null);
      if (data.historicalLoadError) {
        setHistoricalLoadWarning(
          typeof data.historicalLoadWarning === 'string' && data.historicalLoadWarning.trim()
            ? data.historicalLoadWarning
            : formatReminderApiError({
                code: data.historicalLoadErrorCode ?? 'HISTORICAL_LOGS_UNAVAILABLE',
              })
        );
      } else {
        setHistoricalLoadWarning(null);
      }
      if (typeof data.policy?.maxRetryAttempts === 'number') {
        setMaxRetryPolicy(data.policy.maxRetryAttempts);
      }
    } catch (err) {
      setError(
        formatReminderCaughtError(err, 'Failed to load reminder delivery logs.')
      );
    } finally {
      setLoading(false);
    }
  }, [clinicId]);

  const handleLoadMoreHistorical = async () => {
    if (!clinicId || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const user = auth.currentUser;
      if (!user) return;
      const idToken = await user.getIdToken();
      const res = await fetch(
        `/api/reminders/logs?clinicId=${encodeURIComponent(clinicId)}&cursor=${encodeURIComponent(nextCursor)}`,
        {
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
        }
      );
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        setHistoricalLoadWarning(
          formatReminderApiError({
            status: res.status,
            code: errJson.code,
            error: errJson.error,
            message: errJson.message,
            fallback: 'Unable to load older historical reminder logs.',
          })
        );
        return;
      }
      const data = await res.json();
      if (data.historicalLoadError) {
        setHistoricalLoadWarning(
          typeof data.historicalLoadWarning === 'string' && data.historicalLoadWarning.trim()
            ? data.historicalLoadWarning
            : formatReminderApiError({ code: 'HISTORICAL_LOGS_UNAVAILABLE' })
        );
        return;
      }
      const incomingLogs: DeliveryLogItem[] = Array.isArray(data.logs) ? data.logs : [];
      setLogs((prev) => {
        const existingIds = new Set(prev.map((item) => item.id));
        const uniqueIncoming = incomingLogs.filter((item) => !existingIds.has(item.id));
        return [...prev, ...uniqueIncoming];
      });
      setHasMoreHistorical(Boolean(data.pagination?.hasMore && data.pagination?.nextCursor));
      setNextCursor(typeof data.pagination?.nextCursor === 'string' ? data.pagination.nextCursor : null);
    } catch (err) {
      setHistoricalLoadWarning(
        formatReminderCaughtError(err, 'Unable to load older historical reminder logs.')
      );
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const logPolicyById = useMemo(() => {
    const map = new Map<string, DeliveryLogItem>();
    for (const l of logs) {
      map.set(l.id, l);
    }
    return map;
  }, [logs]);

  const combinedItems = useMemo(() => {
    const formattedLogs = logs.map((l) => {
      const isMemory = l.isInMemory === true || l.storageType === 'in_memory_temporary';
      return {
        ...l,
        isAttempt: false,
        isHistorical: l.isHistorical ?? !isMemory,
        storageType: l.storageType ?? (isMemory ? ('in_memory_temporary' as const) : ('firestore_permanent' as const)),
        isInMemory: isMemory,
      };
    });
    const formattedAttempts = attempts.map((a) => {
      const parentLog = a.originalLogId ? logPolicyById.get(a.originalLogId) : undefined;
      return {
        ...a,
        id: a.id,
        isAttempt: true,
        isHistorical: false,
        storageType: a.storageType ?? ('in_memory_temporary' as const),
        isInMemory: a.isInMemory ?? true,
        canRetry: parentLog ? parentLog.canRetry : false,
        retryBlockedReason: parentLog ? parentLog.retryBlockedReason : undefined,
        retryAttemptCount: parentLog ? parentLog.retryAttemptCount : a.attemptNumber ? a.attemptNumber - 1 : undefined,
        maxRetryAttempts: parentLog?.maxRetryAttempts ?? maxRetryPolicy,
      };
    });
    return [...formattedLogs, ...formattedAttempts].sort((a, b) => {
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return timeB - timeA;
    });
  }, [logs, attempts, logPolicyById, maxRetryPolicy]);

  const attentionReservations = useMemo(() => {
    const hasNeedsAttention = reservations.some(
      (r) => r.requiresAttention || r.status === 'processing' || r.status === 'stale' || r.status === 'interrupted'
    );
    return hasNeedsAttention ? reservations : [];
  }, [reservations]);

  const metrics = useMemo(
    () => computeReminderDeliveryMetrics(combinedItems),
    [combinedItems]
  );

  const filteredItems = useMemo(() => {
    return combinedItems.filter((item) => {
      const matchesStatus =
        statusFilter === 'All' ||
        String(item.status).toLowerCase() === statusFilter.toLowerCase() ||
        (statusFilter === 'Successful' &&
          (item.success || item.status === 'delivered' || item.status === 'simulated'));
      const matchesChannel =
        channelFilter === 'All' ||
        String(item.channel).toLowerCase() === channelFilter.toLowerCase();
      return matchesStatus && matchesChannel;
    });
  }, [combinedItems, statusFilter, channelFilter]);

  const handleExecuteRetry = async () => {
    if (!retryTarget) return;
    setRetrying(true);
    setRetryResultMsg(null);
    try {
      const user = auth.currentUser;
      if (!user) {
        setRetryResultMsg({
          success: false,
          text: formatReminderApiError({ status: 401, code: 'UNAUTHENTICATED' }),
        });
        return;
      }
      const idToken = await user.getIdToken();

      const res = await fetch('/api/reminders/retry', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          clinicId,
          originalLogId: retryTarget.originalLogId ?? retryTarget.id,
          retryRequestId:
            typeof crypto !== 'undefined' && crypto.randomUUID
              ? crypto.randomUUID()
              : `retry-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRetryResultMsg({
          success: false,
          text: formatReminderApiError({
            status: res.status,
            code: data.code,
            error: data.error,
            message: data.message,
            fallback: 'Failed to retry mock reminder delivery.',
          }),
        });
        await fetchLogs();
        return;
      }

      if (data.success) {
        setRetryResultMsg({
          success: true,
          text: 'Mock Dispatch Successful (Simulated Only) — No External Message Sent.',
        });
        await fetchLogs();
        setTimeout(() => {
          setRetryTarget(null);
          setRetryResultMsg(null);
        }, 2000);
      } else {
        setRetryResultMsg({
          success: false,
          text: formatReminderApiError({
            status: res.status,
            code: data.code,
            error: data.error,
            message: data.message,
            fallback: 'Mock retry attempt failed — No External Message Sent.',
          }),
        });
        await fetchLogs();
      }
    } catch (err) {
      setRetryResultMsg({
        success: false,
        text: formatReminderCaughtError(err, 'Failed to execute mock reminder retry.'),
      });
      await fetchLogs();
    } finally {
      setRetrying(false);
    }
  };

  const handleOpenResolveModal = (resItem: ReservationItem) => {
    setResolveTarget(resItem);
    setResolutionChoice(resItem.isStale ? 'stale' : 'interrupted');
    setResolveResultMsg(null);
  };

  const handleConfirmResolveReservation = async () => {
    if (!resolveTarget) return;
    setResolving(true);
    setResolveResultMsg(null);
    try {
      const user = auth.currentUser;
      if (!user) {
        setResolveResultMsg({
          success: false,
          text: formatReminderApiError({ status: 401, code: 'UNAUTHENTICATED' }),
        });
        return;
      }
      const idToken = await user.getIdToken();

      const res = await fetch(
        `/api/reminders/reservations/${encodeURIComponent(resolveTarget.reservationId)}/resolve`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            clinicId,
            resolution: resolutionChoice,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResolveResultMsg({
          success: false,
          text: formatReminderApiError({
            status: res.status,
            code: data.code,
            error: data.error,
            message: data.message,
            fallback: 'Unable to resolve reservation.',
          }),
        });
        await fetchLogs();
        return;
      }

      setResolveResultMsg({
        success: true,
        text: `Reservation marked "${data.status ?? resolutionChoice}". Parent delivery is recorded as outcome_unknown with retries permanently blocked (does not prove delivery).`,
      });
      await fetchLogs();
      setTimeout(() => {
        setResolveTarget(null);
        setResolveResultMsg(null);
      }, 2200);
    } catch (err) {
      setResolveResultMsg({
        success: false,
        text: formatReminderCaughtError(err, 'Failed to resolve reservation.'),
      });
      await fetchLogs();
    } finally {
      setResolving(false);
    }
  };

  const getChannelIcon = (ch: string) => {
    switch (ch.toLowerCase()) {
      case 'sms':
        return <MessageSquare className="w-4 h-4 text-blue-500" />;
      case 'push':
        return <Smartphone className="w-4 h-4 text-purple-500" />;
      case 'whatsapp':
        return <Send className="w-4 h-4 text-emerald-500" />;
      default:
        return <Mail className="w-4 h-4 text-indigo-500" />;
    }
  };

  const renderStorageBadge = (item: DeliveryLogItem) => {
    if (item.isAttempt) {
      return (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-800 border border-amber-200">
          Retry Attempt #{item.attemptNumber ?? 2} (In-Memory)
        </span>
      );
    }
    if (item.isInMemory || item.storageType === 'in_memory_temporary') {
      return (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-100 text-sky-800 border border-sky-200">
          Mock Dispatch (In-Memory)
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
        Historical (Firestore)
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 tracking-tight">Reminder Delivery Center</h2>
          <p className="text-sm text-slate-500 mt-1">
            Monitor mock reminder dispatches (Simulated Only — No External Message Sent), historical delivery logs, and policy-bounded retries.
          </p>
        </div>
        <button
          onClick={fetchLogs}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-slate-300 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-50 transition shadow-sm disabled:opacity-50"
        >
          <RefreshCcw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh Delivery History
        </button>
      </div>

      {/* Trust-Boundary, Mock-Only & Retry Policy Notice */}
      <div className="bg-amber-50/70 border border-amber-200/80 rounded-xl p-4 text-xs text-amber-900 flex items-start gap-3">
        <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
        <div className="space-y-1.5">
          <p className="font-semibold text-amber-950">
            Mock-Only Delivery (No External Message Sent) & Server-Authoritative In-Memory Trust Boundary
          </p>
          <p className="text-amber-800 leading-relaxed">
            This environment uses <span className="font-semibold">MockReminderAdapter</span> only (no real email, SMS, WhatsApp, or push providers are connected). Only <span className="font-semibold">email</span> and <span className="font-semibold">SMS</span> mock dispatch channels are supported; push and WhatsApp dispatch are not supported. Direct client writes to Firestore delivery logs, retry attempts, and reservations are denied by security rules; existing historical logs remain read-only in Firestore, while new mock dispatches, retry reservations, and retry attempts are held in bounded single-process server memory and are lost on server restart or across multiple instances.
          </p>
          <p className="text-amber-900 font-medium flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 text-amber-700 shrink-0" />
            Retry Policy: Maximum {maxRetryPolicy} retry attempts per original failed delivery (up to {maxRetryPolicy + 1} total attempts). Retries are permanently blocked once a delivery succeeds, reaches the cap, or records an uncertain (<code className="font-mono">outcome_unknown</code>) state.
          </p>
        </div>
      </div>

      {/* Non-Fatal Historical Log Load Warning */}
      {historicalLoadWarning && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 rounded-xl p-4 text-xs text-rose-900 flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold text-rose-950">
                Historical Firestore Delivery Logs Unavailable
              </p>
              <p className="text-rose-800 leading-relaxed">{historicalLoadWarning}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={fetchLogs}
            className="shrink-0 px-3 py-1.5 bg-white border border-rose-300 text-rose-800 rounded-lg font-medium hover:bg-rose-100 transition"
          >
            Retry Load
          </button>
        </div>
      )}

      {/* Partial Metrics Notice when additional historical pages exist */}
      {hasMoreHistorical && (
        <div
          role="status"
          className="flex items-start gap-2.5 px-4 py-3 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="leading-relaxed">
            <span className="font-semibold">Partial delivery counts shown:</span> More historical
            Firestore delivery logs exist beyond the currently loaded records. Summary counts and
            filters below reflect only the loaded page items, not lifetime totals. Use{' '}
            <span className="font-medium">Load Older Historical Logs</span> below to inspect
            additional records.
          </p>
        </div>
      )}

      {/* Summary Metrics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              {hasMoreHistorical ? 'Loaded Records' : 'Total Loaded'}
            </p>
            <p className="text-2xl font-bold text-slate-900 mt-1">{metrics.total}</p>
          </div>
          <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl">
            <Send className="w-6 h-6" />
          </div>
        </div>
        <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Simulated Only / Historical</p>
            <p className="text-2xl font-bold text-emerald-600 mt-1">{metrics.successful}</p>
          </div>
          <div className="p-3 bg-emerald-50 text-emerald-600 rounded-xl">
            <CheckCircle2 className="w-6 h-6" />
          </div>
        </div>
        <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Failed Deliveries</p>
            <p className="text-2xl font-bold text-rose-600 mt-1">{metrics.failed}</p>
          </div>
          <div className="p-3 bg-rose-50 text-rose-600 rounded-xl">
            <XCircle className="w-6 h-6" />
          </div>
        </div>
        <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Uncertain Outcome</p>
            <p className="text-2xl font-bold text-amber-600 mt-1">{metrics.uncertain}</p>
          </div>
          <div className="p-3 bg-amber-50 text-amber-600 rounded-xl">
            <Clock className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* In-Memory Reservations Requiring Attention */}
      {attentionReservations.length > 0 && (
        <div className="bg-white rounded-xl border border-amber-200 shadow-xs overflow-hidden">
          <div className="px-5 py-4 bg-amber-50/70 border-b border-amber-200 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                In-Memory Reservations Requiring Attention
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Resolving a stale or interrupted reservation marks its parent delivery as{' '}
                <code className="font-mono">outcome_unknown</code>, permanently blocks further retries, and{' '}
                <span className="font-semibold">does not prove delivery</span>.
              </p>
            </div>
          </div>
          <div className="divide-y divide-slate-200">
            {attentionReservations.map((resItem) => {
              const badge = getReservationBadgeInfo(resItem);
              const canResolve =
                resItem.status === 'processing' ||
                (resItem.status === 'interrupted' && !resItem.resolvedByUid);

              return (
                <div
                  key={resItem.reservationId}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold border ${badge.badgeClass}`}
                      >
                        {badge.label}
                      </span>
                      <span className="text-xs font-mono text-slate-700">
                        Log: {resItem.originalLogId}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        Res: {resItem.reservationId.slice(0, 16)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500">
                      Started {resItem.createdAt ? new Date(resItem.createdAt).toLocaleString() : 'N/A'}
                      {resItem.resolvedAt && (
                        <span>
                          {' '}
                          · Resolved {new Date(resItem.resolvedAt).toLocaleString()} (outcome_unknown; retries blocked)
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0">
                    {canResolve ? (
                      isClinicOwner ? (
                        <button
                          type="button"
                          onClick={() => handleOpenResolveModal(resItem)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 text-white rounded-lg text-xs font-medium hover:bg-amber-700 transition shadow-xs"
                        >
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Resolve Stale / Interrupted
                        </button>
                      ) : (
                        <span className="text-xs text-slate-500 font-medium">
                          Clinic Owner Only
                        </span>
                      )
                    ) : (
                      <span className="text-xs text-slate-500 font-medium">
                        {resItem.status === 'completed'
                          ? 'Reservation Completed'
                          : 'Resolved (Retries Permanently Blocked)'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-xs flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <span className="text-sm font-medium text-slate-700">Status:</span>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="All">All Statuses</option>
            <option value="Successful">Successful / Simulated</option>
            <option value="Failed">Failed</option>
            <option value="outcome_unknown">Uncertain Outcome</option>
            <option value="Simulated">Simulated</option>
            <option value="Delivered">Delivered</option>
          </select>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-slate-700">Channel:</span>
            <select
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
              className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="All">All Channels</option>
              <option value="email">Email (mock dispatch supported)</option>
              <option value="sms">SMS (mock dispatch supported)</option>
              <option value="push">Push (historical logs only — dispatch unsupported)</option>
              <option value="whatsapp">WhatsApp (historical logs only — dispatch unsupported)</option>
            </select>
          </div>
        </div>
      </div>
      <p className="text-[11px] text-slate-500 -mt-3 px-1">
        {getReminderChannelFilterNotice()}
      </p>

      {/* Delivery History Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-500 flex flex-col items-center justify-center">
            <RefreshCcw className="w-8 h-8 animate-spin text-indigo-600 mb-3" />
            <p>Loading delivery history...</p>
          </div>
        ) : error ? (
          <div className="p-12 text-center text-rose-600 flex flex-col items-center justify-center">
            <AlertCircle className="w-8 h-8 mb-3" />
            <p className="font-semibold">{error}</p>
          </div>
        ) : filteredItems.length === 0 ? (
          historicalLoadWarning ? (
            <div className="p-12 text-center text-amber-800">
              <p className="text-base font-medium">
                Historical Firestore delivery logs could not be loaded.
              </p>
              <p className="text-sm text-amber-700 mt-1">
                No temporary in-memory mock records match the current filters, and historical records may still exist in Firestore.
              </p>
            </div>
          ) : (
            <div className="p-12 text-center text-slate-500">
              <p className="text-base font-medium">No reminder delivery logs found.</p>
              <p className="text-sm text-slate-400 mt-1">Mock dispatches and historical logs will appear here.</p>
            </div>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600 uppercase tracking-wider">
                  <th className="py-3 px-4">Channel & Ref</th>
                  <th className="py-3 px-4">Outcome</th>
                  <th className="py-3 px-4">Source & Attempt</th>
                  <th className="py-3 px-4">Appointment / Patient</th>
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Failure / Notes</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {filteredItems.map((item) => {
                  const isSuccess =
                    item.success || item.status === 'delivered' || item.status === 'simulated';
                  const isOutcomeUnknown = item.status === 'outcome_unknown';
                  const isFailed = !isSuccess && item.status === 'failed';
                  const canExecuteRetry =
                    !item.isAttempt && isFailed && item.canRetry !== false;

                  return (
                    <tr key={`${item.isAttempt ? 'att' : 'log'}-${item.id}`} className="hover:bg-slate-50/70 transition">
                      <td className="py-3.5 px-4 font-medium text-slate-900 flex items-center gap-2.5">
                        <div className="p-2 bg-slate-100 rounded-lg">
                          {getChannelIcon(item.channel)}
                        </div>
                        <div>
                          <span className="capitalize">{item.channel}</span>
                          <p className="text-xs text-slate-400 font-mono mt-0.5">
                            {item.providerReference ?? 'No provider ref'}
                          </p>
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {isSuccess ? (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {item.status === 'simulated'
                                ? 'Mock Dispatch Successful (Simulated Only)'
                                : item.status}
                            </span>
                            {item.status === 'simulated' && (
                              <p className="text-[10px] text-slate-500">No External Message Sent</p>
                            )}
                          </div>
                        ) : isOutcomeUnknown ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                            <AlertCircle className="w-3.5 h-3.5" />
                            Uncertain Outcome — Retry Blocked
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                            <XCircle className="w-3.5 h-3.5" />
                            {item.status}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-col gap-1 items-start">
                          <span className="text-slate-800 font-semibold text-xs">
                            {item.isAttempt
                              ? `Retry Attempt #${item.attemptNumber ?? 2}`
                              : `Initial Dispatch (${item.retryAttemptCount ?? 0}/${item.maxRetryAttempts ?? maxRetryPolicy} retries used)`}
                          </span>
                          {renderStorageBadge(item)}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="text-slate-900 font-mono text-xs">Apt: {item.appointmentId.slice(0, 12)}...</p>
                        <p className="text-slate-500 font-mono text-xs mt-0.5">Pat: {item.patientId.slice(0, 12)}...</p>
                      </td>
                      <td className="py-3.5 px-4 text-slate-500 text-xs">
                        {item.createdAt ? new Date(item.createdAt).toLocaleString() : 'N/A'}
                      </td>
                      <td className="py-3.5 px-4 text-xs">
                        {isFailed || isOutcomeUnknown ? (
                          <span className={`${isOutcomeUnknown ? 'text-amber-700' : 'text-rose-600'} font-medium`}>
                            {item.failureReasonCode ??
                              (isOutcomeUnknown ? 'RESERVATION_INTERRUPTED' : 'SIMULATED_PROVIDER_ERROR')}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        {item.isAttempt ? (
                          <span className="text-xs text-slate-400">
                            {item.status === 'outcome_unknown'
                              ? 'Outcome Unknown'
                              : item.canRetry === false && item.retryBlockedReason
                              ? getBlockedReasonLabel(item)
                              : 'Attempt Record'}
                          </span>
                        ) : canExecuteRetry ? (
                          <button
                            onClick={() => setRetryTarget(item)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-medium hover:bg-indigo-700 transition shadow-xs"
                          >
                            <RefreshCcw className="w-3.5 h-3.5" />
                            Retry ({(item.retryAttemptCount ?? 0) + 1}/{item.maxRetryAttempts ?? maxRetryPolicy})
                          </button>
                        ) : (
                          <button
                            disabled
                            title={getBlockedReasonLabel(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 text-slate-500 rounded-lg text-xs font-medium cursor-not-allowed border border-slate-200"
                          >
                            {getBlockedReasonLabel(item)}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {hasMoreHistorical && nextCursor && (
              <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex items-center justify-between text-xs text-slate-600">
                <span>Showing latest historical records ordered newest-first.</span>
                <button
                  type="button"
                  onClick={handleLoadMoreHistorical}
                  disabled={loadingMore}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 rounded-lg font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <RefreshCcw className={`w-3.5 h-3.5 ${loadingMore ? 'animate-spin' : ''}`} />
                  {loadingMore ? 'Loading older logs...' : 'Load Older Historical Logs'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Retry Confirmation Modal */}
      {retryTarget && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-slate-200 space-y-4">
            <div className="flex items-center gap-3">
              <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900">Confirm Mock Reminder Retry</h3>
                <p className="text-xs text-slate-500">
                  Retry {(retryTarget.retryAttemptCount ?? 0) + 1} of {retryTarget.maxRetryAttempts ?? maxRetryPolicy} permitted retries (Simulated Only — No External Message Sent)
                </p>
              </div>
            </div>

            <div className="bg-slate-50 rounded-xl p-4 text-sm text-slate-600 space-y-2 border border-slate-200">
              <p>
                You are about to retry simulating this failed <span className="font-semibold capitalize">{retryTarget.channel}</span> mock reminder.
              </p>
              <ul className="list-disc pl-5 text-xs text-slate-500 space-y-1">
                <li>Re-verifies explicit patient reminder consent (<code className="font-mono">reminderOptIn === true</code>).</li>
                <li>Confirms the patient is active and not archived (<code className="font-mono">recordStatus</code> &amp; <code className="font-mono">status</code>).</li>
                <li>Enforces single active retry lock and max {maxRetryPolicy}-retry cap per original delivery.</li>
                <li>Records an in-memory retry attempt without sending real external messages or altering historical Firestore logs.</li>
              </ul>
            </div>

            {retryResultMsg && (
              <div
                className={`p-3 rounded-xl text-xs font-medium ${
                  retryResultMsg.success
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                }`}
              >
                {retryResultMsg.text}
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setRetryTarget(null)}
                disabled={retrying}
                className="px-4 py-2 border border-slate-300 rounded-xl text-sm font-medium text-slate-700 hover:bg-slate-50 transition"
              >
                Cancel
              </button>
              <button
                onClick={handleExecuteRetry}
                disabled={retrying}
                className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-medium hover:bg-indigo-700 transition shadow-sm disabled:opacity-50"
              >
                {retrying && <RefreshCcw className="w-4 h-4 animate-spin" />}
                {retrying ? 'Retrying...' : 'Confirm Retry'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stale / Interrupted Reservation Resolution Confirmation Modal */}
      {resolveTarget && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="resolve-reservation-title"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-slate-200 space-y-4">
            <div className="flex items-center gap-3">
              <div className="p-3 bg-amber-50 text-amber-600 rounded-xl">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 id="resolve-reservation-title" className="text-lg font-bold text-slate-900">
                  Confirm Reservation Resolution
                </h3>
                <p className="text-xs text-slate-500 font-mono">
                  Log: {resolveTarget.originalLogId}
                </p>
              </div>
            </div>

            <div className="bg-amber-50/70 rounded-xl p-4 text-xs text-amber-950 space-y-2 border border-amber-200">
              <p className="font-semibold">Important Safety &amp; Audit Impact:</p>
              <ul className="list-disc pl-5 space-y-1 text-amber-900">
                <li>
                  Marks the parent delivery as <code className="font-mono font-semibold">outcome_unknown</code>.
                </li>
                <li>Permanently blocks further automatic or manual retries for this delivery.</li>
                <li>
                  Resolving <span className="font-semibold">does not prove delivery</span> and never converts an uncertain outcome into success.
                </li>
              </ul>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Resolution Classification
              </label>
              <select
                value={resolutionChoice}
                onChange={(e) => setResolutionChoice(e.target.value as 'stale' | 'interrupted')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                <option value="stale">Mark Stale (&gt;5m timeout)</option>
                <option value="interrupted">Mark Interrupted</option>
              </select>
            </div>

            {resolveResultMsg && (
              <div
                className={`p-3 rounded-xl text-xs font-medium ${
                  resolveResultMsg.success
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                }`}
              >
                {resolveResultMsg.text}
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setResolveTarget(null)}
                disabled={resolving}
                className="px-4 py-2 border border-slate-300 rounded-xl text-sm font-medium text-slate-700 hover:bg-slate-50 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmResolveReservation}
                disabled={resolving}
                className="inline-flex items-center gap-2 px-4 py-2 bg-amber-600 text-white rounded-xl text-sm font-medium hover:bg-amber-700 transition shadow-sm disabled:opacity-50"
              >
                {resolving && <RefreshCcw className="w-4 h-4 animate-spin" />}
                {resolving ? 'Resolving...' : 'Confirm & Mark outcome_unknown'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
