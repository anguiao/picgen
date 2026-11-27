<script setup lang="ts">
import { computed } from 'vue'
import { promptLimit, type CreationVersion } from '../shared/workspace.ts'
import { conflictMessage, type SaveState } from './use-draft.ts'
import VersionImage from './VersionImage.vue'

const props = defineProps<{
  base: CreationVersion
  disabled: boolean
  generationStatus: string
  error: string | null
  saveState: SaveState
}>()
const instruction = defineModel<string>({ required: true })
const emit = defineEmits<{ generate: [sourceVersionId: string]; save: []; loadLatest: [] }>()
const status = computed(() => props.generationStatus || ({
  idle: '修改意见会自动保存到本机',
  saving: '正在保存…',
  saved: '修改意见已保存',
  error: '保存失败',
  conflict: conflictMessage,
})[props.saveState])
</script>

<template>
  <div class="refinement">
    <VersionImage :version="base" context="当前底图" downloadable />
    <div class="draft">
      <label for="instruction">修改意见</label>
      <textarea
        id="instruction"
        v-model="instruction"
        rows="4"
        :maxlength="promptLimit"
        :disabled="disabled"
        :readonly="saveState === 'conflict'"
        aria-describedby="instruction-status"
      ></textarea>
      <p v-if="error && !generationStatus" role="alert" class="workspace-error">{{ error }}</p>
      <div class="draft-footer">
        <p id="instruction-status" role="status" :data-state="generationStatus ? undefined : saveState">{{ status }}</p>
        <button v-if="saveState === 'error' && !generationStatus" type="button" @click="emit('save')">重试保存</button>
        <button v-if="saveState === 'conflict'" type="button" :disabled="disabled" @click="emit('loadLatest')">载入最新草稿</button>
      </div>
      <div class="draft-actions">
        <button type="button" class="primary" :disabled="disabled || saveState === 'conflict' || !instruction.trim()" @click="emit('generate', base.id)">
          {{ error ? '重试生成修改稿' : '生成修改稿' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.refinement {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: clamp(8px, 3vw, 22px);
}

textarea {
  min-height: 96px;
}

@media (max-width: 540px) {
  .refinement {
    grid-template-columns: 1fr;
  }
}
</style>
