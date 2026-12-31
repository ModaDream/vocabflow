<script setup lang="ts">
import { ClipboardPaste, Library, Loader2 } from 'lucide-vue-next'
import { computed, reactive, ref } from 'vue'
import { enrichWords } from '../lib/enrich'
import { useUiStore } from '../stores/ui'
import { useVocabStore } from '../stores/vocab'
import type { NewWordInput } from '../types'
import DictPlaza from './DictPlaza.vue'
import Modal from './Modal.vue'

const props = withDefaults(defineProps<{ initialTab?: 'paste' | 'dict' }>(), { initialTab: 'paste' })
const emit = defineEmits<{ close: [] }>()
const vocab = useVocabStore()
const ui = useUiStore()

const tab = ref<'paste' | 'dict'>(props.initialTab)
const text = ref('')
const enrich = ref(true)
const phase = ref<'edit' | 'importing'>('edit')
const progress = reactive({ done: 0, total: 0 })
let cancelled = false

/** 每行：单词 | 中文释义 | 英文例句（后两列可选），分隔符支持 | ｜ Tab；# 开头为注释 */
function parseImport(raw: string): NewWordInput[] {
  const seen = new Set<string>()
  const out: NewWordInput[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const parts = trimmed.split(/\s*[|｜\t]\s*/)
    const word = parts[0]?.trim()
    if (!word) continue
    const key = word.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const meaning = (parts[1] ?? '').trim()
    const example = (parts[2] ?? '').trim()
    out.push({ word, meaning, example: example || undefined })
  }
  return out
}

const parsed = computed(() => parseImport(text.value))
const existing = computed(() => new Set(vocab.words.map((w) => w.word.trim().toLowerCase())))
const freshItems = computed(() => parsed.value.filter((p) => !existing.value.has(p.word.toLowerCase())))
const dupCount = computed(() => parsed.value.length - freshItems.value.length)
const pct = computed(() => (progress.total ? Math.round((progress.done / progress.total) * 100) : 0))

async function startImport() {
  const bookId = vocab.activeBookId
  const items = freshItems.value
  if (!bookId || !items.length) return
  phase.value = 'importing'
  const fresh = await vocab.addWords(bookId, items)
  progress.total = fresh.length
  progress.done = 0
  if (enrich.value && fresh.length) {
    await enrichWords(
      fresh,
      (id, patch) => {
        vocab.updateWord(id, patch, false)
        vocab.schedulePersistWords()
      },
      (done) => {
        progress.done = done
      },
      () => cancelled,
    )
  }
  if (cancelled) return
  progress.done = progress.total
  await vocab.persistWords()
  ui.notify(`已导入 ${fresh.length} 个单词`)
  emit('close')
}

function skip() {
  if (cancelled) return
  cancelled = true
  void vocab.persistWords()
  ui.notify(`已导入 ${progress.total || freshItems.value.length} 个单词`)
  emit('close')
}
</script>

<template>
  <Modal title="导入单词" wide @close="emit('close')">
    <div v-if="phase === 'importing'" class="py-4">
      <div class="flex items-center gap-2 text-sm">
        <Loader2 v-if="progress.done < progress.total" :size="16" class="animate-spin text-accent" />
        <span>{{ progress.done >= progress.total ? '导入完成' : '正在导入并补全音标与例句…' }}</span>
      </div>
      <div class="mt-3 h-2 overflow-hidden rounded-full bg-surface-2">
        <div class="h-full rounded-full bg-accent transition-all duration-200" :style="{ width: pct + '%' }" />
      </div>
      <p class="mt-2 text-right text-xs text-muted tabular-nums">{{ progress.done }} / {{ progress.total }}</p>
      <div class="mt-5 flex justify-end">
        <button class="btn btn-soft" @click="skip">跳过补全并关闭</button>
      </div>
    </div>

    <template v-else>
      <div class="mb-4 flex gap-1 rounded-xl bg-surface-2 p-1">
        <button
          class="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors"
          :class="tab === 'paste' ? 'bg-surface font-medium text-ink shadow-sm' : 'text-muted hover:text-ink'"
          @click="tab = 'paste'"
        >
          <ClipboardPaste :size="15" /> 粘贴导入
        </button>
        <button
          class="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors"
          :class="tab === 'dict' ? 'bg-surface font-medium text-ink shadow-sm' : 'text-muted hover:text-ink'"
          @click="tab = 'dict'"
        >
          <Library :size="15" /> 内置词库
        </button>
      </div>

      <div v-if="tab === 'paste'">
        <textarea
          v-model="text"
          class="field h-56 resize-none font-mono text-[13px] leading-relaxed"
          spellcheck="false"
          placeholder="每行一个单词，例如：&#10;&#10;apple | 苹果&#10;abandon | 放弃；抛弃 | She decided to abandon the plan.&#10;serendipity&#10;&#10;以 # 开头的行会被忽略"
        />
        <p class="mt-2 text-xs leading-relaxed text-muted">
          格式：<code class="rounded bg-surface-2 px-1">单词 | 中文释义 | 英文例句（可选）</code>，分隔符支持
          <code class="rounded bg-surface-2 px-1">|</code>、<code class="rounded bg-surface-2 px-1">｜</code> 或 Tab。
          只填单词时，可联网自动补全音标与例句。
        </p>

        <label class="mt-4 flex cursor-pointer items-start gap-2.5">
          <input v-model="enrich" type="checkbox" class="mt-0.5 size-4 accent-[var(--color-accent)]" />
          <span class="text-sm">
            联网自动补全音标与例句
            <span class="block text-xs text-muted">使用 Free Dictionary API，导入过程中可随时跳过</span>
          </span>
        </label>

        <div class="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p class="text-xs text-muted">
            识别到 <span class="font-medium text-ink">{{ parsed.length }}</span> 个单词 · 新增
            <span class="font-medium text-ink">{{ freshItems.length }}</span> · 跳过重复
            <span class="font-medium text-ink">{{ dupCount }}</span>
          </p>
          <div class="flex justify-end gap-2">
            <button class="btn btn-ghost" @click="emit('close')">取消</button>
            <button class="btn btn-primary px-5" :disabled="!freshItems.length" @click="startImport">
              导入 {{ freshItems.length }} 个单词
            </button>
          </div>
        </div>
      </div>

      <DictPlaza v-else :target-book-id="vocab.activeBookId" />
    </template>
  </Modal>
</template>
