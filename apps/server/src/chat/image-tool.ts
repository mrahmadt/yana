import { AiError, type MadePicture, PICTURE_SHAPES, type PictureShape } from '@app/ai';
import { z } from 'zod';
import type { FileOwner, FilesService, Writer } from '../files/files.service';
import { describeSecret } from '../files/secrets';
import { cardOf, errorOf, SECRET_DESCRIPTION } from './file-tools';
import type { RunTool, ToolOutcome } from './tools';

// The most pictures that one reply makes: each is a paid call.
export const PICTURES_MAX = 4;
// The most pictures that one call starts from.
const SOURCES_MAX = 4;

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
  transparent: z
    .boolean()
    .optional()
    .describe(
      'True only for a lone subject with nothing at all behind it, as a sticker or an icon. Never for a post, a poster, a scene or a photo, even when a logo in it must lose its white background.',
    ),
});
// Whether it is a PNG with an alpha channel, which its header says. Only OpenAI's models are asked for one.
const seeThrough = (bytes: Uint8Array) => bytes[1] === 0x50 && (bytes[25] === 4 || bytes[25] === 6);

const ChangeInput = Input.extend({
  prompt: Input.shape.prompt.describe(
    'What the picture shows: the subject, the style, the setting, the colors, and any words in it exactly as they must appear. With `from`: what to change, and what must stay as it is.',
  ),
  shape: Input.shape.shape.describe('Its shape. Default square; with `from`, the shape of the first picture.'),
  from: z
    .array(z.uuid())
    .max(SOURCES_MAX)
    .optional()
    .describe(
      `To change or combine pictures that exist: the ids of up to ${SOURCES_MAX} pictures in Files, first the one to change.`,
    ),
});
const NOT_A_SOURCE =
  'One of these ids is not a picture in Files here. Find the right id with files_find, or ask the person.';

// What the instructions say when the tool is offered. `change`: it can also start from pictures in Files.
export const picturesGuide = (change: boolean) =>
  [
    'Making pictures:',
    '- When the person asks for a picture, a drawing, a logo or the like, make it with generate_image. Make one only when they ask, and one unless they ask for more: each costs money.',
    '- It shows large under your answer and is kept in Files: say in a line what it is, and do not link it. You do not see it yourself, so do not claim how it turned out.',
    change
      ? '- To change a picture that exists, one the person attached or one made earlier, give its id in from (files_find finds an id that is not in the conversation), and say in the prompt what changes and what stays. Several ids combine pictures. The result is a new file; the original stays as it was.\n- It draws the whole picture again, so a photo, a logo or words may come out changed. When your computer is on, put a post, poster or card together there from the person’s own photo and logo, which keeps them exact. Without one, make it with generate_image at once, and say that the photo was drawn again.'
      : '- It makes new pictures only: it cannot change one that exists.',
    '- When the provider refuses what was asked, tell the person and do not try the same again.',
  ].join('\n');

const startsFrom = (input: unknown) => Boolean((input as { from?: unknown[] } | null)?.from?.length);

// `already`: how many pictures the reply made before these tools, as after a restart.
export function imageTool(options: {
  userId: string;
  owner: FileOwner;
  // Left out where no reply makes it, as in a routine's work.
  writer?: Writer;
  files: FilesService;
  already?: number;
  // Whether it can start from pictures in Files: not where the assistant has no way to know their ids.
  change?: boolean;
  make: (
    request: {
      prompt: string;
      shape?: PictureShape;
      transparent?: boolean;
      images?: { bytes: Uint8Array; type: string }[];
    },
    signal: AbortSignal,
  ) => Promise<MadePicture>;
}): Record<string, RunTool> {
  let made = options.already ?? 0;
  // The pictures to start from, as Yana's smaller copies, which hold nothing hidden of a photo, such as its place.
  // Null when one is not a picture of this owner, or is gone.
  const sources = async (ids: string[]) => {
    const found = await Promise.all(
      [...new Set(ids)].map(async (id) => {
        const row = await options.files.row(options.userId, id, options.owner).catch(() => null);
        return row?.kind === 'image' ? options.files.copyOf(row, 'sized') : null;
      }),
    );
    const images = found.filter((each) => each !== null);
    return images.length === found.length ? images : null;
  };
  return {
    generate_image: {
      description: options.change
        ? 'Make a picture from words, or a changed copy of pictures in Files. The person sees it under your answer.'
        : 'Make a new picture from words. The person sees it under your answer.',
      input: options.change ? ChangeInput : Input,
      pending: (raw) => (options.change && startsFrom(raw) ? 'Changing a picture…' : 'Making a picture…'),
      run: async (raw, { signal }): Promise<ToolOutcome> => {
        const input: z.infer<typeof ChangeInput> = (options.change ? ChangeInput : Input).parse(raw);
        const changes = startsFrom(input);
        const failed = (error: string): ToolOutcome => ({
          output: { error },
          status: 'failed',
          summary: changes ? 'Couldn’t change a picture' : 'Couldn’t make a picture',
        });
        if (describeSecret(input.description)) return failed(SECRET_DESCRIPTION);
        const images = await sources(input.from ?? []);
        if (!images) return failed(NOT_A_SOURCE);
        if (made >= PICTURES_MAX)
          return failed(`One reply makes at most ${PICTURES_MAX} pictures. The person can ask for more.`);
        // Counted before it is made, as several calls run at once.
        made += 1;
        let picture: MadePicture;
        try {
          picture = await options.make(
            { prompt: input.prompt, shape: input.shape, transparent: input.transparent, images },
            signal,
          );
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
            options.writer,
          );
          return {
            output: {
              id: saved.id,
              name: saved.name,
              shown: true,
              ...(input.transparent &&
                !seeThrough(picture.bytes) && {
                  note: 'Its background is solid: this picture model cannot make it see-through. Tell the person.',
                }),
            },
            status: 'done',
            summary: `${changes ? 'Changed' : 'Made'} ${saved.name}`,
            file: cardOf(saved),
          };
        } catch (error) {
          return failed(errorOf(error));
        }
      },
    },
  };
}
