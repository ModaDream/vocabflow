import { defineStore } from 'pinia'
import { ref } from 'vue'
import { stopSpeaking } from '../lib/speech'
import type { StudyConfig, StudyMode } from '../types'
import { useVocabStore } from './vocab'

export type View = 'home' | 'book' | 'study'

const LAST_MODE_KEY = 'vf-last-mode'

function loadLastMode(): StudyMode {
  const saved = localStorage.getItem(LAST_MODE_KEY)
  return saved === 'choice' || saved === 'spelling' || saved === 'listening' ? saved : 'flashcard'
}

export const useUiStore = defineStore('ui', () => {
  const view = ref<View>('home')
  const studyConfig = ref<StudyConfig | null>(null)
  const autoSetup = ref(false)
  const lastMode = ref<StudyMode>(loadLastMode())
  const toast = ref<{ id: number; message: string } | null>(null)
  let toastTimer: number | undefined

  function notify(message: string, ms = 2200) {
    toast.value = { id: Date.now(), message }
    window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
      toast.value = null
    }, ms)
  }

  async function openBook(bookId: string, opts?: { setup?: boolean }) {
    const vocab = useVocabStore()
    await vocab.openBook(bookId)
    autoSetup.value = !!opts?.setup
    view.value = 'book'
  }

  async function goHome() {
    const vocab = useVocabStore()
    stopSpeaking()
    view.value = 'home'
    studyConfig.value = null
    await vocab.closeBook()
    await vocab.refreshAllStats()
  }

  function startStudy(config: StudyConfig) {
    lastMode.value = config.mode
    localStorage.setItem(LAST_MODE_KEY, config.mode)
    studyConfig.value = config
    view.value = 'study'
  }

  function exitStudy() {
    stopSpeaking()
    studyConfig.value = null
    view.value = 'book'
  }

  return { view, studyConfig, autoSetup, lastMode, toast, notify, openBook, goHome, startStudy, exitStudy }
})
