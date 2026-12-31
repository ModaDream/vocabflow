<script setup lang="ts">
import { Minus, Plus, Settings } from 'lucide-vue-next'
import { onMounted, onUnmounted, ref } from 'vue'
import { speak } from '../lib/speech'
import { useSettingsStore } from '../stores/settings'
import { useSyncStore } from '../stores/sync'
import type { Accent } from '../types'

const settings = useSettingsStore()
const sync = useSyncStore()
const open = ref(false)
const root = ref<HTMLElement | null>(null)

function onDocClick(e: MouseEvent) {
  if (open.value && root.value && !root.value.contains(e.target as Node)) open.value = false
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') open.value = false
}

onMounted(() => {
  document.addEventListener('click', onDocClick)
  window.addEventListener('keydown', onKey)
})
onUnmounted(() => {
  document.removeEventListener('click', onDocClick)
  window.removeEventListener('keydown', onKey)
})

function setAccent(a: Accent) {
  settings.accent = a
  speak('vocabulary', a)
}

function bump(delta: number) {
  settings.dailyNewLimit = Math.min(200, Math.max(5, settings.dailyNewLimit + delta))
}
</script>

<template>
  <div ref="root" class="relative">
    <button class="icon-btn" :class="open ? 'bg-surface-2 text-ink' : ''" title="设置" @click="open = !open">
      <Settings :size="18" />
    </button>
    <Transition name="fade">
      <div
        v-if="open"
        class="absolute top-11 right-0 z-40 w-72 rounded-2xl border border-line bg-surface p-4 shadow-xl"
      >
        <p class="text-xs font-semibold tracking-wider text-muted uppercase">设置</p>

        <div class="mt-3">
          <p class="text-sm font-medium">发音口音</p>
          <div class="mt-2 grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1">
            <button
              class="cursor-pointer rounded-lg px-2 py-1.5 text-sm transition-colors"
              :class="settings.accent === 'en-US' ? 'bg-surface font-medium text-ink shadow-sm' : 'text-muted hover:text-ink'"
              @click="setAccent('en-US')"
            >
              美式 en-US
            </button>
            <button
              class="cursor-pointer rounded-lg px-2 py-1.5 text-sm transition-colors"
              :class="settings.accent === 'en-GB' ? 'bg-surface font-medium text-ink shadow-sm' : 'text-muted hover:text-ink'"
              @click="setAccent('en-GB')"
            >
              英式 en-GB
            </button>
          </div>
        </div>

        <div class="mt-4 flex items-center justify-between gap-3">
          <div>
            <p class="text-sm font-medium">自动发音</p>
            <p class="text-xs text-muted">认词模式展示单词时自动朗读</p>
          </div>
          <button
            role="switch"
            :aria-checked="settings.autoSpeak"
            class="relative h-6 w-10 shrink-0 cursor-pointer rounded-full transition-colors"
            :class="settings.autoSpeak ? 'bg-accent' : 'bg-line'"
            @click="settings.autoSpeak = !settings.autoSpeak"
          >
            <span
              class="absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform"
              :class="settings.autoSpeak ? 'translate-x-4' : ''"
            />
          </button>
        </div>

        <div class="mt-4">
          <p class="text-sm font-medium">每日新词上限</p>
          <div class="mt-2 flex items-center gap-2">
            <button class="icon-btn border border-line" title="减少" @click="bump(-5)">
              <Minus :size="14" />
            </button>
            <span class="w-10 text-center text-lg font-semibold tabular-nums">{{ settings.dailyNewLimit }}</span>
            <button class="icon-btn border border-line" title="增加" @click="bump(5)">
              <Plus :size="14" />
            </button>
            <span class="ml-1 text-xs text-muted">个 / 天</span>
          </div>
        </div>

        <p class="mt-4 border-t border-line pt-3 text-xs leading-relaxed text-muted">
          <template v-if="sync.cloudEnabled">
            词库与学习记录已同步到云端同步空间，并在本机保留离线缓存。
          </template>
          <template v-else>
            未配置云端，词库与学习记录仅保存在本机浏览器的 IndexedDB 中。
          </template>
        </p>
      </div>
    </Transition>
  </div>
</template>
