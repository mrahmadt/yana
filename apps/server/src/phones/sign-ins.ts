import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  APPROVAL_MINUTES,
  type ApprovalAsked,
  type Device,
  PHONE_LINK_MINUTES,
  type PhoneLink,
  type PhoneLinkRead,
  type PhoneLinkState,
  type SignInAnswered,
  type SignInAsk,
  type SignInState,
} from '@app/contracts';
import { Injectable } from '@nestjs/common';

// Someone with the password could ask the phone again and again until its owner gives in: not more often than this.
const ASKS = 5;
const ASKS_WINDOW_MS = 10 * 60_000;
// After "This wasn't me" the phone is not asked for this long; the code from the authenticator app still works.
const REFUSED_MS = 15 * 60_000;
const WRONG_NUMBERS = 3;
// QR codes of one person at a time, as in two open windows.
const LINKS = 5;

type Approval = {
  id: string;
  secret: string;
  // Better Auth's one-time code for this very sign-in. It never leaves the server: the phone's answer releases it.
  otp: string;
  number: string;
  device: Device & { address: string };
  until: number;
  wrong: number;
  state: SignInState;
};
type Link = {
  id: string;
  code: string;
  userId: string;
  until: number;
  state: SignInState;
  phone: { secret: string; number: string; device: Device } | null;
};

const token = () => randomBytes(32).toString('base64url');
const twoDigits = () => String(randomInt(10, 100));
// A yes in the last second still reaches the other device, which asks every 2 seconds.
const GRACE_MS = 10_000;
const stateOf = ({ state, until }: { state: SignInState; until: number }): SignInState =>
  until + (state === 'allowed' ? GRACE_MS : 0) > Date.now() ? state : 'ended';

// Sign-ins that wait for a yes on another device. In memory: after a restart the person starts over.
@Injectable()
export class SignIns {
  // By person: a newer one takes the place of one that waits.
  private readonly approvals = new Map<string, Approval>();
  private readonly asked = new Map<string, number[]>();
  private readonly quietUntil = new Map<string, number>();
  private readonly links = new Map<string, Link>();

  // Null when the phone was asked too often. The asked phone finds the question by `askFor`.
  ask(userId: string, otp: string, device: Approval['device']): (ApprovalAsked & { id: string }) | null {
    const now = Date.now();
    const recent = (this.asked.get(userId) ?? []).filter((at) => now - at < ASKS_WINDOW_MS);
    if (recent.length >= ASKS || (this.quietUntil.get(userId) ?? 0) > now) return null;
    this.asked.set(userId, [...recent, now]);
    const approval: Approval = {
      id: randomUUID(),
      secret: token(),
      otp,
      number: twoDigits(),
      device,
      until: now + APPROVAL_MINUTES * 60_000,
      wrong: 0,
      state: 'waiting',
    };
    this.approvals.set(userId, approval);
    return { id: approval.id, secret: approval.secret, number: approval.number };
  }

  askFor(userId: string): SignInAsk | null {
    const approval = this.approvals.get(userId);
    return approval && stateOf(approval) === 'waiting' ? { id: approval.id, ...approval.device } : null;
  }

  answer(userId: string, id: string, number: string | null): SignInAnswered {
    const approval = this.approvals.get(userId);
    if (approval?.id !== id || stateOf(approval) !== 'waiting') return { result: 'ended' };
    if (number === null) {
      approval.state = 'refused';
      this.quietUntil.set(userId, Date.now() + REFUSED_MS);
      return { result: 'refused' };
    }
    if (number !== approval.number) {
      approval.wrong += 1;
      if (approval.wrong < WRONG_NUMBERS) return { result: 'wrong-number' };
      approval.state = 'ended';
      return { result: 'ended' };
    }
    approval.state = 'allowed';
    return { result: 'allowed' };
  }

  // The answer for the browser that asked; the code is given once.
  approval(secret: string): { state: SignInState; otp?: string } {
    for (const [userId, approval] of this.approvals) {
      if (approval.secret !== secret) continue;
      const state = stateOf(approval);
      if (state !== 'waiting') this.approvals.delete(userId);
      if (state !== 'allowed') return { state };
      this.asked.delete(userId);
      return { state, otp: approval.otp };
    }
    return { state: 'ended' };
  }

  link(userId: string): PhoneLink {
    for (const link of this.links.values()) if (stateOf(link) === 'ended') this.links.delete(link.id);
    const mine = [...this.links.values()].filter((link) => link.userId === userId);
    for (const old of mine.slice(0, Math.max(0, mine.length - LINKS + 1))) this.links.delete(old.id);
    const link: Link = {
      id: randomUUID(),
      code: token(),
      userId,
      until: Date.now() + PHONE_LINK_MINUTES * 60_000,
      state: 'waiting',
      phone: null,
    };
    this.links.set(link.id, link);
    return { id: link.id, code: link.code };
  }

  // The first phone that reads the code has it.
  read(code: string, device: Device): PhoneLinkRead {
    const link = [...this.links.values()].find((one) => one.code === code);
    if (!link || link.phone || stateOf(link) !== 'waiting') return null;
    link.phone = { secret: token(), number: twoDigits(), device };
    return { secret: link.phone.secret, number: link.phone.number };
  }

  linkState(userId: string, id: string): PhoneLinkState {
    const link = this.links.get(id);
    if (link?.userId !== userId) return { state: 'ended', phone: null };
    const { phone } = link;
    return { state: stateOf(link), phone: phone && { ...phone.device, number: phone.number } };
  }

  answerLink(userId: string, id: string, allow: boolean): { state: SignInState } {
    const link = this.links.get(id);
    if (link?.userId !== userId || !link.phone || stateOf(link) !== 'waiting') return { state: 'ended' };
    link.state = allow ? 'allowed' : 'refused';
    return { state: link.state };
  }

  // The answer for the phone that read the code; whom it signs in is told once.
  linked(secret: string): { state: SignInState; userId?: string } {
    const link = [...this.links.values()].find((one) => one.phone?.secret === secret);
    if (!link) return { state: 'ended' };
    const state = stateOf(link);
    if (state !== 'allowed') return { state };
    this.links.delete(link.id);
    return { state, userId: link.userId };
  }
}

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
