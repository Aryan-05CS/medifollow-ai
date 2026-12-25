import React, { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import {
  Activity,
  AlertCircle,
  BarChart3,
  BellRing,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  ContactRound,
  Inbox,
  Info,
  LayoutDashboard,
  ListChecks,
  Loader2,
  LogOut,
  Menu,
  Plus,
  Settings as SettingsIcon,
  ShieldCheck,
  UserCog,
  UserSquare2,
  Users,
  X,
} from 'lucide-react';
import { User, onAuthStateChanged, signOut } from 'firebase/auth';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import {
  ActivityItem,
  Appointment,
  CheckInSubmission,
  ClinicMemberStatus,
  ClinicSettings,
  FollowUpStatus,
  FollowUpType,
  ModuleId,
  Patient,
  PortalInvitation,
  ReminderLeadTime,
  ReminderStatus,
  RepeatFrequency,
  StaffRole,
  StaffDoctor,
} from './types';
import { createEmptyClinicSettings, getDisplayInitials } from './utils/clinicDefaults';
import {
  OperationType,
  auth,
  clearWorkspaceAccessToken,
  db,
  handleFirestoreError,
} from './firebase';
import {
  CollectionFirestoreCursor,
  PatientFirestoreCursor,
  UserClinicProfile,
  archivePatientDoc,
  createActivityDoc,
  createAppointmentDoc,
  createCheckInDoc,
  createClinicWorkspace,
  createPatientDoc,
  deleteAppointmentDoc,
  deletePatientCascadeDoc,
  fetchAppointmentsPage,
  fetchCheckInsPage,
  fetchClinicWorkspaceContext,
  fetchPatientById,
  fetchPatientsPage,
  fetchPortalInvitationsPage,
  fetchUserClinicProfile,
  markCheckInReviewedDoc,
  restorePatientDoc,
  syncUserProfileRole,
  updateAppointmentDoc,
  updateClinicSettingsDoc,
  updatePatientDoc,
  updatePatientNotesAndStatusDoc,
  updatePatientReminderConsentDoc,
} from './services/clinicService';
import { clampListenerSlice } from './utils/collectionPagination';
import {
  isReminderSentAllowedForStatus,
  validateAppointmentInput,
} from './utils/appointmentValidation';
import {
  formatReminderApiError,
  formatReminderCaughtError,
} from './utils/reminderErrors';
import { validateMockReminderChannelForPatient } from './utils/reminderEligibility';
import {
  allocateUniquePatientId,
  canArchiveOrRestorePatient,
  computePatientSyncAfterAppointmentChange,
  computePatientSyncAfterAppointmentCompletion,
  generateActivityId,
  generateNoteId,
  prependClinicNoteSafely,
  resolveAuthenticatedActorLabel,
} from './utils/patientHelpers';
import {
  formatClinicTimestampLabel,
  getClinicTodayIso,
  normalizeClinicSettings,
  resolveClinicTimezone,
} from './utils/reminderPreferences';
import {
  PatientPaginationState,
  createInitialPatientPaginationState,
  loadInitialPatientPage,
  loadNextPatientPage,
  refreshLoadedPatientPages,
  runGuardedLifecycleAction,
  upsertPatientInList,
} from './utils/patientPagination';
import { AuthView } from './components/AuthView';
import { DashboardView } from './components/DashboardView';
import { PatientManagementView } from './components/PatientManagementView';
import { PatientProfileView } from './components/PatientProfileView';
import { FollowUpSchedulerView } from './components/FollowUpSchedulerView';
import { PatientCheckInView } from './components/PatientCheckInView';
import { PatientPortalView } from './components/PatientPortalView';
import { PortalReviewView } from './components/PortalReviewView';
import { PublicPatientPortalView } from './components/PublicPatientPortalView';
import { JoinClinicView } from './components/JoinClinicView';
import { TeamManagementView } from './components/TeamManagementView';
import { FollowUpTrackingView, type TrackingFilter } from './components/FollowUpTrackingView';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';
import { ReminderDeliveryView } from './components/ReminderDeliveryView';
import { GoogleCalendarView } from './components/GoogleCalendarView';
import { GoogleContactsView } from './components/GoogleContactsView';
import { AddPatientModal } from './components/AddPatientModal';
import { EditAppointmentModal } from './components/EditAppointmentModal';
import { ConfirmDialog } from './components/ConfirmDialog';
import {
  requestCreatePortalInvitation,
  requestImportPortalSubmission,
  requestRevokePortalInvitation,
} from './services/portalClient';
import {
  clearJoinTokenFromAddressBar,
  clearPortalTokenFromAddressBar,
  isJoinPath,
  isPortalPath,
  readJoinRouteFromLocation,
  readPortalRouteFromLocation,
} from './utils/portalTokenUrl';

const NAV_ITEMS: Array<{
  id: ModuleId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'patients', label: 'Patient Management', icon: Users },
  { id: 'patient-profile', label: 'Patient Profile', icon: UserSquare2 },
  { id: 'scheduler', label: 'Follow-Up Scheduler', icon: CalendarClock },
  { id: 'check-in', label: 'Patient Check-In', icon: ClipboardCheck },
  { id: 'patient-portal', label: 'Patient Portal', icon: ShieldCheck },
  { id: 'portal-review', label: 'Portal Review', icon: Inbox },
  { id: 'tracking', label: 'Follow-Up Tracking', icon: ListChecks },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'reminder-delivery', label: 'Reminder Delivery', icon: BellRing },
  { id: 'google-calendar', label: 'Google Calendar', icon: CalendarDays },
  { id: 'google-contacts', label: 'Google Contacts', icon: ContactRound },
  { id: 'team', label: 'Team & Access', icon: UserCog },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

const MODULE_DESCRIPTIONS: Record<ModuleId, string> = {
  dashboard: 'Clinic follow-up overview, today’s schedule, and staff triage queue',
  patients: 'Clinic patient roster with search, care categories, and status filters',
  'patient-profile': 'Care coordination summary, visit history, check-ins, and clinician notes',
  scheduler: 'Schedule recurring follow-up appointments and manage reminder status',
  'check-in': 'Staff preview of configurable patient check-in form and submission queue',
  'patient-portal': 'Generate secure check-in invitations, manage expirations/revocations, and review patient submissions',
  'portal-review': 'Inspect pending patient portal check-ins, import verified answers, or dismiss pending queue items',
  tracking: 'Follow-up workflow tracking across upcoming, overdue, and contact queues',
  reports: 'Operational follow-up completion metrics, print preview, and CSV export',
  team: 'Clinic owner team directory, email-bound staff invitations, role controls, and access status',
  settings: 'Clinic profile, physician identity, alert preferences, and questionnaire setup',
  'reminder-delivery': 'Monitor external reminder delivery history, attempt logs, and execute safe retries',
  'google-calendar': 'View, create, edit, and delete Google Calendar events with confirmation',
  'google-contacts': 'Search and manage Google Contacts, Other Contacts, and organization directory',
};

interface FeedbackBanner {
  type: 'success' | 'error';
  message: string;
}

function formatFirestoreErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  try {
    const parsed = JSON.parse(err.message) as { error?: string };
    if (parsed && typeof parsed.error === 'string' && parsed.error) {
      if (parsed.error.toLowerCase().includes('permission')) {
        return 'Permission denied by Firestore security rules. Please verify your clinic assignment and email verification status.';
      }
      return parsed.error;
    }
  } catch {
    // Plain error message
  }
  return err.message || fallback;
}

