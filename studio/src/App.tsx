import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/auth';
import { BootErrorPage, InactivePage, LoginPage, NotConfiguredPage } from './auth/LoginPage';
import { BottomNav } from './components/BottomNav';
import { Splash } from './components/ErrorBoundary';
import { OfflineBanner, PullToRefresh, Skeleton } from './components/ui';
import { configured } from './lib/supabase';
import { AssistantBar, AssistantProvider } from './features/voice/Assistant';
import { todayIST } from './lib/dates';
import { reportProblem } from './lib/problems';
import { serverCopy } from './features/settings/serverCopy';
import type { Profile } from './lib/types';

// Each area loads on first visit so the app opens fast on older phones.
const HomePage = lazy(() => import('./features/dashboard/HomePage'));
const MorningPage = lazy(() => import('./features/dashboard/MorningPage'));
const VideosPage = lazy(() => import('./features/videos/VideosPage'));
const LogVisitPage = lazy(() => import('./features/salon/LogVisitPage'));
const MyDayPage = lazy(() => import('./features/salon/MyDayPage'));
const SalonDayPage = lazy(() => import('./features/salon/SalonDayPage'));
const CloseDayPage = lazy(() => import('./features/salon/CloseDayPage'));
const UdhaarPage = lazy(() => import('./features/salon/UdhaarPage'));
const StaffWorkPage = lazy(() => import('./features/salon/StaffWorkPage'));
const CallbackPage = lazy(() => import('./features/salon/CallbackPage'));
const OffersPage = lazy(() => import('./features/offers/OffersPage'));
const MembershipsPage = lazy(() => import('./features/memberships/MembershipsPage'));
const ReportsPage = lazy(() => import('./features/reports/ReportsPage'));
const BookingsPage = lazy(() => import('./features/bookings/BookingsPage'));
const BookingFormPage = lazy(() => import('./features/bookings/BookingFormPage'));
const ClientsPage = lazy(() => import('./features/clients/ClientsPage'));
const ClientPage = lazy(() => import('./features/clients/ClientPage'));
const StudioPage = lazy(() => import('./features/settings/StudioPage'));
const StudentsPage = lazy(() => import('./features/students/StudentsPage'));
const StudentPage = lazy(() => import('./features/students/StudentPage'));
const AdmissionPage = lazy(() => import('./features/students/AdmissionPage'));
const FollowUpPage = lazy(() => import('./features/students/FollowUpPage'));
const ClassesPage = lazy(() => import('./features/classes/ClassesPage'));
const MorePage = lazy(() => import('./features/settings/MorePage'));
const AccountPage = lazy(() => import('./features/settings/AccountPage'));
const CatalogPage = lazy(() => import('./features/settings/CatalogPage'));
const CoursesPage = lazy(() => import('./features/settings/CoursesPage'));
const TeamPage = lazy(() => import('./features/settings/TeamPage'));
const SlotsPage = lazy(() => import('./features/settings/SlotsPage'));
const BackupPage = lazy(() => import('./features/settings/BackupPage'));
const NotebookPage = lazy(() => import('./features/salon/NotebookPage'));
const VoicePage = lazy(() => import('./features/voice/VoicePage'));
const HelpPage = lazy(() => import('./features/help/HelpPage'));
const EnquiriesPage = lazy(() => import('./features/enquiries/EnquiriesPage'));
const HistoryPage = lazy(() => import('./features/settings/HistoryPage'));

/** The first time the app is opened each day, the server keeps a copy of everything. */
function useDailyCopy() {
  useEffect(() => {
    const today = todayIST();
    try { if (localStorage.getItem('ngstudio-copy') === today) return; } catch { /* asks again next time */ }
    serverCopy().then(() => { try { localStorage.setItem('ngstudio-copy', today); } catch { /* same */ } })
      .catch((e: Error) => { if (navigator.onLine) reportProblem(new Error(`Daily backup copy failed: ${e.message}`), true); });
  }, []);
}

