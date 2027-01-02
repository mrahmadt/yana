import type { Socket } from 'node:net';
import {
  type ConnectorStatus,
  InstallationViewSchema,
  installationOrigin,
  LinkPollSchema,
  type LinkStart,
  LinkStartSchema,
  startTunnelConnector,
  TUNNEL_IDLE_MS,
} from '@app/cloud-protocol';
import type { CloudUsage, RemoteState } from '@app/contracts';
import { say, text } from '@app/text';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { Config } from '../config';
import { BadRequestException } from '../errors';
import { SettingsStore } from '../settings/settings-store';
import { SetupService } from '../setup/setup.service';
import { CONFIG } from '../tokens';
import { DirectService } from './direct.service';

const CREDENTIAL = 'cloud.credential';

type StoredRemote = {
  mode: 'local' | 'cloud' | 'custom';
  customUrl?: string | null;
  cloud?: { installationId: string; publicUrl: string; tunnelUrl: string } | null;
  // Missing means true: only an admin's false turns the direct way off, and every change of the settings keeps it.
  direct?: boolean;
};

type CloudView = { enabled: boolean; usage: CloudUsage } | null;
type PendingLink = LinkStart & { polling?: Promise<RemoteState>; saving?: boolean };

class CloudError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(text('remote.cloudError', { status }));
  }
}

