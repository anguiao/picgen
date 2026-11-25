<script setup lang="ts">
import { nextTick, ref } from 'vue'
import type { CandidateVersion, Creation } from '../shared/workspace.ts'
import { imageUrl } from './api.ts'

const props = defineProps<{ creation: Creation; disabled: boolean }>()
const emit = defineEmits<{ select: [versionId: string] }>()
const preview = ref<CandidateVersion>()
const dialog = ref<HTMLDialogElement>()

async function openPreview(candidate: CandidateVersion) {
  preview.value = candidate
  await nextTick()
  dialog.value!.showModal()
}

function choosePreview() {
  emit('select', preview.value!.id)
  dialog.value!.close()
}

function label(candidate: CandidateVersion) {
  return candidate.id === props.creation.currentBaseVersionId
    ? `当前底图 · 候选 ${candidate.choice}`
    : `候选 ${candidate.choice}`
}
</script>

<template>
  <p v-if="!creation.selectedCandidateId" class="creation-prompt">{{ creation.prompt }}</p>

  <div class="candidate-grid">
    <figure v-for="candidate in creation.candidates" :key="candidate.id" class="candidate">
      <button
        type="button"
        class="candidate-image"
        :aria-label="`放大候选 ${candidate.choice}`"
        @click="openPreview(candidate)"
      >
        <img :src="imageUrl(candidate.id)" :alt="`候选 ${candidate.choice}`">
        <span aria-hidden="true">↗</span>
      </button>
      <figcaption>
        <span>{{ label(candidate) }}</span>
        <button
          v-if="!creation.selectedCandidateId"
          type="button"
          class="primary"
          :disabled="disabled"
          @click="emit('select', candidate.id)"
        >用 {{ candidate.choice }} 精修</button>
      </figcaption>
    </figure>
  </div>

  <dialog ref="dialog" class="preview" aria-labelledby="preview-title">
    <template v-if="preview">
      <h2 id="preview-title">候选 {{ preview.choice }} · 放大预览</h2>
      <img :src="imageUrl(preview.id)" :alt="`候选 ${preview.choice}`">
      <div class="preview-actions">
        <button type="button" autofocus @click="dialog!.close()">
          {{ creation.selectedCandidateId ? '返回精修' : '返回选图' }}
        </button>
        <button
          v-if="!creation.selectedCandidateId"
          type="button"
          class="primary"
          :disabled="disabled"
          @click="choosePreview"
        >用 {{ preview.choice }} 精修</button>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
.creation-prompt {
  margin: -8px 0 20px;
  color: #53645a;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.candidate-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: clamp(8px, 3vw, 22px);
}

.candidate {
  margin: 0;
  padding: clamp(8px, 2vw, 14px);
  background: #fff;
  border: 1px solid #dce2d9;
  border-radius: 14px;
}

.candidate-image {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  aspect-ratio: 1;
  overflow: hidden;
  cursor: zoom-in;
  background: #f1f4ed;
  border-color: transparent;
}

.candidate-image img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.candidate-image span {
  position: absolute;
  inset: auto 8px 8px auto;
  border-radius: 4px;
  padding: 1px 6px;
  background: #fff;
  font-size: 16px;
}

figcaption,
.preview-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 12px;
}

figcaption span {
  font-size: 14px;
  font-weight: 600;
}

.preview {
  width: max-content;
  max-width: calc(100vw - 30px);
  max-height: calc(100dvh - 30px);
  padding: clamp(14px, 3vw, 24px);
  border: 1px solid #dce2d9;
  border-radius: 14px;
  color: inherit;
  background: #fff;
}

.preview::backdrop {
  background: #12251cc4;
}

.preview h2 {
  margin: 0 0 12px;
  font-size: 20px;
}

.preview img {
  display: block;
  width: 100%;
  min-width: min(320px, calc(100vw - 88px));
  max-width: min(1040px, calc(100vw - 88px));
  max-height: calc(100dvh - 180px);
  object-fit: contain;
  background: #f1f4ed;
}
</style>
