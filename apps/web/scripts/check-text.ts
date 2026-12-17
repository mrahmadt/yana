// Finds interface text written in a screen where `i18next-cli lint` does not look: inside a condition or a template
// in JSX (`{ok ? 'Done' : 'Failed'}`, `{busy && 'Saving…'}`, `{`${n} items`}`), in JSX children and in the props that
// hold text. Every interface text comes from `t()` or `Trans` (docs/design/clarity.md, "Interface text").
//
//   node scripts/check-text.ts                    fails on text that `text-baseline.json` does not list
//   node scripts/check-text.ts --update-baseline  writes the texts found today into `text-baseline.json`
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const ROOT = join(import.meta.dirname, '..');
const SOURCE = join(ROOT, 'src');
const BASELINE = join(ROOT, 'text-baseline.json');

// The props that hold text a person reads or hears. Others (`className`, `href`, `type`…) are technical.
const TEXT_PROPS = new Set([
  'aria-label',
  'aria-description',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'alt',
  'title',
  'placeholder',
  'label',
  'hint',
  'intro',
  'body',
  'confirmLabel',
  'defaultLabel',
  'groupName',
  'text',
  'description',
  'caption',
  'summary',
]);

// Names, which are not translated (docs/design/clarity.md, "Interface text").
const NAMES = new Set(['Yana']);
// Elements whose content is code, which is not translated.
const CODE = new Set(['pre', 'code', 'kbd']);

// A word of two letters or more, in any script: what makes a string interface text rather than a code or a symbol.
const WORDS = /\p{L}{2,}/u;

export type Finding = { file: string; line: number; text: string };

function textOf(node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression): string {
  if (!ts.isTemplateExpression(node)) return node.text;
  return node.head.text + node.templateSpans.map((span) => `{…}${span.literal.text}`).join('');
}

// The string literals that an expression in JSX shows as they are: its branches, not the arguments of calls.
function shown(node: ts.Expression, found: ts.Node[]): void {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) {
    shown(node.expression, found);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    shown(node.whenTrue, found);
    shown(node.whenFalse, found);
    return;
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (
      op === ts.SyntaxKind.AmpersandAmpersandToken ||
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken ||
      op === ts.SyntaxKind.PlusToken
    ) {
      if (op === ts.SyntaxKind.PlusToken) shown(node.left, found);
      shown(node.right, found);
    }
    return;
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node))
    found.push(node);
}

export function findText(fileName: string, source: string): Finding[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const findings: Finding[] = [];
  const report = (node: ts.Node, text: string) => {
    const trimmed = text.replace(/\s+/g, ' ').trim();
    if (!WORDS.test(trimmed.replace(/\{…\}/g, '')) || NAMES.has(trimmed)) return;
    for (let up: ts.Node | undefined = node.parent; up; up = up.parent)
      if (ts.isJsxElement(up) && CODE.has(up.openingElement.tagName.getText(file))) return;
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    findings.push({ file: fileName, line, text: trimmed });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) report(node, node.text);
    else if (ts.isJsxExpression(node) && node.expression) {
      const parent = node.parent;
      const attribute = ts.isJsxAttribute(parent) ? parent.name.getText(file) : null;
      if (attribute === null || TEXT_PROPS.has(attribute)) {
        const found: ts.Node[] = [];
        shown(node.expression, found);
        for (const literal of found)
          report(
            literal,
            textOf(literal as ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression),
          );
      }
    } else if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)) {
      if (TEXT_PROPS.has(node.name.getText(file))) report(node.initializer, node.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return findings;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx') ? [path] : [];
  });
}

const key = (finding: Pick<Finding, 'file' | 'text'>) => `${finding.file}\u0000${finding.text}`;

function main(): void {
  const findings = sourceFiles(SOURCE).flatMap((path) =>
    findText(relative(ROOT, path).split('\\').join('/'), readFileSync(path, 'utf8')),
  );
  if (process.argv.includes('--update-baseline')) {
    const listed = [...new Map(findings.map((f) => [key(f), { file: f.file, text: f.text }])).values()];
    writeFileSync(BASELINE, `${JSON.stringify(listed, null, 2)}\n`);
    console.log(`Wrote ${listed.length} texts to text-baseline.json.`);
    return;
  }
  let allowed = new Set<string>();
  try {
    allowed = new Set((JSON.parse(readFileSync(BASELINE, 'utf8')) as Finding[]).map(key));
  } catch {}
  const fresh = findings.filter((finding) => !allowed.has(key(finding)));
  for (const finding of fresh) console.error(`${finding.file}:${finding.line}  text outside t(): "${finding.text}"`);
  if (fresh.length > 0) {
    console.error(
      `\n${fresh.length} interface text(s) written in a screen. Put them in src/locales/en.json and use t().`,
    );
    process.exit(1);
  }
  const stale = allowed.size - new Set(findings.map(key)).size;
  console.log(
    `No new interface text in screens.${stale > 0 ? ` ${stale} baseline entries are gone: run --update-baseline.` : ''}`,
  );
}

if (import.meta.main) main();
