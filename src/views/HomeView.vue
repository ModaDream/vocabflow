<script setup lang="ts">
import { CalendarClock, FolderPlus, Library, Pencil, Play, Plus, Trash2, TriangleAlert } from 'lucide-vue-next'
import { computed, nextTick, ref } from 'vue'
import AppHeader from '../components/AppHeader.vue'
import DictPlaza from '../components/DictPlaza.vue'
import Modal from '../components/Modal.vue'
import { formatDate, greeting } from '../lib/utils'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'
import { useVocabStore } from '../stores/vocab'
import type { BookStats, WordBook } from '../types'

const vocab = useVocabStore()
const ui = useUiStore()
const settings = useSettingsStore()

const books = computed(() => vocab.books)
// 同名（忽略大小写）词本视为重复导入，提示用户清理
const duplicateBooks = computed(() => {
  const byName = new Map<string, WordBook[]>()
  for (const b of books.value) {
    const key = b.name.trim().toLowerCase()
    const list = byName.get(key)
    if (list) list.push(b)
    else byName.set(key, [b])
  }
  return [...byName.values()].filter((list) => list.length > 1)
})
const total = computed(() => vocab.totalStats)
const today = computed(() => vocab.todayLog)
const hello = computed(() => greeting())

const EMPTY: BookStats = { total: 0, new: 0, learning: 0, mastered: 0, due: 0 }
function st(id: string): BookStats {
  return vocab.stats[id] ?? EMPTY
}
function pct(id: string) {
  const s = st(id)
  return s.total ? Math.round((s.mastered / s.total) * 100) : 0
}

// 今日复习：挑选待学任务最多的词本
function startToday() {
  if (!books.value.length) return
  const quota = Math.max(0, settings.dailyNewLimit - today.value.newLearned)
  let best: WordBook = books.value[0]
  let bestScore = -1
  for (const b of books.value) {
    const s = st(b.id)
    const score = s.due + Math.min(s.new, quota)
    if (score > bestScore) {
      bestScore = score
      best = b
    }
  }
  if (bestScore <= 0) {
    ui.notify('今日没有待复习或待学的新词')
    return
  }
  void ui.openBook(best.id, { setup: true })
}

// 内置词库广场
const showDictPlaza = ref(false)

// 新建 / 重命名
const bookModal = ref<{ mode: 'create' | 'rename'; book?: WordBook } | null>(null)
const bookName = ref('')
const bookError = ref('')
const nameInput = ref<HTMLInputElement | null>(null)

function openCreate() {
  bookModal.value = { mode: 'create' }
  bookName.value = ''
  bookError.value = ''
  nextTick(() => nameInput.value?.focus())
}
function openRename(book: WordBook) {
  bookModal.value = { mode: 'rename', book }
  bookName.value = book.name
  bookError.value = ''
  nextTick(() => {
    nameInput.value?.focus()
    nameInput.value?.select()
  })
}

async function submitBook() {
  const name = bookName.value.trim()
  if (!name) {
    bookError.value = '请输入词本名称'
    return
  }
  const m = bookModal.value
  if (!m) return
  if (m.mode === 'create') {
    const b = await vocab.createBook(name)
    bookModal.value = null
    ui.notify(`已创建词本「${name}」`)
    await ui.openBook(b.id)
  } else if (m.book) {
    await vocab.renameBook(m.book.id, name)
    bookModal.value = null
    ui.notify('已重命名')
  }
}

// 删除
const deleting = ref<WordBook | null>(null)
async function confirmDelete() {
  const b = deleting.value
  if (!b) return
  await vocab.deleteBook(b.id)
  deleting.value = null
  ui.notify(`已删除词本「${b.name}」`)
}
</script>

