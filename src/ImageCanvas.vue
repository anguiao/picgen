<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Maximize2, Minus, Plus, Scan, X } from '@lucide/vue'

defineProps<{ src: string; label: string; preview?: boolean }>()
const emit = defineEmits<{ expand: []; close: [] }>()
const frame = ref<HTMLDivElement>()
const original = ref({ width: 0, height: 0 })
const area = ref({ width: 0, height: 0 })
const scale = ref<number>()
const offset = ref({ x: 0, y: 0 })
const drag = ref<{ x: number; y: number; pointer: number }>()
const fit = computed(() => original.value.width
  ? Math.min(area.value.width / original.value.width, area.value.height / original.value.height, 1)
  : 0)
const zoom = computed(() => scale.value ?? fit.value)
const percent = computed(() => Math.round(zoom.value * 100))
const minimum = computed(() => Math.min(fit.value, 0.1))
const canPan = computed(() => zoom.value > fit.value)
let moved = false

function reset() {
  scale.value = undefined
  offset.value = { x: 0, y: 0 }
}

const resize = new ResizeObserver(([entry]) => {
  area.value = entry.contentRect
  reset()
})
onMounted(() => resize.observe(frame.value!))
onUnmounted(() => resize.disconnect())

function loaded(event: Event) {
  const image = event.target as HTMLImageElement
  original.value = { width: image.naturalWidth, height: image.naturalHeight }
  reset()
}

function move(x: number, y: number) {
  const dx = Math.max(0, (original.value.width * zoom.value - area.value.width) / 2)
  const dy = Math.max(0, (original.value.height * zoom.value - area.value.height) / 2)
  offset.value = { x: Math.min(dx, Math.max(-dx, x)), y: Math.min(dy, Math.max(-dy, y)) }
}

function setZoom(value: number, x = 0, y = 0) {
  if (!fit.value) return
  const before = zoom.value
  scale.value = Math.min(4, Math.max(minimum.value, value))
  const factor = zoom.value / before
  move(x + (offset.value.x - x) * factor, y + (offset.value.y - y) * factor)
}

function zoomAt(event: MouseEvent, value: number) {
  const rect = frame.value!.getBoundingClientRect()
  setZoom(value,
    event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2)
}

function wheel(event: WheelEvent) {
  if (!event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  zoomAt(event, zoom.value * Math.exp(-event.deltaY / 160))
}

function toggleZoom(event: MouseEvent) {
  if (moved || event.detail > 1) return
  if (canPan.value) reset()
  else if (event.target instanceof HTMLImageElement) zoomAt(event, fit.value === 1 ? 2 : 1)
}

function startDrag(event: PointerEvent) {
  moved = false
  if (event.button !== 0 || !event.isPrimary || !canPan.value) return
  frame.value!.setPointerCapture(event.pointerId)
  drag.value = { x: event.clientX - offset.value.x, y: event.clientY - offset.value.y, pointer: event.pointerId }
}

function pan(event: PointerEvent) {
  if (event.pointerId !== drag.value?.pointer) return
  const x = event.clientX - drag.value.x
  const y = event.clientY - drag.value.y
  if (!moved && Math.hypot(x - offset.value.x, y - offset.value.y) < 3) return
  moved = true
  move(x, y)
}
</script>

<template>
  <div class="image-canvas">
    <div class="canvas-bar">
      <div class="image-info">
        <span>{{ label }}</span>
        <span v-if="original.width" class="dimensions">{{ original.width }} × {{ original.height }}</span>
      </div>
      <div class="zoom-tools">
        <button type="button" aria-label="缩小" title="缩小" :disabled="zoom <= minimum" @click="setZoom(zoom / 1.25)"><Minus /></button>
        <button type="button" class="percent" aria-label="原始尺寸" title="原始尺寸" @click="setZoom(1)">{{ percent }}%</button>
        <button type="button" aria-label="放大" title="放大" :disabled="zoom >= 4" @click="setZoom(zoom * 1.25)"><Plus /></button>
        <span class="divider"></span>
        <button type="button" aria-label="适应画布" title="适应画布" @click="reset"><Scan /></button>
        <button v-if="preview" type="button" autofocus aria-label="关闭预览" title="关闭预览 (Esc)" @click="emit('close')"><X /></button>
        <button v-else type="button" aria-label="放大预览" title="放大预览" @click="emit('expand')"><Maximize2 /></button>
      </div>
    </div>
    <div
      ref="frame"
      class="frame"
      :class="{ pannable: canPan, dragging: drag }"
      @pointerdown="startDrag"
      @pointermove="pan"
      @lostpointercapture="drag = undefined"
      @click="toggleZoom"
      @wheel="wheel"
    >
      <img
        :src="src"
        :alt="label"
        draggable="false"
        :style="{ width: original.width * zoom + 'px', transform: `translate(${offset.x}px, ${offset.y}px)` }"
        @load="loaded"
      >
    </div>
  </div>
</template>

<style scoped>
.image-canvas {
  min-height: 0;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: clamp(12px, 2.6vh, 28px);
}

.canvas-bar, .zoom-tools, .image-info {
  display: flex;
  align-items: center;
}

.canvas-bar {
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.image-info {
  gap: 12px;
  flex-wrap: wrap;
  font-size: 14px;
  font-weight: 600;
}

.dimensions {
  color: var(--muted);
  font-size: 12px;
  font-weight: 450;
  font-variant-numeric: tabular-nums;
}

.zoom-tools {
  padding: 3px;
  margin-left: auto;
  background: var(--surface);
  box-shadow: var(--small-shadow);
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
}

.zoom-tools button {
  padding: 0;
  min-width: 31px;
  height: 29px;
  border-radius: var(--radius-xs);
  color: var(--secondary);
}

.zoom-tools .percent {
  width: 50px;
  font-size: 13px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.zoom-tools .lucide {
  width: 16px;
  height: 16px;
}

.divider {
  width: 1px;
  height: 15px;
  background: var(--line);
  margin: 0 4px;
}

.frame {
  position: relative;
  min-height: 0;
  flex: 1;
  display: grid;
  grid-template: 100% / 100%;
  place-items: center;
  overflow: hidden;
  user-select: none;
}

.frame img {
  display: block;
  border-radius: var(--radius-xs);
  box-shadow: 0 2px 5px #18152016, 0 8px 28px #1e1b270d;
}

.frame:not(.pannable) img { cursor: zoom-in; }
.pannable { cursor: grab; touch-action: none; }
.dragging { cursor: grabbing; }

@media (max-width: 600px) {
  .image-info { flex-direction: column; gap: 1px; align-items: start; font-size: 12px; }
  .dimensions { font-size: 11px; }
  .zoom-tools button { min-width: 30px; height: 32px; }
  .zoom-tools .percent { width: 42px; font-size: 12px; }
  .divider { margin: 0 2px; }
}
</style>
