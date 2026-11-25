import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  candidateChoices,
  type CandidateSubmission,
  type CandidateVersion,
  type Creation,
  type CreationRequest,
  type CreationVersion,
  type CreationViewUpdate,
  type EditDecision,
  type EditRequest,
  type EditSubmission,
  type GenerationRequest,
  type Workspace,
  type WorkspaceUpdate,
} from '../shared/workspace.ts'

export type WorkspaceStore = ReturnType<typeof openWorkspaceStore>

export function openWorkspaceStore(dataDirectory: string) {
  const imageDirectory = join(dataDirectory, 'images')
  mkdirSync(imageDirectory, { recursive: true })
  using resources = new DisposableStack()
  const lock = resources.use(new DatabaseSync(join(dataDirectory, 'workspace.lock.sqlite'), { timeout: 0 }))
  // Keep ownership outside the data database so the lock does not block workspace transactions.
  try {
    lock.exec('BEGIN EXCLUSIVE')
  } catch (error) {
    if (error instanceof Error && 'errcode' in error && error.errcode === 5) {
      throw new Error('The workspace is already in use by another PicGen server.')
    }
    throw error
  }
  const database = resources.use(new DatabaseSync(join(dataDirectory, 'workspace.sqlite'), { timeout: 1000 }))
  const store = createWorkspaceStore(database, imageDirectory)
  const ownership = resources.move()
  return Object.assign(store, { [Symbol.dispose]: () => ownership.dispose() })
}

