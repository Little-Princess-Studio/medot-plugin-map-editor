<script setup lang="ts">
import { ref, computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useProjectStore } from '@core/store/useProjectStore';
import { getTemplateCapabilities } from '@core/services/projectTemplate';
import { applyMapLayerCommands } from '@core/services/mapLayerCommands';
import type { MapLayerCommand } from '@core/services/mapLayerCommands';
import { contentRevision } from '@core/agent/editOperations';
import { selectMapLayer } from '@core/services/mapSelection';

const { t } = useI18n();
const store = useProjectStore();

const isCreatingLayer = ref(false);
const newLayerName = ref('');

const currentMap = computed(() => store.project.maps[store.currentMapId]);
// Some formats tie layers to their on-disk structure (RMVA's z0/z1/z2/shadow
// planes must survive the .rvdata2 round-trip), so the owning plugin declares
// `lockedLayers` on its project template rather than core testing a template id.
const layersLocked = computed(
  () => getTemplateCapabilities(store.project.templateId).lockedLayers === true
);
// Underlying layer order: index 0 = bottom (drawn first), last = top (drawn last),
// matching RGSS3/MV. The UI lists them top-first (highest index at the top of the
// panel) so "上" visually means higher in the stack; `displayLayers` carries each
// layer's REAL index for selection/actions.
const displayLayers = computed(() =>
    (currentMap.value?.layers || [])
        .map((layer, index) => ({ layer, index }))
        .reverse()
);

const selectLayer = (index: number | 'events') => {
    selectMapLayer(store.currentMapId, index);
};

const applyLayerCommand = async (command: MapLayerCommand): Promise<void> => {
    const map = currentMap.value;
    if (!map) return;
    await applyMapLayerCommands(store.currentMapId, await contentRevision(map), [command]);
};

const createLayer = async () => {
    if (layersLocked.value) return;
    const name = newLayerName.value.trim();
    if (!name || !currentMap.value) return;

    // New layer goes on TOP of the stack (highest index = drawn last).
    await applyLayerCommand({ op: 'create', name });
    isCreatingLayer.value = false;
    newLayerName.value = '';

};

const deleteLayer = async (index: number) => {
    if (layersLocked.value) return;
    if (!currentMap.value) return;
    if (currentMap.value.layers.length <= 1) return; // Keep at least 1 render layer

    await applyLayerCommand({ op: 'delete', index });

};

const renameLayer = async (index: number) => {
    if (!currentMap.value) return;
    const layer = currentMap.value.layers[index];
    const newName = prompt(t('map.layers.renamePrompt', { name: layer.name }), layer.name);
    if (newName && newName.trim()) {
        await applyLayerCommand({ op: 'rename', index, name: newName.trim() });
    }
};

// "Up" in the panel = toward the visual TOP = toward a HIGHER underlying index.
const moveLayerUp = async (index: number) => {
    if (layersLocked.value) return;
    if (!currentMap.value || index >= currentMap.value.layers.length - 1) return;
    await applyLayerCommand({ op: 'move', index, to: index + 1 });

};

// "Down" in the panel = toward the visual BOTTOM = toward a LOWER underlying index.
const moveLayerDown = async (index: number) => {
    if (layersLocked.value) return;
    if (!currentMap.value || index <= 0) return;
    await applyLayerCommand({ op: 'move', index, to: index - 1 });

};
</script>

