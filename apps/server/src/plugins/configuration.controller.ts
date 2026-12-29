import { ConfigurationSaveSchema } from '@app/contracts';
import { Body, Controller, Get, Inject, Param, Put, Req, UseGuards } from '@nestjs/common';
import { and, eq, or } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { assistantPlugins, assistants, managedPlugins, pluginAccounts } from '../db/schema';
import { ConflictException, NotFoundException } from '../errors';
import { AdminGuard, type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { DB } from '../tokens';
import { PluginCatalogService } from './catalog';
import { configurationView, fieldsFor } from './configuration';
import { serving, servingPolicy } from './managed.service';

type Save = z.output<typeof ConfigurationSaveSchema>;
const gone = () => new NotFoundException('plugins.gone');

@Controller('api/plugins/configuration')
@UseGuards(AdminGuard)
export class ConfigurationAdminController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
  ) {}

  @Get()
  async list() {
    await this.catalog.read();
    return this.catalog.managedListings().flatMap((entry) => {
      const image = entry.managed.packages[0].identifier;
      const fields = fieldsFor(entry.configuration ?? {}, 'admin');
      if (!Object.keys(fields).length || entry.hostServices?.required?.length || this.catalog.managedBlocked(image))
        return [];
      return [{ plugin: entry.id, name: entry.name, image, fields }];
    });
  }

  @Get(':plugin/:digest')
  get(@Param('plugin') plugin: string, @Param('digest') digest: string) {
    return this.view(plugin, digest);
  }

  @Put(':plugin/:digest')
  put(@Param('plugin') plugin: string, @Param('digest') digest: string, @Body() body: unknown) {
    return this.view(plugin, digest, parseBody(ConfigurationSaveSchema, body));
  }

  private async view(plugin: string, digest: string, save?: Save) {
    const entry = (await this.list()).find(
      (item) => item.plugin === plugin && item.image.endsWith(`@sha256:${digest}`),
    );
    if (!entry) throw gone();
    const target = { plugin, image: entry.image, installation: null, account: null, assistant: null };
    if (!save) return configurationView(this.db, target, entry.fields);
    return this.db.transaction(async (tx) => {
      // Approval and routine commits lock the installation, including before the first admin save.
      await tx
        .select({ id: managedPlugins.id })
        .from(managedPlugins)
        .where(
          and(
            eq(managedPlugins.plugin, plugin),
            or(eq(managedPlugins.image, entry.image), eq(managedPlugins.previousImage, entry.image)),
          ),
        )
        .orderBy(managedPlugins.id)
        .for('share');
      return configurationView(tx, target, entry.fields, save);
    });
  }
}

type Params = { installation: string; scope: string; target: string };
@Controller('api/plugins/managed/:installation/configuration/:scope/:target')
@UseGuards(SignedInGuard)
export class ConfigurationController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
  ) {}

  @Get()
  get(@Req() request: AuthedRequest, @Param() params: Params) {
    return this.view(request.user?.id ?? '', params);
  }

  @Put()
  put(@Req() request: AuthedRequest, @Param() params: Params, @Body() body: unknown) {
    return this.view(request.user?.id ?? '', params, parseBody(ConfigurationSaveSchema, body));
  }

  private view(owner: string, { installation, scope, target }: Params, save?: Save) {
    if (!z.uuid().safeParse(installation).success) throw gone();
    return this.db.transaction(async (tx) => {
      const [release] = await tx
        .select()
        .from(managedPlugins)
        .where(
          and(eq(managedPlugins.id, installation), eq(managedPlugins.userId, owner), eq(managedPlugins.owner, owner)),
        )
        .for('share');
      if (!release) throw gone();
      const image = serving(release);
      const policy = servingPolicy(release);
      if (!image || !policy || this.catalog.managedBlocked(image))
        throw new ConflictException('plugins.managedChanged');
      if (scope === 'installation') {
        if (target !== 'self') throw gone();
      } else if (!z.uuid().safeParse(target).success) throw gone();
      else if (scope === 'account') {
        const [account] = await tx
          .select({ id: pluginAccounts.id })
          .from(pluginAccounts)
          .where(
            and(
              eq(pluginAccounts.pluginId, installation),
              eq(pluginAccounts.id, target),
              eq(pluginAccounts.installationOnly, false),
            ),
          )
          .for('share');
        if (!account || policy.access !== 'linked') throw gone();
      } else if (scope === 'assistant') {
        const [assignment] = await tx
          .select({ id: assistantPlugins.assistantId })
          .from(assistantPlugins)
          .innerJoin(assistants, eq(assistants.id, assistantPlugins.assistantId))
          .where(
            and(
              eq(assistantPlugins.pluginId, installation),
              eq(assistantPlugins.assistantId, target),
              eq(assistants.userId, owner),
            ),
          )
          .for('share');
        if (!assignment) throw gone();
      } else throw gone();
      return configurationView(
        tx,
        {
          installation,
          image,
          plugin: null,
          account: scope === 'account' ? target : null,
          assistant: scope === 'assistant' ? target : null,
        },
        policy.configuration ?? {},
        save,
      );
    });
  }
}
