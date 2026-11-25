<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { promptLimit, type DraftEdit, type DraftVersion, type Workspace } from '../shared/workspace.ts'
import { api } from './api.ts'
import CandidateSelection from './CandidateSelection.vue'
import { clearPendingDraft, readPendingDraft, writePendingDraft } from './pending-draft.ts'

const loadState = ref<'loading' | 'ready' | 'error'>('loading')
const saveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')
const workspace = ref<Workspace>()
const action = ref<'generate' | 'navigate' | 'select'>()
const actionError = ref('')
const prompt = ref('')
const editor = ref<HTMLTextAreaElement>()
let draftVersion: DraftVersion
let queuedDraft: DraftEdit | undefined
let savingDraft = false
let pollTimer: number | undefined
let mounted = true

const creation = computed(() => workspace.value?.creation)
const isDraftOpen = computed(() => !!workspace.value?.newDraft || !creation.value)
const isServerGenerating = computed(() => workspace.value?.request?.status === 'running')
const isWaiting = computed(() => action.value === 'generate' || isServerGenerating.value)
const draftError = computed(() => workspace.value?.request?.error)
const isRetry = computed(() => !!draftError.value)
const title = computed(() => {
  if (isDraftOpen.value) return '新建创作'
  return creation.value?.selectedCandidateId ? '精修图片' : '选一张开始精修'
})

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

const status = computed(() => isWaiting.value ? '正在生成两张候选…' : ({
  idle: '草稿会自动保存到本机',
  saving: '正在保存…',
  saved: '草稿已保存',
  error: '保存失败',
})[saveState.value])

onMounted(loadWorkspace)
onUnmounted(() => {
  mounted = false
  window.clearTimeout(pollTimer)
})

async function readWorkspace() {
  const response = await api.workspace.$get()
  if (!response.ok) throw new Error('Could not load the workspace')
  return response.json()
}

async function loadWorkspace() {
  loadState.value = 'loading'
  try {
    applyWorkspace(await readWorkspace())
  } catch {
    loadState.value = 'error'
    return
  }
  loadState.value = 'ready'
  void saveDraft()
  await focusDraft()
}

