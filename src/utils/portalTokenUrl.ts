export interface PortalLocationLike {
  pathname: string;
  hash: string;
  search?: string;
}

export interface PortalHistoryWindowLike {
  location: PortalLocationLike;
  history: {
    replaceState: (data: unknown, unused: string, url?: string | URL | null) => void;
  };
}

export const PORTAL_PATH = '/portal';

export function isPortalPath(pathname: string): boolean {
  return pathname === PORTAL_PATH || pathname === `${PORTAL_PATH}/`;
}

export function isValidPortalTokenFormat(token: unknown): token is string {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(token);
}

/**
 * Reads an invitation token strictly from `window.location.hash` (`#token=RAW_TOKEN`).
 * Query parameters are intentionally ignored so tokens are never accepted from `?token=`.
 */
export function extractPortalTokenFromHash(hash: string): string {
  if (typeof hash !== 'string' || !hash.startsWith('#')) {
    return '';
  }
  const fragment = hash.slice(1).trim();
  if (!fragment) return '';

  const params = new URLSearchParams(fragment);
  const raw = params.get('token');
  return typeof raw === 'string' ? raw.trim() : '';
}

export function readPortalRouteFromLocation(locationLike: PortalLocationLike): {
  active: boolean;
  token: string;
} {
  if (!isPortalPath(locationLike.pathname)) {
    return { active: false, token: '' };
  }
  return {
    active: true,
    token: extractPortalTokenFromHash(locationLike.hash),
  };
}

/**
 * Immediately clears URL fragments (and any stray query parameters) from the browser
 * address bar without reloading or pushing a new history entry.
 */
export function clearPortalTokenFromAddressBar(win: PortalHistoryWindowLike): boolean {
  if (!isPortalPath(win.location.pathname)) {
    return false;
  }
  const hasFragment = Boolean(win.location.hash);
  const hasQuery = Boolean(win.location.search);
  if (!hasFragment && !hasQuery) {
    return false;
  }
  win.history.replaceState({}, '', PORTAL_PATH);
  return true;
}

/**
 * Builds the shareable patient URL strictly from the backend-provided `portalUrl`
 * (which uses `/portal#token=...`), never constructing query parameters.
 */
export function buildPortalShareUrl(origin: string, backendPortalUrl: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const normalizedPath = backendPortalUrl.startsWith('/')
    ? backendPortalUrl
    : `/${backendPortalUrl}`;
  return `${cleanOrigin}${normalizedPath}`;
}

export const JOIN_PATH = '/join';

export function isJoinPath(pathname: string): boolean {
  return pathname === JOIN_PATH || pathname === `${JOIN_PATH}/`;
}

export function readJoinRouteFromLocation(locationLike: PortalLocationLike): {
  active: boolean;
  token: string;
} {
  if (!isJoinPath(locationLike.pathname)) {
    return { active: false, token: '' };
  }
  return {
    active: true,
    token: extractPortalTokenFromHash(locationLike.hash),
  };
}

export function clearJoinTokenFromAddressBar(win: PortalHistoryWindowLike): boolean {
  if (!isJoinPath(win.location.pathname)) {
    return false;
  }
  const hasFragment = Boolean(win.location.hash);
  const hasQuery = Boolean(win.location.search);
  if (!hasFragment && !hasQuery) {
    return false;
  }
  win.history.replaceState({}, '', JOIN_PATH);
  return true;
}

export function buildJoinShareUrl(origin: string, backendJoinUrl: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const normalizedPath = backendJoinUrl.startsWith('/')
    ? backendJoinUrl
    : `/${backendJoinUrl}`;
  return `${cleanOrigin}${normalizedPath}`;
}

