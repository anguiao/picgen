<script setup lang="ts">
import { hierarchy, tree } from 'd3-hierarchy'
import { computed, onMounted, onUnmounted, ref, useId } from 'vue'
import type { Creation, CreationVersion } from '../shared/workspace.ts'
import { imageUrl } from './api.ts'
import { versionLabel } from './version-label.ts'

const props = defineProps<{
  creation: Creation
  activeVersionId: string
  pathLabel: string
  disabled: boolean
}>()
const emit = defineEmits<{ view: [versionId: string] }>()
const id = useId()
const canvas = ref<HTMLDivElement>()
const width = ref(0)
let resize: ResizeObserver

const cardHeight = 66
const padding = 4
const columnGap = 38
const minCardWidth = 136

onMounted(() => {
  const element = canvas.value!
  width.value = element.clientWidth
  resize = new ResizeObserver(([entry]) => {
    width.value = entry.contentRect.width
  })
  resize.observe(element)
})
onUnmounted(() => resize.disconnect())

const root = computed(() => {
  const children = new Map<string | null, CreationVersion[]>()
  for (const version of props.creation.versions) {
    const siblings = children.get(version.parentVersionId)
    if (siblings) siblings.push(version)
    else children.set(version.parentVersionId, [version])
  }

  return tree<CreationVersion | null>().nodeSize([cardHeight + 19, 1])(
    hierarchy(null, (version: CreationVersion | null) => children.get(version?.id ?? null)),
  )
})

const activePath = computed(() => root.value.find(({ data }) => data?.id === props.activeVersionId)!
  .ancestors().reverse().flatMap(({ data }) => data ? [data] : []))
const pathIds = computed(() => new Set(activePath.value.map(({ id }) => id)))

