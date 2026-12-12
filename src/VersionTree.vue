<script setup lang="ts">
import { hierarchy } from 'd3-hierarchy'
import { computed, ref, useId, watchPostEffect } from 'vue'
import { GitFork, X } from '@lucide/vue'
import type { Creation, CreationVersion } from '../shared/workspace.ts'
import { imageUrl } from './api.ts'
import { versionLabel } from './version-label.ts'

const props = defineProps<{
  creation: Creation
  activeVersionId: string
  disabled: boolean
}>()
const emit = defineEmits<{ view: [versionId: string]; close: [] }>()
const list = ref<HTMLOListElement>()
const arrow = useId()
const rowHeight = 76
const rows = computed(() => {
  const children = new Map<string | null, CreationVersion[]>()
  for (const version of props.creation.versions) {
    const siblings = children.get(version.parentVersionId)
    if (siblings) siblings.push(version)
    else children.set(version.parentVersionId, [version])
  }

  const root = hierarchy(null, (version: CreationVersion | null) => children.get(version?.id ?? null))
  const indent = Math.min(15, 56 / Math.max(1, root.height - 1))
  const nodes: { version: CreationVersion; parent?: CreationVersion; left: number; edge?: string }[] = []
  const positions = new Map<string, number>()
  root.eachBefore(({ data, parent, depth }) => {
    if (!data) return
    const left = (depth - 1) * indent
    const y = nodes.length * rowHeight + rowHeight / 2
    positions.set(data.id, y)
    const source = parent?.data
    const edge = source
      ? `M${left - indent / 2},${positions.get(source.id)! + rowHeight / 2 - 6} V${y} H${left}`
      : undefined
    nodes.push({ version: data, parent: source ?? undefined, left, edge })
  })
  return nodes
})

const activePath = computed(() => {
  const parents = new Map(props.creation.versions.map(v => [v.id, v.parentVersionId]))
  const path = new Set<string>()
  for (let id: string | null = props.activeVersionId; id; id = parents.get(id)!) path.add(id)
  return path
})

watchPostEffect(() => {
  const active = list.value?.querySelector<HTMLElement>('[aria-pressed="true"]')
  if (props.activeVersionId && active) active.scrollIntoView({ block: 'nearest' })
})

function versionStatus(version: CreationVersion) {
  if (version.id === props.creation.currentBaseVersionId) return '当前底图'
  if (version.choice) return version.id === props.creation.selectedCandidateId ? '曾用底图' : '未选'
  return { pending: '待采用', adopted: '已采用', rejected: '未采用' }[version.status]
}

function nodeLabel(version: CreationVersion, parent?: CreationVersion) {
  const action = version.status === 'pending' ? '对照' : '回看'
  const parentLabel = parent ? `，底图是${versionLabel(parent)}` : ''
  return `${action}${versionLabel(version)}，${versionStatus(version)}${parentLabel}`
}
</script>

<template>
  <section class="version-tree" aria-label="版本树">
    <div class="history-title">
      <GitFork />
      <h2>版本历史</h2>
      <span>{{ rows.length }}</span>
      <button class="icon-button" type="button" aria-label="关闭版本历史" @click="emit('close')"><X /></button>
    </div>
    <div class="scroll-area">
      <div class="tree-canvas">
        <svg aria-hidden="true" width="100%" height="100%">
          <defs>
            <marker :id="arrow" viewBox="0 0 5 6" refX="5" refY="3" markerWidth="5" markerHeight="6" orient="auto" markerUnits="userSpaceOnUse">
              <polygon points="0,0 5,3 0,6" fill="context-stroke" />
            </marker>
          </defs>
          <template v-for="row in rows" :key="row.version.id">
            <path
              v-if="row.parent"
              :data-from="row.parent.id" :data-to="row.version.id"
              :data-route="activePath.has(row.version.id)"
              :marker-end="`url(#${arrow})`"
              :d="row.edge"
            />
          </template>
        </svg>
        <ol ref="list" aria-label="按底图和分支排列的图片">
          <li v-for="row in rows" :key="row.version.id" :style="{ marginLeft: row.left + 'px', height: rowHeight + 'px' }">
            <button
              type="button"
              :disabled="disabled"
              :aria-label="nodeLabel(row.version, row.parent)"
              :aria-pressed="row.version.id === activeVersionId"
              :data-current="row.version.id === creation.currentBaseVersionId"
              :data-status="row.version.status"
              :title="row.version.prompt"
              @click="emit('view', row.version.id)"
            >
              <img :src="imageUrl(row.version.id)" alt="" loading="lazy">
              <span class="node-details">
                <strong>{{ versionLabel(row.version) }}</strong>
                <span class="node-status">{{ versionStatus(row.version) }}</span>
                <span class="node-summary">{{ row.version.prompt }}</span>
              </span>
            </button>
          </li>
        </ol>
      </div>
    </div>
  </section>
</template>

<style scoped>
.version-tree {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 0 10px;
}

.history-title {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 21px 10px 14px;
}

h2 { margin: 0; font-size: 14px; font-weight: 630; }
.history-title > span {
  color: var(--muted);
  background: var(--hover);
  padding: 1px 7px;
  font-size: 12px;
  font-weight: 550;
  border-radius: var(--radius-xs);
}
.history-title .icon-button { display: none; margin-left: auto; }
@media (max-width: 900px) {
  .history-title .icon-button { display: flex; }
}

.scroll-area { overflow-y: auto; scrollbar-width: thin; padding: 0 2px 12px; }
.tree-canvas { position: relative; }
.tree-canvas > svg { position: absolute; inset: 0; pointer-events: none; }
path { stroke: var(--stroke); fill: none; stroke-width: 1.3; }
path[data-route='true'] { stroke: var(--rail); }
ol { position: relative; margin: 0; padding: 0; list-style: none; }
li { display: flex; align-items: center; }
li button {
  justify-content: flex-start;
  width: 100%;
  height: calc(100% - 6px);
  padding: 8px;
  gap: 11px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  text-align: left;
  white-space: normal;
}

li button[aria-pressed='true'] {
  background: var(--tint);
  border-color: var(--rail);
}

img {
  width: 48px;
  height: 48px;
  flex: none;
  border-radius: var(--radius-sm);
  object-fit: cover;
  background: var(--hover);
}

.node-details {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 5px 3px;
  min-width: 0;
  flex: 1;
  line-height: 1.5;
}

strong { font-size: 13px; font-weight: 590; white-space: nowrap; }
.node-summary, .node-status { font-weight: 400; color: var(--muted); font-size: 12px; }
.node-status { font-size: 11px; white-space: nowrap; align-self: center; }
[data-current='true'] .node-status, [data-status='pending'] .node-status {
  color: var(--accent-text);
  font-weight: 600;
}
.node-summary {
  grid-column: 1 / -1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
