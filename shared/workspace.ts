export const promptLimit = 650

export interface DraftVersion {
  id: string
  revision: number
}

export interface DraftWriteVersion extends DraftVersion {
  baseRevision?: number
  // A previous save from this page may have reached SQLite before its reply arrived.
  pendingSave?: { revision: number; prompt: string }
}

export interface DraftEdit {
  prompt: string
  draftVersion: DraftWriteVersion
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
  draftVersion?: DraftWriteVersion
}

export interface EditSubmission extends CandidateSubmission {
  sourceVersionId: string
}

export interface CreationViewUpdate {
  instruction?: string
  viewedVersionId?: string | null
  draftVersion?: DraftWriteVersion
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

export interface GenerationResult {
  request: GenerationRequest
  creation: Creation | null
  workspace: Workspace
}

export type WorkspaceUpdate =
  | { newCreationOpen: false; draftVersion: DraftVersion }
  | (DraftEdit & { newCreationOpen?: true })
  | { prompt?: string; newCreationOpen?: true; draftVersion?: never }

export function isDraftVersion(value: unknown): value is DraftVersion {
  return typeof value === 'object' && value !== null &&
    'id' in value && typeof value.id === 'string' &&
    'revision' in value && typeof value.revision === 'number' &&
    Number.isSafeInteger(value.revision) && value.revision >= 0
}

export function isDraftWriteVersion(value: unknown): value is DraftWriteVersion {
  if (!isDraftVersion(value)) return false
  if (!('baseRevision' in value)) return !('pendingSave' in value)
  const base = value.baseRevision
  if (typeof base !== 'number' || !Number.isSafeInteger(base) || base < 0 || base > value.revision) return false
  if (!('pendingSave' in value)) return true
  const pending = value.pendingSave
  return typeof pending === 'object' && pending !== null &&
    'revision' in pending && typeof pending.revision === 'number' && Number.isSafeInteger(pending.revision) &&
    pending.revision > base && pending.revision < value.revision &&
    'prompt' in pending && typeof pending.prompt === 'string' && pending.prompt.length <= promptLimit
}

export function canWriteDraft(current: DraftVersion, savedPrompt: string | null, next: DraftWriteVersion, prompt: string) {
  if (next.id !== current.id || next.revision < current.revision) return false
  if (next.revision === current.revision) return savedPrompt === null || savedPrompt === prompt
  if (next.baseRevision === undefined) {
    // Legacy caches record the intended revision but not the revision they were edited from.
    return savedPrompt === prompt || (current.revision === 0 && !savedPrompt)
  }
  return next.baseRevision === current.revision ||
    (next.pendingSave?.revision === current.revision && next.pendingSave.prompt === savedPrompt)
}
