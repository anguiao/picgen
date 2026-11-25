import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Workspace, WorkspaceUpdate } from '../shared/workspace.ts'

export type WorkspaceStore = ReturnType<typeof openWorkspaceStore>

export function openWorkspaceStore(dataDirectory: string) {
  mkdirSync(dataDirectory, { recursive: true })
  const database = new DatabaseSync(join(dataDirectory, 'workspace.sqlite'), { timeout: 1000 })
  database.exec('BEGIN IMMEDIATE')
  database.exec(`
    CREATE TABLE IF NOT EXISTS workspace (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      new_prompt TEXT,
      draft_id TEXT NOT NULL,
      draft_revision INTEGER NOT NULL DEFAULT 0
    ) STRICT;
  `)

  const columns = database.prepare('PRAGMA table_info(workspace)').all()
  if (!columns.some((column) => column.name === 'draft_id')) {
    database.exec(`
      ALTER TABLE workspace ADD COLUMN draft_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE workspace ADD COLUMN draft_revision INTEGER NOT NULL DEFAULT 0;
    `)
  }
  database.prepare(`
    INSERT INTO workspace (id, draft_id) VALUES (1, ?)
    ON CONFLICT (id) DO UPDATE SET draft_id = excluded.draft_id WHERE workspace.draft_id = ''
  `).run(randomUUID())
  database.exec('COMMIT')

  const select = database.prepare('SELECT new_prompt, draft_id, draft_revision FROM workspace WHERE id = 1')
  const update = database.prepare(`
    UPDATE workspace
    SET new_prompt = CASE WHEN :nextId IS NOT NULL THEN NULL ELSE COALESCE(:prompt, new_prompt, '') END,
        draft_id = COALESCE(:nextId, draft_id),
        draft_revision = CASE
          WHEN :nextId IS NOT NULL THEN 0
          WHEN :prompt IS NOT NULL THEN draft_revision + 1
          ELSE draft_revision
        END
    WHERE id = 1
    RETURNING new_prompt, draft_id, draft_revision
  `)
  const saveDraft = database.prepare(`
    UPDATE workspace
    SET new_prompt = :prompt, draft_revision = :revision
    WHERE id = 1
      AND draft_id = :draftId
      AND (draft_revision < :revision OR (draft_revision = :revision AND new_prompt = :prompt))
    RETURNING new_prompt, draft_id, draft_revision
  `)

  return {
    read(): Workspace {
      return toWorkspace(select.get()!)
    },
    update(change: WorkspaceUpdate): Workspace | undefined {
      if (change.draftVersion) {
        const row = saveDraft.get({
          prompt: change.prompt,
          draftId: change.draftVersion.id,
          revision: change.draftVersion.revision,
        })
        return row && toWorkspace(row)
      }
      return toWorkspace(update.get({
        nextId: change.newCreationOpen === false ? randomUUID() : null,
        prompt: change.prompt ?? null,
      })!)
    },
    [Symbol.dispose]() {
      database.close()
    },
  }
}

function toWorkspace(row: Record<string, unknown>): Workspace {
  return {
    creation: null,
    newDraft: row.new_prompt === null ? null : { prompt: row.new_prompt as string },
    draftVersion: { id: row.draft_id as string, revision: row.draft_revision as number },
  }
}
