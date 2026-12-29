<script setup lang="ts">
import { ref, onMounted, computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useProjectStore } from '@core/store/useProjectStore';
import { readDir, mkdir, exists } from '@tauri-apps/plugin-fs';
import { confirmAction, promptText } from '@core/services/dialogSystem';
import MapContextMenu from './MapContextMenu.vue';
import { safeWriteFile } from '@core/services/persistence';
import { getTemplateCapabilities } from '@core/services/projectTemplate';
import { prepareMapCreation, prepareMapResize, prepareMapDeletion } from '@core/services/mapCommands';
import { prepareMapTreeChange } from '@core/services/mapTreeCommands';
import { mapFolderSnapshot, prepareMapFolderChange, removeProjectMapEntry, renameProjectMapEntry } from '@core/services/mapFolderCommands';
import type { MapTreeChange } from '@core/services/mapTreeCommands';
import { contentRevision } from '@core/agent/editOperations';
import { selectProjectMap } from '@core/services/mapSelection';
import { mapFolderExpansionRevision, readExpandedMapFolders as getExpandedDirs, saveExpandedMapFolders as saveExpandedDirs } from '@core/services/mapFolderExpansion';

const { t } = useI18n();
const store = useProjectStore();

interface MapNode {
    id: string;
    name: string;
    type: 'dir' | 'file';
    path: string;
    relPath: string;
    depth: number;
    isOpen: boolean;
    children: MapNode[];
}

const mapTree = ref<MapNode[]>([]);
const activeDir = ref<string>(''); // Default to dataDir on load

// For creation forms
const isCreatingMap = ref(false);
const newMapName = ref('');

const isCreatingFolder = ref(false);
const newFolderName = ref('');

const dataDir = computed(() => store.project.assetConfig?.dataDir);
const capabilities = computed(() => getTemplateCapabilities(store.project.templateId));
const transactional = computed(() => capabilities.value.transactionalSave === true);
const virtualFolders = computed(() => new Set(store.project.mapFolders ?? []));

// Context menu state
const contextMenu = ref({
  show: false,
  x: 0,
  y: 0,
  node: null as MapNode | null
});

// Resize modal state
const resizeModal = ref({
  show: false,
  node: null as MapNode | null,
  width: 20,
  height: 15
});

const closeContextMenu = () => {
  contextMenu.value.show = false;
  contextMenu.value.node = null;
};

const handleContextMenuRename = () => {
  if (contextMenu.value.node) {
    renameNode(contextMenu.value.node);
  }
  closeContextMenu();
};

const handleContextMenuDelete = () => {
  if (contextMenu.value.node) {
    deleteNode(contextMenu.value.node);
  }
  closeContextMenu();
};

const handleContextMenuResize = () => {
  if (contextMenu.value.node && contextMenu.value.node.type === 'file') {
    const mapData = store.project.maps[contextMenu.value.node.id];
    if (mapData) {
      resizeModal.value.node = contextMenu.value.node;
      resizeModal.value.width = mapData.width;
      resizeModal.value.height = mapData.height;
      resizeModal.value.show = true;
    }
  }
  closeContextMenu();
};

const handleMapContextMenu = (e: MouseEvent, node: MapNode) => {
    e.stopPropagation();
    contextMenu.value.x = e.clientX;
    contextMenu.value.y = e.clientY;
    contextMenu.value.node = node;
    contextMenu.value.show = true;
};

const closeResizeModal = () => {
  resizeModal.value.show = false;
  resizeModal.value.node = null;
};

const applyResize = async () => {
  if (!resizeModal.value.node || !dataDir.value) return;
  
  const node = resizeModal.value.node;
  const mapData = store.project.maps[node.id];
  if (!mapData) return;
  
  const newWidth = Math.max(1, Math.min(100, resizeModal.value.width));
  const newHeight = Math.max(1, Math.min(100, resizeModal.value.height));
  
  const resize = await prepareMapResize({ id: node.id, width: newWidth, height: newHeight, expectedRevision: await contentRevision(mapData) });
  await resize.apply();

  if (transactional.value) {
    closeResizeModal();
    return;
  }
  
  // Save to file
  try {
    const filePath = node.path;
    await safeWriteFile(filePath, JSON.stringify(mapData, null, 2), dataDir.value);
  } catch (e) {
    console.error('Failed to save resized map:', e);
  }
  
  closeResizeModal();
};


