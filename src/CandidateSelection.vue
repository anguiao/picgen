<script setup lang="ts">
import { ArrowRight } from '@lucide/vue'
import type { Creation } from '../shared/workspace.ts'
import VersionImage from './VersionImage.vue'

defineProps<{ creation: Creation; disabled: boolean }>()
const emit = defineEmits<{ select: [versionId: string] }>()
</script>

<template>
  <div class="stage-heading">
    <h1 id="workspace-title">选一张开始精修</h1>
    <p class="long-text">{{ creation.prompt }}</p>
  </div>
  <div class="image-pair">
    <VersionImage
      v-for="candidate in creation.candidates"
      :id="candidate.id"
      :key="candidate.id"
      :label="`候选 ${candidate.choice}`"
    >
      <button type="button" class="solid" :disabled="disabled" @click="emit('select', candidate.id)">
        用 {{ candidate.choice }} 精修 <ArrowRight />
      </button>
      <template #preview="{ close }">
        <button type="button" class="outline" @click="close">返回选图</button>
        <button type="button" class="primary" :disabled="disabled" @click="close(); emit('select', candidate.id)">
          用 {{ candidate.choice }} 精修 <ArrowRight />
        </button>
      </template>
    </VersionImage>
  </div>
  <p class="caption">点击图片放大预览，选定底图后，另一张仅供回看。</p>
</template>