<template>
  <div class="layer-manager">
    <div class="layer-header">
      <h3>{{ $t('map.layers.title') }}</h3>
      <button
        v-if="!layersLocked"
        type="button"
        class="add-layer-btn md-btn md-btn--quiet md-btn--icon"
        :title="$t('map.layers.addLayerTitle', { action: $t('common.add'), type: $t('map.layers.layerNoun') })"
        @click="isCreatingLayer = !isCreatingLayer"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <line
            x1="12"
            y1="5"
            x2="12"
            y2="19"
          />
          <line
            x1="5"
            y1="12"
            x2="19"
            y2="12"
          />
        </svg>
      </button>
    </div>

    <div
      v-if="isCreatingLayer && !layersLocked"
      class="create-form"
    >
      <input
        v-model="newLayerName"
        class="md-input"
        :placeholder="$t('map.layers.namePlaceholder')"
        autoFocus
        @keyup.enter="createLayer"
      >
      <button
        type="button"
        class="action-btn md-btn md-btn--primary md-btn--icon"
        @click="createLayer"
      >
        ✓
      </button>
    </div>

    <div class="layer-list">
      <!-- Formats that declare `lockedLayers` manage their planes structurally
                 (RMVA's z0/z1/z2/shadow live in the map editor's Auto mode), so the
                 manual render-layer list is replaced by a single read-only row. -->
      <div
        v-if="layersLocked"
        class="layer-item layer-item--auto"
      >
        <span class="layer-name">{{ $t('map.layers.autoManaged') }}</span>
        <span class="events-badge">{{ $t('map.layers.locked') }}</span>
      </div>

      <!-- Render layers, top-first: the panel's top item is the visually
                 topmost layer (highest underlying index); index 0 sits at the
                 bottom, matching RGSS3 (z0 = ground/bottom). -->
      <div
        v-for="{ layer, index } in (layersLocked ? [] : displayLayers)"
        :key="'layer-' + index"
        class="layer-item"
        :class="{ active: store.currentLayer === String(index) }"
        role="button"
        tabindex="0"
        @click="selectLayer(index)"
        @keydown.enter.prevent="selectLayer(index)"
        @keydown.space.prevent="selectLayer(index)"
      >
        <span class="layer-name">{{ layer.name }}</span>

        <div class="layer-actions">
          <button
            v-if="!layersLocked"
            class="md-btn md-btn--quiet md-btn--icon"
            :title="$t('map.layers.moveUp')"
            :aria-label="$t('map.layers.moveUp')"
            :disabled="index === (currentMap?.layers.length ?? 0) - 1"
            @click.stop="moveLayerUp(index)"
          >
            ↑
          </button>
          <button
            v-if="!layersLocked"
            class="md-btn md-btn--quiet md-btn--icon"
            :title="$t('map.layers.moveDown')"
            :aria-label="$t('map.layers.moveDown')"
            :disabled="index === 0"
            @click.stop="moveLayerDown(index)"
          >
            ↓
          </button>
          <button
            class="md-btn md-btn--quiet md-btn--icon"
            :title="$t('common.rename')"
            :aria-label="$t('common.rename')"
            @click.stop="renameLayer(index)"
          >
            ✎
          </button>
          <button
            v-if="!layersLocked"
            class="md-btn md-btn--quiet md-btn--icon md-btn--danger"
            :title="$t('common.delete')"
            :aria-label="$t('common.delete')"
            :disabled="(currentMap?.layers.length ?? 0) <= 1"
            @click.stop="deleteLayer(index)"
          >
            ×
          </button>
        </div>
      </div>

      <!-- Events layer (always at bottom, not deletable). For RMVA, event
                 placement lives in the map editor's own toolbar, so this row is
                 hidden to avoid driving currentLayer away from Auto. -->
      <div
        v-if="!layersLocked"
        class="layer-item events-layer"
        :class="{ active: store.currentLayer === 'events' }"
        @click="selectLayer('events')"
      >
        <span class="layer-name">
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            style="margin-right: var(--medot-space-1, 4px); vertical-align: middle;"
          >
            <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
          </svg>
          {{ $t('map.layers.events') }}
        </span>
        <span class="events-badge">{{ $t('map.layers.locked') }}</span>
      </div>
    </div>

    <div
      v-if="!layersLocked"
      class="active-info"
    >
      <p>
        {{ $t('map.layers.current') }} <strong>{{ store.currentLayer === 'events' ? $t('map.layers.events') :
          (currentMap?.layers[parseInt(store.currentLayer)]?.name || '—') }}</strong>
      </p>
    </div>
  </div>
