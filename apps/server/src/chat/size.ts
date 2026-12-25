// How Yana counts what a model call sends, and how much of a model's window a chat may use. Every count is in tokens
// as the provider counts them, estimated: UTF-8 bytes ÷ 4, times the chat's own multiplier (see `multiplierOf`).

// Measured on 16 December 2026, full first requests: Anthropic counts up to 1.69 times bytes ÷ 4, OpenAI as little as
// 0.68. Before a chat has a provider's count, the estimate is taken this many times.
export const UNCALIBRATED = 2;
// Taken instead when no count is known and the careful one leaves no room: the provider then says whether it fits, and
// the calls after the first go by its count, also when it is higher. Refused here, a small model would never be asked,
// and no count would ever come.
export const HOPEFUL = 1;
// A chat's own multiplier, from its newest reply on the same model, stays within these.
const LOWEST = 0.6;
const HIGHEST = 3;
// What each message adds beyond its text.
export const PER_MESSAGE = 4;
// What one model call may write: a quarter of the window, at most this, and at most the model's own output limit; less
// when that limit is not known.
const MAX_OUTPUT = 16_384;
const UNKNOWN_OUTPUT = 8192;
// How often an answer that is cut there goes on by itself, and what the person reads when it is still cut then.
export const GO_ON = 2;
export const TOO_LONG = 'This answer was too long, so it stopped early. Ask for it in smaller parts.';
const MARGIN = 64;
// A summary takes at most this share of the room, and the history since it is summarized past half of the rest.
const SUMMARY_SHARE = 0.25;
const MAX_THRESHOLD = 100_000;
const MAX_KEEP = 40_000;

// Bytes ÷ 4, before any multiplier: what the usage rows keep as the estimate.
export const rawTokens = (text: string) => Math.ceil(Buffer.byteLength(text, 'utf8') / 4);
export const rawMessage = (text: string) => rawTokens(text) + PER_MESSAGE;

// The multiplier of a chat on a model: the provider's count of the newest reply's first call over Yana's estimate of
// it, or UNCALIBRATED when there is none.
export function multiplierOf(pair: { estimate: number | null; input: number | null } | undefined): number {
  if (!pair?.estimate || !pair.input) return UNCALIBRATED;
  return Math.min(HIGHEST, Math.max(LOWEST, pair.input / pair.estimate));
}

// What the page reads of a task may take together, in characters: half of what its first call leaves.
export const pagesOf = (room: number, estimate: number, multiplier: number) =>
  Math.max(400, Math.floor((room - estimate * multiplier) / 2 / multiplier) * 4);

// The multiplier that a task starts with, given what it must send.
export const startOf = (room: number, estimate: number, multiplier: number) =>
  multiplier === UNCALIBRATED && estimate * multiplier > room ? HOPEFUL : multiplier;

// How the later calls of a task, an ask or a routine's run, are fitted: by `multiplier` until the provider has counted
// the first call, then by that count when it is lower (any, after HOPEFUL). `more` is told how many characters the page reads gain or lose.
export function taskFit(
  task: { room: number; tools: string; estimate: number; multiplier: number },
  more: (characters: number) => void,
) {
  const by = (multiplier: number) => {
    const size = (text: string) => Math.ceil(rawTokens(text) * multiplier);
    return { room: task.room - size(task.tools), size };
  };
  return {
    ...by(task.multiplier),
    counted: (input: number) => {
      const real = multiplierOf({ estimate: task.estimate, input });
      if (real >= task.multiplier && task.multiplier !== HOPEFUL) return null;
      more(pagesOf(task.room, task.estimate, real) - pagesOf(task.room, task.estimate, task.multiplier));
      return by(real);
    },
  };
}

export function outputShare(window: number, maxOutput: number | null): number {
  return Math.max(256, Math.min(MAX_OUTPUT, Math.floor(window / 4), maxOutput ?? UNKNOWN_OUTPUT));
}

// What a model call may send: the window less what the reply may write.
export function roomOf(window: number, maxOutput: number | null): number {
  return Math.max(0, window - outputShare(window, maxOutput) - MARGIN);
}

// The smallest window whose room is at least `room`, for a request that must be cut to that room.
export function windowFor(room: number, maxOutput: number | null): number {
  let low = room;
  let high = room + MARGIN + MAX_OUTPUT + Math.ceil(room / 3) + 256;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (roomOf(middle, maxOutput) >= room) high = middle;
    else low = middle + 1;
  }
  return low;
}

export const summaryBudget = (room: number) => Math.floor(room * SUMMARY_SHARE);

// Past how many tokens the conversation since the newest summary is summarized, given what the instructions, the
// tools and the summary take; and how much of its newest part stays word for word.
export function thresholdOf(room: number, fixed: number): number {
  return Math.max(0, Math.min(MAX_THRESHOLD, Math.floor((room - fixed) / 2)));
}
export const keepOf = (threshold: number) => Math.min(MAX_KEEP, Math.floor((threshold * 2) / 5));

// A summary, a dated log oldest first, cut to its newest lines that fit `budget` (counted by `cost`).
export function newestLines(text: string, budget: number, cost: (text: string) => number): string {
  if (cost(text) <= budget) return text;
  const lines = text.split('\n');
  let from = lines.length;
  while (from > 0 && cost(lines.slice(from - 1).join('\n')) <= budget) from -= 1;
  return lines.slice(from).join('\n');
}
