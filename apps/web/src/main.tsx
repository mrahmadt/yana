import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { AssistantPage, ComingLater, NewAssistantPage, SpaceHome } from './app/pages';
import {
  AboutYouPage,
  LaterPage,
  PeoplePage,
  ProfilePage,
  ServerDetailsPage,
  SpaceDetailsRoute,
  SpaceLaterPage,
  StepPage,
  TwoStepPage,
} from './app/settings-pages';
import { AppShell } from './app/shell';
import { SignInPage } from './pages/sign-in';
import { SetupPage } from './setup/setup-page';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

const root = document.getElementById('root');
if (!root) throw new Error('No root element');

const account = 'Your account';
const server = 'This server';

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/setup" element={<SetupPage />} />
          <Route path="/sign-in" element={<SignInPage />} />
          <Route element={<AppShell />}>
            <Route index element={<SpaceHome />} />
            <Route path="s/:spaceId">
              <Route index element={<SpaceHome />} />
              <Route path="a/:assistantId" element={<AssistantPage />} />
              <Route path="new-assistant" element={<NewAssistantPage />} />
              <Route
                path="groups"
                element={
                  <ComingLater
                    title="Groups"
                    text="Chat with several of your assistants at once. Each works as in its own chat, and they can ask each other for help."
                  />
                }
              />
              <Route
                path="plugins"
                element={
                  <ComingLater
                    title="Plugins"
                    text="Add skills and connections (MCP servers), then choose which assistants can use them."
                  />
                }
              />
            </Route>
            <Route path="settings">
              <Route index element={<Navigate to="account/profile" replace />} />
              <Route path="space/:spaceId">
                <Route path="details" element={<SpaceDetailsRoute />} />
                <Route
                  path="vault"
                  element={
                    <SpaceLaterPage
                      title="Vault"
                      text="API keys, website logins and cards for this space's assistants. They use them without seeing the values."
                    />
                  }
                />
                <Route
                  path="usage"
                  element={<SpaceLaterPage title="Usage" text="The AI use of this space's assistants." />}
                />
              </Route>
              <Route path="account">
                <Route path="profile" element={<ProfilePage />} />
                <Route path="two-step" element={<TwoStepPage />} />
                <Route path="about-you" element={<AboutYouPage />} />
                <Route
                  path="approvals"
                  element={
                    <LaterPage
                      group="account"
                      groupName={account}
                      title="Approvals"
                      text="Choose when assistants ask before they act: Ask, Auto (a safety check decides) or Never ask."
                    />
                  }
                />
                <Route
                  path="notifications"
                  element={
                    <LaterPage
                      group="account"
                      groupName={account}
                      title="Notifications"
                      text="What reaches your phone and when."
                    />
                  }
                />
                <Route
                  path="computers"
                  element={
                    <LaterPage
                      group="account"
                      groupName={account}
                      title="Computers"
                      text="Your personal computer, your spaces' computers and assistants' own computers, with their size and files."
                    />
                  }
                />
              </Route>
              <Route path="server">
                <Route path="people" element={<PeoplePage />} />
                <Route path="details" element={<ServerDetailsPage />} />
                <Route path="ai" element={<StepPage step="ai" />} />
                <Route path="memory" element={<StepPage step="memory" />} />
                <Route path="search" element={<StepPage step="search" />} />
                <Route path="remote" element={<StepPage step="remote" />} />
                <Route
                  path="effort"
                  element={
                    <LaterPage
                      group="server"
                      groupName={server}
                      title="Assistant effort"
                      text="The default and highest effort (Quick, Balanced, Thorough), with limits for each level."
                    />
                  }
                />
                <Route
                  path="computers"
                  element={
                    <LaterPage
                      group="server"
                      groupName={server}
                      title="Computer settings"
                      text="The size of new computers, when idle computers sleep, and other servers that run computers."
                    />
                  }
                />
                <Route
                  path="backups"
                  element={
                    <LaterPage
                      group="server"
                      groupName={server}
                      title="Backups"
                      text="The recovery key, the automatic schedule, Back up now and Restore missing computers."
                    />
                  }
                />
                <Route
                  path="updates"
                  element={
                    <LaterPage
                      group="server"
                      groupName={server}
                      title="Updates"
                      text="A daily check for a new version of Yana, and Install."
                    />
                  }
                />
                <Route
                  path="usage"
                  element={
                    <LaterPage group="server" groupName={server} title="Usage" text="The AI use of the whole server." />
                  }
                />
              </Route>
            </Route>
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
