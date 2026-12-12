<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowLeft, Check, Columns2, GalleryHorizontal, GripVertical, Undo2 } from '@lucide/vue'
import type { CreationVersion, EditDecision } from '../shared/workspace.ts'
import { imageUrl } from './api.ts'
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
const sourceLabel = computed(() => props.base && `${props.returnLabel ? '当时使用的底图' : '本轮底图'} · ${versionLabel(props.base)}`)
const resultLabel = computed(() => {
  const context = props.returnLabel ? (props.base ? '当时生成的结果' : '最初生成的候选') : '待采用'
  return `${context} · ${versionLabel(props.version)}`
})
const wipe = ref(false)
const split = ref(50)
const ratio = ref(1)

function measureBase(event: Event) {
  const image = event.target as HTMLImageElement
  ratio.value = image.naturalWidth / image.naturalHeight
}
</script>

<template>
  <section class="comparison" aria-labelledby="workspace-title">
    <div class="comparison-heading">
      <h1 id="workspace-title">{{ title }}</h1>
      <div v-if="base" class="display-mode" role="group" aria-label="对照方式">
        <button type="button" :aria-pressed="!wipe" @click="wipe = false"><Columns2 />并排</button>
        <button type="button" :aria-pressed="wipe" @click="wipe = true"><GalleryHorizontal />滑动</button>
      </div>
    </div>
    <div v-if="base && wipe" class="wipe-frame">
      <div class="wipe" :style="{ '--split': split + '%', '--ratio': ratio }">
        <img :src="imageUrl(base.id)" :alt="sourceLabel" @load="measureBase">
        <img class="after" :src="imageUrl(version.id)" :alt="resultLabel">
        <span class="source-label">{{ versionLabel(base) }}</span>
        <span class="result-label">{{ versionLabel(version) }}</span>
        <div class="divider"><GripVertical /></div>
        <input v-model.number="split" type="range" min="0" max="100" aria-label="底图显示比例">
      </div>
    </div>
    <div v-else class="image-pair" :class="{ single: !base }">
      <VersionImage v-if="base" :id="base.id" :label="sourceLabel!" />
      <VersionImage :id="version.id" :label="resultLabel" />
    </div>
    <div class="decision">
      <p class="long-text">{{ version.prompt }}</p>
      <div class="actions">
        <button v-if="returnLabel" type="button" class="solid" :disabled="disabled" @click="emit('return')">
          <ArrowLeft /> {{ returnLabel }}
        </button>
        <template v-else>
          <button type="button" class="outline" :disabled="disabled" @click="emit('decide', { versionId: version.id, decision: 'revise' })">
            <Undo2 /> 保留底图，改写要求
          </button>
          <button type="button" class="primary" :disabled="disabled" @click="emit('decide', { versionId: version.id, decision: 'adopt' })">
            <Check /> 采用这张
          </button>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.comparison {
  min-height: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--gap);
}

.comparison-heading, .display-mode {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.display-mode {
  padding: 3px;
  background: var(--surface);
  box-shadow: var(--small-shadow);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  gap: 3px;
}

.display-mode button {
  font-size: 13px;
  height: 30px;
  padding: 0 10px;
  color: var(--secondary);
  border-radius: var(--radius-xs);
}

.display-mode button[aria-pressed='true'] {
  color: var(--text);
  background: var(--hover);
}

.decision {
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--small-shadow);
  border-radius: var(--radius-lg);
  margin-inline: auto;
  width: min(100%, 800px);
  padding: 14px 18px;
  display: flex;
  align-items: center;
  gap: 16px;
}

.decision .long-text { margin: 0; flex: 1; text-align: left; }

.wipe-frame {
  flex: 1;
  min-height: 0;
  container-type: size;
  display: grid;
  place-items: center;
}

.wipe {
  position: relative;
  width: min(100cqw, 100cqh * var(--ratio));
  aspect-ratio: var(--ratio);
  border-radius: var(--radius-md);
  background: var(--hover);
  overflow: hidden;
}

.wipe img, .wipe input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.after {
  background: var(--hover);
  clip-path: inset(0 0 0 var(--split));
}

.divider {
  position: absolute;
  height: 100%;
  width: 2px;
  background: white;
  box-shadow: 0 0 4px #0006;
  left: var(--split);
  display: grid;
  place-content: center;
}

.divider .lucide {
  color: #242424;
  width: 32px;
  height: 32px;
  padding: 6px;
  background: white;
  box-shadow: 0 1px 6px #0003;
  border-radius: 50%;
}

.wipe input { opacity: 0; margin: 0; cursor: ew-resize; touch-action: pan-y; }
.wipe:focus-within { outline: 2px solid var(--accent); }
.wipe span {
  position: absolute;
  top: 12px;
  font-size: 12px;
  background: #19191abf;
  color: white;
  border-radius: var(--radius-xs);
  padding: 4px 8px;
}
.source-label { left: 12px; }
.result-label { right: 12px; }

@media (max-width: 740px) {
  .decision { flex-direction: column; gap: 10px; padding: 12px; }
  .decision .long-text { flex: auto; }
  .actions { width: 100%; }
  .display-mode button { padding: 0 8px; font-size: 12px; }
  .actions button { padding-inline: 10px; }
}

@media (max-width: 375px) {
  .actions .lucide, .display-mode .lucide { display: none; }
}
</style>
