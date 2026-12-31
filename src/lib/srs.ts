import type { Grade, WordItem } from '../types'

const DAY = 86_400_000
const RELEARN_MS = 10 * 60_000
const MASTERED_INTERVAL = 15

export function newWord(
  bookId: string,
  input: { word: string; meaning: string; phonetic?: string; example?: string; exampleTrans?: string },
  id: string,
  now: number = Date.now(),
): WordItem {
  return {
    id,
    bookId,
    word: input.word,
    phonetic: input.phonetic || undefined,
    meaning: input.meaning,
    example: input.example || undefined,
    exampleTrans: input.exampleTrans || undefined,
    status: 'new',
    repetition: 0,
    interval: 0,
    nextReviewAt: now,
    wrongCount: 0,
  }
}

/**
 * SM-2 简化版：
 * - again(忘记)：重置连续次数，10 分钟后在本轮/下次重新出现，错误计数 +1
 * - hard(模糊)：间隔缓增（×1.2），不判定掌握
 * - good(认识)：间隔 1 → 3 → ×2.5 递增，间隔 ≥ 15 天视为已掌握
 */
export function schedule(w: WordItem, grade: Grade, now: number = Date.now()): WordItem {
  if (grade === 'again') {
    return {
      ...w,
      status: 'learning',
      repetition: 0,
      interval: 0,
      nextReviewAt: now + RELEARN_MS,
      wrongCount: w.wrongCount + 1,
    }
  }

  if (grade === 'hard') {
    const interval = w.repetition === 0 ? 1 : Math.max(1, Math.round(w.interval * 1.2))
    return {
      ...w,
      status: 'learning',
      repetition: w.repetition + 1,
      interval,
      nextReviewAt: now + interval * DAY,
    }
  }

  let interval: number
  if (w.repetition === 0) interval = 1
  else if (w.repetition === 1) interval = 3
  else interval = Math.max(w.interval + 1, Math.round(w.interval * 2.5))

  return {
    ...w,
    status: interval >= MASTERED_INTERVAL ? 'mastered' : 'learning',
    repetition: w.repetition + 1,
    interval,
    nextReviewAt: now + interval * DAY,
  }
}
