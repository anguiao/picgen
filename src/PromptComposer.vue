<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, CloudCheck, LoaderCircle, Sparkles, TriangleAlert } from '@lucide/vue'
import { promptLimit } from '../shared/workspace.ts'
import { conflictMessage, type SaveState } from './use-draft.ts'

const props = defineProps<{
  creating?: boolean
  disabled: boolean
  generationStatus: string
  error: string | null
  saveState: SaveState
}>()
const emit = defineEmits<{ generate: []; save: []; loadLatest: [] }>()
const text = defineModel<string>({ required: true })
const input = ref<HTMLTextAreaElement>()
const status = computed(() => props.generationStatus || ({
  idle: props.creating ? '草稿会自动保存到本机' : '修改意见会自动保存到本机',
  saving: '正在保存…',
  saved: props.creating ? '草稿已保存' : '修改意见已保存',
  error: '保存失败',
  conflict: conflictMessage,
})[props.saveState])
const submitLabel = computed(() => props.creating
  ? (props.error ? '重试生成候选' : '生成 2 张候选')
  : (props.error ? '重试生成修改稿' : '生成修改稿'))
const blocked = computed(() => props.disabled || props.saveState === 'conflict' || !text.value.trim())

function shortcut(event: KeyboardEvent) {
  if (event.isComposing || !(event.metaKey || event.ctrlKey)) return
  event.preventDefault()
  if (!blocked.value) emit('generate')
}

defineExpose({ focus: () => input.value!.focus() })
</script>

<template>
  <form class="composer" :class="{ creating }" @submit.prevent="emit('generate')">
    <textarea
      :id="creating ? 'prompt' : 'instruction'"
      ref="input"
      v-model="text"
      :maxlength="promptLimit"
      :aria-label="creating ? '想生成什么图？' : '修改意见'"
      aria-describedby="draft-status"
      :placeholder="creating ? '描述你想生成的画面、风格和细节…' : '描述你想对这张图做的修改…'"
      :rows="creating ? 3 : 2"
      :disabled="disabled"
      :readonly="saveState === 'conflict'"
      @keydown.enter="shortcut"
    ></textarea>
    <p v-if="error && !generationStatus" role="alert" class="workspace-error">{{ error }}</p>
    <div class="composer-bottom">
      <div class="save-info">
        <p id="draft-status" role="status" :data-state="generationStatus ? 'generating' : saveState">
          <LoaderCircle v-if="generationStatus || saveState === 'saving'" class="spin" />
          <TriangleAlert v-else-if="saveState === 'error' || saveState === 'conflict'" />
          <Check v-else-if="saveState === 'saved'" />
          <CloudCheck v-else />
          {{ status }}
        </p>
        <button v-if="saveState === 'error' && !generationStatus" type="button" @click="emit('save')">重试保存</button>
        <button v-if="saveState === 'conflict'" type="button" :disabled="disabled" @click="emit('loadLatest')">载入最新草稿</button>
      </div>
      <span v-if="text.length >= promptLimit - 100" class="remaining">{{ text.length }} / {{ promptLimit }}</span>
      <button
        type="submit" class="primary" :disabled="blocked"
        aria-keyshortcuts="Control+Enter Meta+Enter" title="⌘ / Ctrl + Enter"
      >
        <Sparkles /> {{ submitLabel }}
      </button>
    </div>
  </form>
</template>

<style scoped>
.composer {
  width: min(100%, 760px);
  margin-inline: auto;
  padding: 15px 14px 12px;
  background: var(--surface);
  border: 1px solid var(--stroke);
  border-radius: var(--radius-xl);
  box-shadow: 0 3px 8px #19192907, 0 10px 28px #19192908;
  transition: border-color .15s, box-shadow .15s;
}

.composer:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--tint), 0 8px 26px #1919290d;
}

textarea {
  display: block;
  resize: none;
  width: 100%;
  margin-bottom: 8px;
  padding: 0 4px;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-size: 15px;
  line-height: 1.55;
  outline: none;
}

textarea::placeholder {
  color: var(--muted);
}

textarea:disabled {
  opacity: .75;
}

.composer-bottom, .save-info, #draft-status {
  display: flex;
  align-items: center;
  gap: 6px;
}

.composer-bottom, .save-info {
  flex-wrap: wrap;
  padding-left: 2px;
}

.save-info {
  flex: 1 1 124px;
}

#draft-status, .remaining {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}

#draft-status .lucide {
  width: 15px;
  height: 15px;
}

#draft-status[data-state='generating'] { color: var(--accent-text); }
#draft-status[data-state='conflict'], #draft-status[data-state='error'] { color: var(--danger); }
.remaining { font-variant-numeric: tabular-nums; margin-right: 6px; }

.composer-bottom .primary {
  margin-left: auto;
}

.workspace-error {
  margin: 0 4px 8px;
}

@media (max-width: 580px), (max-height: 570px) {
  .composer { padding: 12px; border-radius: var(--radius-lg); }
  textarea { font-size: 16px; }
  .save-info { padding-left: 0; }
  #draft-status { font-size: 11px; }
  .remaining { order: -1; width: 100%; }
}
</style>
