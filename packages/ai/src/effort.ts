import { say } from '@app/text';
import { AiError, isRecord } from './errors';
import { type CallParams, withProviderOptions } from './middleware';
import { modelKey } from './model-key';

export const REASONING_EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORT_LEVELS)[number];

// The levels of a list that a provider or the catalog gives, in Yana's order. Undefined when it is not a list of names.
export function explicitLevels(value: unknown): ReasoningEffort[] | undefined {
  return Array.isArray(value) && value.every((level) => typeof level === 'string')
    ? REASONING_EFFORT_LEVELS.filter((level) => value.includes(level))
    : undefined;
}

// What the model lists of providers say about effort, read as the archive read them. `[]` means the provider says
// that the model has no effort setting; undefined means that it says nothing.
function openRouterEfforts(item: Record<string, unknown>): ReasoningEffort[] | undefined {
  const parameters = item.supported_parameters;
  if (
    item.reasoning === null ||
    (Array.isArray(parameters) && !parameters.some((field) => field === 'reasoning' || field === 'reasoning_effort'))
  ) {
    return [];
  }
  if (!isRecord(item.reasoning)) return undefined;
  const { supported_efforts: efforts, mandatory } = item.reasoning;
  // OpenRouter documents an omitted supported_efforts as no effort selector, and null as every level.
  if (efforts === undefined) return [];
  const levels = efforts === null ? [...REASONING_EFFORT_LEVELS] : (explicitLevels(efforts) ?? []);
  return levels.filter((level) => level !== 'none' || mandatory !== true);
}

export function listedEfforts(provider: string, item: Record<string, unknown>): ReasoningEffort[] | undefined {
  const capabilities = isRecord(item.capabilities) ? item.capabilities : {};
  if (capabilities.reasoning === false || item.supports_reasoning === false) return [];
  if (provider === 'openrouter') return openRouterEfforts(item);
  if (provider === 'deepseek' && isRecord(item.effort)) {
    const levels = explicitLevels(item.effort.supported_levels);
    // DeepSeek lists only the enabled levels; `none` switches its thinking off.
    return levels?.length ? ['none', ...levels.filter((level) => level !== 'none')] : levels;
  }
  if (provider === 'xai') return explicitLevels(capabilities.reasoning_effort);
  return explicitLevels(item.reasoning_effort_levels);
}

export function anthropicEfforts(item: Record<string, unknown>): ReasoningEffort[] | undefined {
  const effort = isRecord(item.capabilities) ? item.capabilities.effort : undefined;
  if (!isRecord(effort)) return undefined;
  if (effort.supported === false) return [];
  const enabled = REASONING_EFFORT_LEVELS.filter((level) => {
    const flag = effort[level];
    return isRecord(flag) && flag.supported === true;
  });
  return enabled.length > 0 ? enabled : undefined;
}

const UNSUPPORTED = say('providers.effortNotTaken');

// Claude models with adaptive thinking, which takes an effort (platform.claude.com/docs/en/build-with-claude/effort).
const ADAPTIVE_CLAUDE = /^claude-(?:opus|sonnet|haiku|fable)-(?:4\.[6-9]|[5-9])/;

// The levels that each SDK package can send.
const ANTHROPIC_LEVELS: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const GOOGLE_LEVELS: readonly ReasoningEffort[] = ['minimal', 'low', 'medium', 'high'];

// Whether Yana can send the level to the provider's API at all.
export function sendable(provider: string, level: ReasoningEffort): boolean {
  if (provider === 'anthropic') return ANTHROPIC_LEVELS.includes(level);
  if (provider === 'google') return GOOGLE_LEVELS.includes(level);
  return true;
}

export function withOpenAiEffort(params: CallParams, effort: ReasoningEffort | undefined): CallParams {
  // An explicit level is sent even for a model whose name the SDK does not know as a reasoning model.
  return effort === undefined
    ? params
    : withProviderOptions(params, 'openai', { reasoningEffort: effort, forceReasoning: true });
}

export function withAnthropicEffort(params: CallParams, modelId: string, effort: ReasoningEffort | undefined) {
  if (effort === undefined) return params;
  if (!ANTHROPIC_LEVELS.includes(effort)) throw new AiError('unsupported', UNSUPPORTED);
  return withProviderOptions(params, 'anthropic', {
    effort,
    ...(ADAPTIVE_CLAUDE.test(modelKey(modelId)) && { thinking: { type: 'adaptive' } }),
  });
}

// Claude models that tie their thinking to everything sent before it: the first ones with it, and every later one
// (platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks). They think unless told not to.
const BOUND_THINKING = /^claude-(?:(?:fable|mythos)-5\.[1-9]|(?:opus|sonnet|haiku)-5\.[5-9]|[a-z]+-[6-9])/;

// A reply sends only its newest pictures and what fits, so what came before a thought can change on purpose. Anthropic
// refuses such a request unless it is asked to leave out the thinking that no longer fits.
export function withAnthropicThinking(params: CallParams, modelId: string): CallParams {
  if (!BOUND_THINKING.test(modelKey(modelId))) return params;
  return withProviderOptions(params, 'anthropic', {
    thinking: { type: 'adaptive', blockBinding: { prefixMismatchBehavior: 'drop_block' } },
  });
}

export function withGoogleEffort(params: CallParams, effort: ReasoningEffort | undefined): CallParams {
  if (effort === undefined) return params;
  if (!GOOGLE_LEVELS.includes(effort)) throw new AiError('unsupported', UNSUPPORTED);
  return withProviderOptions(params, 'google', { thinkingConfig: { thinkingLevel: effort } });
}

// The body of a chat completion with the effort as each OpenAI-compatible provider takes it, and with caching asked
// for where a provider caches only when asked. DeepSeek refuses a
// request with tools unless every earlier turn's reasoning comes back, which a reply does not keep, so with tools, or
// with `none`, its thinking is turned off.
export function compatibleBody(
  provider: string,
  effort: ReasoningEffort | undefined,
  body: Record<string, unknown>,
): Record<string, unknown> {
  if (provider === 'deepseek' && (body.tools !== undefined || effort === 'none')) {
    return { ...body, thinking: { type: 'disabled' } };
  }
  if (provider === 'openrouter') {
    // OpenRouter passes a request for caching on to Anthropic, which caches only when asked (see withAnthropicCache).
    const claude = typeof body.model === 'string' && /^~?anthropic\//.test(body.model);
    return {
      ...body,
      ...(claude && { cache_control: { type: 'ephemeral' } }),
      ...(effort !== undefined && { reasoning: { effort } }),
    };
  }
  return effort === undefined ? body : { ...body, reasoning_effort: effort };
}