// Build tree recursively
const buildTree = async (dirPath: string, relBasePath: string, depth: number): Promise<MapNode[]> => {
    if (!(await exists(dirPath))) return [];
    const entries = await readDir(dirPath);
    const nodes: MapNode[] = [];

    // Sort: directories first, then files
    entries.sort((a, b) => {
        if (a.isDirectory && !b.isDirectory) return -1;
        if (!a.isDirectory && b.isDirectory) return 1;
        return (a.name || '').localeCompare(b.name || '');
    });

    for (const entry of entries) {
        if (!entry.name) continue;
        const fullPath = `${dirPath}\\${entry.name}`;
        const relPath = relBasePath ? `${relBasePath}/${entry.name}` : entry.name;

        if (entry.isDirectory) {
            // Check in-memory first, then localStorage for persisted state
            const existing = findNodeByPath(mapTree.value, fullPath);
            const expandedDirs = getExpandedDirs();
            const isOpen = existing ? existing.isOpen : expandedDirs.has(relPath);

            nodes.push({
                id: relPath, // relative path from data directory
                name: entry.name,
                type: 'dir',
                path: fullPath,
                relPath: relPath,
                depth,
                isOpen,
                children: await buildTree(fullPath, relPath, depth + 1)
            });
        } else if (entry.isFile && entry.name.endsWith('.map.json')) {
            const mapId = entry.name.replace('.map.json', '');
            const idPath = relBasePath ? `${relBasePath}/${mapId}` : mapId;
            nodes.push({
                id: idPath,
                name: mapId,
                type: 'file',
                path: fullPath,
                relPath: relPath,
                depth,
                isOpen: false,
                children: []
            });
        }
    }
    return nodes;
};

const findNodeByPath = (nodes: MapNode[], path: string): MapNode | null => {
    for (const n of nodes) {
        if (n.path === path) return n;
        if (n.children && n.children.length > 0) {
            const found = findNodeByPath(n.children, path);
            if (found) return found;
        }
    }
    return null;
};

const flattenNodes = (nodes: MapNode[]): MapNode[] => {
    return nodes.reduce((acc, node) => {
        acc.push(node);
        if (node.isOpen && node.children) {
            acc.push(...flattenNodes(node.children));
        }
        return acc;
    }, [] as MapNode[]);
};

const visibleNodes = computed(() => flattenNodes(mapTree.value));

const buildStoreTree = (relBasePath = '', depth = 0): MapNode[] => {
    const prefix = relBasePath ? `${relBasePath}/` : '';
    const folders = new Set<string>();
    const files: string[] = [];
    for (const id of Object.keys(store.project.maps)) {
        if (!id.startsWith(prefix)) continue;
        const remaining = id.substring(prefix.length);
        const slash = remaining.indexOf('/');
        if (slash === -1) files.push(remaining);
        else folders.add(remaining.substring(0, slash));
    }
    for (const folder of virtualFolders.value) {
        if (folder.startsWith(prefix)) {
            const remaining = folder.substring(prefix.length);
            if (remaining) folders.add(remaining.split('/')[0]);
        }
    }
    const expanded = getExpandedDirs();
    return [
        ...[...folders].sort((a, b) => a.localeCompare(b)).map(name => {
            const id = prefix + name;
            const path = `${dataDir.value}\\${id.replace(/\//g, '\\')}`;
            return {
                id, name, type: 'dir' as const, path, relPath: id, depth,
                isOpen: findNodeByPath(mapTree.value, path)?.isOpen ?? expanded.has(id),
                children: buildStoreTree(id, depth + 1)
            };
        }),
        ...files.sort((a, b) => a.localeCompare(b)).map(name => {
            const id = prefix + name;
            return {
                id, name, type: 'file' as const,
                path: `${dataDir.value}\\${id.replace(/\//g, '\\')}.map.json`,
                relPath: `${id}.map.json`, depth, isOpen: false, children: []
            };
        })
    ];
};

const organizeMapNodes = (nodes: MapNode[]): MapNode[] => {
    const files = new Map<string, MapNode>();
    const collect = (children: MapNode[]) => {
        for (const node of children) {
            if (node.type === 'file') files.set(node.id, node);
            collect(node.children);
        }
    };
    collect(nodes);
    for (const [id, node] of files) {
        const map = store.project.maps[id];
        node.name = map.name ?? node.name;
        node.isOpen = findNodeByPath(mapTree.value, node.path)?.isOpen ?? map.expanded ?? false;
        const parent = map.parentId ? files.get(map.parentId) : undefined;
        if (parent && parent !== node) parent.children.push(node);
    }
    const arrange = (children: MapNode[], depth: number): MapNode[] => children
        .filter(node => node.type === 'dir' || !files.has(store.project.maps[node.id]?.parentId ?? ''))
        .sort((a, b) => (store.project.maps[a.id]?.order ?? 0) - (store.project.maps[b.id]?.order ?? 0))
        .map(node => {
            node.depth = depth;
            node.children = arrangeChildren(node.children, depth + 1);
            return node;
        });
    const arrangeChildren = (children: MapNode[], depth: number): MapNode[] => children
        .sort((a, b) => (store.project.maps[a.id]?.order ?? 0) - (store.project.maps[b.id]?.order ?? 0))
        .map(node => {
            node.depth = depth;
            node.children = node.type === 'dir' ? arrange(node.children, depth + 1) : arrangeChildren(node.children, depth + 1);
            return node;
        });
    return arrange(nodes, 0);
};

