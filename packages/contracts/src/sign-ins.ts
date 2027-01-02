import { z } from 'zod';

// The phone app and signing in: a phone that approves a sign-in elsewhere in place of the two-step code, and a
// signed-in computer that signs a phone in by a QR code. Both live for minutes, in the server's memory.
export const APPROVAL_MINUTES = 2;
export const PHONE_LINK_MINUTES = 3;
// Where on a server the QR code leads; the code itself comes after `#`, which browsers send to no server.
export const PHONE_LINK_PATH = '/connect-phone';

// What asks to sign in, by its own words: names of a browser or app and of a system, null when unknown.
export type Device = { app: string | null; system: string | null };

// A browser's own words about itself, as names a person knows. It is a hint only: anyone can write anything there.
export function deviceOf(agent = ''): Device {
  const app = (
    [
      [/Electron\//, 'Yana Desktop'],
      [/Edg(A|iOS)?\//, 'Edge'],
      [/OPR\//, 'Opera'],
      [/Firefox\/|FxiOS\//, 'Firefox'],
      [/Chrome\/|CriOS\//, 'Chrome'],
      [/Safari\//, 'Safari'],
    ] as const
  ).find(([words]) => words.test(agent))?.[1];
  const system = (
    [
      [/iPhone/, 'iPhone'],
      [/iPad/, 'iPad'],
      [/Android/, 'Android'],
      [/Windows/, 'Windows'],
      [/Mac OS X|Macintosh/, 'Mac'],
      [/CrOS/, 'ChromeOS'],
      [/Linux/, 'Linux'],
    ] as const
  ).find(([words]) => words.test(agent))?.[1];
  return { app: app ?? null, system: system ?? null };
}

export type SignInState = 'waiting' | 'allowed' | 'refused' | 'ended';

// POST /api/sign-in/approval, after the password. Null: no phone of this person approves sign-ins, or it was asked
// too often. `number`: the person enters it on the phone. `secret`: with it this browser alone asks for the answer.
export type ApprovalAsked = { secret: string; number: string } | null;
export const ApprovalCheckSchema = z.strictObject({ secret: z.string().max(100), trustDevice: z.boolean() });

// GET /api/phone/sign-in: the sign-in that waits for this phone.
export type SignInAsk = Device & { id: string; address: string };
// `number`: null for "This wasn't me".
export const SignInAnswerSchema = z.strictObject({ number: z.string().max(10).nullable() });
export type SignInAnswered = { result: 'allowed' | 'refused' | 'wrong-number' | 'ended' };

// GET and PUT /api/phone/approvals: whether this phone, the one with this session, approves sign-ins. Turning it on
// takes the password.
export type PhoneApprovals = { on: boolean };
export const PhoneApprovalsSchema = z.discriminatedUnion('on', [
  z.strictObject({ on: z.literal(true), password: z.string().min(1).max(200) }),
  z.strictObject({ on: z.literal(false) }),
]);
export type PhoneApprovalsInput = z.output<typeof PhoneApprovalsSchema>;

// POST /api/phone-links: a QR code of a signed-in computer. GET /api/phone-links/:id: what became of it; `phone`: the
// one that read it and waits for Allow. `address`: where a phone reaches this server from anywhere, null without one.
// `downloadUrl`: the page to get the phone app from.
export type PhoneLink = { id: string; code: string; address: string | null; downloadUrl: string };
export type PhoneLinkState = { state: SignInState; phone: (Device & { number: string }) | null };
export const PhoneLinkAnswerSchema = z.strictObject({ allow: z.boolean() });
// POST /api/sign-in/phone-link, by the phone that read the code. Null: the code has ended or was read before.
export const PhoneLinkReadSchema = z.strictObject({ code: z.string().max(100) });
export type PhoneLinkRead = { secret: string; number: string } | null;
export const PhoneLinkCheckSchema = z.strictObject({ secret: z.string().max(100) });
