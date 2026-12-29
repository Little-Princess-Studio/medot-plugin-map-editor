<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, watchEffect, computed } from 'vue';
import { readDir, readTextFile } from '@tauri-apps/plugin-fs';
import { useI18n } from 'vue-i18n';
import { useProjectStore, type MapDecoration, type MapEvent } from '@core/store/useProjectStore';
import { parseMaterialAtlas, type MaterialAtlas } from '@core/lib/materialAtlas';
import { isAtlasManifestName } from '@core/services/materialAtlasBrowser';
import { resolveMaterialRoot } from '@core/services/materialPaths';
import { joinPaths } from '@core/utils/path';
import { useEditorApi } from '@core/store/editorApi';
import {
    snapshotMapEvent,
    captureEventDocuments,
    removeEventDocuments,
} from '@core/composables/useMapHistory';
import { projectMapHistory, writeMapDecoration } from '@core/services/mapHistoryOwner';
import { prepareMapEventCreation, prepareMapEventDeletion } from '@core/services/mapEventCommands';
import { getTemplateCapabilities } from '@core/services/projectTemplate';
import { contentRevision } from '@core/agent/editOperations';
import { storeToRefs } from 'pinia';

const { t } = useI18n();
const store = useProjectStore();
const editorApi = useEditorApi();
const { selectedMapEventId: selectedEventId } = storeToRefs(store);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const tileSize = computed(() => store.project.assetConfig.globalTileSize || 32);
const currentMap = computed(() => store.project.maps[store.currentMapId]);
const atlasRoot = computed(() => resolveMaterialRoot(store.project));
const atlases = ref<readonly { file: string; manifest: MaterialAtlas; image: HTMLImageElement }[]>([]);
const atlasFile = ref('');
const regionId = ref('');
const decorationMode = ref(false);
const decorationId = ref('');
const atlasChoices = computed(() => atlases.value.find(a => a.file === atlasFile.value)?.manifest.regions ?? []);
const decorations = computed(() => currentMap.value?.decorations ?? []);
const selectedDecoration = computed(() => decorations.value.find(d => d.id === decorationId.value));

watch([atlasRoot, () => store.resourceVersion, decorationMode], async ([root], previous, onCleanup) => {
    let active = true;
    onCleanup(() => { active = false; });
    if (root !== previous?.[0]) { atlases.value = []; atlasFile.value = ''; }
    if (!root) return;
    const entries = await readDir(root).catch(() => []);
    const loaded = await Promise.all(entries.filter(e => e.isFile && isAtlasManifestName(e.name)).map(async ({ name }) => {
        try {
            const manifest = parseMaterialAtlas(JSON.parse(await readTextFile(joinPaths(root, name))));
            const image = new Image();
            image.src = getFileUrl(joinPaths(root, manifest.image));
            await image.decode();
            return { file: name, manifest, image };
        } catch (error) {
            console.warn('[MapEditor] Could not load atlas:', name, error);
            return null;
        }
    }));
    if (!active) return;
    atlases.value = loaded.filter(a => a !== null).sort((a, b) => a.file.localeCompare(b.file));
    if (!atlases.value.some(atlas => atlas.file === atlasFile.value)) {
        atlasFile.value = atlases.value[0]?.file ?? '';
    }
}, { immediate: true });
watch(atlasChoices, regions => {
    if (!regions.some(region => region.id === regionId.value)) regionId.value = regions[0]?.id ?? '';
});
watch(() => store.currentMapId, () => { decorationId.value = ''; });
const mapWidth = computed(() => currentMap.value?.width || 20);
const mapHeight = computed(() => currentMap.value?.height || 15);

const loadedImages = ref<{ [key: number]: HTMLImageElement }>({});
const ZOOM_KEY = 'mapEditor_zoomLevel';
const savedZoom = parseFloat(localStorage.getItem(ZOOM_KEY) || '1');
const zoomLevel = ref(isNaN(savedZoom) ? 1 : savedZoom);