const loadMapFiles = async () => {
    if (!dataDir.value) return;

    if (transactional.value) {
        if (!activeDir.value) activeDir.value = dataDir.value;
        mapTree.value = organizeMapNodes(buildStoreTree());
        const ids = Object.keys(store.project.maps);
        const selectedId = ids.includes(store.currentMapId) ? store.currentMapId
            : ids.find(id => id === store.project.lastActiveMapId) ?? ids[0];
        if (selectedId) {
            if (selectedId !== store.currentMapId) store.activeEventId = null;
            store.currentMapId = selectedId;
            store.setLastActiveMapId(selectedId);
        } else {
            store.currentMapId = '';
            store.activeEventId = null;
            store.setLastActiveMapId('');
        }
        return;
    }

    try {
        if (!(await exists(dataDir.value))) {
            await mkdir(dataDir.value, { recursive: true });
        }
        if (!activeDir.value || activeDir.value === '') {
            activeDir.value = dataDir.value;
        }

        mapTree.value = await buildTree(dataDir.value, '', 0);

        // Clean up stale expanded dirs from localStorage
        const allNodes = flattenNodes(mapTree.value);
        const existingDirPaths = new Set(allNodes.filter(n => n.type === 'dir').map(n => n.relPath));
        const saved = getExpandedDirs();
        let changed = false;
        for (const p of saved) {
            if (!existingDirPaths.has(p)) {
                saved.delete(p);
                changed = true;
            }
        }
        if (changed) saveExpandedDirs(saved);

        const allFiles = allNodes.filter(n => n.type === 'file');

        // Try to load last active map first
        const lastActiveMapId = store.project.lastActiveMapId;
        const lastActiveMap = lastActiveMapId ? allFiles.find(m => m.id === lastActiveMapId) : null;

        if (lastActiveMap) {
            // Load the last active map
            await selectMap(lastActiveMap);
        } else if (allFiles.length > 0) {
            // Fallback to first map if last active is not available
            await selectMap(allFiles[0]);
        } else if (allFiles.length === 0) {
            // No maps exist, create a default one
            await createMap('map_001');
        }
    } catch (e) {
        console.error("Failed to load maps from data dir:", e);
    }
};

const saveCurrentMap = async () => {
    if (transactional.value) return;
    if (!dataDir.value || !store.currentMapId) return;
    const mapData = store.project.maps[store.currentMapId];
    if (mapData) {
        const combined = store.currentMapId.replace(/\//g, '\\');
        const filePath = `${dataDir.value}\\${combined}.map.json`;
        try {
            await safeWriteFile(filePath, JSON.stringify(mapData, null, 2), dataDir.value);
        } catch (e) {
            console.error("Failed to save map", e);
        }
    }
};

const selectMap = async (meta: MapNode) => {
    try {
        await selectProjectMap(meta.id);
    } catch (e) {
        console.error("Failed to load map:", e);
    }
};

const toggleDir = (node: MapNode) => {
    node.isOpen = !node.isOpen;
    if (node.type === 'dir') activeDir.value = node.path;
    else store.project.maps[node.id].expanded = node.isOpen;

    // Persist expanded state
    const expanded = getExpandedDirs();
    if (node.isOpen) {
        expanded.add(node.relPath);
    } else {
        expanded.delete(node.relPath);
    }
    saveExpandedDirs(expanded);
};

// --- DRAG AND DROP LOGIC ---
let draggedNode: MapNode | null = null;
let dragRevision: ReturnType<typeof captureTreeRevision> | null = null;
const dragOverPath = ref<string>('');

const captureTreeRevision = () => ({ project: store.project, snapshot: JSON.stringify(store.project.maps), folders: JSON.stringify(store.project.mapFolders ?? []) });
type TreeAction = Omit<Extract<MapTreeChange, { action: 'rename' }>, 'id' | 'kind'>
    | Omit<Extract<MapTreeChange, { action: 'move' }>, 'id' | 'kind'>
    | Omit<Extract<MapTreeChange, { action: 'reparent' }>, 'id' | 'kind'>;

const changeStoreNode = async (node: MapNode, action: TreeAction, capture: ReturnType<typeof captureTreeRevision> | null, conflictMessage?: string): Promise<'applied' | 'cancelled' | 'rejected'> => {
    if (!capture) return 'rejected';
    try {
        if (capture.project !== store.project || capture.folders !== JSON.stringify(store.project.mapFolders ?? [])) return 'rejected';
        const prepared = await prepareMapTreeChange({ ...action, id: node.id,
            kind: node.type === 'dir' ? 'folder' : 'map', expectedSnapshot: capture.snapshot }, {
            confirmReplacement: conflictMessage ? () => confirmAction(conflictMessage, t('map.manager.fileConflictTitle')) : undefined,
            onFolderRelocated(from, to) {
                const remap = (id: string) => id === from || id.startsWith(`${from}/`) ? to + id.slice(from.length) : id;
                saveExpandedDirs(new Set([...getExpandedDirs()].map(remap)));
                const oldPath = `${dataDir.value}\\${from.replace(/\//g, '\\')}`;
                if (activeDir.value === oldPath || activeDir.value.startsWith(`${oldPath}\\`)) {
                    activeDir.value = `${dataDir.value}\\${to.replace(/\//g, '\\')}` + activeDir.value.slice(oldPath.length);
                }
            }
        });
        if (!prepared) return 'cancelled';
        await prepared.apply();
        await loadMapFiles();
        return 'applied';
    } catch (error) {
        console.error('Failed to change map tree:', error);
        return 'rejected';
    }
};

const onNodeDragStart = (e: DragEvent, node: MapNode) => {
    if (!e.dataTransfer) return;
    console.log('Drag Start:', node.name);

    draggedNode = node;
    dragRevision = transactional.value ? captureTreeRevision() : null;
    e.dataTransfer.effectAllowed = 'move';
    // Vital for WebView2: must have data set
    e.dataTransfer.setData('text/plain', node.path);

    // Optional: add a class for styling
    (e.target as HTMLElement).classList.add('is-dragging');
};

const onNodeDragEnd = (e: DragEvent) => {
    (e.target as HTMLElement).classList.remove('is-dragging');
    dragOverPath.value = '';
    // do NOT null draggedNode here immediately, let drop handle it first if needed 
    // actually, drop fires before dragend, so it is safe.
};

const onNodeDragEnter = (node: MapNode) => {
    if (!draggedNode || draggedNode.path === node.path) return;

    // Only highlight if it's a valid target folder
    if ((node.type === 'dir' && !node.path.startsWith(`${draggedNode.path}\\`))
        || (transactional.value && node.type === 'file' && draggedNode.type === 'file'
            && store.project.maps[draggedNode.id]?.parentId !== undefined)) {
        dragOverPath.value = node.path;
    } else {
        dragOverPath.value = ''; // Clear if moving over a file or invalid folder
    }
};

const onNodeDragOver = (e: DragEvent) => {
    // We MUST preventDefault to allow drop
    e.preventDefault();
    if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'move';
    }
    return false;
};

