import { MemorySettingsSchema, SearchSettingsInputSchema } from '@app/contracts';
import { Body, Controller, Get, HttpCode, Inject, Post, Put, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../guards';
import { parseBody } from '../http';
import { ServerSettingsService } from './server-settings.service';

@Controller('api/settings')
@UseGuards(AdminGuard)
export class ServerSettingsController {
  constructor(@Inject(ServerSettingsService) private readonly service: ServerSettingsService) {}

  @Get('memory')
  async memory() {
    return { memory: await this.service.memory() };
  }

  @Put('memory')
  @HttpCode(204)
  async saveMemory(@Body() body: unknown) {
    await this.service.saveMemory(parseBody(MemorySettingsSchema, body));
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
}
