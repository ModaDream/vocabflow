<script setup lang="ts">
import { BookPlus, ClipboardPaste, Library, Pencil, Play, Plus, Search, Trash2, TriangleAlert, Upload, Volume2 } from 'lucide-vue-next'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import AppHeader from '../components/AppHeader.vue'
import ImportModal from '../components/ImportModal.vue'
import Modal from '../components/Modal.vue'
import StatusBadge from '../components/StatusBadge.vue'
import StudySetupModal from '../components/StudySetupModal.vue'
import WordEditorModal from '../components/WordEditorModal.vue'
import { speak } from '../lib/speech'
import { meaningText, reviewLabel } from '../lib/utils'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'
import { useVocabStore } from '../stores/vocab'
import type { StudyConfig, WordItem, WordStatus } from '../types'

const vocab = useVocabStore()
const ui = useUiStore()
const settings = useSettingsStore()

const book = computed(() => vocab.activeBook)
const stats = computed(() => vocab.activeStats)

type Filter = 'all' | WordStatus | 'due'
const filter = ref<Filter>('all')
const query = ref('')
const visibleCount = ref(50)

const filters: { value: Filter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'new', label: '新词' },
  { value: 'learning', label: '学习中' },
  { value: 'mastered', label: '已掌握' },
  { value: 'due', label: '待复习' },
]

// 到期筛选依赖当前时间：定时刷新，避免停留在页面时「待复习」列表不更新
const now = ref(Date.now())
let clockTimer: number | undefined

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  const ts = now.value
  let list = vocab.words
  if (filter.value === 'due') list = list.filter((w) => w.status !== 'new' && w.nextReviewAt <= ts)
  else if (filter.value !== 'all') list = list.filter((w) => w.status === filter.value)
  if (q) list = list.filter((w) => w.word.toLowerCase().includes(q) || w.meaning.toLowerCase().includes(q))
  return list
})
const shown = computed(() => filtered.value.slice(0, visibleCount.value))
watch([query, filter], () => {
  visibleCount.value = 50
})

// 列表查询不含例句，只为当前可见的单词按需补拉例句（用于列表预览）
watch(
  () => shown.value.map((w) => w.id).join(','),
  () => {
    const bookId = vocab.activeBookId
    if (!bookId) return
    const ids = shown.value.filter((w) => w.example === undefined).map((w) => w.id)
    if (ids.length) void vocab.loadExamples(bookId, ids)
  },
  { immediate: true },
)

