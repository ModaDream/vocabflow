<script setup lang="ts">
import { Loader2 } from 'lucide-vue-next'
import { onMounted, ref, watch } from 'vue'
import DictOnboarding from './components/DictOnboarding.vue'
import SyncBanner from './components/SyncBanner.vue'
import BookView from './views/BookView.vue'
import HomeView from './views/HomeView.vue'
import StudyView from './views/StudyView.vue'
import { useSyncStore } from './stores/sync'
import { useUiStore } from './stores/ui'
import { useVocabStore } from './stores/vocab'
import { isSpaceOnboarded } from './utils/dictLoader'

const vocab = useVocabStore()
const ui = useUiStore()
const sync = useSyncStore()

const showOnboarding = ref(false)

/** 当前空间没有任何词本且未引导过时，弹出「选择初始词库」；云端读取失败时无法确认是否为空，暂不打扰 */
function maybeShowOnboarding() {
  if (!vocab.ready || !vocab.spaceId) return
  // 缓存优先渲染时 ready 会先于云端词本列表就绪，等首次云端拉取完成再判断是否为空空间
  if (vocab.loadVersion === 0) return
  if (vocab.books.length > 0) return
  if (isSpaceOnboarded(vocab.spaceId)) return
  if (sync.cloudEnabled && sync.status.lastError) return
  showOnboarding.value = true
}

watch(
  () => vocab.loadVersion,
  () => {
    if (!showOnboarding.value) maybeShowOnboarding()
  },
  { flush: 'post' },
)

onMounted(() => {
  sync.start()
  window.addEventListener('online', () => {
    void vocab.retrySync()
  })
  void vocab.init().then(() => maybeShowOnboarding())
})
</script>

<template>
  <div v-if="!vocab.ready" class="flex h-dvh items-center justify-center text-muted">
    <Loader2 class="animate-spin" :size="24" />
  </div>
  <template v-else>
    <SyncBanner v-if="ui.view !== 'study'" />
    <HomeView v-if="ui.view === 'home'" />
    <BookView v-else-if="ui.view === 'book'" />
    <StudyView v-else-if="ui.view === 'study' && ui.studyConfig" />
  </template>

  <DictOnboarding v-if="vocab.ready && showOnboarding" @done="showOnboarding = false" @skip="showOnboarding = false" />

  <Transition name="toast">
    <div
      v-if="ui.toast"
      :key="ui.toast.id"
      class="fixed bottom-6 left-1/2 z-[60] -translate-x-1/2 rounded-full bg-ink px-4 py-2 text-sm whitespace-nowrap text-bg shadow-lg"
    >
      {{ ui.toast.message }}
    </div>
  </Transition>
</template>
