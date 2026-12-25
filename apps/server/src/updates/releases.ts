import { z } from 'zod';

const RELEASES = 'https://api.github.com/repos/mrahmadt/yana/releases?per_page=100';
const MAX_BYTES = 10 * 1024 * 1024;
const Version = z.string().regex(/^\d+\.\d+\.\d+$/);

// The server's releases have tags such as server-v1.2.0; plain ones (v1.2.0) are Yana Desktop's.
const ReleaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  published_at: z.string().nullable(),
  body: z.string().nullable(),
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.url() })),
});
// yana-release.json, made by scripts/release-files.mjs.
const ManifestSchema = z.object({
  format: z.literal(1),
  version: Version,
  computers: z.object({ since: Version }),
  rules: z.object({ since: Version }),
});

// `computersSince` and `rulesSince`: the version in which the computers' image or the firewall rules last changed.
export const KnownReleaseSchema = z.object({
  version: Version,
  publishedAt: z.string(),
  notes: z.string(),
  computersSince: Version,
  rulesSince: Version,
});
export type KnownRelease = z.output<typeof KnownReleaseSchema>;

// Whether version `a` is newer than `b`.
export function isNewer(a: string, b: string): boolean {
  const [left, right] = [a, b].map((each) => each.split('.').map(Number));
  for (let at = 0; at < 3; at += 1) {
    const difference = (left?.[at] ?? 0) - (right?.[at] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

async function read(fetchImpl: typeof fetch, address: string): Promise<unknown> {
  // GitHub refuses a request without a name. Nothing about this server is sent.
  const response = await fetchImpl(address, {
    headers: { 'user-agent': 'yana' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error('The answer of GitHub is too large');
  return JSON.parse(text);
}

// The newest release of the server; null when there is none.
export async function newestRelease(fetchImpl: typeof fetch = fetch): Promise<KnownRelease | null> {
  const list = z.array(ReleaseSchema).parse(await read(fetchImpl, RELEASES));
  const [newest] = list
    .flatMap((release) => {
      const version = /^server-v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
      return version && !release.draft && !release.prerelease ? [{ release, version }] : [];
    })
    .sort((a, b) => (isNewer(a.version, b.version) ? -1 : 1));
  if (!newest) return null;
  const { release, version } = newest;
  const file = release.assets.find((asset) => asset.name === 'yana-release.json');
  if (!file) throw new Error(`Release ${version} has no yana-release.json`);
  const manifest = ManifestSchema.parse(await read(fetchImpl, file.browser_download_url));
  if (manifest.version !== version) throw new Error(`The yana-release.json of ${version} is of another version`);
  return {
    version,
    publishedAt: release.published_at ?? new Date().toISOString(),
    notes: release.body ?? '',
    computersSince: manifest.computers.since,
    rulesSince: manifest.rules.since,
  };
}
