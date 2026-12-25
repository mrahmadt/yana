import { AnalyticsSettingsSchema, type AnalyticsView } from '@app/contracts';
import { Body, Controller, Get, HttpCode, Inject, Put, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../guards';
import { parseBody } from '../http';
import { AnalyticsService } from './analytics.service';

@Controller('api/settings/analytics')
@UseGuards(AdminGuard)
export class AnalyticsController {
  constructor(@Inject(AnalyticsService) private readonly analytics: AnalyticsService) {}

  @Get()
  view(): Promise<AnalyticsView> {
    return this.analytics.view();
  }

  @Put()
  @HttpCode(204)
  async turn(@Body() body: unknown): Promise<void> {
    await this.analytics.turn(parseBody(AnalyticsSettingsSchema, body).on);
  }
}
