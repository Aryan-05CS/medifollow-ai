import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { HttpFirestoreRestClient, type FirestoreRestClient } from './server/firestoreRest.ts';
import {
  PortalServiceError,
  createPortalInvitation,
  dismissPortalSubmission,
  getPortalInvitationStatus,
  hashPortalToken,
  importPortalSubmission,
  isValidRawTokenFormat,
  listPendingPortalSubmissionsPage,
  resolvePortalSession,
  revokePortalInvitation,
  submitPortalCheckIn,
} from './server/portalService.ts';
import { SlidingWindowRateLimiter } from './server/rateLimit.ts';
import {
  acceptStaffInvitation,
  createStaffInvitation,
  listTeamOverview,
  reactivateTeamMember,
  revokeStaffInvitation,
  revokeTeamMember,
  updateTeamMemberRole,
  validateStaffJoinSession,
} from './server/staffService.ts';
import { type ReminderDeliveryAdapter, MockReminderAdapter } from './server/reminderAdapter.ts';
import {
  dispatchAppointmentReminder,
  listClinicReminderLogs,
  retryReminderDelivery,
  resolveStaleReservation,
  InMemoryRetryManager,
  defaultRetryManager,
} from './server/reminderDispatcher.ts';

const require = createRequire(import.meta.url);
const firebaseConfig = require('./firebase-applet-config.json') as {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId?: string;
};

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAuth(adminApp);

const defaultRestClient = new HttpFirestoreRestClient({
  projectId: firebaseConfig.projectId,
  databaseId: firebaseConfig.firestoreDatabaseId,
  apiKey: firebaseConfig.apiKey,
});

const defaultReminderAdapter = new MockReminderAdapter();

export interface VerifiedClinicianToken {
  uid: string;
  email_verified?: boolean;
  email?: string;
  name?: string;
}

export interface PortalAppDependencies {
  restClient?: FirestoreRestClient;
  reminderAdapter?: ReminderDeliveryAdapter;
  retryManager?: InMemoryRetryManager;
  verifyIdToken?: (idToken: string) => Promise<VerifiedClinicianToken>;
  isProduction?: boolean;
  limiters?: {
    clinicActionLimiter?: SlidingWindowRateLimiter;
    publicSessionIpLimiter?: SlidingWindowRateLimiter;
    publicSubmitIpLimiter?: SlidingWindowRateLimiter;
    publicTokenLimiter?: SlidingWindowRateLimiter;
  };
}

