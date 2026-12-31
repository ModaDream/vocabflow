<script setup lang="ts">
import { Check, CircleAlert, Download, Loader2 } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import * as repo from '../lib/repo'
import { useUiStore } from '../stores/ui'
import { useVocabStore } from '../stores/vocab'
import type { NewWordInput, WordBook } from '../types'
import {
  getPreferredDictId,
  loadDictList,
  loadDictPack,
  setPreferredDictId,
  toNewWordInputs,
  wordKey,
  type DictManifestEntry,
  type DictPack,
  type DictUnit,
} from '../utils/dictLoader'

const props = withDefaults(defineProps<{ targetBookId?: string | null }>(), { targetBookId: null })

const vocab = useVocabStore()
const ui = useUiStore()

interface UnitStat {
  unit: DictUnit
  total: number
  imported: number
  missing: number
  state: 'none' | 'partial' | 'full'
}

function errText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message
  return typeof e === 'string' && e ? e : '未知错误'
}

const loadingManifest = ref(true)
const manifestError = ref('')
const dicts = ref<DictManifestEntry[]>([])
const selectedId = ref('')

const loadingPack = ref(false)
const packError = ref('')
const packWarning = ref('')
const pack = ref<DictPack | null>(null)

const loadingExisting = ref(true)
const existingError = ref('')
const existingWords = ref<Set<string>>(new Set())

const importing = ref<'unit' | 'all' | null>(null)
const importingUnitId = ref('')
const importError = ref('')

let packRequest = 0

const currentEntry = computed(() => dicts.value.find((d) => d.id === selectedId.value) ?? null)

const unitStats = computed<UnitStat[]>(() => {
  const p = pack.value
  if (!p) return []
  const set = existingWords.value
  return p.units.map((unit) => {
    const total = unit.words.length
    const imported = unit.words.filter((w) => set.has(wordKey(w.word))).length
    const missing = total - imported
    const state: UnitStat['state'] = imported === 0 ? 'none' : missing === 0 ? 'full' : 'partial'
    return { unit, total, imported, missing, state }
  })
})

const totalWords = computed(() => unitStats.value.reduce((n, s) => n + s.total, 0))
const totalImported = computed(() => unitStats.value.reduce((n, s) => n + s.imported, 0))
const totalMissing = computed(() => unitStats.value.reduce((n, s) => n + s.missing, 0))

/** 导入目标：优先当前词本，其次同名词本，否则导入时按词库名新建 */
const resolvedTarget = computed<WordBook | null>(() => {
  if (props.targetBookId) {
    const active = vocab.books.find((b) => b.id === props.targetBookId)
    if (active) return active
  }
  const title = pack.value?.bookTitle ?? ''
  if (!title) return null
  return vocab.books.find((b) => b.name === title) ?? null
})

const targetLabel = computed(() => {
  if (resolvedTarget.value) return `词本「${resolvedTarget.value.name}」`
  const title = pack.value?.bookTitle || currentEntry.value?.name || '词本'
  return `新建词本「${title}」`
})

async function refreshExisting() {
  loadingExisting.value = true
  existingError.value = ''
  try {
    await vocab.persistWords()
    // 必须拿到当前空间完整单词列表才能去重；云端不可用时不要静默按空集处理，否则会整套重复导入
    const all = await repo.listAllWords(vocab.spaceId, { strict: true })
    existingWords.value = new Set(all.map((w) => wordKey(w.word)))
  } catch (e) {
    existingWords.value = new Set()
    existingError.value = errText(e)
    console.warn('[VocabFlow] 读取已导入单词失败', e)
  } finally {
    loadingExisting.value = false
  }
}

async function selectDict(id: string) {
  const entry = dicts.value.find((d) => d.id === id)
  if (!entry) return
  if (selectedId.value !== id) {
    selectedId.value = id
    setPreferredDictId(id)
  }
  const req = ++packRequest
  loadingPack.value = true
  packError.value = ''
  packWarning.value = ''
  pack.value = null
  importError.value = ''
  try {
    const res = await loadDictPack(entry)
    if (req === packRequest) {
      pack.value = res.pack
      packWarning.value = res.warning
    }
  } catch (e) {
    if (req === packRequest) packError.value = errText(e)
  } finally {
    if (req === packRequest) loadingPack.value = false
  }
}

async function loadInitial() {
  loadingManifest.value = true
  manifestError.value = ''
  try {
    const res = await loadDictList()
    dicts.value = res.dicts
    const pref = getPreferredDictId()
    const initial =
      res.dicts.find((d) => d.id === pref) ?? res.dicts.find((d) => d.id === 'english2') ?? res.dicts[0]
    selectedId.value = initial.id
    await selectDict(initial.id)
  } catch (e) {
    manifestError.value = errText(e)
  } finally {
    loadingManifest.value = false
  }
}

