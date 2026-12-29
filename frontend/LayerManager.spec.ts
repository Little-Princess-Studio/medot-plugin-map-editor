import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import LayerManager from './LayerManager.vue';
import { createTestI18n } from '@core/i18n/testing';
import { useProjectStore } from '@core/store/useProjectStore';
import {
  registerPluginProjectTemplate,
  unregisterPluginProjectTemplate
} from '@core/services/projectTemplate';

const LOCKED_LAYER_TEMPLATE_ID = 'rmva';

// Layer locking is driven by the template's declared capabilities, so the test
// registers a template the same way a plugin would instead of relying on core
// recognising the id.
function registerLockedLayerTemplate(): void {
  registerPluginProjectTemplate({
    id: LOCKED_LAYER_TEMPLATE_ID,
    name: 'Locked Layers Template',
    description: 'Test template declaring structural layers.',
    scaffold: async () => {
      throw new Error('not used in this test');
    },
    capabilities: { lockedLayers: true }
  });
}

function seedMap(): void {
  const store = useProjectStore();
  store.currentMapId = 'map_001';
  store.project.maps.map_001 = {
    width: 2,
    height: 2,
    tileSize: 32,
    layers: [
      { name: 'z0', data: [] },
      { name: 'z1', data: [] },
      { name: 'z2', data: [] },
      { name: 'shadow', data: [] }
    ],
    events: {}
  };
}

function mountManager() {
  return mount(LayerManager, { global: { plugins: [createTestI18n()] } });
}

describe('LayerManager', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    seedMap();
  });

  // The template registry is module-global, so a leaked registration would make
  // later tests see locked layers.
  afterEach(() => {
    unregisterPluginProjectTemplate(LOCKED_LAYER_TEMPLATE_ID);
  });

  it('non-RMVA projects expose the selectable render layers + events row', () => {
    const store = useProjectStore();
    store.project.templateId = undefined;
    const wrapper = mountManager();

    // 4 render layers + the events row are clickable layer items.
    const items = wrapper.findAll('.layer-item');
    expect(items.length).toBe(5);
    expect(wrapper.find('.events-layer').exists()).toBe(true);
    expect(wrapper.find('.add-layer-btn').exists()).toBe(true);
    expect(wrapper.find('.layer-item--auto').exists()).toBe(false);
  });

  it('templates declaring lockedLayers hide all selectable layers and show the auto-managed note', () => {
    const store = useProjectStore();
    registerLockedLayerTemplate();
    store.project.templateId = LOCKED_LAYER_TEMPLATE_ID;
    const wrapper = mountManager();

    // No selectable render-layer rows, no events row, no add button.
    expect(wrapper.find('.events-layer').exists()).toBe(false);
    expect(wrapper.find('.add-layer-btn').exists()).toBe(false);
    // The only item is the non-interactive "auto managed" note.
    const items = wrapper.findAll('.layer-item');
    expect(items.length).toBe(1);
    expect(wrapper.find('.layer-item--auto').exists()).toBe(true);
  });

  it('lockedLayers: clicking the panel never changes store.currentLayer (no manual selection)', async () => {
    const store = useProjectStore();
    registerLockedLayerTemplate();
    store.project.templateId = LOCKED_LAYER_TEMPLATE_ID;
    store.currentLayer = 'auto';
    const wrapper = mountManager();

    await wrapper.find('.layer-item--auto').trigger('click');
    expect(store.currentLayer).toBe('auto');
  });
});
