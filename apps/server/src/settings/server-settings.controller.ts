import {
  ComputerSettingsSchema,
  EffortSettingsSchema,
  MemorySettingsSchema,
  PluginSettingsSchema,
  SearchSettingsInputSchema,
  type ServerUsage,
  UsagePeriodSchema,
} from '@app/contracts';
import { Body, Controller, Delete, Get, HttpCode, Inject, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../guards';
import { parseBody } from '../http';
import { ServerSettingsService } from './server-settings.service';
import { UsageService } from './usage.service';

@Controller('api/settings')
@UseGuards(AdminGuard)
export class ServerSettingsController {
  constructor(
    @Inject(ServerSettingsService) private readonly service: ServerSettingsService,
    @Inject(UsageService) private readonly usage: UsageService,
  ) {}

  // The AI use of the whole server.
  @Get('usage')
  serverUsage(@Query('period') period: unknown): Promise<ServerUsage> {
    return this.usage.server(parseBody(UsagePeriodSchema, period));
  }

  @Get('memory')
  async memory() {
    return { memory: await this.service.memory() };
  }

  @Put('memory')
  @HttpCode(204)
  async saveMemory(@Body() body: unknown) {
    await this.service.saveMemory(parseBody(MemorySettingsSchema, body));
  }

  @Get('effort')
  effort() {
    return this.service.effort();
  }

  @Put('effort')
  @HttpCode(204)
  async saveEffort(@Body() body: unknown) {
    await this.service.saveEffort(parseBody(EffortSettingsSchema, body));
  }

  @Get('computers')
  computers() {
    return this.service.computers();
  }

  @Put('computers')
  @HttpCode(204)
  async saveComputers(@Body() body: unknown) {
    await this.service.saveComputers(parseBody(ComputerSettingsSchema, body));
  }

  @Get('plugins')
  plugins() {
    return this.service.plugins();
  }

  @Put('plugins')
  @HttpCode(204)
  async savePlugins(@Body() body: unknown) {
    await this.service.savePlugins(parseBody(PluginSettingsSchema, body));
  }

  @Get('search')
  search() {
    return this.service.search();
  }

  @Post('search/test')
  testSearch(@Body() body: unknown) {
    return this.service.testSearch(parseBody(SearchSettingsInputSchema, body));
  }

  @Put('search')
  @HttpCode(204)
  async saveSearch(@Body() body: unknown) {
    await this.service.saveSearch(parseBody(SearchSettingsInputSchema, body));
  }

  @Delete('search')
  @HttpCode(204)
  async turnSearchOff() {
    await this.service.turnSearchOff();
  }
}
