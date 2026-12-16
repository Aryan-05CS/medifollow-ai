import React, { useState } from 'react';
import { Activity, Building2, Info, Loader2, LogIn, ShieldCheck } from 'lucide-react';
import { User, signInWithPopup, signOut } from 'firebase/auth';
import { auth, googleProvider } from '../firebase';
import { sanitizeId } from '../services/clinicService';

interface AuthViewProps {
  mode: 'login' | 'onboarding';
  user?: User | null;
  isSubmitting?: boolean;
  externalError?: string;
  onCompleteOnboarding?: (input: {
    clinicId: string;
    clinicName: string;
    role: 'clinician' | 'staff';
    specialty: string;
    seedSampleData: boolean;
  }) => Promise<void>;
}

export const AuthView: React.FC<AuthViewProps> = ({
  mode,
  user,
  isSubmitting = false,
  externalError = '',
  onCompleteOnboarding,
}) => {
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const defaultClinicId = user
    ? sanitizeId(`clinic-${user.uid.slice(0, 8).toLowerCase()}`)
    : 'clinic-harborview';
  const [clinicName, setClinicName] = useState('Harborview Diabetes & Metabolic Clinic');
  const [clinicId, setClinicId] = useState(defaultClinicId);
  const [role, setRole] = useState<'clinician' | 'staff'>('clinician');
  const [specialty, setSpecialty] = useState('Adult Diabetes Care Coordination');
  const [seedSampleData, setSeedSampleData] = useState(true);

  const handleGoogleSignIn = async () => {
    setAuthError('');
    setSigningIn(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      if (!cred.user.emailVerified) {
        setAuthError(
          'Your Google account email must be verified to access clinic records.'
        );
        await signOut(auth);
      }
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Unable to sign in with Google.';
      if (msg.includes('popup-closed-by-user')) {
        setAuthError('Sign-in popup was closed before completing login.');
      } else {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleOnboardingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    const cleanedId = sanitizeId(clinicId);
    if (cleanedId.length < 3) {
      setAuthError('Clinic ID must be at least 3 alphanumeric or hyphen characters.');
      return;
    }
    if (clinicName.trim().length < 2) {
      setAuthError('Please enter a clinic name.');
      return;
    }
    if (onCompleteOnboarding) {
      await onCompleteOnboarding({
        clinicId: cleanedId,
        clinicName: clinicName.trim(),
        role,
        specialty: specialty.trim() || 'Diabetes Care Coordination',
        seedSampleData,
      });
    }
  };

  const displayError = externalError || authError;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between">
      {/* Prototype Disclaimer Strip */}
      <div className="bg-navy-50 border-b border-navy-100 px-6 py-2.5 flex items-center justify-center gap-2 text-xs text-navy-900">
        <Info className="w-3.5 h-3.5 text-teal-700 shrink-0" aria-hidden="true" />
        <span className="font-medium">
          Prototype only. Sample data is fictional. Not intended for clinical decision-making.
        </span>
      </div>

      <div className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          <div className="bg-navy-950 text-white px-6 py-6">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-teal-600 flex items-center justify-center shrink-0">
                <Activity className="w-5 h-5 text-white" aria-hidden="true" />
              </div>
              <div>
                <h1 className="font-display text-lg font-bold tracking-tight">
                  MediFollow AI
                </h1>
                <p className="text-xs text-slate-300">
                  Diabetes Clinic Care Coordination Prototype
                </p>
              </div>
            </div>
          </div>

          {mode === 'login' ? (
            <div className="p-6 space-y-5">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Doctor &amp; Clinic Staff Sign-In
                </h2>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  Authenticate with Firebase to access your assigned clinic&apos;s
                  Cloud Firestore workspace. All patient and appointment records are isolated
                  by Clinic ID.
                </p>
              </div>

              {displayError && (
                <div className="p-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg">
                  {displayError}
                </div>
              )}

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={signingIn}
                className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-2.5 text-sm font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-60 transition-colors"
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

              <div className="pt-3 border-t border-slate-100 flex items-start gap-2.5 text-xs text-slate-500">
                <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                <p className="leading-relaxed">
                  Development prototype environment. Do not enter real patient medical
                  information.
                </p>
              </div>
            </div>
          ) : (
            <form onSubmit={handleOnboardingSubmit} noValidate className="p-6 space-y-4">
              <div>
                <div className="flex items-center gap-2 text-xs font-medium text-teal-700">
                  <Building2 className="w-3.5 h-3.5" />
                  <span>First-Time Clinic Assignment</span>
                </div>
                <h2 className="text-base font-semibold text-slate-900 mt-1">
                  Initialize Your Clinic Workspace
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Signed in as <span className="font-medium text-slate-700">{user?.email}</span>
                </p>
              </div>

              {displayError && (
                <div className="p-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg">
                  {displayError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Clinic Name
                </label>
                <input
                  type="text"
                  value={clinicName}
                  onChange={(e) => setClinicName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Assigned Clinic ID
                  </label>
                  <input
                    type="text"
                    value={clinicId}
                    onChange={(e) => setClinicId(sanitizeId(e.target.value))}
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Workspace Role
                  </label>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as 'clinician' | 'staff')}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  >
                    <option value="clinician">Clinician / Doctor</option>
                    <option value="staff">Clinic Staff / Coordinator</option>
                  </select>
                </div>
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

              <label className="flex items-start gap-2.5 p-3 bg-slate-50 border border-slate-200 rounded-lg cursor-pointer">
                <input
                  type="checkbox"
                  checked={seedSampleData}
                  onChange={(e) => setSeedSampleData(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  Load 10 fictional sample patients, follow-up appointments, and check-ins into
                  this clinic&apos;s Firestore database for testing.
                </span>
              </label>

              <div className="flex items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => signOut(auth)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  Switch Account
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-60 transition-colors"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Provisioning Clinic...</span>
                    </>
                  ) : (
                    <span>Enter Clinic Workspace</span>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
