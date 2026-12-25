import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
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
  type WorkspaceService,
} from './utils/workspaceTokenStore';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

// Ordinary Firebase Google Sign-In provider: intentionally requests NO Calendar or Contacts scopes.
export const googleProvider = new GoogleAuthProvider();

// Separate least-privilege providers invoked only when the user explicitly connects a feature.
export const googleCalendarProvider = new GoogleAuthProvider();
CALENDAR_SCOPES.forEach((scope) => {
  googleCalendarProvider.addScope(scope);
});

export const googleContactsProvider = new GoogleAuthProvider();
CONTACTS_SCOPES.forEach((scope) => {
  googleContactsProvider.addScope(scope);
});

export {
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
  type WorkspaceService,
};

async function connectGoogleWorkspaceService(
  service: WorkspaceService,
  provider: GoogleAuthProvider,
  featureLabel: string
): Promise<string> {
  let result;
  try {
    result = auth.currentUser
      ? await reauthenticateWithPopup(auth.currentUser, provider)
      : await signInWithPopup(auth, provider);
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code ?? '')
        : '';
    if (code === 'auth/user-mismatch') {
      throw new Error(
        `Please select the same Google account you used to sign in to MediFollow AI to connect ${featureLabel}.`
      );
    }
    throw error;
  }

  if (!result.user.emailVerified) {
    clearWorkspaceAccessToken();
    await signOut(auth);
    throw new Error(
      'Your Google account email must be verified to access clinic records and Google Workspace.'
    );
  }
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken ?? null;
  if (!accessToken) {
    throw new Error(
      `Google did not return an OAuth access token. Please try again and grant ${featureLabel} permission.`
    );
  }
  setWorkspaceServiceToken(service, accessToken);
  return accessToken;
}

export async function connectGoogleCalendar(): Promise<string> {
  return connectGoogleWorkspaceService(
    'calendar',
    googleCalendarProvider,
    'Google Calendar'
  );
}

export async function connectGoogleContacts(): Promise<string> {
  return connectGoogleWorkspaceService(
    'contacts',
    googleContactsProvider,
    'Google Contacts'
  );
}

if (typeof window !== 'undefined') {
  onAuthStateChanged(auth, (user) => {
    if (!user || !user.emailVerified) {
      clearWorkspaceAccessToken();
    }
  });
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  code?: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    isAuthenticated: boolean;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
  };
}

export function sanitizeErrorText(raw: string, maxLength = 240): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\b/g, '[REDACTED_TOKEN]')
    .replace(
      /\b(password|passcode|refresh[_-]?token|id[_-]?token|access[_-]?token|api[_-]?key|authorization|secret)\s*([:=])\s*[^\s,;]+/gi,
      '$1$2[REDACTED]'
    )
    .replace(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/(?:\+?\d[\d\s\-()]{7,}\d)/g, '[REDACTED_PHONE]')
    .split(/\r?\n/)[0]
    .trim()
    .slice(0, maxLength);
}

export function buildSafeFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  user: { emailVerified?: boolean | null; isAnonymous?: boolean | null } | null
): FirestoreErrorInfo {
  const rawMessage = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  const rawCode =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  const safeCode = /^[a-zA-Z0-9_/-]{1,64}$/.test(rawCode) ? rawCode : undefined;
  const safePath = typeof path === 'string' ? sanitizeErrorText(path, 160) : null;

  return {
    error: sanitizeErrorText(rawMessage) || 'Firestore operation failed.',
    ...(safeCode ? { code: safeCode } : {}),
    authInfo: {
      isAuthenticated: Boolean(user),
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
    },
    operationType,
    path: safePath,
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo = buildSafeFirestoreErrorInfo(
    error,
    operationType,
    path,
    auth.currentUser
      ? {
          emailVerified: auth.currentUser.emailVerified,
          isAnonymous: auth.currentUser.isAnonymous,
        }
      : null
  );
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration. Firestore client is offline.');
      return false;
    }
    // Permission denied on /test/connection proves the Firestore server is reachable
    return true;
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}
