import { z } from 'zod';

// GET /security-notice.json: what Yana Cloud tells the admins of every Yana server whose version is older than the one
// that solves a security problem. It is public, and a server that reads it says nothing about itself.
export const SECURITY_NOTICE_PATH = '/security-notice.json';

const Message = z.string().trim().min(1).max(300);

export const SecurityNoticeSchema = z.object({
  // Another one for each notice, so that an admin who put one off sees the next.
  id: z.uuid(),
  // The first version without the problem.
  fixedIn: z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/),
  // Plain text: Yana never makes a link of it.
  message: z.object({ en: Message, ar: Message, es: Message }),
});
export type SecurityNotice = z.output<typeof SecurityNoticeSchema>;

export const SecurityNoticeFileSchema = z.object({ format: z.literal(1), notice: SecurityNoticeSchema.nullable() });
export type SecurityNoticeFile = z.output<typeof SecurityNoticeFileSchema>;
