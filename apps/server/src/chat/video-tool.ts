import { AiError, PICTURE_SHAPES, type VideoRequest } from '@app/ai';
import { z } from 'zod';
import type { FileOwner, FilesService } from '../files/files.service';
import { describeSecret } from '../files/secrets';
import { SECRET_DESCRIPTION } from './file-tools';
import type { RunTool, ToolOutcome } from './tools';

const SECONDS = 5;
const SECONDS_MAX = 10;
const RATIOS = { square: 1, landscape: 16 / 9, portrait: 9 / 16 } as const;

const Input = z.object({
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe(
      'What the video shows, as one short scene: the subject, what moves and how, the setting, the style, the camera, and any sound or spoken words. With `from`: what happens from that picture on.',
    ),
  name: z.string().trim().min(1).max(100).describe('A short name for its file, without an ending, as "red-kite".'),
  description: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe('One line that says what the video shows, in the language the person writes. It comes with the video.'),
  seconds: z
    .number()
    .int()
    .min(1)
    .max(SECONDS_MAX)
    .optional()
    .describe(`Its length. Default ${SECONDS}; more, up to ${SECONDS_MAX}, only when the person asks for it.`),
  shape: z.enum(PICTURE_SHAPES).optional().describe('Its shape. Default landscape; with `from`, that of the picture.'),
  from: z.uuid().optional().describe('To start from a picture that exists: the id of a picture in Files.'),
});
const NOT_A_SOURCE = 'This id is not a picture in Files here. Find the right id with files_find, or ask the person.';

export const VIDEOS_GUIDE = [
  'Making videos:',
  '- When the person asks for a video or an animation, or to make a picture move, make a short one with generate_video. Make one only when they ask: it costs several times more than a picture.',
  '- It is made in the background and takes from half a minute to several minutes. When it is ready, it comes into this chat by itself and is kept in Files: say that you started it, and do not wait for it, check on it or promise anything else about it.',
  `- It is at most ${SECONDS_MAX} seconds long. You make one in a reply and one at a time. You cannot watch, change, join or lengthen videos.`,
  '- To make a picture move, give its id in from (files_find finds an id that is not in the conversation).',
  '- When the provider refuses what was asked, tell the person and do not try the same again.',
].join('\n');

export function videoTool(options: {
  userId: string;
  owner: FileOwner;
  files: FilesService;
  start: (
    job: { callId: string; name: string; description: string },
    request: VideoRequest,
    signal: AbortSignal,
  ) => Promise<{ id: string; state: 'started' | 'busy' | 'lost' }>;
}): Record<string, RunTool> {
  return {
    generate_video: {
      description:
        'Start making a short video, from words or from a picture in Files. It comes into the chat by itself when it is ready.',
      input: Input,
      pending: 'Starting a video…',
      run: async (raw, { signal, callId }): Promise<ToolOutcome> => {
        const input = Input.parse(raw);
        const failed = (error: string): ToolOutcome => ({
          output: { error },
          status: 'failed',
          summary: 'Couldn’t start a video',
        });
        if (describeSecret(input.description)) return failed(SECRET_DESCRIPTION);
        let ratio = RATIOS[input.shape ?? 'landscape'];
        let image: VideoRequest['image'];
        if (input.from) {
          const row = await options.files.row(options.userId, input.from, options.owner).catch(() => null);
          // Yana's smaller copy, which holds nothing hidden of a photo, such as its place.
          const copy = row?.kind === 'image' ? await options.files.copyOf(row, 'sized') : null;
          if (!row || !copy) return failed(NOT_A_SOURCE);
          image = copy;
          if (!input.shape && row.width && row.height) ratio = row.width / row.height;
        }
        try {
          const { id, state } = await options.start(
            { callId: callId ?? '', name: input.name, description: input.description.replace(/\s+/g, ' ') },
            { prompt: input.prompt, seconds: input.seconds ?? SECONDS, ratio, image },
            signal,
          );
          if (state === 'busy')
            return failed(
              'You make one video in a reply and one at a time. The person can ask again when it is ready.',
            );
          if (state === 'lost') return failed('Yana restarted while the video was being started. Tell the person.');
          return {
            output: { started: true, note: 'It comes into the chat by itself when it is ready.' },
            status: 'done',
            summary: `Making a video: ${input.name}`,
            video: { id, state: 'running' },
          };
        } catch (error) {
          if (signal.aborted) throw error;
          return failed(
            error instanceof AiError
              ? `${error.message}${error.code === 'refused' ? ' Tell the person; do not try the same again.' : ''}`
              : 'The video could not be started. Tell the person.',
          );
        }
      },
    },
  };
}
