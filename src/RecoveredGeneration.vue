<script setup lang="ts">
import { computed } from 'vue'
import type { GenerationResult } from '../shared/workspace.ts'
import VersionImage from './VersionImage.vue'

const props = defineProps<{ result: GenerationResult; disabled: boolean }>()
const emit = defineEmits<{ return: [] }>()
const title = computed(() => {
  const { kind, status } = props.result.request
  return (kind === 'edit' ? '本次精修' : '本次候选生成') +
    ({ completed: '已完成', failed: '失败', interrupted: '已中断', running: '进行中' })[status]
})
const images = computed(() => {
  const { request, creation } = props.result
  if (!creation) return []
  if (request.kind === 'creation') {
    return creation.versions.filter(version => version.status === 'candidate').map(version => ({ version, context: '本次候选' }))
  }
  return creation.versions.filter(version => version.id === request.sourceVersionId || version.id === request.resultVersionId)
    .map(version => ({ version, context: version.id === request.sourceVersionId ? '本轮底图' : '本次修改稿' }))
})
</script>

<template>
  <section aria-labelledby="workspace-title">
    <h1 id="workspace-title">{{ title }}</h1>
    <p class="submitted-prompt">{{ result.request.prompt }}</p>
    <p v-if="result.request.error" role="alert" class="workspace-error">{{ result.request.error }}</p>
    <div v-if="images.length" class="result-images">
      <VersionImage v-for="image in images" :key="image.version.id" :version="image.version" :context="image.context" />
    </div>
    <button type="button" :disabled="disabled" @click="emit('return')">打开当前工作区</button>
  </section>
</template>

<style scoped>
.submitted-prompt {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.result-images {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr));
  gap: 12px;
  margin-bottom: 16px;
}
</style>
