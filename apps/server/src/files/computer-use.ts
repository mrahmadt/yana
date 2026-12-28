import type { ComputerUse } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import { ComputersService } from '../computers/computers.service';
import type { Db } from '../db';
import { assistants, groupMembers, groups } from '../db/schema';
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

  // For a group: whether one of its members can, which then opens the file for the others. A computer that is off is
  // turned on in that assistant's settings, so 'off' is never the answer here.
  async ofGroup(userId: string, groupId: string): Promise<ComputerUse> {
    const [group] = await this.db
      .select({ id: groups.id })
      .from(groups)
      .where(and(eq(groups.id, groupId), eq(groups.userId, userId)));
    if (!group) throw new NotFoundException('groups.gone');
    return (await this.membersOf(userId, groupId)).length > 0 ? 'yes' : 'no';
  }

  // The members of a group that can open such a file, in the group's order.
  async membersOf(userId: string, groupId: string): Promise<string[]> {
    const members = await this.db
      .select({ id: assistants.id })
      .from(groupMembers)
      .innerJoin(assistants, eq(assistants.id, groupMembers.assistantId))
      .where(and(eq(groupMembers.groupId, groupId), eq(assistants.computer, true)))
      .orderBy(asc(groupMembers.position));
    const uses = await Promise.all(members.map(({ id }) => this.of(userId, id)));
    return members.flatMap(({ id }, at) => (uses[at] === 'yes' ? [id] : []));
  }
}
