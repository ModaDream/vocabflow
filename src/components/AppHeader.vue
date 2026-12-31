<script setup lang="ts">
import { ArrowLeft, BookOpen, Cloud } from 'lucide-vue-next'
import { computed, ref } from 'vue'
import { useSyncStore } from '../stores/sync'
import SettingsMenu from './SettingsMenu.vue'
import SpaceModal from './SpaceModal.vue'
import ThemeToggle from './ThemeToggle.vue'

withDefaults(defineProps<{ back?: boolean }>(), { back: false })
const emit = defineEmits<{ back: [] }>()

const sync = useSyncStore()
const showSpace = ref(false)

const dotClass = computed(() => {
  if (!sync.cloudEnabled) return 'bg-warn'
  if (sync.status.lastError) return 'bg-bad'
  if (sync.status.syncing) return 'bg-accent animate-pulse'
  return 'bg-good'
})
</script>

<template>
  <header class="sticky top-0 z-30 border-b border-line bg-bg/85 backdrop-blur">
    <div class="mx-auto flex h-14 max-w-4xl items-center gap-2 px-4 sm:px-6">
      <button v-if="back" class="icon-btn -ml-1.5" title="返回词本列表" @click="emit('back')">
        <ArrowLeft :size="20" />
      </button>
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <template v-if="!back">
          <div class="flex size-8 shrink-0 items-center justify-center rounded-xl bg-accent text-on-accent">
            <BookOpen :size="17" />
          </div>
          <span class="text-lg font-semibold tracking-tight">VocabFlow</span>
        </template>
        <slot />
      </div>
      <button class="icon-btn relative" title="同步空间" @click="showSpace = true">
        <Cloud :size="18" />
        <span class="absolute right-1.5 bottom-1.5 size-2 rounded-full ring-2 ring-bg" :class="dotClass" />
      </button>
      <ThemeToggle />
      <SettingsMenu />
    </div>
    <SpaceModal v-if="showSpace" @close="showSpace = false" />
  </header>
</template>
