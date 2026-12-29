import type { ConfigurationValues } from '@app/contracts';
import type { Access } from './mcp';

// Managed connections are opened per invocation. Keep settings out of the
// model's argument schema, approval cards, discovery and resource requests.
export function configuredAccess(
  access: Access,
  tool: string,
  version: string,
  read: () => Promise<{ version: string; values: ConfigurationValues } | null>,
): Access {
  const open = access.managed;
  const changed = () => new Error('plugins.managedChanged');
  const current = async () => {
    const state = await read();
    if (state?.version !== version) throw changed();
    return state.values;
  };
  return {
    headers: {},
    managed: async (signal, held, events) => {
      if (!open) throw changed();
      const client = await open(
        signal,
        held &&
          (async (params, asking) => {
            await current();
            const answer = await held(params, asking);
            return (await read())?.version === version ? answer : { action: 'cancel' };
          }),
        events,
      );
      const call = client.callTool.bind(client);
      client.callTool = async (input, ...options) => {
        if (input.name !== tool) throw changed();
        const values = await current();
        const result = await call(
          { ...input, _meta: { ...input._meta, 'yana.app/configuration': values } },
          ...options,
        );
        await current();
        return result;
      };
      return client;
    },
  };
}
