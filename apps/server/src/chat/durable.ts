import { DBOS, DBOSClient, Error as DBOSErrors } from '@dbos-inc/dbos-sdk';
import { durableCalls, durableTools } from '@dbos-inc/vercel-ai';
import { type LanguageModel, wrapLanguageModel } from 'ai';
import type pg from 'pg';
import type { JobEnd } from '../computers/jobs';
import type { RequiredSkills } from './required-skills';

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

// A recent reply's request can include earlier messages too. Remove every try of the idle chat's replies without
// waiting for the periodic sweep. Keep going reads its own saved steps from the reply, not these workflows.
export async function forgetReplyWorkflows(replies: { id: string; attempt: number }[]): Promise<void> {
  const ids = replies.flatMap(({ id, attempt }) =>
    Array.from({ length: attempt }, (_, i) => replyWorkflowId(id, i + 1)),
  );
  if (ids.length) await DBOS.deleteWorkflows(ids);
}

export async function startReply(messageId: string, workflowId: string): Promise<void> {
  await DBOS.startWorkflow(replyWorkflow, { workflowID: workflowId })(messageId, workflowId);
}

// The queue of replies started from inside another reply's workflow, as the reply that takes on a task when the person's
// messages joined it. DBOS starts them from the queue, also after a restart.
const REPLY_QUEUE = 'replies';
export const WORK_FLOW = 'routine-work';
// Asks of the main assistant that run in the background, by their id.
export const ASK_FLOW = 'background-ask';
let client: DBOSClient | null = null;

// Puts a reply's workflow on the queue, in the transaction of `tx` (a client of Yana's database with a transaction
// open), so that the reply's row and its workflow are saved together or not at all. Called from a step.
export async function enqueueReply(tx: pg.ClientBase, messageId: string, workflowId: string): Promise<void> {
  if (!client) throw new Error('Replies are not ready');
  await client.enqueueInTransaction<(messageId: string, workflowId: string) => Promise<void>>(
    tx,
    { queueName: REPLY_QUEUE, workflowName: 'reply', workflowID: workflowId, appVersion: REPLY_WORKFLOW_VERSION },
    messageId,
    workflowId,
  );
}

// A checkpoint of its own for each try, one run in the owner's history. The second try keeps the name it had when a
// run had at most two. Work queued by an older version passes a boolean.
export const workWorkflowId = (runId: string, attempt: number | boolean | undefined) => {
  const n = Number(attempt ?? 0);
  return n === 0 ? runId : n === 1 ? `${runId}:retry` : `${runId}:retry${n}`;
};
export async function enqueueWork(tx: pg.ClientBase, runId: string, attempt = 0) {
  if (!client) throw new Error('Routine work is not ready');
  await client.enqueueInTransaction<(id: string, attempt: number) => Promise<void>>(
    tx,
    {
      queueName: WORK_FLOW,
      workflowName: WORK_FLOW,
      workflowID: workWorkflowId(runId, attempt),
      appVersion: REPLY_WORKFLOW_VERSION,
    },
    runId,
    attempt,
  );
}

// A background ask's workflow, queued in the transaction that saves its row.
export async function enqueueAsk(tx: pg.ClientBase, askId: string) {
  if (!client) throw new Error('Asks are not ready');
  await client.enqueueInTransaction<(id: string) => Promise<void>>(
    tx,
    { queueName: ASK_FLOW, workflowName: ASK_FLOW, workflowID: `ask:${askId}`, appVersion: REPLY_WORKFLOW_VERSION },
    askId,
  );
}

// Whether a workflow has saved no step yet: DBOS starts it for the first time, rather than recovering it.
export async function isFirstRun(tx: pg.Pool, workflowId: string): Promise<boolean> {
  const { rows } = await tx.query('select 1 from dbos.operation_outputs where workflow_uuid = $1 limit 1', [
    workflowId,
  ]);
  return rows.length === 0;
}

// Whether the workflow saved a step of this name: a recovered reply's saved request.
export async function savedStep(db: pg.Pool, workflowId: string, name: string): Promise<boolean> {
  const { rows } = await db.query(
    'select 1 from dbos.operation_outputs where workflow_uuid = $1 and function_name = $2 limit 1',
    [workflowId, name],
  );
  return rows.length > 0;
}

