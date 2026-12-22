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
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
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
