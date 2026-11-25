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

export type CreationVersion = { id: string; prompt: string } & (
  | { choice: CandidateVersion['choice']; number: null; parentVersionId: null; status: 'candidate' }
  | { choice: null; number: number; parentVersionId: string; status: 'pending' | 'adopted' | 'rejected' }
)

export interface Creation {
  id: string
  prompt: string
  candidates: CandidateVersion[]
  selectedCandidateId: string | null
  currentBaseVersionId: string | null
  pendingVersionId: string | null
  versions: CreationVersion[]
  instruction: string
  viewedVersionId: string | null
  editDraftVersion: DraftVersion
}

export interface CandidateSubmission {
  requestId: string
  prompt: string
  draftVersion?: DraftVersion
}

export interface EditSubmission extends CandidateSubmission {
  sourceVersionId: string
}

export interface CreationViewUpdate {
  instruction?: string
  viewedVersionId?: string | null
  draftVersion?: DraftVersion
}

export interface EditDecision {
  versionId: string
  decision: 'adopt' | 'revise'
}

interface RequestState {
  id: string
  prompt: string
  status: 'running' | 'completed' | 'failed' | 'interrupted'
  error: string | null
}

export type CreationRequest = RequestState & { kind: 'creation'; creationId: string | null }
export type EditRequest = RequestState & {
  kind: 'edit'
  creationId: string
  sourceVersionId: string
  resultVersionId: string | null
}
export type GenerationRequest = CreationRequest | EditRequest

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
