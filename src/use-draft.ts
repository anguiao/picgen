import { computed, ref } from 'vue'
import { canWriteDraft, type DraftEdit, type DraftVersion } from '../shared/workspace.ts'
import { pendingDraft } from './pending-draft.ts'

export type SaveState = 'idle' | 'saving' | 'saved' | 'error' | 'conflict'
export const conflictMessage = '草稿已在另一页更新，你的文字尚未保存。可先复制，再载入最新草稿。'

export function useDraft(key: string, blocked: () => boolean, persist: (draft: DraftEdit) => Promise<boolean>) {
  const buffer = pendingDraft(key)
  const conflictCopy = pendingDraft(`${key}.conflict`, ['sessionStorage'])
  const saveState = ref<SaveState>('idle')
  const text = ref('')
  let confirmed: DraftVersion | undefined
  let queued: DraftEdit | undefined
  let lastAttempt: DraftEdit | undefined
  let saving: Promise<void> | undefined

  const value = computed({
    get: () => text.value,
    set(prompt: string) {
      const { id, revision: baseRevision } = confirmed!
      const revision = (queued?.draftVersion.revision ?? baseRevision) + 1
      const pendingSave = lastAttempt
        ? { revision: lastAttempt.draftVersion.revision, prompt: lastAttempt.prompt }
        : queued?.draftVersion.pendingSave
      text.value = prompt
      queued = { prompt, draftVersion: { id, revision, baseRevision, pendingSave } }
      buffer.write(queued)
      void save()
    },
  })

  function keepConflict(edit = queued) {
    if (!edit) return false
    lastAttempt = undefined
    conflictCopy.write(edit)
    if (queued) buffer.clear(queued)
    queued = edit
    text.value = edit.prompt
    saveState.value = 'conflict'
    return true
  }

  function restore(next: DraftVersion | undefined, prompt: string | undefined, locked: boolean, replace = false) {
    const sameDraft = next && confirmed?.id === next.id
    if (!replace && sameDraft && saveState.value === 'conflict') return
    if (!replace && sameDraft && confirmed && !locked) {
      // An older view response can arrive while this page's save is in flight.
      if (next.revision < confirmed.revision) return
      if (queued && (next.revision < queued.draftVersion.revision || prompt !== queued.prompt)) return
    }

    if (queued) {
      buffer.clear(queued)
      if (replace || saveState.value !== 'conflict') conflictCopy.clear(queued)
    }
    queued = undefined
    lastAttempt = undefined
    confirmed = next
    text.value = prompt ?? ''
    saveState.value = prompt === undefined ? 'idle' : 'saved'
    if (replace || sameDraft || locked || !next) return

    const rejected = conflictCopy.read(next.id)
    if (rejected) {
      queued = rejected
      text.value = rejected.prompt
      saveState.value = 'conflict'
      return
    }
    const buffered = buffer.read(next.id)
    if (!buffered) return
    if (buffered.draftVersion.revision <= next.revision && buffered.prompt === (prompt ?? '')) {
      buffer.clear(buffered)
      return
    }
    queued = buffered
    text.value = buffered.prompt
    if (canWriteDraft(next, prompt ?? null, buffered.draftVersion, buffered.prompt)) saveState.value = 'saving'
    else keepConflict()
  }

  async function saveQueued() {
    while (queued && !blocked() && saveState.value !== 'conflict') {
      const current = queued
      lastAttempt = current
      saveState.value = 'saving'
      let accepted: boolean
      try {
        accepted = await persist(current)
      } catch {
        if (lastAttempt !== current) continue
        saveState.value = 'error'
        return
      }
      if (lastAttempt !== current) continue
      if (!accepted) {
        keepConflict()
        return
      }
      const { id, revision } = current.draftVersion
      confirmed = { id, revision }
      lastAttempt = undefined
      buffer.clear(current)
      if (queued === current) {
        queued = undefined
        saveState.value = 'saved'
      } else {
        queued = {
          prompt: queued.prompt,
          draftVersion: { id, revision: queued.draftVersion.revision, baseRevision: revision },
        }
        buffer.write(queued)
      }
    }
  }

  function save() {
    if (!saving && queued && !blocked() && saveState.value !== 'conflict') {
      saving = saveQueued().finally(() => { saving = undefined })
    }
    return saving
  }

  async function versionToDiscard() {
    // A save already in flight may advance the revision this page can discard.
    await saving
    if (saveState.value !== 'conflict') return confirmed
  }

  return {
    value, saveState, save, restore, keepConflict, versionToDiscard,
    submission: (): DraftEdit => queued ?? { prompt: text.value, draftVersion: confirmed! },
  }
}
