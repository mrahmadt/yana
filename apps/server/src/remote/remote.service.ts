import {
  type ConnectorStatus,
  installationOrigin,
  LinkPollSchema,
  type LinkStart,
  LinkStartSchema,
  startTunnelConnector,
} from '@app/cloud-protocol';
import type { RemoteState } from '@app/contracts';
import { BadRequestException, Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { Config } from '../config';
import { SettingsStore } from '../settings/settings-store';
import { SetupService } from '../setup/setup.service';
import { CONFIG } from '../tokens';

const CREDENTIAL = 'cloud.credential';

type StoredRemote = {
  mode: 'local' | 'cloud' | 'custom';
  customUrl?: string | null;
  cloud?: { installationId: string; publicUrl: string; tunnelUrl: string } | null;
};

// How people reach this server from other networks: through Yana Cloud's tunnel, through an address the admin runs
// themselves, or only on the local network.
@Injectable()
export class RemoteAccessService implements OnApplicationShutdown {
  private readonly logger = new Logger('RemoteAccess');
  private link: (LinkStart & { startedAt: number }) | null = null;
  private connector: { close(): Promise<void> } | null = null;
  private status: ConnectorStatus = { state: 'offline' };
  // The extra addresses that sign-in accepts, kept in step with the settings.
  private origins: string[] = [];

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(SetupService) private readonly setup: SetupService,
  ) {}

  trustedOrigins(): string[] {
    return [this.config.PUBLIC_URL, ...this.config.EXTRA_ORIGINS, ...this.origins];
  }

  private async stored(): Promise<StoredRemote> {
    return ((await this.settings.get()).remote as StoredRemote | null) ?? { mode: 'local' };
  }

  // Called at start: opens the tunnel again when this server uses Yana Cloud.
  async start(): Promise<void> {
    const stored = await this.stored();
    this.remember(stored);
    if (stored.mode === 'cloud' && stored.cloud) await this.connect(stored.cloud.tunnelUrl);
  }

  private remember(stored: StoredRemote) {
    this.origins = [stored.cloud?.publicUrl, stored.customUrl].filter((value): value is string => Boolean(value));
  }

  async state(): Promise<RemoteState> {
    const stored = await this.stored();
    let cloud: RemoteState['cloud'] = null;
    if (this.link && Date.parse(this.link.expiresAt) > Date.now()) {
      cloud = {
        status: 'linking',
        userCode: this.link.userCode,
        verificationUrl: this.link.verificationUrl,
        expiresAt: this.link.expiresAt,
      };
    } else if (stored.mode === 'cloud' && stored.cloud) {
      cloud = {
        status: this.status.state === 'connected' ? 'connected' : 'connecting',
        publicUrl: stored.cloud.publicUrl,
      };
    }
    return { mode: stored.mode, localUrl: this.config.PUBLIC_URL, customUrl: stored.customUrl ?? null, cloud };
  }

  async startCloudLink(): Promise<RemoteState> {
    const name = (await this.settings.get()).name;
    const response = await this.cloud('/api/installation-links', { name });
    this.link = { ...LinkStartSchema.parse(response), startedAt: Date.now() };
    return this.state();
  }

  async pollCloudLink(): Promise<RemoteState> {
    if (!this.link) return this.state();
    const result = LinkPollSchema.parse(
      await this.cloud('/api/installation-links/poll', { deviceCode: this.link.deviceCode }),
    );
    if (result.status === 'approved') {
      this.link = null;
      const cloud = {
        installationId: result.installation.id,
        publicUrl: installationOrigin(result.tunnelUrl, result.installation.id),
        tunnelUrl: result.tunnelUrl,
      };
      await this.settings.setSecret(CREDENTIAL, result.credential);
      await this.save({ mode: 'cloud', customUrl: (await this.stored()).customUrl ?? null, cloud });
      await this.connect(cloud.tunnelUrl);
    }
    return this.state();
  }

  async cancelCloudLink(): Promise<RemoteState> {
    this.link = null;
    return this.state();
  }

  async useLocal(): Promise<RemoteState> {
    await this.disconnect();
    const stored = await this.stored();
    await this.save({ ...stored, mode: 'local' });
    return this.state();
  }

  async useCustom(customUrl: string): Promise<RemoteState> {
    await this.disconnect();
    const stored = await this.stored();
    await this.save({ ...stored, mode: 'custom', customUrl: new URL(customUrl).origin });
    return this.state();
  }

  // Back to the Yana Cloud link that this server already has.
  async useCloud(): Promise<RemoteState> {
    const stored = await this.stored();
    if (!stored.cloud || !(await this.settings.secret(CREDENTIAL))) return this.startCloudLink();
    await this.save({ ...stored, mode: 'cloud' });
    await this.connect(stored.cloud.tunnelUrl);
    return this.state();
  }

  private async save(stored: StoredRemote) {
    await this.settings.update({ remote: stored });
    this.remember(stored);
    await this.setup.mark('remote', 'done');
  }

  private async connect(tunnelUrl: string) {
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
  }

  private async disconnect() {
    const connector = this.connector;
    this.connector = null;
    this.status = { state: 'offline' };
    await connector?.close();
  }

  async onApplicationShutdown() {
    await this.disconnect();
  }

  private async cloud(path: string, body: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(new URL(path, this.config.YANA_CLOUD_URL), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new BadRequestException('Yana could not reach Yana Cloud. Check this server’s internet connection.');
    }
    if (response.status === 404 || response.status === 410) {
      this.link = null;
      throw new BadRequestException('This link request has expired. Start again.');
    }
    if (!response.ok) throw new BadRequestException(`Yana Cloud answered with an error (HTTP ${response.status}).`);
    return response.json();
  }
}