const layout = computed(() => {
  const levels = root.value.height
  const space = width.value - 2 * padding
  const outline = space < Math.max(520, levels * minCardWidth + (levels - 1) * columnGap)
  const cardWidth = Math.min(176, (space - (levels - 1) * columnGap) / levels)
  const indent = Math.min(20, Math.max(0, space - 158) / Math.max(1, levels - 1))
  const top = root.value.descendants().slice(1).reduce((min, node) => Math.min(min, node.x), Infinity)
  const rows: Array<{ version: CreationVersion; parent?: CreationVersion; left: number; top: number; width: number }> = []

  root.value.eachBefore((node) => {
    if (!node.data) return
    const left = (node.depth - 1) * (outline ? indent : cardWidth + columnGap)
    rows.push({
      version: node.data,
      parent: node.parent?.data ?? undefined,
      left: padding + left,
      top: padding + (outline ? rows.length * (cardHeight + 10) : node.x - top),
      width: outline ? Math.min(440, space - left) : cardWidth,
    })
  })

  const positions = new Map(rows.map((row) => [row.version.id, row]))
  const links = rows.flatMap((row) => {
    if (!row.parent) return []
    const parent = positions.get(row.parent.id)!
    const startY = parent.top + cardHeight / 2
    const endY = row.top + cardHeight / 2
    const endX = row.left - (outline ? Math.min(2, indent / 4) : 2)
    const startX = parent.left + parent.width
    const turnX = (startX + endX) / 2
    const path = outline
      ? `M${parent.left + indent / 2},${parent.top + cardHeight} V${endY} H${endX}`
      : `M${startX},${startY} H${turnX} V${endY} H${endX}`
    return [{ from: parent.version.id, to: row.version.id, path, active: pathIds.value.has(row.version.id) }]
  }).sort((first, second) => Number(first.active) - Number(second.active))

  const height = rows.reduce((max, row) => Math.max(max, row.top), 0) + cardHeight + padding
  return { rows, links, height }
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
  <section class="version-tree" :aria-labelledby="`${id}-title`">
    <h2 :id="`${id}-title`">版本树</h2>
    <div class="tree-scroll">
      <div ref="canvas" class="tree-canvas" :style="{ height: `${layout.height}px` }">
        <template v-if="width">
          <svg width="100%" :height="layout.height" aria-hidden="true" focusable="false">
            <defs>
              <marker :id="`${id}-arrow`" viewBox="0 0 6 6" refX="6" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto">
                <path class="arrow" d="M0 0 L6 3 L0 6 Z" />
              </marker>
              <marker :id="`${id}-active-arrow`" viewBox="0 0 6 6" refX="6" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto">
                <path class="active-arrow" d="M0 0 L6 3 L0 6 Z" />
              </marker>
            </defs>
            <path
              v-for="link in layout.links"
              :key="link.to"
              class="branch"
              :d="link.path"
              :data-from="link.from"
              :data-to="link.to"
              :data-route="link.active"
              :marker-end="`url(#${id}-${link.active ? 'active-' : ''}arrow)`"
            />
          </svg>
          <ol class="tree-nodes" role="list" aria-label="按底图和分支排列的图片">
            <li
              v-for="row in layout.rows"
              :key="row.version.id"
              :style="{ left: `${row.left}px`, top: `${row.top}px`, width: `${row.width}px`, height: `${cardHeight}px` }"
            >
              <button
                type="button"
                :disabled="disabled"
                :aria-label="nodeLabel(row.version, row.parent)"
                :aria-pressed="row.version.id === activeVersionId"
                :data-current="row.version.id === creation.currentBaseVersionId"
                :data-route="pathIds.has(row.version.id)"
                :data-status="row.version.status"
                @click="emit('view', row.version.id)"
              >
                <img :src="imageUrl(row.version.id)" alt="" loading="lazy">
                <span class="node-details">
                  <strong>{{ versionLabel(row.version) }}</strong>
                  <span class="node-status">{{ versionStatus(row.version) }}</span>
                  <span v-if="row.parent" class="node-summary">{{ row.version.prompt }}</span>
                </span>
              </button>
            </li>
          </ol>
        </template>
      </div>
    </div>
    <p class="active-path" aria-live="polite">
      <strong>{{ pathLabel }}</strong>
      <span>{{ activePath.map(versionLabel).join(' → ') }}</span>
    </p>
  </section>
</template>

<style scoped>
.version-tree {
  --branch: #87958a;
  --route: #3e7558;
  margin-bottom: 28px;
  padding: 14px clamp(10px, 2vw, 18px) 12px;
  border: 1px solid #dce2d9;
  border-radius: 14px;
  background: #fff;
}

h2 {
  margin: 0 4px 6px;
  font-size: 17px;
  font-weight: 670;
}

.tree-scroll {
  max-height: 480px;
  overflow: hidden auto;
}

.tree-canvas,
.tree-nodes {
  position: relative;
}

svg {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.branch {
  fill: none;
  stroke: var(--branch);
  stroke-width: 1.25;
  stroke-linejoin: round;
}

.branch[data-route='true'] {
  stroke: var(--route);
  stroke-width: 2;
}

.arrow { fill: var(--branch); }
.active-arrow { fill: var(--route); }

.tree-nodes {
  margin: 0;
  padding: 0;
  list-style: none;
}

li {
  position: absolute;
}

button {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr);
  align-items: center;
  gap: 7px;
  width: 100%;
  height: 100%;
  padding: 5px 6px;
  border-radius: 8px;
  text-align: left;
  line-height: 1.2;
}

button[data-route='true'] {
  border-color: #78a18a;
}

button[aria-pressed='true'] {
  box-shadow: inset 0 0 0 1px var(--route);
  background: #edf4ec;
}

button[data-status='pending'] .node-status {
  color: #845619;
  font-weight: 650;
}

button[data-current='true'] .node-status {
  color: #255138;
  font-weight: 680;
}

img {
  display: block;
  width: 36px;
  height: 44px;
  border-radius: 4px;
  object-fit: cover;
  background: #f1f4ed;
}

.node-details {
  display: grid;
  min-width: 0;
  gap: 2px;
  font-size: 13px;
}

.node-status,
.node-summary {
  color: #53645a;
  font-size: 12px;
}

.node-summary {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.active-path {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  margin: 6px 4px 0;
  color: #53645a;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.active-path span {
  min-width: 0;
}
</style>
