'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import type { Session } from '@supabase/supabase-js';
import dynamic from 'next/dynamic';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Toaster } from './components/ui/sonner';
import { IdleLogoutWarningDialog } from './components/IdleLogoutWarningDialog';
import { Login } from './components/Login';
import { BranchStaffInvitation } from './components/BranchStaffInvitation';
import { LogoutConfirmationDialog } from './components/LogoutConfirmationDialog';
import { AccountProvider } from './contexts/AccountContext';
import { useIdleTimer } from './hooks/useIdleTimer';
import {
  Account,
  accountFromUser,
  isPendingBranchInvitation,
  type BranchInvitationRole,
  isPendingDeliveryRiderInvitation,
  isPendingFranchiseAdminInvitation,
  signOut,
} from './lib/auth';
import { supabase } from './lib/supabase/client';
import { resolveStaffRoute, staffDashboardPath } from './lib/staffRoutes';

// Lazy-load each persona app so a page load only compiles/downloads the one
// that's actually shown instead of every dashboard bundle.
const SuperAdminApp = dynamic(
  () => import('./super-admin/SuperAdminApp').then((m) => m.SuperAdminApp),
  { ssr: false },
);
const FranchiseAdminApp = dynamic(
  () => import('./franchise-admin/FranchiseAdminApp').then((m) => m.FranchiseAdminApp),
  { ssr: false },
);
const BranchOwnerApp = dynamic(
  () => import('./branch-owner/BranchOwnerApp').then((m) => m.BranchOwnerApp),
  { ssr: false },
);
const BranchManagerApp = dynamic(
  () => import('./branch-manager/BranchManagerApp').then((m) => m.BranchManagerApp),
  { ssr: false },
);

const AUTH_RESTORE_TIMEOUT_MS = 5_000;
const IDLE_TIMEOUT_MS = 15 * 60_000;
const IDLE_WARNING_SECONDS = 60;