// The answer to a request for approval, as a reply's workflow waits for it: sent in the transaction of `tx`, where the
// request's row is answered too, so an answered request always wakes its workflow (also one that waits again after a
// restart). Answers that come while the server is down wait for the workflow in the database.
const approvalTopic = (id: string) => `approval:${id}`;
export async function wakeApproval(tx: pg.ClientBase, workflowId: string, approvalId: string): Promise<void> {
  if (!client) throw new Error('Replies are not ready');
  await client.sendInTransaction(tx, workflowId, { answered: true }, approvalTopic(approvalId));
}

// The workflow to wake is gone (an ended reply's, swept).
export const isMissingWorkflow = (error: unknown) => error instanceof DBOSErrors.DBOSNonExistentWorkflowError;

// Waits in a reply's workflow for that answer, until `deadline` (epoch milliseconds); null when none came by then.
// DBOS saves what it received, so a recovered reply gets the same answer. An answer whose signal from the database was
// lost, as while the connection for them is made again, is found within two seconds rather than DBOS's ten.
export const waitApproval = (approvalId: string, deadline: number) =>
  DBOS.recv<{ answered: true }>(approvalTopic(approvalId), { deadlineEpochMS: deadline, pollingIntervalMs: 2_000 });

// The end of a background job that a routine's run waits for, sent and received as the answer to an approval is.
const jobTopic = (id: string) => `job:${id}`;
export async function wakeJob(tx: pg.ClientBase, workflowId: string, jobId: string, end: JobEnd): Promise<void> {
  if (!client) throw new Error('Routines are not ready');
  await client.sendInTransaction(tx, workflowId, end, jobTopic(jobId));
}
export const waitJob = (jobId: string, deadline: number) =>
  DBOS.recv<JobEnd>(jobTopic(jobId), { deadlineEpochMS: deadline, pollingIntervalMs: 2_000 });

// Ends a workflow that has not started yet or is running, as when the person stops a queued reply.
export async function cancelReply(workflowId: string): Promise<void> {
  await DBOS.cancelWorkflow(workflowId);
}

// Whether a reply's workflow takes the steps that a build added: true for a workflow that began on that build.
export const patched = (name: string): Promise<boolean> => DBOS.patch(name);

// Whether the code runs inside a reply's workflow, where a step can be saved.
export const inWorkflow = () => DBOS.isInWorkflow();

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
  await DBOS.registerQueue(REPLY_QUEUE, { onConflict: 'always_update' });
  await DBOS.registerQueue(WORK_FLOW, { onConflict: 'always_update' });
  await DBOS.registerQueue(ASK_FLOW, { onConflict: 'always_update' });
  client = await DBOSClient.create({
    systemDatabaseUrl: databaseUrl,
    systemDatabaseSchemaName: 'dbos',
    applicationName: 'yana',
    systemDatabasePoolSize: 2,
  });
}

export async function shutdownDurable(): Promise<void> {
  if (!launched) return;
  launched = false;
  await DBOS.shutdown();
  await client?.destroy();
  client = null;
}

export async function workflowState(workflowId: string): Promise<string | null> {
  return (await DBOS.getWorkflowStatus(workflowId))?.status ?? null;
}

// Deletes the workflows of replies that have ended, with their saved model answers and tool results. Run outside any
// workflow, from a timer. `keep`: of these workflows, those that stay.
export async function sweepEnded(
  keep: (workflowIds: string[]) => Promise<Set<string>> = async () => new Set(),
): Promise<number> {
  const ended = await DBOS.listWorkflows({
    workflowName: 'reply',
    status: ['SUCCESS', 'ERROR', 'CANCELLED', 'MAX_RECOVERY_ATTEMPTS_EXCEEDED'],
    limit: 200,
  });
  const kept = await keep(ended.map((workflow) => workflow.workflowID));
  const ids = ended.map((workflow) => workflow.workflowID).filter((id) => !kept.has(id));
  if (ids.length > 0) await DBOS.deleteWorkflows(ids);
  return ids.length;
}

// The wrappers that make a reply's model calls and tool calls durable steps.
export const durableReply = {
  model: (model: LanguageModel) =>
    wrapLanguageModel({ model: model as never, middleware: durableCalls({ retriesAllowed: false }) }) as LanguageModel,
  tools: <T extends Record<string, unknown>>(tools: T): T => durableTools(tools as never) as T,
};

export const withSkillContext = (skills: RequiredSkills) => ({
  ...durableReply,
  model: (model: LanguageModel) => durableReply.model(skills.model(model)),
});
