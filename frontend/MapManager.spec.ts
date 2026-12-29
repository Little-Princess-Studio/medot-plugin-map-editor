import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { DOMWrapper, VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmAction, promptText } from '@core/services/dialogSystem';
import { exists, mkdir, readDir, readTextFile, remove, rename } from '@tauri-apps/plugin-fs';
import MapManager from './MapManager.vue';
import MapContextMenu from './MapContextMenu.vue';
import { createTestI18n } from '@core/i18n/testing';
import { safeWriteFile } from '@core/services/persistence';
import { registerPluginProjectTemplate, unregisterPluginProjectTemplate } from '@core/services/projectTemplate';
import { useProjectStore } from '@core/store/useProjectStore';

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn(), mkdir: vi.fn(), readDir: vi.fn(), readTextFile: vi.fn(), remove: vi.fn(), rename: vi.fn()
}));
vi.mock('@core/services/dialogSystem', () => ({ confirmAction: vi.fn(), promptText: vi.fn() }));
vi.mock('@core/services/persistence', () => ({ safeWriteFile: vi.fn() }));
enableAutoUnmount(afterEach);

const root = 'C:\\project\\data';
const templateId = 'transactional-test';
const layerNames = ['z0', 'z1', 'z2', 'shadow'];
const disk = new Map<string, string>();
const directories = new Set<string>();

function makeMap(tile = 1) {
  return {
    width: 2, height: 2, tileSize: 32,
    layers: layerNames.map(name => ({ name, data: [[tile, 0], [0, 0]] })),
    events: {}
  };
}

function item(wrapper: VueWrapper, name: string): DOMWrapper<Element> {
  const found = wrapper.findAll('.map-item').find(row => row.get('.name').text() === name);
  if (!found) throw new Error(`Missing map tree item: ${name}`);
  return found;
}

async function mountManager(transactional = true) {
  useProjectStore().project.templateId = transactional ? templateId : undefined;
  const wrapper = mount(MapManager, { global: { plugins: [createTestI18n()] } });
  await flushPromises();
  return wrapper;
}

async function create(wrapper: VueWrapper, name: string, folder = false) {
  await wrapper.findAll('.add-btn')[folder ? 1 : 0].trigger('click');
  await wrapper.get('.create-form input').setValue(name);
  await wrapper.get('.create-form .action-btn').trigger('click');
  // Map commands wait for native Web Crypto digests, which flushPromises does not drain.
  await vi.waitFor(() => {
    expect(wrapper.find('.create-form').exists()).toBe(false);
    const row = item(wrapper, name);
    if (!folder) expect(row.classes()).toContain('active');
  });
}

async function resizeMap(wrapper: VueWrapper, name: string) {
  await item(wrapper, name).trigger('contextmenu');
  wrapper.getComponent(MapContextMenu).vm.$emit('resize');
  await wrapper.vm.$nextTick();
  const inputs = wrapper.findAll('.resize-modal input');
  await inputs[0].setValue(3);
  await inputs[1].setValue(1);
  await wrapper.get('.resize-modal .md-dialog__actions .md-btn--primary').trigger('click');
  await vi.waitFor(() => expect(wrapper.find('.resize-modal').exists()).toBe(false));
}

async function deleteItem(wrapper: VueWrapper, name: string) {
  await item(wrapper, name).get('.md-btn--danger').trigger('click');
  await vi.waitFor(() => expect(wrapper.findAll('.name').map(node => node.text())).not.toContain(name));
}

async function drag(wrapper: VueWrapper, name: string, folder?: string) {
  await item(wrapper, name).trigger('dragstart', {
    dataTransfer: { setData: vi.fn(), effectAllowed: '' }
  });
  await (folder ? item(wrapper, folder) : wrapper.get('.map-list')).trigger('drop');
  await flushPromises();
}