export default function App() {
  const [portalRoute, setPortalRoute] = useState<{ active: boolean; token: string }>(() => {
    if (typeof window === 'undefined') return { active: false, token: '' };
    return readPortalRouteFromLocation(window.location);
  });
  const [joinRoute, setJoinRoute] = useState<{ active: boolean; token: string }>(() => {
    if (typeof window === 'undefined') return { active: false, token: '' };
    return readJoinRouteFromLocation(window.location);
  });

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserClinicProfile | null>(null);
  const [clinicOwnerUid, setClinicOwnerUid] = useState<string>('');
  const [currentMemberStatus, setCurrentMemberStatus] = useState<ClinicMemberStatus | null>(
    null
  );
  const [memberDirectory, setMemberDirectory] = useState<
    Record<string, { displayName: string; email: string; role: StaffRole; status: ClinicMemberStatus }>
  >({});
  const [profileLoading, setProfileLoading] = useState(false);
  const [onboardingSubmitting, setOnboardingSubmitting] = useState(false);
  const [authFlowError, setAuthFlowError] = useState('');
  const [listenerError, setListenerError] = useState<string | null>(null);

  const [dataLoading, setDataLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [lifecycleBusyPatientId, setLifecycleBusyPatientId] = useState<string | null>(null);
  const [reminderConsentBusyPatientId, setReminderConsentBusyPatientId] = useState<string | null>(
    null
  );
  const [dispatchingReminderApptId, setDispatchingReminderApptId] = useState<string | null>(null);
  const lifecycleActionLock = useRef(false);

  const [activeModule, setActiveModule] = useState<ModuleId>('dashboard');
  const [trackingFilter, setTrackingFilter] = useState<TrackingFilter>('All');
  const [patientPagination, setPatientPagination] = useState<
    PatientPaginationState<PatientFirestoreCursor>
  >(() => createInitialPatientPaginationState());
  const patients = patientPagination.patients;
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [appointmentsTruncated, setAppointmentsTruncated] = useState(false);
  const [checkIns, setCheckIns] = useState<CheckInSubmission[]>([]);
  const [checkInsTruncated, setCheckInsTruncated] = useState(false);
  const [portalInvitations, setPortalInvitations] = useState<PortalInvitation[]>([]);
  const [invitationsTruncated, setInvitationsTruncated] = useState(false);
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [activitiesTruncated, setActivitiesTruncated] = useState(false);
  const [membersTruncated, setMembersTruncated] = useState(false);
  const [settings, setSettings] = useState<ClinicSettings>(() => createEmptyClinicSettings());

  const [selectedPatientId, setSelectedPatientId] = useState<string>('');
  const [schedulerPreselectPatientId, setSchedulerPreselectPatientId] = useState<
    string | null
  >(null);

  const [isPatientModalOpen, setIsPatientModalOpen] = useState(false);
  const [editingPatient, setEditingPatient] = useState<Patient | null>(null);
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    tone?: 'danger' | 'warning' | 'primary';
    onConfirm: () => Promise<void> | void;
  } | null>(null);

  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);

  const resetWorkspaceState = () => {
    clearWorkspaceAccessToken();
    setUserProfile(null);
    setClinicOwnerUid('');
    setCurrentMemberStatus(null);
    setMemberDirectory({});
    setPatientPagination(createInitialPatientPaginationState());
    setAppointments([]);
    setAppointmentsTruncated(false);
    setCheckIns([]);
    setCheckInsTruncated(false);
    setPortalInvitations([]);
    setInvitationsTruncated(false);
    setActivities([]);
    setActivitiesTruncated(false);
    setMembersTruncated(false);
    setSettings(createEmptyClinicSettings());
    setSelectedPatientId('');
    setSchedulerPreselectPatientId(null);
    setTrackingFilter('All');
    setActiveModule('dashboard');
    setIsPatientModalOpen(false);
    setEditingPatient(null);
    setEditingAppointment(null);
    setConfirmState(null);
    setLifecycleBusyPatientId(null);
    setReminderConsentBusyPatientId(null);
    setDispatchingReminderApptId(null);
    lifecycleActionLock.current = false;
    setFeedback(null);
    setListenerError(null);
    setMobileMenuOpen(false);
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Immediately strip any #token= fragment (or stray query params) from the address bar
    clearPortalTokenFromAddressBar(window);
    clearJoinTokenFromAddressBar(window);

    const syncRoutes = () => {
      if (isPortalPath(window.location.pathname)) {
        const nextPortal = readPortalRouteFromLocation(window.location);
        clearPortalTokenFromAddressBar(window);
        setPortalRoute((prev) => ({
          active: true,
          token: nextPortal.token || prev.token,
        }));
        setJoinRoute({ active: false, token: '' });
        return;
      }

      if (isJoinPath(window.location.pathname)) {
        const nextJoin = readJoinRouteFromLocation(window.location);
        clearJoinTokenFromAddressBar(window);
        setJoinRoute((prev) => ({
          active: true,
          token: nextJoin.token || prev.token,
        }));
        setPortalRoute({ active: false, token: '' });
        return;
      }

      setPortalRoute({ active: false, token: '' });
      setJoinRoute({ active: false, token: '' });
    };

    window.addEventListener('popstate', syncRoutes);
    window.addEventListener('hashchange', syncRoutes);
    return () => {
      window.removeEventListener('popstate', syncRoutes);
      window.removeEventListener('hashchange', syncRoutes);
    };
  }, []);

  // 1. Auth readiness gate & email verification check (skipped when serving public portal)
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setAuthFlowError('');
      setListenerError(null);

      if (!user) {
        setFirebaseUser(null);
        resetWorkspaceState();
        setDataLoading(false);
        setAuthReady(true);
        return;
      }

      if (!user.emailVerified) {
        try {
          await signOut(auth);
        } catch {
          // Ignore sign-out cleanup errors
        }
        setFirebaseUser(null);
        resetWorkspaceState();
        setAuthFlowError(
          'Your Google account email must be verified before accessing clinic records.'
        );
        setDataLoading(false);
        setAuthReady(true);
        return;
      }

      setFirebaseUser(user);
      setProfileLoading(true);
      try {
        const profile = await fetchUserClinicProfile(user.uid);
        setUserProfile(profile);
        if (profile) {
          const ctx = await fetchClinicWorkspaceContext(profile.clinicId);
          if (ctx) {
            setSettings(normalizeClinicSettings(ctx.settings));
            setClinicOwnerUid(ctx.ownerUid);
          }
        }
      } catch (err) {
        setAuthFlowError(
          formatFirestoreErrorMessage(err, 'Unable to load clinic profile.')
        );
      } finally {
        setProfileLoading(false);
        setAuthReady(true);
      }
    });

    return unsubscribe;
  }, []);

  // 2. Clinic-scoped Firestore real-time subscriptions (strictly gated on auth + clinicId)
  const activeClinicId = userProfile?.clinicId ?? null;

  useEffect(() => {
    if (
      portalRoute.active ||
      joinRoute.active ||
      !authReady ||
      !firebaseUser ||
      !activeClinicId
    ) {
      return;
    }

    let cancelled = false;
    setDataLoading(true);
    const loadedFlags = {
      patients: false,
      appointments: false,
      checkIns: false,
      portalInvitations: false,
      activities: false,
    };

    const markLoaded = (key: keyof typeof loadedFlags) => {
      if (cancelled) return;
      loadedFlags[key] = true;
      if (
        loadedFlags.patients &&
        loadedFlags.appointments &&
        loadedFlags.checkIns &&
        loadedFlags.portalInvitations &&
        loadedFlags.activities
      ) {
        setDataLoading(false);
      }
    };

    const handleListenerFailure = (error: unknown, path: string) => {
      if (cancelled) return;
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (err) {
        setListenerError(
          formatFirestoreErrorMessage(
            err,
            'Clinic database access was denied or your clinic membership was revoked.'
          )
        );
        setDataLoading(false);
      }
    };

    // Cursor-paginated patient roster load (avoids silent 100-record cutoff)
    setPatientPagination((prev) => ({
      ...prev,
      loadingInitial: true,
      error: null,
    }));
    void loadInitialPatientPage<PatientFirestoreCursor>({
      fetchPage: (cursor) =>
        fetchPatientsPage({
          clinicId: activeClinicId,
          cursor,
        }),
    })
      .then((nextState) => {
        if (cancelled) return;
        setPatientPagination(nextState);
        setSelectedPatientId((prev) =>
          prev && nextState.patients.some((p) => p.id === prev)
            ? prev
            : nextState.patients[0]?.id ?? ''
        );
        markLoaded('patients');
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = formatFirestoreErrorMessage(
          err,
          'Unable to load clinic patient directory.'
        );
        setPatientPagination((prev) => ({
          ...prev,
          loadingInitial: false,
          loadingMore: false,
          refreshing: false,
          error: msg,
        }));
        markLoaded('patients');
      });

    const appointmentsPath = `clinics/${activeClinicId}/appointments`;
    const unsubAppointments = onSnapshot(
      query(
        collection(db, appointmentsPath),
        where('clinicId', '==', activeClinicId),
        limit(101)
      ),
      (snap) => {
        const sliced = clampListenerSlice(
          snap.docs.map((d) => d.data() as Appointment),
          100
        );
        const list = sliced.items.sort((a, b) => a.date.localeCompare(b.date));
        setAppointments(list);
        setAppointmentsTruncated(sliced.truncated);
        markLoaded('appointments');
      },
      (error) => handleListenerFailure(error, appointmentsPath)
    );

    const checkInsPath = `clinics/${activeClinicId}/checkIns`;
    const unsubCheckIns = onSnapshot(
      query(
        collection(db, checkInsPath),
        where('clinicId', '==', activeClinicId),
        limit(101)
      ),
      (snap) => {
        const sliced = clampListenerSlice(
          snap.docs.map((d) => d.data() as CheckInSubmission),
          100
        );
        const list = sliced.items.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
        setCheckIns(list);
        setCheckInsTruncated(sliced.truncated);
        markLoaded('checkIns');
      },
      (error) => handleListenerFailure(error, checkInsPath)
    );

    const invitationsPath = `clinics/${activeClinicId}/portalInvitations`;
    const unsubInvitations = onSnapshot(
      query(
        collection(db, invitationsPath),
        where('clinicId', '==', activeClinicId),
        limit(101)
      ),
      (snap) => {
        const sliced = clampListenerSlice(
          snap.docs.map((d) => d.data() as PortalInvitation),
          100
        );
        const list = sliced.items.sort((a, b) =>
          (b.createdAtLabel || '').localeCompare(a.createdAtLabel || '')
        );
        setPortalInvitations(list);
        setInvitationsTruncated(sliced.truncated);
        markLoaded('portalInvitations');
      },
      (error) => handleListenerFailure(error, invitationsPath)
    );

    const activitiesPath = `clinics/${activeClinicId}/activities`;
    const unsubActivities = onSnapshot(
      query(
        collection(db, activitiesPath),
        where('clinicId', '==', activeClinicId),
        limit(51)
      ),
      (snap) => {
        const sliced = clampListenerSlice(
          snap.docs.map((d) => d.data() as ActivityItem),
          50
        );
        const list = sliced.items.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        setActivities(list);
        setActivitiesTruncated(sliced.truncated);
        markLoaded('activities');
      },
      (error) => handleListenerFailure(error, activitiesPath)
    );

    const clinicDocPath = `clinics/${activeClinicId}`;
    const unsubClinic = onSnapshot(
      doc(db, 'clinics', activeClinicId),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as ClinicSettings & { ownerUid?: string };
        setSettings(normalizeClinicSettings(data));
        if (typeof data.ownerUid === 'string') {
          setClinicOwnerUid(data.ownerUid);
        }
      },
      (error) => handleListenerFailure(error, clinicDocPath)
    );

    const membersDirectoryPath = `clinics/${activeClinicId}/members`;
    const unsubMembersDirectory = onSnapshot(
      query(
        collection(db, membersDirectoryPath),
        where('clinicId', '==', activeClinicId),
        limit(101)
      ),
      (snap) => {
        const sliced = clampListenerSlice(snap.docs, 100);
        setMembersTruncated(sliced.truncated);
        const nextMap: Record<
          string,
          { displayName: string; email: string; role: StaffRole; status: ClinicMemberStatus }
        > = {};
        sliced.items.forEach((d) => {
          const data = d.data() as {
            uid?: string;
            displayName?: string;
            email?: string;
            role?: StaffRole;
            status?: ClinicMemberStatus;
          };
          const memberUid = typeof data.uid === 'string' && data.uid ? data.uid : d.id;
          nextMap[memberUid] = {
            displayName: typeof data.displayName === 'string' ? data.displayName : '',
            email: typeof data.email === 'string' ? data.email : '',
            role: data.role === 'staff' ? 'staff' : 'clinician',
            status: data.status === 'active' ? 'active' : 'revoked',
          };
        });
        setMemberDirectory(nextMap);
      },
      () => {
        // Non-blocking directory lookup; fallback renders UID if unavailable
      }
    );

    const memberDocPath = `clinics/${activeClinicId}/members/${firebaseUser.uid}`;
    const unsubMember = onSnapshot(
      doc(db, 'clinics', activeClinicId, 'members', firebaseUser.uid),
      (snap) => {
        if (!snap.exists()) {
          setCurrentMemberStatus(null);
          setListenerError('Your clinic membership record was not found.');
          setDataLoading(false);
          return;
        }
        const memberData = snap.data() as { status?: string; role?: 'clinician' | 'staff' };
        if (memberData.status !== 'active') {
          setCurrentMemberStatus('revoked');
          setListenerError('Your clinic membership access has been revoked by the clinic owner.');
          setDataLoading(false);
          return;
        }
        setCurrentMemberStatus('active');
        const liveRole = memberData.role === 'staff' ? 'staff' : 'clinician';
        setUserProfile((prev) => {
          if (!prev || prev.role === liveRole) return prev;
          void syncUserProfileRole(firebaseUser.uid, liveRole).catch(() => {
            // Best-effort client profile alignment
          });
          return { ...prev, role: liveRole };
        });
      },
      (error) => handleListenerFailure(error, memberDocPath)
    );

    return () => {
      cancelled = true;
      unsubAppointments();
      unsubCheckIns();
      unsubInvitations();
      unsubActivities();
      unsubClinic();
      unsubMembersDirectory();
      unsubMember();
    };
  }, [portalRoute.active, joinRoute.active, authReady, firebaseUser, activeClinicId]);

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(null), 4500);
    return () => clearTimeout(timer);
  }, [feedback]);

  const showFeedback = (type: FeedbackBanner['type'], message: string) => {
    setFeedback({ type, message });
  };

  const resolvedClinicTimezone = resolveClinicTimezone(settings.timezone);
  const clinicTodayIso = getClinicTodayIso(resolvedClinicTimezone);

  const currentTimeLabel = () => formatClinicTimestampLabel(resolvedClinicTimezone);

  const activeClinicDoctors = useMemo(() => {
    const list: StaffDoctor[] = [...settings.staffDoctors];
    const existingEmails = new Set(list.map((d) => d.email.toLowerCase()).filter(Boolean));
    const existingIds = new Set(list.map((d) => d.id));

    if (memberDirectory) {
      for (const [uid, mem] of Object.entries(memberDirectory)) {
        if (
          mem.status === 'active' &&
          !existingIds.has(uid) &&
          (!mem.email || !existingEmails.has(mem.email.toLowerCase()))
        ) {
          list.push({
            id: uid,
            name: mem.displayName || mem.email?.split('@')[0] || 'Clinic Clinician',
            role: mem.role === 'clinician' ? 'Clinician' : 'Staff',
            specialty: 'Clinical Care',
            email: mem.email || '',
          });
        }
      }
    }
    return list;
  }, [settings.staffDoctors, memberDirectory]);

  const buildActivityRecord = (
    item: Omit<ActivityItem, 'id' | 'timestamp'>
  ): ActivityItem => ({
    ...item,
    id: generateActivityId(),
    timestamp: currentTimeLabel(),
  });

  const authenticatedActorLabel = resolveAuthenticatedActorLabel({
    displayName: userProfile?.displayName ?? firebaseUser?.displayName,
    email: userProfile?.email ?? firebaseUser?.email,
    uid: firebaseUser?.uid,
  });

  const computePatientSyncFromAppointments = (
    patientId: string,
    nextAppointments: Appointment[],
    fallbackNextFollowUp?: string | null
  ): { nextFollowUp: string | null; status: FollowUpStatus } =>
    computePatientSyncAfterAppointmentChange({
      patientId,
      patients,
      nextAppointments,
      fallbackNextFollowUp,
      todayIso: clinicTodayIso,
    });

  const refreshPatientsAfterMutation = useCallback(
    async (ensurePatientId?: string | null, pagesOverride?: number) => {
      if (!activeClinicId) return;
      const pagesToLoad = pagesOverride ?? Math.max(1, patientPagination.pagesLoaded);
      setPatientPagination((prev) => ({
        ...prev,
        refreshing: true,
        error: null,
      }));
      try {
        const refreshed = await refreshLoadedPatientPages<PatientFirestoreCursor>({
          pagesToLoad,
          fetchPage: (cursor) =>
            fetchPatientsPage({
              clinicId: activeClinicId,
              cursor,
            }),
          ensurePatientId,
          fetchPatientById: (pid) => fetchPatientById(activeClinicId, pid),
        });
        setPatientPagination(refreshed);
        setSelectedPatientId((prev) => {
          const targetId = ensurePatientId ?? prev;
          if (targetId && refreshed.patients.some((p) => p.id === targetId)) {
            return targetId;
          }
          if (prev && refreshed.patients.some((p) => p.id === prev)) {
            return prev;
          }
          return refreshed.patients[0]?.id ?? '';
        });
      } catch (err) {
        setPatientPagination((prev) => ({
          ...prev,
          refreshing: false,
          loadingInitial: false,
          loadingMore: false,
          error: formatFirestoreErrorMessage(
            err,
            'Failed to refresh patient roster from Cloud Firestore.'
          ),
        }));
      }
    },
    [activeClinicId, patientPagination.pagesLoaded]
  );

  const handleLoadMorePatients = useCallback(async () => {
    if (
      !activeClinicId ||
      !patientPagination.hasMore ||
      patientPagination.loadingMore ||
      patientPagination.loadingInitial ||
      !patientPagination.nextCursor
    ) {
      return;
    }
    setPatientPagination((prev) => ({
      ...prev,
      loadingMore: true,
      error: null,
    }));
    try {
      const nextState = await loadNextPatientPage({
        state: patientPagination,
        fetchPage: (cursor) =>
          fetchPatientsPage({
            clinicId: activeClinicId,
            cursor,
          }),
      });
      setPatientPagination(nextState);
    } catch (err) {
      setPatientPagination((prev) => ({
        ...prev,
        loadingMore: false,
        error: formatFirestoreErrorMessage(
          err,
          'Unable to load the next page of patient records.'
        ),
      }));
    }
  }, [activeClinicId, patientPagination]);

  const handleCompleteOnboarding = async (input: {
    clinicId: string;
    clinicName: string;
    clinicLocation?: string;
    clinicPhone?: string;
    role: 'clinician' | 'staff';
    specialty: string;
  }) => {
    if (!firebaseUser) return;
    setOnboardingSubmitting(true);
    setAuthFlowError('');
    try {
      const result = await createClinicWorkspace({
        user: firebaseUser,
        ...input,
      });
      setSettings(normalizeClinicSettings(result.settings));
      setClinicOwnerUid(result.ownerUid);
      setCurrentMemberStatus('active');
      setUserProfile(result.profile);
      showFeedback(
        'success',
        `Clinic workspace "${result.settings.clinicName}" (${result.profile.clinicId}) created in Cloud Firestore.`
      );
    } catch (err) {
      setAuthFlowError(
        formatFirestoreErrorMessage(
          err,
          'Failed to create clinic workspace. The Clinic ID may already belong to another clinic.'
        )
      );
    } finally {
      setOnboardingSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    clearWorkspaceAccessToken();
    resetWorkspaceState();
    await signOut(auth);
  };

  const handleNavigate = (module: ModuleId, filter?: TrackingFilter) => {
    if (module === 'tracking' && filter) {
      setTrackingFilter(filter);
    }
    setActiveModule(module);
    setMobileMenuOpen(false);
  };

  const handleSelectPatient = (patientId: string) => {
    setSelectedPatientId(patientId);
    setActiveModule('patient-profile');
    setMobileMenuOpen(false);
    if (activeClinicId && !patients.some((p) => p.id === patientId)) {
      void fetchPatientById(activeClinicId, patientId)
        .then((fetched) => {
          if (!fetched) return;
          setPatientPagination((prev) => ({
            ...prev,
            patients: upsertPatientInList(prev.patients, fetched),
          }));
        })
        .catch(() => {
          // Profile view safely handles absent records
        });
    }
  };

  const handleScheduleForPatient = (patientId: string) => {
    setSchedulerPreselectPatientId(patientId);
    setActiveModule('scheduler');
    setMobileMenuOpen(false);
  };

  const handleOpenAddPatient = () => {
    setEditingPatient(null);
    setIsPatientModalOpen(true);
  };

  const handleOpenEditPatient = (patient: Patient) => {
    setEditingPatient(patient);
    setIsPatientModalOpen(true);
  };

  const handleAddPatient = async (input: Omit<Patient, 'id' | 'clinicNotes'>) => {
    if (!firebaseUser || !activeClinicId) return;
    setIsSaving(true);
    try {
      const existingPatientIds = new Set(patients.map((p) => p.id));
      const newId = allocateUniquePatientId(existingPatientIds);

      const newPatient: Patient = {
        ...input,
        id: newId,
        clinicNotes: [
          {
            id: generateNoteId(),
            author: authenticatedActorLabel,
            createdAt: clinicTodayIso,
            category: 'Administrative',
            text: 'Patient registered in clinic workspace.',
          },
        ],
      };

      const initialApt: Appointment | undefined = newPatient.nextFollowUp
        ? {
            id: `APT-${Date.now()}`,
            patientId: newId,
            patientName: newPatient.name,
            doctorName: newPatient.assignedDoctorName,
            date: newPatient.nextFollowUp,
            time: '10:00 AM',
            type: 'Routine Follow-Up',
            repeatFrequency: 'Monthly',
            status: newPatient.nextFollowUp < clinicTodayIso ? 'Overdue' : 'Scheduled',
            reminderStatus: 'Scheduled',
            notes: 'Initial scheduled follow-up from patient registration.',
          }
        : undefined;

      const activity = buildActivityRecord({
        type: 'patient',
        title: `New patient registered: ${newPatient.name}`,
        detail: `${newPatient.careCategory} · Assigned to ${newPatient.assignedDoctorName}`,
        patientId: newId,
      });

      await createPatientDoc(activeClinicId, firebaseUser.uid, newPatient, initialApt, {
        existingPatientIds,
        activity,
      });

      await refreshPatientsAfterMutation(newId);
      if (!selectedPatientId) {
        setSelectedPatientId(newId);
      }
      showFeedback(
        'success',
        `Patient ${newPatient.name} (${newId}) saved to Cloud Firestore.`
      );
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to save patient to Firestore.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdatePatient = async (updated: Patient) => {
    if (!firebaseUser || !activeClinicId) return;
    setIsSaving(true);
    try {
      const relatedApts = appointments.filter((a) => a.patientId === updated.id);
      const relatedChks = checkIns.filter((c) => c.patientId === updated.id);
      const activity = buildActivityRecord({
        type: 'patient',
        title: `Updated patient record: ${updated.name}`,
        detail: `${updated.careCategory} · ${updated.assignedDoctorName}`,
        patientId: updated.id,
      });
      const previousPatient =
        editingPatient?.id === updated.id
          ? editingPatient
          : patients.find((p) => p.id === updated.id);
      await updatePatientDoc(activeClinicId, updated, relatedApts, relatedChks, {
        uid: firebaseUser.uid,
        activity,
        previousReminderOptIn: previousPatient?.reminderOptIn === true,
      });
      await refreshPatientsAfterMutation(updated.id);
      showFeedback('success', `Updated patient record for ${updated.name}.`);
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to update patient in Firestore.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdatePatientReminderConsent = async (
    patient: Patient,
    optIn: boolean,
    source?: string
  ) => {
    if (!firebaseUser || !activeClinicId || reminderConsentBusyPatientId) return;
    if (optIn && patient.recordStatus === 'archived') {
      showFeedback(
        'error',
        'Archived patient records cannot be opted into external reminders.'
      );
      return;
    }

    setReminderConsentBusyPatientId(patient.id);
    setIsSaving(true);
    try {
      const activity = buildActivityRecord({
        type: 'patient',
        title: optIn
          ? `Reminder opt-in recorded for ${patient.name}`
          : `Reminder consent withdrawn for ${patient.name}`,
        detail: `${optIn ? 'Opted in' : 'Opted out'} via ${source ?? 'patient-profile'} by ${authenticatedActorLabel}.`,
        patientId: patient.id,
      });
      await updatePatientReminderConsentDoc(
        activeClinicId,
        firebaseUser.uid,
        patient,
        optIn,
        source ?? 'patient-profile',
        activity
      );
      await refreshPatientsAfterMutation(patient.id);
      showFeedback(
        'success',
        optIn
          ? `Recorded external reminder opt-in consent for ${patient.name}.`
          : `Withdrew external reminder consent for ${patient.name}.`
      );
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(
          err,
          'Failed to update patient reminder consent.'
        )
      );
    } finally {
      setIsSaving(false);
      setReminderConsentBusyPatientId(null);
    }
  };

  const canManagePatientLifecycle = canArchiveOrRestorePatient({
    uid: firebaseUser?.uid,
    clinicOwnerUid,
    memberRole: userProfile?.role ?? null,
    memberStatus: currentMemberStatus,
  });

  const handleRequestArchivePatient = (patient: Patient) => {
    if (!firebaseUser || !activeClinicId || !canManagePatientLifecycle || lifecycleBusyPatientId) {
      return;
    }
    const actorUid = firebaseUser.uid;
    setConfirmState({
      title: 'Archive Patient Record',
      message: `Archive "${patient.name}" (${patient.id})? Historical appointments, check-ins, and coordination notes remain preserved, and a clinic owner or clinician can restore this record at any time.`,
      confirmLabel: 'Archive Patient',
      tone: 'warning',
      onConfirm: async () => {
        await runGuardedLifecycleAction({
          actionLock: lifecycleActionLock,
          execute: async () => {
            setLifecycleBusyPatientId(patient.id);
            setIsSaving(true);
            try {
              const activity = buildActivityRecord({
                type: 'patient',
                title: `Archived patient record: ${patient.name}`,
                detail: `Archived ${patient.id} by ${authenticatedActorLabel}. Historical records preserved.`,
                patientId: patient.id,
              });
              await archivePatientDoc(activeClinicId, actorUid, patient.id, activity);
              await refreshPatientsAfterMutation(patient.id);
              showFeedback(
                'success',
                `Archived patient ${patient.name} (${patient.id}). Historical records remain preserved.`
              );
              setConfirmState(null);
            } catch (err) {
              showFeedback(
                'error',
                formatFirestoreErrorMessage(
                  err,
                  'Failed to archive patient record. Verify your role and clinic membership.'
                )
              );
            } finally {
              setIsSaving(false);
              setLifecycleBusyPatientId(null);
            }
          },
        });
      },
    });
  };

  const handleRequestRestorePatient = (patient: Patient) => {
    if (!firebaseUser || !activeClinicId || !canManagePatientLifecycle || lifecycleBusyPatientId) {
      return;
    }
    const actorUid = firebaseUser.uid;
    setConfirmState({
      title: 'Restore Patient Record',
      message: `Restore "${patient.name}" (${patient.id}) back to Active status?`,
      confirmLabel: 'Restore Patient',
      tone: 'primary',
      onConfirm: async () => {
        await runGuardedLifecycleAction({
          actionLock: lifecycleActionLock,
          execute: async () => {
            setLifecycleBusyPatientId(patient.id);
            setIsSaving(true);
            try {
              const activity = buildActivityRecord({
                type: 'patient',
                title: `Restored patient record: ${patient.name}`,
                detail: `Restored ${patient.id} to active status by ${authenticatedActorLabel}.`,
                patientId: patient.id,
              });
              await restorePatientDoc(activeClinicId, actorUid, patient.id, activity);
              await refreshPatientsAfterMutation(patient.id);
              showFeedback(
                'success',
                `Restored patient ${patient.name} (${patient.id}) to active status.`
              );
              setConfirmState(null);
            } catch (err) {
              showFeedback(
                'error',
                formatFirestoreErrorMessage(
                  err,
                  'Failed to restore patient record. Verify your role and clinic membership.'
                )
              );
            } finally {
              setIsSaving(false);
              setLifecycleBusyPatientId(null);
            }
          },
        });
      },
    });
  };

  // Legacy Stage 6B.1 cascade helper retained only for contract reference;
  // permanent patient deletion is disabled in Stage 6B.2/6B.3 Firestore Rules & UI.
  const handleRequestDeletePatient = (patient: Patient) => {
    if (!firebaseUser || !activeClinicId) return;
    const actorUid = firebaseUser.uid;
    setConfirmState({
      title: 'Delete Patient Record',
      message: `Remove patient "${patient.name}" (${patient.id}) along with their scheduled appointments and check-in history from Cloud Firestore?`,
      confirmLabel: 'Delete Patient',
      onConfirm: async () => {
        setIsSaving(true);
        try {
          const aptIds = appointments
            .filter((a) => a.patientId === patient.id)
            .map((a) => a.id);
          const chkIds = checkIns
            .filter((c) => c.patientId === patient.id)
            .map((c) => c.id);

          const activity = buildActivityRecord({
            type: 'patient',
            title: `Removed patient: ${patient.name}`,
            detail: `Deleted record ${patient.id} and associated appointments.`,
            patientId: patient.id,
          });
          await deletePatientCascadeDoc(activeClinicId, patient.id, aptIds, chkIds, {
            uid: actorUid,
            activity,
          });
          await refreshPatientsAfterMutation();
          showFeedback('success', `Deleted patient ${patient.name} (${patient.id}).`);
          setConfirmState(null);
        } catch (err) {
          showFeedback(
            'error',
            formatFirestoreErrorMessage(err, 'Failed to delete patient.')
          );
        } finally {
          setIsSaving(false);
        }
      },
    });
  };
  void handleRequestDeletePatient;

  const handleCreateAppointment = async (input: {
    patientId: string;
    date: string;
    time: string;
    type: FollowUpType;
    repeatFrequency: RepeatFrequency;
    reminderStatus: ReminderStatus;
    notes: string;
  }) => {
    if (!firebaseUser || !activeClinicId) return;
    const patient = patients.find((p) => p.id === input.patientId);
    if (!patient) {
      showFeedback('error', 'Unable to schedule appointment: selected patient not found.');
      return;
    }

    setIsSaving(true);
    try {
      const isOverdue = input.date < clinicTodayIso;
      const targetStatus: Appointment['status'] = isOverdue ? 'Overdue' : 'Scheduled';
      const validationErrors = validateAppointmentInput({
        patientId: patient.id,
        date: input.date,
        time: input.time,
        type: input.type,
        repeatFrequency: input.repeatFrequency,
        status: targetStatus,
        reminderStatus: input.reminderStatus,
        notes: input.notes,
        existingAppointments: appointments,
      });
      const firstValidationError = Object.values(validationErrors)[0];
      if (firstValidationError) {
        showFeedback('error', firstValidationError);
        return;
      }

      const newApt: Appointment = {
        id: `APT-${Date.now()}`,
        patientId: patient.id,
        patientName: patient.name,
        doctorName: patient.assignedDoctorName,
        date: input.date,
        time: input.time,
        type: input.type,
        repeatFrequency: input.repeatFrequency,
        status: targetStatus,
        reminderStatus: input.reminderStatus,
        notes: input.notes,
      };

      const activity = buildActivityRecord({
        type: 'appointment',
        title: `Follow-up scheduled for ${patient.name}`,
        detail: `${input.date} at ${input.time} · ${input.type} (${input.repeatFrequency})`,
        patientId: patient.id,
      });

      const createSync = computePatientSyncFromAppointments(patient.id, [
        ...appointments,
        newApt,
      ]);

      await createAppointmentDoc(
        activeClinicId,
        firebaseUser.uid,
        newApt,
        createSync.nextFollowUp ?? input.date,
        createSync.status,
        activity
      );
      await refreshPatientsAfterMutation(patient.id);
      showFeedback(
        'success',
        `Scheduled ${input.type} for ${patient.name} on ${input.date} at ${input.time}.`
      );
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to schedule appointment.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdateAppointment = async (updated: Appointment) => {
    if (!firebaseUser || !activeClinicId) return;
    if (
      updated.reminderStatus === 'Sent' &&
      !isReminderSentAllowedForStatus(updated.status)
    ) {
      showFeedback(
        'error',
        'Reminder workflow status cannot be set to "Sent" when an appointment is Cancelled, Missed, or Rescheduled.'
      );
      return;
    }
    setIsSaving(true);
    try {
      const prevApt = appointments.find((a) => a.id === updated.id);
      const nowIso = new Date().toISOString();
      const enrichedApt: Appointment = {
        ...updated,
        updatedByUid: firebaseUser.uid,
        ...(updated.status === 'Completed' && prevApt?.status !== 'Completed'
          ? {
              completedAt: updated.completedAt || nowIso,
              completedByUid: updated.completedByUid || firebaseUser.uid,
            }
          : {}),
        ...(updated.status === 'Cancelled' && prevApt?.status !== 'Cancelled'
          ? {
              cancelledAt: updated.cancelledAt || nowIso,
              cancelledByUid: updated.cancelledByUid || firebaseUser.uid,
            }
          : {}),
      };

      const nextAppointments = appointments.map((a) =>
        a.id === enrichedApt.id ? enrichedApt : a
      );

      let syncNextFollowUp: string | null;
      let syncStatus: FollowUpStatus;
      let syncLastAppointment: string | undefined;

      if (enrichedApt.status === 'Completed' && prevApt?.status !== 'Completed') {
        const completionSync = computePatientSyncAfterAppointmentCompletion({
          completedAppointment: enrichedApt,
          nextAppointments,
          todayIso: clinicTodayIso,
        });
        syncNextFollowUp = completionSync.nextFollowUp;
        syncStatus = completionSync.status;
        syncLastAppointment = completionSync.lastAppointment;
      } else {
        const changeSync = computePatientSyncFromAppointments(
          enrichedApt.patientId,
          nextAppointments
        );
        syncNextFollowUp = changeSync.nextFollowUp;
        syncStatus = changeSync.status;
      }

      const dateChanged = Boolean(prevApt && prevApt.date !== enrichedApt.date);
      const statusChanged = Boolean(prevApt && prevApt.status !== enrichedApt.status);
      const activityTitle = dateChanged
        ? `Follow-up date updated for ${enrichedApt.patientName}`
        : `Updated follow-up for ${enrichedApt.patientName}`;
      const activityDetail = dateChanged
        ? `Changed date from ${prevApt!.date} to ${enrichedApt.date} at ${enrichedApt.time} · ${enrichedApt.type} (${enrichedApt.status}) by ${authenticatedActorLabel}.`
        : statusChanged
        ? `${enrichedApt.date} at ${enrichedApt.time} · ${enrichedApt.type} status ${prevApt!.status} -> ${enrichedApt.status} by ${authenticatedActorLabel}.`
        : `${enrichedApt.date} at ${enrichedApt.time} · ${enrichedApt.type} (${enrichedApt.status}) by ${authenticatedActorLabel}.`;

      const activity = buildActivityRecord({
        type: 'appointment',
        title: activityTitle,
        detail: activityDetail,
        patientId: enrichedApt.patientId,
      });

      await updateAppointmentDoc(
        activeClinicId,
        enrichedApt,
        {
          patientId: enrichedApt.patientId,
          nextFollowUp: syncNextFollowUp,
          status: syncStatus,
          ...(syncLastAppointment ? { lastAppointment: syncLastAppointment } : {}),
        },
        { uid: firebaseUser.uid, activity }
      );
      await refreshPatientsAfterMutation(enrichedApt.patientId);
      showFeedback('success', `Updated appointment for ${enrichedApt.patientName}.`);
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to update appointment.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleRequestDeleteAppointment = (appointment: Appointment) => {
    if (!firebaseUser || !activeClinicId) return;
    const actorUid = firebaseUser.uid;
    setConfirmState({
      title: 'Delete Appointment',
      message: `Delete the ${appointment.type} appointment for ${appointment.patientName} on ${appointment.date} at ${appointment.time} from Cloud Firestore?`,
      confirmLabel: 'Delete Appointment',
      onConfirm: async () => {
        setIsSaving(true);
        try {
          const nextAppointments = appointments.filter((a) => a.id !== appointment.id);
          const sync = computePatientSyncFromAppointments(
            appointment.patientId,
            nextAppointments
          );
          const activity = buildActivityRecord({
            type: 'appointment',
            title: `Deleted appointment for ${appointment.patientName}`,
            detail: `Removed ${appointment.date} ${appointment.type} slot.`,
            patientId: appointment.patientId,
          });
          await deleteAppointmentDoc(
            activeClinicId,
            appointment.id,
            {
              patientId: appointment.patientId,
              nextFollowUp: sync.nextFollowUp,
              status: sync.status,
            },
            { uid: actorUid, activity }
          );
          await refreshPatientsAfterMutation(appointment.patientId);
          showFeedback(
            'success',
            `Deleted appointment for ${appointment.patientName} on ${appointment.date}.`
          );
          setConfirmState(null);
        } catch (err) {
          showFeedback(
            'error',
            formatFirestoreErrorMessage(err, 'Failed to delete appointment.')
          );
        } finally {
          setIsSaving(false);
        }
      },
    });
  };

  const handleUpdateReminder = async (
    appointmentId: string,
    reminderStatus: ReminderStatus
  ) => {
    if (!firebaseUser || !activeClinicId) return;
    const apt = appointments.find((a) => a.id === appointmentId);
    if (!apt) return;

    if (
      reminderStatus === 'Sent' &&
      !isReminderSentAllowedForStatus(apt.status)
    ) {
      showFeedback(
        'error',
        'Reminder workflow status cannot be set to "Sent" when an appointment is Cancelled, Missed, or Rescheduled.'
      );
      return;
    }

    setIsSaving(true);
    try {
      const activity = buildActivityRecord({
        type: 'appointment',
        title: `Reminder workflow label marked "${reminderStatus}" for ${apt.patientName}`,
        detail: `${apt.date} at ${apt.time} · ${apt.type} (Workflow Label Only — No External Message Sent)`,
        patientId: apt.patientId,
      });
      await updateAppointmentDoc(
        activeClinicId,
        { ...apt, reminderStatus },
        undefined,
        { uid: firebaseUser.uid, activity }
      );
      showFeedback(
        'success',
        `Reminder workflow label marked "${reminderStatus}" for ${apt.patientName} (Workflow Label Only — No External Message Sent).`
      );
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to update reminder workflow label.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDispatchMockReminder = async (
    appointment: Appointment,
    leadTime: ReminderLeadTime,
    explicitChannel?: 'email' | 'sms'
  ) => {
    if (!firebaseUser || !activeClinicId) return;
    if (dispatchingReminderApptId) return;

    const patient = patients.find((p) => p.id === appointment.patientId);
    const channelCheck = validateMockReminderChannelForPatient(patient, explicitChannel);
    if (!channelCheck.valid || !channelCheck.channel) {
      showFeedback(
        'error',
        formatReminderApiError({
          code: channelCheck.reasonCode ?? 'UNSUPPORTED_CHANNEL',
          message: channelCheck.reasonLabel,
        })
      );
      return;
    }
    const channel = channelCheck.channel;

    setDispatchingReminderApptId(appointment.id);
    try {
      const idToken = await firebaseUser.getIdToken();
      const res = await fetch('/api/reminders/dispatch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          clinicId: activeClinicId,
          appointmentId: appointment.id,
          leadTime,
          channel,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showFeedback(
          'error',
          formatReminderApiError({
            status: res.status,
            code: data.code,
            error: data.error,
            message: data.message,
            fallback: 'Failed to simulate mock reminder dispatch.',
          })
        );
        return;
      }

      if (data.alreadyDispatched) {
        showFeedback(
          'success',
          `Mock Dispatch Already Recorded (Simulated Only) — No External Message Sent. In-memory ${channel.toUpperCase()} simulation log retained for ${appointment.patientName} (${leadTime} window).`
        );
        return;
      }

      if (data.success) {
        // Option 1: Mock dispatch must NOT write appointment.reminderStatus = 'Sent'.
        // Record an accurate simulation activity log in Firestore instead.
        const activity = buildActivityRecord({
          type: 'appointment',
          title: `Mock ${channel.toUpperCase()} reminder simulated for ${appointment.patientName}`,
          detail: `${appointment.date} at ${appointment.time} · ${leadTime} window — Mock Dispatch Successful (Simulated Only; No External Message Sent; in-memory temporary log).`,
          patientId: appointment.patientId,
        });
        await createActivityDoc(activeClinicId, firebaseUser.uid, activity).catch(() => undefined);
        showFeedback(
          'success',
          `Mock Dispatch Successful (Simulated Only) — No External Message Sent. Recorded in server memory for ${appointment.patientName} (${leadTime} window); inspect in Reminder Delivery Center.`
        );
      } else {
        const failureMsg = data.code
          ? formatReminderApiError({
              status: res.status,
              code: data.code,
              error: data.error,
              message: data.message,
            })
          : `Mock ${channel.toUpperCase()} dispatch recorded status "${data.delivery?.status ?? 'failed'}" for ${appointment.patientName} — No External Message Sent. Open Reminder Delivery Center to inspect.`;
        showFeedback('error', failureMsg);
      }
    } catch (err) {
      showFeedback(
        'error',
        formatReminderCaughtError(
          err,
          'Unable to reach the reminder simulation service. Refresh Reminder Delivery Center to verify status.'
        )
      );
    } finally {
      setDispatchingReminderApptId(null);
    }
  };

  const handleCompleteAppointment = async (appointmentId: string) => {
    if (!firebaseUser || !activeClinicId) return;
    const apt = appointments.find((a) => a.id === appointmentId);
    if (!apt) return;

    setIsSaving(true);
    try {
      const updatedApt: Appointment = {
        ...apt,
        status: 'Completed',
        updatedByUid: firebaseUser.uid,
        completedAt: new Date().toISOString(),
        completedByUid: firebaseUser.uid,
      };
      const nextAppointments = appointments.map((a) =>
        a.id === appointmentId ? updatedApt : a
      );
      const completionSync = computePatientSyncAfterAppointmentCompletion({
        completedAppointment: updatedApt,
        nextAppointments,
        todayIso: clinicTodayIso,
      });
      const activity = buildActivityRecord({
        type: 'appointment',
        title: `Follow-up completed for ${apt.patientName}`,
        detail: `${apt.type} marked completed by ${authenticatedActorLabel}.`,
        patientId: apt.patientId,
      });

      await updateAppointmentDoc(
        activeClinicId,
        updatedApt,
        {
          patientId: apt.patientId,
          lastAppointment: completionSync.lastAppointment,
          nextFollowUp: completionSync.nextFollowUp,
          status: completionSync.status,
        },
        { uid: firebaseUser.uid, activity }
      );
      await refreshPatientsAfterMutation(apt.patientId);
      showFeedback('success', `Marked appointment for ${apt.patientName} as completed.`);
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to complete appointment.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleMarkAppointmentMissed = (appointmentId: string) => {
    if (!firebaseUser || !activeClinicId) return;
    const apt = appointments.find((a) => a.id === appointmentId);
    if (!apt) return;

    const actorUid = firebaseUser.uid;
    const actorLabel = authenticatedActorLabel;
    setConfirmState({
      title: 'Mark Appointment Missed',
      message: `Mark the ${apt.type} appointment for ${apt.patientName} on ${apt.date} at ${apt.time} as Missed? Historical details will remain preserved and the patient's next follow-up will be re-evaluated.`,
      confirmLabel: 'Mark Missed',
      tone: 'danger',
      onConfirm: async () => {
        setIsSaving(true);
        try {
          const updatedApt: Appointment = {
            ...apt,
            status: 'Missed',
            reminderStatus:
              apt.reminderStatus === 'Sent' ? 'Not Configured' : apt.reminderStatus,
            updatedByUid: actorUid,
          };
          const nextAppointments = appointments.map((a) =>
            a.id === appointmentId ? updatedApt : a
          );
          const sync = computePatientSyncFromAppointments(
            apt.patientId,
            nextAppointments
          );
          const activity = buildActivityRecord({
            type: 'appointment',
            title: `Marked appointment missed for ${apt.patientName}`,
            detail: `${apt.date} at ${apt.time} · ${apt.type} marked Missed by ${actorLabel}.`,
            patientId: apt.patientId,
          });

          await updateAppointmentDoc(
            activeClinicId,
            updatedApt,
            {
              patientId: apt.patientId,
              nextFollowUp: sync.nextFollowUp,
              status: sync.status,
            },
            { uid: actorUid, activity }
          );
          await refreshPatientsAfterMutation(apt.patientId);
          showFeedback(
            'success',
            `Marked appointment on ${apt.date} for ${apt.patientName} as Missed.`
          );
          setConfirmState(null);
        } catch (err) {
          showFeedback(
            'error',
            formatFirestoreErrorMessage(err, 'Failed to mark appointment missed.')
          );
        } finally {
          setIsSaving(false);
        }
      },
    });
  };

  const handleAddNote = async (
    patientId: string,
    category: 'Coordination' | 'Scheduling' | 'Administrative',
    text: string
  ) => {
    if (!firebaseUser || !activeClinicId) return;
    const patient = patients.find((p) => p.id === patientId);
    if (!patient) return;

    const noteResult = prependClinicNoteSafely(patient.clinicNotes, {
      id: generateNoteId(),
      author: authenticatedActorLabel,
      createdAt: clinicTodayIso,
      category,
      text: text.trim().slice(0, 1000),
    });

    if (!noteResult.ok) {
      showFeedback('error', noteResult.message);
      return;
    }

    setIsSaving(true);
    try {
      const activity = buildActivityRecord({
        type: 'note',
        title: `Coordination note added for ${patient.name}`,
        detail: text,
        patientId,
      });

      await updatePatientNotesAndStatusDoc(
        activeClinicId,
        patientId,
        { clinicNotes: noteResult.notes },
        { uid: firebaseUser.uid, activity }
      );
      await refreshPatientsAfterMutation(patientId);
      showFeedback('success', `Saved coordination note for ${patient.name}.`);
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to save coordination note.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleSubmitCheckIn = async (submission: {
    patientId: string;
    feeling: CheckInSubmission['feeling'];
    concernsForDoctor: string;
    completedCareTasks: CheckInSubmission['completedCareTasks'];
    contactRequested: boolean;
    preferredContactMethod: CheckInSubmission['preferredContactMethod'];
    lastScheduledVisit: string;
    customAnswers: Record<string, string>;
  }) => {
    if (!firebaseUser || !activeClinicId) return;
    const patient = patients.find((p) => p.id === submission.patientId);
    if (!patient) return;

    setIsSaving(true);
    try {
      const newCheckIn: CheckInSubmission = {
        id: `CHK-${Date.now()}`,
        patientId: patient.id,
        patientName: patient.name,
        submittedAt: currentTimeLabel(),
        feeling: submission.feeling,
        concernsForDoctor: submission.concernsForDoctor,
        completedCareTasks: submission.completedCareTasks,
        contactRequested: submission.contactRequested,
        preferredContactMethod: submission.preferredContactMethod,
        lastScheduledVisit: submission.lastScheduledVisit,
        customAnswers: submission.customAnswers,
        reviewStatus: 'Awaiting Clinic Review',
      };

      const nextStatus: FollowUpStatus = submission.contactRequested
        ? 'Contact Requested'
        : 'Awaiting Clinic Review';

      const activity = buildActivityRecord({
        type: submission.contactRequested ? 'contact' : 'check-in',
        title: submission.contactRequested
          ? `Check-in & contact requested by ${patient.name}`
          : `Check-in submitted by ${patient.name}`,
        detail: `Reported: ${submission.feeling} · Tasks: ${submission.completedCareTasks}`,
        patientId: patient.id,
      });

      await createCheckInDoc(
        activeClinicId,
        firebaseUser.uid,
        newCheckIn,
        nextStatus,
        activity
      );
      await refreshPatientsAfterMutation(patient.id);
      showFeedback('success', `Saved check-in for ${patient.name} to Firestore.`);
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to save check-in.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleMarkCheckInReviewed = async (checkInId: string) => {
    if (!firebaseUser || !activeClinicId) return;
    const target = checkIns.find((c) => c.id === checkInId);
    if (!target) return;

    setIsSaving(true);
    try {
      const patient = patients.find((p) => p.id === target.patientId);
      const nextStatus: FollowUpStatus | undefined =
        patient && patient.status === 'Awaiting Clinic Review'
          ? patient.nextFollowUp
            ? 'Upcoming'
            : 'Completed'
          : undefined;

      const activity = buildActivityRecord({
        type: 'check-in',
        title: `Check-in reviewed for ${target.patientName}`,
        detail: `Marked reviewed by ${authenticatedActorLabel}.`,
        patientId: target.patientId,
      });

      await markCheckInReviewedDoc(
        activeClinicId,
        checkInId,
        authenticatedActorLabel,
        currentTimeLabel(),
        nextStatus ? target.patientId : undefined,
        nextStatus,
        { uid: firebaseUser.uid, activity }
      );
      if (nextStatus) {
        await refreshPatientsAfterMutation(target.patientId);
      }
      showFeedback('success', `Check-in for ${target.patientName} marked as reviewed.`);
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to update check-in status.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleMarkCheckInReviewedByPatient = async (patientId: string) => {
    if (!firebaseUser || !activeClinicId) return;
    const pending = checkIns.find(
      (c) => c.patientId === patientId && c.reviewStatus === 'Awaiting Clinic Review'
    );
    if (pending) {
      await handleMarkCheckInReviewed(pending.id);
      return;
    }

    const patient = patients.find((p) => p.id === patientId);
    if (!patient) return;

    setIsSaving(true);
    try {
      const nextStatus = patient.nextFollowUp ? 'Upcoming' : 'Completed';
      const activity = buildActivityRecord({
        type: 'check-in',
        title: `Cleared review status for ${patient.name}`,
        detail: `Marked follow-up status as ${nextStatus} by ${authenticatedActorLabel}.`,
        patientId,
      });
      await updatePatientNotesAndStatusDoc(
        activeClinicId,
        patientId,
        { status: nextStatus },
        { uid: firebaseUser.uid, activity }
      );
      await refreshPatientsAfterMutation(patientId);
      showFeedback('success', `Cleared review status for ${patient.name}.`);
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to clear review status.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleResolveContactRequest = async (patientId: string) => {
    if (!firebaseUser || !activeClinicId) return;
    const patient = patients.find((p) => p.id === patientId);
    if (!patient) return;

    setIsSaving(true);
    try {
      const nextStatus: FollowUpStatus =
        patient.nextFollowUp && patient.nextFollowUp >= clinicTodayIso
          ? 'Upcoming'
          : 'Completed';

      const noteResult = prependClinicNoteSafely(patient.clinicNotes, {
        id: generateNoteId(),
        author: authenticatedActorLabel,
        createdAt: clinicTodayIso,
        category: 'Coordination',
        text: `Completed outreach via ${patient.preferredChannel} following patient contact request.`,
      });

      const activity = buildActivityRecord({
        type: 'contact',
        title: `Contact request completed for ${patient.name}`,
        detail: `${authenticatedActorLabel} logged outreach via ${patient.preferredChannel}.`,
        patientId: patient.id,
      });

      await updatePatientNotesAndStatusDoc(
        activeClinicId,
        patientId,
        noteResult.ok
          ? { status: nextStatus, clinicNotes: noteResult.notes }
          : { status: nextStatus },
        { uid: firebaseUser.uid, activity }
      );
      await refreshPatientsAfterMutation(patientId);
      showFeedback(
        'success',
        noteResult.ok
          ? `Logged staff outreach for ${patient.name}.`
          : `Resolved contact request for ${patient.name} in activity log (25-note cap reached; historical notes preserved).`
      );
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to log contact resolution.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdatePatientStatus = async (patientId: string, status: FollowUpStatus) => {
    if (!firebaseUser || !activeClinicId) return;
    const patient = patients.find((p) => p.id === patientId);
    if (!patient) return;

    setIsSaving(true);
    try {
      const activity = buildActivityRecord({
        type: 'note',
        title: `Status updated for ${patient.name}`,
        detail: `Follow-up tracking status changed to ${status} by ${authenticatedActorLabel}.`,
        patientId,
      });
      await updatePatientNotesAndStatusDoc(
        activeClinicId,
        patientId,
        { status },
        { uid: firebaseUser.uid, activity }
      );
      await refreshPatientsAfterMutation(patientId);
      showFeedback('success', `Updated ${patient.name} status to ${status}.`);
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to update patient status.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdateSettings = async (updated: ClinicSettings): Promise<boolean> => {
    if (!activeClinicId) return false;
    setIsSaving(true);
    try {
      await updateClinicSettingsDoc(activeClinicId, updated);
      setSettings(normalizeClinicSettings(updated));
      showFeedback('success', 'Clinic settings saved to Cloud Firestore.');
      return true;
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to save clinic settings.')
      );
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const handleCreatePortalInvitation = async (params: {
    patientId: string;
    appointmentId: string;
    expiresAt: string;
  }) => {
    if (!activeClinicId) return null;
    setIsSaving(true);
    try {
      const res = await requestCreatePortalInvitation({
        clinicId: activeClinicId,
        ...params,
      });
      showFeedback(
        'success',
        `Generated single-use Patient Portal link (${res.invitationId}).`
      );
      return res;
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to create patient portal invitation.';
      showFeedback('error', message);
      throw err;
    } finally {
      setIsSaving(false);
    }
  };

  const handleRevokePortalInvitation = async (invitationId: string) => {
    if (!activeClinicId) return;
    setIsSaving(true);
    try {
      await requestRevokePortalInvitation({
        clinicId: activeClinicId,
        invitationId,
      });
      showFeedback('success', `Revoked patient portal invitation ${invitationId}.`);
    } catch (err) {
      showFeedback(
        'error',
        err instanceof Error ? err.message : 'Failed to revoke invitation.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handlePreviewPortalToken = (rawToken: string) => {
    // Pass preview token strictly via React state; never place raw tokens in the URL
    if (typeof window !== 'undefined' && !isPortalPath(window.location.pathname)) {
      window.history.pushState({}, '', '/portal');
    }
    setPortalRoute({ active: true, token: rawToken });
  };

  // Public Patient Portal route (completely isolated from clinic auth/dashboard)
  if (portalRoute.active) {
    return (
      <PublicPatientPortalView
        initialToken={portalRoute.token}
        onExitPortal={() => {
          if (typeof window !== 'undefined') {
            window.history.pushState({}, '', '/');
          }
          setPortalRoute({ active: false, token: '' });
        }}
      />
    );
  }

  // Verified Email-Bound Staff Invitation Acceptance route (/join#token=...)
  if (joinRoute.active) {
    return (
      <JoinClinicView
        initialToken={joinRoute.token}
        authReady={authReady}
        firebaseUser={firebaseUser}
        userProfile={userProfile}
        profileLoading={profileLoading}
        onJoinCompleted={async () => {
          const current = auth.currentUser;
          if (current) {
            const loadedProfile = await fetchUserClinicProfile(current.uid);
            setUserProfile(loadedProfile);
            if (loadedProfile) {
              const ctx = await fetchClinicWorkspaceContext(loadedProfile.clinicId);
              if (ctx) {
                setSettings(normalizeClinicSettings(ctx.settings));
                setClinicOwnerUid(ctx.ownerUid);
              }
            }
          }
          if (typeof window !== 'undefined') {
            window.history.pushState({}, '', '/');
          }
          setJoinRoute({ active: false, token: '' });
          showFeedback('success', 'Welcome to your clinic team workspace.');
        }}
        onExitJoin={() => {
          if (typeof window !== 'undefined') {
            window.history.pushState({}, '', '/');
          }
          setJoinRoute({ active: false, token: '' });
        }}
      />
    );
  }

  // Auth loading state
  if (!authReady || profileLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl px-6 py-5 flex items-center gap-3 shadow-xs">
          <Loader2 className="w-5 h-5 text-teal-700 animate-spin" />
          <div className="text-xs font-medium text-slate-700">
            Verifying clinic authentication and Cloud Firestore session...
          </div>
        </div>
      </div>
    );
  }

  // Unauthenticated view
  if (!firebaseUser) {
    return <AuthView mode="login" externalError={authFlowError} />;
  }

  // First-time clinic onboarding view
  if (!userProfile) {
    return (
      <AuthView
        mode="onboarding"
        user={firebaseUser}
        isSubmitting={onboardingSubmitting}
        externalError={authFlowError}
        onCompleteOnboarding={handleCompleteOnboarding}
      />
    );
  }

  // Real-time listener permission / clinic revocation recovery state
  if (listenerError) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 shadow-sm">
          <div className="flex items-center gap-2.5 text-rose-700">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <h1 className="text-base font-semibold text-slate-900">
              Clinic Workspace Access Blocked
            </h1>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">{listenerError}</p>
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
            >
              Retry Connection
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const activePatient =
    patients.find((p) => p.id === selectedPatientId) ?? patients[0] ?? null;
  const currentNavLabel =
    NAV_ITEMS.find((n) => n.id === activeModule)?.label ?? 'Dashboard';
  const isClinicOwner = Boolean(
    clinicOwnerUid && firebaseUser && clinicOwnerUid === firebaseUser.uid
  );

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Left Sidebar Navigation */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-50 w-64 bg-navy-950 text-slate-100 flex flex-col shrink-0 transition-transform duration-200 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        {/* Brand Header */}
        <div className="px-5 py-5 border-b border-white/10 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-teal-600 flex items-center justify-center shrink-0">
              <Activity className="w-4 h-4 text-white" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-base tracking-tight text-white whitespace-nowrap">
                MediFollow AI
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                {settings.clinicName}
              </div>
              <div className="text-[10px] font-mono text-teal-300/90 truncate">
                Clinic ID: {userProfile.clinicId}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 text-slate-400 hover:text-white rounded-md"
            aria-label="Close navigation menu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeModule === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-medium transition-colors text-left whitespace-nowrap ${
                  isActive
                    ? 'bg-teal-600 text-white'
                    : 'text-slate-300 hover:bg-white/8 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Clinician Profile Footer + Sign Out */}
        <div className="p-4 border-t border-white/10 space-y-2">
          <button
            type="button"
            onClick={() => handleNavigate('settings')}
            className="w-full flex items-center gap-3 text-left p-2 rounded-lg hover:bg-white/5 transition-colors"
          >
            {!avatarFailed && settings.primaryDoctor.avatarUrl ? (
              <img
                src={settings.primaryDoctor.avatarUrl}
                alt={settings.primaryDoctor.name}
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="w-9 h-9 rounded-full object-cover border border-white/20 shrink-0"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-teal-700 text-white flex items-center justify-center text-xs font-semibold shrink-0">
                {getDisplayInitials(userProfile.displayName || settings.primaryDoctor.name)}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white truncate">
                {userProfile.displayName}
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                {isClinicOwner
                  ? 'Owner'
                  : userProfile.role === 'clinician'
                    ? 'Clinician'
                    : 'Staff'}{' '}
                · {userProfile.email}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={handleSignOut}
            className="w-full flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/8 rounded-lg transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb / Title on left, primary action on right */}
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5 flex items-center justify-between gap-6 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-1 text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span className="whitespace-nowrap">MediFollow AI</span>
                <span aria-hidden="true">/</span>
                <span className="font-medium text-slate-900 truncate">
                  {currentNavLabel}
                </span>
              </div>
              <h1 className="text-lg font-bold text-slate-900 tracking-tight truncate">
                {currentNavLabel}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {isSaving && (
              <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 whitespace-nowrap">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-700" />
                <span>Syncing...</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => handleNavigate('scheduler')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <CalendarClock className="w-3.5 h-3.5 text-teal-700" />
              <span>Schedule Follow-Up</span>
            </button>
            <button
              type="button"
              onClick={handleOpenAddPatient}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Patient</span>
            </button>
          </div>
        </header>

        {/* Required Prototype Disclaimer Banner */}
        <div className="bg-navy-50 border-b border-navy-100 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-navy-900 no-print">
          <div className="flex items-center gap-2">
            <Info className="w-3.5 h-3.5 text-teal-700 shrink-0" aria-hidden="true" />
            <span className="font-medium">
              Prototype only. Not intended for clinical decision-making.
            </span>
          </div>
          <span className="text-[11px] text-slate-500 hidden md:inline">
            {MODULE_DESCRIPTIONS[activeModule]}
          </span>
        </div>

        {/* Active Module Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto space-y-5">
          {feedback && (
            <div
              role="status"
              className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-medium no-print ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              <div className="flex items-center gap-2">
                {feedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                )}
                <span>{feedback.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="p-1 rounded hover:bg-black/5"
                aria-label="Dismiss notification"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {dataLoading ? (
            <div className="space-y-4" aria-busy="true">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div
                    key={i}
                    className="bg-white border border-slate-200 rounded-xl p-4 h-24 animate-pulse"
                  >
                    <div className="h-3 w-24 bg-slate-200 rounded mb-3" />
                    <div className="h-6 w-12 bg-slate-200 rounded" />
                  </div>
                ))}
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-6 h-64 animate-pulse" />
            </div>
          ) : (
            <>
              {activeModule === 'dashboard' && (
                <DashboardView
                  patients={patients}
                  appointments={appointments}
                  checkIns={checkIns}
                  activities={activities}
                  clinicTimezone={resolvedClinicTimezone}
                  todayIso={clinicTodayIso}
                  patientsTruncated={patientPagination.hasMore}
                  appointmentsTruncated={appointmentsTruncated}
                  checkInsTruncated={checkInsTruncated}
                  activitiesTruncated={activitiesTruncated}
                  onNavigate={handleNavigate}
                  onSelectPatient={handleSelectPatient}
                  onOpenAddPatient={handleOpenAddPatient}
                  onMarkCheckInReviewed={handleMarkCheckInReviewed}
                  onResolveContactRequest={handleResolveContactRequest}
                />
              )}

              {activeModule === 'patients' && (
                <PatientManagementView
                  patients={patients}
                  canManageLifecycle={canManagePatientLifecycle}
                  currentUid={firebaseUser.uid}
                  memberDirectory={memberDirectory}
                  membersTruncated={membersTruncated}
                  hasMorePatients={patientPagination.hasMore}
                  patientsLoading={
                    patientPagination.loadingInitial || patientPagination.refreshing
                  }
                  patientsLoadingMore={patientPagination.loadingMore}
                  patientsError={patientPagination.error}
                  lifecycleBusyPatientId={lifecycleBusyPatientId}
                  onLoadMorePatients={() => void handleLoadMorePatients()}
                  onRetryLoadPatients={() => void refreshPatientsAfterMutation()}
                  onRefreshPatients={() => void refreshPatientsAfterMutation()}
                  onSelectPatient={handleSelectPatient}
                  onScheduleForPatient={handleScheduleForPatient}
                  onOpenAddPatient={handleOpenAddPatient}
                  onEditPatient={handleOpenEditPatient}
                  onRequestArchivePatient={handleRequestArchivePatient}
                  onRequestRestorePatient={handleRequestRestorePatient}
                />
              )}

              {activeModule === 'patient-profile' &&
                (activePatient ? (
                  <PatientProfileView
                    patient={activePatient}
                    allPatients={patients}
                    appointments={appointments}
                    checkIns={checkIns}
                    activities={activities}
                    activitiesTruncated={activitiesTruncated}
                    membersTruncated={membersTruncated}
                    clinicTimezone={resolvedClinicTimezone}
                    todayIso={clinicTodayIso}
                    canManageLifecycle={canManagePatientLifecycle}
                    isLifecycleBusy={lifecycleBusyPatientId === activePatient.id}
                    isReminderConsentBusy={
                      reminderConsentBusyPatientId === activePatient.id
                    }
                    currentUid={firebaseUser.uid}
                    memberDirectory={memberDirectory}
                    onBackToList={() => handleNavigate('patients')}
                    onSelectPatient={handleSelectPatient}
                    onEditPatient={handleOpenEditPatient}
                    onUpdatePatientReminderConsent={handleUpdatePatientReminderConsent}
                    onRequestArchivePatient={handleRequestArchivePatient}
                    onRequestRestorePatient={handleRequestRestorePatient}
                    onAddNote={handleAddNote}
                    onScheduleForPatient={handleScheduleForPatient}
                    onCompleteAppointment={handleCompleteAppointment}
                    onMarkAppointmentMissed={handleMarkAppointmentMissed}
                    onEditAppointment={setEditingAppointment}
                    onDeleteAppointment={handleRequestDeleteAppointment}
                    onMarkCheckInReviewed={handleMarkCheckInReviewed}
                  />
                ) : (
                  <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
                    <p className="text-sm font-medium text-slate-700">
                      No patients are currently saved in this clinic. Add your first patient to get started.
                    </p>
                    <div className="flex items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={handleOpenAddPatient}
                        className="px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors"
                      >
                        Add First Patient
                      </button>
                    </div>
                  </div>
                ))}

              {activeModule === 'scheduler' && (
                <FollowUpSchedulerView
                  patients={patients}
                  appointments={appointments}
                  preselectedPatientId={schedulerPreselectPatientId}
                  clinicTimezone={resolvedClinicTimezone}
                  todayIso={clinicTodayIso}
                  reminderLeadTimes={settings.reminderLeadTimes}
                  upcomingRemindersEnabled={settings.notifications.upcomingReminders}
                  dispatchingAppointmentId={dispatchingReminderApptId}
                  clinicId={userProfile.clinicId}
                  appointmentsTruncated={appointmentsTruncated}
                  loadAppointmentsPage={({ cursor, pageSize, status }) =>
                    fetchAppointmentsPage({
                      clinicId: userProfile.clinicId,
                      cursor: cursor as CollectionFirestoreCursor | null,
                      pageSize,
                      status,
                    })
                  }
                  onDispatchMockReminder={handleDispatchMockReminder}
                  onCreateAppointment={handleCreateAppointment}
                  onUpdateReminder={handleUpdateReminder}
                  onCompleteAppointment={handleCompleteAppointment}
                  onEditAppointment={setEditingAppointment}
                  onDeleteAppointment={handleRequestDeleteAppointment}
                  onSelectPatient={handleSelectPatient}
                />
              )}

              {activeModule === 'check-in' && (
                <PatientCheckInView
                  patients={patients}
                  checkIns={checkIns}
                  questions={settings.questionnaire}
                  clinicName={settings.clinicName}
                  clinicId={userProfile.clinicId}
                  checkInsTruncated={checkInsTruncated}
                  loadCheckInsPage={({ cursor, pageSize }) =>
                    fetchCheckInsPage({
                      clinicId: userProfile.clinicId,
                      cursor: cursor as CollectionFirestoreCursor | null,
                      pageSize,
                    })
                  }
                  onSubmitCheckIn={handleSubmitCheckIn}
                  onMarkReviewed={handleMarkCheckInReviewed}
                  onSelectPatient={handleSelectPatient}
                />
              )}

              {activeModule === 'patient-portal' && (
                <PatientPortalView
                  clinicId={userProfile.clinicId}
                  clinicName={settings.clinicName}
                  patients={patients}
                  appointments={appointments}
                  invitations={portalInvitations}
                  checkIns={checkIns}
                  invitationsTruncated={invitationsTruncated}
                  loadInvitationsPage={({ cursor, pageSize, status }) =>
                    fetchPortalInvitationsPage({
                      clinicId: userProfile.clinicId,
                      cursor: cursor as CollectionFirestoreCursor | null,
                      pageSize,
                      status,
                    })
                  }
                  onCreateInvitation={handleCreatePortalInvitation}
                  onRevokeInvitation={handleRevokePortalInvitation}
                  onMarkReviewed={handleMarkCheckInReviewed}
                  onSelectPatient={handleSelectPatient}
                  onPreviewPortalToken={handlePreviewPortalToken}
                  onOpenPortalReview={() => handleNavigate('portal-review')}
                />
              )}

              {activeModule === 'portal-review' && (
                <PortalReviewView
                  clinicId={userProfile.clinicId}
                  clinicName={settings.clinicName}
                  isAuthorizedClinician={Boolean(
                    firebaseUser?.emailVerified && userProfile?.clinicId
                  )}
                  patients={patients}
                  importedCheckIns={checkIns.filter(
                    (c) => c.source === 'patient-portal' || Boolean(c.invitationId)
                  )}
                  onNavigateToPatient={handleSelectPatient}
                  onMarkCheckInReviewed={handleMarkCheckInReviewed}
                  onActionFeedback={showFeedback}
                  onImportSubmission={async (params) => {
                    const result = await requestImportPortalSubmission(params);
                    if (result?.patientId) {
                      void refreshPatientsAfterMutation(result.patientId);
                    }
                    return result;
                  }}
                />
              )}

              {activeModule === 'tracking' && (
                <FollowUpTrackingView
                  patients={patients}
                  appointments={appointments}
                  checkIns={checkIns}
                  doctors={activeClinicDoctors}
                  clinicTimezone={resolvedClinicTimezone}
                  todayIso={clinicTodayIso}
                  initialFilter={trackingFilter}
                  patientsTruncated={patientPagination.hasMore}
                  appointmentsTruncated={appointmentsTruncated}
                  checkInsTruncated={checkInsTruncated}
                  onSelectPatient={handleSelectPatient}
                  onScheduleForPatient={handleScheduleForPatient}
                  onUpdatePatientStatus={handleUpdatePatientStatus}
                  onResolveContactRequest={handleResolveContactRequest}
                  onMarkCheckInReviewedByPatient={handleMarkCheckInReviewedByPatient}
                  onMarkAppointmentMissed={handleMarkAppointmentMissed}
                  onEditAppointment={setEditingAppointment}
                  onDeleteAppointment={handleRequestDeleteAppointment}
                />
              )}

              {activeModule === 'reports' && (
                <ReportsView
                  clinicName={settings.clinicName}
                  patients={patients}
                  appointments={appointments}
                  checkIns={checkIns}
                  doctors={activeClinicDoctors}
                  clinicTimezone={resolvedClinicTimezone}
                  todayIso={clinicTodayIso}
                  patientsTruncated={patientPagination.hasMore}
                  appointmentsTruncated={appointmentsTruncated}
                  checkInsTruncated={checkInsTruncated}
                />
              )}

              {activeModule === 'team' && (
                <TeamManagementView
                  clinicId={userProfile.clinicId}
                  currentUid={firebaseUser.uid}
                  currentUserEmail={userProfile.email}
                  onActionFeedback={showFeedback}
                />
              )}

              {activeModule === 'reminder-delivery' && (
                <ReminderDeliveryView
                  clinicId={userProfile.clinicId}
                  isClinicOwner={isClinicOwner}
                />
              )}

              {activeModule === 'google-calendar' && (
                <GoogleCalendarView
                  appointments={appointments}
                  clinicTimezone={resolvedClinicTimezone}
                  clinicLocation={settings.clinicLocation}
                  todayIso={clinicTodayIso}
                  onActionFeedback={showFeedback}
                />
              )}

              {activeModule === 'google-contacts' && (
                <GoogleContactsView
                  onActionFeedback={showFeedback}
                />
              )}

              {activeModule === 'settings' && (
                <SettingsView
                  clinicId={userProfile.clinicId}
                  isClinicOwner={isClinicOwner}
                  settings={settings}
                  onUpdateSettings={handleUpdateSettings}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Add / Edit Patient Modal */}
      <AddPatientModal
        isOpen={isPatientModalOpen}
        editingPatient={editingPatient}
        clinicTimezone={resolvedClinicTimezone}
        todayIso={clinicTodayIso}
        onClose={() => {
          setIsPatientModalOpen(false);
          setEditingPatient(null);
        }}
        doctors={activeClinicDoctors}
        onAddPatient={handleAddPatient}
        onUpdatePatient={handleUpdatePatient}
      />

      {/* Edit Appointment Modal */}
      <EditAppointmentModal
        appointment={editingAppointment}
        onClose={() => setEditingAppointment(null)}
        onSave={handleUpdateAppointment}
      />

      {/* Archive / Restore / Delete / Reset Confirmation Modal */}
      <ConfirmDialog
        isOpen={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        message={confirmState?.message ?? ''}
        confirmLabel={confirmState?.confirmLabel ?? 'Confirm'}
        tone={confirmState?.tone ?? 'danger'}
        isBusy={Boolean(lifecycleBusyPatientId) || isSaving}
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => {
          if (!lifecycleBusyPatientId && !isSaving) {
            setConfirmState(null);
          }
        }}
      />
    </div>
  );
}
