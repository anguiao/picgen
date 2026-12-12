<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { ArrowLeft, Download, Moon, PanelLeft, Plus, Sun } from '@lucide/vue'
import {
  canWriteDraft, type DraftEdit, type EditDecision,
  type GenerationResult, type Workspace, type WorkspaceUpdate,
} from '../shared/workspace.ts'
import { api, imageUrl } from './api.ts'
import CandidateSelection from './CandidateSelection.vue'
import EditComparison from './EditComparison.vue'
import PromptComposer from './PromptComposer.vue'
import VersionImage from './VersionImage.vue'
import { versionLabel } from './version-label.ts'
import logo from './mark.svg'
import RecoveredGeneration from './RecoveredGeneration.vue'
import VersionTree from './VersionTree.vue'
import { useDraft } from './use-draft.ts'

const loadState = ref<'loading' | 'ready' | 'error'>('loading')
const workspace = ref<Workspace>()
const action = ref<'creation' | 'edit' | 'navigate' | 'select' | 'decide'>()
const actionError = ref('')
type GenerationTarget = { kind: 'creation' } | { kind: 'edit'; sourceVersionId: string }
type PendingSubmission = GenerationTarget & { requestId: string; draft: DraftEdit }
const unconfirmedSubmission = shallowRef<PendingSubmission>()
const recoveredResult = shallowRef<GenerationResult>()
const editor = ref<InstanceType<typeof PromptComposer>>()
const discardDialog = ref<HTMLDialogElement>()
const historyPanel = ref<HTMLDialogElement>()
const narrow = window.matchMedia('(max-width: 900px)')
const compact = ref(narrow.matches)
const historyOpen = ref(!narrow.matches)
const dark = ref(document.documentElement.dataset.theme === 'dark')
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
const hasHistory = computed(() => !!currentBase.value && !isDraftOpen.value && !recoveredResult.value)
const exportVersion = computed(() => hasHistory.value && !historyVersion.value ? currentBase.value : undefined)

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

function switchTheme() {
  dark.value = !dark.value
  const theme = dark.value ? 'dark' : 'light'
  document.documentElement.dataset.theme = theme
  try {
    localStorage.setItem('picgen.theme', theme)
  } catch {
    // The current tab can still switch themes when storage is unavailable.
  }
}

function resizeHistory() {
  if (compact.value) historyPanel.value?.close()
  compact.value = narrow.matches
  historyOpen.value = !compact.value
}

function toggleHistory() {
  historyOpen.value = !historyOpen.value
  if (compact.value && historyOpen.value) historyPanel.value!.showModal()
}

function viewVersion(id: string) {
  if (compact.value) historyPanel.value!.close()
  return changeVersionView(id)
}

function returnToCreation() {
  if (prompt.value) discardDialog.value!.showModal()
  else void changeDraftView(false)
}

