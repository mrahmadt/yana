import { AiError, type MadePicture, PICTURE_SHAPES, type PictureShape } from '@app/ai';
import { z } from 'zod';
import type { FileOwner, FilesService } from '../files/files.service';
import { describeSecret } from '../files/secrets';
import { errorOf, SECRET_DESCRIPTION } from './file-tools';
import type { RunTool, ToolOutcome } from './tools';

// The most pictures that one reply makes: each is a paid call.
export const PICTURES_MAX = 4;

const Input = z.object({
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe(
      'What the picture shows: the subject, the style, the setting, the colors, and any words in it exactly as they must appear.',
    ),
  name: z.string().trim().min(1).max(100).describe('A short name for its file, without an ending, as "red-kite".'),
  description: z.string().trim().min(1).max(300).describe('One line that says what the picture shows.'),
  shape: z.enum(PICTURE_SHAPES).optional().describe('Its shape. Default square.'),
});

// What the instructions say when the tool is offered.
export const PICTURES_GUIDE = [
  'Making pictures:',
  '- When the person asks for a picture, a drawing, a logo or the like, make it with generate_image. Make one only when they ask, and one unless they ask for more: each costs money.',
  '- It shows large under your answer and is kept in Files: say in a line what it is, and do not link it. You do not see it yourself, so do not claim how it turned out.',
  '- It makes new pictures only: it cannot change one that exists. When the provider refuses what was asked, tell the person and do not try the same again.',
].join('\n');

// `already`: how many pictures the reply made before these tools, as after a restart.
export function imageTool(options: {
  userId: string;
  owner: FileOwner;
  files: FilesService;
  already?: number;
  make: (request: { prompt: string; shape: PictureShape }, signal: AbortSignal) => Promise<MadePicture>;
}): Record<string, RunTool> {
  let made = options.already ?? 0;
  return {
    generate_image: {
      description: 'Make a new picture from words. The person sees it under your answer.',
      input: Input,
      pending: 'Making a picture…',
      run: async (raw, { signal }): Promise<ToolOutcome> => {
        const input = Input.parse(raw);
        const failed = (error: string): ToolOutcome => ({
          output: { error },
          status: 'failed',
          summary: 'Couldn’t make a picture',
        });
        if (describeSecret(input.description)) return failed(SECRET_DESCRIPTION);
        if (made >= PICTURES_MAX)
          return failed(`One reply makes at most ${PICTURES_MAX} pictures. The person can ask for more.`);
        // Counted before it is made, as several calls run at once.
        made += 1;
        let picture: MadePicture;
        try {
          picture = await options.make({ prompt: input.prompt, shape: input.shape ?? 'square' }, signal);
        } catch (error) {
          made -= 1;
          if (signal.aborted) throw error;
          return failed(
            error instanceof AiError
              ? `${error.message}${error.code === 'refused' ? ' Tell the person; do not try the same again.' : ''}`
              : 'The picture could not be made. Tell the person.',
          );
        }
        try {
          const saved = await options.files.keepPicture(
            options.userId,
            options.owner,
            input.name,
            Buffer.from(picture.bytes),
            input.description.replace(/\s+/g, ' '),
          );
          return {
            output: { id: saved.id, name: saved.name, shown: true },
            status: 'done',
            summary: `Made ${saved.name}`,
            file: { id: saved.id, name: saved.name, kind: saved.kind },
          };
        } catch (error) {
          return failed(errorOf(error));
        }
      },
    },
  };
}
