import { isDraftVersion, promptLimit, type DraftEdit } from '../shared/workspace.ts'

export function pendingDraft(key: string) {
  return {
    read: () => withStorage((storage) => read(storage, key)),
    write: (edit: DraftEdit) => withStorage((storage) => storage.setItem(key, JSON.stringify(edit))),
    clear: (edit: DraftEdit) => withStorage((storage) => {
      const current = read(storage, key)
      if (current?.draftVersion.id === edit.draftVersion.id &&
          current.draftVersion.revision === edit.draftVersion.revision && current.prompt === edit.prompt) {
        storage.removeItem(key)
      }
    }),
  }
}

function read(storage: Storage, key: string): DraftEdit | undefined {
  const item = storage.getItem(key)
  if (item === null) return
  const value: unknown = JSON.parse(item)
  if (typeof value === 'object' && value !== null &&
      'prompt' in value && typeof value.prompt === 'string' && value.prompt.length <= promptLimit &&
      'draftVersion' in value && isDraftVersion(value.draftVersion)) {
    return { prompt: value.prompt, draftVersion: value.draftVersion }
  }
}

function withStorage<T>(use: (storage: Storage) => T): T | undefined {
  try {
    return use(window.localStorage)
  } catch {
    return undefined
  }
}
