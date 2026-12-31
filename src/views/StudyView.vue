<script setup lang="ts">
import { Check, CheckCircle2, RotateCcw, Volume2, X, XCircle } from 'lucide-vue-next'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue'
import { speak, stopSpeaking, ttsSupported } from '../lib/speech'
import { formatClock, meaningText, shuffle } from '../lib/utils'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'
import { useVocabStore } from '../stores/vocab'
import type { Grade, StudyMode, WordItem } from '../types'

const vocab = useVocabStore()
const ui = useUiStore()
const settings = useSettingsStore()

const mode = computed<StudyMode>(() => ui.studyConfig?.mode ?? 'flashcard')
const isAuto = computed(() => mode.value === 'spelling' || mode.value === 'choice')
const modeLabel = computed(
  () => ({ flashcard: '认词', choice: '选择', spelling: '拼写', listening: '听音' })[mode.value],
)

const queue = ref<WordItem[]>([])
const pos = ref(0)
const revealed = ref(false)
const answered = ref<'correct' | 'wrong' | null>(null)
const selected = ref('')
const typed = ref('')
const finished = ref(false)
const tally = reactive<Record<Grade, number>>({ again: 0, hard: 0, good: 0 })
const totalUnique = ref(0)
const wrongIds = ref<string[]>([])
const startedAt = ref(Date.now())
const elapsed = ref(0)
const spellInput = ref<HTMLInputElement | null>(null)

const current = computed<WordItem | null>(() => {
  if (finished.value) return null
  const item = queue.value[pos.value]
  if (!item) return null
  // 例句按需加载后会替换 vocab.words 中的条目，按 id 取最新数据
  return vocab.words.find((w) => w.id === item.id) ?? item
})
const pct = computed(() => {
  if (finished.value) return 100
  return queue.value.length ? Math.round((pos.value / queue.value.length) * 100) : 0
})
const clock = computed(() => formatClock(elapsed.value))

const correctOption = computed(() => (current.value ? meaningText(current.value) : ''))
// 词本内有效释义不足 3 个时用通用干扰项补足，保证始终是四选一
const FALLBACK_DISTRACTORS = ['以上都不是', '其他含义', '不确定', '暂无释义']
const choiceOptions = computed<string[]>(() => {
  const w = current.value
  if (!w || mode.value !== 'choice') return []
  const correct = correctOption.value
  const pool = [
    ...new Set(
      vocab.words
        .filter((x) => x.id !== w.id)
        .map((x) => meaningText(x))
        .filter((m) => m !== correct),
    ),
  ]
  const picked = shuffle(pool).slice(0, 3)
  for (const d of FALLBACK_DISTRACTORS) {
    if (picked.length >= 3) break
    if (d !== correct && !picked.includes(d)) picked.push(d)
  }
  return shuffle([...picked, correct])
})

let timer: number | undefined
let speakTimer: number | undefined
/** 本轮已经重插过的单词：每个词每轮最多重插一次，避免连续点「忘记」导致队列永不结束 */
const reinserted = new Set<string>()

function buildQueue(): WordItem[] {
  const now = Date.now()
  const all = vocab.words
  const scope = ui.studyConfig?.scope ?? 'smart'
  if (scope === 'all') return [...all]
  if (scope === 'new') return all.filter((w) => w.status === 'new')
  if (scope === 'due') {
    return all
      .filter((w) => w.status !== 'new' && w.nextReviewAt <= now)
      .sort((a, b) => a.nextReviewAt - b.nextReviewAt)
  }
  const due = all
    .filter((w) => w.status !== 'new' && w.nextReviewAt <= now)
    .sort((a, b) => a.nextReviewAt - b.nextReviewAt)
  const quota = Math.max(0, settings.dailyNewLimit - vocab.todayLog.newLearned)
  const fresh = all.filter((w) => w.status === 'new').slice(0, quota)
  return [...due, ...fresh]
}

