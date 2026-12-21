import {
  type Place,
  type PlaceEventResult,
  PlaceEventSchema,
  PlaceInputSchema,
  type PlaceLookup,
  PlaceLookupSchema,
  PlaceRoutineInputSchema,
  PlacesSettingsSchema,
  type PlacesSettingsView,
  PlaceUpdateSchema,
} from '@app/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard, type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { PlacesService } from './places.service';
import { PlaceTriggers } from './triggers';

const me = (request: AuthedRequest) => request.user?.id ?? '';

// The signed-in person's own saved places.
@Controller('api/places')
@UseGuards(SignedInGuard)
export class PlacesController {
  constructor(
    @Inject(PlacesService) private readonly places: PlacesService,
    @Inject(PlaceTriggers) private readonly triggers: PlaceTriggers,
  ) {}

  @Get()
  list(@Req() request: AuthedRequest): Promise<Place[]> {
    return this.places.list(me(request));
  }

  @Post()
  create(@Req() request: AuthedRequest, @Body() body: unknown): Promise<Place> {
    return this.places.create(me(request), parseBody(PlaceInputSchema, body));
  }

  // The person's phone arrived at or left one of their places.
  @Post('events')
  @HttpCode(200)
  report(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PlaceEventResult> {
    return this.triggers.report(me(request), parseBody(PlaceEventSchema, body));
  }

  // Coordinates, a Google Maps link or an address, to a point to save.
  @Post('lookup')
  @HttpCode(200)
  lookup(@Body() body: unknown): Promise<PlaceLookup> {
    return this.places.lookup(parseBody(PlaceLookupSchema, body).text);
  }

  @Patch(':id')
  update(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<Place> {
    return this.places.update(me(request), id, parseBody(PlaceUpdateSchema, body));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.places.remove(me(request), id);
  }
}

// Arrive and leave routines. Not offered in the apps until the phone can report.
@Controller('api/assistants/:id/place-routines')
@UseGuards(SignedInGuard)
export class PlaceRoutinesController {
  constructor(@Inject(PlaceTriggers) private readonly triggers: PlaceTriggers) {}

  @Post()
  create(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.triggers.create(me(request), id, parseBody(PlaceRoutineInputSchema, body));
  }
}

// The admin's Google key for the address lookup. Never sent back: the page learns only whether one is saved.
@Controller('api/settings/places')
@UseGuards(AdminGuard)
export class PlacesSettingsController {
  constructor(@Inject(PlacesService) private readonly places: PlacesService) {}

  @Get()
  view(): Promise<PlacesSettingsView> {
    return this.places.settingsView();
  }

  @Put()
  @HttpCode(204)
  async save(@Body() body: unknown): Promise<void> {
    await this.places.saveGoogleKey(parseBody(PlacesSettingsSchema, body).googleKey);
  }
}
