import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { h, markRaw, nextTick, type Component, type FunctionalComponent } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EditorLayout from './MapEditorWorkspace.vue';
import { createTestI18n } from '@core/i18n/testing';
import { pluginRegistry } from '@core/plugins/core/PluginRegistry';
import type { LoadedPlugin } from '@core/plugins/types';
import { usePluginStore } from '@core/store/usePluginStore';
import { useProjectStore } from '@core/store/useProjectStore';

vi.mock('./TilesetPalette.vue', () => ({
  default: { name: 'TilesetPalette', template: '<div data-testid="tileset-palette" />' }
}));

vi.mock('./LayerManager.vue', () => ({
  default: { name: 'LayerManager', template: '<div data-testid="layer-manager" />' }
}));

vi.mock('./MapManager.vue', () => ({
  default: { name: 'MapManager', template: '<div data-testid="map-manager" />' }
}));

vi.mock('./MapEditor.vue', () => ({
  default: { name: 'MapEditor', template: '<div data-editor="builtin-map" />' }
}));

vi.mock('@core/components/EventLogicEditor.vue', () => ({
  default: {
    name: 'EventLogicEditor',
    props: { eventId: { type: String, required: true } },
    emits: ['close'],
    template: '<div data-editor="builtin-event" :data-event-id="eventId" />'
  }
}));

const PluginMapEditor: FunctionalComponent = () => h('div', { 'data-plugin-editor': 'map' });

// Declares `eventId` as a real prop so Vue maps the template's kebab-case
// `:event-id` onto it, the same way the actual plugin editors do via
// defineProps. Without the declaration it would only ever arrive as a raw
// fallthrough attribute.
const PluginEventEditor: FunctionalComponent<{ eventId: string }> = (props) => h('div', {
  'data-plugin-editor': 'event',
  'data-event-id': props.eventId
});
PluginEventEditor.props = { eventId: { type: String, required: true } };


function makeSurfacePlugin(): LoadedPlugin {
  const components = new Map<string, Component>();
  components.set('PluginMapEditor', markRaw(PluginMapEditor));
  components.set('PluginEventEditor', markRaw(PluginEventEditor));

  return {
    id: 'surface-test-plugin',
    name: 'Surface Test Plugin',
    version: '1.0.0',
    author: 'Medot Test Suite',
    category: 'custom',
    contributes: {
      editorSurfaces: [
        { id: 'test-map-editor', target: 'map-editor', component: 'PluginMapEditor' },
        { id: 'test-event-editor', target: 'event-editor', component: 'PluginEventEditor' }
      ]
    },
    components,
    serializers: new Map()
  };
}

describe('EditorLayout editor surface registry integration', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    pluginRegistry.clear();
  });

  afterEach(() => {
    pluginRegistry.clear();
  });

  it.each(['evt_builtin', 'map1-ev7-p0'])(
    'mounts built-in editors for event id %s when no plugin contributes surfaces',
    (eventId) => {
      const projectStore = useProjectStore();
      projectStore.activeEventId = eventId;

      const wrapper = mount(EditorLayout, { global: { plugins: [createTestI18n()] } });

      expect(wrapper.find('[data-editor="builtin-map"]').exists()).toBe(true);
      expect(wrapper.find('[data-editor="builtin-event"]').exists()).toBe(true);
      expect(wrapper.find('[data-editor="builtin-event"]').attributes('data-event-id')).toBe(eventId);
      expect(wrapper.find('[data-plugin-editor]').exists()).toBe(false);
    }
  );

  it('contains no RMVA-specific routing knowledge', () => {
    const source = readFileSync(join(process.cwd(), 'vendor', 'medot-plugin-map-editor', 'frontend', 'MapEditorWorkspace.vue'), 'utf8');

    expect(source.toLowerCase()).not.toContain('rmva');
  });

  it('mounts plugin editor surface contributions instead of built-ins', () => {
    const pluginStore = usePluginStore();
    const projectStore = useProjectStore();
    projectStore.activeEventId = 'evt_plugin';

    expect(pluginStore.registerPlugin(makeSurfacePlugin())).toBe(true);

    const wrapper = mount(EditorLayout, { global: { plugins: [createTestI18n()] } });

    expect(wrapper.find('[data-plugin-editor="map"]').exists()).toBe(true);
    expect(wrapper.find('[data-plugin-editor="event"]').exists()).toBe(true);
    expect(wrapper.find('[data-plugin-editor="event"]').attributes('data-event-id')).toBe('evt_plugin');
    expect(wrapper.find('[data-editor="builtin-map"]').exists()).toBe(false);
    expect(wrapper.find('[data-editor="builtin-event"]').exists()).toBe(false);
  });

  it('returns to built-in editors after unregistering a surface contribution plugin', async () => {
    const pluginStore = usePluginStore();
    const projectStore = useProjectStore();
    projectStore.activeEventId = 'evt_unregister';

    expect(pluginStore.registerPlugin(makeSurfacePlugin())).toBe(true);
    const wrapper = mount(EditorLayout, { global: { plugins: [createTestI18n()] } });
    expect(wrapper.find('[data-plugin-editor="map"]').exists()).toBe(true);

    expect(pluginStore.unregisterPlugin('surface-test-plugin')).toBe(true);
    await nextTick();

    expect(wrapper.find('[data-plugin-editor]').exists()).toBe(false);
    expect(wrapper.find('[data-editor="builtin-map"]').exists()).toBe(true);
    expect(wrapper.find('[data-editor="builtin-event"]').exists()).toBe(true);
  });
});
