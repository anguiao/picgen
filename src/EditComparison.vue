<script setup lang="ts">
import type { CreationVersion, EditDecision } from '../shared/workspace.ts'
import VersionImage from './VersionImage.vue'

defineProps<{
  base: CreationVersion
  pending: Extract<CreationVersion, { choice: null }>
  disabled: boolean
}>()
const emit = defineEmits<{ decide: [decision: EditDecision] }>()
</script>

<template>
  <section aria-labelledby="workspace-title">
    <div class="comparison-heading">
      <h1 id="workspace-title">对照修改稿 {{ pending.number }}</h1>
      <button type="button" class="primary" :disabled="disabled" @click="emit('decide', { versionId: pending.id, decision: 'adopt' })">采用这张</button>
    </div>
    <p class="instruction">{{ pending.prompt }}</p>
    <div class="comparison">
      <VersionImage :version="base" context="本轮底图" downloadable>
        <button type="button" :disabled="disabled" @click="emit('decide', { versionId: pending.id, decision: 'revise' })">保留底图，改写要求</button>
      </VersionImage>
      <VersionImage :version="pending" context="待采用" />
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
</style>
