import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CalendarPlus,
  Clock,
  ExternalLink,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Appointment } from '../types';
import {
  clearWorkspaceServiceToken,
  connectGoogleCalendar,
  getWorkspaceServiceToken,
  subscribeWorkspaceServiceToken,
} from '../firebase';
import {
  CalendarEventInput,
  GoogleCalendarEvent,
  GoogleCalendarSummary,
  buildFollowUpEventDraft,
  createGoogleCalendarEvent,
  deleteGoogleCalendarEvent,
  formatCalendarEventTimeRange,
  listGoogleCalendarEvents,
  listGoogleCalendars,
  updateGoogleCalendarEvent,
} from '../services/googleCalendarService';
import { isWorkspaceAuthError } from '../services/workspaceApiError';
import { ConfirmDialog } from './ConfirmDialog';
import { GoogleWorkspaceConnectBanner } from './GoogleWorkspaceConnectBanner';

interface GoogleCalendarViewProps {
  appointments: Appointment[];
  clinicTimezone: string;
  clinicLocation?: string;
  todayIso: string;
  onActionFeedback?: (type: 'success' | 'error', message: string) => void;
}

type DateRangeDays = 7 | 30 | 90;

interface EventEditorState {
  mode: 'create' | 'edit';
  eventId?: string;
  summary: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  location: string;
  description: string;
  attendeeEmail: string;
}

function getLocalTimeFromIso(iso: string | undefined, fallbackDate: string, fallbackTime: string) {
  if (!iso) return { date: fallbackDate, time: fallbackTime };
  const datePart = iso.slice(0, 10);
  const timeMatch = iso.match(/T(\d{2}:\d{2})/);
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : fallbackDate,
    time: timeMatch ? timeMatch[1] : fallbackTime,
  };
}

function createEmptyEditor(todayIso: string): EventEditorState {
  return {
    mode: 'create',
    summary: '',
    startDate: todayIso,
    startTime: '09:00',
    endDate: todayIso,
    endTime: '09:30',
    location: '',
    description: '',
    attendeeEmail: '',
  };
}

