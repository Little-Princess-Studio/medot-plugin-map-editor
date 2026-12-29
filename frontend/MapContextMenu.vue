<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';

const props = defineProps<{
  x: number;
  y: number;
  mapName: string;
}>();

const emit = defineEmits<{
  (e: 'rename'): void;
  (e: 'delete'): void;
  (e: 'resize'): void;
  (e: 'close'): void;
}>();

const menuRef = ref<HTMLDivElement | null>(null);
const menuWidth = ref(160);
const menuHeight = ref(150);

// Calculate adjusted position to keep menu within viewport
const adjustedPosition = computed(() => {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  
  let adjustedX = props.x;
  let adjustedY = props.y;
  
  // Check right edge
  if (props.x + menuWidth.value > viewportWidth) {
    adjustedX = viewportWidth - menuWidth.value - 8;
  }
  
  // Check bottom edge
  if (props.y + menuHeight.value > viewportHeight) {
    adjustedY = viewportHeight - menuHeight.value - 8;
  }
  
  // Ensure minimum position
  adjustedX = Math.max(8, adjustedX);
  adjustedY = Math.max(8, adjustedY);
  
  return { x: adjustedX, y: adjustedY };
});

const handleRename = () => {
  emit('rename');
  emit('close');
};

const handleDelete = () => {
  emit('delete');
  emit('close');
};

const handleResize = () => {
  emit('resize');
  emit('close');
};

const handleClickOutside = (event: MouseEvent) => {
  if (menuRef.value && !menuRef.value.contains(event.target as Node)) {
    emit('close');
  }
};

const handleEscape = (event: KeyboardEvent) => {
  if (event.key === 'Escape') {
    emit('close');
  }
};

onMounted(() => {
  // Measure actual menu size
  if (menuRef.value) {
    const rect = menuRef.value.getBoundingClientRect();
    menuWidth.value = rect.width;
    menuHeight.value = rect.height;
  }
  
  document.addEventListener('click', handleClickOutside);
  document.addEventListener('keydown', handleEscape);
});

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
  document.removeEventListener('keydown', handleEscape);
});
</script>

<template>
  <div
    ref="menuRef"
    class="map-context-menu"
    role="menu"
    :aria-label="$t('map.contextMenu.ariaLabel', { name: mapName })"
    :style="{ left: `${adjustedPosition.x}px`, top: `${adjustedPosition.y}px` }"
    @click.stop
  >
    <div class="menu-header">
      <span>{{ mapName }}</span>
    </div>
    
    <div class="menu-items">
      <button
        type="button"
        class="md-row"
        role="menuitem"
        @click="handleRename"
      >
        <span class="item-icon">✎</span>
        <span class="md-row__title">{{ $t('common.rename') }}</span>
      </button>
      
      <button
        type="button"
        class="md-row"
        role="menuitem"
        @click="handleResize"
      >
        <span class="item-icon">📐</span>
        <span class="md-row__title">{{ $t('map.contextMenu.resize') }}</span>
      </button>
      
      <div class="menu-divider" />
      
      <button
        type="button"
        class="md-row delete-item"
        role="menuitem"
        @click="handleDelete"
      >
        <span class="item-icon">🗑️</span>
        <span class="md-row__title">{{ $t('common.delete') }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.map-context-menu {
  position: fixed;
  background: var(--medot-surface);
  border: 1px solid var(--medot-border);
  border-radius: var(--ui-radius, 0px);
  min-width: 160px;
  box-shadow: none;
  z-index: var(--medot-z-transient, 7000);
  overflow: hidden;
}

.menu-header {
  padding: 10px 12px;
  background: var(--medot-canvas);
  border-bottom: 1px solid var(--medot-border);
  font-weight: 600;
  font-size: var(--medot-font-size-sm, 12px);
  color: var(--medot-muted);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.menu-items {
  padding: var(--medot-space-1, 4px) 0;
}

.menu-divider {
  height: 1px;
  background: var(--medot-border);
  margin: var(--medot-space-1, 4px) 0;
}

.delete-item {
  color: var(--medot-danger);
}

.delete-item:hover:not(:disabled) {
  background: rgb(var(--medot-danger-rgb, 248 81 73) / 0.1);
}

.item-icon {
  flex: 0 0 auto;
  font-size: var(--medot-font-size-md, 14px);
}
</style>
