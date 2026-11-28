<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import {
  canWriteDraft, promptLimit, type DraftEdit, type EditDecision,
  type GenerationResult, type Workspace, type WorkspaceUpdate,
} from '../shared/workspace.ts'
import { api } from './api.ts'
import CandidateSelection from './CandidateSelection.vue'
import EditComparison from './EditComparison.vue'
import ImageRefinement from './ImageRefinement.vue'
import RecoveredGeneration from './RecoveredGeneration.vue'
import VersionTree from './VersionTree.vue'
import { conflictMessage, useDraft } from './use-draft.ts'

const loadState = ref<'loading' | 'ready' | 'error'>('loading')
const workspace = ref<Workspace>()
const action = ref<'creation' | 'edit' | 'navigate' | 'select' | 'decide'>()
const actionError = ref('')
type GenerationTarget = { kind: 'creation' } | { kind: 'edit'; sourceVersionId: string }
type PendingSubmission = GenerationTarget & { requestId: string; draft: DraftEdit }
const unconfirmedSubmission = shallowRef<PendingSubmission>()
const recoveredResult = shallowRef<GenerationResult>()
const editor = ref<HTMLTextAreaElement>()
let pollTimer: number | undefined
let mounted = true

const creation = computed(() => workspace.value?.creation)
const activeRequest = computed(() => workspace.value?.request)
const isDraftOpen = computed(() => !!workspace.value?.newDraft || !creation.value)
const isServerGenerating = computed(() => activeRequest.value?.status === 'running')
const isWaiting = computed(() => !!unconfirmedSubmission.value || isServerGenerating.value ||
  action.value === 'creation' || action.value === 'edit')
const generationStatus = computed(() => {
  if (unconfirmedSubmission.value) return '正在重新连接本机服务，确认生成状态…'
  if (!isWaiting.value) return ''
  return isDraftOpen.value ? '正在生成两张候选…' : '正在生成修改稿…'
})
const draftError = computed(() => activeRequest.value?.kind === 'creation' ? activeRequest.value.error : null)
const editError = computed(() => activeRequest.value?.kind === 'edit' ? activeRequest.value.error : null)
const currentBase = computed(() => creation.value?.versions.find(({ id }) => id === creation.value?.currentBaseVersionId))
const pendingVersion = computed(() => {
  const version = creation.value?.versions.find(({ id }) => id === creation.value?.pendingVersionId)
  return version?.status === 'pending' ? version : undefined
})
const historyVersion = computed(() => {
  const viewedId = creation.value?.viewedVersionId
  if (!currentBase.value || !viewedId || viewedId === pendingVersion.value?.id) return
  return creation.value?.versions.find(({ id }) => id === viewedId)
})
const comparedVersion = computed(() => historyVersion.value ?? pendingVersion.value)
const comparisonSource = computed(() => creation.value?.versions.find(({ id }) => id === comparedVersion.value?.parentVersionId))
const title = computed(() => {
  if (isDraftOpen.value) return '新建创作'
  return creation.value?.selectedCandidateId ? '精修图片' : '选一张开始精修'
})

const draftsBlocked = () => !!action.value || isWaiting.value || !!recoveredResult.value
const newDraft = useDraft('picgen.pendingDraft', draftsBlocked, async (draft) => {
  const response = await api.workspace.$patch({ json: draft }, { init: { keepalive: true } })
  if (response.status === 409) return false
  if (!response.ok) throw new Error('Could not save the draft')
  return true
})
const editDraft = useDraft('picgen.pendingEdit', () => draftsBlocked() || !!pendingVersion.value, async (draft) => {
  const response = await api.creations[':id'].view.$patch({
    param: { id: creation.value!.id },
    json: { instruction: draft.prompt, draftVersion: draft.draftVersion },
  }, { init: { keepalive: true } })
  if (response.status === 409 || response.status === 404) return false
  if (!response.ok) throw new Error('Could not save the instruction')
  return true
})
const { value: prompt, saveState, save: saveDraft } = newDraft
const { value: instruction, saveState: editSaveState, save: saveEditDraft } = editDraft

