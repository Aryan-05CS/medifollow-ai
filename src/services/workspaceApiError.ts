export type WorkspaceErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'API_ERROR'
  | 'NETWORK';

export class WorkspaceApiError extends Error {
  public readonly status: number;
  public readonly code: WorkspaceErrorCode;

  constructor(message: string, status: number, code: WorkspaceErrorCode) {
    super(message);
    this.name = 'WorkspaceApiError';
    this.status = status;
    this.code = code;
  }
}

export function isWorkspaceAuthError(error: unknown): boolean {
  return error instanceof WorkspaceApiError && error.code === 'UNAUTHENTICATED';
}

export function requireBearerToken(accessToken: string | null | undefined): string {
  const token = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (!token) {
    throw new WorkspaceApiError(
      'Google Workspace session is not connected. Please connect this feature with Google to grant the required permission.',
      401,
      'UNAUTHENTICATED'
    );
  }
  return token;
}

async function extractGoogleErrorMessage(
  response: Response,
  fallback: string
): Promise<string> {
  try {
    const payload = (await response.json()) as {
      error?: { message?: string; status?: string };
    };
    const apiMessage = payload?.error?.message;
    if (typeof apiMessage === 'string' && apiMessage.trim()) {
      return apiMessage.trim();
    }
  } catch {
    // Non-JSON error body
  }
  return fallback;
}

export async function workspaceFetchJson<T>(
  url: string,
  accessToken: string | null | undefined,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch
): Promise<T> {
  const token = requireBearerToken(accessToken);

  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      headers,
    });
  } catch (err) {
    const msg =
      err instanceof Error && err.message
        ? `Network error contacting Google Workspace API: ${err.message}`
        : 'Network error contacting Google Workspace API.';
    throw new WorkspaceApiError(msg, 0, 'NETWORK');
  }

  if (!response.ok) {
    const defaultMsg =
      response.status === 401
        ? 'Your Google Workspace access token has expired or is invalid. Please reconnect with Google.'
        : response.status === 403
          ? 'Google Workspace denied access to this resource. Check that the required permission is granted and the API is enabled.'
          : response.status === 404
            ? 'The requested Google Workspace item was not found.'
            : `Google Workspace request failed (HTTP ${response.status}).`;

    const message = await extractGoogleErrorMessage(response, defaultMsg);
    const code: WorkspaceErrorCode =
      response.status === 401
        ? 'UNAUTHENTICATED'
        : response.status === 403
          ? 'FORBIDDEN'
          : response.status === 404
            ? 'NOT_FOUND'
            : 'API_ERROR';
    throw new WorkspaceApiError(message, response.status, code);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  if (!text) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}