function startSession(list?: WordItem[]) {
  stopSpeaking()
  window.clearTimeout(speakTimer)
  const items = list ?? buildQueue()
  queue.value = items
  totalUnique.value = new Set(items.map((w) => w.id)).size
  pos.value = 0
  finished.value = false
  revealed.value = false
  answered.value = null
  selected.value = ''
  typed.value = ''
  tally.again = 0
  tally.hard = 0
  tally.good = 0
  wrongIds.value = []
  reinserted.clear()
  startedAt.value = Date.now()
  elapsed.value = 0
  // 列表查询不含例句，进入学习时按需拉取本次学习队列的例句
  const bookId = vocab.activeBookId
  if (bookId && items.length) void vocab.loadExamples(bookId, items.map((w) => w.id))
  if (!items.length) {
    finished.value = true
    return
  }
  window.clearInterval(timer)
  timer = window.setInterval(() => {
    if (!finished.value) elapsed.value = Math.floor((Date.now() - startedAt.value) / 1000)
  }, 500)
  onCardShown()
}

function onCardShown() {
  revealed.value = false
  answered.value = null
  selected.value = ''
  typed.value = ''
  window.clearTimeout(speakTimer)
  const w = queue.value[pos.value]
  if (!w) return
  if (mode.value === 'listening' || (mode.value === 'flashcard' && settings.autoSpeak)) {
    speakTimer = window.setTimeout(() => speak(w.word, settings.accent), 220)
  }
  if (mode.value === 'spelling') {
    nextTick(() => spellInput.value?.focus())
  }
}

function reveal() {
  if (current.value && !revealed.value) revealed.value = true
}

function speakCurrent() {
  const w = current.value
  if (w) speak(w.word, settings.accent)
}

function grade(g: Grade) {
  const w = current.value
  if (!w) return
  const updated = vocab.applyReview(w.id, g)
  tally[g] += 1
  if (g === 'again') {
    if (!wrongIds.value.includes(w.id)) wrongIds.value.push(w.id)
    // 忘记的词在本轮稍后（3 张卡片之后）再出现一次
    if (updated && !reinserted.has(w.id)) {
      reinserted.add(w.id)
      const insertAt = Math.min(queue.value.length, pos.value + 4)
      queue.value.splice(insertAt, 0, { ...updated })
    }
  }
  advance()
}

function advance() {
  pos.value += 1
  if (pos.value >= queue.value.length) finish()
  else onCardShown()
}

function finish() {
  finished.value = true
  window.clearInterval(timer)
  window.clearTimeout(speakTimer)
  elapsed.value = Math.floor((Date.now() - startedAt.value) / 1000)
  stopSpeaking()
}

function submitSpelling() {
  const w = current.value
  if (!w || answered.value) return
  answered.value = typed.value.trim().toLowerCase() === w.word.trim().toLowerCase() ? 'correct' : 'wrong'
}

function onSpellingSubmit() {
  if (answered.value) continueNext()
  else submitSpelling()
}

function chooseOption(opt: string) {
  const w = current.value
  if (!w || answered.value) return
  selected.value = opt
  answered.value = opt === correctOption.value ? 'correct' : 'wrong'
}

function continueNext() {
  if (!current.value || !answered.value) return
  grade(answered.value === 'correct' ? 'good' : 'again')
}

function choiceClass(opt: string) {
  if (!answered.value) return 'hover:border-accent hover:bg-accent-soft/60'
  if (opt === correctOption.value) return 'border-good bg-good-soft font-medium'
  if (opt === selected.value) return 'border-bad bg-bad-soft'
  return 'opacity-50'
}

function restart() {
  startSession()
}

function retryWrong() {
  const ids = new Set(wrongIds.value)
  startSession(vocab.words.filter((w) => ids.has(w.id)))
}