const status = computed(() => generationStatus.value || ({
  idle: '草稿会自动保存到本机',
  saving: '正在保存…',
  saved: '草稿已保存',
  error: '保存失败',
  conflict: conflictMessage,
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
  saveDrafts()
  await focusDraft()
}

function applyWorkspace(state: Workspace, replaceDraft?: 'creation' | 'edit') {
  workspace.value = state
  newDraft.restore(state.draftVersion, state.newDraft?.prompt, isServerGenerating.value, replaceDraft === 'creation')
  const savedEdit = state.creation
  const savedInstruction = savedEdit && (savedEdit.instruction || savedEdit.editDraftVersion.revision)
    ? savedEdit.instruction : undefined
  const editLocked = !!savedEdit?.pendingVersionId || (isServerGenerating.value && state.request?.kind === 'edit')
  editDraft.restore(savedEdit?.editDraftVersion, savedInstruction, editLocked, replaceDraft === 'edit')
  if (state.request?.status === 'running' && !recoveredResult.value) pollGeneration(state.request.id)
}

async function readGeneration(id: string) {
  const response = await api['generation-requests'][':id'].$get({ param: { id } })
  if (!response.ok && response.status !== 404) throw new Error('Could not look up the generation request')
  return response.json()
}

function workspaceShowsGeneration({ request, workspace }: GenerationResult) {
  if (workspace.request?.id !== request.id) return false
  const creation = workspace.creation
  if (request.kind === 'creation') {
    if (request.status !== 'completed') return workspace.newDraft?.prompt === request.prompt
    return !workspace.newDraft && creation?.id === request.creationId && !creation.selectedCandidateId
  }
  if (workspace.newDraft || creation?.id !== request.creationId) return false
  if (request.status === 'completed') return creation.pendingVersionId === request.resultVersionId
  return creation.currentBaseVersionId === request.sourceVersionId && creation.instruction === request.prompt
}

function recoverGeneration(result: GenerationResult) {
  const { request, workspace } = result
  recoveredResult.value = workspaceShowsGeneration(result) ? undefined : result
  // Restoring the comparison here leaves the other tab's saved view intact.
  const state = !recoveredResult.value && request.kind === 'edit' && workspace.creation?.viewedVersionId
    ? { ...workspace, creation: { ...workspace.creation, viewedVersionId: null } }
    : workspace
  applyWorkspace(state, request.kind)
}

function restoreMissingSubmission(submission: PendingSubmission, latest: Workspace) {
  const { draft } = submission
  const editing = submission.kind === 'edit'
  const editor = editing ? editDraft : newDraft
  const creation = latest.creation
  const version = editing ? creation?.editDraftVersion : latest.draftVersion
  const savedPrompt = editing ? creation?.instruction : latest.newDraft?.prompt
  const sameForm = editing
    ? !latest.newDraft && !creation?.pendingVersionId && creation?.currentBaseVersionId === submission.sourceVersionId
    : !!latest.newDraft || !creation
  const sameDraft = sameForm && latest.request?.status !== 'running' && version?.id === draft.draftVersion.id
  if (sameDraft && savedPrompt === draft.prompt && version.revision >= draft.draftVersion.revision) {
    editor.restore(version, savedPrompt, false, true)
  } else if (!sameDraft || !canWriteDraft(version, savedPrompt ?? '', draft.draftVersion, draft.prompt)) {
    editor.keepConflict(draft)
  }
  actionError.value = editor.saveState.value === 'conflict'
    ? '未找到本次生成记录，本次提交的原文已保留。' : '未找到本次生成记录，可以重新提交。'
}

function pollGeneration(id: string, delay = 600) {
  if (!mounted || pollTimer !== undefined) return
  pollTimer = window.setTimeout(async () => {
    const result = await readGeneration(id).catch(() => undefined)
    pollTimer = undefined
    if (!mounted) return
    if (!result) {
      pollGeneration(id, 1500)
      return
    }
    const submission = unconfirmedSubmission.value
    unconfirmedSubmission.value = undefined
    if (result.request) recoverGeneration(result)
    else if (submission) restoreMissingSubmission(submission, result.workspace)
    else applyWorkspace(result.workspace)
    if (!isServerGenerating.value && !recoveredResult.value) {
      saveDrafts()
      await focusDraft()
    }
  }, delay)
}

async function focusDraft() {
  if (!isWaiting.value && isDraftOpen.value) {
    await nextTick()
    editor.value?.focus()
  }
}

function saveDrafts() {
  void saveDraft()
  void saveEditDraft()
}

async function loadCurrentWorkspace(kind?: 'creation' | 'edit') {
  if (action.value) return
  action.value = 'navigate'
  actionError.value = ''
  try {
    const state = await readWorkspace()
    recoveredResult.value = undefined
    applyWorkspace(state, kind)
  } catch {
    actionError.value = kind ? '无法载入最新草稿，请重试。' : '无法打开当前工作区，请重试。'
  } finally {
    action.value = undefined
    saveDrafts()
  }
}

async function generate(input: GenerationTarget) {
  const { kind } = input
  const draft = kind === 'creation' ? newDraft : editDraft
  if (action.value || isWaiting.value || draft.saveState.value === 'conflict' || !draft.value.value.trim()) return
  const submittedDraft = draft.submission()
  const submission = { requestId: crypto.randomUUID(), ...submittedDraft }
  action.value = kind
  actionError.value = ''
  try {
    const response = kind === 'creation'
      ? await api.creations.$post({ json: submission })
      : await api.creations[':id'].edits.$post({
        param: { id: creation.value!.id },
        json: { ...submission, sourceVersionId: input.sourceVersionId },
      })
    if (response.status === 409 || response.status === 404) {
      const { error, workspace: next } = await response.json()
      if (!draft.keepConflict()) {
        applyWorkspace(next)
        if (!isServerGenerating.value) actionError.value = error
      }
    } else {
      if (!response.ok) throw new Error('Could not start generation')
      applyWorkspace((await response.json()).workspace, kind)
    }
  } catch {
    unconfirmedSubmission.value = { ...input, requestId: submission.requestId, draft: submittedDraft }
    pollGeneration(unconfirmedSubmission.value.requestId, 0)
  } finally {
    action.value = undefined
    saveDrafts()
    await focusDraft()
  }
}

async function changeDraftView(open: boolean) {
  if (action.value || isWaiting.value) return
  action.value = 'navigate'
  actionError.value = ''
  try {
    let json: WorkspaceUpdate = { newCreationOpen: true }
    if (!open) {
      const draftVersion = await newDraft.versionToDiscard()
      if (!draftVersion) return
      json = { newCreationOpen: false, draftVersion }
    }
    const response = await api.workspace.$patch({ json })
    if (response.status === 409) {
      const { workspace: latest } = await response.json()
      if (open) applyWorkspace(latest)
      else if (!newDraft.keepConflict()) {
        applyWorkspace(latest, 'creation')
        actionError.value = '草稿已更新，已载入最新状态。'
      }
    } else {
      if (!response.ok) throw new Error('Could not change the workspace view')
      applyWorkspace(await response.json(), open ? undefined : 'creation')
    }
  } catch {
    actionError.value = '无法切换工作区，请重试。'
  } finally {
    action.value = undefined
    saveDrafts()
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
      applyWorkspace({ ...current, creation: await response.json() })
    }
  } catch {
    actionError.value = '无法选定这张候选，请重试。'
  } finally {
    action.value = undefined
  }
}

async function changeVersionView(versionId: string | null) {
  if (action.value || isWaiting.value || !creation.value) return
  const viewedVersionId = versionId === pendingVersion.value?.id ? null : versionId
  if (viewedVersionId === creation.value.viewedVersionId) return
  action.value = 'navigate'
  actionError.value = ''
  try {
    const response = await api.creations[':id'].view.$patch({
      param: { id: creation.value.id },
      json: { viewedVersionId },
    })
    if (response.status === 409 || response.status === 404) {
      const { error, workspace: next } = await response.json()
      applyWorkspace(next)
      actionError.value = error
    } else {
      if (!response.ok) throw new Error('Could not change the version view')
      applyWorkspace(await response.json())
    }
  } catch {
    actionError.value = '无法切换查看的版本，请重试。'
  } finally {
    action.value = undefined
    saveDrafts()
  }
}

async function decideEdit(decision: EditDecision) {
  if (action.value || isWaiting.value || !creation.value || !pendingVersion.value) return
  action.value = 'decide'
  actionError.value = ''
  try {
    const response = await api.creations[':id'].decisions.$post({
      param: { id: creation.value.id },
      json: decision,
    })
    if (response.status === 409 || response.status === 404) {
      const { error, workspace: next } = await response.json()
      applyWorkspace(next)
      actionError.value = error
    } else {
      if (!response.ok) throw new Error('Could not decide on the revision')
      applyWorkspace(await response.json())
    }
  } catch {
    actionError.value = '无法确认本次决定，请检查本机服务。'
    try {
      applyWorkspace(await readWorkspace())
    } catch {
      // Keep the current comparison until the workspace can be read again.
    }
  } finally {
    action.value = undefined
    saveDrafts()
  }
}
</script>

<template>
  <header class="app-header">
    <div class="header-content">
      <span class="brand">PicGen</span>
      <span class="workspace-label">本地工作区</span>
      <button
        v-if="loadState === 'ready' && !isDraftOpen && !recoveredResult"
        type="button"
        class="header-action"
        :disabled="!!action || isWaiting"
        @click="changeDraftView(true)"
      >新建创作</button>
    </div>
  </header>

  <main class="workspace" :class="{ 'with-history': !recoveredResult && !isDraftOpen && currentBase }" aria-labelledby="workspace-title">
    <h1 v-if="loadState !== 'ready' || (isDraftOpen && !recoveredResult)" id="workspace-title">{{ title }}</h1>

    <template v-if="loadState === 'ready'">
      <p v-if="actionError" role="alert" class="workspace-error">{{ actionError }}</p>
      <RecoveredGeneration v-if="recoveredResult" :result="recoveredResult" :disabled="!!action" @return="loadCurrentWorkspace()" />
      <div v-else-if="isDraftOpen" class="draft">
        <label for="prompt">想生成什么图？</label>
        <textarea
          id="prompt"
          ref="editor"
          v-model="prompt"
          :maxlength="promptLimit"
          :disabled="!!action || isWaiting"
          :readonly="saveState === 'conflict'"
          rows="6"
          aria-describedby="draft-status"
        ></textarea>
        <p v-if="draftError && !isWaiting" role="alert" class="workspace-error">{{ draftError }}</p>
        <div class="draft-footer">
          <p id="draft-status" role="status" :data-state="isWaiting ? undefined : saveState">{{ status }}</p>
          <button v-if="saveState === 'error' && !isWaiting" type="button" @click="saveDraft">重试保存</button>
          <button v-if="saveState === 'conflict'" type="button" :disabled="!!action" @click="loadCurrentWorkspace('creation')">载入最新草稿</button>
        </div>
        <div class="draft-actions">
          <button
            type="button"
            class="primary"
            :disabled="!!action || isWaiting || saveState === 'conflict' || !prompt.trim()"
            @click="generate({ kind: 'creation' })"
          >{{ draftError ? '重试生成候选' : '生成 2 张候选' }}</button>
          <button
            v-if="creation"
            type="button"
            :disabled="!!action || isWaiting || saveState === 'conflict'"
            @click="changeDraftView(false)"
          >返回当前创作</button>
        </div>
      </div>
      <template v-else-if="creation">
        <VersionTree
          v-if="currentBase"
          :key="creation.id"
          :creation="creation"
          :active-version-id="comparedVersion?.id ?? currentBase.id"
          :path-label="historyVersion ? '正在回看' : pendingVersion ? '正在对照' : '当前底图'"
          :disabled="!!action || isWaiting"
          @view="changeVersionView"
        />
        <div class="creation-stage">
          <EditComparison
            v-if="comparedVersion"
            :base="comparisonSource"
            :version="comparedVersion"
            :return-label="historyVersion ? (pendingVersion ? '返回当前对照' : '返回当前精修') : undefined"
            :disabled="!!action || isWaiting"
            @decide="decideEdit"
            @return="changeVersionView(null)"
          />
          <template v-else>
            <h1 id="workspace-title">{{ title }}</h1>
            <ImageRefinement
              v-if="currentBase"
              v-model="instruction"
              :base="currentBase"
              :disabled="!!action || isWaiting"
              :generation-status="generationStatus"
              :error="editError"
              :save-state="editSaveState"
              @generate="(sourceVersionId) => generate({ kind: 'edit', sourceVersionId })"
              @save="saveEditDraft"
              @load-latest="loadCurrentWorkspace('edit')"
            />
            <CandidateSelection
              v-else
              :key="creation.id"
              :creation="creation"
              :disabled="!!action"
              @select="selectCandidate"
            />
          </template>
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

.workspace.with-history {
  max-width: 1080px;
  padding-top: clamp(24px, 5vw, 52px);
}

.creation-stage {
  max-width: 724px;
  margin-inline: auto;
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
.draft-footer p[data-state='conflict'],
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