let isPainting = false;
let requestRef: number;
let rectStart: { x: number, y: number } | null = null;
let rectEnd: { x: number, y: number } | null = null;
let tileGestureOpen = false;

interface EventDragState {
    eventId: string;
    origin: MapEvent;
    currentX: number;
    currentY: number;
    moved: boolean;
}

let eventDrag: EventDragState | null = null;

const history = computed(() => projectMapHistory());

/** Every tile write goes through here so undo/redo can group a whole gesture. */
const writeTile = (x: number, y: number, layer: string, value: number): void => {
    const before = editorApi.getTile(store.currentMapId, x, y, layer);
    if (before === value) return;
    editorApi.setTile(store.currentMapId, x, y, layer, value);
    history.value.record({ kind: 'tile', mapId: store.currentMapId, layer: Number(layer), x, y, before, after: value });
};

function changeDecoration(before: MapDecoration | null, after: MapDecoration | null): void {
    const id = (after ?? before)?.id;
    if (!id || (before && after && before.x === after.x && before.y === after.y)) return;
    const mapId = store.currentMapId;
    const map = store.project.maps[mapId];
    if (!map) return;
    writeMapDecoration(map, id, after);
    store.bumpResourceVersion();
    history.value.record({ kind: 'decoration', mapId, id, before, after });
    decorationId.value = after?.id ?? '';
}

function placeDecoration(x: number, y: number): void {
    if (x < 0 || y < 0 || x >= mapWidth.value || y >= mapHeight.value) return;
    const before = selectedDecoration.value;
    if (before) changeDecoration(before, { ...before, x, y });
    else if (atlasChoices.value.some(region => region.id === regionId.value)) {
        changeDecoration(null, { id: crypto.randomUUID(), atlas: atlasFile.value, regionId: regionId.value, x, y });
    }
}

const handleHistoryKeydown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.altKey) return;
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (document.querySelector('dialog[open]')) return;
    // The event editor owns its own history while it is open.
    if (editorApi.activeEventId.value !== null) return;
    event.preventDefault();
    if (key === 'y' || event.shiftKey) void history.value.redo();
    else void history.value.undo();
};

// Listen to the store and try to load any image when global tile size or selected ID updates / renders.
// Or we can just let MapEditor directly query the fsSystem instead. Let's do it directly for robust sync:
import { readAssetDirectory, getFileUrl } from '@core/services/fsSystem';

const loadProjectImages = async () => {
    const dir = store.project.assetConfig?.tilesetsDir;
    if (!dir) return;

    const files = await readAssetDirectory(dir);
    const newImages: { [key: number]: HTMLImageElement } = {};

    // We match what TilesetPalette does exactly. 
    // They are indexed 0, 1, 2 etc by order in the files list.
    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (!file.name) continue;
        const absPath = `${dir}\\${file.name}`;
        const url = getFileUrl(absPath);

        const img = new Image();
        img.src = url;
        await new Promise(resolve => {
            img.onload = resolve;
            img.onerror = resolve;
        });

        if (img.width > 0) {
            newImages[i] = img;
        }
    }
    loadedImages.value = newImages;
};

watchEffect(() => {
    if (store.project.assetConfig?.tilesetsDir) {
        loadProjectImages();
    }
});

const drawGrid = (ctx: CanvasRenderingContext2D, width: number, height: number, size: number) => {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.lineWidth = 1;

    for (let x = 0; x <= width; x++) {
        ctx.beginPath();
        ctx.moveTo(x * size, 0);
        ctx.lineTo(x * size, height * size);
        ctx.stroke();
    }
    for (let y = 0; y <= height; y++) {
        ctx.beginPath();
        ctx.moveTo(0, y * size);
        ctx.lineTo(width * size, y * size);
        ctx.stroke();
    }
};

