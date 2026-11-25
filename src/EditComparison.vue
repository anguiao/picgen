<script setup lang="ts">
import { computed } from 'vue'
import type { CreationVersion, EditDecision } from '../shared/workspace.ts'
import VersionImage from './VersionImage.vue'
import { versionLabel } from './version-label.ts'

const props = defineProps<{
  base?: CreationVersion
  version: CreationVersion
  returnLabel?: string
  disabled: boolean
}>()
const emit = defineEmits<{ decide: [decision: EditDecision]; return: [] }>()
const title = computed(() => `${props.returnLabel ? '回看' : '对照'}${versionLabel(props.version)}`)
const resultContext = computed(() => {
  if (!props.returnLabel) return '待采用'
  return props.base ? '当时生成的结果' : '最初生成的候选'
})
</script>

<template>
  <section aria-labelledby="workspace-title">
    <div class="comparison-heading">
      <h1 id="workspace-title">{{ title }}</h1>
      <button v-if="returnLabel" type="button" :disabled="disabled" @click="emit('return')">{{ returnLabel }}</button>
      <button
        v-else
        type="button"
        class="primary"
        :disabled="disabled"
        @click="emit('decide', { versionId: version.id, decision: 'adopt' })"
      >采用这张</button>
    </div>
    <p class="instruction">{{ version.prompt }}</p>
    <div class="comparison" :class="{ 'single-image': !base }">
      <VersionImage v-if="base" :version="base" :context="returnLabel ? '当时使用的底图' : '本轮底图'" :downloadable="!returnLabel">
        <button
          v-if="!returnLabel"
          type="button"
          :disabled="disabled"
          @click="emit('decide', { versionId: version.id, decision: 'revise' })"
        >保留底图，改写要求</button>
      </VersionImage>
      <VersionImage :version="version" :context="resultContext" />
    </div>
  </section>
</template>

<style scoped>
.comparison-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px 16px;
}

.comparison-heading h1 {
  margin: 0;
}

.instruction {
  margin: 12px 0 18px;
  color: #53645a;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.comparison {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: clamp(8px, 3vw, 22px);
}

.single-image {
  grid-template-columns: minmax(0, 1fr);
  max-width: 480px;
}
</style>
