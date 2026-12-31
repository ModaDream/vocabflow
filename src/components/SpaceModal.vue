<script setup lang="ts">
import {
  Check,
  Copy,
  Download,
  KeyRound,
  Loader2,
  Pencil,
  RefreshCw,
  Star,
  Trash2,
  TriangleAlert,
  Upload,
} from 'lucide-vue-next'
import { computed, onUnmounted, ref } from 'vue'
import { downloadBackup, parseBackup } from '../lib/backup'
import { db } from '../lib/db'
import {
  buildShareUrl,
  getMySpaceId,
  getRecentSpaces,
  isValidSpaceId,
  MAX_RECENT_SPACES,
  normalizeSpaceId,
  removeRecentSpace,
  setMySpaceId,
  setRecentSpaceNote,
  type RecentSpace,
} from '../lib/space'
import { copyText } from '../lib/utils'
import { useSyncStore } from '../stores/sync'
import { useUiStore } from '../stores/ui'
import { useVocabStore } from '../stores/vocab'
import Modal from './Modal.vue'

const emit = defineEmits<{ close: [] }>()
const vocab = useVocabStore()
const sync = useSyncStore()
const ui = useUiStore()

const shareUrl = computed(() => buildShareUrl(vocab.spaceId))
const copiedCode = ref(false)
const copiedLink = ref(false)
let codeTimer: number | undefined
let linkTimer: number | undefined

const switchInput = ref('')
const switchError = ref('')
const checking = ref(false)
const switching = ref(false)
const resetting = ref(false)
const syncingFirst = ref(false)
const exporting = ref(false)
const importing = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const recent = ref<RecentSpace[]>(getRecentSpaces())
const mySpaceId = ref<string | null>(getMySpaceId())
const editingNoteId = ref('')
const noteDraft = ref('')

type ConfirmState =
  | { kind: 'switch'; target: string; pending: number }
  | { kind: 'reset'; pending: number; books: number; words: number }
  | null

const confirmState = ref<ConfirmState>(null)

const busy = computed(() => switching.value || resetting.value || checking.value)
const isCurrentMine = computed(() => !!mySpaceId.value && mySpaceId.value === vocab.spaceId)
const confirmTitle = computed(() => {
  if (!confirmState.value) return '同步空间'
  return confirmState.value.kind === 'switch' ? '确认切换空间' : '确认重置新码'
})

function refreshSpaceLists() {
  recent.value = getRecentSpaces()
  mySpaceId.value = getMySpaceId()
}

function formatUsedAt(ts: number): string {
  if (!ts) return '未知时间'
  const d = new Date(ts)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diffDays = Math.round((dayStart(now) - dayStart(d)) / 86_400_000)
  if (diffDays === 0) return `今天 ${hm}`
  if (diffDays === 1) return `昨天 ${hm}`
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()} ${hm}`
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

const statusText = computed(() => {
  if (!sync.cloudEnabled) return '本地模式（未配置云端）'
  if (sync.status.syncing) return '同步中…'
  if (sync.status.lastError) {
    if (sync.status.online) return sync.status.pending ? `${sync.status.pending} 条更改待同步` : '同步异常'
    return sync.status.pending ? `离线，${sync.status.pending} 条更改待同步` : '离线，已使用本地缓存'
  }
  if (sync.status.pending) return `${sync.status.pending} 条更改待同步`
  return '云端已连接'
})

const statusDot = computed(() => {
  if (!sync.cloudEnabled) return 'bg-warn'
  if (sync.status.lastError) return 'bg-bad'
  if (sync.status.syncing) return 'bg-accent animate-pulse'
  return 'bg-good'
})

const lastSyncText = computed(() => {
  const ts = sync.status.lastSyncAt
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `上次同步 ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
})

async function copyCode() {
  if (!(await copyText(vocab.spaceId))) {
    ui.notify('复制失败，请手动选择空间码复制')
    return
  }
  copiedCode.value = true
  ui.notify('已复制空间码，请妥善保存')
  window.clearTimeout(codeTimer)
  codeTimer = window.setTimeout(() => {
    copiedCode.value = false
  }, 1600)
}

async function copyLink() {
  if (!(await copyText(shareUrl.value))) {
    ui.notify('复制失败，请手动复制链接')
    return
  }
  copiedLink.value = true
  ui.notify('已复制分享链接')
  window.clearTimeout(linkTimer)
  linkTimer = window.setTimeout(() => {
    copiedLink.value = false
  }, 1600)
}

