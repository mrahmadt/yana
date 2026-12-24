import {
  BackupSettingsSchema,
  type BackupsAttention,
  type BackupsView,
  type RecoveryKey,
  RestoreComputerSchema,
  VaultUnlockSchema,
} from '@app/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard, type AuthedRequest } from '../guards';
import { parseBody } from '../http';
import { VaultUnlocks } from '../vault/unlock.controller';
import { BackupsService } from './backups.service';

@Controller('api/settings/backups')
@UseGuards(AdminGuard)
export class BackupsController {
  constructor(
    @Inject(BackupsService) private readonly backups: BackupsService,
    @Inject(VaultUnlocks) private readonly unlocks: VaultUnlocks,
  ) {}

  @Get()
  view(): Promise<BackupsView> {
    return this.backups.view();
  }

  // For the mark in the menus.
  @Get('attention')
  async attention(): Promise<BackupsAttention> {
    return { attention: await this.backups.attention() };
  }

  @Put()
  @HttpCode(204)
  async save(@Body() body: unknown): Promise<void> {
    await this.backups.saveSettings(parseBody(BackupSettingsSchema, body));
  }

  // The recovery key, before backups are on.
  @Post('key')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  async firstKey(): Promise<RecoveryKey> {
    return { key: await this.backups.firstKey() };
  }

  @Post('on')
  @HttpCode(204)
  async turnOn(): Promise<void> {
    await this.backups.turnOn();
  }

  // The recovery key again, after the admin's password.
  @Post('key/show')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  async showKey(@Req() request: AuthedRequest, @Body() body: unknown): Promise<RecoveryKey> {
    const { password } = parseBody(VaultUnlockSchema, body);
    await this.unlocks.confirm(request, password);
    return { key: await this.backups.key() };
  }

  @Post('run')
  @HttpCode(204)
  async run(@Req() request: AuthedRequest): Promise<void> {
    await this.backups.start(request.user?.name ?? null);
  }

  @Post('stop')
  @HttpCode(204)
  async stop(): Promise<void> {
    await this.backups.stop();
  }

  // Puts one computer, or one shared folder, back as it is in this backup.
  @Post(':id/restore')
  @HttpCode(204)
  async restore(@Req() request: AuthedRequest, @Param('id') id: string, @Body() body: unknown): Promise<void> {
    await this.backups.restore(request.user?.name ?? null, id, parseBody(RestoreComputerSchema, body));
  }

  // Closes the message about the last restore.
  @Delete('restored')
  @HttpCode(204)
  async closeRestored(): Promise<void> {
    await this.backups.closeRestored();
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string): Promise<void> {
    await this.backups.remove(id);
  }
}
