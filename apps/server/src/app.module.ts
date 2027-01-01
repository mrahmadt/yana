import { type DynamicModule, Module } from '@nestjs/common';
import { AboutController } from './about/about.controller';
import { DebugReportService } from './about/debug-report';
import { AboutYouSuggestions } from './about-you/suggestions';
import { AboutYouSuggestionsController } from './about-you/suggestions.controller';
import { AiController } from './ai/ai.controller';
import { AiService } from './ai/ai.service';
import { ModelCatalogService } from './ai/model-catalog';
import { AnalyticsController } from './analytics/analytics.controller';
import { AnalyticsService } from './analytics/analytics.service';
import { AskWork } from './asks/ask';
import { BackgroundAsks } from './asks/background';
import { AssistantsController } from './assistants/assistants.controller';
import { FirstIdeas } from './assistants/first-ideas';
import { RoutineIdeas } from './assistants/routine-ideas';
import { createAuth } from './auth';
import { BackupsController } from './backups/backups.controller';
import { BackupsService } from './backups/backups.service';
import { CornerCards } from './cards/corner-cards';
import { CornerCardsController } from './cards/corner-cards.controller';
import { FeatureTips } from './cards/feature-tips';
import { ChatController } from './chat/chat.controller';
import { ChatService } from './chat/chat.service';
import { ChatSearch } from './chat/chat-search';
import { ChatCommands } from './chat/commands';
import { ChatEvents } from './chat/events';
import { GroupsController } from './chat/groups.controller';
import { SummaryService } from './chat/summary';
import { ComputersController } from './computers/computers.controller';
import { ComputersService } from './computers/computers.service';
import { ComputerJobs } from './computers/jobs';
import { ScreenService } from './computers/screen.service';
import type { Config } from './config';
import type { Db } from './db';
import { ComputerUseService } from './files/computer-use';
import { DescribeService } from './files/describe';
import { DownloadLinksController } from './files/download-links';
import { FilesController } from './files/files.controller';
import { FilesService } from './files/files.service';
import { AdminGuard, SessionGuard, SetupTokenOrAdminGuard, SignedInGuard } from './guards';
import { IdeasController, IdeasServerController } from './ideas/ideas.controller';
import { IdeasService } from './ideas/ideas.service';
import { IdeaReading } from './ideas/reading';
import { IdeaRounds } from './ideas/rounds';
import { IdeaSources } from './ideas/sources';
import { FactsService } from './memory/facts';
import { MemoryController } from './memory/memory.controller';
import { MemoryService } from './memory/memory.service';
import { OpenWorkController } from './open-work/open-work.controller';
import { OpenWorkService } from './open-work/open-work.service';
import { PhoneController } from './phones/phones.controller';
import { PhonesService } from './phones/phones.service';
import { SignIns } from './phones/sign-ins';
import { PhoneLinksController, SignInsController } from './phones/sign-ins.controller';
import { WatchController, WatchSettingsController } from './phones/watch.controller';
import { WatchNews } from './phones/watch-news';
import { WatchRoutines } from './phones/watch-routines';
import { LocationAsks } from './places/location-asks';
import { PlaceRoutinesController, PlacesController, PlacesSettingsController } from './places/places.controller';
import { PlacesService } from './places/places.service';
import { PlaceTriggers } from './places/triggers';
import { AccountNotices } from './plugins/account-notices';
import { PluginCatalogService } from './plugins/catalog';
import { ConfigurationAdminController, ConfigurationController } from './plugins/configuration.controller';
import { ManagedService } from './plugins/managed.service';
import { ManagedPairing } from './plugins/managed-pairing';
import { ManagedRevocations } from './plugins/managed-revocations';
import { ManagedTools } from './plugins/managed-tools';
import { PluginsController, SignInBackController } from './plugins/plugins.controller';
import { PluginsService } from './plugins/plugins.service';
import { ProgramsService } from './plugins/programs.service';
import { AssistantReviews } from './plugins/review';
import { ServiceClient } from './plugins/service-client';
import { SpeechProvider, SpeechService } from './plugins/service-grants';
import { SignInService } from './plugins/sign-in';
import { SkillSuggestions } from './plugins/skill-suggestions';
import { SpeechAdminController, SpeechController } from './plugins/speech.controller';
import { PluginSuggestions } from './plugins/suggestions';
import { DirectController } from './remote/direct.controller';
import { DirectService } from './remote/direct.service';
import { RemoteAccessController } from './remote/remote.controller';
import { RemoteAccessService } from './remote/remote.service';
import { RoutineActivityController } from './routines/activity.controller';
import { RoutineAsks } from './routines/asks';
import { RoutineHooks } from './routines/hooks';
import { PageWatches } from './routines/page-watches';
import { PluginChecks } from './routines/plugin-checks';
import { RoutinesController } from './routines/routines.controller';
import { RoutinesService } from './routines/routines.service';
import { ManualRuns } from './routines/run';
import { RoutineScheduler } from './routines/scheduler';
import { ReminderSnooze, SnoozeController } from './routines/snooze';
import { RoutineWork } from './routines/work';
import { SecretBox } from './secret-box';
import { ServerSettingsController } from './settings/server-settings.controller';
import { ServerSettingsService } from './settings/server-settings.service';
import { SettingsStore } from './settings/settings-store';
import { UsageService } from './settings/usage.service';
import { SetupController } from './setup/setup.controller';
import { SetupService } from './setup/setup.service';
import { AppController } from './spaces/app.controller';
import { ApprovalsController } from './spaces/approvals.controller';
import { PeopleController } from './spaces/people.controller';
import { SavedRepliesController } from './spaces/saved-replies.controller';
import { StatusController } from './status/status.controller';
import { AUTH, CONFIG, DB, SECRET_BOX } from './tokens';
import { UpdatesController } from './updates/updates.controller';
import { UpdatesService } from './updates/updates.service';
import { VaultPaymentsController, VaultPaymentsService } from './vault/payments';
import { VaultReminders } from './vault/reminders';
import { SiteIcons, SiteIconsController } from './vault/site-icons';
import { VaultTools } from './vault/tools';
import { VaultUnlockController, VaultUnlocks } from './vault/unlock.controller';
import { VaultController } from './vault/vault.controller';
import { VideoJobs } from './videos/jobs';

