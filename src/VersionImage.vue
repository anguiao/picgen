<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { Maximize2 } from '@lucide/vue'
import { imageUrl } from './api.ts'
import ImageCanvas from './ImageCanvas.vue'

defineProps<{ id: string; label: string; interactive?: boolean }>()
const dialog = ref<HTMLDialogElement>()
const previewing = ref(false)

async function openPreview() {
  previewing.value = true
  await nextTick()
  dialog.value!.showModal()
}
</script>

<template>
  <ImageCanvas v-if="interactive" :key="id" :src="imageUrl(id)" :label="label" @expand="openPreview" />
  <figure v-else :class="{ actionable: !!$slots.default }">
    <button class="artwork" type="button" :aria-label="`放大${label}`" @click="openPreview">
      <img :src="imageUrl(id)" :alt="label">
      <span class="enlarge"><Maximize2 /></span>
    </button>
    <figcaption>
      <span>{{ label }}</span>
      <slot />
    </figcaption>
  </figure>
  <dialog ref="dialog" class="preview" :aria-label="`${label} · 放大预览`" @close="previewing = false">
    <template v-if="previewing">
      <ImageCanvas :src="imageUrl(id)" :label="label" preview @close="dialog!.close()" />
      <div v-if="$slots.preview" class="actions">
        <slot name="preview" :close="() => dialog!.close()" />
      </div>
    </template>
  </dialog>
</template>

<style scoped>
figure {
  --caption: 20px;
  --spacing: 14px;
  container-type: size;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: var(--spacing);
  min-height: 0;
  min-width: 0;
  margin: 0;
}

.actionable { --caption: 38px; }
.artwork {
  position: relative;
  height: auto;
  padding: 0;
  border: 0;
  cursor: zoom-in;
  background: none;
}

.artwork:hover { background: none; }
.artwork img {
  display: block;
  max-width: 100cqw;
  max-height: calc(100cqh - var(--caption) - var(--spacing));
  border-radius: var(--radius-xs);
  box-shadow: var(--small-shadow);
}
.enlarge {
  position: absolute;
  bottom: 10px;
  right: 10px;
  padding: 7px;
  border-radius: var(--radius-sm);
  color: white;
  background: #1a1a1b99;
  display: flex;
  opacity: 0;
  transition: opacity .15s;
}

.artwork:hover .enlarge, .artwork:focus-visible .enlarge { opacity: 1; }

figcaption {
  font-weight: 550;
  font-size: 14px;
  line-height: 1.4;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px 22px;
}

.preview[open] {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100dvh;
  max-width: none;
  max-height: none;
  padding: clamp(12px, 2.5vw, 32px);
  background: var(--canvas);
  border: 0;
  overflow: auto;
  gap: 18px;
}

@media (max-width: 600px) {
  figure { --spacing: 8px; }
  figcaption { font-size: 13px; }
}
</style>
