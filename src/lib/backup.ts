import { dayKey, uid } from './utils'
import type { DayLog, WordBook, WordItem, WordStatus } from '../types'

export interface BackupFile {
  app: 'vocabflow'
  version: 1
  exportedAt: string
  spaceId: string
  books: WordBook[]
  /** 按 bookId 分组的单词 */
  words: Record<string, WordItem[]>
  logs: Record<string, DayLog>
}

export function createBackup(
  spaceId: string,
  books: WordBook[],
  wordsByBook: Record<string, WordItem[]>,
  logs: Record<string, DayLog>,
): BackupFile {
  return {
    app: 'vocabflow',
    version: 1,
    exportedAt: new Date().toISOString(),
    spaceId,
    books: books.map((b) => ({ ...b })),
    words: wordsByBook,
    logs: { ...logs },
  }
}

export function downloadBackup(data: BackupFile) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `vocabflow-backup-${dayKey()}.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function normalizeWord(raw: unknown, bookId: string): WordItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const word = str(r.word).trim()
  if (!word) return null
  const status: WordStatus = r.status === 'learning' || r.status === 'mastered' ? r.status : 'new'
  return {
    id: str(r.id) || uid(),
    bookId,
    word,
    phonetic: str(r.phonetic) || undefined,
    meaning: str(r.meaning),
    example: str(r.example) || undefined,
    exampleTrans: str(r.exampleTrans) || undefined,
    status,
    repetition: num(r.repetition, 0),
    interval: num(r.interval, 0),
    nextReviewAt: num(r.nextReviewAt, Date.now()),
    wrongCount: num(r.wrongCount, 0),
  }
}

/** 解析并校验备份文件，兼容 words 为按 bookId 分组对象或扁平数组两种形态 */
export function parseBackup(text: string): BackupFile {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('JSON 解析失败，请确认文件内容完整')
  }
  if (!data || typeof data !== 'object') throw new Error('备份文件格式不正确')
  const d = data as Record<string, unknown>
  if (d.app !== 'vocabflow' || !Array.isArray(d.books)) {
    throw new Error('不是 VocabFlow 导出的备份文件')
  }

  const books: WordBook[] = []
  for (const raw of d.books) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const name = str(r.name).trim()
    if (!name) continue
    books.push({
      id: str(r.id) || uid(),
      name,
      createdAt: num(r.createdAt, Date.now()),
      wordCount: 0,
    })
  }

  const words: Record<string, WordItem[]> = {}
  if (Array.isArray(d.words)) {
    for (const raw of d.words) {
      if (!raw || typeof raw !== 'object') continue
      const bookId = str((raw as Record<string, unknown>).bookId)
      if (!bookId) continue
      const w = normalizeWord(raw, bookId)
      if (w) (words[bookId] ??= []).push(w)
    }
  } else if (d.words && typeof d.words === 'object') {
    for (const [bookId, list] of Object.entries(d.words as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue
      const out: WordItem[] = []
      for (const raw of list) {
        const w = normalizeWord(raw, bookId)
        if (w) out.push(w)
      }
      if (out.length) words[bookId] = out
    }
  }

  const logs: Record<string, DayLog> = {}
  if (d.logs && typeof d.logs === 'object') {
    for (const [key, raw] of Object.entries(d.logs as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object') continue
      const r = raw as Record<string, unknown>
      logs[key] = {
        reviewed: num(r.reviewed, 0),
        correct: num(r.correct, 0),
        newLearned: num(r.newLearned, 0),
      }
    }
  }

  if (!books.length && !Object.keys(words).length) throw new Error('备份文件中没有词本或单词')
  return {
    app: 'vocabflow',
    version: 1,
    exportedAt: str(d.exportedAt) || new Date().toISOString(),
    spaceId: str(d.spaceId),
    books,
    words,
    logs,
  }
}