</template>

<style scoped>
.layer-manager {
    display: flex;
    flex-direction: column;
    height: 100%;
    background-color: transparent;
    color: var(--medot-text-strong);
    padding: var(--medot-space-5, 20px);
    box-sizing: border-box;
}

.layer-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid var(--medot-border);
    padding-bottom: var(--medot-space-3, 12px);
    margin-bottom: var(--medot-space-3, 12px);
}

h3 {
    margin: 0;
    font-size: 1.05rem;
    font-weight: 600;
    color: var(--medot-heading);
    text-transform: uppercase;
    letter-spacing: 0.5px;
}

.create-form {
    display: flex;
    gap: var(--medot-space-1, 4px);
    margin-bottom: 10px;
}

.create-form .md-input {
    flex: 1;
}

.layer-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1;
    overflow-y: auto;
}

.layer-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--medot-space-2, 8px);
    /* Vertical padding keeps the row at ~38px now that the row actions are
       the primitive's 28×28 button instead of a 20px inline glyph. */
    padding: 5px 12px;
    cursor: pointer;
    border-radius: var(--ui-radius, 0px);
    border: 1px solid var(--medot-border);
    background-color: var(--medot-surface);
    transition: all var(--medot-duration-normal, 200ms) var(--medot-ease-standard, cubic-bezier(0.4, 0, 0.2, 1));
    font-size: 0.9rem;
    color: var(--medot-muted);
    position: relative;
}

.layer-item:hover {
    background-color: var(--medot-raised);
    border-color: var(--medot-muted);
    color: var(--medot-text);
}

.layer-item.active {
    background: var(--medot-accent-solid);
    border-color: var(--medot-accent);
    color: var(--medot-text-on-accent);
    font-weight: 500;
    box-shadow: none;
}

.layer-item.active::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 4px;
    border-radius: var(--ui-radius, 0px);
    background-color: var(--medot-accent-bright);
}

.layer-name {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    display: flex;
    align-items: center;
}

.layer-actions {
    display: none;
    gap: 2px;
    align-items: center;
}

.layer-item:hover .layer-actions {
    display: flex;
}

/* Hide actions for active item to keep it clean unless hovered */
.layer-item.active .layer-actions {
    display: none;
}

.layer-item.active:hover .layer-actions {
    display: flex;
}

/* The active row paints its own foreground (white on accent), so row actions
   inherit it instead of the muted rest color the quiet primitive would set. */
.layer-item.active .layer-actions .md-btn {
    color: inherit;
}

/* Keep the destructive hover signal readable on the accent-filled row. */
.layer-item.active .layer-actions .md-btn--danger:hover:not(:disabled) {
    background-color: rgb(var(--medot-neutral-wash-rgb) / 0.2);
    color: inherit;
}

.events-layer {
    margin-top: var(--medot-space-2, 8px);
    border-style: dashed;
    background-color: rgba(255, 0, 0, 0.05);
}

.layer-item--auto {
    border-style: dashed;
    cursor: default;
    opacity: 0.85;
}

.layer-item--auto:hover {
    background-color: var(--medot-surface);
    border-color: var(--medot-border);
    color: var(--medot-muted);
}

.events-layer.active {
    background: #b62324;
    border-color: var(--medot-danger);
    box-shadow: none;
}

.events-layer.active::before {
    background-color: var(--medot-danger-text);
}

.events-badge {
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    opacity: 0.5;
    padding: 2px 6px;
    border: 1px solid currentColor;
    border-radius: var(--ui-radius, 0px);
}

.active-info {
    margin-top: auto;
    font-size: var(--medot-font-size-base, 13px);
    color: var(--medot-muted);
    padding: var(--medot-space-3, 12px);
    background: rgb(var(--medot-border-rgb, 48 54 61) / 0.3);
    border-radius: var(--ui-radius, 0px);
    border: 1px dashed var(--medot-border);
}

.active-info strong {
    color: var(--medot-accent);
}
</style>
