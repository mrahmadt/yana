import { usePlugins } from './data';
import { PluginIcon } from './parts';

// The logo of one of the person's plugins as it is now; its first letter for one that they no longer have.
export function OwnPluginIcon({ plugin }: { plugin: { id: string; name: string } }) {
  const icon = usePlugins().data?.find(({ id }) => id === plugin.id)?.icon;
  return <PluginIcon plugin={{ ...plugin, icon }} small />;
}
