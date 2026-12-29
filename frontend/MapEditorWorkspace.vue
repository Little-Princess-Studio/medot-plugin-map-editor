<script setup lang="ts">
import { computed, ref } from 'vue';
import TilesetPalette from './TilesetPalette.vue';
import MapEditor from './MapEditor.vue';
import LayerManager from './LayerManager.vue';
import MapManager from './MapManager.vue';
import EventLogicEditor from '@core/components/EventLogicEditor.vue';
import { useProjectStore } from '@core/store/useProjectStore';
import { usePluginStore } from '@core/store/usePluginStore';

const store = useProjectStore();
const pluginStore = usePluginStore();
const resolvedMapEditor = computed(() => pluginStore.getEditorSurface('map-editor') ?? MapEditor);
const resolvedEventEditor = computed(() => pluginStore.getEditorSurface('event-editor') ?? EventLogicEditor);
const resolvedPalette = computed(() => pluginStore.getEditorSurface('palette') ?? TilesetPalette);

// Resizable left panel
const PANEL_WIDTH_KEY = 'editorLayout_leftPanelWidth';
const savedWidth = parseInt(localStorage.getItem(PANEL_WIDTH_KEY) || '250');
const leftPanelWidth = ref(isNaN(savedWidth) ? 250 : savedWidth);
const isResizing = ref(false);

const startResize = (e: MouseEvent) => {
    e.preventDefault();
    isResizing.value = true;

    const onMouseMove = (moveEvent: MouseEvent) => {
        const newWidth = Math.max(150, Math.min(600, moveEvent.clientX));
        leftPanelWidth.value = newWidth;
    };

    const onMouseUp = () => {
        isResizing.value = false;
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        localStorage.setItem(PANEL_WIDTH_KEY, String(leftPanelWidth.value));
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
};

const clampWidth = (value: number) => Math.max(150, Math.min(600, value));

const resizeByKeyboard = (delta: number) => {
    leftPanelWidth.value = clampWidth(leftPanelWidth.value + delta);
    localStorage.setItem(PANEL_WIDTH_KEY, String(leftPanelWidth.value));
};

const onResizeKeydown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') {
        e.preventDefault();
        resizeByKeyboard(-10);
    } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        resizeByKeyboard(10);
    } else if (e.key === 'Home') {
        e.preventDefault();
        resizeByKeyboard(-1000);
    } else if (e.key === 'End') {
        e.preventDefault();
        resizeByKeyboard(1000);
    }
};
</script>

<template>
  <div
    class="editor-layout"
    :class="{ 'is-resizing': isResizing }"
  >
    <aside
      class="left-panel"
      :style="{ width: leftPanelWidth + 'px' }"
    >
      <component :is="resolvedPalette" />
    </aside>

    <div
      class="resize-handle"
      role="separator"
      aria-orientation="vertical"
      :aria-label="$t('app.layout.resizeLeftPanel')"
      :aria-valuenow="leftPanelWidth"
      aria-valuemin="150"
      aria-valuemax="600"
      tabindex="0"
      @mousedown="startResize"
      @keydown="onResizeKeydown"
    />

    <main class="center-panel">
      <component :is="resolvedMapEditor" />
    </main>

    <aside class="right-panel">
      <LayerManager style="flex: 1;" />
      <MapManager />
    </aside>

    <!-- Vue Flow Modal for editing logic nodes when an event is selected -->
    <component
      :is="resolvedEventEditor"
      v-if="store.activeEventId"
      :event-id="store.activeEventId"
      @close="store.activeEventId = null"
    />
  </div>
</template>

<style scoped>
.editor-layout {
    display: flex;
    height: 100%;
    width: 100%;
    overflow: hidden;
    background-color: var(--medot-canvas);
}

.editor-layout.is-resizing {
    cursor: col-resize;
}

.left-panel {
    min-width: 150px;
    max-width: 600px;
    border-right: none;
    background-color: var(--medot-surface);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    flex-shrink: 0;
}

.resize-handle {
    width: 5px;
    cursor: col-resize;
    background-color: var(--medot-border);
    transition: background-color var(--medot-duration-normal, 200ms);
    flex-shrink: 0;
    position: relative;
    z-index: var(--medot-z-separator, 5);
}

.resize-handle:hover,
.is-resizing .resize-handle {
    background-color: var(--medot-accent);
}

.center-panel {
    flex: 1;
    min-width: 300px;
    position: relative;
    overflow: hidden;
    background-color: var(--medot-canvas);
}

.right-panel {
    width: 250px;
    min-width: 250px;
    border-left: 1px solid var(--medot-border);
    background-color: var(--medot-surface);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    flex-shrink: 0;
}
</style>
