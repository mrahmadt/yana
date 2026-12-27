import { statfs } from 'node:fs/promises';
import { cpus, freemem, loadavg, totalmem } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ServerStatusView, StatusStorage } from '@app/contracts';
import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { ComputerServiceError } from '../computers/client';
import { ComputersService } from '../computers/computers.service';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, computers, user } from '../db/schema';
import { ServiceUnavailableException } from '../errors';
import { AdminGuard } from '../guards';
import { CONFIG, DB } from '../tokens';

const SAMPLE_MS = 1000;

// In a container these are the numbers of the whole machine.
async function busyCpus() {
  const work = () => cpus().reduce((sum, { times }) => sum + times.user + times.nice + times.sys + times.irq, 0);
  const [before, from] = [work(), performance.now()];
  await sleep(SAMPLE_MS);
  const total = cpus().length;
  return { total, used: Math.min(total, Math.max(0, (work() - before) / (performance.now() - from))) };
}

@Controller('api/settings/status')
@UseGuards(AdminGuard)
export class StatusController {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DB) private readonly db: Db,
    @Inject(ComputersService) private readonly computers: ComputersService,
  ) {}

  @Get()
  async status(): Promise<ServerStatusView> {
    const [busy, disk, rows] = await Promise.all([
      busyCpus(),
      statfs(this.config.FILES_DIR)
        .catch(() => statfs('/'))
        .catch(() => null),
      this.rows(),
    ]);
    const used = disk && (disk.blocks - disk.bfree) * disk.bsize;
    return {
      cpus: busy,
      memory: { total: totalmem(), used: totalmem() - freemem() },
      load: loadavg()[0] ?? 0,
      // Without the part of the disk that only the system may fill, as `df`.
      storage: disk && used !== null ? { total: used + disk.bavail * disk.bsize, used } : null,
      ...rows,
    };
  }

  @Get('storage')
  async storage(): Promise<StatusStorage> {
    return this.computers.storage().catch((error) => {
      if (error instanceof ComputerServiceError) throw new ServiceUnavailableException(error.said);
      throw error;
    });
  }

  private async rows(): Promise<Pick<ServerStatusView, 'off' | 'computers' | 'parts'>> {
    try {
      const [usage, known] = await Promise.all([
        this.computers.usage(),
        this.db
          .select({
            id: assistants.id,
            name: assistants.name,
            kite: assistants.kite,
            person: user.name,
            state: computers.state,
          })
          .from(assistants)
          .innerJoin(user, eq(user.id, assistants.userId))
          .leftJoin(computers, eq(computers.assistantId, assistants.id)),
      ]);
      const byId = new Map(known.map((each) => [each.id, each]));
      return {
        off: null,
        computers: usage.computers.flatMap(({ running, ...use }) => {
          // The computer of a deleted assistant is about to go.
          const of = byId.get(use.assistantId);
          if (!of) return [];
          const { name, kite, person } = of;
          const state =
            of.state === 'problem' || of.state === 'starting' ? of.state : running ? ('awake' as const) : 'asleep';
          return [{ ...use, name, kite, person, state }];
        }),
        parts: usage.parts,
      };
    } catch (error) {
      if (!(error instanceof ComputerServiceError)) throw error;
      const off = error.code === 'not-set-up' || error.code === 'docker' ? error.code : 'unreachable';
      return { off, computers: [], parts: [] };
    }
  }
}
