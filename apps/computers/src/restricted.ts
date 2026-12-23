import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Docker } from './docker';
import { freeSubnet, IMAGE, LABEL } from './names';

// Whether the server's rules (scripts/restrict-computers.sh) keep a computer off the server and its private network.
// A container on a network like a computer's tries two listeners, which answer the server itself: one on the server,
// and one in a container that publishes its port. It must reach neither, and it must reach the internet.
export type Proof = 'restricted' | 'reached' | 'no-internet' | 'no-listener';

const SITES = ['https://example.com', 'https://www.cloudflare.com', 'https://www.google.com'];

export async function proveRestricted(docker: Docker, installation: string): Promise<Proof> {
  const network = `yana-proof-${installation}`;
  const names = { server: `${network}-server`, published: `${network}-published`, computer: `${network}-computer` };
  const Labels = { [LABEL.installation]: installation };

  const clean = async () => {
    for (const name of Object.values(names)) await docker.call('DELETE', `/containers/${name}?force=1`).catch(() => {});
    await docker.call('DELETE', `/networks/${network}`).catch(() => {});
  };
  const run = async (name: string, Entrypoint: string[], HostConfig: object, rest: object = {}) => {
    await docker.call('POST', `/containers/create?name=${name}`, {
      Image: IMAGE,
      Entrypoint,
      Labels,
      HostConfig,
      WorkingDir: '/mnt',
      ...rest,
    });
    await docker.call('POST', `/containers/${name}/start`);
  };
  const reaches = async (name: string, url: string, seconds: number) =>
    (await docker.exec(name, ['curl', '-s', '-o', '/dev/null', '-m', String(seconds), url])).code === 0;

  await clean();
  try {
    const all = await docker.call<{ IPAM: { Config: { Subnet?: string }[] | null } }[]>('GET', '/networks');
    const subnet = freeSubnet(all.flatMap((each) => (each.IPAM.Config ?? []).map((config) => config.Subnet ?? '')));
    if (!subnet) return 'no-listener';
    // The server's own address on this network.
    const gateway = subnet.replace(/(\d+)\/\d+$/, (_, last) => String(Number(last) + 1));
    await docker.call('POST', '/networks/create', {
      Name: network,
      Driver: 'bridge',
      IPAM: { Config: [{ Subnet: subnet, Gateway: gateway }] },
      // The start of the name is what the rules match, as every computer's (names.ts).
      Options: { 'com.docker.network.bridge.name': `yana-cp${installation.slice(-8)}` },
      Labels,
    });
    const port = randomInt(20_000, 32_000);
    const listen = (at: string, on: number) => [
      'timeout',
      '150',
      'python3',
      '-m',
      'http.server',
      '--bind',
      at,
      String(on),
    ];
    await run(names.server, listen(gateway, port), { NetworkMode: 'host' });
    await run(
      names.published,
      listen('0.0.0.0', 8000),
      { NetworkMode: 'bridge', PortBindings: { '8000/tcp': [{ HostIp: gateway, HostPort: String(port + 1) }] } },
      { ExposedPorts: { '8000/tcp': {} } },
    );
    await run(names.computer, ['sleep', '120'], { NetworkMode: network });

    const listeners = [`http://${gateway}:${port}`, `http://${gateway}:${port + 1}`];
    for (const url of listeners) {
      let answers = false;
      for (let poll = 0; poll < 20 && !answers; poll++) {
        answers = await reaches(names.server, url, 2);
        if (!answers) await sleep(250);
      }
      if (!answers) return 'no-listener';
    }
    const reached = await Promise.all(listeners.map((url) => reaches(names.computer, url, 3)));
    if (reached.includes(true)) return 'reached';
    const online = await Promise.all(SITES.map((url) => reaches(names.computer, url, 10)));
    return online.includes(true) ? 'restricted' : 'no-internet';
  } finally {
    await clean();
  }
}
