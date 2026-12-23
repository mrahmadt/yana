import type { PluginProgram } from '@app/contracts';

// The program that a text from its page names: a command (`npx -y notes-mcp`, also after `… mcp add notes --`), or the
// settings of an app (`{"mcpServers": {"notes": {"command": "npx", …}}}`). `version`: as the text says it: a version, a tag
// as `latest`, or empty.
export type ProgramText = Omit<PluginProgram, 'version'> & { version: string; env: Record<string, string> };

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NPM = /^((?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*)(?:@([A-Za-z0-9.+^~*<>=| -]+))?$/i;
const PYPI = /^([a-z0-9][a-z0-9._-]*(?:\[[a-z0-9,._-]+\])?)(?:(?:==|@)([A-Za-z0-9.+!]+))?$/i;
// What a page writes where the person's own value goes.
const STANDS_FOR = /^(<.*>|\[.*\]|\$\{[^}]*\}|\$\w+|\.{3}|…|x{3,}|.*\byour\b.*|.*\byour[-_ ].*|.*[-_ ]here)$/i;

export function programOf(text: string): ProgramText | { error: string } {
  const found = fromSettings(text) ?? fromCommand(text);
  if ('error' in found) return found;
  const { tokens, env } = found;
  const at = tokens.findIndex((each) => /(^|[\\/])(npx|uvx)(\.cmd|\.exe)?$/i.test(each));
  if (at < 0)
    return {
      error:
        'Yana runs programs that start with npx or uvx. Paste the command or the settings that the program’s page gives for one of these.',
    };
  const runner = /uvx/i.test((tokens[at] ?? '').split(/[\\/]/).pop() ?? '') ? 'uvx' : 'npx';
  // Variables before the command, and those of an app's own command (`--env A=b`).
  for (const each of tokens.slice(0, at)) {
    const cut = each.replace(/^(--env|-e)=/, '');
    const name = cut.split('=')[0] ?? '';
    if (cut.includes('=') && NAME.test(name)) env[name] ??= cut.slice(name.length + 1);
  }
  let from: string | undefined;
  let first: string | undefined;
  const args: string[] = [];
  const rest = tokens.slice(at + 1);
  while (rest.length > 0 && first === undefined) {
    const each = rest.shift() ?? '';
    const [flag = '', value] = /^--\w[\w-]*=/.test(each)
      ? [each.split('=')[0], each.slice(each.indexOf('=') + 1)]
      : [each];
    if (runner === 'npx' ? flag === '-p' || flag === '--package' : flag === '--from')
      from = value ?? rest.shift() ?? '';
    else if (['-y', '--yes', '-q', '--quiet', '--'].includes(each)) continue;
    else if (each.startsWith('-')) return { error: `Yana cannot run ${runner} with ${flag}.` };
    else first = each;
  }
  args.push(...rest);
  const spec = from ?? first;
  if (!spec || !first) return { error: `Nothing follows ${runner}: name the package it runs.` };
  const parsed = (runner === 'npx' ? NPM : PYPI).exec(spec);
  if (!parsed?.[1])
    return {
      error: `Yana takes a package of ${runner === 'npx' ? 'npm' : 'PyPI'} by its name, not ${spec.slice(0, 200)}.`,
    };
  if (args.some((each) => /\$\{\w+|<[^<>]+>/.test(each) || (!each.startsWith('[') && STANDS_FOR.test(each))))
    return { error: 'An argument stands for a value of yours. Put the value in its place.' };
  return {
    runner,
    package: parsed[1],
    version: parsed[2] ?? '',
    ...(from !== undefined && { bin: first }),
    args,
    env: Object.fromEntries(
      Object.entries(env).map(([name, value]) => [name, STANDS_FOR.test(value.trim()) ? '' : value]),
    ),
  };
}

type Found = { tokens: string[]; env: Record<string, string> } | { error: string };
const record = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

// Null when the text is no JSON.
function fromSettings(text: string): Found | null {
  if (!/^\s*["{]/.test(text)) return null;
  let file: Record<string, unknown> | null = null;
  // A page may show only the inside of the settings: `"notes": { … }`.
  for (const each of [text, `{${text.trim().replace(/,$/, '')}}`])
    try {
      file ??= record(JSON.parse(each));
    } catch {}
  if (!file)
    return text.trim().startsWith('{') ? { error: 'These settings are not complete JSON. Copy all of them.' } : null;
  const servers =
    record(file.mcpServers) ??
    record(file.servers) ??
    record(record(file.mcp)?.servers) ??
    record(file.mcp) ??
    record(file.context_servers) ??
    file;
  const named: Record<string, unknown>[] =
    typeof servers.command === 'string'
      ? [servers]
      : Object.values(servers).flatMap((each) => {
          const one = record(each);
          return one ? [one] : [];
        });
  const programs = named.filter((each) => typeof each.command === 'string');
  if (programs.length > 1) return { error: 'These settings name several programs. Paste one of them at a time.' };
  const [one] = programs;
  if (!one)
    return {
      error: named.some((each) => typeof each.url === 'string')
        ? 'This is a server on the internet. Add it with Server by address.'
        : 'These settings name no program.',
    };
  const env = Object.fromEntries(
    Object.entries(record(one.env) ?? {}).flatMap(([name, value]) =>
      NAME.test(name) ? [[name, String(value ?? '')]] : [],
    ),
  );
  return { tokens: [String(one.command), ...(Array.isArray(one.args) ? one.args.map(String) : [])], env };
}

// A command's words, with quotes and lines that go on after `\` read as a shell does.
function fromCommand(text: string): Found {
  const tokens: string[] = [];
  let word: string | null = null;
  let quote = '';
  const line = text.replace(/^\s*[$>]\s+/, '').replace(/\\\r?\n/g, ' ');
  for (let n = 0; n < line.length; n++) {
    const each = line[n] ?? '';
    // `<your key>`, not a shell's `<`.
    const blank = quote ? undefined : /^<[^\s<>(][^<>\n]*>/.exec(line.slice(n))?.[0];
    if (blank) {
      word = (word ?? '') + blank;
      n += blank.length - 1;
    } else if (word === null && each === '#') {
      while (n + 1 < line.length && line[n + 1] !== '\n') n++;
    } else if (quote) {
      if (each === quote) quote = '';
      else word += each;
    } else if (each === '"' || each === "'") {
      quote = each;
      word ??= '';
    } else if (/\s/.test(each)) {
      if (word !== null) tokens.push(word);
      word = null;
      // One command only.
      if (each === '\n' && tokens.some((one) => /(^|\/)(npx|uvx)$/.test(one))) break;
    } else if (/[;&|<>`]/.test(each) || (each === '$' && line[n + 1] === '('))
      return { error: 'Paste one command, without what a shell adds to it (;, |, >, &).' };
    else word = (word ?? '') + each;
  }
  if (quote) return { error: 'A quote in this command is not closed.' };
  if (word !== null) tokens.push(word);
  return { tokens, env: {} };
}
