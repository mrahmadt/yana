import type { Usage } from './ai';
import { isRecord } from './errors';

// A model's token prices, in US dollars per million tokens, as a catalog gives them. A cache write priced by how long
// the cache lasts holds one price for each duration ("5m", "1h").
export type CacheWrite = number | Readonly<Record<string, number>>;
export type Rates = { input: number; output?: number; cacheRead?: number; cacheWrite?: CacheWrite };

// `when` is the catalog's own condition, read when a call is priced. Overrides replace some rates (a long input), and
// multipliers scale the whole price (peak hours).
export type PriceRow = {
  rates: Rates;
  // A token of a picture that the model makes, where the catalog prices one.
  picture?: number;
  // A token of a picture that the model is given, the same way.
  pictureInput?: number;
  // A token of a video that the model makes, the same way.
  video?: number;
  overrides: { when: unknown; rates: Partial<Rates> }[];
  multipliers: { when: unknown; factor: number }[];
};

export type PriceInput = {
  provider: string;
  model: string;
  // When the call was made: a price that changes with the hour uses this time.
  at: Date;
  // An embedding reports only input.
  embedding: boolean;
  // A picture was made: its output counts at the price of a picture's tokens.
  picture?: boolean;
  // A video was made: its output counts at the price of a video's tokens.
  video?: boolean;
  // How much of its input was pictures, which has its own price; null when that is not known.
  pictureInput?: number | null;
  usage: Usage | null;
};

// `usd` is a decimal number as text, so that sums of many small amounts stay exact.
export type PriceResult =
  | { status: 'priced'; usd: string }
  | { status: 'no-price' | 'missing-counts' | 'no-catalog'; usd: null };

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const price = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

function cacheWrite(value: unknown): CacheWrite | undefined {
  const single = price(value);
  if (single !== undefined) return single;
  if (!isRecord(value)) return undefined;
  const durations = Object.entries(value).filter((entry): entry is [string, number] => price(entry[1]) !== undefined);
  return durations.length > 0 ? Object.fromEntries(durations) : undefined;
}

function defined<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<T>;
}

// models.dev v2: `cost.text.input` and `cost.text.output` per million tokens, with cache prices, overrides and
// multipliers. A price in another unit (characters, minutes) is not a token price.
export function modelsDevPrice(cost: unknown): PriceRow | undefined {
  const text = record(record(cost).text);
  const input = record(text.input);
  const output = record(text.output);
  const tokens = (side: Record<string, unknown>) => side.unit === undefined || side.unit === 'token';
  const inputPrice = tokens(input) ? price(input.price) : undefined;
  if (inputPrice === undefined) return undefined;
  const rates: Rates = {
    input: inputPrice,
    ...defined({
      output: tokens(output) ? price(output.price) : undefined,
      cacheRead: price(record(input.cache).read),
      cacheWrite: cacheWrite(record(input.cache).write),
    }),
  };
  const overrides: PriceRow['overrides'] = [];
  for (const each of Array.isArray(input.overrides) ? input.overrides : []) {
    const item = record(each);
    overrides.push({
      when: item.when,
      rates: defined({
        input: price(item.price),
        cacheRead: price(record(item.cache).read),
        cacheWrite: cacheWrite(record(item.cache).write),
      }),
    });
  }
  for (const each of tokens(output) && Array.isArray(output.overrides) ? output.overrides : []) {
    const item = record(each);
    overrides.push({ when: item.when, rates: defined({ output: price(item.price) }) });
  }
  const multipliers: PriceRow['multipliers'] = [];
  for (const each of Array.isArray(record(cost).multipliers) ? (record(cost).multipliers as unknown[]) : []) {
    const item = record(each);
    const factor = typeof item.factor === 'number' ? item.factor : record(item.factor).text;
    if (typeof factor === 'number' && Number.isFinite(factor) && factor >= 0)
      multipliers.push({ when: item.when, factor });
  }
  const image = record(record(cost).image);
  const flat = (side: Record<string, unknown>) => (tokens(side) && !side.overrides ? price(side.price) : undefined);
  const media = defined({
    picture: flat(record(image.output)),
    pictureInput: flat(record(image.input)),
    video: flat(record(record(record(cost).video).output)),
  });
  return { rates, overrides: byThreshold(overrides), multipliers, ...media };
}