const drawLayer = (ctx: CanvasRenderingContext2D, matrix: number[][] | undefined) => {
    if (!matrix) return;

    for (let y = 0; y < matrix.length; y++) {
        for (let x = 0; x < matrix[y].length; x++) {
            const tileId = matrix[y][x];
            if (tileId > 0) {
                // Decode globalId mapped in TilesetPalette
                // tsIndex = Math.floor(tileId / 100000)
                // localId = tileId % 100000
                const tsIndex = Math.floor(tileId / 100000);
                const localId = tileId % 100000;

                const img = loadedImages.value[tsIndex];
                if (!img) continue; // image not loaded yet or invalid

                const cols = Math.floor(img.width / tileSize.value);

                const sx = ((localId - 1) % cols) * tileSize.value;
                const sy = Math.floor((localId - 1) / cols) * tileSize.value;

                ctx.drawImage(
                    img,
                    sx, sy, tileSize.value, tileSize.value,
                    x * tileSize.value, y * tileSize.value, tileSize.value, tileSize.value
                );
            }
        }
    }
};

const render = () => {
    if (!canvasRef.value) return;
    const ctx = canvasRef.value.getContext('2d');
    if (!ctx) return;

    // Clear background
    ctx.fillStyle = '#1e1e1e';
    ctx.fillRect(0, 0, mapWidth.value * tileSize.value, mapHeight.value * tileSize.value);

    const map = store.project.maps[store.currentMapId];
    if (map && Array.isArray(map.layers)) {
        // Render bottom-to-top, matching RGSS3/MV: layer index 0 is the bottom
        // (ground) layer drawn first; higher indices draw on top of it.
        for (let i = 0; i < map.layers.length; i++) {
            drawLayer(ctx, map.layers[i].data);
        }
    }

    ctx.imageSmoothingEnabled = false;
    for (const prop of decorations.value) {
        const atlas = atlases.value.find(a => a.file === prop.atlas);
        const crop = atlas?.manifest.regions.find(region => region.id === prop.regionId)?.rect;
        if (!atlas || !crop || crop.x + crop.w > atlas.image.width || crop.y + crop.h > atlas.image.height) continue;
        const x = prop.x * tileSize.value;
        const y = prop.y * tileSize.value;
        ctx.drawImage(atlas.image, crop.x, crop.y, crop.w, crop.h, x, y, crop.w, crop.h);
        if (decorationMode.value && decorationId.value === prop.id) {
            ctx.strokeStyle = '#58a6ff';
            ctx.strokeRect(x, y, crop.w, crop.h);
        }
    }

    drawGrid(ctx, mapWidth.value, mapHeight.value, tileSize.value);

    // Draw Events Layer
    if (map && map.events) {
        for (const eventId in map.events) {
            const ev = map.events[eventId];
            const isSelected = selectedEventId.value === eventId;

            ctx.fillStyle = isSelected ? 'rgba(255, 200, 0, 0.5)' : 'rgba(255, 0, 0, 0.4)';
            ctx.strokeStyle = isSelected ? '#ffcc00' : 'red';
            ctx.lineWidth = isSelected ? 3 : 2;
            ctx.fillRect(ev.x * tileSize.value, ev.y * tileSize.value, tileSize.value, tileSize.value);
            ctx.strokeRect(ev.x * tileSize.value, ev.y * tileSize.value, tileSize.value, tileSize.value);

            // Draw event ID text
            ctx.fillStyle = 'white';
            ctx.font = '10px Arial';
            ctx.fillText(t('map.editor.eventMarker'), ev.x * tileSize.value + 2, ev.y * tileSize.value + 12);
        }
    }

    // Draw Rectangle Tool Preview
    if (isPainting && editorApi.currentTool.value === 'rectangle' && rectStart && rectEnd && editorApi.currentLayer.value !== 'events') {
        const minX = Math.min(rectStart.x, rectEnd.x);
        const maxX = Math.max(rectStart.x, rectEnd.x);
        const minY = Math.min(rectStart.y, rectEnd.y);
        const maxY = Math.max(rectStart.y, rectEnd.y);

        ctx.fillStyle = 'rgba(88, 166, 255, 0.4)';
        ctx.strokeStyle = '#58a6ff';
        ctx.lineWidth = 1;
        ctx.fillRect(minX * tileSize.value, minY * tileSize.value, (maxX - minX + 1) * tileSize.value, (maxY - minY + 1) * tileSize.value);
        ctx.strokeRect(minX * tileSize.value, minY * tileSize.value, (maxX - minX + 1) * tileSize.value, (maxY - minY + 1) * tileSize.value);
    }

    requestRef = requestAnimationFrame(render);
};

