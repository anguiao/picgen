export const promptLimit = 650

export interface DraftVersion {
  id: string
  revision: number
}

export interface DraftEdit {
  prompt: string
  draftVersion: DraftVersion
}

export interface Workspace {
  creation: null
  newDraft: { prompt: string } | null
  draftVersion: DraftVersion
}

export type WorkspaceUpdate = (DraftEdit & { newCreationOpen?: true }) | {
  prompt?: string
  newCreationOpen?: boolean
  draftVersion?: never
}

export function isDraftVersion(value: unknown): value is DraftVersion {
  return typeof value === 'object' && value !== null &&
    'id' in value && typeof value.id === 'string' &&
    'revision' in value && typeof value.revision === 'number' &&
    Number.isSafeInteger(value.revision) && value.revision >= 0
}
