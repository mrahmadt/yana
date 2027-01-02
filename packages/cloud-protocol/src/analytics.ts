import { z } from 'zod';

// POST /api/analytics: the anonymous report that a Yana server sends once a month when its admin turned analytics on.
// It carries no account, credential, server ID, name or address. Yana Cloud adds the month and the country.
// What a version of Yana Cloud does not know is dropped, and a field that is added later is optional, so that every
// version of Yana can report.

// A number is sent only as a range, such as `6-10` or `101+`.
const range = z.string().regex(/^\d{1,9}(-\d{1,9}|\+)?$/);
// A word that Yana itself defines, such as `openai` or `advanced`. The server sends only such words: this check cannot
// tell them from others.
const word = z.string().regex(/^[A-Za-z0-9][\w.-]{0,63}$/);
// `automatic`, `off`, `other`, or a provider and a model of the public model list, such as `openai/gpt-6.3-astra`.
const model = z.string().regex(/^[A-Za-z0-9][\w.:@~/-]{0,199}$/);
// Ranges under words of Yana, such as `{ weekly: '2-5' }`. Words that are added later are taken too.
const ranges = z.partialRecord(word, range).refine((each) => Object.keys(each).length <= 50);

export const AnalyticsReportSchema = z.object({
  format: z.literal(1),
  version: word,
  install: word,
  processor: word,
  cpus: range,
  memoryGb: range,
  freeDiskGb: range,
  people: range,
  // People who had an answer or a routine's run in the last 30 days.
  activePeople: range,
  spaces: range,
  assistants: range,
  groups: range,
  // By what starts them.
  routines: z.object({
    schedule: range.optional(),
    webhook: range.optional(),
    page: range.optional(),
    plugin: range.optional(),
    place: range.optional(),
    manual: range.optional(),
  }),
  aiProviders: z.array(word).max(50),
  models: z.object({
    assistant: model.optional(),
    background: model.optional(),
    judge: model.optional(),
    pictures: model.optional(),
    videos: model.optional(),
    dictation: model.optional(),
    memory: model.optional(),
    embedding: model.optional(),
  }),
  // The ids of catalog plugins. `other`: at least one that is not in the catalog.
  plugins: z.array(word).max(500),
  memory: word,
  search: word,
  readAloud: word,
  effort: word,
  highestEffort: word,
  // `off`, or how far computers reach: `open` or `restricted`.
  computers: word,
  remoteAccess: word,
  backups: z.boolean(),
  twoStepRequired: z.boolean(),
  languages: z.array(word).max(50),
  phones: z.object({ ios: range, android: range }),
  // AI calls of the last 30 days by what they were for.
  calls: ranges,
  // The Ideas page. Every number but those of `last30Days` counts spaces.
  ideas: z
    .object({
      // Whether the admin allows ideas on the server.
      allowed: z.boolean(),
      // By how often new ideas come (`off` too), and by how far back they read.
      every: ranges,
      range: ranges,
      // Spaces whose settings for ideas were never saved: they have Yana's own, and count in `every` and `range` too.
      unchanged: range,
      // By the source that is turned off.
      sourcesOff: ranges,
      // Spaces with a model of their own for ideas.
      ownModel: range,
      // The ideas made in the last 30 days, and how many of them were seen, used (the message was sent) and refused.
      last30Days: z.object({ made: range, seen: range, used: range, refused: range }),
    })
    .optional(),
});
export type AnalyticsReport = z.output<typeof AnalyticsReportSchema>;
