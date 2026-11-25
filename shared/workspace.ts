export const promptLimit = 650

export interface DraftVersion {
  id: string
  revision: number
}

export interface DraftEdit {
  prompt: string
  draftVersion: DraftVersion
}

export const candidateChoices = ['A', 'B'] as const

export interface CandidateVersion {
  id: string
  choice: typeof candidateChoices[number]
}

export interface Creation {
  id: string
  prompt: string
  candidates: CandidateVersion[]
  selectedCandidateId: string | null
  currentBaseVersionId: string | null
}

export interface CandidateSubmission {
  requestId: string
  prompt: string
  draftVersion?: DraftVersion
}

export interface GenerationRequest {
  id: string
  kind: 'creation'
  prompt: string
  status: 'running' | 'completed' | 'failed' | 'interrupted'
  creationId: string | null
  error: string | null
}

export interface Workspace {
  creation: Creation | null
  newDraft: { prompt: string } | null
  draftVersion: DraftVersion
  request: GenerationRequest | null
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
