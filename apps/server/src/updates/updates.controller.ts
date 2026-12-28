import {
  InstallUpdateSchema,
  NoticeLaterSchema,
  type SecurityNoticeView,
  type UpdatesAttention,
  type UpdatesView,
} from '@app/contracts';
import { Body, Controller, Delete, Get, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { UnauthorizedException } from '../errors';
import { AdminGuard, type AuthedRequest } from '../guards';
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

  // The security notice, for the banner on every page.
  @Get('notice')
  async notice(@Req() { user }: AuthedRequest): Promise<{ notice: SecurityNoticeView | null }> {
    if (!user) throw new UnauthorizedException('signIn.continue');
    return { notice: await this.updates.notice(user.id) };
  }

  // Remind me tomorrow: for this admin only.
  @Post('notice/later')
  @HttpCode(204)
  async noticeLater(@Req() { user }: AuthedRequest, @Body() body: unknown): Promise<void> {
    if (!user) throw new UnauthorizedException('signIn.continue');
    await this.updates.noticeLater(user.id, parseBody(NoticeLaterSchema, body).id);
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