// 历史重复导入会产生大量重复单词，拖慢加载，提示用户删除后重新导入
const duplicateStats = computed(() => {
  const counts = new Map<string, number>()
  for (const w of vocab.words) {
    const key = w.word.trim().toLowerCase()
    if (!key) continue
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let groups = 0
  let extra = 0
  for (const n of counts.values()) {
    if (n > 1) {
      groups++
      extra += n - 1
    }
  }
  return { groups, extra }
})
const confirmCleanDelete = ref(false)

async function deleteDuplicateBook() {
  const b = book.value
  if (!b) return
  confirmCleanDelete.value = false
  await vocab.deleteBook(b.id)
  ui.notify(`已删除词本「${b.name}」，可从首页「内置词库」重新导入`)
  await ui.goHome()
}

function filterCount(f: Filter) {
  if (f === 'all') return stats.value.total
  if (f === 'due') return vocab.words.filter((w) => w.status !== 'new' && w.nextReviewAt <= now.value).length
  return stats.value[f]
}

const showEditor = ref(false)
const editing = ref<WordItem | null>(null)
const importTab = ref<'paste' | 'dict' | null>(null)
const showSetup = ref(false)
const deletingWord = ref<WordItem | null>(null)

function openAdd() {
  editing.value = null
  showEditor.value = true
}
function openEdit(w: WordItem) {
  editing.value = w
  showEditor.value = true
}

async function confirmDeleteWord() {
  const w = deletingWord.value
  if (!w) return
  await vocab.deleteWord(w.id)
  deletingWord.value = null
  ui.notify(`已删除「${w.word}」`)
}

function openImport(tab: 'paste' | 'dict' = 'paste') {
  importTab.value = tab
}

function onStart(config: StudyConfig) {
  showSetup.value = false
  ui.startStudy(config)
}

onMounted(() => {
  clockTimer = window.setInterval(() => {
    now.value = Date.now()
  }, 30000)
  if (ui.autoSetup) {
    ui.autoSetup = false
    showSetup.value = true
  }
})

onUnmounted(() => {
  window.clearInterval(clockTimer)
})
</script>

<template>
  <div class="min-h-dvh">
    <AppHeader back @back="ui.goHome()">
      <h1 class="truncate text-base font-semibold sm:text-lg">{{ book?.name ?? '词本' }}</h1>
    </AppHeader>

    <main class="mx-auto max-w-4xl px-4 py-5 sm:px-6 sm:py-8">
      <!-- 概览 + 操作 -->
      <section class="rounded-3xl border border-line bg-surface p-5 sm:p-6">
        <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div class="flex flex-wrap gap-x-7 gap-y-3">
            <div>
              <p class="stat-num">{{ stats.total }}</p>
              <p class="stat-label">总词数</p>
            </div>
            <div>
              <p class="stat-num text-accent">{{ stats.new }}</p>
              <p class="stat-label">新词</p>
            </div>
            <div>
              <p class="stat-num text-warn">{{ stats.learning }}</p>
              <p class="stat-label">学习中</p>
            </div>
            <div>
              <p class="stat-num text-good">{{ stats.mastered }}</p>
              <p class="stat-label">已掌握</p>
            </div>
            <div>
              <p class="stat-num text-bad">{{ stats.due }}</p>
              <p class="stat-label">待复习</p>
            </div>
          </div>
          <button
            class="btn btn-primary shrink-0 px-6 py-2.5 text-base"
            :disabled="!stats.total"
            @click="showSetup = true"
          >
            <Play :size="16" fill="currentColor" /> 开始学习
          </button>
        </div>
      </section>

      <!-- 空状态 -->
      <section
        v-if="!stats.total"
        class="mt-5 flex flex-col items-center rounded-3xl border border-dashed border-line px-6 py-14 text-center"
      >
        <div class="flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
          <BookPlus :size="26" />
        </div>
        <p class="mt-4 font-medium">词本还是空的</p>
        <p class="mt-1 max-w-sm text-sm text-muted">
          逐个添加单词，或直接粘贴一列单词（<code class="rounded bg-surface-2 px-1">word | 中文释义</code>）极速导入
        </p>
        <div class="mt-5 flex flex-wrap justify-center gap-2">
          <button class="btn btn-primary px-5" @click="openAdd"><Plus :size="16" /> 添加单词</button>
          <button class="btn btn-soft px-5" @click="openImport('paste')">
            <ClipboardPaste :size="16" /> 批量导入
          </button>
          <button class="btn btn-soft px-5" @click="openImport('dict')">
            <Library :size="16" /> 内置词库
          </button>
        </div>
      </section>

      <template v-else>
        <!-- 重复数据治理提示 -->
        <section
          v-if="duplicateStats.extra > 0"
          class="mt-5 flex items-start gap-3 rounded-2xl border border-warn/25 bg-warn-soft px-4 py-3 text-sm text-warn"
        >
          <TriangleAlert :size="18" class="mt-0.5 shrink-0" />
          <div class="min-w-0 flex-1">
            <p class="font-medium">
              检测到 {{ duplicateStats.groups }} 个重复单词（多出 {{ duplicateStats.extra }} 条记录）
            </p>
            <p class="mt-1 text-xs leading-relaxed opacity-90">
              可能是历史重复导入留下的数据，会明显拖慢词本加载。建议删除该词本后从「内置词库」重新导入，页数可直接减少一半以上。
            </p>
            <button class="btn btn-soft mt-2 px-3 py-1.5 text-xs" @click="confirmCleanDelete = true">
              <Trash2 :size="13" /> 删除该词本并重新导入
            </button>
          </div>
        </section>

        <!-- 工具栏 -->
        <section class="mt-5">
          <div class="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div class="relative flex-1">
              <Search :size="16" class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
              <input v-model="query" class="field pl-9" placeholder="搜索单词或释义…" />
            </div>
            <div class="flex gap-2">
              <button class="btn btn-primary flex-1 sm:flex-none" @click="openAdd"><Plus :size="16" /> 添加单词</button>
              <button class="btn btn-soft flex-1 sm:flex-none" @click="openImport('paste')">
                <Upload :size="16" /> 批量导入
              </button>
            </div>
          </div>
          <div class="mt-3 flex gap-1.5 overflow-x-auto pb-1">
            <button
              v-for="f in filters"
              :key="f.value"
              class="shrink-0 cursor-pointer rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors"
              :class="filter === f.value ? 'bg-ink text-bg' : 'bg-surface-2 text-muted hover:text-ink'"
              @click="filter = f.value"
            >
              {{ f.label }} <span class="ml-0.5 text-xs tabular-nums opacity-70">{{ filterCount(f.value) }}</span>
            </button>
          </div>
        </section>

        <!-- 单词列表 -->
        <section class="mt-3">
          <p
            v-if="!filtered.length"
            class="rounded-2xl border border-dashed border-line px-4 py-12 text-center text-sm text-muted"
          >
            没有符合条件的单词
          </p>
          <ul v-else class="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
            <li
              v-for="w in shown"
              :key="w.id"
              class="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-surface-2/50 sm:px-5"
            >
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span class="text-[15px] font-semibold">{{ w.word }}</span>
                  <span v-if="w.phonetic" class="font-mono text-xs text-muted">{{ w.phonetic }}</span>
                  <StatusBadge :status="w.status" />
                  <span v-if="w.wrongCount > 0" class="text-[11px] font-medium text-bad">错 {{ w.wrongCount }} 次</span>
                </div>
                <p class="mt-1 line-clamp-1 text-sm text-muted">{{ meaningText(w) }}</p>
                <p v-if="w.example" class="mt-0.5 line-clamp-1 text-xs text-muted/80 italic">{{ w.example }}</p>
                <p class="mt-1 text-[11px] text-muted sm:hidden">{{ reviewLabel(w, now) }}</p>
              </div>
              <span class="hidden w-20 shrink-0 pt-1 text-right text-xs text-muted sm:block">{{ reviewLabel(w, now) }}</span>
              <div class="flex shrink-0 items-center gap-0.5">
                <button class="icon-btn" title="发音" @click="speak(w.word, settings.accent)">
                  <Volume2 :size="16" />
                </button>
                <button class="icon-btn" title="编辑" @click="openEdit(w)"><Pencil :size="16" /></button>
                <button class="icon-btn hover:text-bad" title="删除" @click="deletingWord = w">
                  <Trash2 :size="16" />
                </button>
              </div>
            </li>
          </ul>
          <div v-if="filtered.length > shown.length" class="mt-4 text-center">
            <button class="btn btn-soft px-6" @click="visibleCount += 50">
              加载更多（剩余 {{ filtered.length - shown.length }}）
            </button>
          </div>
        </section>
      </template>
    </main>

    <WordEditorModal v-if="showEditor" :word="editing" @close="showEditor = false" />
    <ImportModal v-if="importTab" :initial-tab="importTab" @close="importTab = null" />
    <StudySetupModal v-if="showSetup" @close="showSetup = false" @start="onStart" />

    <Modal v-if="confirmCleanDelete" title="删除重复词本" @close="confirmCleanDelete = false">
      <p class="text-sm leading-relaxed">
        确定删除词本「<span class="font-semibold">{{ book?.name }}</span>」吗？其中
        <span class="font-semibold">{{ stats.total }}</span> 个单词（含
        <span class="font-semibold">{{ duplicateStats.extra }}</span> 条重复记录）及其学习记录将一并删除，且无法恢复。
        删除后可回到首页通过「内置词库」重新导入。
      </p>
      <div class="mt-5 flex justify-end gap-2">
        <button class="btn btn-ghost" @click="confirmCleanDelete = false">取消</button>
        <button class="btn btn-danger px-6" @click="deleteDuplicateBook"><Trash2 :size="15" /> 删除</button>
      </div>
    </Modal>

    <Modal v-if="deletingWord" title="删除单词" @close="deletingWord = null">
      <p class="text-sm leading-relaxed">
        确定删除「<span class="font-semibold">{{ deletingWord.word }}</span>」吗？该单词的学习记录也会一并删除。
      </p>
      <div class="mt-5 flex justify-end gap-2">
        <button class="btn btn-ghost" @click="deletingWord = null">取消</button>
        <button class="btn btn-danger px-6" @click="confirmDeleteWord"><Trash2 :size="15" /> 删除</button>
      </div>
    </Modal>
  </div>
</template>
