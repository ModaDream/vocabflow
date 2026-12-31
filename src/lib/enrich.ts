import { fetchDictionary } from './dictionary'
import type { WordItem } from '../types'

const CONCURRENCY = 4

/** 并发调用 Free Dictionary API，为缺少音标/例句的单词补全数据 */
export async function enrichWords(
  items: WordItem[],
  apply: (id: string, patch: Partial<WordItem>) => void,
  onProgress?: (done: number, total: number) => void,
  isCancelled?: () => boolean,
): Promise<void> {
  const total = items.length
  let next = 0
  let done = 0

  async function worker() {
    while (next < total) {
      if (isCancelled?.()) return
      const item = items[next++]
      const res = await fetchDictionary(item.word)
      if (res) {
        const patch: Partial<WordItem> = {}
        if (res.phonetic && !item.phonetic) patch.phonetic = res.phonetic
        if (res.example && !item.example) patch.example = res.example
        if (Object.keys(patch).length) apply(item.id, patch)
      }
      done++
      onProgress?.(done, total)
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, worker))
}
