<script setup lang="ts">
import { CircleAlert, Download, Loader2, Sparkles } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { useUiStore } from '../stores/ui'
import { useVocabStore } from '../stores/vocab'
import {
  getPreferredDictId,
  loadDictList,
  loadDictOutline,
  loadDictUnit,
  markSpaceOnboarded,
  setPreferredDictId,
  toNewWordInputs,
  type DictManifestEntry,
  type DictOutline,
  type DictUnit,
} from '../utils/dictLoader'
import Modal from './Modal.vue'

const emit = defineEmits<{ done: []; skip: [] }>()

const vocab = useVocabStore()
const ui = useUiStore()

function errText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message
  return typeof e === 'string' && e ? e : '未知错误'
}

const loadingManifest = ref(true)
const manifestError = ref('')
const dicts = ref<DictManifestEntry[]>([])

const skipSelected = ref(false)
const selectedId = ref('')
const loadingPack = ref(false)
const packError = ref('')
const packWarning = ref('')
const outline = ref<DictOutline | null>(null)
const initUnit = ref<DictUnit | null>(null)

const submitting = ref(false)
const submitError = ref('')

let packRequest = 0

const currentEntry = computed(() => dicts.value.find((d) => d.id === selectedId.value) ?? null)

const confirmLabel = computed(() => {
  if (skipSelected.value) return '跳过，手动开始'
  if (!initUnit.value) return '导入并开始'
  return `导入 ${initUnit.value.name}（${initUnit.value.words.length} 词）并开始`
})

async function loadSelected(entry: DictManifestEntry, force = false) {
  const req = ++packRequest
  loadingPack.value = true
  packError.value = ''
  packWarning.value = ''
  outline.value = null
  initUnit.value = null
  try {
    // 只拉单元列表与默认初始化单元，不下载整套词库
    const out = await loadDictOutline(entry, force)
    const idx = Math.min(Math.max(0, Math.floor(entry.defaultInitUnitIndex) || 0), out.units.length - 1)
    const target = out.units[idx]
    if (!target) throw new Error(`词库「${entry.name}」没有可用的单元`)
    const res = await loadDictUnit(entry, target.name, force)
    if (req !== packRequest) return
    outline.value = { ...out, bookTitle: res.bookTitle }
    initUnit.value = res.unit
    packWarning.value = out.warning || res.warning
  } catch (e) {
    if (req === packRequest) packError.value = errText(e)
  } finally {
    if (req === packRequest) loadingPack.value = false
  }
}

function selectDict(id: string) {
  const entry = dicts.value.find((d) => d.id === id)
  if (!entry) return
  skipSelected.value = false
  selectedId.value = id
  void loadSelected(entry)
}

function retryPack() {
  const entry = currentEntry.value
  if (entry) void loadSelected(entry, true)
}

async function init() {
  loadingManifest.value = true
  manifestError.value = ''
  try {
    const res = await loadDictList()
    dicts.value = res.dicts
    const pref = getPreferredDictId()
    const initial =
      res.dicts.find((d) => d.id === pref) ?? res.dicts.find((d) => d.id === 'english2') ?? res.dicts[0]
    selectedId.value = initial.id
    await loadSelected(initial)
  } catch (e) {
    manifestError.value = errText(e)
  } finally {
    loadingManifest.value = false
  }
}

function skip() {
  if (submitting.value) return
  markSpaceOnboarded(vocab.spaceId)
  emit('skip')
}

function chooseSkip() {
  skipSelected.value = true
}

async function confirm() {
  if (submitting.value) return
  if (skipSelected.value) {
    skip()
    return
  }
  const entry = currentEntry.value
  const out = outline.value
  const unit = initUnit.value
  if (!entry || !out || !unit) return
  submitting.value = true
  submitError.value = ''
  try {
    setPreferredDictId(entry.id)
    const title = out.bookTitle || entry.name
    // 复用同名词本：导入中途失败重试时不会重复建出两个同名词本
    const book = vocab.books.find((b) => b.name === title) ?? (await vocab.createBook(title))
    const fresh = await vocab.addWords(book.id, toNewWordInputs(unit.words))
    markSpaceOnboarded(vocab.spaceId)
    ui.notify(`已导入「${title}」${unit.name}，共 ${fresh.length} 个单词`)
    await ui.openBook(book.id)
    emit('done')
  } catch (e) {
    submitError.value = `导入失败：${errText(e)}`
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  void init()
})
</script>