export const GoogleCalendarView: React.FC<GoogleCalendarViewProps> = ({
  appointments,
  clinicTimezone,
  clinicLocation = '',
  todayIso,
  onActionFeedback,
}) => {
  const [accessToken, setAccessToken] = useState<string | null>(() =>
    getWorkspaceServiceToken('calendar')
  );
  const [tokenExpired, setTokenExpired] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  const [calendars, setCalendars] = useState<GoogleCalendarSummary[]>([]);
  const [selectedCalendarId, setSelectedCalendarId] = useState<string>('primary');
  const [events, setEvents] = useState<GoogleCalendarEvent[]>([]);
  const [rangeDays, setRangeDays] = useState<DateRangeDays>(30);
  const [searchQuery, setSearchQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');

  const [loadingCalendars, setLoadingCalendars] = useState(false);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const [editor, setEditor] = useState<EventEditorState | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);

  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    tone: 'primary' | 'danger';
    action: () => Promise<void>;
  } | null>(null);
  const [isMutating, setIsMutating] = useState(false);

  useEffect(() => {
    return subscribeWorkspaceServiceToken('calendar', (nextToken) => {
      setAccessToken(nextToken);
      if (nextToken) {
        setTokenExpired(false);
        setConnectError(null);
      }
    });
  }, []);

  const handleAuthFailure = useCallback((err: unknown) => {
    if (isWorkspaceAuthError(err)) {
      clearWorkspaceServiceToken('calendar');
      setTokenExpired(true);
      setConnectError(
        err instanceof Error
          ? err.message
          : 'Your Google Calendar session expired. Please reconnect.'
      );
      return true;
    }
    return false;
  }, []);

  const handleConnect = async () => {
    setConnectError(null);
    setIsConnecting(true);
    try {
      const token = await connectGoogleCalendar();
      setAccessToken(token);
      setTokenExpired(false);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to connect to Google Calendar.';
      setConnectError(msg);
    } finally {
      setIsConnecting(false);
    }
  };

  const loadCalendars = useCallback(
    async (token: string) => {
      setLoadingCalendars(true);
      setApiError(null);
      try {
        const list = await listGoogleCalendars(token);
        setCalendars(list);
        if (list.length > 0) {
          setSelectedCalendarId((prev) =>
            prev && list.some((c) => c.id === prev)
              ? prev
              : list.find((c) => c.primary)?.id ?? list[0].id
          );
        }
      } catch (err) {
        if (!handleAuthFailure(err)) {
          setApiError(
            err instanceof Error ? err.message : 'Failed to load Google Calendars.'
          );
        }
      } finally {
        setLoadingCalendars(false);
      }
    },
    [handleAuthFailure]
  );

  const loadEvents = useCallback(
    async (token: string, calendarId: string, days: DateRangeDays, query: string) => {
      setLoadingEvents(true);
      setApiError(null);
      try {
        const now = new Date();
        const max = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
        const list = await listGoogleCalendarEvents(token, {
          calendarId,
          timeMin: now.toISOString(),
          timeMax: max.toISOString(),
          query,
          maxResults: 50,
        });
        setEvents(list);
      } catch (err) {
        if (!handleAuthFailure(err)) {
          setApiError(
            err instanceof Error ? err.message : 'Failed to load Google Calendar events.'
          );
        }
      } finally {
        setLoadingEvents(false);
      }
    },
    [handleAuthFailure]
  );

  useEffect(() => {
    if (!accessToken) {
      setCalendars([]);
      setEvents([]);
      return;
    }
    void loadCalendars(accessToken);
  }, [accessToken, loadCalendars]);

  useEffect(() => {
    if (!accessToken || !selectedCalendarId) return;
    void loadEvents(accessToken, selectedCalendarId, rangeDays, appliedQuery);
  }, [accessToken, selectedCalendarId, rangeDays, appliedQuery, loadEvents]);

  const upcomingClinicAppointments = useMemo(() => {
    return appointments
      .filter((a) => a.status === 'Scheduled' || a.status === 'Overdue')
      .slice(0, 6);
  }, [appointments]);

  const selectedCalendarName = useMemo(() => {
    return (
      calendars.find((c) => c.id === selectedCalendarId)?.summary || 'Primary Calendar'
    );
  }, [calendars, selectedCalendarId]);

  const openEditEvent = (event: GoogleCalendarEvent) => {
    const start = getLocalTimeFromIso(
      event.start.dateTime ?? event.start.date,
      todayIso,
      '09:00'
    );
    const end = getLocalTimeFromIso(
      event.end.dateTime ?? event.end.date,
      start.date,
      '09:30'
    );
    setEditorError(null);
    setEditor({
      mode: 'edit',
      eventId: event.id,
      summary: event.summary || '',
      startDate: start.date,
      startTime: start.time,
      endDate: end.date,
      endTime: end.time,
      location: event.location || '',
      description: event.description || '',
      attendeeEmail: event.attendees?.[0]?.email || '',
    });
  };

  const openDraftFromAppointment = (appointment: Appointment) => {
    const draft = buildFollowUpEventDraft(appointment, clinicTimezone, clinicLocation);
    setEditorError(null);
    setEditor({
      mode: 'create',
      summary: draft.summary,
      startDate: draft.startDate,
      startTime: draft.startTime,
      endDate: draft.endDate,
      endTime: draft.endTime,
      location: draft.location || '',
      description: draft.description || '',
      attendeeEmail: '',
    });
  };

  const handleEditorSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editor || !accessToken) return;
    setEditorError(null);

    if (!editor.summary.trim()) {
      setEditorError('Event title is required.');
      return;
    }
    const startLocal = `${editor.startDate}T${editor.startTime}:00`;
    const endLocal = `${editor.endDate}T${editor.endTime}:00`;
    if (endLocal <= startLocal) {
      setEditorError('End date and time must be after start date and time.');
      return;
    }

    const input: CalendarEventInput = {
      summary: editor.summary.trim(),
      startDate: editor.startDate,
      startTime: editor.startTime,
      endDate: editor.endDate,
      endTime: editor.endTime,
      location: editor.location.trim(),
      description: editor.description.trim(),
      timeZone: clinicTimezone,
      attendeeEmails: editor.attendeeEmail.trim()
        ? [editor.attendeeEmail.trim()]
        : [],
    };

    const isEdit = editor.mode === 'edit' && Boolean(editor.eventId);
    const targetEventId = editor.eventId;

    setConfirmState({
      title: isEdit ? 'Update Google Calendar Event' : 'Create Google Calendar Event',
      message: isEdit
        ? `Save changes to "${input.summary}" on calendar "${selectedCalendarName}" (${input.startDate} ${input.startTime} – ${input.endTime})?`
        : `Add "${input.summary}" to your Google Calendar "${selectedCalendarName}" on ${input.startDate} (${input.startTime} – ${input.endTime})?`,
      confirmLabel: isEdit ? 'Save Changes' : 'Create Event',
      tone: 'primary',
      action: async () => {
        setIsMutating(true);
        try {
          if (isEdit && targetEventId) {
            await updateGoogleCalendarEvent(
              accessToken,
              selectedCalendarId,
              targetEventId,
              input
            );
            onActionFeedback?.('success', `Updated "${input.summary}" in Google Calendar.`);
          } else {
            await createGoogleCalendarEvent(accessToken, selectedCalendarId, input);
            onActionFeedback?.('success', `Created "${input.summary}" in Google Calendar.`);
          }
          setEditor(null);
          setConfirmState(null);
          await loadEvents(accessToken, selectedCalendarId, rangeDays, appliedQuery);
        } catch (err) {
          setConfirmState(null);
          if (!handleAuthFailure(err)) {
            const msg =
              err instanceof Error ? err.message : 'Unable to save Google Calendar event.';
            setEditorError(msg);
            onActionFeedback?.('error', msg);
          }
        } finally {
          setIsMutating(false);
        }
      },
    });
  };

  const handleRequestDeleteEvent = (event: GoogleCalendarEvent) => {
    if (!accessToken) return;
    const label = event.summary || 'Untitled event';
    setConfirmState({
      title: 'Delete Google Calendar Event',
      message: `Permanently delete "${label}" from Google Calendar "${selectedCalendarName}"? This cannot be undone.`,
      confirmLabel: 'Delete Event',
      tone: 'danger',
      action: async () => {
        setIsMutating(true);
        try {
          await deleteGoogleCalendarEvent(accessToken, selectedCalendarId, event.id);
          setConfirmState(null);
          onActionFeedback?.('success', `Deleted "${label}" from Google Calendar.`);
          await loadEvents(accessToken, selectedCalendarId, rangeDays, appliedQuery);
        } catch (err) {
          setConfirmState(null);
          if (!handleAuthFailure(err)) {
            const msg =
              err instanceof Error ? err.message : 'Unable to delete calendar event.';
            setApiError(msg);
            onActionFeedback?.('error', msg);
          }
        } finally {
          setIsMutating(false);
        }
      },
    });
  };

  if (!accessToken) {
    return (
      <div className="py-4">
        <GoogleWorkspaceConnectBanner
          title={
            tokenExpired
              ? 'Reconnect Your Google Calendar'
              : 'Connect Google Calendar'
          }
          description="View your real Google Calendar schedule, create or update follow-up events, and remove events with confirmation. MediFollow AI never writes to your calendar automatically."
          isExpired={tokenExpired}
          isConnecting={isConnecting}
          error={connectError}
          connectLabel="Connect Google Calendar"
          permissionNote="Requests only calendar list viewing and event management permissions."
          onConnect={() => void handleConnect()}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-teal-700 shrink-0" aria-hidden="true" />
            <label htmlFor="gc-calendar-select" className="sr-only">
              Select Google Calendar
            </label>
            <select
              id="gc-calendar-select"
              value={selectedCalendarId}
              disabled={loadingCalendars}
              onChange={(e) => setSelectedCalendarId(e.target.value)}
              className="px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 max-w-[260px]"
            >
              {calendars.length === 0 ? (
                <option value="primary">Primary Calendar</option>
              ) : (
                calendars.map((cal) => (
                  <option key={cal.id} value={cal.id}>
                    {cal.summary}
                    {cal.primary ? ' (Primary)' : ''}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex items-center bg-slate-100 rounded-lg p-0.5 border border-slate-200">
            {([7, 30, 90] as DateRangeDays[]).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => setRangeDays(days)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  rangeDays === days
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {days}d
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setAppliedQuery(searchQuery.trim());
            }}
            className="flex items-center gap-1.5"
          >
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search events..."
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg w-44 sm:w-52 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
            {appliedQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setAppliedQuery('');
                }}
                className="px-2 py-1.5 text-xs text-slate-600 hover:text-slate-900"
              >
                Clear
              </button>
            )}
          </form>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() =>
              void loadEvents(accessToken, selectedCalendarId, rangeDays, appliedQuery)
            }
            disabled={loadingEvents}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingEvents ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setEditorError(null);
              setEditor(createEmptyEditor(todayIso));
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>New Event</span>
          </button>
        </div>
      </div>

      {apiError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-xl"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" aria-hidden="true" />
            <span>{apiError}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                void loadEvents(accessToken, selectedCalendarId, rangeDays, appliedQuery)
              }
              className="px-3 py-1.5 font-medium text-rose-800 bg-white border border-rose-200 rounded-lg hover:bg-rose-100/60"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => void handleConnect()}
              className="px-3 py-1.5 font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800"
            >
              Reconnect
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        {/* Upcoming Events List */}
        <section className="xl:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {selectedCalendarName}
              </h2>
              <p className="text-[11px] text-slate-500">
                Upcoming events for the next {rangeDays} days
                {appliedQuery ? ` matching "${appliedQuery}"` : ''}
              </p>
            </div>
            <span className="text-xs font-mono text-slate-500">
              {loadingEvents ? 'Loading...' : `${events.length} event${events.length === 1 ? '' : 's'}`}
            </span>
          </div>

          {loadingEvents ? (
            <div className="p-5 space-y-3" aria-busy="true">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="p-4 border border-slate-100 rounded-lg animate-pulse space-y-2"
                >
                  <div className="h-3.5 w-48 bg-slate-200 rounded" />
                  <div className="h-3 w-64 bg-slate-100 rounded" />
                </div>
              ))}
            </div>
          ) : events.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Calendar className="w-8 h-8 text-slate-300 mx-auto" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-700">
                No upcoming events found
              </p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                {appliedQuery
                  ? 'Try clearing your search filter or extending the date range.'
                  : 'Create a new event or draft one from a scheduled clinic follow-up.'}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {events.map((event) => (
                <li
                  key={event.id}
                  className="px-5 py-4 hover:bg-slate-50/70 transition-colors flex flex-col sm:flex-row sm:items-start justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-semibold text-slate-900 truncate">
                        {event.summary || '(Untitled Event)'}
                      </h3>
                      {event.htmlLink && (
                        <a
                          href={event.htmlLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 hover:underline"
                        >
                          <span>Open</span>
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                        <span>{formatCalendarEventTimeRange(event)}</span>
                      </span>
                      {event.location && (
                        <span className="inline-flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                          <span className="truncate max-w-[220px]">{event.location}</span>
                        </span>
                      )}
                    </div>
                    {event.description && (
                      <p className="text-xs text-slate-500 line-clamp-2 whitespace-pre-line pt-0.5">
                        {event.description}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditEvent(event)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
                    >
                      <Pencil className="w-3 h-3" aria-hidden="true" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRequestDeleteEvent(event)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-white border border-rose-200 rounded-lg hover:bg-rose-50 transition-colors"
                    >
                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Clinic Follow-Ups Quick Draft Panel */}
        <aside className="bg-white border border-slate-200 rounded-xl overflow-hidden self-start">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">
              Add Clinic Follow-Up
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Select a scheduled MediFollow follow-up to draft a calendar event. Nothing
              is sent until you confirm.
            </p>
          </div>
          {upcomingClinicAppointments.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No scheduled or overdue follow-ups in this clinic yet.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {upcomingClinicAppointments.map((apt) => (
                <li key={apt.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      {apt.patientName}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {apt.date} · {apt.time} · {apt.type}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openDraftFromAppointment(apt)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100/70 transition-colors whitespace-nowrap shrink-0"
                  >
                    <CalendarPlus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Draft</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>

      {/* Create / Edit Event Modal */}
      {editor && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="gc-editor-title"
        >
          <form
            onSubmit={handleEditorSubmit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-lg shadow-xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 id="gc-editor-title" className="text-sm font-semibold text-slate-900">
                {editor.mode === 'edit' ? 'Edit Calendar Event' : 'New Calendar Event'}
              </h2>
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100"
                aria-label="Close event editor"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
              {editorError && (
                <div className="p-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg">
                  {editorError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Event Title <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  value={editor.summary}
                  onChange={(e) => setEditor({ ...editor, summary: e.target.value })}
                  placeholder="e.g., Care Coordination Follow-Up"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Start Date
                  </label>
                  <input
                    type="date"
                    value={editor.startDate}
                    onChange={(e) =>
                      setEditor({
                        ...editor,
                        startDate: e.target.value,
                        endDate:
                          editor.endDate < e.target.value ? e.target.value : editor.endDate,
                      })
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Start Time
                  </label>
                  <input
                    type="time"
                    value={editor.startTime}
                    onChange={(e) => setEditor({ ...editor, startTime: e.target.value })}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    End Date
                  </label>
                  <input
                    type="date"
                    value={editor.endDate}
                    onChange={(e) => setEditor({ ...editor, endDate: e.target.value })}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    End Time
                  </label>
                  <input
                    type="time"
                    value={editor.endTime}
                    onChange={(e) => setEditor({ ...editor, endTime: e.target.value })}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Location <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <input
                  type="text"
                  value={editor.location}
                  onChange={(e) => setEditor({ ...editor, location: e.target.value })}
                  placeholder="Clinic room or video link"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Attendee Email <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <input
                  type="email"
                  value={editor.attendeeEmail}
                  onChange={(e) => setEditor({ ...editor, attendeeEmail: e.target.value })}
                  placeholder="colleague@example.com"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Description <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <textarea
                  rows={3}
                  value={editor.description}
                  onChange={(e) => setEditor({ ...editor, description: e.target.value })}
                  placeholder="Avoid patient names, contact details, or medical information."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 resize-none"
                />
              </div>

              <p className="text-[11px] text-slate-500">
                Time zone: <span className="font-mono">{clinicTimezone}</span>. Avoid patient
                names, phone numbers, emails, or clinical notes in event titles or descriptions.
                You will be asked to confirm before saving to Google Calendar.
              </p>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800"
              >
                {editor.mode === 'edit' ? 'Review & Save' : 'Review & Create'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        message={confirmState?.message ?? ''}
        confirmLabel={confirmState?.confirmLabel ?? 'Confirm'}
        tone={confirmState?.tone ?? 'primary'}
        isBusy={isMutating}
        onConfirm={() => {
          if (confirmState) void confirmState.action();
        }}
        onCancel={() => {
          if (!isMutating) setConfirmState(null);
        }}
      />
    </div>
  );
};
