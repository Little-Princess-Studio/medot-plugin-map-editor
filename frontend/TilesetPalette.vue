<script setup lang="ts">

import { ref, watch, onMounted, computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useProjectStore } from '@core/store/useProjectStore';
import { readAssetDirectory, getFileUrl } from '@core/services/fsSystem';
import tilesetSrc from './assets/mock_tileset.svg';

const { t } = useI18n();
const store = useProjectStore();

const tileSize = computed(() => store.project.assetConfig?.globalTileSize || 32);

interface TilesetMeta {
    name: string;
    url: string;
    width: number;
    height: number;
    cols: number;
    rows: number;
    expanded: boolean;
}

const loadedTilesets = ref<TilesetMeta[]>([]);
const activeTilesetIndex = ref<number>(0);

const loadTilesets = async () => {
    const dir = store.project.assetConfig.tilesetsDir;
    if (!dir) {
        // Fallback to mock tileset if no directory is configured
        loadedTilesets.value = [{
            name: t('map.tileset.mockTileset'),
            url: tilesetSrc,
            width: 128,
            height: 128,
            cols: 4,
            rows: 4,
            expanded: true
        }];
        return;
    }

    const files = await readAssetDirectory(dir);
    const newTilesets: TilesetMeta[] = [];

    for (const file of files) {
        if (!file.name) continue;
        const absPath = `${dir}\\${file.name}`;
        const url = getFileUrl(absPath);

        // Asynchronously get image dimensions
        const img = new Image();
        img.src = url;
        await new Promise(resolve => {
            img.onload = resolve;
            img.onerror = resolve; // Skip failed images silently for now
        });

        if (img.width > 0 && img.height > 0) {
            newTilesets.push({
                name: file.name,
                url: url,
                width: img.width,
                height: img.height,
                cols: 0, // computed dynamically now to fix stale values
                rows: 0, // computed dynamically now to fix stale values
                expanded: true
            });
        }
    }

    loadedTilesets.value = newTilesets;
};

// Re-run anytime they change the config
watch(() => store.project.assetConfig.tilesetsDir, () => {
    loadTilesets();
});

// An RMVA import copies tileset images into the (unchanged) tilesetsDir; re-scan
// when the project signals a resource change so the new images appear.
watch(() => store.resourceVersion, () => {
    loadTilesets();
});

onMounted(() => {
    loadTilesets();
});

let isSelecting = false;
let selectStart: { x: number, y: number } | null = null;
let selectEnd: { x: number, y: number } | null = null;

const handlePaletteMouseDown = (e: MouseEvent, tset: TilesetMeta, tsIndex: number) => {
    isSelecting = true;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.floor((e.clientX - rect.left) / tileSize.value);
    const y = Math.floor((e.clientY - rect.top) / tileSize.value);

    const maxCols = Math.floor(tset.width / tileSize.value);
    const maxRows = Math.floor(tset.height / tileSize.value);

    // Clamp inside bounds
    const cx = Math.max(0, Math.min(x, maxCols - 1));
    const cy = Math.max(0, Math.min(y, maxRows - 1));

    selectStart = { x: cx, y: cy };
    selectEnd = { x: cx, y: cy };

    store.selectedTileArea = null;
    store.selectedTileId = (tsIndex * 100000) + (cy * maxCols) + cx + 1;
};

const handlePaletteMouseMove = (e: MouseEvent, tset: TilesetMeta, tsIndex: number) => {
    if (!isSelecting || !selectStart) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.floor((e.clientX - rect.left) / tileSize.value);
    const y = Math.floor((e.clientY - rect.top) / tileSize.value);

    const maxCols = Math.floor(tset.width / tileSize.value);
    const maxRows = Math.floor(tset.height / tileSize.value);

    const cx = Math.max(0, Math.min(x, maxCols - 1));
    const cy = Math.max(0, Math.min(y, maxRows - 1));

    selectEnd = { x: cx, y: cy };

    const minX = Math.min(selectStart.x, selectEnd.x);
    const maxX = Math.max(selectStart.x, selectEnd.x);
    const minY = Math.min(selectStart.y, selectEnd.y);
    const maxY = Math.max(selectStart.y, selectEnd.y);

    const w = maxX - minX + 1;
    const h = maxY - minY + 1;

    if (w === 1 && h === 1) {
        store.selectedTileArea = null;
        store.selectedTileId = (tsIndex * 100000) + (minY * maxCols) + minX + 1;
    } else {
        const ids: number[][] = [];
        for (let ry = minY; ry <= maxY; ry++) {
            const row: number[] = [];
            for (let rx = minX; rx <= maxX; rx++) {
                row.push((tsIndex * 100000) + (ry * maxCols) + rx + 1);
            }
            ids.push(row);
        }
        store.selectedTileId = ids[0][0]; // Ensure a valid single ID visually fallback
        store.selectedTileArea = { width: w, height: h, ids };
    }
};