// Overrides for a long input, smallest threshold first, so that the highest band that applies wins whatever the
// file's order.
function byThreshold(overrides: PriceRow['overrides']): PriceRow['overrides'] {
  const threshold = (when: unknown) => {
    const context = record(record(when).context);
    const value = context.gt ?? context.gte;
    return typeof value === 'number' ? value : 0;
  };
  return [...overrides].sort((a, b) => threshold(a.when) - threshold(b.when));
}

// LiteLLM: prices per token, `_above_<N>k_tokens` for a long input, and a cache write that lasts the provider's
// default time unless `_above_1hr` names a longer one. A row with off-peak, scheduled or tiered prices depends on a
// rule Yana does not read: it is not priced, so never at the wrong rate.
export function litellmPrice(row: Record<string, unknown>): PriceRow | undefined {
  const perMillion = (value: unknown) => {
    const each = price(value);
    return each === undefined ? undefined : Number((each * 1_000_000).toPrecision(12));
  };
  const input = perMillion(row.input_cost_per_token);
  if (input === undefined) return undefined;
  // The base write lasts the provider's default time; with longer ones beside it, the duration must be known.
  const write = (suffix: string): CacheWrite | undefined => {
    const base = perMillion(row[`cache_creation_input_token_cost${suffix}`]);
    const longer = Object.fromEntries(
      (['1hr', '12hr'] as const).flatMap((hours) => {
        const value = perMillion(row[`cache_creation_input_token_cost_above_${hours}${suffix}`]);
        return value === undefined ? [] : [[hours.replace('hr', 'h'), value]];
      }),
    );
    if (base === undefined) return Object.keys(longer).length > 0 ? longer : undefined;
    return Object.keys(longer).length > 0 ? { default: base, ...longer } : base;
  };
  const ofBand = (suffix: string) =>
    defined({
      input: perMillion(row[`input_cost_per_token${suffix}`]),
      output: perMillion(row[`output_cost_per_token${suffix}`]),
      cacheRead: perMillion(row[`cache_read_input_token_cost${suffix}`]),
      cacheWrite: write(suffix),
    });
  const rates: Rates = { input, ...ofBand('') };
  const bands = new Set<number>();
  for (const key of Object.keys(row)) {
    const match = /_above_(\d+)k_tokens$/.exec(key);
    if (match) bands.add(Number(match[1]));
  }
  const overrides = [...bands]
    .sort((a, b) => a - b)
    .map((thousands) => ({
      when: { context: { gt: thousands * 1000 } },
      rates: ofBand(`_above_${thousands}k_tokens`),
    }));
  // Prices that change with the hour, the date or the amount used follow rules that Yana does not read.
  const unread = ['off_peak_pricing', 'scheduled_pricing', 'tiered_pricing'].some((key) => row[key] !== undefined);
  const multipliers = unread ? [{ when: { unread: { equals: true } }, factor: 1 }] : [];
  const pictures = defined({
    picture: perMillion(row.output_cost_per_image_token),
    pictureInput: perMillion(row.input_cost_per_image_token),
  });
  return { rates, overrides, multipliers, ...pictures };
}

type Facts = { context: number; at: Date };
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// What Yana knows of its own requests: no batch, the standard tier, the global region. Anything else is unknown.
function factOf(name: string, facts: Facts): unknown {
  switch (name) {
    case 'context':
      return facts.context;
    case 'utc_days':
      return DAYS[facts.at.getUTCDay()];
    case 'utc_hours':
      return facts.at.toISOString().slice(11, 16);
    case 'date':
      return facts.at.toISOString().slice(0, 10);
    case 'batch':
      return false;
    case 'service_tier':
      return 'default';
    case 'region':
      return 'global';
    default:
      return undefined;
  }
}

type Truth = boolean | null;

const all = (values: Truth[]): Truth => (values.includes(false) ? false : values.includes(null) ? null : true);
const any = (values: Truth[]): Truth => (values.includes(true) ? true : values.includes(null) ? null : false);

function compare(fact: unknown, operator: string, expected: unknown): Truth {
  if (fact === undefined) return null;
  switch (operator) {
    case 'equals':
      return fact === expected;
    case 'in':
      return Array.isArray(expected) ? expected.includes(fact) : null;
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof fact !== typeof expected || (typeof fact !== 'number' && typeof fact !== 'string')) return null;
      const a = fact as number | string;
      const b = expected as number | string;
      return operator === 'gt' ? a > b : operator === 'gte' ? a >= b : operator === 'lt' ? a < b : a <= b;
    }
    default:
      return null;
  }
}

