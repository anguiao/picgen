<script setup lang="ts">
import { hc } from 'hono/client'
import { computed, nextTick, onMounted, ref } from 'vue'
import type { createApp } from '../server/app.ts'
import { promptLimit, type DraftEdit, type DraftVersion, type Workspace } from '../shared/workspace.ts'
import { clearPendingDraft, readPendingDraft, writePendingDraft } from './pending-draft.ts'

const workspace = hc<ReturnType<typeof createApp>>('/').api.workspace
const loadState = ref<'loading' | 'ready' | 'error'>('loading')
const saveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')
const prompt = ref('')
const editor = ref<HTMLTextAreaElement>()
let draftVersion: DraftVersion
let queuedDraft: DraftEdit | undefined

const editorValue = computed({
  get: () => prompt.value,
  set(value: string) {
    prompt.value = value
    const bufferedVersion = readPendingDraft()?.draftVersion
    const bufferedRevision = bufferedVersion?.id === draftVersion.id ? bufferedVersion.revision : 0
    draftVersion = {
      id: draftVersion.id,
      revision: Math.max(draftVersion.revision, bufferedRevision) + 1,
    }
    queuedDraft = { prompt: value, draftVersion }
    writePendingDraft(queuedDraft)
    void saveDraft()
  },
})

const status = computed(() => ({
  idle: '草稿会自动保存到本机',
  saving: '正在保存…',
  saved: '草稿已保存',
  error: '保存失败',
})[saveState.value])

onMounted(loadWorkspace)

async function loadWorkspace() {
  loadState.value = 'loading'
  try {
    const response = await workspace.$get()
    if (!response.ok) throw new Error('Could not load the workspace')
    restoreDraft(await response.json())
  } catch {
    loadState.value = 'error'
    return
  }
  loadState.value = 'ready'
  void saveDraft()
  await nextTick()
  editor.value?.focus()
}

function restoreDraft(state: Workspace) {
  const buffered = readPendingDraft()
  if (buffered?.draftVersion.id === state.draftVersion.id &&
      buffered.draftVersion.revision > state.draftVersion.revision) {
    queuedDraft = buffered
    draftVersion = buffered.draftVersion
    prompt.value = buffered.prompt
    saveState.value = 'idle'
    return
  }

  if (buffered) clearPendingDraft(buffered)
  queuedDraft = undefined
  draftVersion = state.draftVersion
  prompt.value = state.newDraft?.prompt ?? ''
  saveState.value = state.newDraft ? 'saved' : 'idle'
}

async function saveDraft() {
  if (!queuedDraft || saveState.value === 'saving') return
  saveState.value = 'saving'
  try {
    while (queuedDraft) {
      const current: DraftEdit = queuedDraft
      const response = await workspace.$patch({ json: current }, {
        init: { keepalive: true },
      })
      if (response.status === 409) {
        restoreDraft((await response.json()).workspace)
        if (queuedDraft) saveState.value = 'saving'
        continue
      }
      if (!response.ok) throw new Error('Could not save the draft')
      clearPendingDraft(current)
      if (queuedDraft === current) {
        queuedDraft = undefined
        saveState.value = 'saved'
      }
    }
  } catch {
    saveState.value = 'error'
  }
}
</script>

<template>
  <header class="app-header">
    <div class="header-content">
      <span class="brand">PicGen</span>
      <span class="workspace-label">本地工作区</span>
    </div>
  </header>

  <main class="workspace" aria-labelledby="workspace-title">
    <h1 id="workspace-title">新建创作</h1>

    <div v-if="loadState === 'ready'" class="draft">
      <label for="prompt">想生成什么图？</label>
      <textarea
        id="prompt"
        ref="editor"
        v-model="editorValue"
        :maxlength="promptLimit"
        rows="6"
        aria-describedby="draft-status"
      ></textarea>
      <div class="draft-footer">
        <p id="draft-status" role="status" :data-state="saveState">{{ status }}</p>
        <button v-if="saveState === 'error'" type="button" @click="saveDraft">重试保存</button>
      </div>
    </div>

    <div v-else class="draft workspace-message">
      <p v-if="loadState === 'loading'" role="status">正在打开工作区…</p>
      <template v-else>
        <p role="alert">无法打开工作区。</p>
        <button type="button" @click="loadWorkspace">重试</button>
      </template>
    </div>
  </main>
</template>

<style>
:root {
  color: #1e2d25;
  background: #f6f6f0;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
  line-height: 1.55;
  font-synthesis: none;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
}

.app-header {
  background: #fff;
  border-bottom: 1px solid #dce2d9;
}

.header-content {
  display: flex;
  align-items: baseline;
  gap: 14px;
  max-width: 1080px;
  min-height: 68px;
  margin-inline: auto;
  padding: 17px clamp(18px, 5vw, 38px);
}

.brand {
  font-size: 23px;
  font-weight: 720;
  letter-spacing: -.045em;
}

.workspace-label,
.draft-footer p,
.workspace-message p {
  color: #53645a;
  font-size: 14px;
}

.workspace {
  max-width: 800px;
  margin-inline: auto;
  padding: clamp(36px, 9vw, 98px) clamp(18px, 5vw, 38px) 48px;
}

h1 {
  margin: 0 0 20px;
  font-size: clamp(27px, 5vw, 36px);
  font-weight: 650;
  line-height: 1.2;
  letter-spacing: -.035em;
}

.draft {
  display: grid;
  gap: 12px;
  padding: clamp(16px, 4vw, 28px);
  background: #fff;
  border: 1px solid #dce2d9;
  border-radius: 14px;
}

label {
  font-size: 15px;
  font-weight: 600;
}

textarea {
  display: block;
  width: 100%;
  min-height: 150px;
  resize: vertical;
  padding: 12px 14px;
  border: 1px solid #a9b7ad;
  border-radius: 8px;
  color: inherit;
  background: #fbfcf9;
  font: inherit;
  line-height: 1.65;
}

textarea:focus,
button:focus-visible {
  outline: 2px solid #3e7558;
  outline-offset: 2px;
}

.draft-footer,
.workspace-message {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
}

.draft-footer {
  min-height: 26px;
}

.draft-footer p,
.workspace-message p {
  margin: 0;
}

.draft-footer p[data-state='saved'] {
  color: #326849;
}

.draft-footer p[data-state='error'],
.workspace-message [role='alert'] {
  color: #993c35;
}

button {
  padding: 5px 12px;
  border: 1px solid #a9b7ad;
  border-radius: 6px;
  color: inherit;
  background: #fff;
  cursor: pointer;
  font: inherit;
  font-size: 14px;
}

button:hover {
  border-color: #3e7558;
}
</style>
