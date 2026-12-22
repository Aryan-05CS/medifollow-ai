import type { Appointment } from '../types';
import { workspaceFetchJson } from './workspaceApiError';

const CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';

export interface GoogleCalendarSummary {
  id: string;
  summary: string;
  description?: string;
  timeZone?: string;
  primary?: boolean;
  accessRole?: string;
  backgroundColor?: string;
}

export interface GoogleCalendarDateTime {
  dateTime?: string;
  date?: string;
  timeZone?: string;
}

export interface GoogleCalendarAttendee {
  email: string;
  displayName?: string;
  responseStatus?: string;
}

export interface GoogleCalendarEvent {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  start: GoogleCalendarDateTime;
  end: GoogleCalendarDateTime;
  attendees?: GoogleCalendarAttendee[];
  creator?: { email?: string; displayName?: string };
}

export interface CalendarEventInput {
  summary: string;
  description?: string;
  location?: string;
  startDate: string; // YYYY-MM-DD
  startTime: string; // HH:mm (24h)
  endDate: string;   // YYYY-MM-DD
  endTime: string;   // HH:mm (24h)
  timeZone: string;
  attendeeEmails?: string[];
}

export async function listGoogleCalendars(
  accessToken: string | null | undefined,
  fetchImpl: typeof fetch = fetch
): Promise<GoogleCalendarSummary[]> {
  const url = `${CALENDAR_API_BASE}/users/me/calendarList?minAccessRole=reader`;
  const data = await workspaceFetchJson<{ items?: GoogleCalendarSummary[] }>(
    url,
    accessToken,
    { method: 'GET' },
    fetchImpl
  );
  const items = Array.isArray(data?.items) ? data.items : [];
  return [...items].sort((a, b) => {
    if (Boolean(a.primary) !== Boolean(b.primary)) return a.primary ? -1 : 1;
    return (a.summary || '').localeCompare(b.summary || '');
  });
}

export async function listGoogleCalendarEvents(
  accessToken: string | null | undefined,
  options: {
    calendarId?: string;
    timeMin?: string;
    timeMax?: string;
    query?: string;
    maxResults?: number;
  } = {},
  fetchImpl: typeof fetch = fetch
): Promise<GoogleCalendarEvent[]> {
  const calendarId = encodeURIComponent(options.calendarId || 'primary');
  const params = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(options.maxResults ?? 50),
  });
  if (options.timeMin) params.set('timeMin', options.timeMin);
  if (options.timeMax) params.set('timeMax', options.timeMax);
  if (options.query?.trim()) params.set('q', options.query.trim());

  const url = `${CALENDAR_API_BASE}/calendars/${calendarId}/events?${params.toString()}`;
  const data = await workspaceFetchJson<{ items?: GoogleCalendarEvent[] }>(
    url,
    accessToken,
    { method: 'GET' },
    fetchImpl
  );
  return Array.isArray(data?.items) ? data.items : [];
}

function buildEventPayload(input: CalendarEventInput) {
  const summary = input.summary.trim();
  if (!summary) {
    throw new Error('Event title is required.');
  }
  if (!input.startDate || !input.startTime || !input.endDate || !input.endTime) {
    throw new Error('Event start and end date/time are required.');
  }

  const startLocal = `${input.startDate}T${input.startTime}:00`;
  const endLocal = `${input.endDate}T${input.endTime}:00`;
  if (endLocal <= startLocal) {
    throw new Error('Event end time must be after start time.');
  }

  const attendees = (input.attendeeEmails ?? [])
    .map((email) => email.trim())
    .filter(Boolean)
    .map((email) => ({ email }));

  return {
    summary,
    description: input.description?.trim() || undefined,
    location: input.location?.trim() || undefined,
    start: {
      dateTime: startLocal,
      timeZone: input.timeZone,
    },
    end: {
      dateTime: endLocal,
      timeZone: input.timeZone,
    },
    ...(attendees.length > 0 ? { attendees } : {}),
  };
}

export async function createGoogleCalendarEvent(
  accessToken: string | null | undefined,
  calendarId: string,
  input: CalendarEventInput,
  fetchImpl: typeof fetch = fetch
): Promise<GoogleCalendarEvent> {
  const encodedCalendarId = encodeURIComponent(calendarId || 'primary');
  const payload = buildEventPayload(input);
  const url = `${CALENDAR_API_BASE}/calendars/${encodedCalendarId}/events`;
  return workspaceFetchJson<GoogleCalendarEvent>(
    url,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    fetchImpl
  );
}

