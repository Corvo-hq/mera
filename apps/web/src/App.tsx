import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router";
import { AuthProvider, useAuth } from "./lib/auth";
import { ToastProvider } from "./lib/toast";
import { PageLoader } from "./components/ui";
import { AppShell } from "./components/AppShell";
import { SignInPage } from "./pages/SignIn";
import { OnboardingPage } from "./pages/Onboarding";
import { HomePage } from "./pages/Home";
import { NewMeetingPage } from "./pages/NewMeeting";
import { LiveMeetingPage } from "./pages/LiveMeeting";
import { MeetingReportPage } from "./pages/MeetingReport";
import { SharePage } from "./pages/Share";
import { ProjectsPage } from "./pages/Projects";
import { ProjectDetailPage } from "./pages/ProjectDetail";
import { SettingsPage } from "./pages/Settings";
import { MeetingsPage } from "./pages/Meetings";
import { VoiceprintPage } from "./pages/VoiceprintPage";
import { FriendsPage } from "./pages/Friends";
import { PairPage } from "./pages/Pair";

function Protected() {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <PageLoader />;
  if (!me) return <Navigate to={`/sign-in?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (!me.user.onboarded && loc.pathname !== "/onboarding") return <Navigate to="/onboarding" replace />;
  if (loc.pathname === "/onboarding") return <OnboardingPage />;
  if (loc.pathname === "/voiceprint") return <VoiceprintPage />;
  return <AppShell />;
}

export function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <Routes>
            <Route path="/sign-in" element={<SignInPage />} />
            <Route path="/share/:token" element={<SharePage />} />
            <Route path="/onboarding" element={<Protected />} />
            <Route path="/voiceprint" element={<Protected />} />
            <Route element={<Protected />}>
              <Route index element={<HomePage />} />
              <Route path="meetings" element={<MeetingsPage />} />
              <Route path="meetings/new" element={<NewMeetingPage />} />
              <Route path="meetings/:id/live" element={<LiveMeetingPage />} />
              <Route path="meetings/:id" element={<MeetingReportPage />} />
              <Route path="projects" element={<ProjectsPage />} />
              <Route path="projects/:id" element={<ProjectDetailPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="settings/:tab" element={<SettingsPage />} />
              <Route path="friends" element={<FriendsPage />} />
              <Route path="pair" element={<PairPage />} />
              <Route path="add/:username" element={<FriendsPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
