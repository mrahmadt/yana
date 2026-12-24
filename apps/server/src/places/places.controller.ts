import {
  LocationAnswerSchema,
  type LocationAsk,
  type Place,
  PlaceInputSchema,
  type PlaceLookup,
  PlaceLookupSchema,
  type PlaceRoutine,
  PlaceRoutineInputSchema,
  PlacesSettingsSchema,
  type PlacesSettingsView,
  PlaceUpdateSchema,
  RoutineSwitchSchema,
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
import { RoutinesService } from '../routines/routines.service';
import { LocationAsks } from './location-asks';
import { PlacesService } from './places.service';

const me = (request: AuthedRequest) => request.user?.id ?? '';

// The signed-in person's own saved places.
@Controller('api/places')
@UseGuards(SignedInGuard)
export class PlacesController {
  constructor(
    @Inject(PlacesService) private readonly places: PlacesService,
    @Inject(LocationAsks) private readonly asks: LocationAsks,
  ) {}

  @Get()
  list(@Req() request: AuthedRequest): Promise<Place[]> {
    return this.places.list(me(request));
  }

  @Post()
  create(@Req() request: AuthedRequest, @Body() body: unknown): Promise<Place> {
    return this.places.create(me(request), parseBody(PlaceInputSchema, body));
  }

  // An assistant's question where the person is, for the phone app to ask them.
  @Get('ask')
  asked(@Req() request: AuthedRequest): { ask: LocationAsk | null } {
    return { ask: this.asks.waiting(me(request)) };
  }

  // Their answer: where they are now, or null for no.
  @Post('ask/:askId')
  @HttpCode(204)
  answer(@Req() request: AuthedRequest, @Param('askId', ParseUUIDPipe) askId: string, @Body() body: unknown): void {
    this.asks.answer(me(request), askId, parseBody(LocationAnswerSchema, body).location);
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

// The assistant's routines that start at a saved place. Their runs, Run now and Delete are those of any routine.
@Controller('api/assistants/:id/place-routines')
@UseGuards(SignedInGuard)
export class PlaceRoutinesController {
  constructor(@Inject(RoutinesService) private readonly routines: RoutinesService) {}

  @Post()
  create(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) assistantId: string,
    @Body() body: unknown,
  ): Promise<PlaceRoutine> {
    return this.routines.writeAtPlace(
      { userId: me(request), assistantId },
      null,
      parseBody(PlaceRoutineInputSchema, body),
    );
  }

  @Put(':routineId')
  edit(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) assistantId: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ): Promise<PlaceRoutine> {
    const owner = { userId: me(request), assistantId };
    return this.routines.writeAtPlace(owner, routineId, parseBody(PlaceRoutineInputSchema, body));
  }

  @Patch(':routineId')
  switch(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) assistantId: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ): Promise<PlaceRoutine> {
    const owner = { userId: me(request), assistantId };
    return this.routines.writeAtPlace(owner, routineId, parseBody(RoutineSwitchSchema, body));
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
