import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Check,
  Copy,
  Mail,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import {
  clearWorkspaceServiceToken,
  connectGoogleContacts,
  getWorkspaceServiceToken,
  subscribeWorkspaceServiceToken,
} from '../firebase';
import {
  GoogleContactInput,
  GooglePerson,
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
} from '../services/googleContactsService';
import { isWorkspaceAuthError } from '../services/workspaceApiError';
import { getDisplayInitials } from '../utils/clinicDefaults';
import { ConfirmDialog } from './ConfirmDialog';
import { GoogleWorkspaceConnectBanner } from './GoogleWorkspaceConnectBanner';

type ContactsTab = 'connections' | 'other' | 'directory';

interface GoogleContactsViewProps {
  onActionFeedback?: (type: 'success' | 'error', message: string) => void;
}

interface ContactEditorState {
  mode: 'create' | 'edit';
  resourceName?: string;
  etag?: string;
  givenName: string;
  familyName: string;
  email: string;
  phone: string;
  organization: string;
  jobTitle: string;
  notes: string;
}

const EMPTY_EDITOR: ContactEditorState = {
  mode: 'create',
  givenName: '',
  familyName: '',
  email: '',
  phone: '',
  organization: '',
  jobTitle: '',
  notes: '',
};

export const GoogleContactsView: React.FC<GoogleContactsViewProps> = ({
  onActionFeedback,
}) => {
  const [accessToken, setAccessToken] = useState<string | null>(() =>
    getWorkspaceServiceToken('contacts')
  );
  const [tokenExpired, setTokenExpired] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ContactsTab>('connections');
  const [myProfile, setMyProfile] = useState<GooglePerson | null>(null);
  const [contacts, setContacts] = useState<GooglePerson[]>([]);
  const [otherContacts, setOtherContacts] = useState<GooglePerson[]>([]);
  const [directoryPeople, setDirectoryPeople] = useState<GooglePerson[]>([]);
  const [directoryUnavailableNote, setDirectoryUnavailableNote] = useState<string | null>(
    null
  );

  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [editor, setEditor] = useState<ContactEditorState | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    tone: 'primary' | 'danger';
    action: () => Promise<void>;
  } | null>(null);
  const [isMutating, setIsMutating] = useState(false);

  useEffect(() => {
    return subscribeWorkspaceServiceToken('contacts', (nextToken) => {
      setAccessToken(nextToken);
      if (nextToken) {
        setTokenExpired(false);
        setConnectError(null);
      }
    });
  }, []);

  const handleAuthFailure = useCallback((err: unknown) => {
    if (isWorkspaceAuthError(err)) {
      clearWorkspaceServiceToken('contacts');
      setTokenExpired(true);
      setConnectError(
        err instanceof Error
          ? err.message
          : 'Your Google Contacts session expired. Please reconnect.'
      );
      return true;
    }
    return false;
  }, []);

  const handleConnect = async () => {
    setConnectError(null);
    setIsConnecting(true);
    try {
      const token = await connectGoogleContacts();
      setAccessToken(token);
      setTokenExpired(false);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to connect to Google Contacts.';
      setConnectError(msg);
    } finally {
      setIsConnecting(false);
    }
  };

  const loadProfile = useCallback(
    async (token: string) => {
      try {
        const profile = await getMyGoogleProfile(token);
        setMyProfile(profile);
      } catch (err) {
        handleAuthFailure(err);
      }
    },
    [handleAuthFailure]
  );

  const loadTabData = useCallback(
    async (token: string, tab: ContactsTab, searchQuery: string) => {
      setLoading(true);
      setApiError(null);
      setDirectoryUnavailableNote(null);
      try {
        if (tab === 'connections') {
          if (searchQuery.trim()) {
            const results = await searchGoogleContacts(token, searchQuery.trim());
            setContacts(results);
          } else {
            const { contacts: list } = await listGoogleContacts(token, { pageSize: 50 });
            setContacts(list);
          }
        } else if (tab === 'other') {
          const list = await listOtherContacts(token);
          setOtherContacts(list);
        } else {
          try {
            const list = await listDirectoryPeople(token);
            setDirectoryPeople(list);
          } catch (dirErr) {
            if (handleAuthFailure(dirErr)) return;
            setDirectoryPeople([]);
            setDirectoryUnavailableNote(
              'Organization directory is only available for Google Workspace domain accounts with directory sharing enabled.'
            );
          }
        }
      } catch (err) {
        if (!handleAuthFailure(err)) {
          setApiError(
            err instanceof Error ? err.message : 'Failed to load Google Contacts.'
          );
        }
      } finally {
        setLoading(false);
      }
    },
    [handleAuthFailure]
  );

  useEffect(() => {
    if (!accessToken) {
      setMyProfile(null);
      setContacts([]);
      setOtherContacts([]);
      setDirectoryPeople([]);
      return;
    }
    void loadProfile(accessToken);
  }, [accessToken, loadProfile]);

  useEffect(() => {
    if (!accessToken) return;
    void loadTabData(accessToken, activeTab, appliedSearch);
  }, [accessToken, activeTab, appliedSearch, loadTabData]);

  const visiblePeople = useMemo(() => {
    const source =
      activeTab === 'connections'
        ? contacts
        : activeTab === 'other'
          ? otherContacts
          : directoryPeople;
    const term = appliedSearch.trim().toLowerCase();
    if (!term || activeTab === 'connections') return source;
    return source.filter((person) => {
      const name = getContactDisplayName(person).toLowerCase();
      const email = getPrimaryEmail(person).toLowerCase();
      const phone = getPrimaryPhone(person).toLowerCase();
      const org = getPrimaryOrganization(person).toLowerCase();
      return (
        name.includes(term) ||
        email.includes(term) ||
        phone.includes(term) ||
        org.includes(term)
      );
    });
  }, [activeTab, contacts, otherContacts, directoryPeople, appliedSearch]);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      onActionFeedback?.('error', 'Clipboard copy is not available in this browser.');
    }
  };

  const openEditContact = (person: GooglePerson) => {
    const name = person.names?.[0];
    const org = person.organizations?.[0];
    setEditorError(null);
    setEditor({
      mode: 'edit',
      resourceName: person.resourceName,
      etag: person.etag,
      givenName: name?.givenName || name?.displayName || '',
      familyName: name?.familyName || '',
      email: getPrimaryEmail(person),
      phone: getPrimaryPhone(person),
      organization: org?.name || '',
      jobTitle: org?.title || '',
      notes: person.biographies?.[0]?.value || '',
    });
  };

  const handleEditorSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editor || !accessToken) return;
    setEditorError(null);

    const givenName = editor.givenName.trim();
    if (!givenName) {
      setEditorError('First name is required.');
      return;
    }

    const input: GoogleContactInput = {
      givenName,
      familyName: editor.familyName.trim(),
      email: editor.email.trim(),
      phone: editor.phone.trim(),
      organization: editor.organization.trim(),
      jobTitle: editor.jobTitle.trim(),
      notes: editor.notes.trim(),
    };

    const fullName = [input.givenName, input.familyName].filter(Boolean).join(' ');
    const isEdit = editor.mode === 'edit' && Boolean(editor.resourceName);
    const targetResource = editor.resourceName;
    const targetEtag = editor.etag;

    setConfirmState({
      title: isEdit ? 'Update Google Contact' : 'Create Google Contact',
      message: isEdit
        ? `Save changes to "${fullName}" in your Google Contacts?`
        : `Add "${fullName}" to your Google Contacts?`,
      confirmLabel: isEdit ? 'Save Changes' : 'Create Contact',
      tone: 'primary',
      action: async () => {
        setIsMutating(true);
        try {
          if (isEdit && targetResource) {
            await updateGoogleContact(accessToken, targetResource, targetEtag, input);
            onActionFeedback?.('success', `Updated "${fullName}" in Google Contacts.`);
          } else {
            await createGoogleContact(accessToken, input);
            onActionFeedback?.('success', `Created "${fullName}" in Google Contacts.`);
          }
          setEditor(null);
          setConfirmState(null);
          setActiveTab('connections');
          await loadTabData(accessToken, 'connections', appliedSearch);
        } catch (err) {
          setConfirmState(null);
          if (!handleAuthFailure(err)) {
            const msg =
              err instanceof Error ? err.message : 'Unable to save Google contact.';
            setEditorError(msg);
            onActionFeedback?.('error', msg);
          }
        } finally {
          setIsMutating(false);
        }
      },
    });
  };

  const handleRequestDeleteContact = (person: GooglePerson) => {
    if (!accessToken) return;
    const label = getContactDisplayName(person);
    setConfirmState({
      title: 'Delete Google Contact',
      message: `Permanently delete "${label}" from your Google Contacts? This cannot be undone.`,
      confirmLabel: 'Delete Contact',
      tone: 'danger',
      action: async () => {
        setIsMutating(true);
        try {
          await deleteGoogleContact(accessToken, person.resourceName);
          setConfirmState(null);
          onActionFeedback?.('success', `Deleted "${label}" from Google Contacts.`);
          await loadTabData(accessToken, 'connections', appliedSearch);
        } catch (err) {
          setConfirmState(null);
          if (!handleAuthFailure(err)) {
            const msg =
              err instanceof Error ? err.message : 'Unable to delete Google contact.';
            setApiError(msg);
            onActionFeedback?.('error', msg);
          }
        } finally {
          setIsMutating(false);
        }
      },
    });
  };

  if (!accessToken) {
    return (
      <div className="py-4">
        <GoogleWorkspaceConnectBanner
          title={
            tokenExpired
              ? 'Reconnect Your Google Contacts'
              : 'Connect Google Contacts'
          }
          description="Browse and search your Google Contacts, Other Contacts, and organization directory. Create, edit, or delete contacts only after explicit confirmation."
          isExpired={tokenExpired}
          isConnecting={isConnecting}
          error={connectError}
          connectLabel="Connect Google Contacts"
          permissionNote="Requests only contacts, other contacts, and directory read permissions."
          onConnect={() => void handleConnect()}
        />
      </div>
    );
  }

  const profileName = myProfile ? getContactDisplayName(myProfile) : '';
  const profileEmail = myProfile ? getPrimaryEmail(myProfile) : '';

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center bg-slate-100 rounded-lg p-0.5 border border-slate-200">
            {(
              [
                { id: 'connections', label: 'My Contacts' },
                { id: 'other', label: 'Other Contacts' },
                { id: 'directory', label: 'Directory' },
              ] as Array<{ id: ContactsTab; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setAppliedSearch(searchInput.trim());
            }}
            className="flex items-center gap-1.5"
          >
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search contacts..."
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg w-48 sm:w-56 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
            {appliedSearch && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setAppliedSearch('');
                }}
                className="px-2 py-1.5 text-xs text-slate-600 hover:text-slate-900"
              >
                Clear
              </button>
            )}
          </form>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {profileEmail && (
            <span className="hidden sm:inline-flex items-center gap-2 px-2.5 py-1.5 text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg">
              <UserRound className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
              <span className="truncate max-w-[180px]">
                {profileName && profileName !== profileEmail
                  ? `${profileName} (${profileEmail})`
                  : profileEmail}
              </span>
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadTabData(accessToken, activeTab, appliedSearch)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setEditorError(null);
              setEditor(EMPTY_EDITOR);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>New Contact</span>
          </button>
        </div>
      </div>

      {apiError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-xl"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" aria-hidden="true" />
            <span>{apiError}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadTabData(accessToken, activeTab, appliedSearch)}
              className="px-3 py-1.5 font-medium text-rose-800 bg-white border border-rose-200 rounded-lg hover:bg-rose-100/60"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => void handleConnect()}
              className="px-3 py-1.5 font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800"
            >
              Reconnect
            </button>
          </div>
        </div>
      )}

      {/* Contacts Table / List */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              {activeTab === 'connections'
                ? 'Google Contacts'
                : activeTab === 'other'
                  ? 'Other Contacts (Read-Only)'
                  : 'Organization Directory (Read-Only)'}
            </h2>
            <p className="text-[11px] text-slate-500">
              {appliedSearch
                ? `Showing results matching "${appliedSearch}"`
                : 'Synced directly from your authorized Google account'}
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">
            {loading
              ? 'Loading...'
              : `${visiblePeople.length} contact${visiblePeople.length === 1 ? '' : 's'}`}
          </span>
        </div>

        {loading ? (
          <div className="p-5 space-y-3" aria-busy="true">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-3 p-3 border border-slate-100 rounded-lg animate-pulse"
              >
                <div className="w-9 h-9 rounded-full bg-slate-200 shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-40 bg-slate-200 rounded" />
                  <div className="h-3 w-56 bg-slate-100 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : directoryUnavailableNote && activeTab === 'directory' ? (
          <div className="p-10 text-center space-y-2">
            <Building2 className="w-8 h-8 text-slate-300 mx-auto" aria-hidden="true" />
            <p className="text-sm font-medium text-slate-700">Directory Not Available</p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {directoryUnavailableNote}
            </p>
          </div>
        ) : visiblePeople.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <UserRound className="w-8 h-8 text-slate-300 mx-auto" aria-hidden="true" />
            <p className="text-sm font-medium text-slate-700">No contacts found</p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              {appliedSearch
                ? 'Try clearing your search query or switching tabs.'
                : activeTab === 'connections'
                  ? 'Add your first contact using the New Contact button above.'
                  : 'No entries are currently available in this list.'}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {visiblePeople.map((person) => {
              const displayName = getContactDisplayName(person);
              const email = getPrimaryEmail(person);
              const phone = getPrimaryPhone(person);
              const org = getPrimaryOrganization(person);
              const isMutable = activeTab === 'connections';

              return (
                <li
                  key={person.resourceName}
                  className="px-5 py-3.5 hover:bg-slate-50/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-navy-900 text-white text-xs font-semibold flex items-center justify-center shrink-0">
                      {getDisplayInitials(displayName)}
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-sm font-semibold text-slate-900 truncate">
                        {displayName}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                        {email && (
                          <button
                            type="button"
                            onClick={() => void handleCopy(`${person.resourceName}-email`, email)}
                            className="inline-flex items-center gap-1 hover:text-teal-700"
                            title="Copy email"
                          >
                            <Mail className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                            <span className="truncate max-w-[220px]">{email}</span>
                            {copiedKey === `${person.resourceName}-email` ? (
                              <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                            ) : (
                              <Copy className="w-3 h-3 text-slate-300" aria-hidden="true" />
                            )}
                          </button>
                        )}
                        {phone && (
                          <button
                            type="button"
                            onClick={() => void handleCopy(`${person.resourceName}-phone`, phone)}
                            className="inline-flex items-center gap-1 hover:text-teal-700"
                            title="Copy phone number"
                          >
                            <Phone className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                            <span className="font-mono">{phone}</span>
                            {copiedKey === `${person.resourceName}-phone` ? (
                              <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                            ) : (
                              <Copy className="w-3 h-3 text-slate-300" aria-hidden="true" />
                            )}
                          </button>
                        )}
                        {org && (
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <Building2 className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                            <span className="truncate max-w-[200px]">{org}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {isMutable && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEditContact(person)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
                      >
                        <Pencil className="w-3 h-3" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRequestDeleteContact(person)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-white border border-rose-200 rounded-lg hover:bg-rose-50 transition-colors"
                      >
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Create / Edit Contact Modal */}
      {editor && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="gc-contact-editor-title"
        >
          <form
            onSubmit={handleEditorSubmit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-lg shadow-xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2
                id="gc-contact-editor-title"
                className="text-sm font-semibold text-slate-900"
              >
                {editor.mode === 'edit' ? 'Edit Google Contact' : 'New Google Contact'}
              </h2>
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100"
                aria-label="Close contact editor"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
              {editorError && (
                <div className="p-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg">
                  {editorError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    First Name <span className="text-rose-600">*</span>
                  </label>
                  <input
                    type="text"
                    value={editor.givenName}
                    onChange={(e) => setEditor({ ...editor, givenName: e.target.value })}
                    placeholder="First name"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Last Name
                  </label>
                  <input
                    type="text"
                    value={editor.familyName}
                    onChange={(e) => setEditor({ ...editor, familyName: e.target.value })}
                    placeholder="Last name"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Email
                  </label>
                  <input
                    type="email"
                    value={editor.email}
                    onChange={(e) => setEditor({ ...editor, email: e.target.value })}
                    placeholder="name@example.com"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Phone
                  </label>
                  <input
                    type="tel"
                    value={editor.phone}
                    onChange={(e) => setEditor({ ...editor, phone: e.target.value })}
                    placeholder="+1 555 0100"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Organization
                  </label>
                  <input
                    type="text"
                    value={editor.organization}
                    onChange={(e) => setEditor({ ...editor, organization: e.target.value })}
                    placeholder="Clinic or partner org"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Role / Title
                  </label>
                  <input
                    type="text"
                    value={editor.jobTitle}
                    onChange={(e) => setEditor({ ...editor, jobTitle: e.target.value })}
                    placeholder="e.g., Care Coordinator"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Notes <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <textarea
                  rows={3}
                  value={editor.notes}
                  onChange={(e) => setEditor({ ...editor, notes: e.target.value })}
                  placeholder="Avoid including sensitive patient medical details."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 resize-none"
                />
              </div>

              <p className="text-[11px] text-slate-500">
                You will be asked to confirm before saving changes to Google Contacts.
              </p>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800"
              >
                {editor.mode === 'edit' ? 'Review & Save' : 'Review & Create'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        message={confirmState?.message ?? ''}
        confirmLabel={confirmState?.confirmLabel ?? 'Confirm'}
        tone={confirmState?.tone ?? 'primary'}
        isBusy={isMutating}
        onConfirm={() => {
          if (confirmState) void confirmState.action();
        }}
        onCancel={() => {
          if (!isMutating) setConfirmState(null);
        }}
      />
    </div>
  );
};