const onNodeDrop = async (e: DragEvent, targetNode: MapNode) => {
    e.stopPropagation();
    e.preventDefault();
    dragOverPath.value = '';

    const nodeToMove = draggedNode;
    draggedNode = null;
    const capture = dragRevision;
    dragRevision = null;

    if (!nodeToMove || !dataDir.value || nodeToMove.path === targetNode.path) return;
    if (targetNode.type !== 'dir') {
        if (transactional.value && nodeToMove.type === 'file' && store.project.maps[nodeToMove.id]?.parentId !== undefined
            && await changeStoreNode(nodeToMove, { action: 'reparent', parentId: targetNode.id }, capture) === 'applied') {
            const target = findNodeByPath(mapTree.value, targetNode.path);
            if (target) target.isOpen = true;
        }
        return;
    }
    if (nodeToMove.type === 'dir' && targetNode.path.startsWith(`${nodeToMove.path}\\`)) return;

    let slashIdx = nodeToMove.path.lastIndexOf('\\');
    if (slashIdx === -1) slashIdx = nodeToMove.path.lastIndexOf('/');
    const fileName = nodeToMove.path.substring(slashIdx + 1);
    const newPath = targetNode.path + '\\' + fileName;

    if (nodeToMove.path === newPath) return;

    if (transactional.value) {
        const result = await changeStoreNode(nodeToMove, { action: 'move', destinationId: `${targetNode.id}/${nodeToMove.id.split('/').pop()}` }, capture,
            t('map.manager.fileConflictInFolder', { name: fileName, folderName: targetNode.name }));
        if (result === 'rejected') return;
        const target = findNodeByPath(mapTree.value, targetNode.path);
        if (target) target.isOpen = true;
        return;
    }

    try {
        // Check for same-name conflict
        if (await exists(newPath)) {
            const overwrite = await confirmAction(t('map.manager.fileConflictInFolder', { name: fileName, folderName: targetNode.name }), t('map.manager.fileConflictTitle'));
            if (!overwrite) return;
            await removeProjectMapEntry(newPath, { recursive: nodeToMove.type === 'dir' });
        }
        await renameProjectMapEntry(nodeToMove.path, newPath);

        // Update Store IDs if necessary
        if (nodeToMove.type === 'file') {
            const oldId = nodeToMove.id;
            const newId = targetNode.relPath ? `${targetNode.relPath}/${nodeToMove.name}` : nodeToMove.name;
            if (store.project.maps[oldId]) {
                store.project.maps[newId] = store.project.maps[oldId];
                delete store.project.maps[oldId];
                if (store.currentMapId === oldId) store.currentMapId = newId;
            }
        } else {
            const oldPref = nodeToMove.relPath ? `${nodeToMove.relPath}/` : `${nodeToMove.name}/`;
            const newPref = targetNode.relPath ? `${targetNode.relPath}/${nodeToMove.name}/` : `${nodeToMove.name}/`;
            for (const key of Object.keys(store.project.maps)) {
                if (key.startsWith(oldPref)) {
                    const newId = newPref + key.substring(oldPref.length);
                    store.project.maps[newId] = store.project.maps[key];
                    delete store.project.maps[key];
                    if (store.currentMapId === key) store.currentMapId = newId;
                }
            }
        }
        await loadMapFiles();
        targetNode.isOpen = true;
    } catch (err) {
        console.error("Drop node failed", err);
    }
};

