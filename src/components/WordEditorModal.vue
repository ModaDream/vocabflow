<script setup lang="ts">
import { Loader2, Sparkles } from 'lucide-vue-next'
import { onMounted, reactive, ref } from 'vue'
import { fetchDictionary } from '../lib/dictionary'
import { useUiStore } from '../stores/ui'
import { useVocabStore } from '../stores/vocab'
import type { WordItem } from '../types'
import Modal from './Modal.vue'

const props = defineProps<{ word?: WordItem | null }>()
const emit = defineEmits<{ close: [] }>()

const vocab = useVocabStore()
const ui = useUiStore()
const isEdit = !!props.word

const form = reactive({
  word: props.word?.word ?? '',
  meaning: props.word?.meaning ?? '',
  phonetic: props.word?.phonetic ?? '',
  example: props.word?.example ?? '',
  exampleTrans: props.word?.exampleTrans ?? '',
})
const error = ref('')
const fetching = ref(false)
const fetchState = ref<'idle' | 'ok' | 'notfound'>('idle')
const wordInput = ref<HTMLInputElement | null>(null)

onMounted(() => wordInput.value?.focus())

async function autoFill(force = false) {
  const w = form.word.trim()
  if (!w || fetching.value) return
  fetching.value = true
  fetchState.value = 'idle'
  const res = await fetchDictionary(w)
  fetching.value = false
  if (res) {
    fetchState.value = 'ok'
    if (res.phonetic && (force || !form.phonetic)) form.phonetic = res.phonetic
    if (res.example && (force || !form.example)) form.example = res.example
  } else {
    fetchState.value = 'notfound'
  }
}

function onWordBlur() {
  if (form.word.trim() && !form.phonetic && !form.example) void autoFill()
}

function submit() {
  const text = form.word.trim()
  if (!text) {
    error.value = '请输入英文单词'
    return
  }
  const dup = vocab.words.some((w) => w.word.toLowerCase() === text.toLowerCase() && w.id !== props.word?.id)
  if (dup) {
    error.value = `「${text}」已在当前词本中`
    return
  }
  const patch = {
    word: text,
    meaning: form.meaning.trim(),
    phonetic: form.phonetic.trim() || undefined,
    example: form.example.trim() || undefined,
    exampleTrans: form.exampleTrans.trim() || undefined,
  }
  if (props.word) {
    vocab.updateWord(props.word.id, patch)
    ui.notify(`已更新「${text}」`)
  } else if (vocab.activeBookId) {
    void vocab.addWords(vocab.activeBookId, [patch]).then((fresh) => {
      if (fresh.length) ui.notify(`已添加「${text}」`)
    })
  }
  emit('close')
}
</script>

<template>
  <Modal :title="isEdit ? '编辑单词' : '添加单词'" @close="emit('close')">
    <form class="space-y-4" @submit.prevent="submit">
      <div>
        <label class="mb-1.5 block text-sm font-medium">英文单词 <span class="text-bad">*</span></label>
        <div class="flex gap-2">
          <input
            ref="wordInput"
            v-model="form.word"
            class="field"
            placeholder="如：serendipity"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            @blur="onWordBlur"
            @input="error = ''; fetchState = 'idle'"
          />
          <button
            type="button"
            class="btn btn-soft shrink-0"
            :disabled="fetching || !form.word.trim()"
            title="从 Free Dictionary API 获取音标和例句"
            @click="autoFill(true)"
          >
            <Loader2 v-if="fetching" :size="15" class="animate-spin" />
            <Sparkles v-else :size="15" />
            <span class="hidden sm:inline">自动补全</span>
          </button>
        </div>
        <p v-if="fetchState === 'ok'" class="mt-1.5 text-xs text-good">已从词典补全音标 / 例句</p>
        <p v-else-if="fetchState === 'notfound'" class="mt-1.5 text-xs text-muted">词典未收录该词，可手动填写</p>
      </div>

      <div>
        <label class="mb-1.5 block text-sm font-medium">中文释义</label>
        <input v-model="form.meaning" class="field" placeholder="如：意外发现珍奇事物的运气" />
      </div>

      <div>
        <label class="mb-1.5 block text-sm font-medium">音标 <span class="font-normal text-muted">（可选）</span></label>
        <input v-model="form.phonetic" class="field font-mono" placeholder="/ˌserənˈdɪpəti/" />
      </div>

      <div>
        <label class="mb-1.5 block text-sm font-medium">英文例句 <span class="font-normal text-muted">（可选）</span></label>
        <textarea v-model="form.example" class="field resize-none" rows="2" placeholder="自动补全或手动填写" />
      </div>

      <div>
        <label class="mb-1.5 block text-sm font-medium">例句翻译 <span class="font-normal text-muted">（可选）</span></label>
        <input v-model="form.exampleTrans" class="field" placeholder="例句的中文翻译" />
      </div>

      <p v-if="error" class="text-sm text-bad">{{ error }}</p>

      <div class="flex justify-end gap-2 pt-1">
        <button type="button" class="btn btn-ghost" @click="emit('close')">取消</button>
        <button type="submit" class="btn btn-primary px-6">{{ isEdit ? '保存修改' : '添加单词' }}</button>
      </div>
    </form>
  </Modal>
</template>
