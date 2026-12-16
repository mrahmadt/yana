import { DBOS } from '@dbos-inc/dbos-sdk';
import { durableCalls, durableTools } from '@dbos-inc/vercel-ai';
import { type LanguageModel, wrapLanguageModel } from 'ai';

// Replies run as DBOS workflows: each model call and each tool call is saved as a step as it ends, so that after a
// restart, or an update, a reply goes on from where it was and nothing that finished runs again. The version is
// pinned: a build that changes which steps a reply takes adds a `DBOS.patch` there.
export const REPLY_WORKFLOW_VERSION = 'yana-replies-1';

type Runner = (messageId: string, workflowId: string) => Promise<void>;
let runner: Runner | null = null;
let failed: Runner | null = null;

// Who runs a reply's workflow: the chat service, once it exists. A workflow that DBOS recovers at launch finds it set.
// `fail` ends the reply when its workflow cannot go on, as when a build changed its steps without a patch.
export function setReplyRunner(run: Runner, fail: Runner): void {
  runner = run;
  failed = fail;
}

// The workflow's input is ids only: what the reply needs is read from the database inside it.
export const replyWorkflow = DBOS.registerWorkflow(
  async (messageId: string, workflowId: string) => {
    try {
      if (!runner) throw new Error('Replies are not ready');
      await runner(messageId, workflowId);
    } catch (error) {
      await failed?.(messageId, workflowId).catch(() => {});
      throw error;
    }
  },
  { name: 'reply' },
);

// Whether an error is DBOS's own, as when a saved step no longer matches the code that replays it.
// DBOS names its own errors, except the one for a saved step of another name, which says to check the workflow.
export const isDurableError = (error: unknown) =>
  error instanceof Error && (error.name.startsWith('DBOS') || /workflow is deterministic/.test(error.message));

// A value worked out once in a reply's workflow and saved: a recovered workflow gets the saved one back.
export const savedOnce = <T>(name: string, work: () => Promise<T>): Promise<T> => DBOS.runStep(work, { name });

export const replyWorkflowId = (messageId: string, attempt: number) => `reply:${messageId}:${attempt}`;

export async function startReply(messageId: string, workflowId: string): Promise<void> {
  await DBOS.startWorkflow(replyWorkflow, { workflowID: workflowId })(messageId, workflowId);
}

// DBOS's own tables in a schema of Yana's database. It recovers the replies left pending as it launches.
let launched = false;
export async function launchDurable(databaseUrl: string): Promise<void> {
  if (launched) return;
  launched = true;
  DBOS.setConfig({
    name: 'yana',
    systemDatabaseUrl: databaseUrl,
    systemDatabaseSchemaName: 'dbos',
    applicationVersion: REPLY_WORKFLOW_VERSION,
    runAdminServer: false,
    logLevel: 'warn',
  });
  await DBOS.launch();
}

export async function shutdownDurable(): Promise<void> {
  if (!launched) return;
  launched = false;
  await DBOS.shutdown();
}

export async function workflowState(workflowId: string): Promise<string | null> {
  return (await DBOS.getWorkflowStatus(workflowId))?.status ?? null;
}

// Deletes the workflows of replies that have ended, with their saved model answers and tool results. Run outside any
// workflow, from a timer. `keep`: workflows whose reply can still go on (Keep going) stay.
export async function sweepEnded(keep: (workflowId: string) => Promise<boolean> = async () => false): Promise<number> {
  const ended = await DBOS.listWorkflows({
    workflowName: 'reply',
    status: ['SUCCESS', 'ERROR', 'CANCELLED', 'MAX_RECOVERY_ATTEMPTS_EXCEEDED'],
    limit: 200,
  });
  const ids: string[] = [];
  for (const workflow of ended) if (!(await keep(workflow.workflowID))) ids.push(workflow.workflowID);
  if (ids.length > 0) await DBOS.deleteWorkflows(ids);
  return ids.length;
}

// The wrappers that make a reply's model calls and tool calls durable steps.
export const durableReply = {
  model: (model: LanguageModel) =>
    wrapLanguageModel({ model: model as never, middleware: durableCalls({ retriesAllowed: false }) }) as LanguageModel,
  tools: <T extends Record<string, unknown>>(tools: T): T => durableTools(tools as never) as T,
};
