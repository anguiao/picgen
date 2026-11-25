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
    const abandoned = database.prepare("SELECT id FROM generation_requests WHERE status = 'running'").all()
    for (const request of abandoned) removeCandidateFiles(request.id as string)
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
    SELECT id, kind, prompt, status, creation_id AS creationId, error FROM generation_requests WHERE id = ?
  `)
  const findRunningRequest = database.prepare("SELECT 1 FROM generation_requests WHERE status = 'running'")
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
  const switchCreation = database.prepare(`
    UPDATE workspace SET active_creation_id = ?, new_prompt = NULL, draft_id = ?, draft_revision = 0 WHERE id = 1
  `)
  const completeRequest = database.prepare(`
    UPDATE generation_requests SET status = 'completed', creation_id = ? WHERE id = ? AND status = 'running'
  `)
  const failRequest = database.prepare(`
    UPDATE generation_requests SET status = 'failed', error = ? WHERE id = ? AND status = 'running'
  `)
  const selectCreation = database.prepare(`
    SELECT id, prompt, selected_candidate_id AS selectedCandidateId, current_base_version_id AS currentBaseVersionId
    FROM creations WHERE id = ?
  `)
  const selectCandidates = database.prepare(`
    SELECT id, candidate_choice AS choice FROM versions
    WHERE creation_id = ? AND candidate_choice IS NOT NULL ORDER BY ordinal
  `)
  const saveSelection = database.prepare(`
    UPDATE creations SET selected_candidate_id = ?, current_base_version_id = ? WHERE id = ?
  `)
  const selectImage = database.prepare('SELECT filename FROM versions WHERE id = ?')

  function candidateFilename(requestId: string, choice: CandidateVersion['choice']) {
    return `${requestId}-${choice}.png`
  }

  function removeCandidateFiles(requestId: string) {
    for (const choice of candidateChoices) {
      const path = join(imageDirectory, candidateFilename(requestId, choice))
      const entry = lstatSync(path, { throwIfNoEntry: false })
      if (entry?.isFile()) rmSync(path, { force: true })
    }
  }

  function getCreation(id: string): Creation | null {
    const creation = selectCreation.get(id) as Omit<Creation, 'candidates'> | undefined
    if (!creation) return null
    const candidates = selectCandidates.all(id).map((row) => ({
      id: row.id as string,
      choice: row.choice as CandidateVersion['choice'],
    }))
    return { ...creation, candidates }
  }

  function getRequest(id: string) {
    const row = selectRequest.get(id) as GenerationRequest | undefined
    return row && { ...row }
  }

  function read(): Workspace {
    const row = select.get()!
    return {
      creation: row.active_creation_id === null ? null : getCreation(row.active_creation_id as string),
      newDraft: row.new_prompt === null ? null : { prompt: row.new_prompt as string },
      draftVersion: { id: row.draft_id as string, revision: row.draft_revision as number },
      request: row.generation_request_id === null ? null : getRequest(row.generation_request_id as string)!,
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
        return { started: true, request: getRequest(submission.requestId)! } as const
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
    async completeCandidateGeneration(request: GenerationRequest, images: Uint8Array[]) {
      const files = candidateChoices.map((choice) => ({
        choice,
        filename: candidateFilename(request.id, choice),
      }))
      const createdPaths: string[] = []
      try {
        for (const [index, file] of files.entries()) {
          const path = join(imageDirectory, file.filename)
          await using output = await open(path, 'wx')
          createdPaths.push(path)
          await output.writeFile(images[index])
        }
        const creationId = randomUUID()
        transaction(() => {
          insertCreation.run(creationId, request.prompt)
          for (const [index, file] of files.entries()) {
            insertVersion.run(randomUUID(), creationId, file.filename, index + 1, request.prompt, file.choice)
          }
          const result = completeRequest.run(creationId, request.id)
          if (!result.changes) throw new Error('The generation request is no longer running')
          switchCreation.run(creationId, randomUUID())
        })
      } catch (error) {
        for (const path of createdPaths) rmSync(path, { force: true })
        throw error
      }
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
  database.prepare(`
    INSERT INTO workspace (id, draft_id) VALUES (1, ?)
    ON CONFLICT (id) DO UPDATE SET draft_id = excluded.draft_id WHERE workspace.draft_id = ''
  `).run(randomUUID())
}
