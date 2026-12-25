import { InstallUpdateSchema, type UpdatesAttention, type UpdatesView } from '@app/contracts';
import { Body, Controller, Delete, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../guards';
import { parseBody } from '../http';
import { UpdatesService } from './updates.service';

@Controller('api/settings/updates')
@UseGuards(AdminGuard)
export class UpdatesController {
  constructor(@Inject(UpdatesService) private readonly updates: UpdatesService) {}

  @Get()
  view(): Promise<UpdatesView> {
    return this.updates.view();
  }

  // For the mark in the menus.
  @Get('attention')
  async attention(): Promise<UpdatesAttention> {
    return { attention: await this.updates.attention() };
  }

  @Post('check')
  @HttpCode(200)
  async check(): Promise<UpdatesView> {
    await this.updates.checkNow();
    return this.updates.view();
  }

  @Post('install')
  @HttpCode(204)
  async install(@Body() body: unknown): Promise<void> {
    await this.updates.install(parseBody(InstallUpdateSchema, body).version);
  }

  // Closes the message about the last update.
  @Delete('run')
  @HttpCode(204)
  async closeRun(): Promise<void> {
    await this.updates.closeRun();
  }

  // Remind me in a week.
  @Post('later')
  @HttpCode(204)
  async later(): Promise<void> {
    await this.updates.remindLater();
  }
}
