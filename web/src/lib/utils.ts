import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// Tüm "bugün / şimdi" hesapları tek saat diliminde yapılır (sunucu UTC olsa bile).
// Eski sürüm toISOString() kullanıyordu: İstanbul'da 00:00–03:00 arası bir önceki günü veriyordu.
const APP_TZ = 'Europe/Istanbul'

export function today(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: APP_TZ })
}

export function nowHH(): string {
  return new Date().toLocaleTimeString('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false })
}

export function parseTime(raw: string | null | undefined): string | null {
  if (!raw) return null
  const m = String(raw).trim().match(/^(\d{1,2})[.:](\d{2})$/)
  if (!m) return null
  const h = parseInt(m[1]), min = parseInt(m[2])
  if (h > 23 || min > 59) return null
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}