function Shell({ owner }: { owner: boolean }) {
  useDailyCopy();
  const screens = (
    <div className="shell">
      <OfflineBanner />
      <PullToRefresh />
      <Suspense fallback={<div className="page"><Skeleton variant="cards" rows={3} /></div>}>
        <Outlet />
      </Suspense>
      {owner && <AssistantBar />}
      <BottomNav />
    </div>
  );
  return owner ? <AssistantProvider>{screens}</AssistantProvider> : screens;
}

function homeFor(p: Profile): string {
  if (p.is_owner) return '/';
  if (p.is_staff) return '/salon/new';
  if (p.is_trainer) return '/classes';
  return '/account';
}

export function App() {
  const { status, profile } = useAuth();

  if (!configured) return <NotConfiguredPage />;
  if (status === 'loading') return <Splash />;
  if (status === 'error') return <BootErrorPage />;
  if (status === 'signed_out') return <LoginPage />;
  if (status === 'inactive' || !profile) return <InactivePage />;

  const owner = profile.is_owner;
  const staff = owner || profile.is_staff;
  const trainer = owner || profile.is_trainer;
  const home = homeFor(profile);

  return (
    <Routes>
      <Route element={<Shell owner={owner} />}>
        <Route index element={owner ? <HomePage /> : <Navigate to={home} replace />} />
        <Route path="account" element={<AccountPage />} />

        {owner && <Route path="morning" element={<MorningPage />} />}
        {owner && <Route path="videos" element={<VideosPage />} />}
        {staff && <Route path="salon/new" element={<LogVisitPage />} />}
        {staff && <Route path="salon/notebook" element={<NotebookPage />} />}
        {staff && <Route path="my-day" element={<MyDayPage />} />}
        {owner && <Route path="salon" element={<SalonDayPage />} />}
        {owner && <Route path="salon/close" element={<CloseDayPage />} />}
        {owner && <Route path="salon/udhaar" element={<UdhaarPage />} />}
        {owner && <Route path="salon/work" element={<StaffWorkPage />} />}
        {owner && <Route path="salon/callback" element={<CallbackPage />} />}
        {owner && <Route path="memberships" element={<MembershipsPage />} />}
        {staff && <Route path="offers" element={<OffersPage />} />}
        {owner && <Route path="bookings" element={<BookingsPage />} />}
        {owner && <Route path="bookings/new" element={<BookingFormPage />} />}
        {owner && <Route path="enquiries" element={<EnquiriesPage />} />}
        {owner && <Route path="clients" element={<ClientsPage />} />}
        {owner && <Route path="clients/:phone" element={<ClientPage />} />}
        {owner && <Route path="more/studio" element={<StudioPage />} />}
        {owner && <Route path="reports" element={<ReportsPage />} />}

        {trainer && <Route path="classes" element={<ClassesPage />} />}
        {trainer && <Route path="students" element={<StudentsPage />} />}
        {trainer && <Route path="students/:id" element={<StudentPage />} />}
        {owner && <Route path="students/new" element={<AdmissionPage />} />}
        {owner && <Route path="fees" element={<FollowUpPage />} />}

        {owner && <Route path="voice" element={<VoicePage />} />}
        {owner && <Route path="help" element={<HelpPage />} />}
        {owner && <Route path="more" element={<MorePage />} />}
        {owner && <Route path="more/catalog" element={<CatalogPage />} />}
        {owner && <Route path="more/courses" element={<CoursesPage />} />}
        {owner && <Route path="more/team" element={<TeamPage />} />}
        {owner && <Route path="more/slots" element={<SlotsPage />} />}
        {owner && <Route path="more/backup" element={<BackupPage />} />}
        {owner && <Route path="more/history" element={<HistoryPage />} />}

        <Route path="*" element={<Navigate to={home} replace />} />
      </Route>
    </Routes>
  );
}
