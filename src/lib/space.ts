import { db } from './db'

export const SPACE_STORAGE_KEY = 'vocabflow_space_id'
export const SPACE_QUERY_KEY = 'space'
export const RECENT_SPACES_KEY = 'vocabflow_recent_spaces'
export const MY_SPACE_KEY = 'vocabflow_my_space'
export const SPACE_ACK_PREFIX = 'vocabflow_space_saved:'
export const MAX_RECENT_SPACES = 10

// 去掉易混淆的 0/1/l/o/i，便于口头或手抄传递
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'
const SPACE_LEN = 16
const SPACE_RE = /^[a-z0-9_-]{4,64}$/

export interface RecentSpace {
  id: string
  lastUsedAt: number
  note?: string
}

export function normalizeSpaceId(raw: string): string {
  return raw.trim().toLowerCase()
}

export function isValidSpaceId(id: string): boolean {
  return SPACE_RE.test(id)
}

export function generateSpaceId(): string {
  const bytes = new Uint8Array(SPACE_LEN)
  crypto.getRandomValues(bytes)
  let out = ''
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length]
  return out
}

function readUrlSpace(): string | null {
  const raw = new URLSearchParams(window.location.search).get(SPACE_QUERY_KEY)
  const id = raw ? normalizeSpaceId(raw) : ''
  return id && isValidSpaceId(id) ? id : null
}

function readStoredSpace(): string | null {
  try {
    const id = normalizeSpaceId(localStorage.getItem(SPACE_STORAGE_KEY) ?? '')
    return id && isValidSpaceId(id) ? id : null
  } catch {
    return null
  }
}

function parseRecentSpaces(raw: unknown): RecentSpace[] {
  if (!Array.isArray(raw)) return []
  const out: RecentSpace[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = typeof r.id === 'string' ? normalizeSpaceId(r.id) : ''
    if (!id || !isValidSpaceId(id) || seen.has(id)) continue
    seen.add(id)
    const lastUsedAt = typeof r.lastUsedAt === 'number' && Number.isFinite(r.lastUsedAt) ? r.lastUsedAt : 0
    const note = typeof r.note === 'string' ? r.note.trim().slice(0, 24) : ''
    out.push(note ? { id, lastUsedAt, note } : { id, lastUsedAt })
  }
  return out.sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, MAX_RECENT_SPACES)
}

function saveRecentSpaces(list: RecentSpace[]): RecentSpace[] {
  const trimmed = list.slice(0, MAX_RECENT_SPACES)
  try {
    localStorage.setItem(RECENT_SPACES_KEY, JSON.stringify(trimmed))
  } catch {
    // 隐私模式等场景下 localStorage 不可用，仅保留本次会话的内存结果
  }
  return trimmed
}

/** 本机最近使用过的空间（按最后使用时间倒序，最多 10 个） */
export function getRecentSpaces(): RecentSpace[] {
  try {
    const raw = localStorage.getItem(RECENT_SPACES_KEY)
    if (!raw) return []
    return parseRecentSpaces(JSON.parse(raw))
  } catch {
    return []
  }
}

/** 记录一次空间使用：更新最后使用时间并移到最前，超出上限时淘汰最旧的记录 */
export function recordRecentSpace(rawId: string): RecentSpace[] {
  const id = normalizeSpaceId(rawId)
  if (!id || !isValidSpaceId(id)) return getRecentSpaces()
  const list = getRecentSpaces()
  const existing = list.find((e) => e.id === id)
  const entry: RecentSpace = { id, lastUsedAt: Date.now() }
  if (existing?.note) entry.note = existing.note
  return saveRecentSpaces([entry, ...list.filter((e) => e.id !== id)])
}

/** 仅从本机最近列表移除记录，不影响云端数据 */
export function removeRecentSpace(id: string): RecentSpace[] {
  return saveRecentSpaces(getRecentSpaces().filter((e) => e.id !== id))
}

export function setRecentSpaceNote(id: string, note: string): RecentSpace[] {
  const clean = note.trim().slice(0, 24)
  return saveRecentSpaces(
    getRecentSpaces().map((e) => {
      if (e.id !== id) return e
      const next: RecentSpace = { id: e.id, lastUsedAt: e.lastUsedAt }
      if (clean) next.note = clean
      return next
    }),
  )
}

export function getMySpaceId(): string | null {
  try {
    const id = normalizeSpaceId(localStorage.getItem(MY_SPACE_KEY) ?? '')
    return id && isValidSpaceId(id) ? id : null
  } catch {
    return null
  }
}

export function setMySpaceId(rawId: string): void {
  const id = normalizeSpaceId(rawId)
  if (!id || !isValidSpaceId(id)) return
  try {
    localStorage.setItem(MY_SPACE_KEY, id)
  } catch {
    // 隐私模式下忽略
  }
}

export function isSpaceCodeAcknowledged(spaceId: string): boolean {
  try {
    return localStorage.getItem(SPACE_ACK_PREFIX + spaceId) === '1'
  } catch {
    return false
  }
}

export function acknowledgeSpaceCode(spaceId: string): void {
  try {
    localStorage.setItem(SPACE_ACK_PREFIX + spaceId, '1')
  } catch {
    // 隐私模式下忽略
  }
}

/** 去掉地址栏里的 ?space= 参数，避免截图泄露与刷新时重复按链接切换 */
export function clearSpaceQueryFromUrl() {
  try {
    const url = new URL(window.location.href)
    if (!url.searchParams.has(SPACE_QUERY_KEY)) return
    url.searchParams.delete(SPACE_QUERY_KEY)
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  } catch {
    // 忽略地址栏更新失败
  }
}

/** 把空间码写入 localStorage、记入最近列表，并清理地址栏里的 ?space= */
export function persistSpaceId(spaceId: string) {
  try {
    localStorage.setItem(SPACE_STORAGE_KEY, spaceId)
  } catch {
    // 隐私模式等场景下 localStorage 不可用，仅依赖 URL 传递
  }
  recordRecentSpace(spaceId)
  clearSpaceQueryFromUrl()
}

/** 解析当前空间码：URL ?space= > localStorage > 新生成 16 位随机码 */
export async function resolveSpaceId(): Promise<{ id: string; created: boolean }> {
  const fromUrl = readUrlSpace()
  const stored = readStoredSpace()
  if (fromUrl) {
    // 兼容旧版本：升级前本机已保存的空间视为「我的空间」；若从分享链接进入别的空间，先把旧空间记入最近列表
    if (stored && !getMySpaceId()) setMySpaceId(stored)
    if (stored && stored !== fromUrl) recordRecentSpace(stored)
    persistSpaceId(fromUrl)
    return { id: fromUrl, created: false }
  }
  if (stored) {
    if (!getMySpaceId()) setMySpaceId(stored)
    persistSpaceId(stored)
    return { id: stored, created: false }
  }
  const fresh = generateSpaceId()
  try {
    await db.migrateLegacy(fresh)
  } catch {
    // 旧数据迁移失败不影响新空间使用
  }
  setMySpaceId(fresh)
  persistSpaceId(fresh)
  return { id: fresh, created: true }
}

/** 生成可直接分享给其他设备的链接（保留当前路径，仅带 ?space=） */
export function buildShareUrl(spaceId: string): string {
  const url = new URL(window.location.href)
  url.searchParams.set(SPACE_QUERY_KEY, spaceId)
  url.hash = ''
  return url.toString()
}
