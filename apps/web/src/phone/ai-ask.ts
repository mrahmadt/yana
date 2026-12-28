// The question whether a person's messages may go to the outside AI companies that this server uses, asked in the phone
// app only (ai-permission.tsx). Apart from it, so that api.ts can ask too.
let ask: (() => Promise<boolean>) | null = null;

// null: nothing to ask, so what is sent goes at once.
export const setAiAsk = (next: typeof ask) => {
  ask = next;
};

// Whether there is something to ask, for what Yana looks up by itself: that waits, without a question.
export const aiAsks = () => ask !== null;

// Before anything of the person goes to an AI. null: it may go; else whether the person allowed it.
export const askAi = () => ask?.() ?? null;