const onListDragEnter = (e: DragEvent) => {
    if (e.target === e.currentTarget) {
        dragOverPath.value = 'ROOT';
    }
};

const onListDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'move';
    }
    return false;
};

const onListDragLeave = (e: DragEvent) => {
    if (e.target === e.currentTarget) {
        dragOverPath.value = '';
    }
};

const onRootDrop = async (e: DragEvent) => {
    e.preventDefault();
    dragOverPath.value = '';

    const nodeToMove = draggedNode;
    draggedNode = null;
    const capture = dragRevision;
    dragRevision = null;

    if (!nodeToMove || !dataDir.value) return;
    if (transactional.value && nodeToMove.type === 'file' && store.project.maps[nodeToMove.id]?.parentId) {
        await changeStoreNode(nodeToMove, { action: 'reparent', parentId: '' }, capture);
        return;
    }
    let slashIdx = nodeToMove.path.lastIndexOf('\\');
    if (slashIdx === -1) slashIdx = nodeToMove.path.lastIndexOf('/');
    const fileName = nodeToMove.path.substring(slashIdx + 1);
    const newPath = dataDir.value + '\\' + fileName;

    if (nodeToMove.path === newPath) return;

    if (transactional.value) {
        await changeStoreNode(nodeToMove, { action: 'move', destinationId: nodeToMove.id.split('/').pop() ?? nodeToMove.id }, capture,
            t('map.manager.fileConflictInRoot', { name: fileName }));
        return;
    }

    try {
        // Check for same-name conflict
        if (await exists(newPath)) {
            const overwrite = await confirmAction(t('map.manager.fileConflictInRoot', { name: fileName }), t('map.manager.fileConflictTitle'));
            if (!overwrite) return;
            await removeProjectMapEntry(newPath, { recursive: nodeToMove.type === 'dir' });
        }
        await renameProjectMapEntry(nodeToMove.path, newPath);
        if (nodeToMove.type === 'file') {
            const oldId = nodeToMove.id;
            const newId = nodeToMove.name;
            if (store.project.maps[oldId]) {
                store.project.maps[newId] = store.project.maps[oldId];
                delete store.project.maps[oldId];
                if (store.currentMapId === oldId) store.currentMapId = newId;
            }
        } else {
            const oldPref = nodeToMove.relPath ? `${nodeToMove.relPath}/` : `${nodeToMove.name}/`;
            const newPref = `${nodeToMove.name}/`;
            for (const key of Object.keys(store.project.maps)) {
                if (key.startsWith(oldPref)) {
                    const newId = newPref + key.substring(oldPref.length);
                    store.project.maps[newId] = store.project.maps[key];
                    delete store.project.maps[key];
                    if (store.currentMapId === key) store.currentMapId = newId;
                }
            }
        }
        await loadMapFiles();
    } catch (err) {
        console.error("Drop root failed", err);
    }
};

const createMap = async (name: string) => {
    if (!dataDir.value) return;
    const safeName = name.trim();
    if (!safeName) return;

    await saveCurrentMap();

    const targetDir = activeDir.value && activeDir.value.startsWith(dataDir.value) ? activeDir.value : dataDir.value;

    // Calculate new ID
    let relToData = targetDir.substring(dataDir.value.length);
    if (relToData.startsWith('\\') || relToData.startsWith('/')) relToData = relToData.substring(1);

    const normRel = relToData.replace(/\\/g, '/');
    const newId = normRel ? `${normRel}/${safeName}` : safeName;

    const creation = await prepareMapCreation({ id: newId, width: 20, height: 15, expectedRevision: await contentRevision(store.project.maps) });
    const newMapData = creation.map;

    const filePath = `${targetDir}\\${safeName}.map.json`;
    if (!transactional.value) {
        await safeWriteFile(filePath, JSON.stringify(newMapData, null, 2), dataDir.value);
    }

    await creation.apply();
    if (transactional.value) {
        store.activeEventId = null;
        store.setLastActiveMapId(newId);
    }
    isCreatingMap.value = false;
    newMapName.value = '';

    await loadMapFiles();

    const parent = findNodeByPath(mapTree.value, targetDir);
    if (parent) parent.isOpen = true;
};

