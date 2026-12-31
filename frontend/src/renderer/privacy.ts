import { create } from 'zustand'

export const PRIVACY_KEY = 'vm-privacy-mode'
export const HIDDEN_PATH = '•••••• 路径已隐藏'
export function readPrivacyMode(): boolean {
  try { return localStorage.getItem(PRIVACY_KEY) === 'true' } catch { return false }
}

export const usePrivacy = create<{ enabled: boolean; setEnabled: (enabled: boolean) => void }>(set => ({
  enabled: readPrivacyMode(),
  setEnabled: enabled => {
    try { localStorage.setItem(PRIVACY_KEY, String(enabled)) } catch { /* Still protect this session. */ }
    set({ enabled })
  },
}))

// Entire arbitrary messages are masked: filenames in logs need not be absolute
// paths and cannot safely be detected by a path/extension regular expression.
export function privateText(value: string, enabled: boolean, placeholder = '内容已隐藏'): string {
  return enabled && value ? placeholder : value
}
