import { workspaceFetchJson } from './workspaceApiError';

const PEOPLE_API_BASE = 'https://people.googleapis.com/v1';

export interface GooglePersonName {
  displayName?: string;
  givenName?: string;
  familyName?: string;
}

export interface GooglePersonEmail {
  value: string;
  type?: string;
}

export interface GooglePersonPhone {
  value: string;
  type?: string;
}

export interface GooglePersonOrganization {
  name?: string;
  title?: string;
}

export interface GooglePersonBiography {
  value?: string;
}

export interface GooglePersonPhoto {
  url?: string;
  default?: boolean;
}

export interface GooglePerson {
  resourceName: string;
  etag?: string;
  names?: GooglePersonName[];
  emailAddresses?: GooglePersonEmail[];
  phoneNumbers?: GooglePersonPhone[];
  organizations?: GooglePersonOrganization[];
  biographies?: GooglePersonBiography[];
  photos?: GooglePersonPhoto[];
}

export interface GoogleContactInput {
  givenName: string;
  familyName?: string;
  email?: string;
  phone?: string;
  organization?: string;
  jobTitle?: string;
  notes?: string;
}

const CONTACT_PERSON_FIELDS =
  'names,emailAddresses,phoneNumbers,organizations,biographies,photos';
const OTHER_CONTACT_FIELDS = 'names,emailAddresses,phoneNumbers,photos';
const DIRECTORY_FIELDS = 'names,emailAddresses,phoneNumbers,organizations,photos';

export function getContactDisplayName(person: GooglePerson): string {
  const primaryName = person.names?.[0];
  if (primaryName?.displayName?.trim()) return primaryName.displayName.trim();
  const combined = [primaryName?.givenName, primaryName?.familyName]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (combined) return combined;
  if (person.emailAddresses?.[0]?.value) return person.emailAddresses[0].value;
  if (person.phoneNumbers?.[0]?.value) return person.phoneNumbers[0].value;
  return 'Unnamed Contact';
}

export function getPrimaryEmail(person: GooglePerson): string {
  return person.emailAddresses?.[0]?.value?.trim() || '';
}

export function getPrimaryPhone(person: GooglePerson): string {
  return person.phoneNumbers?.[0]?.value?.trim() || '';
}

export function getPrimaryOrganization(person: GooglePerson): string {
  const org = person.organizations?.[0];
  if (!org) return '';
  if (org.title && org.name) return `${org.title} · ${org.name}`;
  return org.name || org.title || '';
}

export async function getMyGoogleProfile(
  accessToken: string | null | undefined,
  fetchImpl: typeof fetch = fetch
): Promise<GooglePerson> {
  const url = `${PEOPLE_API_BASE}/people/me?personFields=names,emailAddresses`;
  return workspaceFetchJson<GooglePerson>(
    url,
    accessToken,
    { method: 'GET' },
    fetchImpl
  );
}

export async function listGoogleContacts(
  accessToken: string | null | undefined,
  options: { pageSize?: number; pageToken?: string } = {},
  fetchImpl: typeof fetch = fetch
): Promise<{ contacts: GooglePerson[]; nextPageToken?: string; totalPeople?: number }> {
  const params = new URLSearchParams({
    personFields: CONTACT_PERSON_FIELDS,
    pageSize: String(options.pageSize ?? 50),
    sortOrder: 'FIRST_NAME_ASCENDING',
  });
  if (options.pageToken) params.set('pageToken', options.pageToken);

  const url = `${PEOPLE_API_BASE}/people/me/connections?${params.toString()}`;
  const data = await workspaceFetchJson<{
    connections?: GooglePerson[];
    nextPageToken?: string;
    totalPeople?: number;
  }>(url, accessToken, { method: 'GET' }, fetchImpl);

  return {
    contacts: Array.isArray(data?.connections) ? data.connections : [],
    nextPageToken: data?.nextPageToken,
    totalPeople: data?.totalPeople,
  };
}

export async function searchGoogleContacts(
  accessToken: string | null | undefined,
  query: string,
  fetchImpl: typeof fetch = fetch
): Promise<GooglePerson[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const params = new URLSearchParams({
    query: trimmed,
    readMask: CONTACT_PERSON_FIELDS,
    pageSize: '30',
  });
  const url = `${PEOPLE_API_BASE}/people:searchContacts?${params.toString()}`;
  const data = await workspaceFetchJson<{
    results?: Array<{ person?: GooglePerson }>;
  }>(url, accessToken, { method: 'GET' }, fetchImpl);

  if (!Array.isArray(data?.results)) return [];
  return data.results
    .map((entry) => entry.person)
    .filter((person): person is GooglePerson => Boolean(person?.resourceName));
}