const createFolder = async (name: string) => {
    if (!dataDir.value) return;
    const safeName = name.trim();
    if (!safeName) return;

    const targetDir = activeDir.value && activeDir.value.startsWith(dataDir.value) ? activeDir.value : dataDir.value;
    const folderPath = `${targetDir}\\${safeName}`;

    if (transactional.value) {
        await (await prepareMapFolderChange({ action: 'create', id: folderPath.substring(dataDir.value.length + 1).replace(/\\/g, '/'),
            expectedRevision: await contentRevision(mapFolderSnapshot()) })).apply();
    } else if (!(await exists(folderPath))) {
        await mkdir(folderPath);
    }

    isCreatingFolder.value = false;
    newFolderName.value = '';

    await loadMapFiles();

    const parent = findNodeByPath(mapTree.value, targetDir);
    if (parent) parent.isOpen = true;
};

const deleteNode = async (node: MapNode) => {
    const capturedProject = store.project;
    const capturedMaps = JSON.stringify(store.project.maps);
    const capturedFolders = JSON.stringify(store.project.mapFolders ?? []);
    const yes = await confirmAction(t('map.manager.deletePrompt', {
        type: node.type === 'dir' ? t('map.manager.folderType') : t('map.manager.mapType'),
        name: node.name
    }), t('map.manager.deleteConfirmationTitle'));
    if (!yes) return;

    try {
        if (transactional.value) {
            if (store.project !== capturedProject || JSON.stringify(store.project.maps) !== capturedMaps
                || JSON.stringify(store.project.mapFolders ?? []) !== capturedFolders) throw new Error('map_revision_changed');
            if (node.type === 'file') await (await prepareMapDeletion(node.id, await contentRevision(store.project.maps))).apply();
            else await (await prepareMapFolderChange({ action: 'delete', id: node.id, expectedRevision: await contentRevision(mapFolderSnapshot()) })).apply();
            await loadMapFiles();
            return;
        }
        if (!transactional.value) await removeProjectMapEntry(node.path, { recursive: node.type === 'dir' });

        if (node.type === 'file') {
            delete store.project.maps[node.id];
            if (store.currentMapId === node.id) {
                store.currentMapId = '';
            }
        } else {
            // clear maps inside dir
            for (const key of Object.keys(store.project.maps)) {
                if (key.startsWith(node.id + '/')) {
                    delete store.project.maps[key];
                    if (store.currentMapId === key) {
                        store.currentMapId = '';
                    }
                }
            }
            if (activeDir.value === node.path || activeDir.value.startsWith(node.path)) {
                activeDir.value = dataDir.value;
            }
        }

        await loadMapFiles();
    } catch (e) {
        console.error("Failed to delete node:", e);
    }
};

const renameNode = async (node: MapNode) => {
    const capture = transactional.value ? captureTreeRevision() : null;
    const newName = await promptText(t('map.manager.renamePrompt', { name: node.name }), node.name);
    if (!newName || newName === node.name) return;

    if (transactional.value) {
        await changeStoreNode(node, { action: 'rename', name: newName }, capture,
            t('map.manager.fileConflictInFolder', { name: newName, folderName: activeDir.value }));
        return;
    }

    try {
        let parentPath = node.path.substring(0, node.path.lastIndexOf('\\'));
        if (node.path.indexOf('\\') === -1) {
            parentPath = node.path.substring(0, node.path.lastIndexOf('/'));
        }
        const ext = node.type === 'file' ? '.map.json' : '';
        const newPath = `${parentPath}\\${newName}${ext}`;

        await renameProjectMapEntry(node.path, newPath);

        // Update Store
        if (node.type === 'file') {
            const oldId = node.id;
            const newId = oldId.includes('/') ? oldId.substring(0, oldId.lastIndexOf('/') + 1) + newName : newName;

            if (store.project.maps[oldId]) {
                store.project.maps[newId] = store.project.maps[oldId];
                delete store.project.maps[oldId];
            }
            if (store.currentMapId === oldId) {
                store.currentMapId = newId;
            }
        }

        await loadMapFiles();
    } catch (e) {
        console.error("Failed to rename node:", e);
    }
};

watch(() => store.project.assetConfig?.dataDir, () => {
    activeDir.value = '';
    loadMapFiles();
});
watch(mapFolderExpansionRevision, () => {
    const expanded = getExpandedDirs();
    const update = (nodes: MapNode[]): void => {
        for (const node of nodes) {
            if (node.type === 'dir') node.isOpen = expanded.has(node.relPath);
            update(node.children);
        }
    };
    update(mapTree.value);
});

watch(() => [Object.entries(store.project.maps).map(([id, map]) => [id, map.name, map.parentId, map.order]), store.project.mapFolders], () => {
    if (transactional.value) loadMapFiles();
});

// Imports signal resource changes even when the data directory stays the same.
watch(() => store.resourceVersion, () => {
    loadMapFiles();
});

onMounted(() => {
    loadMapFiles();
});