const getGridCoords = (e: MouseEvent) => {
    if (!canvasRef.value) return null;
    const rect = canvasRef.value.getBoundingClientRect();
    // Account for zoom scale
    const x = Math.floor((e.clientX - rect.left) / (tileSize.value * zoomLevel.value));
    const y = Math.floor((e.clientY - rect.top) / (tileSize.value * zoomLevel.value));
    return { x, y };
};

const handleWheel = (e: WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    zoomLevel.value = Math.round(Math.min(4, Math.max(0.25, zoomLevel.value + delta)) * 100) / 100;
    localStorage.setItem(ZOOM_KEY, String(zoomLevel.value));
};

const floodFill = (startX: number, startY: number, targetCol: number, singleFillCol: number) => {
    if (!store.selectedTileArea && targetCol === singleFillCol) return;
    if (editorApi.currentLayer.value === 'events') return;

    const queue: { x: number, y: number }[] = [{ x: startX, y: startY }];
    const visited = new Set<string>();

    while (queue.length > 0) {
        const next = queue.shift();
        if (!next) continue;
        const { x, y } = next;
        const key = `${x},${y}`;

        if (visited.has(key)) continue;
        visited.add(key);

        if (x < 0 || x >= mapWidth.value || y < 0 || y >= mapHeight.value) continue;

        if (editorApi.getTile(store.currentMapId, x, y, editorApi.currentLayer.value) === targetCol) {
            if (store.selectedTileArea) {
                const blockY = y % store.selectedTileArea.height;
                const blockX = x % store.selectedTileArea.width;
                writeTile(x, y, editorApi.currentLayer.value, store.selectedTileArea.ids[blockY][blockX]);
            } else {
                writeTile(x, y, editorApi.currentLayer.value, singleFillCol);
            }

            queue.push({ x: x + 1, y });
            queue.push({ x: x - 1, y });
            queue.push({ x, y: y + 1 });
            queue.push({ x, y: y - 1 });
        }
    }
};

const findEventAt = (events: Record<string, MapEvent>, x: number, y: number) => {
    return Object.entries(events).find(([, ev]) => ev.x === x && ev.y === y);
};

/**
 * The event-editor document id to open for an event. Imported RMVA events carry
 * per-page documents (`map{mapId}-ev{eventId}-p{pageIndex}`); open the first page.
 * Freshly-created events have no pages and are stored under their bare `eventId`.
 */
const activeEventDocumentId = (event: MapEvent): string => {
    const firstPage = event.pages?.[0];
    if (firstPage) return firstPage.documentId;
    return event.eventId;
};

const paintTile = (e: MouseEvent) => {
    if (!isPainting) return;
    const coords = getGridCoords(e);
    if (!coords) return;
    if (editorApi.currentLayer.value === 'events') return;

    if (store.selectedTileArea) {
        for (let yy = 0; yy < store.selectedTileArea.height; yy++) {
            for (let xx = 0; xx < store.selectedTileArea.width; xx++) {
                writeTile(coords.x + xx, coords.y + yy, editorApi.currentLayer.value, store.selectedTileArea.ids[yy][xx]);
            }
        }
    } else {
        writeTile(coords.x, coords.y, editorApi.currentLayer.value, editorApi.selectedTileId.value);
    }
};

