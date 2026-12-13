/**
 * Where the user's Anthropic API key is kept. By default it lasts until the tab is
 * closed; the user can choose to keep it on this device. It is never sent anywhere
 * except to Anthropic.
 */
const NAME = 'vectorflow.anthropicKey'

interface Store {
  getItem(name: string): string | null
  setItem(name: string, value: string): void
  removeItem(name: string): void
}

const tab = (): Store | null => (typeof sessionStorage === 'undefined' ? null : sessionStorage)
const device = (): Store | null => (typeof localStorage === 'undefined' ? null : localStorage)

export function loadKey(): { key: string; remembered: boolean } | null {
  try {
    const kept = device()?.getItem(NAME)
    if (kept) return { key: kept, remembered: true }
    const session = tab()?.getItem(NAME)
    return session ? { key: session, remembered: false } : null
  } catch {
    // Storage can be blocked outright; the key then lives only in memory.
    return null
  }
}

export function saveKey(key: string, remember: boolean): void {
  try {
    device()?.removeItem(NAME)
    tab()?.removeItem(NAME)
    ;(remember ? device() : tab())?.setItem(NAME, key)
  } catch {
    // Nothing to do: the caller still holds the key for this session.
  }
}

export function forgetKey(): void {
  try {
    device()?.removeItem(NAME)
    tab()?.removeItem(NAME)
  } catch {
    // Nothing stored, nothing to remove.
  }
}

/** Anthropic keys start with "sk-ant-". This catches a pasted wrong value, nothing more. */
export function looksLikeKey(value: string): boolean {
  return /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(value.trim())
}