defineExpose({ saveCurrentMap });
</script>

<template>
  <div class="map-manager">
    <div class="header">
      <h3>{{ $t('map.manager.title') }}</h3>
      <div class="header-actions">
        <button
          type="button"
          class="add-btn md-btn md-btn--quiet md-btn--icon"
          :title="$t('map.manager.newEntity', { action: $t('common.new'), type: $t('map.manager.mapNoun') })"
          @click="isCreatingMap = !isCreatingMap; isCreatingFolder = false"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
            <polyline points="13 2 13 9 20 9" />
          </svg>
        </button>
        <button
          type="button"
          class="add-btn md-btn md-btn--quiet md-btn--icon"
          :title="$t('map.manager.newEntity', { action: $t('common.new'), type: $t('map.manager.folderNoun') })"
          @click="isCreatingFolder = !isCreatingFolder; isCreatingMap = false"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
        </button>
      </div>
    </div>

    <div
      v-if="isCreatingMap"
      class="create-form"
    >
      <input
        v-model="newMapName"
        class="md-input"
        :placeholder="$t('map.manager.mapNamePlaceholder')"
        autoFocus
        @keyup.enter="createMap(newMapName)"
      >
      <button
        type="button"
        class="action-btn md-btn md-btn--primary md-btn--icon"
        @click="createMap(newMapName)"
      >
        ✓
      </button>
    </div>

    <div
      v-if="isCreatingFolder"
      class="create-form"
    >
      <input
        v-model="newFolderName"
        class="md-input"
        :placeholder="$t('map.manager.folderNamePlaceholder')"
        autoFocus
        @keyup.enter="createFolder(newFolderName)"
      >
      <button
        type="button"
        class="action-btn md-btn md-btn--primary md-btn--icon"
        @click="createFolder(newFolderName)"
      >
        ✓
      </button>
    </div>

    <div
      v-if="!dataDir"
      class="no-data-msg"
    >
      {{ $t('map.manager.noDataDirectory') }}
    </div>

    <div
      v-else
      class="map-list"
      :class="{ 'root-drag-target': dragOverPath === 'ROOT' }"
      @dragenter="onListDragEnter"
      @dragover="onListDragOver"
      @dragleave="onListDragLeave"
      @drop="onRootDrop"
    >
      <div
        v-for="node in visibleNodes"
        :key="node.path"
        class="map-item"
        :class="{
          active: store.currentMapId === node.id && node.type === 'file',
          'active-dir': activeDir === node.path && node.type === 'dir',
          'drag-target': dragOverPath === node.path
        }"
        role="button"
        :tabindex="0"
        :style="{ paddingLeft: `${node.depth * 15 + 8}px` }"
        draggable="true"
        @dragstart="onNodeDragStart($event, node)"
        @dragend="onNodeDragEnd($event)"
        @dragenter.stop="onNodeDragEnter(node)"
        @dragover.stop="onNodeDragOver"
        @drop.stop="onNodeDrop($event, node)"
        @click="node.type === 'file' ? selectMap(node) : toggleDir(node)"
        @keydown.enter.prevent="node.type === 'file' ? selectMap(node) : toggleDir(node)"
        @keydown.space.prevent="node.type === 'file' ? selectMap(node) : toggleDir(node)"
        @contextmenu.prevent="(e) => handleMapContextMenu(e, node)"
      >
        <button
          v-if="node.type === 'file' && node.children.length > 0"
          type="button"
          class="md-btn md-btn--quiet md-btn--icon"
          :aria-label="node.name"
          :aria-expanded="node.isOpen"
          @click.stop="toggleDir(node)"
        >
          {{ node.isOpen ? '−' : '+' }}
        </button>
        <span class="icon">
          <svg
            v-if="node.type === 'file'"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
            <polyline points="13 2 13 9 20 9" />
          </svg>
          <svg
            v-else-if="!node.isOpen"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
          <svg
            v-else
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            <line
              x1="12"
              y1="11"
              x2="12"
              y2="17"
            />
            <line
              x1="9"
              y1="14"
              x2="15"
              y2="14"
            />
          </svg>
        </span>
        <span class="name">{{ node.name }}</span>

        <div class="item-actions">
          <button
            class="md-btn md-btn--quiet md-btn--icon"
            :title="$t('common.rename')"
            :aria-label="$t('common.rename')"
            @click.stop="renameNode(node)"
          >
            ✎
          </button>
          <button
            class="md-btn md-btn--quiet md-btn--icon md-btn--danger"
            :title="$t('common.delete')"
            :aria-label="$t('common.delete')"
            @click.stop="deleteNode(node)"
          >
            ×
          </button>
        </div>
      </div>
    </div>
  </div>

  <!-- Context Menu -->
  <MapContextMenu
    v-if="contextMenu.show"
    :x="contextMenu.x"
    :y="contextMenu.y"
    :map-name="contextMenu.node?.name || ''"
    @rename="handleContextMenuRename"
    @delete="handleContextMenuDelete"
    @resize="handleContextMenuResize"
    @close="closeContextMenu"
  />

  <!-- Resize Modal -->
  <div
    v-if="resizeModal.show"
    class="md-dialog-backdrop"
    @click.self="closeResizeModal"
  >
    <div class="md-dialog resize-modal">
      <h3 class="md-dialog__title">
        {{ $t('map.manager.resizeTitle') }}
      </h3>
      <div class="md-dialog__body resize-form">
        <div class="form-row">
          <label>{{ $t('map.manager.widthTiles') }}</label>
          <input
            v-model.number="resizeModal.width" 
            class="md-input" 
            type="number" 
            min="1" 
            max="100"
          >
        </div>
        <div class="form-row">
          <label>{{ $t('map.manager.heightTiles') }}</label>
          <input
            v-model.number="resizeModal.height" 
            class="md-input" 
            type="number" 
            min="1" 
            max="100"
          >
        </div>
      </div>
      <div class="md-dialog__actions">
        <button
          type="button"
          class="md-btn"
          @click="closeResizeModal"
        >
          {{ $t('common.cancel') }}
        </button>
        <button
          type="button"
          class="md-btn md-btn--primary"
          @click="applyResize"
        >
          {{ $t('common.confirm') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.map-manager {
    display: flex;
    flex-direction: column;
    padding: var(--medot-space-3, 12px);
    background-color: transparent;
    border-top: 1px solid var(--medot-border);
    max-height: 40%;
    min-height: 200px;
}

.header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: var(--medot-space-3, 12px);
}

h3 {
    margin: 0;
    font-size: 0.95rem;
    font-weight: 600;
    color: var(--medot-heading);
    text-transform: uppercase;
    letter-spacing: 0.5px;
}

.header-actions {
    display: flex;
    gap: 6px;
}

.create-form {
    display: flex;
    gap: var(--medot-space-1, 4px);
    margin-bottom: 10px;
}

.create-form .md-input {
    flex: 1;
}

.no-data-msg {
    color: var(--medot-muted);
    font-size: 0.85rem;
    text-align: center;
    padding: var(--medot-space-5, 20px);
    border: 1px dashed var(--medot-border);
    border-radius: var(--ui-radius, 0px);
    margin-top: 10px;
}

.map-list {
    flex: 1;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-bottom: 50px;
    /* More space for dropping at the root */
    border: 2px dashed transparent;
    transition: all var(--medot-duration-normal, 200ms);
}

.map-list.root-drag-target {
    border-color: var(--medot-accent);
    background-color: rgb(var(--medot-accent-rgb, 88 166 255) / 0.05);
}

.map-item {
    display: flex;
    align-items: center;
    /* Vertical padding keeps the row at ~30px now that the icon button is
       the primitive's 28×28 instead of a 20px inline glyph. */
    padding: 2px 8px;
    background-color: transparent;
    border: 1px solid transparent;
    border-radius: var(--ui-radius, 0px);
    cursor: grab;
    font-size: 0.85rem;
    color: var(--medot-muted);
    transition: all var(--medot-duration-fast, 120ms) ease;
    user-select: none;
}

.map-item:active {
    cursor: grabbing;
}

.map-item.is-dragging {
    opacity: 0.4;
    background-color: var(--medot-border);
}

.map-item:hover {
    background-color: rgb(var(--medot-neutral-wash-rgb, 255 255 255) / 0.05);
    color: var(--medot-text);
}

.map-item.active {
    background-color: var(--medot-canvas);
    border-color: var(--medot-accent);
    color: var(--medot-accent);
    box-shadow: 0 0 0 1px var(--medot-accent) inset;
}

.map-item.active-dir {
    background-color: rgb(var(--medot-neutral-wash-rgb, 255 255 255) / 0.08);
    color: var(--medot-text);
}

.map-item.drag-target {
    background-color: rgb(var(--medot-accent-rgb, 88 166 255) / 0.15);
    border-color: var(--medot-accent);
}

.map-item .icon {
    margin-right: var(--medot-space-2, 8px);
    display: flex;
    align-items: center;
    pointer-events: none;
    /* Make kids non-interactive to ensure parent gets the drag event reliably */
}

.map-item .name {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    pointer-events: none;
    text-overflow: ellipsis;
}

.item-actions {
    display: none;
    gap: var(--medot-space-1, 4px);
}

.map-item:hover .item-actions {
    display: flex;
}

/* Resize dialog */
.resize-modal {
    max-width: 420px;
}

.resize-form {
    display: flex;
    flex-direction: column;
    gap: var(--medot-space-3);
}

.form-row {
    display: flex;
    align-items: center;
    gap: var(--medot-space-3);
}

.form-row label {
    min-width: 100px;
    color: var(--medot-text-muted);
    font-size: var(--medot-font-size-base);
}

.form-row .md-input {
    flex: 1;
}
</style>
