import { computed, ref } from 'vue'
import type { DraftEdit, DraftVersion, Workspace } from '../shared/workspace.ts'
import { pendingDraft } from './pending-draft.ts'

export function useDraft(
  key: string,
  blocked: () => boolean,
  persist: (draft: DraftEdit) => Promise<Workspace | undefined>,
  applyWorkspace: (workspace: Workspace) => void,
) {
  const buffer = pendingDraft(key)
  const saveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const text = ref('')
  let version: DraftVersion | undefined
  let queued: DraftEdit | undefined
  let saving = false

  const value = computed({
    get: () => text.value,
    set(prompt: string) {
      text.value = prompt
      const bufferedVersion = buffer.read()?.draftVersion
      const bufferedRevision = bufferedVersion?.id === version!.id ? bufferedVersion.revision : 0
      version = { id: version!.id, revision: Math.max(version!.revision, bufferedRevision) + 1 }
      queued = { prompt, draftVersion: version }
      buffer.write(queued)
      void save()
    },
  })

  function restore(nextVersion: DraftVersion | undefined, prompt: string | undefined, locked: boolean) {
    const buffered = buffer.read()
    if (nextVersion && !locked && buffered?.draftVersion.id === nextVersion.id &&
        buffered.draftVersion.revision > nextVersion.revision) {
      queued = buffered
      version = buffered.draftVersion
      text.value = buffered.prompt
      saveState.value = 'idle'
      return
    }

    // A view response may have been sent before the latest save completed.
    if (!locked && version && nextVersion?.id === version.id && nextVersion.revision < version.revision) return

    if (buffered) buffer.clear(buffered)
    queued = undefined
    version = nextVersion
    text.value = prompt ?? ''
    saveState.value = prompt === undefined ? 'idle' : 'saved'
  }

  async function save() {
    if (!queued || saving || blocked()) return
    saving = true
    saveState.value = 'saving'
    try {
      while (queued && !blocked()) {
        const current: DraftEdit = queued
        const conflict = await persist(current)
        if (conflict) {
          if (current.draftVersion.id !== version?.id || blocked()) break
          applyWorkspace(conflict)
          if (queued) saveState.value = 'saving'
          continue
        }
        buffer.clear(current)
        if (queued === current) {
          queued = undefined
          saveState.value = 'saved'
        }
      }
    } catch {
      if (queued) saveState.value = 'error'
    } finally {
      saving = false
    }
  }

  function submission() {
    return { prompt: text.value, draftVersion: version! }
  }

  return { value, saveState, restore, save, submission }
}