function makeMine(id: string) {
  setMySpaceId(id)
  refreshSpaceLists()
  ui.notify(id === vocab.spaceId ? '已将当前空间设为我的空间' : `已将空间（尾号 ${id.slice(-4)}）设为我的空间`)
}

function startEditNote(s: RecentSpace) {
  editingNoteId.value = s.id
  noteDraft.value = s.note ?? ''
}

function cancelEditNote() {
  editingNoteId.value = ''
  noteDraft.value = ''
}

function saveNote(id: string) {
  setRecentSpaceNote(id, noteDraft.value)
  refreshSpaceLists()
  cancelEditNote()
  ui.notify('已更新备注名')
}

function removeRecent(s: RecentSpace) {
  removeRecentSpace(s.id)
  if (editingNoteId.value === s.id) cancelEditNote()
  refreshSpaceLists()
  ui.notify('已移除本机记录，云端数据不受影响')
}

async function requestSwitch(raw: string) {
  if (busy.value || syncingFirst.value) return
  const id = normalizeSpaceId(raw)
  if (!id) {
    switchError.value = '请输入空间码'
    return
  }
  if (!isValidSpaceId(id)) {
    switchError.value = '空间码格式不正确（4–64 位字母、数字、- 或 _）'
    return
  }
  switchError.value = ''
  if (id === vocab.spaceId) {
    ui.notify('当前已在该空间')
    return
  }
  checking.value = true
  try {
    const pending = (await db.getPending(vocab.spaceId)).length
    confirmState.value = { kind: 'switch', target: id, pending }
  } finally {
    checking.value = false
  }
}

async function requestReset() {
  if (busy.value || syncingFirst.value) return
  checking.value = true
  try {
    const pending = (await db.getPending(vocab.spaceId)).length
    confirmState.value = {
      kind: 'reset',
      pending,
      books: vocab.books.length,
      words: vocab.books.reduce((n, b) => n + b.wordCount, 0),
    }
  } finally {
    checking.value = false
  }
}

async function doSwitch(target: string) {
  if (switching.value) return
  switching.value = true
  try {
    const ok = await vocab.switchSpace(target)
    if (!ok) {
      confirmState.value = null
      switchError.value = '空间码格式不正确（4–64 位字母、数字、- 或 _）'
      return
    }
    confirmState.value = null
    switchInput.value = ''
    refreshSpaceLists()
    await ui.goHome()
    emit('close')
    ui.notify(`已切换到空间 ${vocab.spaceId}`)
  } finally {
    switching.value = false
  }
}

async function doReset() {
  if (resetting.value) return
  resetting.value = true
  try {
    const res = await vocab.resetSpace()
    confirmState.value = null
    switchInput.value = ''
    refreshSpaceLists()
    await ui.goHome()
    emit('close')
    ui.notify(`已生成新空间 ${res.id}，已复制 ${res.books} 个词本、${res.words} 个单词`, 3600)
  } catch (e) {
    ui.notify(`重置失败：${e instanceof Error ? e.message : '未知错误'}`)
  } finally {
    resetting.value = false
  }
}

/** 待同步队列非空时：先尝试同步，清空后自动继续切换 / 重置；否则保留提示由用户决定 */
async function retryPending() {
  const st = confirmState.value
  if (!st || syncingFirst.value || switching.value || resetting.value) return
  syncingFirst.value = true
  try {
    await vocab.retrySync()
    if (confirmState.value !== st) return
    const left = (await db.getPending(vocab.spaceId)).length
    st.pending = left
    if (left === 0) {
      if (st.kind === 'switch') await doSwitch(st.target)
      else await doReset()
      return
    }
    ui.notify(`仍有 ${left} 条更改未能同步，可检查网络后重试，或直接继续（更改不会丢失）`, 3200)
  } finally {
    syncingFirst.value = false
  }
}

async function exportJson() {
  if (exporting.value) return
  exporting.value = true
  try {
    const data = await vocab.exportData()
    downloadBackup(data)
    const count = Object.values(data.words).reduce((n, list) => n + list.length, 0)
    ui.notify(`已导出 ${data.books.length} 个词本、${count} 个单词`)
  } catch (e) {
    ui.notify(`导出失败：${e instanceof Error ? e.message : '未知错误'}`)
  } finally {
    exporting.value = false
  }
}

function pickFile() {
  fileInput.value?.click()
}

