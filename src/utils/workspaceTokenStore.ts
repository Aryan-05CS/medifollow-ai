/**
 * In-memory store for active Google Workspace OAuth access tokens.
 *
 * Security invariants:
 * - Only the minimum required Calendar and Contacts scopes are declared.
 * - Scopes are separated by feature so Calendar and Contacts are requested
 *   individually and on demand (never during ordinary Firebase Google Sign-In).
 * - Tokens are kept strictly in JavaScript heap memory and are NEVER persisted
 *   to localStorage, sessionStorage, cookies, or Firestore.
 * - Clearing on sign-out or auth-state loss guarantees clean session teardown.
 */

export type WorkspaceService = 'calendar' | 'contacts';

export const CALENDAR_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];

export const CONTACTS_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/contacts',
  'https://www.googleapis.com/auth/contacts.other.readonly',
  'https://www.googleapis.com/auth/directory.readonly',
];

export const WORKSPACE_SCOPES: readonly string[] = [
  ...CONTACTS_SCOPES,
  ...CALENDAR_SCOPES,
];

type TokenListener = (token: string | null) => void;

const serviceTokens: Record<WorkspaceService, string | null> = {
  calendar: null,
  contacts: null,
};

const serviceListeners: Record<WorkspaceService, Set<TokenListener>> = {
  calendar: new Set<TokenListener>(),
  contacts: new Set<TokenListener>(),
};

let cachedAccessToken: string | null = null;
const listeners = new Set<TokenListener>();

function normalizeToken(token: string | null): string | null {
  return typeof token === 'string' && token.trim() ? token.trim() : null;
}

function notifyListeners(set: Set<TokenListener>, value: string | null): void {
  set.forEach((listener) => {
    try {
      listener(value);
    } catch {
      // Ignore subscriber errors during token broadcast
    }
  });
}

export function getWorkspaceServiceToken(service: WorkspaceService): string | null {
  return serviceTokens[service];
}

export function setWorkspaceServiceToken(
  service: WorkspaceService,
  token: string | null
): void {
  const normalized = normalizeToken(token);
  if (serviceTokens[service] === normalized) return;
  serviceTokens[service] = normalized;
  notifyListeners(serviceListeners[service], normalized);
}

export function clearWorkspaceServiceToken(service: WorkspaceService): void {
  setWorkspaceServiceToken(service, null);
}

export function subscribeWorkspaceServiceToken(
  service: WorkspaceService,
  listener: TokenListener
): () => void {
  serviceListeners[service].add(listener);
  return () => {
    serviceListeners[service].delete(listener);
  };
}

export function getWorkspaceAccessToken(): string | null {
  return cachedAccessToken;
}

export function setWorkspaceAccessToken(token: string | null): void {
  const normalized = normalizeToken(token);
  if (cachedAccessToken === normalized) return;
  cachedAccessToken = normalized;
  notifyListeners(listeners, cachedAccessToken);
}

export function clearWorkspaceAccessToken(): void {
  clearWorkspaceServiceToken('calendar');
  clearWorkspaceServiceToken('contacts');
  setWorkspaceAccessToken(null);
}

export function subscribeWorkspaceAccessToken(listener: TokenListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