export async function listOtherContacts(
  accessToken: string | null | undefined,
  fetchImpl: typeof fetch = fetch
): Promise<GooglePerson[]> {
  const params = new URLSearchParams({
    readMask: OTHER_CONTACT_FIELDS,
    pageSize: '50',
  });
  const url = `${PEOPLE_API_BASE}/otherContacts?${params.toString()}`;
  const data = await workspaceFetchJson<{ otherContacts?: GooglePerson[] }>(
    url,
    accessToken,
    { method: 'GET' },
    fetchImpl
  );
  return Array.isArray(data?.otherContacts) ? data.otherContacts : [];
}

export async function listDirectoryPeople(
  accessToken: string | null | undefined,
  fetchImpl: typeof fetch = fetch
): Promise<GooglePerson[]> {
  const params = new URLSearchParams({
    readMask: DIRECTORY_FIELDS,
    sources: 'DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE',
    pageSize: '50',
  });
  const url = `${PEOPLE_API_BASE}/people:listDirectoryPeople?${params.toString()}`;
  const data = await workspaceFetchJson<{ people?: GooglePerson[] }>(
    url,
    accessToken,
    { method: 'GET' },
    fetchImpl
  );
  return Array.isArray(data?.people) ? data.people : [];
}

function buildPersonPayload(input: GoogleContactInput, etag?: string) {
  const givenName = input.givenName.trim();
  if (!givenName) {
    throw new Error('First name is required.');
  }
  const familyName = input.familyName?.trim() || '';
  const email = input.email?.trim() || '';
  const phone = input.phone?.trim() || '';
  const organization = input.organization?.trim() || '';
  const jobTitle = input.jobTitle?.trim() || '';
  const notes = input.notes?.trim() || '';

  return {
    ...(etag ? { etag } : {}),
    names: [{ givenName, ...(familyName ? { familyName } : {}) }],
    ...(email ? { emailAddresses: [{ value: email, type: 'work' }] } : { emailAddresses: [] }),
    ...(phone ? { phoneNumbers: [{ value: phone, type: 'work' }] } : { phoneNumbers: [] }),
    ...(organization || jobTitle
      ? {
          organizations: [
            {
              ...(organization ? { name: organization } : {}),
              ...(jobTitle ? { title: jobTitle } : {}),
            },
          ],
        }
      : { organizations: [] }),
    ...(notes ? { biographies: [{ value: notes, contentType: 'TEXT_PLAIN' }] } : { biographies: [] }),
  };
}

export async function createGoogleContact(
  accessToken: string | null | undefined,
  input: GoogleContactInput,
  fetchImpl: typeof fetch = fetch
): Promise<GooglePerson> {
  const payload = buildPersonPayload(input);
  const url = `${PEOPLE_API_BASE}/people:createContact?personFields=${CONTACT_PERSON_FIELDS}`;
  return workspaceFetchJson<GooglePerson>(
    url,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    fetchImpl
  );
}

export async function updateGoogleContact(
  accessToken: string | null | undefined,
  resourceName: string,
  etag: string | undefined,
  input: GoogleContactInput,
  fetchImpl: typeof fetch = fetch
): Promise<GooglePerson> {
  const normalized = resourceName.trim();
  if (!normalized.startsWith('people/')) {
    throw new Error('Invalid Google contact resource name.');
  }
  if (!etag) {
    throw new Error('Contact etag is required to safely update this contact.');
  }
  const personId = encodeURIComponent(normalized.slice('people/'.length));
  const payload = buildPersonPayload(input, etag);
  const params = new URLSearchParams({
    updatePersonFields: 'names,emailAddresses,phoneNumbers,organizations,biographies',
    personFields: CONTACT_PERSON_FIELDS,
  });
  const url = `${PEOPLE_API_BASE}/people/${personId}:updateContact?${params.toString()}`;
  return workspaceFetchJson<GooglePerson>(
    url,
    accessToken,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
    fetchImpl
  );
}

export async function deleteGoogleContact(
  accessToken: string | null | undefined,
  resourceName: string,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const normalized = resourceName.trim();
  if (!normalized.startsWith('people/')) {
    throw new Error('Invalid Google contact resource name.');
  }
  const personId = encodeURIComponent(normalized.slice('people/'.length));
  const url = `${PEOPLE_API_BASE}/people/${personId}:deleteContact`;
  await workspaceFetchJson<void>(
    url,
    accessToken,
    { method: 'DELETE' },
    fetchImpl
  );
}