<template>
  <Modal title="选择初始词库" wide @close="skip">
    <p class="text-sm leading-relaxed text-muted">
      当前同步空间还没有词本。选一个词库作为起点，只会先导入它的默认单元（通常为 Unit 1），之后可在「内置词库」里按需继续导入其他单元。
    </p>

    <div v-if="loadingManifest" class="flex items-center justify-center gap-2 py-10 text-sm text-muted">
      <Loader2 :size="16" class="animate-spin" /> 正在加载词库列表…
    </div>

    <div
      v-else-if="manifestError"
      class="mt-4 flex items-start gap-3 rounded-2xl border border-bad/25 bg-bad-soft px-4 py-3 text-sm text-bad"
    >
      <CircleAlert :size="18" class="mt-0.5 shrink-0" />
      <div class="min-w-0 flex-1">
        <p class="font-medium break-all">{{ manifestError }}</p>
        <p class="mt-1 text-xs opacity-80">可以先跳过，稍后在词本里手动创建或粘贴导入。</p>
      </div>
    </div>

    <template v-else>
      <div class="mt-4 space-y-2">
        <button
          v-for="d in dicts"
          :key="d.id"
          class="flex w-full cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-all"
          :class="
            !skipSelected && selectedId === d.id
              ? 'border-accent bg-accent-soft'
              : 'border-line bg-bg hover:border-accent/50'
          "
          @click="selectDict(d.id)"
        >
          <span
            class="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border"
            :class="!skipSelected && selectedId === d.id ? 'border-accent' : 'border-line'"
          >
            <span v-if="!skipSelected && selectedId === d.id" class="size-2 rounded-full bg-accent" />
          </span>
          <span class="min-w-0 flex-1">
            <span class="flex flex-wrap items-center gap-1.5">
              <span class="text-sm font-semibold">{{ d.name }}</span>
              <span v-if="d.tag" class="chip">{{ d.tag }}</span>
              <span v-if="d.id === 'english2'" class="chip chip-accent">默认</span>
            </span>
            <span class="mt-1 block text-xs leading-relaxed text-muted">{{ d.description }}</span>
          </span>
        </button>

        <button
          class="flex w-full cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-all"
          :class="skipSelected ? 'border-accent bg-accent-soft' : 'border-line bg-bg hover:border-accent/50'"
          @click="chooseSkip"
        >
          <span
            class="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border"
            :class="skipSelected ? 'border-accent' : 'border-line'"
          >
            <span v-if="skipSelected" class="size-2 rounded-full bg-accent" />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-semibold">跳过 / 手动导入</span>
            <span class="mt-1 block text-xs leading-relaxed text-muted">
              不写入任何内置词库，稍后自行新建词本、粘贴导入或从「内置词库」选择
            </span>
          </span>
        </button>
      </div>

      <!-- 所选词库预览 -->
      <div v-if="!skipSelected" class="mt-4 rounded-xl border border-line bg-bg px-4 py-3 text-sm">
        <div v-if="loadingPack" class="flex items-center gap-2 text-muted">
          <Loader2 :size="15" class="animate-spin" /> 正在加载词库「{{ currentEntry?.name }}」…
        </div>
        <div v-else-if="packError" class="flex items-start gap-2 text-bad">
          <CircleAlert :size="16" class="mt-0.5 shrink-0" />
          <div class="min-w-0 flex-1">
            <p class="text-xs break-all">{{ packError }}</p>
            <p class="mt-1 text-xs text-muted">可重试，或改选其他词库 / 跳过。</p>
          </div>
          <button class="btn btn-soft shrink-0 px-2.5 py-1 text-xs" @click="retryPack">重试</button>
        </div>
        <template v-else-if="outline && initUnit">
          <p class="flex items-center gap-1.5 font-medium">
            <Sparkles :size="15" class="shrink-0 text-accent" />
            {{ outline.bookTitle }}
          </p>
          <p class="mt-1.5 text-xs leading-relaxed text-muted">
            将写入词本「{{ outline.bookTitle }}」的
            <span class="font-medium text-ink">{{ initUnit.name }}</span>
            （{{ initUnit.words.length }} 词）：
            {{ initUnit.words.slice(0, 4).map((w) => w.word).join(' · ') }}{{ initUnit.words.length > 4 ? ' …' : '' }}
          </p>
          <p class="mt-1 text-xs text-muted">其余 {{ outline.units.length - 1 }} 个单元可在词本内「内置词库」按需导入。</p>
          <p v-if="packWarning" class="mt-2 flex items-start gap-1.5 text-xs leading-relaxed break-all text-warn">
            <CircleAlert :size="14" class="mt-0.5 shrink-0" />
            <span>{{ packWarning }}</span>
          </p>
        </template>
      </div>

      <p v-if="submitError" class="mt-3 text-sm break-all text-bad">{{ submitError }}</p>

      <div class="mt-5 flex flex-wrap items-center justify-end gap-2">
        <button class="btn btn-ghost" :disabled="submitting" @click="skip">跳过</button>
        <button
          class="btn btn-primary px-5"
          :disabled="submitting || loadingManifest || (!skipSelected && (!outline || !initUnit))"
          @click="confirm"
        >
          <Loader2 v-if="submitting" :size="15" class="animate-spin" />
          <Download v-else-if="!skipSelected" :size="15" />
          {{ submitting ? '正在导入…' : confirmLabel }}
        </button>
      </div>
    </template>

    <div v-if="loadingManifest === false && manifestError" class="mt-5 flex justify-end">
      <button class="btn btn-soft px-5" @click="skip">跳过，手动开始</button>
    </div>
  </Modal>
</template>