export async function updateGoogleCalendarEvent(
  accessToken: string | null | undefined,
  calendarId: string,
  eventId: string,
  input: CalendarEventInput,
  fetchImpl: typeof fetch = fetch
): Promise<GoogleCalendarEvent> {
  if (!eventId.trim()) {
    throw new Error('Event ID is required for update.');
  }
  const encodedCalendarId = encodeURIComponent(calendarId || 'primary');
  const encodedEventId = encodeURIComponent(eventId.trim());
  const payload = buildEventPayload(input);
  const url = `${CALENDAR_API_BASE}/calendars/${encodedCalendarId}/events/${encodedEventId}`;
  return workspaceFetchJson<GoogleCalendarEvent>(
    url,
    accessToken,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
    fetchImpl
  );
}

export async function deleteGoogleCalendarEvent(
  accessToken: string | null | undefined,
  calendarId: string,
  eventId: string,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  if (!eventId.trim()) {
    throw new Error('Event ID is required for deletion.');
  }
  const encodedCalendarId = encodeURIComponent(calendarId || 'primary');
  const encodedEventId = encodeURIComponent(eventId.trim());
  const url = `${CALENDAR_API_BASE}/calendars/${encodedCalendarId}/events/${encodedEventId}`;
  await workspaceFetchJson<void>(
    url,
    accessToken,
    { method: 'DELETE' },
    fetchImpl
  );
}

/** Parse "10:30 AM" / "2:15 PM" / "14:00" into 24h "HH:mm". */
export function parseTimeLabelTo24Hour(timeLabel: string): string {
  const trimmed = timeLabel.trim();
  const match12 = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (match12) {
    let hour = Number(match12[1]);
    const minute = match12[2];
    const period = match12[3].toUpperCase();
    if (period === 'PM' && hour < 12) hour += 12;
    if (period === 'AM' && hour === 12) hour = 0;
    return `${String(hour).padStart(2, '0')}:${minute}`;
  }
  const match24 = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (match24) {
    const hour = Math.min(23, Math.max(0, Number(match24[1])));
    return `${String(hour).padStart(2, '0')}:${match24[2]}`;
  }
  return '09:00';
}

export function addMinutesToDateTime(
  dateStr: string,
  time24: string,
  minutesToAdd: number
): { date: string; time: string } {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = time24.split(':').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1, hh || 9, mm || 0));
  dt.setUTCMinutes(dt.getUTCMinutes() + minutesToAdd);
  const nextDate = dt.toISOString().slice(0, 10);
  const nextTime = dt.toISOString().slice(11, 16);
  return { date: nextDate, time: nextTime };
}

export function buildFollowUpEventDraft(
  appointment: Appointment,
  clinicTimezone: string,
  clinicLocation?: string
): CalendarEventInput {
  const startTime = parseTimeLabelTo24Hour(appointment.time);
  const end = addMinutesToDateTime(appointment.date, startTime, 30);
  const noteLines = [
    `MediFollow AI Follow-Up (${appointment.type})`,
    `Patient: ${appointment.patientName}`,
    `Clinician: ${appointment.doctorName}`,
    appointment.notes ? `Notes: ${appointment.notes}` : '',
    '',
    'Prototype clinic coordination record. Do not store sensitive clinical details here.',
  ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''));

  return {
    summary: `${appointment.type}: ${appointment.patientName}`,
    description: noteLines.join('\n'),
    location: clinicLocation?.trim() || '',
    startDate: appointment.date,
    startTime,
    endDate: end.date,
    endTime: end.time,
    timeZone: clinicTimezone,
    attendeeEmails: [],
  };
}

export function formatCalendarEventTimeRange(event: GoogleCalendarEvent): string {
  if (event.start.date && !event.start.dateTime) {
    return `${event.start.date} · All day`;
  }
  const startIso = event.start.dateTime;
  const endIso = event.end.dateTime;
  if (!startIso) return 'Time not specified';

  try {
    const start = new Date(startIso);
    const end = endIso ? new Date(endIso) : null;
    const dateLabel = start.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const startLabel = start.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
    if (end && !Number.isNaN(end.getTime())) {
      const endLabel = end.toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
      });
      return `${dateLabel} · ${startLabel} – ${endLabel}`;
    }
    return `${dateLabel} · ${startLabel}`;
  } catch {
    return startIso;
  }
}