async function retryManifest() {
  await loadInitial()
}

function retryPack() {
  const entry = currentEntry.value
  if (!entry) return
  const req = ++packRequest
  loadingPack.value = true
  packError.value = ''
  packWarning.value = ''
  void loadDictPack(entry, true)
    .then((res) => {
      if (req !== packRequest) return
      pack.value = res.pack
      packWarning.value = res.warning
    })
    .catch((e: unknown) => {
      if (req === packRequest) packError.value = errText(e)
    })
    .finally(() => {
      if (req === packRequest) loadingPack.value = false
    })
}

function collectMissing(units: DictUnit[]): { inputs: NewWordInput[]; skipped: number } {
  const set = existingWords.value
  const batch = new Set<string>()
  const inputs: NewWordInput[] = []
  let skipped = 0
  for (const unit of units) {
    for (const w of unit.words) {
      const key = wordKey(w.word)
      if (!key) continue
      if (set.has(key) || batch.has(key)) {
        skipped++
        continue
      }
      batch.add(key)
      inputs.push(...toNewWordInputs([w]))
    }
  }
  return { inputs, skipped }
}

async function resolveTargetBook(): Promise<WordBook> {
  const existing = resolvedTarget.value
  if (existing) return existing
  const title = pack.value?.bookTitle || currentEntry.value?.name || '内置词库'
  return await vocab.createBook(title)
}

async function importUnits(units: DictUnit[], mode: 'unit' | 'all', unitId = '') {
  if (importing.value || !pack.value) return
  if (loadingExisting.value || existingError.value) return
  importError.value = ''
  const { inputs, skipped } = collectMissing(units)
  if (!inputs.length) {
    ui.notify(skipped ? `所选单元已全部导入（跳过 ${skipped} 个重复词）` : '所选单元没有可导入的单词')
    return
  }
  importing.value = mode
  importingUnitId.value = unitId
  try {
    const book = await resolveTargetBook()
    const fresh = await vocab.addWords(book.id, inputs)
    const next = new Set(existingWords.value)
    for (const w of fresh) next.add(wordKey(w.word))
    existingWords.value = next
    const dup = inputs.length - fresh.length + skipped
    if (fresh.length) {
      ui.notify(`已导入 ${fresh.length} 个单词到「${book.name}」${dup ? `，跳过 ${dup} 个重复词` : ''}`)
    } else {
      ui.notify('所选单词均已存在，未重复导入')
    }
  } catch (e) {
    importError.value = `导入失败：${errText(e)}`
    ui.notify(importError.value)
  } finally {
    importing.value = null
    importingUnitId.value = ''
  }
}

function importUnit(unit: DictUnit) {
  void importUnits([unit], 'unit', unit.id)
}

function importAll() {
  if (!pack.value) return
  void importUnits(pack.value.units, 'all')
}

onMounted(() => {
  void Promise.all([loadInitial(), refreshExisting()])
})
</script>

