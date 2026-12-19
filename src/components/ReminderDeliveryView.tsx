import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  AlertCircle,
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

interface ReminderDeliveryViewProps {
  clinicId: string;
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

export const ReminderDeliveryView: React.FC<ReminderDeliveryViewProps> = ({
  clinicId,
}) => {
  const [logs, setLogs] = useState<DeliveryLogItem[]>([]);
  const [attempts, setAttempts] = useState<DeliveryLogItem[]>([]);
  const [maxRetryPolicy, setMaxRetryPolicy] = useState<number>(2);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('All');
  const [channelFilter, setChannelFilter] = useState('All');
  const [retryTarget, setRetryTarget] = useState<DeliveryLogItem | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryResultMsg, setRetryResultMsg] = useState<{ success: boolean; text: string } | null>(null);

  const fetchLogs = useCallback(async () => {
    if (!clinicId) return;
    setLoading(true);
    setError(null);
    try {
      const user = auth.currentUser;
      if (!user) {
        throw new Error('You must be signed in.');
      }
      const idToken = await user.getIdToken();

      const res = await fetch(`/api/reminders/logs?clinicId=${encodeURIComponent(clinicId)}`, {
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Failed to load reminder delivery logs.');
      }
      const data = await res.json();
      setLogs(data.logs ?? []);
      setAttempts(data.attempts ?? []);
      if (typeof data.policy?.maxRetryAttempts === 'number') {
        setMaxRetryPolicy(data.policy.maxRetryAttempts);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [clinicId]);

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

  const metrics = useMemo(() => {
    const total = combinedItems.length;
    const successful = combinedItems.filter(
      (item) => item.success || item.status === 'delivered' || item.status === 'simulated'
    ).length;
    const failed = combinedItems.filter((item) => !item.success && item.status === 'failed').length;
    const uncertain = combinedItems.filter((item) => item.status === 'outcome_unknown').length;
    const simulated = combinedItems.filter((item) => item.status === 'simulated').length;
    return { total, successful, failed, uncertain, simulated };
  }, [combinedItems]);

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
        throw new Error('You must be signed in.');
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
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || 'Failed to retry reminder delivery.');
      }
      setRetryResultMsg({
        success: Boolean(data.success),
        text: data.success
          ? 'Mock reminder successfully re-dispatched!'
          : data.message || 'Retry attempt failed or outcome is uncertain.',
      });
      await fetchLogs();
      setTimeout(() => {
        setRetryTarget(null);
        setRetryResultMsg(null);
      }, 2000);
    } catch (err) {
      setRetryResultMsg({
        success: false,
        text: err instanceof Error ? err.message : String(err),
      });
      await fetchLogs();
    } finally {
      setRetrying(false);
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
            Monitor mock reminder dispatches, historical delivery logs, and policy-bounded retries with live consent checks.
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
            Mock-Only Delivery & Server-Authoritative In-Memory Trust Boundary
          </p>
          <p className="text-amber-800 leading-relaxed">
            This environment uses <span className="font-semibold">MockReminderAdapter</span> only (no real email, SMS, WhatsApp, or push providers are connected). Direct client writes to Firestore delivery logs, retry attempts, and reservations are denied by security rules; existing historical logs remain read-only in Firestore, while new mock dispatches and retry attempts are stored in server-authoritative memory and are lost on server restart or across multiple instances.
          </p>
          <p className="text-amber-900 font-medium flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 text-amber-700 shrink-0" />
            Retry Policy: Maximum {maxRetryPolicy} retry attempts per original failed delivery (up to {maxRetryPolicy + 1} total attempts). Retries are permanently blocked once a delivery succeeds, reaches the cap, or records an uncertain (<code className="font-mono">outcome_unknown</code>) state.
          </p>
        </div>
      </div>

      {/* Summary Metrics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Total Records</p>
            <p className="text-2xl font-bold text-slate-900 mt-1">{metrics.total}</p>
          </div>
          <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl">
            <Send className="w-6 h-6" />
          </div>
        </div>
        <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Simulated / Delivered</p>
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
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <span className="text-sm font-medium text-slate-700">Channel:</span>
          <select
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value)}
            className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="All">All Channels</option>
            <option value="email">Email</option>
            <option value="sms">SMS</option>
            <option value="push">Push</option>
            <option value="whatsapp">WhatsApp</option>
          </select>
        </div>
      </div>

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
          <div className="p-12 text-center text-slate-500">
            <p className="text-base font-medium">No reminder delivery logs found.</p>
            <p className="text-sm text-slate-400 mt-1">Mock dispatches and historical logs will appear here.</p>
          </div>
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
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {item.status === 'simulated' ? 'Simulated (Mock)' : item.status}
                          </span>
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
                  Retry {(retryTarget.retryAttemptCount ?? 0) + 1} of {retryTarget.maxRetryAttempts ?? maxRetryPolicy} permitted retries
                </p>
              </div>
            </div>

            <div className="bg-slate-50 rounded-xl p-4 text-sm text-slate-600 space-y-2 border border-slate-200">
              <p>
                You are about to retry sending this failed <span className="font-semibold capitalize">{retryTarget.channel}</span> mock reminder.
              </p>
              <ul className="list-disc pl-5 text-xs text-slate-500 space-y-1">
                <li>Re-verifies explicit patient reminder consent (<code className="font-mono">reminderOptIn === true</code>).</li>
                <li>Confirms the patient is active and not archived (<code className="font-mono">recordStatus</code> &amp; <code className="font-mono">status</code>).</li>
                <li>Enforces single active retry lock and max {maxRetryPolicy}-retry cap per original delivery.</li>
                <li>Records an in-memory retry attempt without altering historical Firestore logs.</li>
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
    </div>
  );
};