export default function App({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const staffRoute = resolveStaffRoute(pathname);
  const [account, setAccount] = useState<Account | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  const [branchInvitationRole, setBranchInvitationRole] = useState<BranchInvitationRole | null>(null);
  const [invitationActivation, setInvitationActivation] = useState(false);
  const [invitationLinkError, setInvitationLinkError] = useState<string>();
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [showIdleWarning, setShowIdleWarning] = useState(false);
  const passwordRecoveryRef = useRef(false);
  const needsRoleRedirect = !!account && (!staffRoute || staffRoute.role !== account.role);
  const roleRedirectPath = account && (pathname === '/' || staffRoute) && needsRoleRedirect
    ? staffDashboardPath(account.role)
    : null;

  useEffect(() => {
    if (roleRedirectPath) router.replace(roleRedirectPath);
  }, [roleRedirectPath, router]);

  const idleTimer = useIdleTimer({
    enabled: account !== null,
    idleMs: IDLE_TIMEOUT_MS,
    warningMs: IDLE_WARNING_SECONDS * 1000,
    onWarning: () => setShowIdleWarning(true),
    onTimeout: () => {
      setShowIdleWarning(false);
      void handleLogout('inactivity');
    },
  });

  useEffect(() => {
    const url = new URL(window.location.href);
    const invitation = url.searchParams.get('invitation');
    if (url.pathname === '/' && (invitation === 'branch-owner' || invitation === 'branch-manager')) {
      // An explicit invitation must not fall through to an existing staff session.
      setBranchInvitationRole(invitation);
      return;
    }
    // Supabase reports a dead invite link (expired or already used) in the fragment.
    if (invitation === 'franchise-admin' && new URLSearchParams(url.hash.slice(1)).has('error_code')) {
      setInvitationLinkError('This invitation link has expired or was already used. Ask your Super Administrator to resend it.');
      window.history.replaceState(null, '', '/');
    }

    let mounted = true;
    let restoreTimedOut = false;
    const restoreTimer = window.setTimeout(() => {
      if (!mounted) return;
      restoreTimedOut = true;
      setAccount(null);
      setAuthReady(true);

      // Fail closed when session restoration stalls. Local scope clears only
      // this browser; a separate device remains signed in.
      void supabase.auth.signOut({ scope: 'local' });
    }, AUTH_RESTORE_TIMEOUT_MS);

    const applySession = (session: Session | null) => {
      if (!mounted) return;
      window.clearTimeout(restoreTimer);

      if (!session || passwordRecoveryRef.current) {
        setAccount(null);
        setShowIdleWarning(false);
        setAuthReady(true);
        return;
      }

      if (isPendingDeliveryRiderInvitation(session.user)) {
        setAccount(null);
        setAuthReady(false);
        window.location.replace('/delivery-rider-invitation?session=verified');
        return;
      }

      const invitationRole = session.user.app_metadata?.role;
      if ((invitationRole === 'branch-owner' || invitationRole === 'branch-manager') &&
          isPendingBranchInvitation(session.user, invitationRole)) {
        // Keep legacy callbacks on the same setup screen through confirmation.
        setAccount(null);
        setAuthReady(false);
        window.location.replace('/?invitation=' + invitationRole);
        return;
      }

      if (isPendingFranchiseAdminInvitation(session.user)) {
        setInvitationActivation(true);
        setAccount(null);
        setAuthReady(true);
        return;
      }

      const restored = accountFromUser(session.user);
      setInvitationActivation(false);
      setAccount(restored.account);
      setAuthReady(true);

      if (!restored.account) {
        // Run outside the auth callback to avoid blocking later auth events.
        window.setTimeout(() => {
          void supabase.auth.signOut({ scope: 'local' });
        }, 0);
      }
    };

    // Restore a valid persisted session on normal refresh. If INITIAL_SESSION
    // arrives only after the timeout above, ignore it and keep the user logged
    // out; later SIGNED_IN events are still accepted as intentional logins.
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        window.clearTimeout(restoreTimer);
        passwordRecoveryRef.current = true;
        setPasswordRecovery(true);
        setAccount(null);
        setShowIdleWarning(false);
        setAuthReady(true);
        return;
      }

      if (event === 'INITIAL_SESSION' && restoreTimedOut) {
        if (session) {
          window.setTimeout(() => {
            void supabase.auth.signOut({ scope: 'local' });
          }, 0);
        }
        return;
      }

      applySession(session);
    });

    return () => {
      mounted = false;
      window.clearTimeout(restoreTimer);
      subscription.unsubscribe();
    };
  }, []);

  const requestLogout = () => setShowLogoutConfirm(true);

  const handlePasswordReset = async () => {
    // A verified recovery code creates a temporary authenticated session. End it after
    // the password changes so the user deliberately signs in with the new one.
    await supabase.auth.signOut();
    passwordRecoveryRef.current = false;
    setPasswordRecovery(false);
    setAccount(null);
    window.history.replaceState({}, document.title, window.location.pathname);
  };

  const handleInvitationActivation = (activatedAccount: Account) => {
    setInvitationActivation(false);
    setAccount(activatedAccount);
    window.history.replaceState({}, document.title, window.location.pathname);
  };

  const handleLogout = async (reason: 'manual' | 'inactivity') => {
    if (loggingOut) return;

    setLoggingOut(true);
    try {
      await signOut();
      setShowLogoutConfirm(false);
      setShowIdleWarning(false);
      setAccount(null);
      router.replace('/');
      if (reason === 'inactivity') {
        toast.info('You have been logged out due to inactivity.');
      } else {
        toast.success('You have been successfully logged out.');
      }
    } catch (logoutError) {
      toast.error(logoutError instanceof Error ? logoutError.message : 'Could not log out. Please try again.');
      // Still signed in, so keep inactivity protection armed.
      idleTimer.reset();
    } finally {
      setLoggingOut(false);
    }
  };

  const handleAccountUpdate = (patch: Partial<Account>) => {
    setAccount((current) => (current ? { ...current, ...patch } : current));
  };

  // Let Next.js render its not-found boundary for invalid role/screen URLs.
  if (pathname !== '/' && !staffRoute) return children;

  if (branchInvitationRole) return <BranchStaffInvitation role={branchInvitationRole} />;

  if (!authReady || needsRoleRedirect) {
    return (
      <main
        className="flex min-h-screen items-center justify-center bg-[#e8e8e8] text-gray-700"
        aria-busy="true"
      >
        <div className="flex items-center gap-3" role="status">
          <Loader2 className="h-5 w-5 animate-spin text-[#007BC1]" aria-hidden="true" />
          <span className="text-sm font-medium">
            {authReady ? 'Opening your dashboard…' : 'Restoring your secure session…'}
          </span>
        </div>
      </main>
    );
  }

  return (
    <>
      {children}
      {account ? (
        <AccountProvider
          account={account}
          onLogout={requestLogout}
          onAccountUpdate={handleAccountUpdate}
        >
          {/* The rendered app always follows the REAL session's role — no view/JWT drift. */}
          {account.role === 'super-admin' && <SuperAdminApp />}
          {account.role === 'franchise-admin' && <FranchiseAdminApp />}
          {account.role === 'branch-owner' && (
            // Resolve assignments again when the user or protected branch scope changes.
            <BranchOwnerApp
              key={`${account.id}::${account.branchIds.join('|')}`}
            />
          )}
          {account.role === 'branch-manager' && <BranchManagerApp />}

          <LogoutConfirmationDialog
            open={showLogoutConfirm}
            loggingOut={loggingOut}
            onOpenChange={setShowLogoutConfirm}
            onConfirm={() => handleLogout('manual')}
          />
          <IdleLogoutWarningDialog
            open={showIdleWarning}
            warningSeconds={IDLE_WARNING_SECONDS}
            idleMinutes={IDLE_TIMEOUT_MS / 60_000}
            onStayLoggedIn={() => {
              setShowIdleWarning(false);
              idleTimer.reset();
            }}
          />
        </AccountProvider>
      ) : (
        <Login
          key={invitationLinkError}
          signInError={invitationLinkError}
          onLogin={setAccount}
          passwordRecovery={passwordRecovery}
          onPasswordReset={handlePasswordReset}
          invitationActivation={invitationActivation}
          onInvitationActivation={handleInvitationActivation}
        />
      )}
      <Toaster className={account ? 'dashboard-toaster' : undefined} />
    </>
  );
}
