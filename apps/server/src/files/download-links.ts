import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { untranslated } from '@app/text';
import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { BadRequestException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';

// The phone app downloads to the phone's disk with its own request, which has no sign-in: only the page in it has one,
// and no script can read it. So the page asks for a link to one download, which works once, for 60 seconds, as the
// session that asked: the download then checks everything as if the page had asked for it itself.
const LINK_MS = 60_000;
const DOWNLOAD = /^\/api\/(files\/[0-9a-f-]{36}\/content|assistants\/[0-9a-f-]{36}\/computer\/files\/content)(\?|$)/;
const LINK = /^\/api\/downloads\/([\w-]{32})$/;
const links = new Map<string, { address: string; cookie: string; expires: number }>();

@Controller('api/downloads')
@UseGuards(SignedInGuard)
export class DownloadLinksController {
  @Post()
  link(@Req() request: AuthedRequest, @Body() body: unknown): { link: string } {
    const address = (body as { address?: unknown } | null)?.address;
    if (typeof address !== 'string' || address.length > 8000 || !DOWNLOAD.test(address))
      throw new BadRequestException(untranslated('Send the address of a download'));
    const now = Date.now();
    for (const [key, value] of links) if (value.expires < now) links.delete(key);
    const link = randomBytes(24).toString('base64url');
    links.set(link, { address, cookie: request.headers.cookie ?? '', expires: now + LINK_MS });
    return { link };
  }
}

// The address that a request is for, before the server looks for its route: a link's download, with the sign-in of the
// page that asked for it; any other as it is.
export function addressOf(request: IncomingMessage): string {
  const url = request.url ?? '/';
  const token = request.method === 'GET' ? LINK.exec(url)?.[1] : undefined;
  const found = token === undefined ? undefined : links.get(token);
  if (token === undefined || !found) return url;
  links.delete(token);
  if (found.expires < Date.now()) return url;
  request.headers.cookie = found.cookie;
  return found.address;
}
