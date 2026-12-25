import type { ComputerUse } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import { ComputersService } from '../computers/computers.service';
import type { Db } from '../db';
import { assistants } from '../db/schema';
import { NotFoundException } from '../errors';
import { OPEN_WORK_MIN_WINDOW } from '../open-work/open-work.service';
import { DB } from '../tokens';

// Whether an assistant can open a file on its computer in its own chat, as a reply decides it (chat.service.ts,
// `noComputer`): the person may give it a file that Yana cannot read only then.
@Injectable()
export class ComputerUseService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(ComputersService) private readonly computers: ComputersService,
  ) {}

  async of(userId: string, assistantId: string): Promise<ComputerUse> {
    const [assistant] = await this.db
      .select({ on: assistants.computer })
      .from(assistants)
      .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)));
    if (!assistant) throw new NotFoundException('assistants.gone');
    if (!this.computers.on) return 'no';
    const { reply } = await this.ai.assistantModels(assistantId);
    if (!reply || (await this.ai.windowOf(reply)).window < OPEN_WORK_MIN_WINDOW) return 'no';
    return assistant.on ? 'yes' : 'off';
  }
}