const handlePaletteMouseUp = () => {
    isSelecting = false;
};

const handlePaletteMouseLeave = () => {
    isSelecting = false;
};

const setEraser = () => {
    store.selectedTileArea = null;
    store.selectedTileId = 0;
};
</script>

<template>
  <div class="tileset-palette">
    <h3>{{ $t('map.tileset.title') }}</h3>
    <div class="tools-row">
      <button
        class="tool-btn md-btn md-btn--quiet"
        type="button"
        :aria-pressed="store.currentTool === 'pen'"
        :title="$t('map.tileset.penTitle')"
        @click="store.currentTool = 'pen'"
      >
        ✎ {{ $t('map.tileset.penLabel') }}
      </button>
      <button
        class="tool-btn md-btn md-btn--quiet"
        type="button"
        :aria-pressed="store.currentTool === 'rectangle'"
        :title="$t('map.tileset.rectangleTitle')"
        @click="store.currentTool = 'rectangle'"
      >
        ▧ {{ $t('map.tileset.rectangleLabel') }}
      </button>
      <button
        class="tool-btn md-btn md-btn--quiet"
        type="button"
        :aria-pressed="store.currentTool === 'fill'"
        :title="$t('map.tileset.fillTitle')"
        @click="store.currentTool = 'fill'"
      >
        ♨ {{ $t('map.tileset.fillLabel') }}
      </button>
    </div>
    <div class="tools-row bottom-row">
      <button
        class="tool-btn md-btn md-btn--quiet"
        type="button"
        :aria-pressed="store.selectedTileId === 0"
        @click="setEraser"
      >
        {{ $t('map.tileset.eraserLabel') }}
      </button>
      <div class="current-tile">
        {{ $t('map.tileset.selectedId') }} <strong>{{ store.selectedTileId }}</strong>
      </div>
    </div>

    <div
      v-if="loadedTilesets.length === 0"
      class="no-tilesets-msg"
    >
      {{ $t('map.tileset.noTilesets') }}
    </div>

    <div
      v-else
      class="tileset-box"
    >
      <div
        class="md-tabs tileset-tabs"
        role="tablist"
      >
        <button
          v-for="(tset, index) in loadedTilesets"
          :key="index"
          class="md-tab"
          type="button"
          role="tab"
          :aria-selected="activeTilesetIndex === index"
          @click="activeTilesetIndex = index"
        >
          {{ tset.name }}
        </button>
      </div>

      <div class="palette-container">
        <div
          class="image-wrapper"
          :style="{ width: `${loadedTilesets[activeTilesetIndex].width}px`, height: `${loadedTilesets[activeTilesetIndex].height}px` }"
          @mousedown.prevent="e => handlePaletteMouseDown(e, loadedTilesets[activeTilesetIndex], activeTilesetIndex)"
          @mousemove="e => handlePaletteMouseMove(e, loadedTilesets[activeTilesetIndex], activeTilesetIndex)"
          @mouseup="handlePaletteMouseUp"
          @mouseleave="handlePaletteMouseLeave"
          @dragstart.prevent
        >
          <img
            :src="loadedTilesets[activeTilesetIndex].url"
            :alt="loadedTilesets[activeTilesetIndex].name"
            style="pointer-events: none; display: block; max-width: none; user-select: none; -webkit-user-drag: none;"
            :width="loadedTilesets[activeTilesetIndex].width"
            :height="loadedTilesets[activeTilesetIndex].height"
          >

          <!-- Highlight current selected tile or area -->
          <div
            v-if="store.selectedTileId > 0 && Math.floor(store.selectedTileId / 100000) === activeTilesetIndex"
            class="selection-box"
            :style="{
              left: store.selectedTileArea
                ? `${(((store.selectedTileArea.ids[0][0] % 100000) - 1) % Math.floor(loadedTilesets[activeTilesetIndex].width / tileSize)) * tileSize}px`
                : `${(((store.selectedTileId % 100000) - 1) % Math.floor(loadedTilesets[activeTilesetIndex].width / tileSize)) * tileSize}px`,
              top: store.selectedTileArea
                ? `${Math.floor(((store.selectedTileArea.ids[0][0] % 100000) - 1) / Math.floor(loadedTilesets[activeTilesetIndex].width / tileSize)) * tileSize}px`
                : `${Math.floor(((store.selectedTileId % 100000) - 1) / Math.floor(loadedTilesets[activeTilesetIndex].width / tileSize)) * tileSize}px`,
              width: store.selectedTileArea ? `${store.selectedTileArea.width * tileSize}px` : `${tileSize}px`,
              height: store.selectedTileArea ? `${store.selectedTileArea.height * tileSize}px` : `${tileSize}px`
            }"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tileset-palette {
    display: flex;
    flex-direction: column;
    height: 100%;
    background-color: transparent;
    color: var(--medot-text-strong);
    padding: var(--medot-space-5, 20px);
    box-sizing: border-box;
}

