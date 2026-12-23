import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { createBrowserRouter, Navigate, Route, Routes } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { ActivityPage } from './app/activity-page';
import { AssistantChatPage, AssistantPage, MovedTab } from './app/assistant-page';
import {
  AssistantComputerPage,
  AssistantInstructionsPage,
  AssistantModelPage,
  AssistantProfilePage,
} from './app/assistant-settings';
import { FilesPage } from './app/files-page';
import { GroupPage, NewGroupPage } from './app/groups';
import { MemoryPage } from './app/memory-page';
import { OpenWorkPage } from './app/open-work-page';
import { NewAssistantPage, SpaceHome } from './app/pages';
import { PlacesPage, ServerPlacesPage } from './app/places-page';
import { RoutinesPage } from './app/routines-page';
import { SavedRepliesPage } from './app/saved-replies-page';
import {
  AboutYouPage,
  ComputerSettingsPage,
  EffortPage,
  LaterPage,
  PeoplePage,
  ProfilePage,
  SecurityPage,
  ServerDetailsPage,
  SpaceAboutYouPage,
  SpaceDetailsRoute,
  StepPage,
} from './app/settings-pages';
import { AppShell } from './app/shell';
import { ServerUsagePage, SpaceUsagePage } from './app/usage-page';
import { VaultRoute } from './app/vault-page';
import { CrashPage } from './pages/crash';
import { SignInPage } from './pages/sign-in';
import { SignOutPage } from './pages/sign-out';
import { AssistantPluginsPage } from './plugins/assistant-plugins';
import { PluginPage } from './plugins/plugin-page';
import { PluginSettingsPage } from './plugins/plugin-settings';
import { PluginsPage } from './plugins/plugins-page';
import { SignInBackPage } from './plugins/sign-in';
import { SetupPage } from './setup/setup-page';
import './styles.css';
import { startI18n } from './i18n';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

const root = document.getElementById('root');
if (!root) throw new Error('No root element');

function App() {
  const { t } = useTranslation();
  const account = t('settings.groups.account');
  const server = t('settings.groups.server');
  return (
    <Routes>
      <Route path="/setup" element={<SetupPage />} />
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/sign-out" element={<SignOutPage />} />
      <Route path="/plugin-sign-in" element={<SignInBackPage />} />
      <Route element={<AppShell />}>
        <Route index element={<SpaceHome />} />
        <Route path="s/:spaceId">
          <Route index element={<SpaceHome />} />
          <Route path="a/:assistantId" element={<AssistantPage />}>
            <Route index element={<AssistantChatPage />} />
            <Route path="files" element={<FilesPage />} />
            <Route path="open-work" element={<OpenWorkPage />} />
            <Route path="routines" element={<RoutinesPage />} />
            <Route path="memory" element={<MemoryPage />} />
          </Route>
          <Route path="saved-replies" element={<SavedRepliesPage />} />
          <Route path="activity" element={<ActivityPage />} />
          <Route path="new-assistant" element={<NewAssistantPage />} />
          <Route path="groups/new" element={<NewGroupPage />} />
          <Route path="g/:groupId" element={<GroupPage />} />
          <Route path="g/:groupId/files" element={<FilesPage />} />
          <Route path="plugins" element={<PluginsPage />} />
          <Route path="plugins/:pluginId" element={<PluginPage />} />
        </Route>
        <Route path="settings">
          <Route index element={<Navigate to="account/profile" replace />} />
          <Route path="assistant/:assistantId">
            <Route index element={<Navigate to="profile" replace />} />
            <Route path="profile" element={<AssistantProfilePage />} />
            <Route path="instructions" element={<AssistantInstructionsPage />} />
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
            <Route path="vault" element={<VaultRoute />} />
            <Route path="vault/:itemId" element={<VaultRoute />} />
            <Route path="usage" element={<SpaceUsagePage />} />
          </Route>
          <Route path="account">
            <Route path="profile" element={<ProfilePage />} />
            <Route path="security" element={<SecurityPage />} />
            <Route path="two-step" element={<Navigate to="../security" replace />} />
            <Route path="about-you" element={<AboutYouPage />} />
            <Route path="places" element={<PlacesPage />} />
            <Route
              path="approvals"
              element={
                <LaterPage
                  group="account"
                  groupName={account}
                  title={t('later.approvals.title')}
                  text={t('later.approvals.text')}
                />
              }
            />
            <Route
              path="notifications"
              element={
                <LaterPage
                  group="account"
                  groupName={account}
                  title={t('later.notifications.title')}
                  text={t('later.notifications.text')}
                />
              }
            />
            <Route
              path="computers"
              element={
                <LaterPage
                  group="account"
                  groupName={account}
                  title={t('later.computers.title')}
                  text={t('later.computers.text')}
                />
              }
            />
          </Route>
          <Route path="server">
            <Route path="people" element={<PeoplePage />} />
            <Route path="details" element={<ServerDetailsPage />} />
            <Route path="ai" element={<StepPage key="ai" step="ai" />} />
            <Route path="memory" element={<StepPage key="memory" step="memory" />} />
            <Route path="search" element={<StepPage key="search" step="search" />} />
            <Route path="remote" element={<StepPage key="remote" step="remote" />} />
            <Route path="effort" element={<EffortPage />} />
            <Route path="computers" element={<ComputerSettingsPage />} />
            <Route path="plugins" element={<PluginSettingsPage />} />
            <Route path="places" element={<ServerPlacesPage />} />
            <Route
              path="backups"
              element={
                <LaterPage
                  group="server"
                  groupName={server}
                  title={t('later.backups.title')}
                  text={t('later.backups.text')}
                />
              }
            />
            <Route
              path="updates"
              element={
                <LaterPage
                  group="server"
                  groupName={server}
                  title={t('later.updates.title')}
                  text={t('later.updates.text')}
                />
              }
            />
            <Route path="usage" element={<ServerUsagePage />} />
          </Route>
        </Route>
      </Route>
    </Routes>
  );
}

// One route holds the whole app: leaving a form with unsaved changes can only be held in a router made this way.
const router = createBrowserRouter([{ path: '*', element: <App />, errorElement: <CrashPage /> }]);

await startI18n();
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
