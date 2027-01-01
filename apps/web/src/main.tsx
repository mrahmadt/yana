import { PHONE_LINK_PATH } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { createBrowserRouter, Navigate, Route, Routes } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { AboutPage } from './app/about-page';
import { ActivityPage } from './app/activity-page';
import { AnalyticsPage } from './app/analytics-page';
import { ApprovalsPage } from './app/approvals-page';
import { AssistantChatPage, AssistantPage, MovedTab } from './app/assistant-page';
import { AssistantComputerPage, AssistantModelPage, AssistantProfilePage } from './app/assistant-settings';
import { BackupsPage } from './app/backups-page';
import { FilesPage } from './app/files-page';
import { GroupPage, NewGroupPage } from './app/groups';
import { IdeasPage } from './app/ideas-page';
import { IdeasForServer, IdeasSettingsRoute } from './app/ideas-settings-page';
import { MemoryPage } from './app/memory-page';
import { NotificationsPage } from './app/notifications-page';
import { OpenWorkPage } from './app/open-work-page';
import { NewAssistantPage, SpaceHome } from './app/pages';
import { PhonePage } from './app/phone-page';
import { PlacesPage, ServerPlacesPage } from './app/places-page';
import { ReportPage } from './app/report-page';
import { RoutinesPage } from './app/routines-page';
import { SavedRepliesPage } from './app/saved-replies-page';
import {
  AboutYouPage,
  ComputerSettingsPage,
  EffortPage,
  PeoplePage,
  ProfilePage,
  SecurityPage,
  ServerDetailsPage,
  SpaceAboutYouPage,
  SpaceDetailsRoute,
  StepPage,
} from './app/settings-pages';
import { SharePage } from './app/share-page';
import { AppShell, SettingsHome } from './app/shell';
import { SiteIconsForServer } from './app/site-icons-setting';
import { SpaceFilesPage } from './app/space-files-page';
import { StatusPage } from './app/status-page';
import { UpdatesPage } from './app/updates-page';
import { ServerUsagePage, SpaceUsagePage } from './app/usage-page';
import { VaultRoute } from './app/vault-page';
import { NotFoundPage } from './components/page-state';
import { ConnectPhonePage } from './pages/connect-phone';
import { CrashPage } from './pages/crash';
import { SignInPage } from './pages/sign-in';
import { SignOutPage } from './pages/sign-out';
import { markPhone } from './phone/bridge';
import { withMoves } from './phone/moves';
import { SHARE_PATH } from './phone/shared';
import { openLastChat, tellShown } from './phone/start';
import { AssistantPluginsPage } from './plugins/assistant-plugins';
import { ManagedPage } from './plugins/managed-page';
import { PluginPage } from './plugins/plugin-page';
import { PluginSettingsPage } from './plugins/plugin-settings';
import { PluginsPage } from './plugins/plugins-page';
import { SignInBackPage } from './plugins/sign-in';
import { SetupPage } from './setup/setup-page';
import './styles.css';
import { guardDrops } from './files/drop';
import { startI18n } from './i18n';

guardDrops();

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

const root = document.getElementById('root');
if (!root) throw new Error('No root element');