// How people reach this server from other networks: through Yana Cloud's tunnel, through an address the admin runs
// themselves, or only on the local network. A Yana Cloud link is kept while another way is in use.
@Injectable()
export class RemoteAccessService implements OnApplicationShutdown {
  private readonly logger = new Logger('RemoteAccess');
  private link: PendingLink | null = null;
  private linkGeneration = 0;
  private connector: ReturnType<typeof startTunnelConnector> | null = null;
  // One connect at a time: two that overlap would each start a connector, and the first could never be closed.
  private connecting: Promise<void> = Promise.resolve();
  private status: ConnectorStatus = { state: 'offline' };
  // The extra addresses that sign-in accepts, kept in step with the settings.
  private origins: string[] = [];

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(SetupService) private readonly setup: SetupService,
    @Inject(DirectService) private readonly direct: DirectService,
  ) {}

  trustedOrigins(): string[] {
    return [this.config.PUBLIC_URL, ...this.config.EXTRA_ORIGINS, ...this.origins];
  }

  // Let the gateway close its spare first. A matching Host header alone does not identify a tunnel.
  keepTunnelAlive(socket: Socket) {
    if (socket.remoteAddress === '127.0.0.1' && socket.remotePort && this.connector?.ownsLocalPort(socket.remotePort)) {
      socket.setTimeout(TUNNEL_IDLE_MS + 30_000);
    }
  }

  private async stored(): Promise<StoredRemote> {
    return ((await this.settings.get()).remote as StoredRemote | null) ?? { mode: 'local' };
  }

  // The address other services use now, by the chosen way only. No call to Yana Cloud.
  async publicAddress(): Promise<{ url: string; reach: 'cloud' | 'custom' | 'local' }> {
    const stored = await this.stored();
    if (stored.mode === 'cloud' && stored.cloud) return { url: stored.cloud.publicUrl, reach: 'cloud' };
    if (stored.mode === 'custom' && stored.customUrl) return { url: stored.customUrl, reach: 'custom' };
    return { url: this.config.PUBLIC_URL, reach: 'local' };
  }

  // The address that works from other networks too, null without one. The tunnel stays open while remote access is
  // turned off or paused, so Yana Cloud is asked as well.
  async anywhereAddress(): Promise<string | null> {
    const { url, reach } = await this.publicAddress();
    if (reach === 'custom') return url;
    if (reach === 'local' || this.status.state !== 'connected') return null;
    return (await this.state()).cloud?.status === 'connected' ? url : null;
  }

  // Called at start: opens the tunnel again when this server uses Yana Cloud.
  async start(): Promise<void> {
    const stored = await this.stored();
    await this.apply(stored);
    if (stored.mode === 'cloud' && stored.cloud) await this.connect(stored.cloud.tunnelUrl);
  }

  private async apply(stored: StoredRemote, replyPort?: number) {
    this.origins = [stored.cloud?.publicUrl, stored.customUrl].filter((value): value is string => Boolean(value));
    await this.direct.set(stored.mode === 'cloud' && stored.cloud != null && stored.direct !== false, replyPort);
  }

  async state(): Promise<RemoteState> {
    if (this.link?.saving && this.link.polling) return this.link.polling;
    const stored = await this.stored();
    if (this.link && !this.link.polling && Date.parse(this.link.expiresAt) <= Date.now()) this.link = null;
    let cloud: RemoteState['cloud'] = null;
    if (stored.cloud) {
      const view = await this.cloudView();
      // The link was removed on Yana Cloud's side.
      if (view === 'unlinked') return this.forget();
      cloud = {
        publicUrl: stored.cloud.publicUrl,
        usage: null,
        status: this.status.state === 'connected' ? 'connected' : 'connecting',
      };
      if (view === 'suspended') cloud.status = 'suspended';
      else if (view) {
        cloud.usage = view.usage;
        if (!view.enabled) cloud.status = 'off';
        else if (view.usage.paused) cloud.status = 'paused';
      }
    }
    return {
      mode: stored.mode,
      localUrl: this.config.PUBLIC_URL,
      customUrl: stored.customUrl ?? null,
      serverName: (await this.settings.get()).name,
      manageUrl: new URL('/account', this.config.YANA_CLOUD_URL).href,
      link: this.link && {
        userCode: this.link.userCode,
        verificationUrl: this.link.verificationUrl,
        expiresAt: this.link.expiresAt,
        pollAfterMs: this.link.pollAfterMs,
      },
      cloud,
      direct: stored.direct !== false,
    };
  }

  // Whether the apps may go straight to this server at home. Kept while another way is in use.
  async setDirect(direct: boolean, replyPort?: number): Promise<RemoteState> {
    const stored = { ...(await this.stored()), direct };
    await this.settings.update({ remote: stored });
    await this.apply(stored, replyPort);
    return this.state();
  }

  // What Yana Cloud says of this server's link, null when Cloud cannot be reached.
  private async cloudView(): Promise<CloudView | 'unlinked' | 'suspended'> {
    try {
      const view = InstallationViewSchema.parse(await this.cloud('GET', '/api/installation', undefined, 5_000));
      return { enabled: view.installation.enabled, usage: view.usage };
    } catch (error) {
      if (error instanceof CloudError && error.status === 401) return 'unlinked';
      if (error instanceof CloudError && error.status === 403 && error.code === 'account_disabled') return 'suspended';
      return null;
    }
  }

  async startCloudLink(): Promise<RemoteState> {
    // Two starts can both see no pending link. A late reply must not revive the earlier one.
    const generation = ++this.linkGeneration;
    const previous = this.link;
    const { name, remote } = await this.settings.get();
    if (previous?.saving || (remote as StoredRemote | null)?.cloud) return this.state();
    const link = LinkStartSchema.parse(await this.call('POST', '/api/installation-links', { name }, false));
    if (generation !== this.linkGeneration || this.link !== previous || previous?.saving) {
      await this.release(link);
      return this.state();
    }
    this.link = link;
    if (previous) await this.release(previous);
    return this.state();
  }

  // Tabs waiting on the same approval must share the one-time reply.
  pollCloudLink(): Promise<RemoteState> {
    const link = this.link;
    if (!link) return this.state();
    link.polling ??= this.collect(link).finally(() => {
      link.polling = undefined;
    });
    return link.polling;
  }

  private async collect(link: PendingLink): Promise<RemoteState> {
    let answer: unknown;
    try {
      answer = await this.cloud('POST', '/api/installation-links/poll', { deviceCode: link.deviceCode }, 15_000, false);
    } catch (error) {
      if (this.link !== link) return this.state();
      if (error instanceof CloudError && (error.status === 404 || error.status === 410)) {
        this.link = null;
        // A previous attempt may have reached Cloud but lost its reply.
        await this.release(link);
        throw new BadRequestException('remote.approvalExpired');
      }
      throw this.cloudProblem(error);
    }
    if (this.link !== link) return this.state();
    const result = LinkPollSchema.parse(answer);
    if (result.status === 'pending') return this.state();

    // From here, a cancel must report the outcome of the save, never a provisional local-only state.
    link.saving = true;
    try {
      const cloud = {
        installationId: result.installation.id,
        publicUrl: installationOrigin(result.tunnelUrl, result.installation.id),
        tunnelUrl: result.tunnelUrl,
      };
      await this.settings.setSecret(CREDENTIAL, result.credential);
      await this.save({ ...(await this.stored()), mode: 'cloud', cloud });
      await this.connect(cloud.tunnelUrl);
    } finally {
      this.link = null;
    }
    return this.state();
  }

  async cancelCloudLink(userCode: string): Promise<RemoteState> {
    const link = this.link;
    if (!link || link.userCode !== userCode || link.saving) return this.state();
    this.link = null;
    await this.release(link);
    return this.state();
  }

  private async release(link: LinkStart) {
    try {
      await this.cloud('POST', '/api/installation-links/cancel', { deviceCode: link.deviceCode }, 5_000, false);
    } catch {
      // Cloud expires unused handoffs itself if it cannot be reached now.
    }
  }

  // Choosing another address supersedes an earlier approval, including one still being requested in another tab.
  private async leaveCloud(replyPort?: number) {
    this.linkGeneration++;
    const link = this.link;
    if (link?.saving) await link.polling;
    else if (link) {
      this.link = null;
      await this.release(link);
    }
    await this.disconnect(replyPort);
  }

  async useLocal(replyPort?: number): Promise<RemoteState> {
    await this.leaveCloud(replyPort);
    await this.save({ ...(await this.stored()), mode: 'local' }, replyPort);
    return this.state();
  }

  async useCustom(customUrl: string, replyPort?: number): Promise<RemoteState> {
    const url = new URL(customUrl);
    if (url.protocol !== 'https:') throw new BadRequestException('remote.enterHttps');
    await this.leaveCloud(replyPort);
    await this.save({ ...(await this.stored()), mode: 'custom', customUrl: url.origin }, replyPort);
    return this.state();
  }

  // Back to the Yana Cloud link that this server already has.
  async useCloud(): Promise<RemoteState> {
    const stored = await this.stored();
    if (!stored.cloud || !(await this.settings.secret(CREDENTIAL)))
      throw new BadRequestException('remote.connectFirst');
    await this.save({ ...stored, mode: 'cloud' });
    await this.connect(stored.cloud.tunnelUrl);
    return this.state();
  }

  // Turns remote access through Yana Cloud on or off, on Cloud's side, which keeps the link.
  async setCloudEnabled(enabled: boolean): Promise<RemoteState> {
    await this.call('PATCH', '/api/installation', { enabled });
    return this.state();
  }

  // Removes this server from the Yana Cloud account. The local address keeps working.
  async disconnectCloud(replyPort?: number): Promise<RemoteState> {
    try {
      await this.call('DELETE', '/api/installation');
    } catch (error) {
      // Already removed on Cloud's side.
      if (!(error instanceof BadRequestException && (error.getResponse() as { status?: number }).status === 401))
        throw error;
    }
    return this.forget(replyPort);
  }

  private async forget(replyPort?: number): Promise<RemoteState> {
    await this.disconnect(replyPort);
    await this.settings.setSecret(CREDENTIAL, null);
    const before = await this.stored();
    const stored: StoredRemote = { ...before, mode: before.mode === 'cloud' ? 'local' : before.mode, cloud: null };
    await this.settings.update({ remote: stored });
    await this.apply(stored, replyPort);
    return this.state();
  }

  private async save(stored: StoredRemote, replyPort?: number) {
    await this.settings.update({ remote: stored });
    await this.apply(stored, replyPort);
    await this.setup.mark('remote', 'done');
  }

  private connect(tunnelUrl: string): Promise<void> {
    const next = this.connecting.then(async () => {
      await this.disconnect();
      const credential = await this.settings.secret(CREDENTIAL);
      if (!credential) return;
      this.connector = startTunnelConnector({
        tunnelUrl,
        credential,
        target: { host: '127.0.0.1', port: this.config.PORT },
        onStatus: (status) => {
          if (status.state !== this.status.state) this.logger.warn(`Yana Cloud tunnel ${status.state}`);
          this.status = status;
        },
      });
    });
    this.connecting = next.catch(() => {});
    return next;
  }

  private async disconnect(replyPort?: number) {
    const connector = this.connector;
    this.connector = null;
    this.status = { state: 'offline' };
    // Waiting on this request's own channel would prevent it from returning its result.
    const closing = connector?.close(replyPort);
    if (!replyPort) await closing;
  }

  async onApplicationShutdown() {
    await this.disconnect();
  }

  // A call to Yana Cloud, with this server's credential unless `signed` is false. Errors are sentences for the admin.
  private async call(method: string, path: string, body?: unknown, signed = true): Promise<unknown> {
    try {
      return await this.cloud(method, path, body, 15_000, signed);
    } catch (error) {
      throw this.cloudProblem(error);
    }
  }

  private cloudProblem(error: unknown) {
    if (!(error instanceof CloudError)) return new BadRequestException('remote.unreachable');
    if (error.status === 401) return new BadRequestException({ status: 401, ...say('remote.notRecognized') });
    if (error.status === 409) return new BadRequestException('remote.serversFull');
    if (error.status === 429) return new BadRequestException('remote.tooMany');
    return new BadRequestException('remote.cloudError', { status: error.status });
  }

  private async cloud(method: string, path: string, body: unknown, timeoutMs: number, signed = true): Promise<unknown> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (signed) {
      const credential = await this.settings.secret(CREDENTIAL);
      if (!credential) throw new CloudError(401);
      headers.authorization = `Bearer ${credential}`;
    }
    const response = await fetch(new URL(path, this.config.YANA_CLOUD_URL), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 403) {
      const data = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
      throw new CloudError(response.status, data?.error?.code);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new CloudError(response.status);
    }
    return response.json();
  }
}