function exit() {
  stopSpeaking()
  ui.exitStudy()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    exit()
    return
  }
  if (finished.value) return
  const w = current.value
  if (!w) return
  const target = e.target as HTMLElement | null
  const inInput =
    !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)

  if (e.key === ' ' || e.key === 'Enter') {
    if (answered.value) {
      e.preventDefault()
      continueNext()
      return
    }
    if (inInput) return
    e.preventDefault()
    if (isAuto.value) return
    if (!revealed.value) reveal()
    return
  }

  if (e.key === 's' || e.key === 'S') {
    if (inInput || e.ctrlKey || e.metaKey || e.altKey) return
    speakCurrent()
    return
  }

  if (isAuto.value) {
    if (mode.value === 'choice' && !answered.value && ['1', '2', '3', '4'].includes(e.key)) {
      const opt = choiceOptions.value[Number(e.key) - 1]
      if (opt) chooseOption(opt)
    }
    return
  }

  if (!revealed.value) return
  if (e.key === '1') grade('again')
  else if (e.key === '2') grade('hard')
  else if (e.key === '3') grade('good')
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  startSession()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  window.clearInterval(timer)
  window.clearTimeout(speakTimer)
  stopSpeaking()
})
</script>

<template>
  <div class="flex h-dvh flex-col bg-bg">
    <!-- 顶栏：退出 + 进度 -->
    <header class="shrink-0 border-b border-line bg-bg/90 backdrop-blur">
      <div class="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3 sm:px-6">
        <button class="icon-btn -ml-2" title="退出学习 (Esc)" @click="exit">
          <X :size="20" />
        </button>
        <div class="min-w-0 flex-1">
          <div class="flex items-baseline justify-between gap-3">
            <p class="truncate text-sm font-medium">
              {{ vocab.activeBook?.name }}
              <span class="font-normal text-muted">· {{ modeLabel }}</span>
            </p>
            <p class="shrink-0 text-xs text-muted tabular-nums">
              {{ finished ? '已完成' : `${pos + 1} / ${queue.length}` }} · {{ clock }}
            </p>
          </div>
          <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div class="h-full rounded-full bg-accent transition-all duration-300" :style="{ width: pct + '%' }" />
          </div>
        </div>
      </div>
    </header>

    <!-- 主区域 -->
    <main class="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8 sm:px-6 sm:py-10">
      <!-- 完成总结 -->
      <div v-if="finished" class="w-full max-w-md text-center">
        <div class="mx-auto flex size-16 items-center justify-center rounded-2xl bg-good-soft text-good">
          <CheckCircle2 :size="34" />
        </div>
        <h2 class="mt-5 text-2xl font-semibold">{{ queue.length ? '本轮学习完成' : '没有可学习的单词' }}</h2>
        <p v-if="queue.length" class="mt-1 text-sm text-muted">
          用时 {{ clock }} · 共接触 {{ totalUnique }} 个单词
        </p>
        <div v-if="queue.length" class="mt-6 grid grid-cols-3 gap-3">
          <div class="stat-tile">
            <p class="stat-num text-good">{{ tally.good }}</p>
            <p class="stat-label">认识</p>
          </div>
          <div class="stat-tile">
            <p class="stat-num text-warn">{{ tally.hard }}</p>
            <p class="stat-label">模糊</p>
          </div>
          <div class="stat-tile">
            <p class="stat-num text-bad">{{ tally.again }}</p>
            <p class="stat-label">忘记</p>
          </div>
        </div>
        <div class="mt-8 flex flex-col gap-2.5">
          <button v-if="wrongIds.length" class="btn btn-primary py-3" @click="retryWrong">
            <RotateCcw :size="16" /> 再练错词（{{ wrongIds.length }}）
          </button>
          <button class="btn btn-soft py-3" @click="restart">再来一组</button>
          <button class="btn btn-ghost py-3" @click="exit">返回词本</button>
        </div>
      </div>

      <!-- 学习卡片 -->
      <div
        v-else-if="current"
        class="w-full max-w-xl rounded-3xl border border-line bg-surface px-6 py-10 text-center shadow-sm sm:px-12 sm:py-14"
      >
        <!-- 认词 -->
        <template v-if="mode === 'flashcard'">
          <p class="text-4xl font-semibold tracking-tight break-words sm:text-5xl">{{ current.word }}</p>
          <div class="mt-3 flex items-center justify-center gap-1 text-muted">
            <span v-if="current.phonetic" class="font-mono text-base">{{ current.phonetic }}</span>
            <button class="icon-btn" title="发音 (S)" @click="speakCurrent"><Volume2 :size="18" /></button>
          </div>
          <div v-if="revealed" class="fade-enter-active mt-8 border-t border-line pt-8">
            <p class="text-2xl font-medium">{{ meaningText(current) }}</p>
            <p v-if="current.example" class="mt-5 text-base leading-relaxed text-muted italic">
              {{ current.example }}
            </p>
            <p v-if="current.exampleTrans" class="mt-1 text-sm text-muted">{{ current.exampleTrans }}</p>
          </div>
          <p v-else class="mt-10 text-sm text-muted">先在心里回想它的意思，再按空格显示答案</p>
        </template>

        <!-- 听音 -->
        <template v-else-if="mode === 'listening'">
          <button
            class="mx-auto flex size-24 items-center justify-center rounded-full bg-accent-soft text-accent transition-transform hover:scale-105 active:scale-95 sm:size-28"
            title="重听 (S)"
            @click="speakCurrent"
          >
            <Volume2 :size="44" />
          </button>
          <p class="mt-5 text-sm text-muted">听发音，回想单词和释义 · 按 S 重听</p>
          <div v-if="revealed" class="mt-8 border-t border-line pt-8">
            <p class="text-4xl font-semibold tracking-tight break-words sm:text-5xl">{{ current.word }}</p>
            <p v-if="current.phonetic" class="mt-2 font-mono text-muted">{{ current.phonetic }}</p>
            <p class="mt-5 text-2xl font-medium">{{ meaningText(current) }}</p>
            <p v-if="current.example" class="mt-4 text-base leading-relaxed text-muted italic">
              {{ current.example }}
            </p>
          </div>
          <p v-else class="mt-8 text-sm text-muted">按空格显示答案</p>
          <p v-if="!ttsSupported" class="mt-4 text-xs text-warn">当前浏览器不支持语音合成，无法自动发音</p>
        </template>

        <!-- 选择 -->
        <template v-else-if="mode === 'choice'">
          <p class="text-4xl font-semibold tracking-tight break-words sm:text-5xl">{{ current.word }}</p>
          <div class="mt-3 flex items-center justify-center gap-1 text-muted">
            <span v-if="current.phonetic" class="font-mono text-base">{{ current.phonetic }}</span>
            <button class="icon-btn" title="发音 (S)" @click="speakCurrent"><Volume2 :size="18" /></button>
          </div>
          <div class="mt-8 grid gap-2.5 text-left">
            <button
              v-for="(opt, i) in choiceOptions"
              :key="opt + i"
              class="choice-btn"
              :class="choiceClass(opt)"
              :disabled="!!answered"
              @click="chooseOption(opt)"
            >
              <span class="kbd hidden shrink-0 sm:inline-flex">{{ i + 1 }}</span>
              <span class="min-w-0 flex-1">{{ opt }}</span>
              <Check v-if="answered && opt === correctOption" :size="18" class="shrink-0 text-good" />
              <X v-else-if="answered && opt === selected" :size="18" class="shrink-0 text-bad" />
            </button>
          </div>
          <p v-if="answered" class="mt-5 text-sm font-medium" :class="answered === 'correct' ? 'text-good' : 'text-bad'">
            {{ answered === 'correct' ? '回答正确' : '回答错误，正确答案已标出' }}
          </p>
        </template>

        <!-- 拼写 -->
        <template v-else-if="mode === 'spelling'">
          <p class="text-sm tracking-wide text-muted">根据释义拼写单词</p>
          <p class="mt-3 text-3xl font-semibold sm:text-4xl">{{ meaningText(current) }}</p>
          <p class="mt-3 text-sm text-muted">共 {{ current.word.length }} 个字母 · 按 S 可听发音</p>
          <form class="mx-auto mt-8 flex max-w-md flex-col gap-2.5 sm:flex-row" @submit.prevent="onSpellingSubmit">
            <input
              ref="spellInput"
              v-model="typed"
              type="text"
              class="field text-center text-lg tracking-wide sm:text-left"
              :class="
                answered === 'correct'
                  ? 'border-good ring-2 ring-good/20'
                  : answered === 'wrong'
                    ? 'border-bad ring-2 ring-bad/20'
                    : ''
              "
              :disabled="!!answered"
              placeholder="输入英文单词…"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              enterkeyhint="done"
            />
            <button v-if="!answered" type="submit" class="btn btn-primary shrink-0 px-6 sm:py-2.5">检查</button>
          </form>
          <div v-if="answered" class="mt-6">
            <p
              v-if="answered === 'correct'"
              class="inline-flex items-center gap-1.5 font-medium text-good"
            >
              <CheckCircle2 :size="18" /> 拼写正确
            </p>
            <template v-else>
              <p class="inline-flex items-center gap-1.5 font-medium text-bad">
                <XCircle :size="18" /> 拼写错误
              </p>
              <p class="mt-2 text-lg">
                正确答案：<span class="font-semibold">{{ current.word }}</span>
              </p>
            </template>
            <p v-if="current.example" class="mt-3 text-sm leading-relaxed text-muted italic">
              {{ current.example }}
            </p>
          </div>
        </template>
      </div>
    </main>

    <!-- 底部操作栏 -->
    <footer v-if="!finished && current" class="shrink-0 border-t border-line bg-bg/90 backdrop-blur">
      <div class="mx-auto max-w-3xl px-4 py-3.5 sm:px-6 sm:py-4">
        <div v-if="!isAuto && !revealed" class="flex justify-center">
          <button class="btn btn-primary px-8 py-3 text-base" @click="reveal">
            显示答案 <kbd class="kbd">空格</kbd>
          </button>
        </div>
        <div v-else-if="!isAuto && revealed" class="grid grid-cols-3 gap-2.5">
          <button class="grade-btn grade-again" @click="grade('again')">
            <span class="font-semibold">忘记</span><kbd class="kbd hidden sm:inline-flex">1</kbd>
          </button>
          <button class="grade-btn grade-hard" @click="grade('hard')">
            <span class="font-semibold">模糊</span><kbd class="kbd hidden sm:inline-flex">2</kbd>
          </button>
          <button class="grade-btn grade-good" @click="grade('good')">
            <span class="font-semibold">认识</span><kbd class="kbd hidden sm:inline-flex">3</kbd>
          </button>
        </div>
        <div v-else-if="isAuto && answered" class="flex justify-center">
          <button class="btn btn-primary px-8 py-3 text-base" @click="continueNext">
            继续 <kbd class="kbd">空格</kbd>
          </button>
        </div>
        <p v-else class="py-2.5 text-center text-sm text-muted">
          {{ mode === 'choice' ? '点击选项或按数字键 1–4 作答' : '输入拼写后按 Enter 检查' }}
        </p>

        <p class="mt-3 hidden text-center text-xs text-muted sm:block">
          <template v-if="isAuto">空格 继续 · S 发音 · Esc 退出</template>
          <template v-else>空格 显示答案 · 1 忘记 · 2 模糊 · 3 认识 · S 发音 · Esc 退出</template>
        </p>
      </div>
    </footer>
  </div>
</template>