h3 {
    margin-top: 0;
    font-size: 1.05rem;
    font-weight: 600;
    border-bottom: 1px solid var(--medot-border);
    padding-bottom: var(--medot-space-3, 12px);
    margin-bottom: var(--medot-space-4, 16px);
    color: var(--medot-heading);
    text-transform: uppercase;
    letter-spacing: 0.5px;
}

.tools-row {
    display: flex;
    align-items: center;
    gap: var(--medot-space-2, 8px);
    margin-bottom: 10px;
}

.bottom-row {
    justify-content: space-between;
    margin-bottom: 15px;
}

.tool-btn { font-size: 0.9rem; font-weight: 500; }

.current-tile {
    font-size: 0.9rem;
    color: var(--medot-muted);
    padding: 6px 12px;
    background: rgb(var(--medot-border-rgb, 48 54 61) / 0.3);
    border-radius: var(--ui-radius, 0px);
    border: 1px dashed var(--medot-border);
}

.current-tile strong {
    color: var(--medot-accent);
}

.tileset-box {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border: 1px solid var(--medot-border);
    border-radius: var(--ui-radius, 0px);
    background-color: var(--medot-canvas);
    overflow: hidden;
}

.no-tilesets-msg {
    color: var(--medot-muted);
    font-size: 0.9rem;
    text-align: center;
    padding: var(--medot-space-5, 20px);
    border: 1px dashed var(--medot-border);
    border-radius: var(--ui-radius, 0px);
}

.tileset-tabs {
    background-color: var(--medot-surface);
    border-bottom: 1px solid var(--medot-border);
    flex-shrink: 0;
}

.tileset-tabs::-webkit-scrollbar {
    height: 4px;
}

.tileset-tabs::-webkit-scrollbar-thumb {
    background: var(--medot-border);
    border-radius: var(--ui-radius, 0px);
}

.tileset-tabs .md-tab { border-right: 1px solid var(--medot-border); padding: 10px 16px; }

.palette-container {
    overflow: auto;
    background-color: var(--medot-canvas);
    margin: 0;
    padding: var(--medot-space-2, 8px);
    box-sizing: border-box;
    flex: 1;
}

.image-wrapper {
    position: relative;
    cursor: crosshair;
    width: max-content;
    user-select: none;
    -webkit-user-select: none;
}

.selection-box {
    position: absolute;
    border: 2px solid var(--medot-accent);
    box-shadow: none;
    pointer-events: none;
    box-sizing: border-box;
    border-radius: var(--ui-radius, 0px);
    transition: all var(--medot-duration-fast, 120ms) ease;
}
</style>