function applyWorkspace(state: Workspace) {
  workspace.value = state
  const buffered = readPendingDraft()
  if (!isServerGenerating.value && buffered?.draftVersion.id === state.draftVersion.id &&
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
  if (isServerGenerating.value) pollWorkspace()
}

function pollWorkspace() {
  if (!mounted || pollTimer !== undefined) return
  pollTimer = window.setTimeout(async () => {
    pollTimer = undefined
    try {
      const state = await readWorkspace()
      if (mounted) applyWorkspace(state)
    } catch {
      pollWorkspace()
      return
    }
    if (!isServerGenerating.value) await focusDraft()
  }, 600)
}

async function focusDraft() {
  if (!isWaiting.value && isDraftOpen.value) {
    await nextTick()
    editor.value?.focus()
  }
}

async function saveDraft() {
  if (!queuedDraft || savingDraft || action.value || isWaiting.value) return
  savingDraft = true
  saveState.value = 'saving'
  try {
    while (queuedDraft && !action.value && !isWaiting.value) {
      const current: DraftEdit = queuedDraft
      const response = await api.workspace.$patch({ json: current }, { init: { keepalive: true } })
      if (response.status === 409) {
        const { workspace: next } = await response.json()
        if (current.draftVersion.id !== draftVersion.id || action.value) break
        applyWorkspace(next)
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
    if (queuedDraft) saveState.value = 'error'
  } finally {
    savingDraft = false
  }
}

async function generateCandidates() {
  if (action.value || isWaiting.value || !prompt.value.trim()) return
  const submission = { requestId: crypto.randomUUID(), prompt: prompt.value, draftVersion }
  action.value = 'generate'
  actionError.value = ''
  try {
    const response = await api.creations.$post({ json: submission })
    if (response.status === 409) {
      const { error, workspace: next } = await response.json()
      applyWorkspace(next)
      if (!isServerGenerating.value) actionError.value = error
    } else {
      if (!response.ok) throw new Error('Could not start generation')
      applyWorkspace((await response.json()).workspace)
    }
  } catch {
    actionError.value = '无法确认生成请求，请检查本机服务。'
    try {
      applyWorkspace(await readWorkspace())
      if (workspace.value?.request?.id === submission.requestId) actionError.value = ''
    } catch {
      // The local draft is available if the service cannot be reached.
    }
  } finally {
    action.value = undefined
    void saveDraft()
    await focusDraft()
  }
}

async function changeDraftView(open: boolean) {
  if (action.value || isWaiting.value) return
  action.value = 'navigate'
  actionError.value = ''
  try {
    const response = await api.workspace.$patch({ json: { newCreationOpen: open } })
    if (response.status === 409) applyWorkspace((await response.json()).workspace)
    else {
      if (!response.ok) throw new Error('Could not change the workspace view')
      applyWorkspace(await response.json())
    }
  } catch {
    actionError.value = '无法切换工作区，请重试。'
  } finally {
    action.value = undefined
    void saveDraft()
    await focusDraft()
  }
}

async function selectCandidate(versionId: string) {
  const current = workspace.value!
  if (!current.creation || action.value) return
  action.value = 'select'
  actionError.value = ''
  try {
    const response = await api.creations[':id'].selection.$put({
      param: { id: current.creation.id },
      json: { versionId },
    })
    if (response.status === 409) {
      applyWorkspace(await readWorkspace())
    } else {
      if (!response.ok) throw new Error('Could not select the candidate')
      workspace.value = { ...current, creation: await response.json() }
    }
  } catch {
    actionError.value = '无法选定这张候选，请重试。'
  } finally {
    action.value = undefined
  }
}
</script>

<template>
  <header class="app-header">
    <div class="header-content">
      <span class="brand">PicGen</span>
      <span class="workspace-label">本地工作区</span>
      <button
        v-if="loadState === 'ready' && !isDraftOpen"
        type="button"
        class="header-action"
        :disabled="!!action"
        @click="changeDraftView(true)"
      >新建创作</button>
    </div>
  </header>

  <main class="workspace" aria-labelledby="workspace-title">
    <h1 id="workspace-title">{{ title }}</h1>

    <template v-if="loadState === 'ready'">
      <p v-if="actionError" role="alert" class="workspace-error">{{ actionError }}</p>
      <div v-if="isDraftOpen" class="draft">
        <label for="prompt">想生成什么图？</label>
        <textarea
          id="prompt"
          ref="editor"
          v-model="editorValue"
          :maxlength="promptLimit"
          :disabled="!!action || isWaiting"
          rows="6"
          aria-describedby="draft-status"
        ></textarea>
        <p v-if="draftError && !isWaiting" role="alert" class="workspace-error">{{ draftError }}</p>
        <div class="draft-footer">
          <p id="draft-status" role="status" :data-state="isWaiting ? undefined : saveState">{{ status }}</p>
          <button v-if="saveState === 'error' && !isWaiting" type="button" @click="saveDraft">重试保存</button>
        </div>
        <div class="draft-actions">
          <button
            type="button"
            class="primary"
            :disabled="!!action || isWaiting || !prompt.trim()"
            @click="generateCandidates"
          >{{ isRetry ? '重试生成候选' : '生成 2 张候选' }}</button>
          <button
            v-if="creation"
            type="button"
            :disabled="!!action || isWaiting"
            @click="changeDraftView(false)"
          >返回当前创作</button>
        </div>
      </div>
      <template v-else-if="creation">
        <CandidateSelection :key="creation.id" :creation="creation" :disabled="!!action" @select="selectCandidate" />
        <div v-if="creation.selectedCandidateId" class="draft edit-input">
          <label for="instruction">修改意见</label>
          <textarea id="instruction" rows="3" :maxlength="promptLimit"></textarea>
        </div>
      </template>
    </template>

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

.header-action {
  margin-left: auto;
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

.edit-input {
  margin-top: 20px;
}

.edit-input textarea {
  min-height: 90px;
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
.draft-actions,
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
.workspace-error,
.workspace-message [role='alert'] {
  color: #993c35;
}

.workspace-error {
  margin: 0 0 12px;
}

.draft .workspace-error {
  margin: 0;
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

button:hover:not(:disabled) {
  border-color: #3e7558;
}

button.primary {
  border-color: #326849;
  color: #fff;
  background: #326849;
  font-weight: 600;
}

button.primary:hover:not(:disabled) {
  background: #255138;
}

button:disabled {
  opacity: .6;
  cursor: default;
}
</style>
