import type { PluginManifest } from '@core/plugins/types';
import { pluginRegistry } from '@core/plugins/core/PluginRegistry';
import MapEditorWorkspace from './MapEditorWorkspace.vue';

export const manifest: PluginManifest = {
  id: 'medot-plugin-map-editor',
  name: 'Medot Official Map Editor',
  version: '0.1.0',
  author: 'Medot Team',
  category: 'custom',
  description: 'Tile map, layer, tileset palette, and event placement workspace.',
  contributes: {
    workspaces: [
      {
        id: 'map',
        label: 'Map Editor',
        order: 10,
        icon: 'svg:M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2V5z M9 3v16 M15 5v16',
        component: 'MapEditorWorkspace'
      }
    ]
  }
};

export default function registerOfficialMapEditor(): boolean {
  if (pluginRegistry.getPlugin(manifest.id)) return true;
  return pluginRegistry.register(
    manifest,
    new Map([['MapEditorWorkspace', MapEditorWorkspace]]),
    new Map()
  );
}
