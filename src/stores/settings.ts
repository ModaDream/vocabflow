import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import type { Accent, Settings } from '../types'

const KEY = 'vf-settings'

function load(): Settings {
  const prefersDark =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
  const defaults: Settings = {
    theme: prefersDark ? 'dark' : 'light',
    accent: 'en-US',
    autoSpeak: true,
    dailyNewLimit: 20,
  }
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return defaults
    return { ...defaults, ...(JSON.parse(raw) as Partial<Settings>) }
  } catch {
    return defaults
  }
}

export const useSettingsStore = defineStore('settings', () => {
  const initial = load()
  const theme = ref<'light' | 'dark'>(initial.theme)
  const accent = ref<Accent>(initial.accent)
  const autoSpeak = ref(initial.autoSpeak)
  const dailyNewLimit = ref(initial.dailyNewLimit)

  function applyTheme() {
    document.documentElement.classList.toggle('dark', theme.value === 'dark')
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme.value === 'dark' ? '#121417' : '#f5f4ef')
  }

  function toggleTheme() {
    theme.value = theme.value === 'dark' ? 'light' : 'dark'
  }

  function save() {
    const data: Settings = {
      theme: theme.value,
      accent: accent.value,
      autoSpeak: autoSpeak.value,
      dailyNewLimit: dailyNewLimit.value,
    }
    localStorage.setItem(KEY, JSON.stringify(data))
  }

  watch(theme, applyTheme, { immediate: true })
  watch([theme, accent, autoSpeak, dailyNewLimit], save)

  return { theme, accent, autoSpeak, dailyNewLimit, toggleTheme }
})
