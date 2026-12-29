import { type LanguageModel, wrapLanguageModel } from 'ai';
import { type ToolOutcome, toolLine } from './tools';

type Skill = { id: string; name: string; instructions: string };
type Decision = { ready: Skill[] } | { result: ToolOutcome; supplied?: Skill[] };
type Result = { type: string; toolCallId: string; output: { type: string; value?: unknown } };
const failed = (error: string): ToolOutcome => ({
  output: { error },
  status: 'failed',
  ...toolLine('toolLines.requiredSkillsUnavailable'),
});
const unavailable = () => failed('This tool or its required instructions are no longer available. Go on without it.');
const same = (a: Skill, b: Skill) => a.id === b.id && a.name === b.name && a.instructions === b.instructions;

export const requiredOutput = (skills: Skill[]) => ({
  note: 'The tool did not run. Read these required instructions, then decide whether to make a new call.',
  skills: skills.map(({ name, instructions }) => ({ name, instructions })),
});

// One instance per model loop. Only a result issued here, still in the fitted input of the
// model that made the call, counts. A summary, an earlier reply and sibling calls do not.
export class RequiredSkills {
  private readonly supplied = new Map<string, Skill[]>();
  private readonly loads = new Map<string, string>();
  private readonly ready = new Map<string, Skill[]>();
  private seen: Skill[] = [];
  private pending: Skill[] = [];
  private pendingStep?: number;

  constructor(
    private readonly options: {
      load: (pluginId: string) => Promise<Skill[] | null>;
      room: () => number;
      used: (text: string) => void;
      hide: (text: string) => string;
      save: (name: string, work: () => Promise<Decision>) => Promise<Decision>;
    },
  ) {}

  explicit(callId: string, skillId: string) {
    this.loads.set(callId, skillId);
  }

  // Inside the durable wrapper: replaying a saved model response cannot establish new evidence.
  model(model: LanguageModel): LanguageModel {
    return wrapLanguageModel({
      model: model as never,
      middleware: {
        specificationVersion: 'v4',
        transformParams: async ({ params }) => {
          this.observe(
            params.prompt.flatMap((message) =>
              message.role === 'tool' ? message.content.filter((part) => part.type === 'tool-result') : [],
            ),
          );
          return params;
        },
      },
    });
  }

  observe(results: Result[]) {
    this.seen = [];
    this.pending = [];
    for (const { toolCallId, output } of results) {
      if (output.type !== 'json' || !output.value || typeof output.value !== 'object') continue;
      const value = output.value as { name?: unknown; instructions?: unknown; skills?: unknown };
      const id = this.loads.get(toolCallId);
      if (id && typeof value.name === 'string' && typeof value.instructions === 'string')
        this.seen.push({ id, name: value.name, instructions: value.instructions });
      const given = this.supplied.get(toolCallId);
      if (given && Array.isArray(value.skills)) {
        const received = value.skills;
        for (const [i, skill] of given.entries())
          if (received[i]?.name === skill.name && received[i]?.instructions === skill.instructions)
            this.seen.push(skill);
      }
    }
  }

  async before(
    pluginId: string,
    callId: string,
    available: () => Promise<boolean>,
    step = 0,
  ): Promise<ToolOutcome | null> {
    // Recovery may replay a model step without invoking the prompt observer.
    if (this.pendingStep !== step) {
      this.pending = [];
      this.pendingStep = step;
    }
    // Preserve the approval/execute branch across recovery. The execution itself checks
    // the saved evidence against live policy again, even after a long approval wait.
    const decision = await this.options.save(`skills:${callId}`, async () => {
      const required = await this.options.load(pluginId);
      if (!required || (required.length && !(await available()))) return { result: unavailable() };
      const missing = required.filter((skill) => !this.seen.some((each) => same(each, skill)));
      if (!missing.length) return { ready: required };
      const supplied = missing.filter((skill) => !this.pending.some((each) => same(each, skill)));
      if (!supplied.length)
        return {
          result: {
            output: {
              note: 'This call was withheld. Read the required instructions in the other tool result from this step and reconsider whether to make a new call.',
            },
            status: 'done',
            ...toolLine('toolLines.requiredSkillsWithheld'),
          },
        };
      const output = requiredOutput(supplied);
      if (Buffer.byteLength(JSON.stringify(output)) > this.options.room())
        return {
          result: failed(
            'There is not enough context room for the full required instructions. Tell the person this tool cannot run here.',
          ),
        };
      if (
        supplied.some(
          (skill) =>
            this.options.hide(skill.instructions) !== skill.instructions ||
            this.options.hide(skill.name) !== skill.name,
        )
      )
        return { result: failed('Required instructions could not be delivered in full. Go on without this tool.') };
      return { result: { output, status: 'done', ...toolLine('toolLines.requiredSkillsLoaded') }, supplied };
    });
    if ('ready' in decision) {
      this.ready.set(callId, decision.ready);
      return null;
    }
    if (decision.supplied) {
      this.supplied.set(callId, decision.supplied);
      this.pending.push(...decision.supplied);
      this.options.used(JSON.stringify(decision.result.output));
    }
    return decision.result;
  }

  async verify(pluginId: string, callId?: string): Promise<ToolOutcome | null> {
    const current = await this.options.load(pluginId);
    if (!current) return unavailable();
    const saved = (callId && this.ready.get(callId)) || [];
    if (current.length !== saved.length || current.some((skill) => !saved.some((each) => same(each, skill))))
      return failed(
        'The required instructions changed or delivery could not be verified. The tool did not run. Decide again whether to use it.',
      );
    return null;
  }
}