/** Create a fresh event on an empty cell and open it in the event editor. */
const createEventAt = async (coords: { x: number, y: number }): Promise<void> => {
    const newId = `evt_${Date.now()}`;
    try {
        const prepared = await prepareMapEventCreation({ mapId: store.currentMapId, expectedRevision: await contentRevision(currentMap.value),
            eventId: newId, name: t('map.editor.defaultEventName', { id: newId }), ...coords });
        await prepared.apply();
        selectedEventId.value = newId;
        editorApi.activeEventId.value = newId;
    } catch (cause) {
        console.error('[MapEditor] Failed to create event:', cause);
    }
};

const eventAt = (x: number, y: number): [string, MapEvent] | undefined => {
    const map = store.project.maps[store.currentMapId];
    if (!map) return undefined;
    return findEventAt(map.events, x, y);
};

const startEventDrag = (eventId: string, event: MapEvent): void => {
    selectedEventId.value = eventId;
    eventDrag = {
        eventId,
        origin: snapshotMapEvent(event) ?? event,
        currentX: event.x,
        currentY: event.y,
        moved: false
    };
    isPainting = false;
    window.addEventListener('mousemove', updateEventDrag);
    window.addEventListener('mouseup', finishEventDrag);
};

const updateEventDrag = (pointer: MouseEvent): void => {
    const drag = eventDrag;
    if (!drag) return;
    const coords = getGridCoords(pointer);
    if (!coords) return;
    if (coords.x < 0 || coords.x >= mapWidth.value || coords.y < 0 || coords.y >= mapHeight.value) return;
    if (coords.x === drag.currentX && coords.y === drag.currentY) return;
    const event = editorApi.getEvent(store.currentMapId, drag.eventId);
    if (!event) return;
    drag.currentX = coords.x;
    drag.currentY = coords.y;
    drag.moved = true;
    editorApi.upsertEvent(store.currentMapId, { ...event, x: coords.x, y: coords.y });
};

const finishEventDrag = (): void => {
    const drag = eventDrag;
    eventDrag = null;
    window.removeEventListener('mousemove', updateEventDrag);
    window.removeEventListener('mouseup', finishEventDrag);
    if (!drag || !drag.moved) return;
    const after = editorApi.getEvent(store.currentMapId, drag.eventId);
    if (!after) return;
    history.value.record({
        kind: 'event',
        mapId: store.currentMapId,
        eventId: drag.eventId,
        before: drag.origin,
        after: snapshotMapEvent(after)
    });
};

// Right-click: delete event on events layer (undoable)
const handleContextMenu = (e: MouseEvent) => {
    if (decorationMode.value) { e.preventDefault(); return; }
    if (editorApi.currentLayer.value !== 'events') return;
    e.preventDefault();

    const coords = getGridCoords(e);
    if (!coords) return;

    const entry = eventAt(coords.x, coords.y);
    if (!entry) return;
    const [eventId, event] = entry;
    void (async () => {
        if (getTemplateCapabilities(store.project.templateId).transactionalSave) {
            const prepared = await prepareMapEventDeletion(store.currentMapId, eventId, await contentRevision(currentMap.value));
            await prepared.apply();
            if (selectedEventId.value === eventId) selectedEventId.value = null;
            return;
        }
        const captured = await captureEventDocuments(event);
        editorApi.deleteEvent(store.currentMapId, eventId);
        if (selectedEventId.value === eventId) selectedEventId.value = null;
        history.value.record({
            kind: 'event',
            mapId: store.currentMapId,
            eventId,
            before: snapshotMapEvent(event),
            after: null,
            documents: captured
        });
        await removeEventDocuments(captured);
    })();
};

const handleDoubleClick = (e: MouseEvent) => {
    if (decorationMode.value) return;
    if (editorApi.currentLayer.value !== 'events') return;
    const coords = getGridCoords(e);
    if (!coords) return;

    const existingEntry = eventAt(coords.x, coords.y);
    if (existingEntry) {
        const [eventId, event] = existingEntry;
        selectedEventId.value = eventId;
        editorApi.activeEventId.value = activeEventDocumentId(event);
        isPainting = false;
        return;
    }
    createEventAt(coords);
};