function expectNoDiskMutation() {
  expect(safeWriteFile).not.toHaveBeenCalled();
  expect(mkdir).not.toHaveBeenCalled();
  expect(rename).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  disk.clear();
  directories.clear();
  directories.add(root);
  setActivePinia(createPinia());
  const store = useProjectStore();
  store.project.projectPath = 'C:\\project';
  store.project.assetConfig.dataDir = root;
  store.project.maps = { first: makeMap(1), second: makeMap(2) };
  store.currentMapId = 'first';
  store.setLastActiveMapId('first');
  registerPluginProjectTemplate({
    id: templateId, name: 'Transactional maps', description: 'Map save test template',
    scaffold: async () => { throw new Error('Unused scaffold'); },
    capabilities: { transactionalSave: true, mapLayerNames: layerNames }
  });
  for (const [id, map] of Object.entries(store.project.maps)) {
    disk.set(`${root}\\${id}.map.json`, JSON.stringify(map));
  }
  vi.mocked(confirmAction).mockResolvedValue(true);
  vi.mocked(exists).mockImplementation(async path => directories.has(String(path)) || disk.has(String(path)));
  vi.mocked(mkdir).mockImplementation(async path => { directories.add(String(path)); });
  vi.mocked(readTextFile).mockImplementation(async path => {
    const text = disk.get(String(path));
    if (text === undefined) throw new Error(`Missing test file: ${path}`);
    return text;
  });
  vi.mocked(readDir).mockImplementation(async path => {
    const prefix = `${path}\\`;
    return [...disk.keys(), ...directories].filter(file => file.startsWith(prefix) && !file.substring(prefix.length).includes('\\'))
      .map(file => ({ name: file.substring(prefix.length), isFile: disk.has(file), isDirectory: directories.has(file), isSymlink: false }));
  });
  vi.mocked(safeWriteFile).mockImplementation(async (path, content) => { disk.set(path, String(content)); });
  vi.mocked(rename).mockImplementation(async (oldPath, newPath) => {
    const content = disk.get(String(oldPath));
    if (content !== undefined) {
      disk.set(String(newPath), content);
      disk.delete(String(oldPath));
    }
  });
  vi.mocked(remove).mockImplementation(async path => { disk.delete(String(path)); });
});

afterEach(() => {
  unregisterPluginProjectTemplate(templateId);
  vi.unstubAllGlobals();
});

