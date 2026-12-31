import type { Accent } from '../types'

export const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window

let voices: SpeechSynthesisVoice[] = []
let pendingTimer: number | undefined

function refreshVoices() {
  if (!ttsSupported) return
  voices = window.speechSynthesis.getVoices()
}

if (ttsSupported) {
  refreshVoices()
  window.speechSynthesis.addEventListener('voiceschanged', refreshVoices)
}

function pickVoice(accent: Accent): SpeechSynthesisVoice | null {
  if (!voices.length) refreshVoices()
  const target = accent.toLowerCase()
  const exact = voices.find((v) => v.lang.replace('_', '-').toLowerCase() === target)
  if (exact) return exact
  const prefix = target.slice(0, 2)
  return voices.find((v) => v.lang.replace('_', '-').toLowerCase().startsWith(prefix)) ?? null
}

export function speak(text: string, accent: Accent = 'en-US', rate = 0.92) {
  if (!ttsSupported || !text.trim()) return
  const synth = window.speechSynthesis
  window.clearTimeout(pendingTimer)
  synth.cancel()

  const u = new SpeechSynthesisUtterance(text)
  u.lang = accent
  u.rate = rate
  const voice = pickVoice(accent)
  if (voice) u.voice = voice

  const run = () => synth.speak(u)
  // Chrome 在 cancel 后立即 speak 偶发静音，稍作延迟
  if (synth.speaking || synth.pending) pendingTimer = window.setTimeout(run, 60)
  else run()
}

export function stopSpeaking() {
  if (!ttsSupported) return
  window.clearTimeout(pendingTimer)
  window.speechSynthesis.cancel()
}