function getClientIp(req: express.Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function sendRateLimitExceeded(res: express.Response, retryAfterSeconds: number) {
  res.setHeader('Retry-After', String(retryAfterSeconds));
  return res.status(429).json({
    code: 'RATE_LIMIT_EXCEEDED',
    error: 'Too many requests. Please wait a moment and try again.',
  });
}

export function redactServerLogText(raw: string, maxLength = 240): string {
  const sanitized = raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, '[REDACTED_JWT]')
    .replace(
      /((?:password|passcode|id_?token|access_?token|refresh_?token|api_?key|authorization|secret)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1[REDACTED]'
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, '[REDACTED_PHONE]')
    .replace(/[\r\n]+/g, ' ')
    .trim();

  if (sanitized.length <= maxLength) return sanitized;
  return `${sanitized.slice(0, maxLength)}...`;
}

export function buildContentSecurityPolicy(isProduction: boolean): string {
  const directives = [
    "default-src 'self'",
    isProduction
      ? "script-src 'self' https://apis.google.com"
      : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://apis.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https://lh3.googleusercontent.com",
    isProduction
      ? "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://accounts.google.com https://fonts.googleapis.com https://fonts.gstatic.com"
      : "connect-src 'self' ws: wss: https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://accounts.google.com https://fonts.googleapis.com https://fonts.gstatic.com",
    "frame-src 'self' https://*.firebaseapp.com https://*.web.app https://accounts.google.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
  return directives.join('; ');
}

function handlePortalRouteError(res: express.Response, err: unknown) {
  if (err instanceof PortalServiceError) {
    return res.status(err.statusCode).json({
      code: err.code,
      error: err.message,
    });
  }

  // Log only safe error summary (never headers, tokens, keys, emails, or request bodies)
  const safeName =
    err instanceof Error && /^[a-zA-Z0-9_]{1,64}$/.test(err.name) ? err.name : 'Error';
  const rawCode =
    err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  const safeCode = /^[a-zA-Z0-9_/-]{1,64}$/.test(rawCode) ? rawCode : 'UNKNOWN_ERROR';
  const safeMsg = redactServerLogText(err instanceof Error ? err.message : 'Unknown error');
  console.error('Portal API error:', safeName, safeCode, safeMsg);
  return res.status(500).json({
    code: 'INTERNAL_ERROR',
    error: 'Unable to process request right now.',
  });
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function createPortalApp(deps: PortalAppDependencies = {}): express.Express {
  const restClient = deps.restClient ?? defaultRestClient;
  const isProduction = deps.isProduction ?? process.env.NODE_ENV === 'production';
  const cspHeaderValue = buildContentSecurityPolicy(isProduction);
  // Starter Tier compatibility: omit checkRevoked=true because token revocation checks
  // require IAM + Identity Toolkit API access that is unavailable on Google-hosted
  // Starter Tier projects (verified in Phase 8A: auth/internal-error on project 930165755703).
  // verifyIdToken(token) still verifies the Firebase JWT signature, issuer, audience, and expiry
  // locally against Google's public certificates. Immediate clinic access revocation is enforced
  // on every protected request via active membership checks (status === 'active').
  const verifyIdToken =
    deps.verifyIdToken ?? ((token: string) => adminAuth.verifyIdToken(token));

  /**
   * STARTER TIER RATE-LIMITING LIMITATION:
   * In-memory sliding-window limiters protect the Express endpoints against burst traffic
   * from a single Node instance, but on Firebase Starter Tier without Cloud Armor or Cloud Functions,
   * they cannot stop an attacker from calling firestore.googleapis.com directly using the public
   * Firebase Web API key, nor do buckets synchronize across scaled server instances.
   * Firestore Security Rules enforce schema validation, expiration, revocation, and write-once
   * preconditions on all direct REST requests.
   */
  const clinicActionLimiter =
    deps.limiters?.clinicActionLimiter ??
    new SlidingWindowRateLimiter({ windowMs: 15 * 60 * 1000, maxRequests: 60 });

  const publicSessionIpLimiter =
    deps.limiters?.publicSessionIpLimiter ??
    new SlidingWindowRateLimiter({ windowMs: 15 * 60 * 1000, maxRequests: 40 });

  const publicSubmitIpLimiter =
    deps.limiters?.publicSubmitIpLimiter ??
    new SlidingWindowRateLimiter({ windowMs: 15 * 60 * 1000, maxRequests: 15 });

  const publicTokenLimiter =
    deps.limiters?.publicTokenLimiter ??
    new SlidingWindowRateLimiter({ windowMs: 15 * 60 * 1000, maxRequests: 20 });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Security headers for all routes and APIs (placed before body parser so 400/413 responses carry headers).
  // NOTE: frame-ancestors is intentionally omitted pending exact Google AI Studio preview parent origin verification
  // so the embedded preview iframe is not blocked.
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', cspHeaderValue);
    const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (isProduction && (req.secure || forwardedProto === 'https')) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use('/api/portal', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use('/api/team', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use('/api/reminders', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use(express.json({ limit: '32kb' }));

  // Reject malformed or oversized JSON cleanly without leaking stack traces
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (
        err &&
        typeof err === 'object' &&
        (err as { type?: string }).type === 'entity.too.large'
      ) {
        return res.status(413).json({
          code: 'PAYLOAD_TOO_LARGE',
          error: 'Request payload exceeds the maximum allowed size.',
        });
      }
      if (err instanceof SyntaxError && 'body' in err) {
        return res.status(400).json({
          code: 'INVALID_JSON',
          error: 'Malformed JSON request body.',
        });
      }
      return next(err);
    }
  );

  // Minimal unauthenticated liveness check (does not touch Firestore or expose config/secrets)
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ ok: true });
  });

  interface AuthenticatedClinician {
    uid: string;
    emailVerified: boolean;
    email: string;
    name: string;
    idToken: string;
  }

  type AuthVerificationResult =
    | { ok: true; caller: AuthenticatedClinician }
    | { ok: false; status: 401; code: 'UNAUTHENTICATED'; error: string }
    | { ok: false; status: 503; code: 'AUTH_SERVICE_UNAVAILABLE'; error: string };

  const TOKEN_INVALID_CODES = new Set([
    'auth/argument-error',
    'auth/invalid-id-token',
    'auth/id-token-revoked',
    'auth/user-disabled',
    'auth/user-not-found',
  ]);

  function classifyVerifyIdTokenError(
    err: unknown,
    unauthenticatedMessage: string
  ): Exclude<AuthVerificationResult, { ok: true }> {
    const rawCode =
      err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : '';

    if (rawCode === 'auth/id-token-expired') {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        error: 'Firebase authentication token has expired. Please sign in again.',
      };
    }

    if (TOKEN_INVALID_CODES.has(rawCode)) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        error: unauthenticatedMessage,
      };
    }

    // Log only a safe code/classification (never tokens, headers, bodies, or patient data).
    const safeCode = /^[a-zA-Z0-9_/-]{1,64}$/.test(rawCode) ? rawCode : 'UNKNOWN_AUTH_ERROR';
    console.error('Auth verification infrastructure error:', safeCode);
    return {
      ok: false,
      status: 503,
      code: 'AUTH_SERVICE_UNAVAILABLE',
      error: 'Authentication service is temporarily unavailable. Please try again shortly.',
    };
  }

  async function authenticateClinician(
    req: express.Request,
    unauthenticatedMessage = 'Valid Firebase authentication token is required.'
  ): Promise<AuthVerificationResult> {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        error: unauthenticatedMessage,
      };
    }
    const idToken = authHeader.slice(7).trim();
    if (!idToken) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        error: unauthenticatedMessage,
      };
    }

    try {
      const decoded = await verifyIdToken(idToken);
      if (!decoded || typeof decoded.uid !== 'string' || !decoded.uid) {
        return {
          ok: false,
          status: 401,
          code: 'UNAUTHENTICATED',
          error: unauthenticatedMessage,
        };
      }
      return {
        ok: true,
        caller: {
          uid: decoded.uid,
          emailVerified: decoded.email_verified === true,
          email: typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '',
          name: typeof decoded.name === 'string' ? decoded.name.trim() : '',
          idToken,
        },
      };
    } catch (err) {
      return classifyVerifyIdTokenError(err, unauthenticatedMessage);
    }
  }

  async function requireVerifiedClinician(
    req: express.Request,
    res: express.Response,
    options?: {
      unauthenticatedMessage?: string;
      emailNotVerifiedMessage?: string;
    }
  ): Promise<AuthenticatedClinician | null> {
    const authResult = await authenticateClinician(
      req,
      options?.unauthenticatedMessage ?? 'Valid Firebase authentication token is required.'
    );
    if (!authResult.ok) {
      res.status(authResult.status).json({
        code: authResult.code,
        error: authResult.error,
      });
      return null;
    }
    if (!authResult.caller.emailVerified) {
      res.status(403).json({
        code: 'EMAIL_NOT_VERIFIED',
        error: options?.emailNotVerifiedMessage ?? 'Verified email is required.',
      });
      return null;
    }
    return authResult.caller;
  }

  // Authenticated Clinic Route: Create Invitation
  app.post('/api/portal/invitations', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res, {
      emailNotVerifiedMessage:
        'Verified email is required before creating patient invitations.',
    });
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }

    const allowedCreateKeys = new Set(['clinicId', 'patientId', 'appointmentId', 'expiresAt']);
    if (Object.keys(req.body).some((key) => !allowedCreateKeys.has(key))) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in invitation request.',
      });
    }

    try {
      const { clinicId, patientId, appointmentId, expiresAt } = req.body;
      const result = await createPortalInvitation(restClient, {
        clinicId: String(clinicId ?? ''),
        patientId: String(patientId ?? ''),
        appointmentId: String(appointmentId ?? ''),
        expiresAt: String(expiresAt ?? ''),
        uid: caller.uid,
        idToken: caller.idToken,
      });
      return res.status(201).json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Clinic Route: Revoke Invitation
  app.post('/api/portal/invitations/:invitationId/revoke', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    if (Object.keys(req.body).some((key) => key !== 'clinicId')) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in revocation request.',
      });
    }

    try {
      const result = await revokePortalInvitation(restClient, {
        clinicId: String(req.body.clinicId ?? ''),
        invitationId: String(req.params.invitationId ?? ''),
        uid: caller.uid,
        idToken: caller.idToken,
      });
      return res.json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Clinic Route: Check Invitation Status
  app.get('/api/portal/invitations/:invitationId/status', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    try {
      const clinicId = typeof req.query.clinicId === 'string' ? req.query.clinicId : '';
      const result = await getPortalInvitationStatus(restClient, {
        clinicId,
        invitationId: String(req.params.invitationId ?? ''),
        uid: caller.uid,
        idToken: caller.idToken,
      });
      return res.json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Clinic Route: List Pending Patient Submissions (Read-Only for Phase 2)
  app.get('/api/portal/submissions/pending', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    try {
      const clinicId = typeof req.query.clinicId === 'string' ? req.query.clinicId : '';
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const rawLimit = typeof req.query.limit === 'string' ? req.query.limit : undefined;
      const pageSize =
        rawLimit !== undefined && rawLimit !== '' ? Number(rawLimit) : undefined;
      const page = await listPendingPortalSubmissionsPage(restClient, {
        clinicId,
        uid: caller.uid,
        idToken: caller.idToken,
        ...(cursor !== undefined ? { cursor } : {}),
        ...(pageSize !== undefined ? { pageSize } : {}),
      });
      return res.json(page);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Clinic Route: Atomically Import Pending Patient Submission into Check-In
  app.post('/api/portal/submissions/:tokenHash/import', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    if (Object.keys(req.body).some((key) => key !== 'clinicId')) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in submission import request.',
      });
    }

    try {
      const result = await importPortalSubmission(restClient, {
        clinicId: String(req.body.clinicId ?? ''),
        tokenHash: String(req.params.tokenHash ?? ''),
        uid: caller.uid,
        idToken: caller.idToken,
      });
      return res.json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Clinic Route: Dismiss Pending Patient Submission
  app.post('/api/portal/submissions/:tokenHash/dismiss', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    if (Object.keys(req.body).some((key) => key !== 'clinicId')) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in submission dismissal request.',
      });
    }

    try {
      const result = await dismissPortalSubmission(restClient, {
        clinicId: String(req.body.clinicId ?? ''),
        tokenHash: String(req.params.tokenHash ?? ''),
        uid: caller.uid,
        idToken: caller.idToken,
      });
      return res.json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Public Patient Portal Route: Validate & Fetch Zero-PII Appointment Context
  app.post('/api/portal/session', async (req, res) => {
    const ipCheck = publicSessionIpLimiter.check(`session-ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    if (Object.keys(req.body).some((key) => key !== 'token')) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in session lookup request.',
      });
    }

    const token = req.body.token;
    if (isValidRawTokenFormat(token)) {
      const tokenHashPrefix = hashPortalToken(token).slice(0, 24);
      const tokCheck = publicTokenLimiter.check(`session-tok:${tokenHashPrefix}`);
      if (!tokCheck.allowed) {
        return sendRateLimitExceeded(res, tokCheck.retryAfterSeconds);
      }
    }

    try {
      const context = await resolvePortalSession(restClient, token);
      return res.json(context);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Public Patient Portal Route: Write-Once Sealed Dropbox Submission
  app.post('/api/portal/submit', async (req, res) => {
    const ipCheck = publicSubmitIpLimiter.check(`submit-ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const rawToken = isPlainObject(req.body) ? req.body.token : undefined;
    if (isValidRawTokenFormat(rawToken)) {
      const tokenHashPrefix = hashPortalToken(rawToken).slice(0, 24);
      const tokCheck = publicTokenLimiter.check(`submit-tok:${tokenHashPrefix}`);
      if (!tokCheck.allowed) {
        return sendRateLimitExceeded(res, tokCheck.retryAfterSeconds);
      }
    }

    try {
      const result = await submitPortalCheckIn(restClient, req.body);
      return res.status(201).json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Clinic Route: Team Overview (Active Members & Owner-Only Invitations)
  app.get('/api/team/overview', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    try {
      const clinicId = typeof req.query.clinicId === 'string' ? req.query.clinicId : '';
      const membersCursor =
        typeof req.query.membersCursor === 'string' ? req.query.membersCursor : undefined;
      const invitationsCursor =
        typeof req.query.invitationsCursor === 'string' ? req.query.invitationsCursor : undefined;
      const rawMembersLimit =
        typeof req.query.membersLimit === 'string' ? req.query.membersLimit : undefined;
      const rawInvitationsLimit =
        typeof req.query.invitationsLimit === 'string' ? req.query.invitationsLimit : undefined;
      const membersLimit =
        rawMembersLimit !== undefined && rawMembersLimit !== ''
          ? Number(rawMembersLimit)
          : undefined;
      const invitationsLimit =
        rawInvitationsLimit !== undefined && rawInvitationsLimit !== ''
          ? Number(rawInvitationsLimit)
          : undefined;
      const overview = await listTeamOverview(restClient, {
        clinicId,
        uid: caller.uid,
        idToken: caller.idToken,
        ...(membersCursor !== undefined ? { membersCursor } : {}),
        ...(membersLimit !== undefined ? { membersLimit } : {}),
        ...(invitationsCursor !== undefined ? { invitationsCursor } : {}),
        ...(invitationsLimit !== undefined ? { invitationsLimit } : {}),
      });
      return res.json(overview);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Owner Route: Create Staff Invitation
  app.post('/api/team/invitations', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res, {
      emailNotVerifiedMessage:
        'Verified email is required before creating staff invitations.',
    });
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    const allowedKeys = new Set(['clinicId', 'invitedEmail', 'role', 'expiresAt']);
    if (Object.keys(req.body).some((key) => !allowedKeys.has(key))) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in staff invitation request.',
      });
    }

    try {
      const result = await createStaffInvitation(restClient, {
        clinicId: String(req.body.clinicId ?? ''),
        invitedEmail: String(req.body.invitedEmail ?? ''),
        role: String(req.body.role ?? '') as 'clinician' | 'staff',
        expiresAt: String(req.body.expiresAt ?? ''),
        uid: caller.uid,
        idToken: caller.idToken,
      });
      return res.status(201).json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Owner Route: Revoke Staff Invitation
  app.post('/api/team/invitations/:invitationId/revoke', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    if (Object.keys(req.body).some((key) => key !== 'clinicId')) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in staff invitation revocation request.',
      });
    }

    try {
      const result = await revokeStaffInvitation(restClient, {
        clinicId: String(req.body.clinicId ?? ''),
        invitationId: String(req.params.invitationId ?? ''),
        uid: caller.uid,
        idToken: caller.idToken,
      });
      return res.json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Owner Route: Update Team Member Role
  app.patch('/api/team/members/:memberId/role', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    const allowedKeys = new Set(['clinicId', 'role']);
    if (Object.keys(req.body).some((key) => !allowedKeys.has(key))) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in member role update request.',
      });
    }

    try {
      const result = await updateTeamMemberRole(restClient, {
        clinicId: String(req.body.clinicId ?? ''),
        memberId: String(req.params.memberId ?? ''),
        role: String(req.body.role ?? '') as 'clinician' | 'staff',
        uid: caller.uid,
        idToken: caller.idToken,
      });
      return res.json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Owner Route: Revoke Team Member Access
  app.post('/api/team/members/:memberId/revoke', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    if (Object.keys(req.body).some((key) => key !== 'clinicId')) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in member revocation request.',
      });
    }

    try {
      const result = await revokeTeamMember(restClient, {
        clinicId: String(req.body.clinicId ?? ''),
        memberId: String(req.params.memberId ?? ''),
        uid: caller.uid,
        idToken: caller.idToken,
      });
      return res.json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Owner Route: Reactivate Team Member Access
  app.post('/api/team/members/:memberId/reactivate', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    if (Object.keys(req.body).some((key) => key !== 'clinicId')) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in member reactivation request.',
      });
    }

    try {
      const result = await reactivateTeamMember(restClient, {
        clinicId: String(req.body.clinicId ?? ''),
        memberId: String(req.params.memberId ?? ''),
        uid: caller.uid,
        idToken: caller.idToken,
      });
      return res.json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Invitee Route: Validate Email-Bound Staff Invitation Session
  app.post('/api/team/join/session', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`join-ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res, {
      unauthenticatedMessage:
        'Please sign in with your Google account to view this staff invitation.',
      emailNotVerifiedMessage:
        'A verified Google account email is required to join a clinic.',
    });
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`join-uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    if (Object.keys(req.body).some((key) => key !== 'token')) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in staff invitation lookup request.',
      });
    }

    const token = req.body.token;
    if (isValidRawTokenFormat(token)) {
      const tokenHashPrefix = hashPortalToken(token).slice(0, 24);
      const tokCheck = publicTokenLimiter.check(`join-session-tok:${tokenHashPrefix}`);
      if (!tokCheck.allowed) {
        return sendRateLimitExceeded(res, tokCheck.retryAfterSeconds);
      }
    }

    try {
      const context = await validateStaffJoinSession(restClient, {
        rawToken: token,
        uid: caller.uid,
        email: caller.email,
        emailVerified: caller.emailVerified,
        idToken: caller.idToken,
      });
      return res.json(context);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Invitee Route: Atomically Accept Staff Invitation
  app.post('/api/team/join/accept', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`join-accept-ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res, {
      unauthenticatedMessage:
        'Please sign in with your Google account to accept this staff invitation.',
      emailNotVerifiedMessage:
        'A verified Google account email is required to join a clinic.',
    });
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`join-accept-uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }
    const allowedAcceptKeys = new Set(['token', 'displayName', 'specialty']);
    if (Object.keys(req.body).some((key) => !allowedAcceptKeys.has(key))) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in staff invitation acceptance request.',
      });
    }

    const token = req.body.token;
    if (isValidRawTokenFormat(token)) {
      const tokenHashPrefix = hashPortalToken(token).slice(0, 24);
      const tokCheck = publicTokenLimiter.check(`join-accept-tok:${tokenHashPrefix}`);
      if (!tokCheck.allowed) {
        return sendRateLimitExceeded(res, tokCheck.retryAfterSeconds);
      }
    }

    try {
      const result = await acceptStaffInvitation(restClient, {
        rawToken: token,
        uid: caller.uid,
        email: caller.email,
        emailVerified: caller.emailVerified,
        displayName: req.body.displayName ?? caller.name,
        specialty: req.body.specialty,
        idToken: caller.idToken,
      });
      return res.status(201).json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  const reminderAdapter = deps.reminderAdapter ?? defaultReminderAdapter;
  const retryManager = deps.retryManager ?? defaultRetryManager;

  // Authenticated Clinic Route: Dispatch Appointment Reminder
  app.post('/api/reminders/dispatch', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res, {
      emailNotVerifiedMessage:
        'Verified email is required before dispatching reminders.',
    });
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }

    const allowedKeys = new Set(['clinicId', 'appointmentId', 'leadTime', 'channel']);
    if (Object.keys(req.body).some((key) => !allowedKeys.has(key))) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in reminder dispatch request.',
      });
    }

    try {
      const { clinicId, appointmentId, leadTime, channel } = req.body;
      const result = await dispatchAppointmentReminder(
        restClient,
        reminderAdapter,
        {
          clinicId: String(clinicId ?? ''),
          appointmentId: String(appointmentId ?? ''),
          leadTime: leadTime ? (String(leadTime) as any) : undefined,
          channel: channel ? (String(channel) as any) : undefined,
          uid: caller.uid,
          idToken: caller.idToken,
        },
        retryManager
      );
      const { httpStatus, ...payload } = result ?? {};
      return res.status(typeof httpStatus === 'number' ? httpStatus : 200).json(payload);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Clinic Route: List Reminder Delivery Logs & Attempts
  app.get('/api/reminders/logs', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    try {
      const clinicId = typeof req.query.clinicId === 'string' ? req.query.clinicId : '';
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const channel = typeof req.query.channel === 'string' ? req.query.channel : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;

      const result = await listClinicReminderLogs(
        restClient,
        {
          clinicId,
          uid: caller.uid,
          idToken: caller.idToken,
          status,
          channel,
          limit,
          cursor,
        },
        retryManager
      );
      return res.json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Clinic Route: Safe Retry Reminder Delivery
  app.post('/api/reminders/retry', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res, {
      emailNotVerifiedMessage:
        'Verified email is required before retrying reminders.',
    });
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }

    const allowedKeys = new Set(['clinicId', 'originalLogId', 'retryRequestId']);
    if (Object.keys(req.body).some((key) => !allowedKeys.has(key))) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in reminder retry request.',
      });
    }

    try {
      const { clinicId, originalLogId, retryRequestId } = req.body;
      const result = await retryReminderDelivery(
        restClient,
        reminderAdapter,
        {
          clinicId: String(clinicId ?? ''),
          originalLogId: String(originalLogId ?? ''),
          retryRequestId: retryRequestId ? String(retryRequestId) : undefined,
          uid: caller.uid,
          idToken: caller.idToken,
        },
        retryManager
      );
      const { httpStatus, ...payload } = result ?? {};
      return res.status(typeof httpStatus === 'number' ? httpStatus : 200).json(payload);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Authenticated Clinic Route: Resolve Stale / Interrupted Reservation
  app.post('/api/reminders/reservations/:reservationId/resolve', async (req, res) => {
    const ipCheck = clinicActionLimiter.check(`ip:${getClientIp(req)}`);
    if (!ipCheck.allowed) {
      return sendRateLimitExceeded(res, ipCheck.retryAfterSeconds);
    }

    const caller = await requireVerifiedClinician(req, res);
    if (!caller) return;

    const uidCheck = clinicActionLimiter.check(`uid:${caller.uid}`);
    if (!uidCheck.allowed) {
      return sendRateLimitExceeded(res, uidCheck.retryAfterSeconds);
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        code: 'INVALID_PAYLOAD',
        error: 'Request body must be a JSON object.',
      });
    }

    const allowedKeys = new Set(['clinicId', 'resolution']);
    if (Object.keys(req.body).some((key) => !allowedKeys.has(key))) {
      return res.status(400).json({
        code: 'UNEXPECTED_FIELDS',
        error: 'Unexpected fields provided in reservation resolution request.',
      });
    }

    try {
      const { clinicId, resolution } = req.body;
      if (resolution !== 'stale' && resolution !== 'interrupted') {
        return res.status(400).json({
          code: 'INVALID_RESOLUTION',
          error: 'Resolution must be either "stale" or "interrupted".',
        });
      }
      const result = await resolveStaleReservation(
        restClient,
        {
          clinicId: String(clinicId ?? ''),
          reservationId: String(req.params.reservationId ?? ''),
          resolution,
          uid: caller.uid,
          idToken: caller.idToken,
        },
        retryManager
      );
      return res.json(result);
    } catch (err) {
      return handlePortalRouteError(res, err);
    }
  });

  // Return structured JSON 404 for unknown /api/* routes before Vite/SPA wildcard fallbacks
  app.use('/api', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).json({
      code: 'API_ROUTE_NOT_FOUND',
      error: 'API route not found.',
    });
  });

  return app;
}

async function startServer() {
  const app = createPortalApp();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`MediFollow AI server listening on http://0.0.0.0:${port}`);
  });
}

const isDirectExecution =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  startServer().catch((err) => {
    const safeMsg = redactServerLogText(err instanceof Error ? err.message : String(err));
    console.error('Failed to start server:', safeMsg);
    process.exit(1);
  });
}
