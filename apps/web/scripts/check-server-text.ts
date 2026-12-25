// Finds a sentence for people that the server writes without a key: in an error, in a schema's message, or as the
// `message` of an answer. Such a text belongs in packages/text, in every language (docs/translating.md, "Texts that the
// server writes"). Words that no screen shows are marked with `untranslated('…')`.
//
//   node scripts/check-server-text.ts   fails on any such text
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const ROOT = join(import.meta.dirname, '../../..');
const SOURCES = ['apps/server/src', 'packages/ai/src', 'packages/contracts/src', 'packages/search/src'];

// What providers, search engines, plugins, computers and videos say stays English unless many people meet it, on purpose:
// these files may hold a sentence without a key ("What stays in English" in docs/translating.md).
const ENGLISH_ALLOWED = [
  'packages/ai/src/',
  'packages/search/src/',
  'apps/server/src/ai/ai.service.ts',
  'apps/server/src/ai/errors.ts',
  'apps/server/src/computers/client.ts',
  'apps/server/src/computers/computers.service.ts',
  'apps/server/src/plugins/github.ts',
  'apps/server/src/plugins/mcp.ts',
  'apps/server/src/plugins/program.ts',
  'apps/server/src/plugins/sign-in.ts',
  'apps/server/src/videos/jobs.ts',
];
// What the person who runs the server reads in a terminal, always in English: the settings of the environment, and
// `./install.sh restore`.
const TERMINAL = new Set(['apps/server/src/config.ts', 'apps/server/src/backups/restore.ts']);

// The errors whose words reach a person. A plain `Error` is for the log.
const ERRORS = /^(?!Error$|TypeError$|RangeError$)[A-Z]\w*(Exception|Error|Problem)$/;
// The checks of a schema that take a message.
const CHECKS = new Set(['min', 'max', 'length', 'regex', 'refine', 'email', 'url', 'int']);
// A sentence rather than a code: two words, in any script. A value counts as a word.
const SENTENCE = /\p{L}[\p{L}’'…,.]*\s+\S*\p{L}/u;

export type Finding = { file: string; line: number; text: string };

export function findServerText(fileName: string, source: string): Finding[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const findings: Finding[] = [];
  const report = (node: ts.Node, text: string) =>
    findings.push({ file: fileName, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, text });

  // The sentences that a value can be: its branches, and a constant of the same file, but not the arguments of calls.
  const constants = new Map<string, ts.Expression>();
  const sentences = (node: ts.Expression, seen = new Set<string>()): void => {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) sentences(node.expression, seen);
    else if (ts.isConditionalExpression(node)) {
      sentences(node.whenTrue, seen);
      sentences(node.whenFalse, seen);
    } else if (ts.isBinaryExpression(node)) {
      sentences(node.left, seen);
      sentences(node.right, seen);
    } else if (ts.isIdentifier(node)) {
      const value = constants.get(node.text);
      if (value && !seen.has(node.text)) sentences(value, new Set([...seen, node.text]));
    } else if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const text = ts.isStringLiteralLike(node)
        ? node.text
        : node.head.text + node.templateSpans.map((span) => `{…}${span.literal.text}`).join('');
      if (SENTENCE.test(text.replaceAll('{…}', 'x'))) report(node, text);
    }
  };

  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
      constants.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  };
  collect(file);

  const fromNest = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier.getText(file) === "'@nestjs/common'") {
      const names = node.importClause?.namedBindings;
      if (names && ts.isNamedImports(names))
        for (const { name } of names.elements)
          if (name.text.endsWith('Exception') && name.text !== 'HttpException') fromNest.add(name.text);
    } else if (ts.isNewExpression(node) && ERRORS.test(node.expression.getText(file))) {
      const name = node.expression.getText(file);
      if (fromNest.has(name) && node.arguments?.length)
        report(node, `${name} of @nestjs/common (use the one in errors.ts)`);
      for (const argument of node.arguments ?? []) sentences(argument);
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      CHECKS.has(node.expression.name.text)
    ) {
      const last = node.arguments.at(-1);
      if (last) sentences(last);
    } else if (ts.isPropertyAssignment(node) && node.name.getText(file) === 'message') sentences(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return findings;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

function main(): void {
  const found = SOURCES.flatMap((dir) => sourceFiles(join(ROOT, dir))).flatMap((path) =>
    findServerText(relative(ROOT, path).split('\\').join('/'), readFileSync(path, 'utf8')),
  );
  const problems = found.filter(
    ({ file }) => !ENGLISH_ALLOWED.some((path) => file.startsWith(path)) && !TERMINAL.has(file),
  );
  for (const { file, line, text } of problems) console.error(`${file}:${line}  no key in packages/text: "${text}"`);
  if (problems.length > 0) {
    console.error(`\nPut these texts in packages/text/src/locales and use their keys. See docs/translating.md.`);
    process.exit(1);
  }
  console.log('The errors of the API have keys.');
}

if (import.meta.main) main();