<template>
  <div class="min-h-dvh">
    <AppHeader />
    <main class="mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-10">
      <!-- 今日概览 -->
      <section class="rounded-3xl border border-line bg-surface p-5 sm:p-7">
        <div class="flex flex-col gap-5 sm:flex-row sm:items-center">
          <div class="flex-1">
            <p class="text-sm text-muted">{{ hello }}</p>
            <h1 class="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">今天也要记住一点点</h1>
            <p class="mt-2 text-sm text-muted">
              今日已学 {{ today.reviewed }} 次 · 新学 {{ today.newLearned }} 词 · 全库待复习 {{ total.due }} 词
            </p>
          </div>
          <button
            class="btn btn-primary shrink-0 px-6 py-3 text-base"
            :disabled="!books.length"
            @click="startToday"
          >
            <Play :size="17" fill="currentColor" /> 开始今日复习
          </button>
        </div>
        <div class="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div class="stat-tile">
            <p class="stat-num text-accent">{{ total.due }}</p>
            <p class="stat-label">待复习</p>
          </div>
          <div class="stat-tile">
            <p class="stat-num">{{ total.new }}</p>
            <p class="stat-label">新词</p>
          </div>
          <div class="stat-tile">
            <p class="stat-num text-warn">{{ total.learning }}</p>
            <p class="stat-label">学习中</p>
          </div>
          <div class="stat-tile">
            <p class="stat-num text-good">{{ total.mastered }}</p>
            <p class="stat-label">已掌握</p>
          </div>
        </div>
      </section>

      <!-- 词本列表 -->
      <section class="mt-8">
        <div class="mb-3 flex items-center justify-between">
          <h2 class="font-semibold">
            我的词本 <span class="text-sm font-normal text-muted">({{ books.length }})</span>
          </h2>
          <div class="flex items-center gap-2">
            <button class="btn btn-soft" @click="showDictPlaza = true"><Library :size="16" /> 内置词库</button>
            <button class="btn btn-soft" @click="openCreate"><Plus :size="16" /> 新建词本</button>
          </div>
        </div>

        <div
          v-if="duplicateBooks.length"
          class="mb-3 flex items-start gap-3 rounded-2xl border border-warn/25 bg-warn-soft px-4 py-3 text-sm text-warn"
        >
          <TriangleAlert :size="18" class="mt-0.5 shrink-0" />
          <div class="min-w-0 flex-1">
            <p class="font-medium">检测到 {{ duplicateBooks.length }} 组同名词本</p>
            <p class="mt-1 text-xs leading-relaxed opacity-90">
              {{ duplicateBooks.map((list) => `「${list[0].name}」×${list.length}`).join('、') }}。
              重复的词本会让单词总数翻倍、加载变慢，建议删除多余的词本，只保留一本（必要时从「内置词库」重新导入）。
            </p>
          </div>
        </div>

        <div
          v-if="!books.length"
          class="flex flex-col items-center rounded-3xl border border-dashed border-line px-6 py-14 text-center"
        >
          <div class="flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <FolderPlus :size="26" />
          </div>
          <p class="mt-4 font-medium">还没有词本</p>
          <p class="mt-1 max-w-xs text-sm text-muted">新建一个词本，然后粘贴单词列表即可开始背诵</p>
          <div class="mt-5 flex flex-wrap justify-center gap-2">
            <button class="btn btn-primary px-6 py-2.5" @click="openCreate">
              <Plus :size="16" /> 新建词本
            </button>
            <button class="btn btn-soft px-6 py-2.5" @click="showDictPlaza = true">
              <Library :size="16" /> 浏览内置词库
            </button>
          </div>
        </div>

        <div v-else class="grid gap-3 sm:grid-cols-2">
          <article v-for="b in books" :key="b.id" class="flex flex-col rounded-2xl border border-line bg-surface p-5">
            <div class="flex items-start justify-between gap-2">
              <button class="group min-w-0 cursor-pointer text-left" @click="ui.openBook(b.id)">
                <h3 class="truncate text-lg font-semibold transition-colors group-hover:text-accent">
                  {{ b.name }}
                </h3>
                <p class="mt-0.5 text-xs text-muted">{{ formatDate(b.createdAt) }} 创建 · {{ b.wordCount }} 词</p>
              </button>
              <div class="-mt-1 -mr-1.5 flex shrink-0 items-center">
                <button class="icon-btn" title="重命名" @click="openRename(b)">
                  <Pencil :size="15" />
                </button>
                <button class="icon-btn hover:text-bad" title="删除" @click="deleting = b">
                  <Trash2 :size="15" />
                </button>
              </div>
            </div>

            <div class="mt-4">
              <div class="mb-1.5 flex justify-between text-xs text-muted">
                <span>已掌握 {{ st(b.id).mastered }} / {{ st(b.id).total }}</span>
                <span class="tabular-nums">{{ pct(b.id) }}%</span>
              </div>
              <div class="h-2 overflow-hidden rounded-full bg-surface-2">
                <div class="h-full rounded-full bg-good transition-all" :style="{ width: pct(b.id) + '%' }" />
              </div>
            </div>

            <div class="mt-4 flex min-h-6 flex-wrap items-center gap-1.5">
              <span v-if="st(b.id).due" class="chip chip-accent">
                <CalendarClock :size="12" /> 待复习 {{ st(b.id).due }}
              </span>
              <span v-if="st(b.id).new" class="chip">新词 {{ st(b.id).new }}</span>
              <span v-if="st(b.id).learning" class="chip chip-warn">学习中 {{ st(b.id).learning }}</span>
              <span v-if="!st(b.id).total" class="chip">暂无单词</span>
            </div>

            <div class="mt-5 flex gap-2">
              <button class="btn btn-primary flex-1 py-2.5" @click="ui.openBook(b.id, { setup: true })">
                <Play :size="15" fill="currentColor" /> 学习
              </button>
              <button class="btn btn-soft flex-1 py-2.5" @click="ui.openBook(b.id)">管理单词</button>
            </div>
          </article>
        </div>
      </section>
    </main>

    <!-- 内置词库广场 -->
    <Modal v-if="showDictPlaza" title="内置词库" wide @close="showDictPlaza = false">
      <DictPlaza />
    </Modal>

    <!-- 新建 / 重命名弹窗 -->
    <Modal
      v-if="bookModal"
      :title="bookModal.mode === 'create' ? '新建词本' : '重命名词本'"
      @close="bookModal = null"
    >
      <form @submit.prevent="submitBook">
        <label class="mb-1.5 block text-sm font-medium">词本名称</label>
        <input
          ref="nameInput"
          v-model="bookName"
          class="field"
          placeholder="如：高频核心词、自考英语真题…"
          maxlength="30"
          @input="bookError = ''"
        />
        <p v-if="bookError" class="mt-2 text-sm text-bad">{{ bookError }}</p>
        <div class="mt-5 flex justify-end gap-2">
          <button type="button" class="btn btn-ghost" @click="bookModal = null">取消</button>
          <button type="submit" class="btn btn-primary px-6">
            {{ bookModal.mode === 'create' ? '创建并打开' : '保存' }}
          </button>
        </div>
      </form>
    </Modal>

    <!-- 删除确认 -->
    <Modal v-if="deleting" title="删除词本" @close="deleting = null">
      <p class="text-sm leading-relaxed">
        确定删除词本「<span class="font-semibold">{{ deleting.name }}</span>」吗？其中
        <span class="font-semibold">{{ deleting.wordCount }}</span> 个单词及其学习记录将一并删除，且无法恢复。
      </p>
      <div class="mt-5 flex justify-end gap-2">
        <button class="btn btn-ghost" @click="deleting = null">取消</button>
        <button class="btn btn-danger px-6" @click="confirmDelete"><Trash2 :size="15" /> 删除</button>
      </div>
    </Modal>
  </div>
</template>
