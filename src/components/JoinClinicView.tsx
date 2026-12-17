import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Building2,
  CheckCircle2,
  Info,
  Loader2,
  LogIn,
  LogOut,
  ShieldCheck,
} from 'lucide-react';
import { User, signInWithPopup, signOut } from 'firebase/auth';
import { auth, googleProvider } from '../firebase';
import { UserClinicProfile } from '../services/clinicService';
import {
  StaffJoinSessionResponse,
  fetchStaffJoinSession,
  requestAcceptStaffInvitation,
} from '../services/teamClient';
import { isValidPortalTokenFormat } from '../utils/portalTokenUrl';

interface JoinClinicViewProps {
  initialToken: string;
  authReady: boolean;
  firebaseUser: User | null;
  userProfile: UserClinicProfile | null;
  profileLoading: boolean;
  onJoinCompleted: () => Promise<void>;
  onExitJoin: () => void;
}

export const JoinClinicView: React.FC<JoinClinicViewProps> = ({
  initialToken,
  authReady,
  firebaseUser,
  userProfile,
  profileLoading,
  onJoinCompleted,
  onExitJoin,
}) => {
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');

  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionError, setSessionError] = useState('');
  const [session, setSession] = useState<StaffJoinSessionResponse | null>(null);

  const [displayName, setDisplayName] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [accepting, setAccepting] = useState(false);
  const [acceptedClinicName, setAcceptedClinicName] = useState('');

  const validTokenFormat = isValidPortalTokenFormat(initialToken);

  useEffect(() => {
    if (firebaseUser?.displayName && !displayName) {
      setDisplayName(firebaseUser.displayName);
    }
  }, [firebaseUser, displayName]);

  const loadInviteSession = useCallback(async () => {
    if (!validTokenFormat || !firebaseUser || !firebaseUser.emailVerified || userProfile) {
      return;
    }
    setSessionLoading(true);
    setSessionError('');
    setSession(null);
    try {
      const data = await fetchStaffJoinSession(initialToken);
      setSession(data);
      setSpecialty((prev) =>
        prev ||
        (data.role === 'clinician'
          ? 'Diabetes & Follow-Up Care'
          : 'Clinic Care Coordination')
      );
    } catch (err) {
      setSessionError(
        err instanceof Error
          ? err.message
          : 'Unable to verify this staff invitation link.'
      );
    } finally {
      setSessionLoading(false);
    }
  }, [validTokenFormat, firebaseUser, userProfile, initialToken]);

  useEffect(() => {
    if (authReady && !profileLoading && firebaseUser && !userProfile && validTokenFormat) {
      void loadInviteSession();
    }
  }, [authReady, profileLoading, firebaseUser, userProfile, validTokenFormat, loadInviteSession]);

  const handleGoogleSignIn = async () => {
    setAuthError('');
    setSigningIn(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      if (!cred.user.emailVerified) {
        setAuthError(
          'Your Google account email must be verified before accepting a clinic invitation.'
        );
        await signOut(auth);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unable to sign in with Google.';
      if (msg.includes('popup-closed-by-user')) {
        setAuthError('Sign-in popup was closed before completing authentication.');
      } else {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSwitchAccount = async () => {
    setSession(null);
    setSessionError('');
    setAuthError('');
    await signOut(auth);
  };

  const handleAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validTokenFormat || !session) return;
    setAccepting(true);
    setSessionError('');
    try {
      const res = await requestAcceptStaffInvitation({
        token: initialToken,
        displayName: displayName.trim() || undefined,
        specialty: specialty.trim() || undefined,
      });
      setAcceptedClinicName(res.clinicName);
      await onJoinCompleted();
    } catch (err) {
      setSessionError(
        err instanceof Error ? err.message : 'Unable to accept this staff invitation.'
      );
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between">
      <div className="bg-navy-50 border-b border-navy-100 px-6 py-2.5 flex items-center justify-center gap-2 text-xs text-navy-900">
        <Info className="w-3.5 h-3.5 text-teal-700 shrink-0" aria-hidden="true" />
        <span className="font-medium">
          MediFollow AI Staff Onboarding · Verified Google email required to accept invitation
        </span>
      </div>

      <div className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          <div className="bg-navy-950 text-white px-6 py-5">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-teal-600 flex items-center justify-center shrink-0">
                <Activity className="w-5 h-5 text-white" aria-hidden="true" />
              </div>
              <div>
                <h1 className="font-display text-base font-bold tracking-tight">
                  MediFollow AI
                </h1>
                <p className="text-xs text-slate-300">Clinic Team Invitation</p>
              </div>
            </div>
          </div>

          <div className="p-6 space-y-4">
            {!validTokenFormat ? (
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-rose-700 text-sm font-semibold">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>Invalid Staff Invitation Link</span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  This invitation link is missing a valid security token. Please open the exact
                  link shared by your clinic owner.
                </p>
                <button
                  type="button"
                  onClick={onExitJoin}
                  className="w-full px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800"
                >
                  Return to MediFollow AI
                </button>
              </div>
            ) : acceptedClinicName ? (
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-emerald-700 text-sm font-semibold">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Joined {acceptedClinicName}</span>
                </div>
                <p className="text-xs text-slate-600">
                  Your clinic membership is active. Opening your workspace now...
                </p>
              </div>
            ) : !authReady || profileLoading ? (
              <div className="py-6 flex items-center justify-center gap-2.5 text-xs text-slate-600">
                <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
                <span>Checking authentication status...</span>
              </div>
            ) : !firebaseUser ? (
              <div className="space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Sign In to Review Invitation
                  </h2>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Sign in with the verified Google email address that received this invitation.
                  </p>
                </div>

                {authError && (
                  <div className="p-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg">
                    {authError}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void handleGoogleSignIn()}
                  disabled={signingIn}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-60"
                >
                  {signingIn ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Signing in...</span>
                    </>
                  ) : (
                    <>
                      <LogIn className="w-4 h-4" />
                      <span>Sign in with Google</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={onExitJoin}
                  className="w-full px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  Cancel
                </button>
              </div>
            ) : userProfile ? (
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-amber-800 text-sm font-semibold">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>Account Already Assigned to a Clinic</span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  You are signed in as <span className="font-medium">{firebaseUser.email}</span>,
                  which already belongs to Clinic ID{' '}
                  <span className="font-mono text-slate-800">{userProfile.clinicId}</span>. Each
                  MediFollow AI account supports a single clinic workspace.
                </p>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={onExitJoin}
                    className="w-full px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800"
                  >
                    Open My Clinic Workspace
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSwitchAccount()}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out &amp; Use Another Google Account</span>
                  </button>
                </div>
              </div>
            ) : sessionLoading ? (
              <div className="py-6 flex items-center justify-center gap-2.5 text-xs text-slate-600">
                <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
                <span>Validating your staff invitation...</span>
              </div>
            ) : sessionError || !session ? (
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-rose-700 text-sm font-semibold">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>Invitation Unavailable</span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {sessionError ||
                    'This invitation is invalid, expired, revoked, or issued for another email address.'}
                </p>
                <p className="text-[11px] text-slate-500">
                  Signed in as <span className="font-mono">{firebaseUser.email}</span>
                </p>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSwitchAccount()}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Switch Google Account</span>
                  </button>
                  <button
                    type="button"
                    onClick={onExitJoin}
                    className="w-full px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    Return Home
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleAccept} noValidate className="space-y-4">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-teal-700">
                    <Building2 className="w-3.5 h-3.5" />
                    <span>Verified Staff Invitation</span>
                  </div>
                  <h2 className="text-base font-semibold text-slate-900 mt-1">
                    Join {session.clinicName}
                  </h2>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Invited Email</span>
                    <span className="font-mono font-medium text-slate-900">
                      {session.invitedEmail}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Assigned Role</span>
                    <span className="font-semibold text-teal-800 capitalize">
                      {session.role === 'clinician' ? 'Clinician / Doctor' : 'Clinic Staff'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Expires</span>
                    <span className="font-mono text-slate-700">
                      {session.expiresAt.slice(0, 10)}
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Display Name
                  </label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Dr. Jordan Taylor"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Specialty / Department
                  </label>
                  <input
                    type="text"
                    value={specialty}
                    onChange={(e) => setSpecialty(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>

                <div className="flex items-start gap-2 text-[11px] text-slate-500">
                  <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                  <span>
                    Accepting grants clinic-isolated access under {session.clinicName}. Your clinic
                    owner manages role and access permissions.
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleSwitchAccount()}
                    className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    Switch Account
                  </button>
                  <button
                    type="submit"
                    disabled={accepting}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    {accepting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Joining Clinic...</span>
                      </>
                    ) : (
                      <span>Accept &amp; Join Clinic</span>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
