import type { CreationVersion } from '../shared/workspace.ts'

export function versionLabel(version: CreationVersion) {
  return version.choice ? `候选 ${version.choice}` : `修改稿 ${version.number}`
}