const handleMouseDown = (e: MouseEvent) => {
    const coords = getGridCoords(e);
    if (!coords) return;
    if (decorationMode.value) {
        if (e.button === 0) placeDecoration(coords.x, coords.y);
        return;
    }

    if (editorApi.currentLayer.value === 'events') {
        // Single click only selects; double click opens/creates (see handleDoubleClick).
        const entry = eventAt(coords.x, coords.y);
        if (entry) startEventDrag(entry[0], entry[1]);
        else selectedEventId.value = null;
        return;
    }

    isPainting = true;
    tileGestureOpen = true;
    history.value.beginGesture(editorApi.currentTool.value);

    if (editorApi.currentTool.value === 'rectangle') {
        rectStart = coords;
        rectEnd = coords;
    } else if (editorApi.currentTool.value === 'fill') {
        const targetTileId = editorApi.getTile(store.currentMapId, coords.x, coords.y, editorApi.currentLayer.value);
        floodFill(coords.x, coords.y, targetTileId, editorApi.selectedTileId.value);
        isPainting = false; // single click for fill
        tileGestureOpen = false;
        history.value.commitGesture();
    } else {
        paintTile(e);
    }
};

const handleMouseMove = (e: MouseEvent) => {
    if (eventDrag) return;
    if (!isPainting) return;
    const coords = getGridCoords(e);
    if (!coords) return;

    if (editorApi.currentTool.value === 'rectangle' && editorApi.currentLayer.value !== 'events') {
        rectEnd = coords;
    } else if (editorApi.currentTool.value === 'pen' && editorApi.currentLayer.value !== 'events') {
        paintTile(e);
    }
};

const handleMouseUp = () => {
    if (eventDrag) return;
    if (isPainting && editorApi.currentTool.value === 'rectangle' && rectStart && rectEnd && editorApi.currentLayer.value !== 'events') {
        const minX = Math.min(rectStart.x, rectEnd.x);
        const maxX = Math.max(rectStart.x, rectEnd.x);
        const minY = Math.min(rectStart.y, rectEnd.y);
        const maxY = Math.max(rectStart.y, rectEnd.y);

        for (let y = minY; y <= maxY; y++) {
            for (let x = minX; x <= maxX; x++) {
                if (store.selectedTileArea) {
                    const blockY = (y - minY) % store.selectedTileArea.height;
                    const blockX = (x - minX) % store.selectedTileArea.width;
                    writeTile(x, y, editorApi.currentLayer.value, store.selectedTileArea.ids[blockY][blockX]);
                } else {
                    writeTile(x, y, editorApi.currentLayer.value, editorApi.selectedTileId.value);
                }
            }
        }
    }

    isPainting = false;
    rectStart = null;
    rectEnd = null;
    if (tileGestureOpen) {
        tileGestureOpen = false;
        history.value.commitGesture();
    }
};

const handleMouseLeave = () => {
    handleMouseUp();
};

onMounted(async () => {
    requestRef = requestAnimationFrame(render);
    window.addEventListener('keydown', handleHistoryKeydown);
});

onUnmounted(() => {
    cancelAnimationFrame(requestRef);
    window.removeEventListener('keydown', handleHistoryKeydown);
    window.removeEventListener('mousemove', updateEventDrag);
    window.removeEventListener('mouseup', finishEventDrag);
});

// Ensures pinia reacts properly during render loops if needed 
watchEffect(() => {
    // Can inject specific change triggers here.
});
</script>