<template>
  <div>
    <!-- manifest 加载中 / 失败 -->
    <div v-if="loadingManifest" class="flex items-center justify-center gap-2 py-12 text-sm text-muted">
      <Loader2 :size="16" class="animate-spin" /> 正在加载词库索引…
    </div>
    <div
      v-else-if="manifestError"
      class="flex items-start gap-3 rounded-2xl border border-bad/25 bg-bad-soft px-4 py-3 text-sm text-bad"
    >
      <CircleAlert :size="18" class="mt-0.5 shrink-0" />
      <div class="min-w-0 flex-1">
        <p class="font-medium break-all">{{ manifestError }}</p>
        <p class="mt-1 text-xs leading-relaxed opacity-80">
          仍可使用「粘贴导入」手动导入单词；或检查网络后重试。
        </p>
      </div>
      <button class="btn btn-soft shrink-0 px-3 py-1.5 text-xs" @click="retryManifest">重试</button>
    </div>

    <template v-else>
      <!-- 词库选择器 -->
      <div class="flex flex-wrap gap-1 rounded-xl bg-surface-2 p-1">
        <button
          v-for="d in dicts"
          :key="d.id"
          class="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm whitespace-nowrap transition-colors"
          :class="selectedId === d.id ? 'bg-surface font-medium text-ink shadow-sm' : 'text-muted hover:text-ink'"
          @click="selectDict(d.id)"
        >
          {{ d.name }}
          <span v-if="d.tag" class="rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-muted">{{ d.tag }}</span>
        </button>
      </div>
      <p v-if="currentEntry?.description" class="mt-2 text-xs leading-relaxed text-muted">
        {{ currentEntry.description }}
      </p>

      <!-- 词库包加载中 / 失败 -->
      <div v-if="loadingPack" class="flex items-center justify-center gap-2 py-12 text-sm text-muted">
        <Loader2 :size="16" class="animate-spin" /> 正在加载词库「{{ currentEntry?.name }}」…
      </div>
      <div
        v-else-if="packError"
        class="mt-3 flex items-start gap-3 rounded-2xl border border-bad/25 bg-bad-soft px-4 py-3 text-sm text-bad"
      >
        <CircleAlert :size="18" class="mt-0.5 shrink-0" />
        <div class="min-w-0 flex-1">
          <p class="font-medium break-all">{{ packError }}</p>
          <p class="mt-1 text-xs leading-relaxed opacity-80">该词库包暂时不可用，不影响其他词库与粘贴导入。</p>
        </div>
        <button class="btn btn-soft shrink-0 px-3 py-1.5 text-xs" @click="retryPack">重试</button>
      </div>

      <!-- 词库内容 -->
      <template v-else-if="pack">
        <div
          v-if="packWarning"
          class="mt-4 flex items-start gap-2 rounded-2xl border border-warn/25 bg-warn-soft px-4 py-3 text-xs leading-relaxed text-warn"
        >
          <CircleAlert :size="15" class="mt-0.5 shrink-0" />
          <span class="min-w-0 flex-1 break-all">{{ packWarning }}</span>
        </div>
        <div class="mt-4 rounded-2xl border border-line bg-bg px-4 py-3.5">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="min-w-0 flex-1">
              <p class="text-sm font-semibold">{{ pack.bookTitle }}</p>
              <p class="mt-1 text-xs text-muted">
                {{ pack.units.length }} 个单元 · 共 {{ totalWords }} 词 · 已导入
                <span class="font-medium text-ink tabular-nums">{{ totalImported }}</span> / {{ totalWords }}
              </p>
              <p class="mt-0.5 text-xs text-muted">导入目标：{{ targetLabel }}（按单词自动去重，分批写入云端）</p>
            </div>
            <button
              class="btn btn-primary shrink-0"
              :disabled="importing !== null || loadingExisting || !!existingError || totalMissing === 0"
              @click="importAll"
            >
              <Loader2 v-if="importing === 'all'" :size="15" class="animate-spin" />
              <Download v-else :size="15" />
              {{ totalMissing === 0 ? '已全部导入' : `全部导入（${totalMissing} 词）` }}
            </button>
          </div>
          <p v-if="loadingExisting" class="mt-2 flex items-center gap-1.5 text-xs text-muted">
            <Loader2 :size="12" class="animate-spin" /> 正在核对当前空间已导入的单词…
          </p>
          <div
            v-if="existingError"
            class="mt-2 flex items-start gap-2 rounded-xl border border-bad/25 bg-bad-soft px-3 py-2 text-xs text-bad"
          >
            <CircleAlert :size="14" class="mt-0.5 shrink-0" />
            <span class="min-w-0 flex-1 break-all">
              无法确认当前空间已导入的单词（{{ existingError }}），已暂停导入以免重复写入。
            </span>
            <button class="btn btn-soft shrink-0 px-2.5 py-1 text-xs" @click="refreshExisting">重试</button>
          </div>
          <p v-if="importError" class="mt-2 text-xs break-all text-bad">{{ importError }}</p>
        </div>

        <ul class="mt-3 max-h-80 space-y-2 overflow-y-auto pr-0.5">
          <li
            v-for="s in unitStats"
            :key="s.unit.id"
            class="flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3"
          >
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span class="text-sm font-medium">{{ s.unit.name }}</span>
                <span
                  class="chip"
                  :class="s.state === 'full' ? 'chip-good' : s.state === 'partial' ? 'chip-accent' : ''"
                >
                  <template v-if="s.state === 'full'">已导入 {{ s.imported }}/{{ s.total }}</template>
                  <template v-else-if="s.state === 'partial'">部分导入 {{ s.imported }}/{{ s.total }}</template>
                  <template v-else>未导入 · {{ s.total }} 词</template>
                </span>
              </div>
              <p class="mt-1 truncate text-xs text-muted">
                {{ s.unit.words.slice(0, 6).map((w) => w.word).join(' · ') }}{{ s.unit.words.length > 6 ? ' …' : '' }}
              </p>
            </div>
            <button
              v-if="s.state !== 'full'"
              class="btn btn-soft shrink-0"
              :disabled="importing !== null || loadingExisting || !!existingError"
              @click="importUnit(s.unit)"
            >
              <Loader2 v-if="importing === 'unit' && importingUnitId === s.unit.id" :size="15" class="animate-spin" />
              <Download v-else :size="15" />
              {{ s.state === 'partial' ? `导入剩余 ${s.missing}` : '导入' }}
            </button>
            <span v-else class="chip chip-good shrink-0"><Check :size="12" /> 已导入</span>
          </li>
        </ul>
      </template>
    </template>
  </div>
</template>
