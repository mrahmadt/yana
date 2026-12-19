// A last line of defence behind the instructions that tell the model never to save secrets: text that plainly carries a
// password, PIN, code or key is refused before it reaches memory. Ported from the archive
// (`apps/api/src/memory/secret-like.ts`), with "PIN 1234" added: a value straight after its label. It is deliberately narrow, a named credential followed by its value or a
// well-known token shape, so that "I keep forgetting my password" is still an ordinary fact.

const LABEL = [
  'pass ?words?',
  'passcodes?',
  'passphrases?',
  'pin(?: ?(?:code|number))?',
  '(?:api|secret|private|access|recovery|licen[cs]e)[ _-]?keys?',
  '(?:access|auth|bearer|api|refresh)[ _-]?tokens?',
  'cvv2?',
  'cvc2?',
  '(?:security|door|gate|access|alarm|unlock|verification|login|one[- ]time)[ _-]?codes?',
  '(?:seed|recovery)[ _-]?phrases?',
  'كلم[ةه] (?:ال)?(?:سر|مرور)',
  '(?:ال)?رقم (?:ال)?سري',
  'رمز (?:ال)?(?:دخول|أمان|امان|تحقق|باب|قفل)',
  'الرمز السري',
].join('|');

// The label, at most a short "for/of/on …" qualifier, a separator, then the value.
const LABELLED = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${LABEL})(?![\\p{L}\\p{N}])\\s*(?:(?:for|of|to|on|في|ل|على)\\s*[^:=\\n]{1,40}?)?\\s*(?:\\bis\\b|\\bwas\\b|=|:|：|هو|هي)\\s*["'“‘«]?([^\\s"'”’»,;]{4,})`,
  'giu',
);

// The label and its value straight after it, as in "PIN 1234".
const BARE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${LABEL})\\s+["'“‘«]?([^\\s"'”’»,;]{4,})`, 'giu');

// A value is a secret when it is not an ordinary word: it has a digit or a symbol, or mixes cases inside a long token.
function valueLooksSecret(value: string): boolean {
  const trimmed = value.replace(/[.!?]+$/, '');
  if (trimmed.length < 4) return false;
  return (
    /\p{N}/u.test(trimmed) ||
    /[!@#$%^&*_+=~|\\/<>-]/.test(trimmed) ||
    (trimmed.length >= 10 && /\p{Ll}/u.test(trimmed) && /\p{Lu}/u.test(trimmed.slice(1)))
  );
}

// Token shapes that are secrets wherever they appear.
const TOKEN_SHAPES = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  // A routine's webhook key.
  /\byrk_[A-Za-z0-9_-]{20,}/,
  // Webhook signing secrets: Yana's for GitHub, and a Standard Webhooks sender's.
  /\bygh_[A-Za-z0-9_-]{20,}/,
  /\bwhsec_[A-Za-z0-9+/=]{20,}/,
];

export function looksLikeSecret(text: string): boolean {
  if (TOKEN_SHAPES.some((shape) => shape.test(text))) return true;
  for (const match of [...text.matchAll(LABELLED), ...text.matchAll(BARE)]) {
    if (match[1] && valueLooksSecret(match[1])) return true;
  }
  return false;
}

// What the model is told when a save is refused for this reason.
export const SECRET_REFUSED =
  'secrets such as passwords, PINs, codes and keys are never saved to memory, so nothing was saved. Tell the person that it was not saved, and do not repeat the secret';