async function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || importing.value) return
  importing.value = true
  try {
    const data = parseBackup(await file.text())
    const res = await vocab.importData(data)
    const parts = [`已导入 ${res.words} 个单词`]
    if (res.books) parts.push(`新建 ${res.books} 个词本`)
    if (res.skipped) parts.push(`跳过 ${res.skipped} 个已存在单词`)
    ui.notify(parts.join('，'))
  } catch (err) {
    ui.notify(`导入失败：${err instanceof Error ? err.message : '文件无法读取'}`)
  } finally {
    importing.value = false
  }
}

onUnmounted(() => {
  window.clearTimeout(codeTimer)
  window.clearTimeout(linkTimer)
})
</script>

<template>
  <Modal :title="confirmTitle" wide @close="emit('close')">
    <!-- 切换 / 重置确认 -->
    <template v-if="confirmState">
      <div v-if="confirmState.kind === 'switch'" class="space-y-4">
        <div class="rounded-xl border border-line bg-bg px-4 py-3">
          <p class="text-xs text-muted">目标空间码（后四位）</p>
          <p class="mt-1 font-mono text-2xl font-semibold tracking-widest">…{{ confirmState.target.slice(-4) }}</p>
          <p class="mt-1.5 font-mono text-xs break-all text-muted">{{ confirmState.target }}</p>
        </div>
        <p class="text-sm leading-relaxed">
          当前空间码（后四位
          <span class="font-mono font-semibold">…{{ vocab.spaceId.slice(-4) }}</span>
          ）会保留在「最近的空间」列表里，随时可以点一下切回。
        </p>
      </div>

      <div v-else class="space-y-4">
        <p class="text-sm leading-relaxed">
          将生成一个全新的空间码并切换过去，同时把当前空间的
          <span class="font-semibold">{{ confirmState.books }}</span> 个词本、
          <span class="font-semibold">{{ confirmState.words }}</span> 个单词（含学习进度）复制到新空间。
        </p>
        <p class="text-xs leading-relaxed text-muted">
          原空间的数据仍保留在旧空间码下，也会留在「最近的空间」里，可随时切回。
        </p>
      </div>

      <div
        v-if="confirmState.pending"
        class="mt-4 rounded-xl border border-warn/25 bg-warn-soft px-3.5 py-3 text-sm text-warn"
      >
        <p class="flex items-start gap-2 font-medium">
          <TriangleAlert :size="16" class="mt-0.5 shrink-0" />
          当前空间还有 {{ confirmState.pending }} 条更改待同步
        </p>
        <p class="mt-1.5 text-xs leading-relaxed">
          建议先等待同步完成再继续。直接继续也不会丢失：这些更改仍保留在本机当前空间的待同步队列中，切回该空间、网络恢复或点「立即重试」时会继续上传。
        </p>
      </div>

      <div class="mt-5 flex flex-wrap justify-end gap-2">
        <button class="btn btn-ghost" :disabled="switching || resetting" @click="confirmState = null">取消</button>
        <button
          v-if="confirmState.pending && sync.cloudEnabled"
          class="btn btn-soft"
          :disabled="syncingFirst || switching || resetting"
          @click="retryPending"
        >
          <Loader2 v-if="syncingFirst" :size="15" class="animate-spin" />
          <RefreshCw v-else :size="15" />
          先同步再继续
        </button>
        <button
          v-if="confirmState.kind === 'switch'"
          class="btn btn-primary px-5"
          :disabled="switching || resetting || syncingFirst"
          @click="doSwitch(confirmState.target)"
        >
          <Loader2 v-if="switching" :size="15" class="animate-spin" />
          {{ confirmState.pending ? '仍然切换' : '确认切换' }}
        </button>
        <button
          v-else
          class="btn btn-primary px-5"
          :disabled="resetting || switching || syncingFirst"
          @click="doReset"
        >
          <Loader2 v-if="resetting" :size="15" class="animate-spin" />
          <RefreshCw v-else :size="15" />
          {{ resetting ? '正在复制数据…' : confirmState.pending ? '仍然重置并复制' : '确认重置并复制' }}
        </button>
      </div>
    </template>

    <template v-else>
      <!-- 切回我的空间（当前在别人空间时顶部常驻） -->
      <section
        v-if="mySpaceId && mySpaceId !== vocab.spaceId"
        class="mb-4 flex items-center gap-3 rounded-xl border border-accent/30 bg-accent-soft px-3.5 py-3"
      >
        <Star :size="18" class="shrink-0 text-accent" fill="currentColor" />
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium">当前不在我的空间</p>
          <p class="truncate font-mono text-xs text-muted" :title="mySpaceId">
            我的空间 …{{ mySpaceId.slice(-4) }} · {{ mySpaceId }}
          </p>
        </div>
        <button class="btn btn-primary shrink-0" :disabled="busy" @click="requestSwitch(mySpaceId)">切回我的空间</button>
      </section>

      <!-- 同步状态 -->
      <section class="rounded-xl border border-line bg-bg px-3.5 py-3">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span class="size-2 shrink-0 rounded-full" :class="statusDot" />
          <span class="font-medium">{{ statusText }}</span>
          <span
            v-if="lastSyncText && sync.cloudEnabled && !sync.status.lastError"
            class="text-xs text-muted"
          >
            {{ lastSyncText }}
          </span>
          <button
            v-if="sync.cloudEnabled && (sync.status.lastError || sync.status.pending || sync.status.deadLetters)"
            class="btn btn-soft ml-auto px-2.5 py-1 text-xs"
            :disabled="sync.status.syncing"
            @click="vocab.retrySync()"
          >
            <RefreshCw :size="12" :class="sync.status.syncing ? 'animate-spin' : ''" /> 立即重试
          </button>
        </div>
        <p v-if="sync.cloudEnabled && sync.status.lastError" class="mt-1.5 text-xs break-all text-bad">
          {{ sync.status.lastError }}
        </p>
        <p v-if="sync.cloudEnabled && sync.status.deadLetters" class="mt-1.5 text-xs text-warn">
          有 {{ sync.status.deadLetters }} 条更改因数据错误已跳过，点「立即重试」可再次尝试。
        </p>
      </section>
      <p v-if="!sync.cloudEnabled" class="mt-2 text-xs leading-relaxed text-muted">
        {{ sync.configError }}
        在项目根目录创建 <code class="rounded bg-surface-2 px-1">.env</code>（参考
        <code class="rounded bg-surface-2 px-1">.env.example</code>）并填入 Supabase 配置后重启即可启用云同步。
      </p>

      <!-- 当前空间 -->
      <section class="mt-5">
        <div class="flex items-center justify-between gap-2">
          <p class="text-sm font-medium">当前空间码</p>
          <span v-if="isCurrentMine" class="chip chip-accent"><Star :size="11" fill="currentColor" /> 我的空间</span>
          <button v-else class="btn btn-soft px-2.5 py-1 text-xs" :disabled="busy" @click="makeMine(vocab.spaceId)">
            <Star :size="12" /> 设为我的空间
          </button>
        </div>
        <div class="mt-2 flex items-center gap-2">
          <code
            class="min-w-0 flex-1 truncate rounded-xl border border-line bg-bg px-3.5 py-2.5 font-mono text-base font-semibold tracking-wider select-all"
          >
            {{ vocab.spaceId }}
          </code>
        </div>
        <div class="mt-2 flex flex-wrap gap-2">
          <button class="btn btn-primary" @click="copyCode">
            <component :is="copiedCode ? Check : Copy" :size="15" /> {{ copiedCode ? '已复制空间码' : '复制空间码' }}
          </button>
          <button class="btn btn-soft" @click="copyLink">
            <component :is="copiedLink ? Check : Copy" :size="15" /> {{ copiedLink ? '已复制链接' : '复制链接' }}
          </button>
        </div>
        <p class="mt-1.5 truncate text-xs text-muted" :title="shareUrl">{{ shareUrl }}</p>
        <p class="mt-1 text-xs leading-relaxed text-muted">
          在其他设备打开该链接（或输入同一空间码）即可免登录同步同一份词库，请勿把链接公开给不信任的人。请复制保存空间码，丢失后无法找回数据。
        </p>
      </section>

      <!-- 最近的空间 -->
      <section class="mt-5">
        <div class="flex items-baseline justify-between gap-2">
          <p class="text-sm font-medium">最近的空间</p>
          <span class="text-xs text-muted">仅保存在本机 · 最多 {{ MAX_RECENT_SPACES }} 个</span>
        </div>
        <p class="mt-1 text-xs leading-relaxed text-muted">
          点一下即可切换。删除只移除本机记录，不会删除云端数据。
        </p>
        <div
          v-if="!recent.length"
          class="mt-2 rounded-xl border border-dashed border-line px-3.5 py-3 text-center text-xs text-muted"
        >
          暂无记录
        </div>
        <ul v-else class="mt-2 space-y-2">
          <li
            v-for="s in recent"
            :key="s.id"
            class="rounded-xl border px-3 py-2.5 transition-colors"
            :class="s.id === vocab.spaceId ? 'border-accent bg-accent-soft' : 'border-line bg-bg'"
          >
            <div class="flex items-center gap-2">
              <button
                class="min-w-0 flex-1 cursor-pointer text-left"
                :title="`切换到空间 ${s.id}`"
                @click="requestSwitch(s.id)"
              >
                <span class="flex flex-wrap items-center gap-1.5">
                  <span class="truncate text-sm font-medium" :class="s.note ? '' : 'font-mono tracking-wide'">
                    {{ s.note || s.id }}
                  </span>
                  <span v-if="s.id === vocab.spaceId" class="chip chip-accent">当前</span>
                  <span v-if="s.id === mySpaceId" class="chip chip-good">
                    <Star :size="10" fill="currentColor" /> 我的空间
                  </span>
                </span>
                <span class="mt-0.5 block truncate text-xs text-muted">
                  <span v-if="s.note" class="font-mono">{{ s.id }} · </span>{{ formatUsedAt(s.lastUsedAt) }}
                </span>
              </button>
              <div class="flex shrink-0 items-center">
                <button
                  v-if="s.id !== mySpaceId"
                  class="icon-btn size-8"
                  title="设为我的空间"
                  @click.stop="makeMine(s.id)"
                >
                  <Star :size="14" />
                </button>
                <button class="icon-btn size-8" title="编辑备注名" @click.stop="startEditNote(s)">
                  <Pencil :size="14" />
                </button>
                <button
                  class="icon-btn size-8 hover:text-bad"
                  title="从本机最近列表删除（不会删除云端数据）"
                  @click.stop="removeRecent(s)"
                >
                  <Trash2 :size="14" />
                </button>
              </div>
            </div>
            <form v-if="editingNoteId === s.id" class="mt-2 flex gap-2" @submit.prevent="saveNote(s.id)">
              <input
                v-model="noteDraft"
                class="field py-1.5 text-xs"
                maxlength="24"
                placeholder="备注名（可选），如：我的主力空间"
                autocomplete="off"
                @click.stop
              />
              <button type="submit" class="btn btn-primary shrink-0 px-3 py-1.5 text-xs">保存</button>
              <button type="button" class="btn btn-ghost shrink-0 px-3 py-1.5 text-xs" @click.stop="cancelEditNote">
                取消
              </button>
            </form>
          </li>
        </ul>
      </section>

      <!-- 切换 / 重置 -->
      <section class="mt-5">
        <p class="text-sm font-medium">切换空间</p>
        <form class="mt-2 flex gap-2" @submit.prevent="requestSwitch(switchInput)">
          <input
            v-model="switchInput"
            class="field font-mono"
            placeholder="粘贴或输入空间码"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            @input="switchError = ''"
          />
          <button
            type="submit"
            class="btn btn-soft shrink-0"
            :disabled="busy || syncingFirst || !switchInput.trim()"
          >
            <Loader2 v-if="checking || switching" :size="15" class="animate-spin" />
            <KeyRound v-else :size="15" />
            切换
          </button>
        </form>
        <p v-if="switchError" class="mt-1.5 text-xs text-bad">{{ switchError }}</p>
        <div class="mt-3 flex items-center justify-between gap-3">
          <p class="text-xs leading-relaxed text-muted">
            生成新空间码，并把当前空间的词本和单词复制过去再切换；原空间数据仍保留在旧码下，可随时切回。
          </p>
          <button class="btn btn-soft shrink-0" :disabled="busy || syncingFirst" @click="requestReset">
            <Loader2 v-if="resetting || checking" :size="15" class="animate-spin" />
            <RefreshCw v-else :size="15" />
            重置新码
          </button>
        </div>
      </section>

      <!-- JSON 备份 -->
      <section class="mt-5 border-t border-line pt-4">
        <p class="text-sm font-medium">数据备份（JSON）</p>
        <p class="mt-1 text-xs leading-relaxed text-muted">
          导出当前空间全部词本、单词与学习记录；导入按条目合并到当前空间，不会删除已有数据。
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button class="btn btn-soft" :disabled="exporting || importing" @click="exportJson">
            <Loader2 v-if="exporting" :size="15" class="animate-spin" />
            <Download v-else :size="15" /> 导出 JSON
          </button>
          <button class="btn btn-soft" :disabled="importing || exporting" @click="pickFile">
            <Loader2 v-if="importing" :size="15" class="animate-spin" />
            <Upload v-else :size="15" /> 导入 JSON
          </button>
          <input ref="fileInput" type="file" accept="application/json,.json" class="hidden" @change="onFileChange" />
        </div>
      </section>
    </template>
  </Modal>
</template>
