<script setup lang="ts">
import {
  CalendarClock,
  Check,
  CirclePlus,
  Headphones,
  Keyboard,
  Layers,
  ListChecks,
  Play,
  Sparkles,
} from 'lucide-vue-next'
import { computed, ref } from 'vue'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'
import { useVocabStore } from '../stores/vocab'
import type { StudyConfig, StudyMode, StudyScope } from '../types'
import Modal from './Modal.vue'

const emit = defineEmits<{ close: []; start: [config: StudyConfig] }>()
const vocab = useVocabStore()
const settings = useSettingsStore()
const ui = useUiStore()

const mode = ref<StudyMode>(ui.lastMode)
const scope = ref<StudyScope>('smart')

type IconType = typeof Layers

const modeOptions: { value: StudyMode; label: string; desc: string; icon: IconType }[] = [
  { value: 'flashcard', label: '认词', desc: '看单词回想释义，自评掌握程度', icon: Layers },
  { value: 'choice', label: '选择', desc: '四选一，快速辨析词义', icon: ListChecks },
  { value: 'spelling', label: '拼写', desc: '看释义拼写单词，检验记忆', icon: Keyboard },
  { value: 'listening', label: '听音', desc: '听发音回想单词与释义', icon: Headphones },
]

const counts = computed(() => {
  const now = Date.now()
  const all = vocab.words
  const due = all.filter((w) => w.status !== 'new' && w.nextReviewAt <= now).length
  const fresh = all.filter((w) => w.status === 'new').length
  const quota = Math.max(0, settings.dailyNewLimit - vocab.todayLog.newLearned)
  return { due, fresh, all: all.length, quota, smart: due + Math.min(fresh, quota) }
})

const scopeOptions = computed<{ value: StudyScope; label: string; desc: string; count: number; icon: IconType }[]>(() => [
  {
    value: 'smart',
    label: '智能复习',
    desc: `到期复习 + 新词（今日还可学 ${counts.value.quota} 个新词）`,
    count: counts.value.smart,
    icon: Sparkles,
  },
  { value: 'due', label: '仅复习到期', desc: '只复习已到期的学习中 / 已掌握单词', count: counts.value.due, icon: CalendarClock },
  { value: 'new', label: '仅学新词', desc: '只学习尚未接触过的新词', count: counts.value.fresh, icon: CirclePlus },
  { value: 'all', label: '全部过一遍', desc: '词本内所有单词，不分状态', count: counts.value.all, icon: Layers },
])

const selectedCount = computed(() => scopeOptions.value.find((o) => o.value === scope.value)?.count ?? 0)

function start() {
  if (!selectedCount.value) return
  emit('start', { mode: mode.value, scope: scope.value })
}
</script>

<template>
  <Modal title="开始学习" wide @close="emit('close')">
    <section>
      <p class="text-sm font-medium">学习模式</p>
      <div class="mt-2.5 grid grid-cols-2 gap-2.5">
        <button
          v-for="m in modeOptions"
          :key="m.value"
          class="flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-all"
          :class="mode === m.value ? 'border-accent bg-accent-soft' : 'border-line bg-bg hover:border-accent/50'"
          @click="mode = m.value"
        >
          <component
            :is="m.icon"
            :size="20"
            class="mt-0.5 shrink-0"
            :class="mode === m.value ? 'text-accent' : 'text-muted'"
          />
          <span class="min-w-0">
            <span class="block text-sm font-semibold">{{ m.label }}</span>
            <span class="mt-0.5 block text-xs leading-snug text-muted">{{ m.desc }}</span>
          </span>
        </button>
      </div>
    </section>

    <section class="mt-5">
      <p class="text-sm font-medium">学习范围</p>
      <div class="mt-2.5 space-y-2">
        <button
          v-for="s in scopeOptions"
          :key="s.value"
          class="flex w-full cursor-pointer items-center gap-3 rounded-xl border p-3 text-left transition-all"
          :class="scope === s.value ? 'border-accent bg-accent-soft' : 'border-line bg-bg hover:border-accent/50'"
          @click="scope = s.value"
        >
          <component
            :is="s.icon"
            :size="18"
            class="shrink-0"
            :class="scope === s.value ? 'text-accent' : 'text-muted'"
          />
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-semibold">{{ s.label }}</span>
            <span class="block text-xs text-muted">{{ s.desc }}</span>
          </span>
          <span class="shrink-0 text-sm font-semibold tabular-nums">{{ s.count }} 词</span>
          <span
            class="flex size-5 shrink-0 items-center justify-center rounded-full border"
            :class="scope === s.value ? 'border-accent bg-accent text-on-accent' : 'border-line'"
          >
            <Check v-if="scope === s.value" :size="12" :stroke-width="3" />
          </span>
        </button>
      </div>
    </section>

    <div class="mt-6 flex items-center justify-between gap-3">
      <p class="text-xs text-muted">
        {{ selectedCount ? `共 ${selectedCount} 个单词` : '当前范围内没有可学习的单词' }}
      </p>
      <button class="btn btn-primary px-6 py-2.5 text-base" :disabled="!selectedCount" @click="start">
        <Play :size="16" fill="currentColor" /> 开始学习
      </button>
    </div>
  </Modal>
</template>
