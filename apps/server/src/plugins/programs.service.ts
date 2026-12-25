import type { PluginProgram, ProgramRead } from '@app/contracts';
import type { Client } from '@modelcontextprotocol/client';
import { Inject, Injectable } from '@nestjs/common';
import { ComputersService } from '../computers/computers.service';
import { BadRequestException } from '../errors';
import { guardedFetch, type Held, readTools } from './mcp';
import { connectProgram } from './program';
import { programOf } from './program-text';

// The page of a program at its version.
export function programPage({ runner, package: name, version }: PluginProgram): string {
  return runner === 'npx'
    ? `https://www.npmjs.com/package/${name}/v/${version}`
    : `https://pypi.org/project/${plainName(name)}/${version}/`;
}
// A PyPI package without its extras, in the one spelling that PyPI gives it: `Notes_MCP` is `notes-mcp`.
const plainName = (name: string) =>
  name
    .replace(/\[.*$/, '')
    .toLowerCase()
    .replace(/[-_.]+/g, '-');

// Plugins that are programs: npm and PyPI packages that run on an assistant's computer.
@Injectable()
export class ProgramsService {
  // Tests give their own.
  fetchImpl: typeof fetch = guardedFetch(false, 20_000);

  constructor(@Inject(ComputersService) private readonly computers: ComputersService) {}

  // The program that a pasted text names, at an exact version that exists. Runs nothing.
  async read(text: string): Promise<ProgramRead> {
    const found = programOf(text);
    if ('error' in found) throw new BadRequestException({ message: found.error });
    const { env, version, ...rest } = found;
    const program = { ...rest, version: await this.version(rest, version) };
    return {
      program,
      page: programPage(program),
      variables: Object.entries(env).map(([name, value]) => ({ name, value })),
    };
  }

  // The version that a version or a tag stands for (none: the newest).
  async version({ runner, package: name }: Pick<PluginProgram, 'runner' | 'package'>, said = ''): Promise<string> {
    const asked = said === 'latest' ? '' : said;
    const exact = /^\d+(\.\d+)+([-+.a-z0-9!]*)$/i.test(asked);
    if (asked && !exact && (runner === 'uvx' || !/^[a-z][a-z0-9._-]*$/i.test(asked)))
      throw new BadRequestException('plugins.oneVersion', { name });
    const where = runner === 'npx' ? 'npm' : 'PyPI';
    const url =
      runner === 'npx'
        ? `https://registry.npmjs.org/${name.replace('/', '%2f')}/${encodeURIComponent(asked || 'latest')}`
        : `https://pypi.org/pypi/${plainName(name)}/${exact ? `${encodeURIComponent(asked)}/` : ''}json`;
    const answer = await this.fetchImpl(url, { headers: { accept: 'application/json' } }).catch(() => null);
    if (answer?.status === 404 || answer?.status === 405)
      throw asked
        ? new BadRequestException('plugins.noPackageVersion', { where, name, version: asked })
        : new BadRequestException('plugins.noPackage', { where, name });
    const data = answer?.ok ? ((await answer.json().catch(() => null)) as Record<string, unknown> | null) : null;
    const version = runner === 'npx' ? data?.version : (data?.info as { version?: unknown } | undefined)?.version;
    if (typeof version !== 'string' || !/^\d[A-Za-z0-9.+!-]{0,59}$/.test(version))
      throw new BadRequestException('plugins.registryUnread', { where });
    return version;
  }

  // A connection to the program, started on the assistant's computer with its variables. `name`: what a problem calls it.
  // Closing the connection ends the program.
  connect(
    assistantId: string,
    program: PluginProgram,
    env: Record<string, string>,
    name: string,
    options: { signal?: AbortSignal; held?: Held } = {},
  ): Promise<Client> {
    const { version, package: of, ...rest } = program;
    const signal = options.signal ?? new AbortController().signal;
    return connectProgram(
      () => this.computers.program(assistantId, { ...rest, package: `${of}@${version}`, env }, signal, () => {}),
      name,
      { ...options, secrets: secretsIn(env, program.args) },
    );
  }

  // Its name and tools, read once.
  async tools(assistantId: string, program: PluginProgram, env: Record<string, string>) {
    const client = await this.connect(assistantId, program, env, program.package);
    try {
      return await readTools(client, program.package);
    } finally {
      await client.close().catch(() => {});
    }
  }
}

const SECRET = /key|token|secret|pass|pwd|auth|credential/i;

// What is kept out of what a program's tools give the model and of problems. Its variables: a program does not say which
// are secret, so all but short words (`true`) and a plain e-mail address. Its arguments: only those that are named as a
// secret (`--api-key abc`, `--token=abc`, `Authorization: Bearer abc`), as a tool's answers may need the others (a folder).
export function secretsIn(env: Record<string, string>, args: string[] = []): string[] {
  const named = args.flatMap((each, n) => {
    const [, name = '', value = ''] = /^([\w-]+)(?:=|:\s*)(.+)$/s.exec(each) ?? [];
    if (SECRET.test(name)) return [value, ...value.split(/\s+/).slice(1)];
    const flag = args[n - 1] ?? '';
    return /^--?[\w-]+$/.test(flag) && SECRET.test(flag) && !each.startsWith('-') ? [each] : [];
  });
  return [...Object.values(env), ...named].filter(
    (value) => value.length >= 8 && !/^[^\s@:/]+@[^\s@:/]+\.[^\s@:/]+$/.test(value),
  );
}