function App() {
  const { t } = useTranslation();
  const server = t('settings.groups.server');
  return (
    <Routes>
      <Route path="/setup" element={<SetupPage />} />
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/sign-out" element={<SignOutPage />} />
      <Route path={PHONE_LINK_PATH} element={<ConnectPhonePage />} />
      <Route path="/plugin-sign-in" element={<SignInBackPage />} />
      <Route element={<AppShell />}>
        <Route index element={<SpaceHome />} />
        <Route path={SHARE_PATH} element={<SharePage />} />
        <Route path="s/:spaceId">
          <Route index element={<SpaceHome />} />
          <Route path="a/:assistantId" element={<AssistantPage />}>
            <Route index element={<AssistantChatPage />} />
            <Route path="files" element={<FilesPage />} />
            <Route path="open-work" element={<OpenWorkPage />} />
            <Route path="routines" element={<RoutinesPage />} />
            <Route path="memory" element={<MemoryPage />} />
          </Route>
          <Route path="ideas" element={<IdeasPage />} />
          <Route path="saved-replies" element={<SavedRepliesPage />} />
          <Route path="files" element={<SpaceFilesPage />} />
          <Route path="activity" element={<ActivityPage />} />
          <Route path="new-assistant" element={<NewAssistantPage />} />
          <Route path="groups/new" element={<NewGroupPage />} />
          <Route path="g/:groupId" element={<GroupPage />} />
          <Route path="g/:groupId/files" element={<FilesPage />} />
          <Route path="plugins" element={<PluginsPage />} />
          <Route path="plugins/managed/:pluginId" element={<ManagedPage />} />
          <Route path="plugins/:pluginId" element={<PluginPage />} />
        </Route>
        <Route path="settings">
          <Route index element={<SettingsHome />} />
          <Route path="assistant/:assistantId">
            <Route index element={<Navigate to="profile" replace />} />
            <Route path="profile" element={<AssistantProfilePage />} />
            <Route path="instructions" element={<Navigate to="../profile" replace />} />
            <Route path="model" element={<AssistantModelPage />} />
            <Route path="computer" element={<AssistantComputerPage />} />
            <Route path="plugins" element={<AssistantPluginsPage />} />
            <Route path="memory" element={<MovedTab tab="memory" />} />
            <Route path="open-work" element={<MovedTab tab="open-work" />} />
            <Route path="routines" element={<MovedTab tab="routines" />} />
          </Route>
          <Route path="space/:spaceId">
            <Route path="details" element={<SpaceDetailsRoute />} />
            <Route path="about-you" element={<SpaceAboutYouPage />} />
            <Route path="ideas" element={<IdeasSettingsRoute />} />
            <Route path="vault" element={<VaultRoute />} />
            <Route path="vault/payments" element={<VaultRoute payments />} />
            <Route path="vault/:itemId" element={<VaultRoute />} />
            <Route path="usage" element={<SpaceUsagePage />} />
          </Route>
          <Route path="account">
            <Route path="profile" element={<ProfilePage />} />
            <Route path="security" element={<SecurityPage />} />
            <Route path="two-step" element={<Navigate to="../security" replace />} />
            <Route path="about-you" element={<AboutYouPage />} />
            <Route path="places" element={<PlacesPage />} />
            <Route path="approvals" element={<ApprovalsPage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="phone" element={<PhonePage />} />
          </Route>
          <Route path="server">
            <Route path="people" element={<PeoplePage />} />
            <Route
              path="details"
              element={
                <ServerDetailsPage
                  more={
                    <>
                      <IdeasForServer />
                      <SiteIconsForServer />
                    </>
                  }
                />
              }
            />
            <Route path="status" element={<StatusPage />} />
            <Route path="ai" element={<StepPage key="ai" step="ai" />} />
            <Route path="memory" element={<StepPage key="memory" step="memory" />} />
            <Route path="search" element={<StepPage key="search" step="search" />} />
            <Route path="remote" element={<StepPage key="remote" step="remote" />} />
            <Route path="effort" element={<EffortPage />} />
            <Route path="computers" element={<ComputerSettingsPage />} />
            <Route path="plugins" element={<PluginSettingsPage />} />
            <Route path="places" element={<ServerPlacesPage />} />
            <Route path="backups" element={<BackupsPage />} />
            <Route path="updates" element={<UpdatesPage />} />
            <Route path="usage" element={<ServerUsagePage />} />
            <Route path="analytics" element={<AnalyticsPage />} />
            <Route path="about" element={<AboutPage />} />
            <Route path="about/report" element={<ReportPage />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

openLastChat();
tellShown(root);

// One route holds the whole app: leaving a form with unsaved changes can only be held in a router made this way.
const router = withMoves(() => createBrowserRouter([{ path: '*', element: <App />, errorElement: <CrashPage /> }]));

markPhone();
await startI18n();
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
