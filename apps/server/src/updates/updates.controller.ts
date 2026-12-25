import type { UpdatesAttention, UpdatesView } from '@app/contracts';
import { Controller, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../guards';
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

  // Remind me in a week.
  @Post('later')
  @HttpCode(204)
  async later(): Promise<void> {
    await this.updates.remindLater();
  }
}
