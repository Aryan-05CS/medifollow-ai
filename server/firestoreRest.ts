export type FirestorePrimitive = string | number | boolean | null;

export interface FirestoreTimestampValue {
  __firestoreTimestampIso: string;
}

export function asFirestoreTimestamp(isoOrDate: string | Date): FirestoreTimestampValue {
  const iso = isoOrDate instanceof Date ? isoOrDate.toISOString() : new Date(isoOrDate).toISOString();
  return { __firestoreTimestampIso: iso };
}

export function isFirestoreTimestampValue(val: unknown): val is FirestoreTimestampValue {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    typeof (val as FirestoreTimestampValue).__firestoreTimestampIso === 'string'
  );
}

export interface FirestoreReferenceValue {
  __firestoreReferenceValue: string;
}

export function asFirestoreReference(docName: string): FirestoreReferenceValue {
  return { __firestoreReferenceValue: docName };
}

export function isFirestoreReferenceValue(val: unknown): val is FirestoreReferenceValue {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    typeof (val as FirestoreReferenceValue).__firestoreReferenceValue === 'string'
  );
}

export type FirestoreValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { referenceValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

export interface RawFirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

export interface DecodedFirestoreDocument<T = Record<string, unknown>> {
  name: string;
  id: string;
  data: T;
  createTime?: string;
  updateTime?: string;
}

export interface FirestoreRestWrite {
  docPath: string;
  fields: Record<string, unknown>;
  updateMaskFieldPaths?: string[];
  serverTimestampFields?: string[];
  currentDocument?: { exists?: boolean; updateTime?: string };
}

export interface FirestoreRunQueryFilter {
  fieldPath: string;
  op: 'EQUAL';
  value: string | boolean | number;
}

export type FirestoreOrderDirection = 'ASCENDING' | 'DESCENDING';

export interface FirestoreRunQueryOrderBy {
  fieldPath: string;
  direction?: FirestoreOrderDirection;
}

export interface FirestoreRunQueryCursor {
  values: Array<
    string | number | boolean | null | FirestoreTimestampValue | FirestoreReferenceValue
  >;
  before?: boolean;
}

export interface FirestoreRunQueryOptions {
  parentPath: string;
  collectionId: string;
  filters: FirestoreRunQueryFilter[];
  orderBy?: FirestoreRunQueryOrderBy[];
  startAt?: FirestoreRunQueryCursor;
  startAfter?: Array<
    string | number | boolean | null | FirestoreTimestampValue | FirestoreReferenceValue
  >;
  limit?: number;
  idToken?: string;
}

export type FirestoreGrpcStatus =
  | 'OK'
  | 'INVALID_ARGUMENT'
  | 'NOT_FOUND'
  | 'ALREADY_EXISTS'
  | 'PERMISSION_DENIED'
  | 'UNAUTHENTICATED'
  | 'FAILED_PRECONDITION'
  | 'ABORTED'
  | 'RESOURCE_EXHAUSTED'
  | 'UNAVAILABLE'
  | 'DEADLINE_EXCEEDED'
  | 'UNKNOWN';

export class FirestoreRestError extends Error {
  public readonly httpStatus: number;
  public readonly firestoreStatus: FirestoreGrpcStatus;

  constructor(httpStatus: number, firestoreStatus: FirestoreGrpcStatus, message: string) {
    super(message);
    this.name = 'FirestoreRestError';
    this.httpStatus = httpStatus;
    this.firestoreStatus = firestoreStatus;
  }
}

export interface FirestoreRestClient {
  readonly projectId: string;
  readonly databaseId: string;
  getDocument<T = Record<string, unknown>>(
    docPath: string,
    idToken?: string
  ): Promise<DecodedFirestoreDocument<T> | null>;
  commitWrites(writes: FirestoreRestWrite[], idToken?: string): Promise<void>;
  runQuery<T = Record<string, unknown>>(
    options: FirestoreRunQueryOptions
  ): Promise<Array<DecodedFirestoreDocument<T>>>;
}

export interface FirestoreRestConfig {
  projectId: string;
  databaseId?: string;
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const VALID_DOC_PATH = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
const VALID_COLLECTION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const VALID_FIELD_PATH = /^(?:__name__|[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)$/;

function assertValidCollectionId(collectionId: string): string {
  if (typeof collectionId !== 'string' || !VALID_COLLECTION_ID.test(collectionId)) {
    throw new FirestoreRestError(400, 'INVALID_ARGUMENT', 'Invalid Firestore collection ID.');
  }
  return collectionId;
}

function assertValidFieldPath(fieldPath: string): string {
  if (
    typeof fieldPath !== 'string' ||
    fieldPath.length < 1 ||
    fieldPath.length > 100 ||
    !VALID_FIELD_PATH.test(fieldPath)
  ) {
    throw new FirestoreRestError(400, 'INVALID_ARGUMENT', 'Invalid Firestore query field path.');
  }
  return fieldPath;
}

function normalizeDocPath(docPath: string): string {
  const cleaned = docPath.replace(/^\/+|\/+$/g, '');
  if (!cleaned || !VALID_DOC_PATH.test(cleaned)) {
    throw new FirestoreRestError(400, 'INVALID_ARGUMENT', 'Invalid Firestore document path.');
  }
  return cleaned;
}

export function encodeFirestoreValue(value: unknown): FirestoreValue {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (isFirestoreTimestampValue(value)) {
    return { timestampValue: value.__firestoreTimestampIso };
  }
  if (isFirestoreReferenceValue(value)) {
    return { referenceValue: value.__firestoreReferenceValue };
  }
  if (value instanceof Date) {
    return { timestampValue: value.toISOString() };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((item) => encodeFirestoreValue(item)),
      },
    };
  }
  if (typeof value === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = encodeFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  throw new FirestoreRestError(400, 'INVALID_ARGUMENT', 'Unsupported Firestore field type.');
}

export function encodeFirestoreFields(
  obj: Record<string, unknown>
): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = encodeFirestoreValue(v);
    }
  }
  return fields;
}