@Module({})
// biome-ignore lint/complexity/noStaticOnlyClass: a Nest module is a class.
export class AppModule {
  static forRoot(config: Config, db: Db): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        SetupController,
        AiController,
        ServerSettingsController,
        BackupsController,
        UpdatesController,
        CornerCardsController,
        IdeasController,
        IdeasServerController,
        AboutController,
        StatusController,
        AnalyticsController,
        RemoteAccessController,
        DirectController,
        AssistantsController,
        AppController,
        ApprovalsController,
        PeopleController,
        SavedRepliesController,
        VaultController,
        VaultUnlockController,
        VaultPaymentsController,
        SiteIconsController,
        RoutinesController,
        RoutineActivityController,
        SnoozeController,
        AboutYouSuggestionsController,
        ChatController,
        GroupsController,
        MemoryController,
        OpenWorkController,
        PluginsController,
        ConfigurationAdminController,
        ConfigurationController,
        SpeechAdminController,
        SpeechController,
        SignInBackController,
        FilesController,
        DownloadLinksController,
        ComputersController,
        PhoneController,
        WatchSettingsController,
        WatchController,
        SignInsController,
        PhoneLinksController,
        PlacesController,
        PlacesSettingsController,
        PlaceRoutinesController,
      ],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: DB, useValue: db },
        { provide: SECRET_BOX, useValue: new SecretBox(config.SECRETS_KEY) },
        VaultUnlocks,
        VaultTools,
        VaultPaymentsService,
        VaultReminders,
        SiteIcons,
        {
          provide: AUTH,
          inject: [RemoteAccessService],
          useFactory: (remote: RemoteAccessService) =>
            createAuth({
              db,
              secret: config.AUTH_SECRET,
              baseUrl: config.PUBLIC_URL,
              serverName: config.SERVER_NAME,
              trustedOrigins: () => remote.trustedOrigins(),
            }),
        },
        SettingsStore,
        SetupService,
        AiService,
        ModelCatalogService,
        ServerSettingsService,
        BackupsService,
        UpdatesService,
        DebugReportService,
        CornerCards,
        FeatureTips,
        IdeasService,
        IdeaSources,
        IdeaReading,
        IdeaRounds,
        AnalyticsService,
        UsageService,
        RemoteAccessService,
        DirectService,
        ChatEvents,
        PageWatches,
        PluginChecks,
        RoutineScheduler,
        RoutineHooks,
        ReminderSnooze,
        RoutinesService,
        ManualRuns,
        RoutineAsks,
        RoutineWork,
        AskWork,
        BackgroundAsks,
        FilesService,
        DescribeService,
        ComputerUseService,
        ComputersService,
        ComputerJobs,
        VideoJobs,
        ScreenService,
        ChatService,
        ChatSearch,
        ChatCommands,
        SummaryService,
        MemoryService,
        OpenWorkService,
        PhonesService,
        WatchRoutines,
        WatchNews,
        SignIns,
        PlacesService,
        LocationAsks,
        PlaceTriggers,
        PluginsService,
        AccountNotices,
        ProgramsService,
        PluginCatalogService,
        ManagedService,
        SpeechProvider,
        ServiceClient,
        SpeechService,
        ManagedPairing,
        ManagedTools,
        ManagedRevocations,
        PluginSuggestions,
        SkillSuggestions,
        AssistantReviews,
        FirstIdeas,
        RoutineIdeas,
        SignInService,
        AboutYouSuggestions,
        FactsService,
        SessionGuard,
        SignedInGuard,
        AdminGuard,
        SetupTokenOrAdminGuard,
      ],
    };
  }
}
