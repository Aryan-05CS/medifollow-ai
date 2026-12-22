import React from 'react';
import { Loader2, Lock, RefreshCw } from 'lucide-react';

interface GoogleWorkspaceConnectBannerProps {
  title: string;
  description: string;
  isExpired?: boolean;
  isConnecting: boolean;
  error?: string | null;
  connectLabel?: string;
  permissionNote?: string;
  onConnect: () => void;
}

const GoogleMark: React.FC = () => (
  <svg
    className="w-4 h-4 shrink-0"
    viewBox="0 0 24 24"
    aria-hidden="true"
  >
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
    />
  </svg>
);

export const GoogleWorkspaceConnectBanner: React.FC<GoogleWorkspaceConnectBannerProps> = ({
  title,
  description,
  isExpired = false,
  isConnecting,
  error,
  connectLabel,
  permissionNote,
  onConnect,
}) => {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-8 sm:p-10 max-w-xl mx-auto text-center space-y-5 shadow-sm">
      <div className="w-12 h-12 rounded-xl bg-navy-50 border border-navy-100 text-teal-700 flex items-center justify-center mx-auto">
        {isExpired ? (
          <RefreshCw className="w-5 h-5" aria-hidden="true" />
        ) : (
          <Lock className="w-5 h-5" aria-hidden="true" />
        )}
      </div>

      <div className="space-y-1.5">
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
        <p className="text-xs text-slate-600 leading-relaxed max-w-md mx-auto">
          {description}
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="text-left p-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg"
        >
          {error}
        </div>
      )}

      <div className="flex flex-col items-center gap-3">
        <button
          type="button"
          onClick={onConnect}
          disabled={isConnecting}
          className="inline-flex items-center justify-center gap-2.5 px-5 py-2.5 text-sm font-medium text-slate-800 bg-white border border-slate-300 rounded-lg shadow-sm hover:bg-slate-50 disabled:opacity-60 transition-colors"
        >
          {isConnecting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin text-teal-700" aria-hidden="true" />
              <span>Connecting...</span>
            </>
          ) : (
            <>
              <GoogleMark />
              <span>
                {isExpired
                  ? 'Reconnect with Google'
                  : connectLabel || 'Connect with Google'}
              </span>
            </>
          )}
        </button>

        <p className="text-[11px] text-slate-500 max-w-sm leading-relaxed">
          {permissionNote ? `${permissionNote} ` : ''}Your Google access token is kept only
          in browser memory for this session and cleared when you sign out or reload the
          page. No changes are made without your confirmation.
        </p>
      </div>
    </div>
  );
};
