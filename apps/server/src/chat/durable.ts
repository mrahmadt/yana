import { DBOS } from '@dbos-inc/dbos-sdk';
import { durableCalls, durableTools } from '@dbos-inc/vercel-ai';
import { type LanguageModel, wrapLanguageModel } from 'ai';

// Replies run as DBOS workflows: each model call and each tool call is saved as a step as it ends, so that after a
// restart, or an update, a reply goes on from where it was and nothing that finished runs again. The version is
// pinned: a build that changes which steps a reply takes adds a `DBOS.patch` there.
export const REPLY_WORKFLOW_VERSION = 'yana-replies-1';

type Runner = (messageId: string, workflowId: string) => Promise<void>;
let runner: Runner | null = null;

// Who runs a reply's workflow: the chat service, once it exists. A workflow that DBOS recovers at launch finds it set.
export function setReplyRunner(run: Runner): void {
  runner = run;
}

// The workflow's input is ids only: what the reply needs is read from the database inside it.
export const replyWorkflow = DBOS.registerWorkflow(
  async (messageId: string, workflowId: string) => {
    if (!runner) throw new Error('Replies are not ready');
    await runner(messageId, workflowId);
  },
  { name: 'reply' },
);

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

export async function forgetWorkflow(workflowId: string): Promise<void> {
  await DBOS.deleteWorkflow(workflowId).catch(() => {});
}

// Deletes a reply's workflow, with its saved model answers and tool results, once DBOS has recorded its end.
export function forgetWhenDone(workflowId: string): void {
  void (async () => {
    await DBOS.retrieveWorkflow(workflowId).getResult();
    await forgetWorkflow(workflowId);
  })().catch(() => {});
}

// The wrappers that make a reply's model calls and tool calls durable steps.
export const durableReply = {
  model: (model: LanguageModel) =>
    wrapLanguageModel({ model: model as never, middleware: durableCalls({ retriesAllowed: false }) }) as LanguageModel,
  tools: <T extends Record<string, unknown>>(tools: T): T => durableTools(tools as never) as T,
};