export function decodeFirestoreValue(value: FirestoreValue | undefined): unknown {
  if (!value || typeof value !== 'object') return null;
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return String(value.timestampValue);
  if ('stringValue' in value) return String(value.stringValue);
  if ('arrayValue' in value) {
    const vals = value.arrayValue?.values;
    return Array.isArray(vals) ? vals.map((item) => decodeFirestoreValue(item)) : [];
  }
  if ('mapValue' in value) {
    const rawFields = value.mapValue?.fields ?? {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawFields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

export function decodeFirestoreDocument<T = Record<string, unknown>>(
  raw: RawFirestoreDocument
): DecodedFirestoreDocument<T> {
  const name = String(raw.name ?? '');
  const parts = name.split('/');
  const id = parts[parts.length - 1] ?? '';
  const data: Record<string, unknown> = {};
  if (raw.fields && typeof raw.fields === 'object') {
    for (const [k, v] of Object.entries(raw.fields)) {
      data[k] = decodeFirestoreValue(v);
    }
  }
  return {
    name,
    id,
    data: data as T,
    createTime: raw.createTime,
    updateTime: raw.updateTime,
  };
}

function mapHttpToGrpcStatus(httpStatus: number, rawStatus?: string): FirestoreGrpcStatus {
  const normalized = (rawStatus ?? '').toUpperCase();
  if (
    normalized === 'INVALID_ARGUMENT' ||
    normalized === 'NOT_FOUND' ||
    normalized === 'ALREADY_EXISTS' ||
    normalized === 'PERMISSION_DENIED' ||
    normalized === 'UNAUTHENTICATED' ||
    normalized === 'FAILED_PRECONDITION' ||
    normalized === 'ABORTED' ||
    normalized === 'RESOURCE_EXHAUSTED' ||
    normalized === 'UNAVAILABLE' ||
    normalized === 'DEADLINE_EXCEEDED'
  ) {
    return normalized;
  }
  switch (httpStatus) {
    case 400:
      return 'INVALID_ARGUMENT';
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'PERMISSION_DENIED';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'ALREADY_EXISTS';
    case 429:
      return 'RESOURCE_EXHAUSTED';
    case 504:
      return 'DEADLINE_EXCEEDED';
    case 500:
    case 502:
    case 503:
      return 'UNAVAILABLE';
    default:
      return 'UNKNOWN';
  }
}

export class HttpFirestoreRestClient implements FirestoreRestClient {
  public readonly projectId: string;
  public readonly databaseId: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly documentsBasePath: string;
  private readonly documentsBaseUrl: string;

  constructor(config: FirestoreRestConfig) {
    if (!config.projectId) {
      throw new Error('FirestoreRestConfig requires projectId.');
    }
    if (!config.apiKey) {
      throw new Error('FirestoreRestConfig requires apiKey.');
    }
    this.projectId = config.projectId;
    this.databaseId = config.databaseId?.trim() || '(default)';
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 10_000;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.documentsBasePath = `projects/${this.projectId}/databases/${this.databaseId}/documents`;
    this.documentsBaseUrl = `https://firestore.googleapis.com/v1/${this.documentsBasePath}`;
  }

  private buildHeaders(idToken?: string): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-goog-api-key': this.apiKey,
    };
    if (idToken && idToken.trim()) {
      headers.Authorization = `Bearer ${idToken.trim()}`;
    }
    return headers;
  }

  private async executeFetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new FirestoreRestError(
        isTimeout ? 504 : 503,
        isTimeout ? 'DEADLINE_EXCEEDED' : 'UNAVAILABLE',
        isTimeout
          ? 'Firestore REST request timed out.'
          : 'Unable to reach Firestore REST service.'
      );
    }
  }

  private async parseJsonOrThrow<T>(res: Response): Promise<T> {
    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      throw new FirestoreRestError(
        res.ok ? 502 : res.status,
        res.ok ? 'UNAVAILABLE' : mapHttpToGrpcStatus(res.status),
        'Unexpected non-JSON response from Firestore REST API.'
      );
    }

    if (!res.ok) {
      const errBody = Array.isArray(parsed)
        ? (parsed[0] as { error?: { status?: string; message?: string } })?.error
        : (parsed as { error?: { status?: string; message?: string } })?.error;
      const grpcStatus = mapHttpToGrpcStatus(res.status, errBody?.status);
      // Do not forward raw Google error internals that might mention project internals or paths
      const safeMessages: Record<FirestoreGrpcStatus, string> = {
        OK: 'OK',
        INVALID_ARGUMENT: 'Firestore rejected invalid request arguments.',
        NOT_FOUND: 'Requested Firestore document was not found.',
        ALREADY_EXISTS: 'Target Firestore document already exists.',
        PERMISSION_DENIED: 'Firestore security rules denied the requested operation.',
        UNAUTHENTICATED: 'Clinician authentication token is invalid or expired.',
        FAILED_PRECONDITION: 'Firestore write precondition was not satisfied.',
        ABORTED: 'Firestore transaction aborted due to concurrent modification.',
        RESOURCE_EXHAUSTED: 'Firestore quota or rate limit exceeded.',
        UNAVAILABLE: 'Firestore service is temporarily unavailable.',
        DEADLINE_EXCEEDED: 'Firestore REST request timed out.',
        UNKNOWN: 'Firestore REST request failed.',
      };
      throw new FirestoreRestError(res.status, grpcStatus, safeMessages[grpcStatus]);
    }

    return parsed as T;
  }

  public async getDocument<T = Record<string, unknown>>(
    docPath: string,
    idToken?: string
  ): Promise<DecodedFirestoreDocument<T> | null> {
    const cleanPath = normalizeDocPath(docPath);
    const url = `${this.documentsBaseUrl}/${cleanPath}`;
    const res = await this.executeFetch(url, {
      method: 'GET',
      headers: this.buildHeaders(idToken),
    });

    if (res.status === 404) {
      return null;
    }

    const raw = await this.parseJsonOrThrow<RawFirestoreDocument>(res);
    return decodeFirestoreDocument<T>(raw);
  }

  public async commitWrites(writes: FirestoreRestWrite[], idToken?: string): Promise<void> {
    if (!Array.isArray(writes) || writes.length === 0) {
      throw new FirestoreRestError(400, 'INVALID_ARGUMENT', 'At least one Firestore write is required.');
    }

    const serializedWrites = writes.map((w) => {
      const cleanPath = normalizeDocPath(w.docPath);
      const entry: Record<string, unknown> = {
        update: {
          name: `${this.documentsBasePath}/${cleanPath}`,
          fields: encodeFirestoreFields(w.fields),
        },
      };

      if (w.updateMaskFieldPaths && w.updateMaskFieldPaths.length > 0) {
        entry.updateMask = {
          fieldPaths: w.updateMaskFieldPaths,
        };
      }

      if (w.serverTimestampFields && w.serverTimestampFields.length > 0) {
        entry.updateTransforms = w.serverTimestampFields.map((fieldPath) => ({
          fieldPath,
          setToServerValue: 'REQUEST_TIME',
        }));
      }

      if (w.currentDocument) {
        entry.currentDocument = w.currentDocument;
      }

      return entry;
    });

    const url = `${this.documentsBaseUrl}:commit`;
    const res = await this.executeFetch(url, {
      method: 'POST',
      headers: this.buildHeaders(idToken),
      body: JSON.stringify({ writes: serializedWrites }),
    });

    await this.parseJsonOrThrow<Record<string, unknown>>(res);
  }

  public async runQuery<T = Record<string, unknown>>(
    options: FirestoreRunQueryOptions
  ): Promise<Array<DecodedFirestoreDocument<T>>> {
    const cleanParent = normalizeDocPath(options.parentPath);
    const collectionId = assertValidCollectionId(options.collectionId);
    const url = `${this.documentsBaseUrl}/${cleanParent}:runQuery`;

    const fieldFilters = (options.filters ?? []).map((filter) => {
      const fieldPath = assertValidFieldPath(filter.fieldPath);
      if (filter.op !== 'EQUAL') {
        throw new FirestoreRestError(400, 'INVALID_ARGUMENT', 'Unsupported Firestore filter operator.');
      }
      return {
        fieldFilter: {
          field: { fieldPath },
          op: filter.op,
          value: encodeFirestoreValue(filter.value),
        },
      };
    });

    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId }],
      limit: Math.min(Math.max(1, options.limit ?? 100), 201),
    };

    if (fieldFilters.length === 1) {
      structuredQuery.where = fieldFilters[0];
    } else if (fieldFilters.length > 1) {
      structuredQuery.where = {
        compositeFilter: {
          op: 'AND',
          filters: fieldFilters,
        },
      };
    }

    if (options.orderBy !== undefined) {
      if (!Array.isArray(options.orderBy) || options.orderBy.length > 4) {
        throw new FirestoreRestError(400, 'INVALID_ARGUMENT', 'Invalid Firestore query ordering.');
      }
      if (options.orderBy.length > 0) {
        structuredQuery.orderBy = options.orderBy.map((clause) => {
          const fieldPath = assertValidFieldPath(clause.fieldPath);
          const direction = clause.direction ?? 'ASCENDING';
          if (direction !== 'ASCENDING' && direction !== 'DESCENDING') {
            throw new FirestoreRestError(400, 'INVALID_ARGUMENT', 'Invalid Firestore sort direction.');
          }
          return {
            field: { fieldPath },
            direction,
          };
        });
      }
    }

    if (options.startAt !== undefined && options.startAfter !== undefined) {
      throw new FirestoreRestError(
        400,
        'INVALID_ARGUMENT',
        'Cannot specify both startAt and startAfter in Firestore query.'
      );
    }

    if (options.startAt !== undefined) {
      if (!Array.isArray(options.startAt.values) || options.startAt.values.length === 0 || options.startAt.values.length > 4) {
        throw new FirestoreRestError(400, 'INVALID_ARGUMENT', 'Invalid Firestore query cursor.');
      }
      structuredQuery.startAt = {
        values: options.startAt.values.map((val) => encodeFirestoreValue(val)),
        before: Boolean(options.startAt.before),
      };
    } else if (options.startAfter !== undefined) {
      if (!Array.isArray(options.startAfter) || options.startAfter.length === 0 || options.startAfter.length > 4) {
        throw new FirestoreRestError(400, 'INVALID_ARGUMENT', 'Invalid Firestore startAfter cursor.');
      }
      structuredQuery.startAt = {
        values: options.startAfter.map((val) => encodeFirestoreValue(val)),
        before: false,
      };
    }

    const res = await this.executeFetch(url, {
      method: 'POST',
      headers: this.buildHeaders(options.idToken),
      body: JSON.stringify({ structuredQuery }),
    });

    const rows = await this.parseJsonOrThrow<Array<{ document?: RawFirestoreDocument }>>(res);
    if (!Array.isArray(rows)) {
      return [];
    }

    return rows
      .filter((row): row is { document: RawFirestoreDocument } => Boolean(row && row.document))
      .map((row) => decodeFirestoreDocument<T>(row.document));
  }
}