<template>
  <div
    class="map-editor-container"
    data-editor="builtin-map"
    @wheel.prevent="handleWheel"
  >
    <div
      class="decoration-controls"
      @wheel.stop
    >
      <button
        type="button"
        class="md-btn md-btn--quiet"
        :aria-pressed="decorationMode"
        @click="decorationMode = !decorationMode"
      >
        {{ t('map.decorations.title') }}
      </button>
      <template v-if="decorationMode">
        <select
          v-model="atlasFile"
          class="md-select"
          :aria-label="t('map.decorations.atlas')"
          :disabled="!atlases.length"
        >
          <option
            value=""
            disabled
          >
            {{ t('map.decorations.noAtlas') }}
          </option>
          <option
            v-for="atlas in atlases"
            :key="atlas.file"
            :value="atlas.file"
          >
            {{ atlas.file }}
          </option>
        </select>
        <select
          v-model="regionId"
          class="md-select"
          :aria-label="t('map.decorations.region')"
          :disabled="!atlasChoices.length"
          @change="decorationId = ''"
        >
          <option
            v-for="region in atlasChoices"
            :key="region.id"
            :value="region.id"
          >
            {{ region.name }}
          </option>
        </select>
        <select
          v-model="decorationId"
          class="md-select"
          :aria-label="t('map.decorations.placed')"
        >
          <option value="">
            {{ t('map.decorations.new') }}
          </option>
          <option
            v-for="prop in decorations"
            :key="prop.id"
            :value="prop.id"
          >
            {{ atlases.find(a => a.file === prop.atlas)?.manifest.regions.find(r => r.id === prop.regionId)?.name ?? prop.regionId }} ({{ prop.x }}, {{ prop.y }})
          </option>
        </select>
        <button
          type="button"
          class="md-btn md-btn--quiet md-btn--danger"
          :disabled="!selectedDecoration"
          @click="changeDecoration(selectedDecoration ?? null, null)"
        >
          {{ t('map.decorations.remove') }}
        </button>
      </template>
    </div>
    <div
      class="canvas-wrapper"
      :style="{ transform: `scale(${zoomLevel})` }"
    >
      <canvas
        ref="canvasRef"
        :width="mapWidth * tileSize"
        :height="mapHeight * tileSize"
        class="map-canvas"
        @mousedown="handleMouseDown"
        @mousemove="handleMouseMove"
        @mouseup="handleMouseUp"
        @mouseleave="handleMouseLeave"
        @dblclick="handleDoubleClick"
        @contextmenu="handleContextMenu"
      />
    </div>
    <div class="zoom-badge">
      {{ $t('map.editor.zoomPercent', { percent: Math.round(zoomLevel * 100) }) }}
    </div>
  </div>
</template>

<style scoped>
.map-editor-container {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    width: 100%;
    background-color: var(--medot-canvas);
    overflow: auto;
    position: relative;
}

/* Subtle dot grid behind the canvas container */
.map-editor-container::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    pointer-events: none;
    background-image: radial-gradient(var(--medot-border) 1px, transparent 1px);
    background-size: 20px 20px;
    opacity: 0.5;
}

.canvas-wrapper {
    box-shadow: none;
    background-color: var(--medot-canvas);
    border-radius: var(--ui-radius, 0px);
    z-index: 1;
    /* Above the dot grid */
    overflow: hidden;
}

.map-canvas {
    display: block;
    cursor: crosshair;
}

.decoration-controls {
    position: absolute;
    top: 8px;
    left: 8px;
    right: 8px;
    z-index: 3;
    display: flex;
    flex-wrap: wrap;
    gap: var(--medot-space-1, 4px);
    pointer-events: none;
}

.decoration-controls > * {
    pointer-events: auto;
    max-width: 100%;
}

.zoom-badge {
    position: absolute;
    bottom: var(--medot-space-3);
    right: var(--medot-space-3);
    background: var(--medot-bg-surface);
    color: var(--medot-text-faint);
    font-size: var(--medot-font-size-xs);
    padding: var(--medot-space-1) var(--medot-space-2);
    border-radius: var(--ui-radius);
    border: 1px solid var(--medot-border);
    z-index: var(--medot-z-header);
    pointer-events: none;
}
</style>
