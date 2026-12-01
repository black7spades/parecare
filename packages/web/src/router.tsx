import { lazy } from 'react';
import { Navigate, createBrowserRouter, useLocation } from 'react-router-dom';
import { useAuthStore } from './stores/auth';
import { Shell } from './components/layout/Shell';
import { Login } from './pages/auth/Login';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { ResetPasswordPage } from './pages/auth/ResetPasswordPage';
import { Register } from './pages/auth/Register';
import { OAuthCallback } from './pages/auth/OAuthCallback';
import { Dashboard } from './pages/app/Dashboard';
import { NewCareProfile } from './pages/app/NewCareProfile';
import { ProfileLayout } from './pages/app/profile/ProfileLayout';
import { JourneyPage } from './pages/app/profile/JourneyPage';
import { CirclePage } from './pages/app/profile/CirclePage';
import { TasksPage } from './pages/app/profile/TasksPage';
import { CalendarPage } from './pages/app/profile/CalendarPage';
import { MessagesPage } from './pages/app/profile/MessagesPage';
import { AchievementsPage, MemoryBookPage } from './pages/app/profile/MemoryBookPage';
import { AllergiesPage } from './pages/app/profile/AllergiesPage';
import { CareNeedsPage } from './pages/app/profile/CareNeedsPage';
import { PlanReviewPage } from './pages/PlanReviewPage';
import { SharedPage } from './pages/SharedPage';
import { AppointmentsPage } from './pages/app/profile/AppointmentsPage';
import { AppointmentReadyPage } from './pages/app/profile/AppointmentReadyPage';
import { EmergencySheetPage } from './pages/app/profile/EmergencySheetPage';
import { QuestionsPage } from './pages/app/profile/QuestionsPage';
import { ProvidersPage } from './pages/app/profile/ProvidersPage';
import { TreatmentsPage } from './pages/app/profile/TreatmentsPage';
import { SubstanceUsePage } from './pages/app/profile/SubstanceUsePage';
import { ActivityPage } from './pages/app/profile/ActivityPage';
import { CareLogPage } from './pages/app/profile/CareLogPage';
import { DirectoryOrganisationsPage, DirectoryProfessionalsPage } from './pages/app/DirectoryProvidersPage';
import { DirectorySuppliersPage } from './pages/app/DirectorySuppliersPage';
import { DirectoryAssetsPage } from './pages/app/DirectoryAssetsPage';
import { UpdatesPage } from './pages/app/UpdatesPage';
import { WhatsNewPage } from './pages/app/WhatsNewPage';
import { DirectoryAddressesPage } from './pages/app/DirectoryAddressesPage';
import { DirectoryPeoplePage, DirectoryPetsPage } from './pages/app/DirectoryProfilesPage';
import { EmergencySheetsPage } from './pages/app/EmergencySheetsPage';
import { MedicineRoundPage } from './pages/app/MedicineRoundPage';
import { InvitePage } from './pages/InvitePage';
import { SubscriptionPage } from './pages/account/Subscription';
import { AccountSettings } from './pages/account/Settings';
import { NotificationSettings } from './pages/account/NotificationSettings';
import { ConnectedApps } from './pages/account/ConnectedApps';
import { ConnectPage } from './pages/ConnectPage';
import { SystemLayout } from './pages/admin/SystemLayout';

/**
 * Pages fetched only when somebody actually opens them.
 *
 * Everything under System, which most carers never see at all, and the
 * handful of profile screens heavy enough to be worth their own download.
 * The chrome, the sign-in screen and the Homeboard stay in the first
 * download, because those are what a person waits for.
 *
 * Each page is a named export, so each needs re-shaping into the default
 * export that lazy loading expects.
 */
