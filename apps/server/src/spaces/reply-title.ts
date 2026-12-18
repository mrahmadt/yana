import { speakable } from '@app/contracts';

const generic =
  /^(?:overview|summary|introduction|answer|yes|no|ok|okay|continue|go on|tell me more|sure|of course)[.!?:]*$/i;

function firstSentence(value: string) {
  return speakable(value.slice(0, 500))
    .replace(/^(?:sure|of course|certainly|absolutely)[!.,:]?\s+/i, '')
    .replace(/^here(?:'s|’s| is| are) [^\n:]+:\s*/i, '')
    .split(/\n|(?<=[.!?؟。])\s/u)
    .find((line) => line && !generic.test(line));
}

// Use words already in the exchange. Headings inside an example aren't headings of the answer.
export function replyTitle(text: string, question = ''): string {
  const prose = text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, '');
  const heading = prose
    .match(/^ {0,3}#{1,6}[ \t]+.+$/gm)
    ?.map((line) => speakable(line.slice(0, 500)))
    .find((line) => line && !generic.test(line));
  const words = heading || firstSentence(question) || firstSentence(prose) || speakable(text.slice(0, 500)) || text;
  const chars = [...words.trim()];
  return chars.length <= 80 ? words.trim() : `${chars.slice(0, 79).join('').trimEnd()}…`;
}