function createWorkspaceStore(database: DatabaseSync, imageDirectory: string) {
  function transaction<T>(apply: () => T): T {
    database.exec('BEGIN IMMEDIATE')
    try {
      const state = apply()
      database.exec('COMMIT')
      return state
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  transaction(() => {
    initialize(database)
    const abandoned = database.prepare("SELECT id, kind FROM generation_requests WHERE status = 'running'").all() as
      Array<Pick<GenerationRequest, 'id' | 'kind'>>
    for (const request of abandoned) {
      const filenames = request.kind === 'edit'
        ? [editFilename(request.id)]
        : candidateChoices.map((choice) => candidateFilename(request.id, choice))
      for (const filename of filenames) {
        const path = join(imageDirectory, filename)
        if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) rmSync(path, { force: true })
      }
    }
    database.prepare(`
      UPDATE generation_requests SET status = 'interrupted', error = '上次生成中断。'
      WHERE status = 'running'
    `).run()
  })

  const select = database.prepare(`
    SELECT new_prompt, draft_id, draft_revision, active_creation_id, generation_request_id
    FROM workspace WHERE id = 1
  `)
  const update = database.prepare(`
    UPDATE workspace
    SET new_prompt = CASE WHEN :nextId IS NOT NULL THEN NULL ELSE COALESCE(:prompt, new_prompt, '') END,
        draft_id = COALESCE(:nextId, draft_id),
        draft_revision = CASE
          WHEN :nextId IS NOT NULL THEN 0
          WHEN :prompt IS NOT NULL THEN draft_revision + 1
          ELSE draft_revision
        END,
        generation_request_id = CASE WHEN :nextId IS NOT NULL THEN NULL ELSE generation_request_id END
    WHERE id = 1
  `)
  const saveDraft = database.prepare(`
    UPDATE workspace
    SET new_prompt = :prompt, draft_revision = :revision
    WHERE id = 1
      AND draft_id = :draftId
      AND (draft_revision < :revision OR (draft_revision = :revision AND new_prompt = :prompt))
  `)
  const selectRequest = database.prepare(`
    SELECT id, kind, prompt, status, creation_id AS creationId, error,
           source_version_id AS sourceVersionId, result_version_id AS resultVersionId
    FROM generation_requests WHERE id = ?
  `)
  const findRunningRequest = database.prepare("SELECT kind FROM generation_requests WHERE status = 'running'")
  const insertRequest = database.prepare(`
    INSERT INTO generation_requests (id, kind, prompt, status) VALUES (?, 'creation', ?, 'running')
  `)
  const stageSubmission = database.prepare(`
    UPDATE workspace
    SET new_prompt = ?, draft_revision = MAX(draft_revision, ?) + 1, generation_request_id = ?
    WHERE id = 1
  `)
  const insertCreation = database.prepare('INSERT INTO creations (id, prompt) VALUES (?, ?)')
  const insertVersion = database.prepare(`
    INSERT INTO versions (id, creation_id, filename, ordinal, prompt, candidate_choice)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  const insertEditRequest = database.prepare(`
    INSERT INTO generation_requests (id, kind, prompt, status, creation_id, source_version_id)
    VALUES (?, 'edit', ?, 'running', ?, ?)
  `)
  const insertEditVersion = database.prepare(`
    INSERT INTO versions (id, creation_id, filename, ordinal, prompt, parent_version_id, adoption_status)
    VALUES (?, :creationId, ?, (SELECT MAX(ordinal) + 1 FROM versions WHERE creation_id = :creationId), ?, ?, 'pending')
  `)
  const switchCreation = database.prepare(`
    UPDATE workspace SET active_creation_id = ?, new_prompt = NULL, draft_id = ?, draft_revision = 0 WHERE id = 1
  `)
  const completeRequest = database.prepare(`
    UPDATE generation_requests SET status = 'completed', creation_id = ?, result_version_id = ?
    WHERE id = ? AND status = 'running'
  `)
  const failRequest = database.prepare(`
    UPDATE generation_requests SET status = 'failed', error = ? WHERE id = ? AND status = 'running'
  `)
  const selectCreation = database.prepare(`
    SELECT id, prompt, selected_candidate_id AS selectedCandidateId, current_base_version_id AS currentBaseVersionId,
           pending_version_id AS pendingVersionId, edit_instruction AS instruction, viewed_version_id AS viewedVersionId,
           COALESCE(edit_draft_id, id) AS editDraftId, edit_draft_revision AS editDraftRevision
    FROM creations WHERE id = ?
  `)
  const selectVersions = database.prepare(`
    SELECT id, prompt, candidate_choice AS choice,
           CASE WHEN candidate_choice IS NULL THEN ordinal - 2 END AS number,
           parent_version_id AS parentVersionId, COALESCE(adoption_status, 'candidate') AS status
    FROM versions WHERE creation_id = ? ORDER BY ordinal
  `)
  const selectEditRequest = database.prepare('SELECT edit_request_id FROM creations WHERE id = ?')
  const saveSelection = database.prepare(`
    UPDATE creations SET selected_candidate_id = ?, current_base_version_id = ? WHERE id = ?
  `)
  const stageEdit = database.prepare(`
    UPDATE creations SET edit_instruction = ?, edit_draft_id = ?, edit_draft_revision = 0,
                         edit_request_id = ?, viewed_version_id = NULL WHERE id = ?
  `)
  const publishEdit = database.prepare(`
    UPDATE creations SET pending_version_id = ? WHERE id = ?
  `)
  const saveDecision = database.prepare(`
    UPDATE creations SET current_base_version_id = ?, pending_version_id = NULL, edit_instruction = ?,
                         edit_draft_id = ?, edit_draft_revision = 0, viewed_version_id = NULL WHERE id = ?
  `)
  const saveAdoption = database.prepare('UPDATE versions SET adoption_status = ? WHERE id = ?')
  const saveCreationView = database.prepare(`
    UPDATE creations SET edit_instruction = ?, edit_draft_revision = ?, viewed_version_id = ? WHERE id = ?
  `)
  const selectImage = database.prepare('SELECT filename FROM versions WHERE id = ?')

  function candidateFilename(requestId: string, choice: CandidateVersion['choice']) {
    return `${requestId}-${choice}.png`
  }

  function editFilename(requestId: string) {
    return `${requestId}-edit.png`
  }

  function getCreation(id: string): Creation | null {
    const row = selectCreation.get(id) as (Omit<Creation, 'candidates' | 'versions' | 'editDraftVersion'> & {
      editDraftId: string
      editDraftRevision: number
    }) | undefined
    if (!row) return null
    const { editDraftId, editDraftRevision, ...creation } = row
    const versions = selectVersions.all(id).map((version) => ({ ...version })) as CreationVersion[]
    const candidates = versions.filter((version) => version.status === 'candidate').map(({ id, choice }) => ({ id, choice }))
    return { ...creation, candidates, versions, editDraftVersion: { id: editDraftId, revision: editDraftRevision } }
  }

  function getRequest(id: string) {
    const row = selectRequest.get(id) as (CreationRequest & { sourceVersionId: null; resultVersionId: null }) | EditRequest | undefined
    if (row?.kind === 'edit') return { ...row }
    if (row) {
      const { sourceVersionId, resultVersionId, ...request } = row
      return request
    }
  }

  function read(): Workspace {
    const row = select.get()!
    const creation = row.active_creation_id === null ? null : getCreation(row.active_creation_id as string)
    const editRequestId = creation && row.new_prompt === null ? selectEditRequest.get(creation.id)!.edit_request_id : null
    const requestId = editRequestId ?? row.generation_request_id
    return {
      creation,
      newDraft: row.new_prompt === null ? null : { prompt: row.new_prompt as string },
      draftVersion: { id: row.draft_id as string, revision: row.draft_revision as number },
      request: requestId === null ? null : getRequest(requestId as string)!,
    }
  }

  async function saveImages(files: { filename: string; image: Uint8Array }[], register: () => void) {
    const createdPaths: string[] = []
    try {
      for (const file of files) {
        const path = join(imageDirectory, file.filename)
        await using output = await open(path, 'wx')
        createdPaths.push(path)
        await output.writeFile(file.image)
      }
      transaction(register)
    } catch (error) {
      for (const path of createdPaths) rmSync(path, { force: true })
      throw error
    }
  }

  function markCompleted(creationId: string, requestId: string, versionId: string | null) {
    if (!completeRequest.run(creationId, versionId, requestId).changes) {
      throw new Error('The generation request is no longer running')
    }
  }

  return {
    read,
    update(change: WorkspaceUpdate): Workspace | undefined {
      return transaction(() => {
        if (findRunningRequest.get()) return
        if (change.draftVersion) {
          const result = saveDraft.run({
            prompt: change.prompt,
            draftId: change.draftVersion.id,
            revision: change.draftVersion.revision,
          })
          if (!result.changes) return
        } else {
          update.run({
            nextId: change.newCreationOpen === false ? randomUUID() : null,
            prompt: change.prompt ?? null,
          })
        }
        return read()
      })
    },
    beginGeneration(submission: CandidateSubmission) {
      return transaction(() => {
        const existing = getRequest(submission.requestId)
        if (existing) {
          if (existing.kind !== 'creation' || existing.prompt !== submission.prompt) {
            return { error: '该请求编号已用于另一轮生成。' } as const
          }
          return { started: false, request: existing } as const
        }
        if (findRunningRequest.get()) return { error: '工作区正在生成图片。' } as const
        const draft = submission.draftVersion
        if (draft) {
          const state = select.get()!
          if (draft.id !== state.draft_id ||
              draft.revision < (state.draft_revision as number) ||
              (draft.revision === state.draft_revision && state.new_prompt !== null && submission.prompt !== state.new_prompt)) {
            return { error: '草稿已有更新。' } as const
          }
        }

        insertRequest.run(submission.requestId, submission.prompt)
        stageSubmission.run(submission.prompt, draft?.revision ?? 0, submission.requestId)
        return { started: true, request: getRequest(submission.requestId) as CreationRequest } as const
      })
    },
    beginEdit(creationId: string, submission: EditSubmission) {
      return transaction(() => {
        const existing = getRequest(submission.requestId)
        if (existing) {
          if (existing.kind !== 'edit' || existing.prompt !== submission.prompt ||
              existing.creationId !== creationId || existing.sourceVersionId !== submission.sourceVersionId) {
            return { error: '该请求编号已用于另一轮生成。', status: 409 } as const
          }
          return { started: false, request: existing } as const
        }
        const creation = getCreation(creationId)
        if (!creation) return { error: '找不到这次创作。', status: 404 } as const
        const state = select.get()!
        if (state.active_creation_id !== creationId || state.new_prompt !== null ||
            creation.currentBaseVersionId !== submission.sourceVersionId) {
          return { error: '本轮底图已有更新。', status: 409 } as const
        }
        if (findRunningRequest.get()) return { error: '工作区正在生成图片。', status: 409 } as const
        if (creation.pendingVersionId) return { error: '请先决定是否采用上一轮修改稿。', status: 409 } as const
        const draft = submission.draftVersion
        if (draft && (draft.id !== creation.editDraftVersion.id || draft.revision < creation.editDraftVersion.revision ||
            (draft.revision === creation.editDraftVersion.revision && submission.prompt !== creation.instruction))) {
          return { error: '修改意见已有更新。', status: 409 } as const
        }
        insertEditRequest.run(submission.requestId, submission.prompt, creationId, submission.sourceVersionId)
        stageEdit.run(submission.prompt, randomUUID(), submission.requestId, creationId)
        return { started: true, request: getRequest(submission.requestId) as EditRequest } as const
      })
    },
    generationResult(id: string) {
      const request = getRequest(id)!
      return {
        request,
        creation: request.creationId === null ? null : getCreation(request.creationId),
        workspace: read(),
      }
    },
    async completeCandidateGeneration(request: CreationRequest, images: Uint8Array[]) {
      const files = candidateChoices.map((choice, index) => ({
        choice,
        filename: candidateFilename(request.id, choice),
        image: images[index],
      }))
      await saveImages(files, () => {
        const creationId = randomUUID()
        insertCreation.run(creationId, request.prompt)
        for (const [index, file] of files.entries()) {
          insertVersion.run(randomUUID(), creationId, file.filename, index + 1, request.prompt, file.choice)
        }
        markCompleted(creationId, request.id, null)
        switchCreation.run(creationId, randomUUID())
      })
    },
    async completeEdit(request: EditRequest, image: Uint8Array) {
      const filename = editFilename(request.id)
      const versionId = randomUUID()
      await saveImages([{ filename, image }], () => {
        insertEditVersion.run({ creationId: request.creationId }, versionId, filename, request.prompt, request.sourceVersionId)
        publishEdit.run(versionId, request.creationId)
        markCompleted(request.creationId, request.id, versionId)
      })
    },
    failGeneration(id: string, reason: string) {
      failRequest.run(reason, id)
    },
    selectCandidate(creationId: string, versionId: string) {
      return transaction(() => {
        const creation = getCreation(creationId)
        if (!creation?.candidates.some((candidate) => candidate.id === versionId)) {
          return { error: '这张候选不属于该创作。', status: 404 } as const
        }
        if (creation.selectedCandidateId === versionId) return { creation } as const
        if (creation.selectedCandidateId !== null) return { error: '这次创作已选定底图。', status: 409 } as const
        saveSelection.run(versionId, versionId, creationId)
        return { creation: { ...creation, selectedCandidateId: versionId, currentBaseVersionId: versionId } } as const
      })
    },
    updateCreationView(creationId: string, change: CreationViewUpdate) {
      return transaction(() => {
        const creation = getCreation(creationId)
        if (!creation) return { error: '找不到这次创作。', status: 404 } as const
        if (select.get()!.active_creation_id !== creationId) return { error: '当前创作已有更新。', status: 409 } as const
        const { instruction, viewedVersionId, draftVersion } = change
        if (viewedVersionId && !creation.versions.some(({ id }) => id === viewedVersionId)) {
          return { error: '这张图不属于该创作。', status: 404 } as const
        }
        const draft = creation.editDraftVersion
        if (instruction !== undefined) {
          if (!creation.currentBaseVersionId || creation.pendingVersionId || findRunningRequest.get()?.kind === 'edit' ||
              (draftVersion && (draftVersion.id !== draft.id || draftVersion.revision < draft.revision ||
                (draftVersion.revision === draft.revision && instruction !== creation.instruction)))) {
            return { error: '修改意见已有更新。', status: 409 } as const
          }
        }
        saveCreationView.run(instruction ?? creation.instruction,
          instruction === undefined ? draft.revision : draftVersion?.revision ?? draft.revision + 1,
          viewedVersionId === undefined ? creation.viewedVersionId : viewedVersionId, creationId)
        return { workspace: read() } as const
      })
    },
    decideEdit(creationId: string, { versionId, decision }: EditDecision) {
      return transaction(() => {
        const creation = getCreation(creationId)
        if (!creation) return { error: '找不到这次创作。', status: 404 } as const
        const state = select.get()!
        if (state.active_creation_id !== creationId || state.new_prompt !== null || creation.pendingVersionId !== versionId) {
          return { error: '待采用稿已有更新。', status: 409 } as const
        }
        const version = creation.versions.find(({ id }) => id === versionId)!
        const adopt = decision === 'adopt'
        saveAdoption.run(adopt ? 'adopted' : 'rejected', versionId)
        saveDecision.run(adopt ? versionId : creation.currentBaseVersionId, adopt ? '' : version.prompt, randomUUID(), creationId)
        return { workspace: read() } as const
      })
    },
    imagePath(id: string) {
      const version = selectImage.get(id)
      return version && join(imageDirectory, version.filename as string)
    },
  }
}

function initialize(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS creations (
      id TEXT PRIMARY KEY,
      prompt TEXT NOT NULL,
      selected_candidate_id TEXT REFERENCES versions(id),
      current_base_version_id TEXT REFERENCES versions(id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS versions (
      id TEXT PRIMARY KEY,
      creation_id TEXT NOT NULL REFERENCES creations(id),
      filename TEXT NOT NULL UNIQUE,
      ordinal INTEGER NOT NULL,
      prompt TEXT NOT NULL,
      candidate_choice TEXT CHECK (candidate_choice IN ('A', 'B')),
      parent_version_id TEXT REFERENCES versions(id),
      UNIQUE (creation_id, ordinal),
      UNIQUE (creation_id, candidate_choice)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS generation_requests (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'interrupted')),
      creation_id TEXT REFERENCES creations(id),
      error TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_running_generation
      ON generation_requests (status) WHERE status = 'running';
    CREATE TABLE IF NOT EXISTS workspace (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      new_prompt TEXT,
      draft_id TEXT NOT NULL,
      draft_revision INTEGER NOT NULL DEFAULT 0,
      active_creation_id TEXT REFERENCES creations(id),
      generation_request_id TEXT REFERENCES generation_requests(id)
    ) STRICT;
  `)

  const columns = database.prepare('PRAGMA table_info(workspace)').all()
  if (!columns.some((column) => column.name === 'draft_id')) {
    database.exec(`
      ALTER TABLE workspace ADD COLUMN draft_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE workspace ADD COLUMN draft_revision INTEGER NOT NULL DEFAULT 0;
    `)
  }
  if (!columns.some((column) => column.name === 'active_creation_id')) {
    database.exec(`
      ALTER TABLE workspace ADD COLUMN active_creation_id TEXT REFERENCES creations(id);
      ALTER TABLE workspace ADD COLUMN generation_request_id TEXT REFERENCES generation_requests(id);
    `)
  }
  if (!database.prepare('PRAGMA table_info(creations)').all().some((column) => column.name === 'pending_version_id')) {
    database.exec(`
      ALTER TABLE creations ADD COLUMN pending_version_id TEXT REFERENCES versions(id);
      ALTER TABLE creations ADD COLUMN viewed_version_id TEXT REFERENCES versions(id);
      ALTER TABLE creations ADD COLUMN edit_instruction TEXT NOT NULL DEFAULT '';
      ALTER TABLE creations ADD COLUMN edit_draft_id TEXT;
      ALTER TABLE creations ADD COLUMN edit_draft_revision INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE creations ADD COLUMN edit_request_id TEXT REFERENCES generation_requests(id);
      ALTER TABLE versions ADD COLUMN adoption_status TEXT CHECK (adoption_status IN ('pending', 'adopted', 'rejected'));
      ALTER TABLE generation_requests ADD COLUMN source_version_id TEXT REFERENCES versions(id);
      ALTER TABLE generation_requests ADD COLUMN result_version_id TEXT REFERENCES versions(id);
    `)
  }
  database.prepare(`
    INSERT INTO workspace (id, draft_id) VALUES (1, ?)
    ON CONFLICT (id) DO UPDATE SET draft_id = excluded.draft_id WHERE workspace.draft_id = ''
  `).run(randomUUID())
}
