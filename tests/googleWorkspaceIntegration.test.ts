import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  CALENDAR_SCOPES,
  CONTACTS_SCOPES,
  WORKSPACE_SCOPES,
  clearWorkspaceAccessToken,
  clearWorkspaceServiceToken,
  getWorkspaceAccessToken,
  getWorkspaceServiceToken,
  setWorkspaceAccessToken,
  setWorkspaceServiceToken,
  subscribeWorkspaceAccessToken,
  subscribeWorkspaceServiceToken,
} from '../src/utils/workspaceTokenStore';
import {
  WorkspaceApiError,
  isWorkspaceAuthError,
} from '../src/services/workspaceApiError';
import {
  addMinutesToDateTime,
  buildFollowUpEventDraft,
  createGoogleCalendarEvent,
  deleteGoogleCalendarEvent,
  listGoogleCalendarEvents,
  listGoogleCalendars,
  parseTimeLabelTo24Hour,
  updateGoogleCalendarEvent,
} from '../src/services/googleCalendarService';
import {
  createGoogleContact,
  deleteGoogleContact,
  getContactDisplayName,
  getMyGoogleProfile,
  getPrimaryEmail,
  getPrimaryOrganization,
  getPrimaryPhone,
  listDirectoryPeople,
  listGoogleContacts,
  listOtherContacts,
  searchGoogleContacts,
  updateGoogleContact,
} from '../src/services/googleContactsService';
import type { Appointment } from '../src/types';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Google Workspace OAuth Token Store', () => {
  it('registers only minimized, feature-specific Contacts and Calendar scopes', () => {
    assert.deepEqual(CALENDAR_SCOPES, [
      'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      'https://www.googleapis.com/auth/calendar.events',
    ]);
    assert.deepEqual(CONTACTS_SCOPES, [
      'https://www.googleapis.com/auth/contacts',
      'https://www.googleapis.com/auth/contacts.other.readonly',
      'https://www.googleapis.com/auth/directory.readonly',
    ]);
    assert.equal(WORKSPACE_SCOPES.length, 5);
    assert.equal(new Set(WORKSPACE_SCOPES).size, 5);

    const removedBroadOrUnusedScopes = [
      'https://www.googleapis.com/auth/calendar',
      'https://www.googleapis.com/auth/calendar.acls',
      'https://www.googleapis.com/auth/calendar.acls.readonly',
      'https://www.googleapis.com/auth/calendar.app.created',
      'https://www.googleapis.com/auth/calendar.calendarlist',
      'https://www.googleapis.com/auth/calendar.calendars',
      'https://www.googleapis.com/auth/calendar.calendars.readonly',
      'https://www.googleapis.com/auth/calendar.events.freebusy',
      'https://www.googleapis.com/auth/calendar.events.owned',
      'https://www.googleapis.com/auth/calendar.events.owned.readonly',
      'https://www.googleapis.com/auth/calendar.events.public.readonly',
      'https://www.googleapis.com/auth/calendar.events.readonly',
      'https://www.googleapis.com/auth/calendar.freebusy',
      'https://www.googleapis.com/auth/calendar.readonly',
      'https://www.googleapis.com/auth/calendar.settings.readonly',
      'https://www.googleapis.com/auth/contacts.readonly',
      'https://www.googleapis.com/auth/user.addresses.read',
      'https://www.googleapis.com/auth/user.birthday.read',
      'https://www.googleapis.com/auth/user.emails.read',
      'https://www.googleapis.com/auth/user.gender.read',
      'https://www.googleapis.com/auth/user.organization.read',
      'https://www.googleapis.com/auth/user.phonenumbers.read',
    ];
    for (const removed of removedBroadOrUnusedScopes) {
      assert.equal(
        WORKSPACE_SCOPES.includes(removed),
        false,
        `Unnecessary scope must stay removed: ${removed}`
      );
    }
  });

  it('keeps ordinary Google Sign-In free of Workspace scopes and separates on-demand providers', () => {
    const firebaseTs = fs.readFileSync(
      path.join(process.cwd(), 'src/firebase.ts'),
      'utf8'
    );
    const authViewTsx = fs.readFileSync(
      path.join(process.cwd(), 'src/components/AuthView.tsx'),
      'utf8'
    );
    const joinViewTsx = fs.readFileSync(
      path.join(process.cwd(), 'src/components/JoinClinicView.tsx'),
      'utf8'
    );

    assert.doesNotMatch(firebaseTs, /googleProvider\.addScope\(/);
    assert.match(firebaseTs, /googleCalendarProvider\.addScope\(/);
    assert.match(firebaseTs, /googleContactsProvider\.addScope\(/);
    assert.match(firebaseTs, /reauthenticateWithPopup/);
    assert.doesNotMatch(authViewTsx, /setWorkspaceAccessToken\(/);
    assert.doesNotMatch(authViewTsx, /googleCalendarProvider|googleContactsProvider/);
    assert.doesNotMatch(joinViewTsx, /googleCalendarProvider|googleContactsProvider/);
  });

  it('stores, isolates by service, notifies, and clears access tokens strictly in memory', () => {
    const events: Array<string | null> = [];
    const calEvents: Array<string | null> = [];
    const unsubscribe = subscribeWorkspaceAccessToken((token) => events.push(token));
    const unsubCal = subscribeWorkspaceServiceToken('calendar', (token) =>
      calEvents.push(token)
    );

    clearWorkspaceAccessToken();
    assert.equal(getWorkspaceAccessToken(), null);
    assert.equal(getWorkspaceServiceToken('calendar'), null);
    assert.equal(getWorkspaceServiceToken('contacts'), null);

    setWorkspaceAccessToken('  ya29.test-token  ');
    assert.equal(getWorkspaceAccessToken(), 'ya29.test-token');
    assert.equal(getWorkspaceServiceToken('calendar'), null);
    assert.equal(getWorkspaceServiceToken('contacts'), null);

    setWorkspaceServiceToken('calendar', 'ya29.cal-token');
    assert.equal(getWorkspaceServiceToken('calendar'), 'ya29.cal-token');
    assert.equal(getWorkspaceServiceToken('contacts'), null);

    setWorkspaceServiceToken('contacts', 'ya29.contacts-token');
    assert.equal(getWorkspaceServiceToken('contacts'), 'ya29.contacts-token');

    clearWorkspaceServiceToken('calendar');
    assert.equal(getWorkspaceServiceToken('calendar'), null);
    assert.equal(getWorkspaceServiceToken('contacts'), 'ya29.contacts-token');

    setWorkspaceAccessToken('ya29.test-token'); // no duplicate notify
    clearWorkspaceAccessToken();
    assert.equal(getWorkspaceAccessToken(), null);
    assert.equal(getWorkspaceServiceToken('calendar'), null);
    assert.equal(getWorkspaceServiceToken('contacts'), null);

    unsubscribe();
    unsubCal();
    setWorkspaceAccessToken('ya29.after-unsub');
    assert.equal(getWorkspaceAccessToken(), 'ya29.after-unsub');
    clearWorkspaceAccessToken();

    assert.deepEqual(events, ['ya29.test-token', null]);
    assert.deepEqual(calEvents, ['ya29.cal-token', null]);
  });
});

describe('Google Calendar API Service', () => {
  it('sends Bearer authorization and sorts primary calendar first', async () => {
    let seenAuth = '';
    const mockFetch: typeof fetch = async (_url, init) => {
      seenAuth = new Headers(init?.headers).get('Authorization') || '';
      return makeJsonResponse({
        items: [
          { id: 'team', summary: 'Team Schedule', primary: false },
          { id: 'primary', summary: 'Dr. Primary', primary: true },
        ],
      });
    };

    const calendars = await listGoogleCalendars('tok-123', mockFetch);
    assert.equal(seenAuth, 'Bearer tok-123');
    assert.equal(calendars[0].id, 'primary');
    assert.equal(calendars[1].id, 'team');
  });

  it('throws typed UNAUTHENTICATED error on missing token or HTTP 401', async () => {
    await assert.rejects(
      () => listGoogleCalendars(null),
      (err: unknown) => isWorkspaceAuthError(err) && (err as WorkspaceApiError).status === 401
    );

    const mock401: typeof fetch = async () =>
      makeJsonResponse({ error: { message: 'Invalid Credentials' } }, 401);
    await assert.rejects(
      () => listGoogleCalendarEvents('expired-tok', { calendarId: 'primary' }, mock401),
      (err: unknown) =>
        isWorkspaceAuthError(err) &&
        (err as WorkspaceApiError).message === 'Invalid Credentials'
    );
  });

  it('throws typed FORBIDDEN error on HTTP 403', async () => {
    const mock403: typeof fetch = async () =>
      makeJsonResponse({ error: { message: 'Insufficient Permission' } }, 403);
    await assert.rejects(
      () => listGoogleCalendars('tok', mock403),
      (err: unknown) =>
        err instanceof WorkspaceApiError && err.code === 'FORBIDDEN' && err.status === 403
    );
  });

  it('creates, updates, and deletes events with URL-encoded paths', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const mockFetch: typeof fetch = async (url, init) => {
      calls.push({
        url: String(url),
        method: init?.method || 'GET',
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      return makeJsonResponse({
        id: 'evt-1',
        summary: 'Follow-Up',
        start: { dateTime: '2026-12-21T10:00:00Z' },
        end: { dateTime: '2026-12-21T10:30:00Z' },
      });
    };

    await createGoogleCalendarEvent(
      'tok',
      'clinic@group.calendar.google.com',
      {
        summary: 'Follow-Up Visit',
        startDate: '2026-12-21',
        startTime: '10:00',
        endDate: '2026-12-21',
        endTime: '10:30',
        timeZone: 'UTC',
      },
      mockFetch
    );
    await updateGoogleCalendarEvent(
      'tok',
      'clinic@group.calendar.google.com',
      'evt/1',
      {
        summary: 'Follow-Up Visit Updated',
        startDate: '2026-12-21',
        startTime: '11:00',
        endDate: '2026-12-21',
        endTime: '11:30',
        timeZone: 'UTC',
      },
      mockFetch
    );
    await deleteGoogleCalendarEvent(
      'tok',
      'clinic@group.calendar.google.com',
      'evt/1',
      mockFetch
    );

    assert.equal(calls[0].method, 'POST');
    assert.ok(calls[0].url.includes('clinic%40group.calendar.google.com/events'));
    assert.equal(calls[1].method, 'PATCH');
    assert.ok(calls[1].url.endsWith('/events/evt%2F1'));
    assert.equal(calls[2].method, 'DELETE');
  });

  it('builds a 30-minute draft from a MediFollow appointment', () => {
    assert.equal(parseTimeLabelTo24Hour('2:15 PM'), '14:15');
    assert.equal(parseTimeLabelTo24Hour('12:00 AM'), '00:00');
    assert.deepEqual(addMinutesToDateTime('2026-12-21', '23:45', 30), {
      date: '2026-12-22',
      time: '00:15',
    });

    const apt: Appointment = {
      id: 'APT-1',
      patientId: 'P-1',
      patientName: 'Test Patient',
      doctorName: 'Dr. Test',
      date: '2026-12-22',
      time: '10:30 AM',
      type: 'Routine Follow-Up',
      repeatFrequency: 'Monthly',
      status: 'Scheduled',
      reminderStatus: 'Scheduled',
      notes: 'Bring recent log',
    };
    const draft = buildFollowUpEventDraft(apt, 'Asia/Kolkata', 'Suite 4');
    assert.equal(draft.startTime, '10:30');
    assert.equal(draft.endTime, '11:00');
    assert.equal(draft.location, 'Suite 4');
    assert.equal(draft.timeZone, 'Asia/Kolkata');
  });
});

describe('Google Contacts (People API) Service', () => {
  it('fetches profile, connections, search results, other contacts, and directory', async () => {
    const samplePerson = {
      resourceName: 'people/c123',
      etag: 'etag-1',
      names: [{ displayName: 'Jordan Lee', givenName: 'Jordan', familyName: 'Lee' }],
      emailAddresses: [{ value: 'jordan@example.com' }],
      phoneNumbers: [{ value: '+1 555 0199' }],
      organizations: [{ name: 'Clinic Care', title: 'Coordinator' }],
    };

    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (url) => {
      const s = String(url);
      requestedUrls.push(s);
      if (s.includes('/people/me?')) return makeJsonResponse(samplePerson);
      if (s.includes('/connections?'))
        return makeJsonResponse({ connections: [samplePerson], totalPeople: 1 });
      if (s.includes(':searchContacts?'))
        return makeJsonResponse({ results: [{ person: samplePerson }] });
      if (s.includes('/otherContacts?'))
        return makeJsonResponse({ otherContacts: [samplePerson] });
      if (s.includes(':listDirectoryPeople?'))
        return makeJsonResponse({ people: [samplePerson] });
      return makeJsonResponse({}, 404);
    };

    const profile = await getMyGoogleProfile('tok', mockFetch);
    assert.equal(getContactDisplayName(profile), 'Jordan Lee');
    assert.equal(getPrimaryEmail(profile), 'jordan@example.com');
    assert.equal(getPrimaryPhone(profile), '+1 555 0199');
    assert.equal(getPrimaryOrganization(profile), 'Coordinator · Clinic Care');

    const { contacts } = await listGoogleContacts('tok', {}, mockFetch);
    assert.equal(contacts.length, 1);

    const searched = await searchGoogleContacts('tok', 'Jordan', mockFetch);
    assert.equal(searched.length, 1);

    const others = await listOtherContacts('tok', mockFetch);
    assert.equal(others.length, 1);

    const directory = await listDirectoryPeople('tok', mockFetch);
    assert.equal(directory.length, 1);

    const profileUrl = requestedUrls.find((u) => u.includes('/people/me?')) ?? '';
    assert.equal(
      profileUrl.endsWith('/people/me?personFields=names,emailAddresses'),
      true
    );
  });

  it('creates, updates with etag, and deletes contacts safely', async () => {
    const mockFetch: typeof fetch = async (_url, init) => {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      return makeJsonResponse({
        resourceName: 'people/c999',
        etag: 'etag-999',
        names: [{ givenName: 'Alex' }],
      });
    };

    const created = await createGoogleContact('tok', { givenName: 'Alex' }, mockFetch);
    assert.equal(created.resourceName, 'people/c999');

    await assert.rejects(() =>
      updateGoogleContact('tok', 'people/c999', undefined, { givenName: 'Alex' }, mockFetch)
    );

    const updated = await updateGoogleContact(
      'tok',
      'people/c999',
      'etag-999',
      { givenName: 'Alex', familyName: 'Kim' },
      mockFetch
    );
    assert.equal(updated.etag, 'etag-999');

    await deleteGoogleContact('tok', 'people/c999', mockFetch);
  });

  it('enforces in-memory token safety and confirmation dialogs in UI files', () => {
    const filesToCheck = [
      'src/utils/workspaceTokenStore.ts',
      'src/services/googleCalendarService.ts',
      'src/services/googleContactsService.ts',
      'src/components/GoogleCalendarView.tsx',
      'src/components/GoogleContactsView.tsx',
      'src/components/GoogleWorkspaceConnectBanner.tsx',
    ];
    for (const rel of filesToCheck) {
      const raw = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      const content = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      assert.equal(
        /\b(localStorage|sessionStorage)\b/.test(content),
        false,
        `${rel} must not persist OAuth tokens in browser storage`
      );
      assert.equal(
        /window\.(alert|confirm|open)\(/.test(content),
        false,
        `${rel} must not use window.alert/confirm/open`
      );
    }

    const calView = fs.readFileSync(
      path.join(process.cwd(), 'src/components/GoogleCalendarView.tsx'),
      'utf8'
    );
    const contactsView = fs.readFileSync(
      path.join(process.cwd(), 'src/components/GoogleContactsView.tsx'),
      'utf8'
    );
    assert.ok(calView.includes('<ConfirmDialog'));
    assert.ok(contactsView.includes('<ConfirmDialog'));
  });
});
