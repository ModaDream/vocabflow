export interface WordBook {
  id: string
  name: string
  createdAt: number
  wordCount: number
}

export type WordStatus = 'new' | 'learning' | 'mastered'

export interface WordItem {
  id: string
  bookId: string
  word: string
  phonetic?: string
  meaning: string
  example?: string
  exampleTrans?: string
  // 记忆算法状态 (SM-2 简化版)
  status: WordStatus
  repetition: number
  interval: number
  nextReviewAt: number
  wrongCount: number
}

export type Grade = 'again' | 'hard' | 'good'

export type StudyMode = 'flashcard' | 'choice' | 'spelling' | 'listening'

export type StudyScope = 'smart' | 'due' | 'new' | 'all'

export interface StudyConfig {
  mode: StudyMode
  scope: StudyScope
}

export type Accent = 'en-US' | 'en-GB'

export interface Settings {
  theme: 'light' | 'dark'
  accent: Accent
  autoSpeak: boolean
  dailyNewLimit: number
}

export interface DayLog {
  reviewed: number
  correct: number
  newLearned: number
}

export interface BookStats {
  total: number
  new: number
  learning: number
  mastered: number
  due: number
}

export interface NewWordInput {
  word: string
  meaning: string
  phonetic?: string
  example?: string
  exampleTrans?: string
}