// A catalog condition, true, false or null when Yana cannot tell.
export function holds(when: unknown, facts: Facts): Truth {
  if (!isRecord(when)) return null;
  return all(
    Object.entries(when).map(([key, value]): Truth => {
      if (key === 'all') return Array.isArray(value) ? all(value.map((each) => holds(each, facts))) : null;
      if (key === 'any') return Array.isArray(value) ? any(value.map((each) => holds(each, facts))) : null;
      if (key === 'not') {
        const inner = holds(value, facts);
        return inner === null ? null : !inner;
      }
      if (!isRecord(value)) return null;
      const fact = factOf(key, facts);
      return all(Object.entries(value).map(([operator, expected]) => compare(fact, operator, expected)));
    }),
  );
}

// The rate of a cache write: one price, or Anthropic's five-minute default, which is what Yana asks Anthropic for.
// A price that depends on how long the cache lasts, with no way to tell, gives none.
function writeRate(write: CacheWrite | undefined, provider: string): number | undefined {
  if (write === undefined || typeof write === 'number') return write;
  if (provider === 'anthropic') return write['5m'] ?? write.default;
  return undefined;
}

const NO_PRICE = { status: 'no-price', usd: null } as const;
const MISSING = { status: 'missing-counts', usd: null } as const;

function dollars(perMillion: number): string {
  const text = (perMillion / 1_000_000).toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
  return text === '-0' ? '0' : text;
}

// What a call cost at the catalog's prices: each part of its input at its own rate (cache reads and writes are inside
// input), and output (reasoning is inside output).
export function priceUsage(
  catalog: { priceOf(provider: string, model: string): PriceRow | undefined } | null,
  call: PriceInput,
): PriceResult {
  if (!catalog) return { status: 'no-catalog', usd: null };
  const row = catalog.priceOf(call.provider, call.model);
  if (!row) return NO_PRICE;
  // Only OpenAI's output is all picture. Elsewhere it holds words too, at another price, and the count does not say how
  // many: it is not priced, so never at the wrong rate.
  if (call.picture && (call.provider !== 'openai' || row.picture === undefined)) return NO_PRICE;
  if (call.video && row.video === undefined) return NO_PRICE;
  const given = call.pictureInput === undefined ? 0 : call.pictureInput;
  if (given === null || (given > 0 && row.pictureInput === undefined)) return NO_PRICE;
  const { usage } = call;
  const input = usage?.input ?? null;
  const output = usage?.output ?? null;
  if (input === null || (!call.embedding && output === null)) return MISSING;
  const reads = usage?.cacheRead ?? 0;
  const writes = usage?.cacheWrite ?? 0;
  const count = (value: number | null | undefined) => value == null || (Number.isSafeInteger(value) && value >= 0);
  if (![input, output, reads, writes, usage?.reasoning].every(count)) return MISSING;
  if (reads + writes + given > input || (usage?.reasoning ?? 0) > (output ?? 0)) return MISSING;
  const facts = { context: input, at: call.at };
  const rates: Rates = {
    ...row.rates,
    ...(call.picture && { output: row.picture }),
    ...(call.video && { output: row.video }),
  };
  for (const override of row.overrides) {
    const applies = holds(override.when, facts);
    if (applies === null) return NO_PRICE;
    if (applies) Object.assign(rates, override.rates);
  }
  let factor = 1;
  for (const multiplier of row.multipliers) {
    const applies = holds(multiplier.when, facts);
    if (applies === null) return NO_PRICE;
    if (applies) factor *= multiplier.factor;
  }
  let total = (input - reads - writes - given) * rates.input + given * (row.pictureInput ?? 0);
  if (reads > 0) {
    if (rates.cacheRead === undefined) return NO_PRICE;
    total += reads * rates.cacheRead;
  }
  if (writes > 0) {
    const rate = writeRate(rates.cacheWrite, call.provider);
    if (rate === undefined) return NO_PRICE;
    total += writes * rate;
  }
  if (output !== null && output > 0) {
    if (rates.output === undefined) return NO_PRICE;
    total += output * rates.output;
  }
  return { status: 'priced', usd: dollars(total * factor) };
}
