<script setup lang="ts">
import { Check, Copy, Download, KeyRound, Loader2, RefreshCw, Upload } from 'lucide-vue-next'
import { computed, ref } from 'vue'
import { downloadBackup, parseBackup } from '../lib/backup'
import { buildShareUrl } from '../lib/space'
import { useSyncStore } from '../stores/sync'
import { useUiStore } from '../stores/ui'
import { useVocabStore } from '../stores/vocab'
import Modal from './Modal.vue'

const emit = defineEmits<{ close: [] }>()
const vocab = useVocabStore()
const sync = useSyncStore()
const ui = useUiStore()

const shareUrl = computed(() => buildShareUrl(vocab.spaceId))
const copied = ref(false)
const switchInput = ref('')
const switchError = ref('')
const switching = ref(false)
const resetting = ref(false)
const exporting = ref(false)
const importing = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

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

async function copyLink() {
  const text = shareUrl.value
  let ok = false
  try {
    await navigator.clipboard.writeText(text)
    ok = true
  } catch {
    // 非 HTTPS / 无剪贴板权限时回退到 execCommand
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    ta.remove()
  }
  if (!ok) {
    ui.notify('复制失败，请手动复制链接')
    return
  }
  copied.value = true
  ui.notify('已复制分享链接')
  window.setTimeout(() => {
    copied.value = false
  }, 1600)
}

async function switchTo() {
  const raw = switchInput.value.trim()
  if (!raw) {
    switchError.value = '请输入空间码'
    return
  }
  if (switching.value) return
  switching.value = true
  switchError.value = ''
  const before = vocab.spaceId
  const ok = await vocab.switchSpace(raw)
  switching.value = false
  if (!ok) {
    switchError.value = '空间码格式不正确（4–64 位字母、数字、- 或 _）'
    return
  }
  switchInput.value = ''
  const changed = vocab.spaceId !== before
  if (changed) {
    await ui.goHome()
    emit('close')
  }
  ui.notify(changed ? `已切换到空间 ${vocab.spaceId}` : '当前已在该空间')
}

async function resetToNew() {
  if (resetting.value || switching.value) return
  resetting.value = true
  const id = await vocab.resetSpace()
  resetting.value = false
  await ui.goHome()
  emit('close')
  ui.notify(`已生成新空间码 ${id}`)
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
</script>

<template>
  <Modal title="同步空间" wide @close="emit('close')">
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
      <p class="text-sm font-medium">当前空间码</p>
      <div class="mt-2 flex items-center gap-2">
        <code
          class="min-w-0 flex-1 truncate rounded-xl border border-line bg-bg px-3.5 py-2.5 font-mono text-base font-semibold tracking-wider select-all"
        >
          {{ vocab.spaceId }}
        </code>
        <button class="btn btn-primary shrink-0" @click="copyLink">
          <component :is="copied ? Check : Copy" :size="15" /> {{ copied ? '已复制' : '复制链接' }}
        </button>
      </div>
      <p class="mt-1.5 truncate text-xs text-muted" :title="shareUrl">{{ shareUrl }}</p>
      <p class="mt-1 text-xs leading-relaxed text-muted">
        在其他设备打开该链接（或输入同一空间码）即可免登录同步同一份词库，请勿把链接公开给不信任的人。
      </p>
    </section>

    <!-- 切换 / 重置 -->
    <section class="mt-5">
      <p class="text-sm font-medium">切换空间</p>
      <form class="mt-2 flex gap-2" @submit.prevent="switchTo">
        <input
          v-model="switchInput"
          class="field font-mono"
          placeholder="粘贴或输入空间码"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          @input="switchError = ''"
        />
        <button type="submit" class="btn btn-soft shrink-0" :disabled="switching || !switchInput.trim()">
          <Loader2 v-if="switching" :size="15" class="animate-spin" />
          <KeyRound v-else :size="15" />
          切换
        </button>
      </form>
      <p v-if="switchError" class="mt-1.5 text-xs text-bad">{{ switchError }}</p>
      <div class="mt-3 flex items-center justify-between gap-3">
        <p class="text-xs leading-relaxed text-muted">
          生成一个全新的空空间；原空间数据仍保留在原空间码下，可用旧码随时切回。
        </p>
        <button class="btn btn-soft shrink-0" :disabled="resetting || switching" @click="resetToNew">
          <Loader2 v-if="resetting" :size="15" class="animate-spin" />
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
  </Modal>
</template>
