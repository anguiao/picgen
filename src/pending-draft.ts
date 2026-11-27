import { isDraftWriteVersion, promptLimit, type DraftEdit } from '../shared/workspace.ts'

type StorageArea = 'sessionStorage' | 'localStorage'

export function pendingDraft(key: string, areas: StorageArea[] = ['sessionStorage', 'localStorage']) {
  function withStorage<T>(area: StorageArea, use: (storage: Storage) => T): T | undefined {
    try {
      return use(window[area])
    } catch {
      return undefined
    }
  }

  return {
    read(id: string) {
      for (const area of areas) {
        const edit = withStorage(area, (storage) => read(storage, key))
        if (edit?.draftVersion.id === id) return edit
      }
    },
    write(edit: DraftEdit) {
      const value = JSON.stringify(edit)
      for (const area of areas) withStorage(area, (storage) => storage.setItem(key, value))
    },
    clear(edit: DraftEdit) {
      for (const area of areas) {
        withStorage(area, (storage) => {
          const current = read(storage, key)
          if (current?.draftVersion.id === edit.draftVersion.id &&
              current.draftVersion.revision === edit.draftVersion.revision && current.prompt === edit.prompt) {
            storage.removeItem(key)
          }
        })
      }
    },
  }
}

function read(storage: Storage, key: string): DraftEdit | undefined {
  const item = storage.getItem(key)
  if (item === null) return
  const value: unknown = JSON.parse(item)
  if (typeof value === 'object' && value !== null &&
      'prompt' in value && typeof value.prompt === 'string' && value.prompt.length <= promptLimit &&
      'draftVersion' in value && isDraftWriteVersion(value.draftVersion)) {
    return { prompt: value.prompt, draftVersion: value.draftVersion }
  }
}