const AdminUsers = lazy(() => import('./pages/admin/AdminUsers').then((m) => ({ default: m.AdminUsers })));
const AdminJourneys = lazy(() => import('./pages/admin/AdminJourneys').then((m) => ({ default: m.AdminJourneys })));
const AdminCountry = lazy(() => import('./pages/admin/AdminCountry').then((m) => ({ default: m.AdminCountry })));
const AdminChats = lazy(() => import('./pages/admin/AdminChats').then((m) => ({ default: m.AdminChats })));
const AdminSettings = lazy(() => import('./pages/admin/AdminSettings').then((m) => ({ default: m.AdminSettings })));
const AdminDatabase = lazy(() => import('./pages/admin/AdminDatabase').then((m) => ({ default: m.AdminDatabase })));
const AdminSiteCopy = lazy(() => import('./pages/admin/AdminSiteCopy').then((m) => ({ default: m.AdminSiteCopy })));
const AdminBackups = lazy(() => import('./pages/admin/AdminBackups').then((m) => ({ default: m.AdminBackups })));
const ReportsPage = lazy(() => import('./pages/admin/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const ReportGeneratorPage = lazy(() => import('./pages/app/ReportGeneratorPage').then((m) => ({ default: m.ReportGeneratorPage })));
const OverviewPage = lazy(() => import('./pages/app/profile/OverviewPage').then((m) => ({ default: m.OverviewPage })));
const PlanPage = lazy(() => import('./pages/app/profile/PlanPage').then((m) => ({ default: m.PlanPage })));
const MedicationsPage = lazy(() => import('./pages/app/profile/MedicationsPage').then((m) => ({ default: m.MedicationsPage })));
const MarPage = lazy(() => import('./pages/app/profile/MarPage').then((m) => ({ default: m.MarPage })));
const WhereTheyLivePage = lazy(() => import('./pages/app/profile/WhereTheyLivePage').then((m) => ({ default: m.WhereTheyLivePage })));
const TestResultsPage = lazy(() => import('./pages/app/profile/TestResultsPage').then((m) => ({ default: m.TestResultsPage })));
const EquipmentPage = lazy(() => import('./pages/app/profile/EquipmentPage').then((m) => ({ default: m.EquipmentPage })));
const FundingPage = lazy(() => import('./pages/app/profile/FundingPage').then((m) => ({ default: m.FundingPage })));
const ConditionsPage = lazy(() => import('./pages/app/profile/ConditionsPage').then((m) => ({ default: m.ConditionsPage })));
const DocumentsPage = lazy(() => import('./pages/app/profile/DocumentsPage').then((m) => ({ default: m.DocumentsPage })));
const NeurotypePage = lazy(() => import('./pages/app/profile/NeurotypePage').then((m) => ({ default: m.NeurotypePage })));

function NotFound() {
  return (
    <div className="card text-center py-12 max-w-md mx-auto mt-12">
      <h1 className="text-lg font-semibold text-ink mb-2">Page not found</h1>
      <p className="text-sm text-muted mb-4">That page doesn't exist (or hasn't been built yet).</p>
      <a href="/app" className="text-primary text-sm hover:underline">
        Back to homeboard
      </a>
    </div>
  );
}

function AuthGuard({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token);
  if (!token) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

/** Signed in, or off to sign in and straight back here afterwards. */
function ReturnAfterSignIn({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token);
  const location = useLocation();
  if (!token) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}

function AdminGuard({ children }: { children: React.ReactNode }) {
  const role = useAuthStore((s) => s.account?.role);
  if (role !== 'admin' && role !== 'super_admin') return <Navigate to="/app" replace />;
  return <>{children}</>;
}

function SuperAdminGuard({ children }: { children: React.ReactNode }) {
  const role = useAuthStore((s) => s.account?.role);
  if (role !== 'super_admin') return <Navigate to="/app" replace />;
  return <>{children}</>;
}

export const router = createBrowserRouter([
  { path: '/login', element: <Login /> },
  { path: '/register', element: <Register /> },
  // Public: somebody who cannot get in has no session to prove anything with.
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password/:token', element: <ResetPasswordPage /> },
  { path: '/auth/callback', element: <OAuthCallback /> },
  { path: '/invite/:token', element: <InvitePage /> },
  // Public: the secure-link receiving end of a care plan review invitation.
  { path: '/plan-review/:token', element: <PlanReviewPage /> },
  // An emergency sheet, an appointment or a report opened from a share link, with no login.
  { path: '/shared/:token', element: <SharedPage /> },
  // An outside assistant (Claude, ChatGPT) asking to connect: the person
  // signs in if needed, then says yes or no.
  {
    path: '/connect',
    element: (
      <ReturnAfterSignIn>
        <ConnectPage />
      </ReturnAfterSignIn>
    ),
  },
  {
    path: '/',
    element: (
      <AuthGuard>
        <Shell />
      </AuthGuard>
    ),
    children: [
      { index: true, element: <Navigate to="/app" replace /> },
      { path: 'app', element: <Dashboard /> },
      { path: 'app/profiles/new', element: <NewCareProfile /> },
      { path: 'app/directory/people', element: <DirectoryPeoplePage /> },
      { path: 'app/directory/pets', element: <DirectoryPetsPage /> },
      { path: 'app/directory/organisations', element: <DirectoryOrganisationsPage /> },
      { path: 'app/directory/professionals', element: <DirectoryProfessionalsPage /> },
      // The old single list: old links and bookmarks land on Professionals.
      { path: 'app/directory/providers', element: <Navigate to="/app/directory/professionals" replace /> },
      { path: 'app/directory/suppliers', element: <DirectorySuppliersPage /> },
      { path: 'app/directory/assets', element: <DirectoryAssetsPage /> },
      { path: 'app/directory/addresses', element: <DirectoryAddressesPage /> },
      { path: 'app/reports', element: <ReportGeneratorPage /> },
      { path: 'app/round', element: <MedicineRoundPage /> },
      { path: 'app/emergency-sheets', element: <EmergencySheetsPage /> },
      { path: 'app/whats-new', element: <WhatsNewPage /> },
      // The developer release notes are only of interest to whoever runs the
      // system, so they are kept to super admins; everyone else has What's new
      // above, which is their own care circle's activity.
      {
        path: 'app/updates',
        element: (
          <SuperAdminGuard>
            <UpdatesPage />
          </SuperAdminGuard>
        ),
      },
      {
        path: 'app/:profileId',
        element: <ProfileLayout />,
        children: [
          { index: true, element: <OverviewPage /> },
          // Legacy path from before the tabbed layout
          { path: 'dashboard', element: <OverviewPage /> },
          { path: 'journey', element: <JourneyPage /> },
          { path: 'achievements', element: <AchievementsPage /> },
          { path: 'circle', element: <CirclePage /> },
          { path: 'plan', element: <PlanPage /> },
          { path: 'conditions', element: <ConditionsPage /> },
          { path: 'allergies', element: <AllergiesPage /> },
          { path: 'care-needs', element: <CareNeedsPage /> },
          { path: 'neurotypes', element: <NeurotypePage /> },
          { path: 'medications', element: <MedicationsPage /> },
          { path: 'treatments', element: <TreatmentsPage /> },
          { path: 'where-they-live', element: <WhereTheyLivePage /> },
          { path: 'test-results', element: <TestResultsPage /> },
          { path: 'equipment', element: <EquipmentPage /> },
          { path: 'funding', element: <FundingPage /> },
          { path: 'substance-use', element: <SubstanceUsePage /> },
          { path: 'tasks', element: <TasksPage /> },
          { path: 'health-status', element: <Navigate to="../conditions" replace /> },
          { path: 'appointments', element: <AppointmentsPage /> },
          { path: 'appointments/:appointmentId/ready', element: <AppointmentReadyPage /> },
          { path: 'calendar', element: <CalendarPage /> },
          { path: 'mar', element: <MarPage /> },
          { path: 'messages', element: <MessagesPage /> },
          { path: 'memory-book', element: <MemoryBookPage /> },
          { path: 'emergency', element: <EmergencySheetPage /> },
          { path: 'documents', element: <DocumentsPage /> },
          { path: 'questions', element: <QuestionsPage /> },
          { path: 'providers', element: <ProvidersPage /> },
          { path: 'care-log', element: <CareLogPage /> },
          { path: 'logs', element: <ActivityPage /> },
          // Legacy path from before Logs replaced Activity in the nav
          { path: 'activity', element: <ActivityPage /> },
          // Ask PareCare retired as a page; the assistant is on every screen.
          { path: 'ai', element: <Navigate to=".." replace /> },
        ],
      },
      { path: 'account/subscription', element: <SubscriptionPage /> },
      { path: 'account/settings', element: <AccountSettings /> },
      { path: 'account/notifications', element: <NotificationSettings /> },
      { path: 'account/connected-apps', element: <ConnectedApps /> },
      { path: 'account/profile', element: <Navigate to="/account/settings" replace /> },
      {
        path: 'system',
        element: (
          <AdminGuard>
            <SystemLayout />
          </AdminGuard>
        ),
        children: [
          { index: true, element: <Navigate to="/system/users" replace /> },
          { path: 'users', element: <AdminUsers /> },
          { path: 'journeys', element: <AdminJourneys /> },
          {
            path: 'country',
            element: (
              <SuperAdminGuard>
                <AdminCountry />
              </SuperAdminGuard>
            ),
          },
          { path: 'chats', element: <AdminChats /> },
          { path: 'reports', element: <ReportsPage /> },
          {
            path: 'database',
            element: (
              <SuperAdminGuard>
                <AdminDatabase />
              </SuperAdminGuard>
            ),
          },
          // Backups follow the ordinary rule: an administrator can reach
          // them, so one person being away is never the end of it.
          { path: 'backups', element: <AdminBackups /> },
          {
            path: 'site-copy',
            element: (
              <SuperAdminGuard>
                <AdminSiteCopy />
              </SuperAdminGuard>
            ),
          },
          {
            path: 'settings',
            element: (
              <SuperAdminGuard>
                <AdminSettings />
              </SuperAdminGuard>
            ),
          },
        ],
      },
      // Legacy redirects from the old separate admin routes
      { path: 'admin', element: <Navigate to="/system/users" replace /> },
      { path: 'admin/settings', element: <Navigate to="/system/settings" replace /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);