describe('transactional MapManager', () => {
  it('switches between authoritative store maps without saving or rereading disk', async () => {
    const wrapper = await mountManager();
    const store = useProjectStore();
    const original = store.project.maps.first;
    original.layers[0].data[0][0] = 87;
    store.activeEventId = 'selected-event';
    await item(wrapper, 'second').trigger('click');
    await item(wrapper, 'first').trigger('click');
    await flushPromises();

    expect(store.currentMapId).toBe('first');
    expect(store.project.lastActiveMapId).toBe('first');
    expect(store.activeEventId).toBeNull();
    expect(store.project.maps.first).toBe(original);
    expect(original.layers[0].data[0][0]).toBe(87);
    expect(readTextFile).not.toHaveBeenCalled();
    expect(readDir).not.toHaveBeenCalled();
    expect(exists).not.toHaveBeenCalled();
    expectNoDiskMutation();
  });

  it('renders nested store keys and imported maps while preserving the selected map', async () => {
    const store = useProjectStore();
    store.project.maps['world/town/market'] = makeMap(5);
    store.currentMapId = 'world/town/market';
    const wrapper = await mountManager();
    await item(wrapper, 'world').trigger('click');
    await item(wrapper, 'town').trigger('click');
    expect(item(wrapper, 'market').classes()).toContain('active');
    store.project.maps.imported = makeMap(9);
    store.bumpResourceVersion();
    await flushPromises();
    expect(item(wrapper, 'imported').exists()).toBe(true);
    expect(store.currentMapId).toBe('world/town/market');
    expectNoDiskMutation();
  });

  it('creates virtual folders and maps with template layer names', async () => {
    const wrapper = await mountManager();
    await create(wrapper, 'area', true);
    await item(wrapper, 'area').trigger('click');
    await create(wrapper, 'fresh');
    const store = useProjectStore();
    expect(store.currentMapId).toBe('area/fresh');
    expect(store.project.maps['area/fresh'].layers.map(layer => layer.name)).toEqual(layerNames);
    expect(item(wrapper, 'fresh').classes()).toContain('active');
    expectNoDiskMutation();
  });

  it('creates a map inside a folder with localized names and spaces', async () => {
    const wrapper = await mountManager();
    await create(wrapper, '北部 区域', true);
    await item(wrapper, '北部 区域').trigger('click');
    await create(wrapper, '城镇 广场');
    expect(useProjectStore().currentMapId).toBe('北部 区域/城镇 广场');
    expectNoDiskMutation();
  });

  it('resizes every layer in memory', async () => {
    const wrapper = await mountManager();
    await resizeMap(wrapper, 'first');
    const map = useProjectStore().project.maps.first;
    expect([map.width, map.height]).toEqual([3, 1]);
    expect(map.layers.every(layer => JSON.stringify(layer.data) === '[[1,0,0]]')).toBe(true);
    expectNoDiskMutation();
  });

  it('renames folders, nested maps, and virtual descendants in memory', async () => {
    const store = useProjectStore();
    store.project.maps['area/map'] = makeMap(3);
    store.currentMapId = 'area/map';
    const wrapper = await mountManager();
    await item(wrapper, 'area').trigger('click');
    await create(wrapper, 'empty', true);
    vi.mocked(promptText).mockResolvedValueOnce('renamed').mockResolvedValueOnce('updated');
    await item(wrapper, 'area').findAll('.md-btn--icon')[0].trigger('click');
    await flushPromises();
    expect(store.project.maps['area/map']).toBeUndefined();
    expect(store.currentMapId).toBe('renamed/map');
    expect(item(wrapper, 'empty').exists()).toBe(true);
    await item(wrapper, 'map').findAll('.md-btn--icon')[0].trigger('click');
    await flushPromises();
    expect(store.currentMapId).toBe('renamed/updated');
    expect(store.project.lastActiveMapId).toBe('renamed/updated');
    await create(wrapper, 'sibling');
    expect(store.project.maps['renamed/sibling']).toBeDefined();
    expectNoDiskMutation();
  });

  it('moves maps and virtual folder subtrees into folders and back to the root', async () => {
    const store = useProjectStore();
    store.project.maps['area/map'] = makeMap(3);
    store.currentMapId = 'area/map';
    const wrapper = await mountManager();
    await create(wrapper, 'target', true);
    await item(wrapper, 'area').trigger('click');
    await create(wrapper, 'empty', true);
    await drag(wrapper, 'area', 'target');
    expect(store.currentMapId).toBe('target/area/map');
    expect(item(wrapper, 'empty').exists()).toBe(true);
    await drag(wrapper, 'map');
    expect(store.currentMapId).toBe('map');
    expect(store.project.maps.map.layers[0].data[0][0]).toBe(3);
    await drag(wrapper, 'area');
    expect(item(wrapper, 'empty').exists()).toBe(true);
    await item(wrapper, 'empty').trigger('click');
    await create(wrapper, 'nested');
    expect(store.project.maps['area/empty/nested']).toBeDefined();
    expectNoDiskMutation();
  });

  it('honors move conflict cancellation and overwrites only after confirmation', async () => {
    const store = useProjectStore();
    store.project.maps['area/first'] = makeMap(9);
    const wrapper = await mountManager();
    vi.mocked(confirmAction).mockResolvedValueOnce(false);
    await drag(wrapper, 'first', 'area');
    expect(store.project.maps.first).toBeDefined();
    expect(store.project.maps['area/first'].layers[0].data[0][0]).toBe(9);
    await item(wrapper, 'area').trigger('click');
    await drag(wrapper, 'first', 'area');
    expect(store.project.maps.first).toBeUndefined();
    expect(store.project.maps['area/first'].layers[0].data[0][0]).toBe(1);
    expect(store.currentMapId).toBe('area/first');
    expectNoDiskMutation();
  });

  it('moves a folder into a sibling whose name shares its prefix', async () => {
    const store = useProjectStore();
    store.project.maps['area/map'] = makeMap(3);
    const wrapper = await mountManager();
    await create(wrapper, 'area2', true);
    await drag(wrapper, 'area', 'area2');
    expect(store.project.maps['area2/area/map']).toBeDefined();
    expect(store.project.maps['area/map']).toBeUndefined();
    expectNoDiskMutation();
  });

  it('preserves the source when moving a nested same-name folder over its ancestor', async () => {
    const store = useProjectStore();
    store.project.maps = { 'area/area/map': makeMap(3), 'area/replaced': makeMap(8) };
    store.currentMapId = 'area/area/map';
    const wrapper = await mountManager();
    await item(wrapper, 'area').trigger('click');
    const nested = wrapper.findAll('.map-item').filter(row => row.get('.name').text() === 'area')[1];
    await nested.trigger('dragstart', { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
    await wrapper.get('.map-list').trigger('drop');
    await flushPromises();
    expect(store.project.maps['area/map'].layers[0].data[0][0]).toBe(3);
    expect(Object.keys(store.project.maps)).toEqual(['area/map']);
    expect(store.currentMapId).toBe('area/map');
    expectNoDiskMutation();
  });

  it('deletes maps and virtual descendants without resurrecting old disk files', async () => {
    const wrapper = await mountManager();
    const store = useProjectStore();
    await create(wrapper, 'area', true);
    await item(wrapper, 'area').trigger('click');
    await create(wrapper, 'empty', true);
    await create(wrapper, 'fresh');
    await deleteItem(wrapper, 'area');
    expect(store.project.maps['area/fresh']).toBeUndefined();
    expect(wrapper.findAll('.name').map(node => node.text())).not.toContain('area');
    await deleteItem(wrapper, 'first');
    await deleteItem(wrapper, 'second');
    store.bumpResourceVersion();
    await flushPromises();
    expect(store.project.maps).toEqual({});
    expect(store.currentMapId).toBe('');
    expect(wrapper.findAll('.map-item')).toHaveLength(0);
    expect(disk.size).toBe(2);
    expectNoDiskMutation();
  });

  it('creates a map with declared layers when the store starts empty', async () => {
    useProjectStore().project.maps = {};
    const wrapper = await mountManager();
    expect(wrapper.findAll('.map-item')).toHaveLength(0);
    await create(wrapper, 'first');
    expect(useProjectStore().project.maps.first.layers.map(layer => layer.name)).toEqual(layerNames);
    expectNoDiskMutation();
  });
});

describe('non-transactional MapManager', () => {
  it('still saves the current map and reads the selected map from disk', async () => {
    const wrapper = await mountManager(false);
    vi.mocked(safeWriteFile).mockClear();
    vi.mocked(readTextFile).mockClear();
    useProjectStore().project.maps.first.layers[0].data[0][0] = 71;
    await item(wrapper, 'second').trigger('click');
    await flushPromises();
    expect(safeWriteFile).toHaveBeenCalledWith(`${root}\\first.map.json`, expect.stringContaining('71'), root);
    expect(readTextFile).toHaveBeenCalledWith(`${root}\\second.map.json`);
    expect(useProjectStore().currentMapId).toBe('second');
  });

  it('still writes resized maps, creates maps with default layers, and creates native folders', async () => {
    const wrapper = await mountManager(false);
    await resizeMap(wrapper, 'first');
    expect(JSON.parse(disk.get(`${root}\\first.map.json`) ?? '{}')).toMatchObject({ width: 3, height: 1 });
    await create(wrapper, 'fresh');
    const fresh = JSON.parse(disk.get(`${root}\\fresh.map.json`) ?? '{}');
    expect(fresh.layers.map((layer: { name: string }) => layer.name)).toEqual(['Background', 'Foreground']);
    await create(wrapper, 'folder', true);
    expect(mkdir).toHaveBeenCalledWith(`${root}\\folder`);
  });

  it('still renames and deletes native map files', async () => {
    const wrapper = await mountManager(false);
    vi.mocked(promptText).mockResolvedValue('renamed');
    await item(wrapper, 'first').findAll('.md-btn--icon')[0].trigger('click');
    await flushPromises();
    expect(rename).toHaveBeenCalledWith(`${root}\\first.map.json`, `${root}\\renamed.map.json`);
    await deleteItem(wrapper, 'renamed');
    expect(remove).toHaveBeenCalledWith(`${root}\\renamed.map.json`, { recursive: false });
  });
});
