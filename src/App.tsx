import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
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
  ClinicSettings,
  FollowUpStatus,
  FollowUpType,
  ModuleId,
  Patient,
  PortalInvitation,
  ReminderStatus,
  RepeatFrequency,
} from './types';
import { TODAY_ISO, initialSettings } from './data/mockData';
import { OperationType, auth, db, handleFirestoreError } from './firebase';
import {
  UserClinicProfile,
  createAppointmentDoc,
  createCheckInDoc,
  createClinicWorkspace,
  createPatientDoc,
  deleteAppointmentDoc,
  deletePatientCascadeDoc,
  fetchClinicWorkspaceContext,
  fetchUserClinicProfile,
  markCheckInReviewedDoc,
  resetClinicSampleRecords,
  syncUserProfileRole,
  updateAppointmentDoc,
  updateClinicSettingsDoc,
  updatePatientDoc,
  updatePatientNotesAndStatusDoc,
} from './services/clinicService';
import {
  allocateUniquePatientId,
  computePatientSyncAfterAppointmentChange,
  computePatientSyncAfterAppointmentCompletion,
  generateActivityId,
  generateNoteId,
  prependClinicNoteSafely,
  resolveAuthenticatedActorLabel,
} from './utils/patientHelpers';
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
import { FollowUpTrackingView } from './components/FollowUpTrackingView';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';
import { AddPatientModal } from './components/AddPatientModal';
import { EditAppointmentModal } from './components/EditAppointmentModal';
import { ConfirmDialog } from './components/ConfirmDialog';
import {
  requestCreatePortalInvitation,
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
  { id: 'team', label: 'Team & Access', icon: UserCog },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

const MODULE_DESCRIPTIONS: Record<ModuleId, string> = {
  dashboard: 'Clinic follow-up overview, today’s schedule, and staff triage queue',
  patients: 'Fictional diabetes clinic roster with search, care categories, and status filters',
  'patient-profile': 'Care coordination summary, visit history, check-ins, and clinician notes',
  scheduler: 'Schedule recurring follow-up appointments and manage reminder status',
  'check-in': 'Staff preview of configurable patient check-in form and submission queue',
  'patient-portal': 'Generate secure check-in invitations, manage expirations/revocations, and review patient submissions',
  'portal-review': 'Inspect pending patient portal check-ins, import verified answers, or dismiss pending queue items',
  tracking: 'Follow-up workflow tracking across upcoming, overdue, and contact queues',
  reports: 'Operational follow-up completion metrics, print preview, and CSV export',
  team: 'Clinic owner team directory, email-bound staff invitations, role controls, and access status',
  settings: 'Clinic profile, physician identity, alert preferences, and questionnaire setup',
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
  const [profileLoading, setProfileLoading] = useState(false);
  const [onboardingSubmitting, setOnboardingSubmitting] = useState(false);
  const [authFlowError, setAuthFlowError] = useState('');
  const [listenerError, setListenerError] = useState<string | null>(null);

  const [dataLoading, setDataLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  const [activeModule, setActiveModule] = useState<ModuleId>('dashboard');
  const [trackingFilter, setTrackingFilter] = useState<FollowUpStatus | 'All'>('All');
  const [patients, setPatients] = useState<Patient[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [checkIns, setCheckIns] = useState<CheckInSubmission[]>([]);
  const [portalInvitations, setPortalInvitations] = useState<PortalInvitation[]>([]);
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [settings, setSettings] = useState<ClinicSettings>(initialSettings);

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
    onConfirm: () => Promise<void> | void;
  } | null>(null);

  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);

  const resetWorkspaceState = () => {
    setUserProfile(null);
    setClinicOwnerUid('');
    setPatients([]);
    setAppointments([]);
    setCheckIns([]);
    setPortalInvitations([]);
    setActivities([]);
    setSettings(initialSettings);
    setSelectedPatientId('');
    setSchedulerPreselectPatientId(null);
    setTrackingFilter('All');
    setActiveModule('dashboard');
    setIsPatientModalOpen(false);
    setEditingPatient(null);
    setEditingAppointment(null);
    setConfirmState(null);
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
            setSettings(ctx.settings);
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

    setDataLoading(true);
    const loadedFlags = {
      patients: false,
      appointments: false,
      checkIns: false,
      portalInvitations: false,
      activities: false,
    };

    const markLoaded = (key: keyof typeof loadedFlags) => {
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

    const patientsPath = `clinics/${activeClinicId}/patients`;
    const unsubPatients = onSnapshot(
      query(
        collection(db, patientsPath),
        where('clinicId', '==', activeClinicId),
        limit(100)
      ),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as Patient)
          .sort((a, b) => a.id.localeCompare(b.id));
        setPatients(list);
        setSelectedPatientId((prev) =>
          prev && list.some((p) => p.id === prev) ? prev : list[0]?.id ?? ''
        );
        markLoaded('patients');
      },
      (error) => handleListenerFailure(error, patientsPath)
    );

    const appointmentsPath = `clinics/${activeClinicId}/appointments`;
    const unsubAppointments = onSnapshot(
      query(
        collection(db, appointmentsPath),
        where('clinicId', '==', activeClinicId),
        limit(100)
      ),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as Appointment)
          .sort((a, b) => a.date.localeCompare(b.date));
        setAppointments(list);
        markLoaded('appointments');
      },
      (error) => handleListenerFailure(error, appointmentsPath)
    );

    const checkInsPath = `clinics/${activeClinicId}/checkIns`;
    const unsubCheckIns = onSnapshot(
      query(
        collection(db, checkInsPath),
        where('clinicId', '==', activeClinicId),
        limit(100)
      ),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as CheckInSubmission)
          .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
        setCheckIns(list);
        markLoaded('checkIns');
      },
      (error) => handleListenerFailure(error, checkInsPath)
    );

    const invitationsPath = `clinics/${activeClinicId}/portalInvitations`;
    const unsubInvitations = onSnapshot(
      query(
        collection(db, invitationsPath),
        where('clinicId', '==', activeClinicId),
        limit(100)
      ),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as PortalInvitation)
          .sort((a, b) => (b.createdAtLabel || '').localeCompare(a.createdAtLabel || ''));
        setPortalInvitations(list);
        markLoaded('portalInvitations');
      },
      (error) => handleListenerFailure(error, invitationsPath)
    );

    const activitiesPath = `clinics/${activeClinicId}/activities`;
    const unsubActivities = onSnapshot(
      query(
        collection(db, activitiesPath),
        where('clinicId', '==', activeClinicId),
        limit(50)
      ),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as ActivityItem)
          .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        setActivities(list);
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
        setSettings(data);
        if (typeof data.ownerUid === 'string') {
          setClinicOwnerUid(data.ownerUid);
        }
      },
      (error) => handleListenerFailure(error, clinicDocPath)
    );

    const memberDocPath = `clinics/${activeClinicId}/members/${firebaseUser.uid}`;
    const unsubMember = onSnapshot(
      doc(db, 'clinics', activeClinicId, 'members', firebaseUser.uid),
      (snap) => {
        if (!snap.exists()) {
          setListenerError('Your clinic membership record was not found.');
          setDataLoading(false);
          return;
        }
        const memberData = snap.data() as { status?: string; role?: 'clinician' | 'staff' };
        if (memberData.status !== 'active') {
          setListenerError('Your clinic membership access has been revoked by the clinic owner.');
          setDataLoading(false);
          return;
        }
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
      unsubPatients();
      unsubAppointments();
      unsubCheckIns();
      unsubInvitations();
      unsubActivities();
      unsubClinic();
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

  const currentTimeLabel = () => {
    const now = new Date();
    const hours = now.getHours();
    const mins = now.getMinutes().toString().padStart(2, '0');
    const period = hours >= 12 ? 'PM' : 'AM';
    const h12 = (hours % 12 || 12).toString().padStart(2, '0');
    return `${TODAY_ISO} ${h12}:${mins} ${period}`;
  };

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
    });

  const handleCompleteOnboarding = async (input: {
    clinicId: string;
    clinicName: string;
    role: 'clinician' | 'staff';
    specialty: string;
    seedSampleData: boolean;
  }) => {
    if (!firebaseUser) return;
    setOnboardingSubmitting(true);
    setAuthFlowError('');
    try {
      const result = await createClinicWorkspace({
        user: firebaseUser,
        ...input,
      });
      setSettings(result.settings);
      setClinicOwnerUid(result.ownerUid);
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
    resetWorkspaceState();
    await signOut(auth);
  };

  const handleNavigate = (module: ModuleId, filter?: FollowUpStatus | 'All') => {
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
            createdAt: TODAY_ISO,
            category: 'Administrative',
            text: 'Sample patient registered in Cloud Firestore prototype.',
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
            status: newPatient.nextFollowUp < TODAY_ISO ? 'Overdue' : 'Scheduled',
            reminderStatus: 'Scheduled',
            notes: 'Initial scheduled follow-up from patient registration.',
          }
        : undefined;

      const activity = buildActivityRecord({
        type: 'patient',
        title: `New sample patient registered: ${newPatient.name}`,
        detail: `${newPatient.careCategory} · Assigned to ${newPatient.assignedDoctorName}`,
        patientId: newId,
      });

      await createPatientDoc(activeClinicId, firebaseUser.uid, newPatient, initialApt, {
        existingPatientIds,
        activity,
      });

      if (!selectedPatientId) {
        setSelectedPatientId(newId);
      }
      showFeedback(
        'success',
        `Sample patient ${newPatient.name} (${newId}) saved to Cloud Firestore.`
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
        title: `Updated sample patient record: ${updated.name}`,
        detail: `${updated.careCategory} · ${updated.assignedDoctorName}`,
        patientId: updated.id,
      });
      await updatePatientDoc(activeClinicId, updated, relatedApts, relatedChks, {
        uid: firebaseUser.uid,
        activity,
      });
      showFeedback('success', `Updated sample patient record for ${updated.name}.`);
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to update patient in Firestore.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleRequestDeletePatient = (patient: Patient) => {
    if (!firebaseUser || !activeClinicId) return;
    const actorUid = firebaseUser.uid;
    setConfirmState({
      title: 'Delete Sample Patient Record',
      message: `Remove fictional patient "${patient.name}" (${patient.id}) along with their scheduled appointments and check-in history from Cloud Firestore?`,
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
            title: `Removed sample patient: ${patient.name}`,
            detail: `Deleted fictional record ${patient.id} and associated sample appointments.`,
            patientId: patient.id,
          });
          await deletePatientCascadeDoc(activeClinicId, patient.id, aptIds, chkIds, {
            uid: actorUid,
            activity,
          });
          showFeedback('success', `Deleted sample patient ${patient.name} (${patient.id}).`);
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
      const isOverdue = input.date < TODAY_ISO;
      const newApt: Appointment = {
        id: `APT-${Date.now()}`,
        patientId: patient.id,
        patientName: patient.name,
        doctorName: patient.assignedDoctorName,
        date: input.date,
        time: input.time,
        type: input.type,
        repeatFrequency: input.repeatFrequency,
        status: isOverdue ? 'Overdue' : 'Scheduled',
        reminderStatus: input.reminderStatus,
        notes: input.notes,
      };

      const activity = buildActivityRecord({
        type: 'appointment',
        title: `Follow-up scheduled for ${patient.name}`,
        detail: `${input.date} at ${input.time} · ${input.type} (${input.repeatFrequency})`,
        patientId: patient.id,
      });

      await createAppointmentDoc(
        activeClinicId,
        firebaseUser.uid,
        newApt,
        input.date,
        isOverdue ? 'Overdue' : 'Upcoming',
        activity
      );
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
    setIsSaving(true);
    try {
      const nextAppointments = appointments.map((a) =>
        a.id === updated.id ? updated : a
      );
      const sync = computePatientSyncFromAppointments(
        updated.patientId,
        nextAppointments
      );
      const activity = buildActivityRecord({
        type: 'appointment',
        title: `Updated follow-up for ${updated.patientName}`,
        detail: `${updated.date} at ${updated.time} · ${updated.type} (${updated.status})`,
        patientId: updated.patientId,
      });
      await updateAppointmentDoc(
        activeClinicId,
        updated,
        {
          patientId: updated.patientId,
          nextFollowUp: sync.nextFollowUp,
          status: sync.status,
        },
        { uid: firebaseUser.uid, activity }
      );
      showFeedback('success', `Updated appointment for ${updated.patientName}.`);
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
      title: 'Delete Sample Appointment',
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

    setIsSaving(true);
    try {
      const activity = buildActivityRecord({
        type: 'appointment',
        title: `Reminder marked "${reminderStatus}" for ${apt.patientName}`,
        detail: `${apt.date} at ${apt.time} · ${apt.type}`,
        patientId: apt.patientId,
      });
      await updateAppointmentDoc(
        activeClinicId,
        { ...apt, reminderStatus },
        undefined,
        { uid: firebaseUser.uid, activity }
      );
      showFeedback('success', `Reminder marked "${reminderStatus}" for ${apt.patientName}.`);
    } catch (err) {
      showFeedback(
        'error',
        formatFirestoreErrorMessage(err, 'Failed to update reminder status.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleCompleteAppointment = async (appointmentId: string) => {
    if (!firebaseUser || !activeClinicId) return;
    const apt = appointments.find((a) => a.id === appointmentId);
    if (!apt) return;

    setIsSaving(true);
    try {
      const updatedApt: Appointment = { ...apt, status: 'Completed' };
      const nextAppointments = appointments.map((a) =>
        a.id === appointmentId ? updatedApt : a
      );
      const completionSync = computePatientSyncAfterAppointmentCompletion({
        completedAppointment: updatedApt,
        nextAppointments,
        todayIso: TODAY_ISO,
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
      createdAt: TODAY_ISO,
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
      showFeedback('success', `Saved sample check-in for ${patient.name} to Firestore.`);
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
        patient.nextFollowUp && patient.nextFollowUp >= TODAY_ISO
          ? 'Upcoming'
          : 'Completed';

      const noteResult = prependClinicNoteSafely(patient.clinicNotes, {
        id: generateNoteId(),
        author: authenticatedActorLabel,
        createdAt: TODAY_ISO,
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
      setSettings(updated);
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

  const handleRequestResetDemoData = () => {
    if (!firebaseUser || !activeClinicId) return;
    setConfirmState({
      title: 'Restore Default Sample Data',
      message: `Replace all patients, appointments, check-ins, and activity logs in clinic "${activeClinicId}" with the original fictional sample dataset?`,
      confirmLabel: 'Restore Sample Data',
      onConfirm: async () => {
        setIsSaving(true);
        try {
          await resetClinicSampleRecords(activeClinicId, firebaseUser.uid);
          setConfirmState(null);
          showFeedback(
            'success',
            'Restored default fictional sample dataset in Cloud Firestore.'
          );
        } catch (err) {
          showFeedback(
            'error',
            formatFirestoreErrorMessage(err, 'Failed to restore sample data.')
          );
        } finally {
          setIsSaving(false);
        }
      },
    });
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
                setSettings(ctx.settings);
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
            {!avatarFailed ? (
              <img
                src={settings.primaryDoctor.avatarUrl}
                alt={settings.primaryDoctor.name}
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="w-9 h-9 rounded-full object-cover border border-white/20 shrink-0"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-teal-700 text-white flex items-center justify-center text-xs font-semibold shrink-0">
                CB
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
              Prototype only. Sample data is fictional. Not intended for clinical
              decision-making.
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
                  onSelectPatient={handleSelectPatient}
                  onScheduleForPatient={handleScheduleForPatient}
                  onOpenAddPatient={handleOpenAddPatient}
                  onEditPatient={handleOpenEditPatient}
                  onDeletePatient={handleRequestDeletePatient}
                />
              )}

              {activeModule === 'patient-profile' &&
                (activePatient ? (
                  <PatientProfileView
                    patient={activePatient}
                    allPatients={patients}
                    appointments={appointments}
                    checkIns={checkIns}
                    onBackToList={() => handleNavigate('patients')}
                    onSelectPatient={handleSelectPatient}
                    onEditPatient={handleOpenEditPatient}
                    onDeletePatient={handleRequestDeletePatient}
                    onAddNote={handleAddNote}
                    onScheduleForPatient={handleScheduleForPatient}
                    onCompleteAppointment={handleCompleteAppointment}
                    onEditAppointment={setEditingAppointment}
                    onDeleteAppointment={handleRequestDeleteAppointment}
                    onMarkCheckInReviewed={handleMarkCheckInReviewed}
                  />
                ) : (
                  <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
                    <p className="text-sm font-medium text-slate-700">
                      No sample patients are currently saved in this clinic.
                    </p>
                    <div className="flex items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={handleOpenAddPatient}
                        className="px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors"
                      >
                        Add Sample Patient
                      </button>
                      <button
                        type="button"
                        onClick={handleRequestResetDemoData}
                        className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
                      >
                        Restore Sample Data
                      </button>
                    </div>
                  </div>
                ))}

              {activeModule === 'scheduler' && (
                <FollowUpSchedulerView
                  patients={patients}
                  appointments={appointments}
                  preselectedPatientId={schedulerPreselectPatientId}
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
                />
              )}

              {activeModule === 'tracking' && (
                <FollowUpTrackingView
                  patients={patients}
                  appointments={appointments}
                  checkIns={checkIns}
                  doctors={settings.staffDoctors}
                  initialFilter={trackingFilter}
                  onSelectPatient={handleSelectPatient}
                  onScheduleForPatient={handleScheduleForPatient}
                  onUpdatePatientStatus={handleUpdatePatientStatus}
                  onResolveContactRequest={handleResolveContactRequest}
                  onMarkCheckInReviewedByPatient={handleMarkCheckInReviewedByPatient}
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
                  doctors={settings.staffDoctors}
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

              {activeModule === 'settings' && (
                <SettingsView
                  clinicId={userProfile.clinicId}
                  isClinicOwner={isClinicOwner}
                  settings={settings}
                  onUpdateSettings={handleUpdateSettings}
                  onRequestResetDemoData={handleRequestResetDemoData}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Add / Edit Fictional Patient Modal */}
      <AddPatientModal
        isOpen={isPatientModalOpen}
        editingPatient={editingPatient}
        onClose={() => {
          setIsPatientModalOpen(false);
          setEditingPatient(null);
        }}
        doctors={settings.staffDoctors}
        onAddPatient={handleAddPatient}
        onUpdatePatient={handleUpdatePatient}
      />

      {/* Edit Appointment Modal */}
      <EditAppointmentModal
        appointment={editingAppointment}
        onClose={() => setEditingAppointment(null)}
        onSave={handleUpdateAppointment}
      />

      {/* Delete / Reset Confirmation Modal */}
      <ConfirmDialog
        isOpen={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        message={confirmState?.message ?? ''}
        confirmLabel={confirmState?.confirmLabel ?? 'Confirm'}
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
}