onMounted(() => {
  narrow.addEventListener('change', resizeHistory)
  void loadWorkspace()
})
onUnmounted(() => {
  narrow.removeEventListener('change', resizeHistory)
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
    <div class="brand"><img :src="logo" alt="">PicGen</div>
    <template v-if="loadState === 'ready' && !recoveredResult">
      <span class="separator"></span>
      <button
        v-if="hasHistory" class="icon-button panel-toggle" type="button"
        :aria-label="historyOpen ? '收起版本历史' : '打开版本历史'"
        :title="historyOpen ? '收起版本历史' : '打开版本历史'"
        :aria-expanded="historyOpen" aria-controls="history-panel" @click="toggleHistory"
      ><PanelLeft /></button>
      <span class="project-title" :title="isDraftOpen ? undefined : creation?.prompt">
        {{ isDraftOpen ? '新建创作' : creation?.prompt }}
      </span>
    </template>
    <div class="header-actions">
      <button
        class="icon-button" type="button" :aria-label="dark ? '切换到浅色模式' : '切换到深色模式'"
        :title="dark ? '切换到浅色模式' : '切换到深色模式'" @click="switchTheme"
      >
        <Sun v-if="dark" /><Moon v-else />
      </button>
      <template v-if="loadState === 'ready' && !recoveredResult">
        <button
          v-if="!isDraftOpen" type="button" class="new-action outline" aria-label="新建创作" title="新建创作"
          :disabled="!!action || isWaiting" @click="changeDraftView(true)"
        ><Plus /><span>新建创作</span></button>
        <button
          v-else-if="creation" type="button" class="outline"
          :disabled="!!action || isWaiting || saveState === 'conflict'" @click="returnToCreation"
        ><ArrowLeft /> 返回当前创作</button>
        <a
          v-if="exportVersion" class="solid export" :href="imageUrl(exportVersion.id)"
          :download="`PicGen-${exportVersion.choice ?? 'v' + exportVersion.number}.png`"
          aria-label="导出 PNG" :title="`导出当前底图 · ${versionLabel(exportVersion)}`"
        ><Download /><span>导出 PNG</span></a>
      </template>
    </div>
  </header>

  <div class="workspace">
    <dialog
      v-if="hasHistory && creation && currentBase" id="history-panel" ref="historyPanel"
      :open="historyOpen && !compact" :class="{ drawer: compact }" aria-label="版本历史"
      @click.self="compact && historyPanel!.close()" @close="historyOpen = !compact"
    >
      <VersionTree
        v-if="historyOpen" :key="creation.id" :creation="creation"
        :active-version-id="comparedVersion?.id ?? currentBase.id" :disabled="!!action || isWaiting"
        @view="viewVersion" @close="historyPanel!.close()"
      />
    </dialog>

    <main aria-labelledby="workspace-title" :class="{ welcome: isDraftOpen && !recoveredResult }">
      <template v-if="loadState === 'ready'">
        <p v-if="actionError" role="alert" class="workspace-error">{{ actionError }}</p>
        <RecoveredGeneration v-if="recoveredResult" :result="recoveredResult" :disabled="!!action" @return="loadCurrentWorkspace()" />
        <template v-else-if="isDraftOpen">
          <div class="start-heading">
            <img :src="logo" alt="">
            <h1 id="workspace-title" class="sr-only">新建创作</h1>
            <h2>想生成什么图？</h2>
          </div>
          <PromptComposer
            ref="editor" v-model="prompt" creating :disabled="!!action || isWaiting"
            :generation-status="generationStatus" :error="draftError" :save-state="saveState"
            @generate="generate({ kind: 'creation' })" @save="saveDraft" @load-latest="loadCurrentWorkspace('creation')"
          />
          <p class="caption">{{ isWaiting ? '可以关闭页面，下次打开时会恢复生成结果。' : '先生成两张候选，选一张继续精修。' }}</p>
          <dialog ref="discardDialog" class="discard" aria-labelledby="discard-title">
            <h2 id="discard-title">放弃新建草稿？</h2>
            <p>返回当前创作后，这份草稿会从本机删除。</p>
            <div class="actions">
              <button type="button" class="outline" autofocus @click="discardDialog!.close()">继续编辑</button>
              <button type="button" class="primary" @click="discardDialog!.close(); changeDraftView(false)">放弃草稿</button>
            </div>
          </dialog>
        </template>
        <template v-else-if="creation">
          <EditComparison
            v-if="comparedVersion" :key="comparedVersion.id" :base="comparisonSource" :version="comparedVersion"
            :return-label="historyVersion ? (pendingVersion ? '返回当前对照' : '返回当前精修') : undefined"
            :disabled="!!action || isWaiting" @decide="decideEdit" @return="changeVersionView(null)"
          />
          <template v-else-if="currentBase">
            <h1 id="workspace-title" class="sr-only">精修图片</h1>
            <VersionImage :id="currentBase.id" :label="`当前底图 · ${versionLabel(currentBase)}`" interactive />
            <PromptComposer
              v-model="instruction" :disabled="!!action || isWaiting" :generation-status="generationStatus"
              :error="editError" :save-state="editSaveState"
              @generate="generate({ kind: 'edit', sourceVersionId: currentBase.id })"
              @save="saveEditDraft" @load-latest="loadCurrentWorkspace('edit')"
            />
          </template>
          <CandidateSelection
            v-else :key="creation.id" :creation="creation" :disabled="!!action" @select="selectCandidate"
          />
        </template>
      </template>
      <div v-else class="workspace-message">
        <h1 id="workspace-title" class="sr-only">本地工作区</h1>
        <p v-if="loadState === 'loading'" role="status">正在打开工作区…</p>
        <template v-else>
          <p role="alert">无法打开工作区。</p>
          <button type="button" class="outline" @click="loadWorkspace">重试</button>
        </template>
      </div>
    </main>
  </div>
</template>

<style src="./workspace.css"></style>
