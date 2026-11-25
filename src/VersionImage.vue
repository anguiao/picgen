<script setup lang="ts">
import { computed } from 'vue'
import type { CreationVersion } from '../shared/workspace.ts'
import { imageUrl } from './api.ts'

const props = defineProps<{ version: CreationVersion; context: string; downloadable?: boolean }>()
const label = computed(() => `${props.context} · ${props.version.choice ? `候选 ${props.version.choice}` : `修改稿 ${props.version.number}`}`)
const filename = computed(() => `PicGen-${props.version.choice ?? `v${props.version.number}`}.png`)
</script>

<template>
  <figure class="version-image">
    <img :src="imageUrl(version.id)" :alt="label">
    <figcaption>
      <span>{{ label }}</span>
      <a v-if="downloadable" :href="imageUrl(version.id)" :download="filename">导出 PNG</a>
      <slot />
    </figcaption>
  </figure>
</template>

<style scoped>
.version-image {
  min-width: 0;
  margin: 0;
  padding: clamp(8px, 2vw, 14px);
  border: 1px solid #dce2d9;
  border-radius: 14px;
  background: #fff;
}

img {
  display: block;
  width: 100%;
  aspect-ratio: 1;
  border-radius: 6px;
  object-fit: contain;
  background: #f1f4ed;
}

figcaption {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  margin-top: 12px;
  font-size: 14px;
  font-weight: 600;
}

a {
  color: #326849;
  text-underline-offset: 3px;
}
</style>
