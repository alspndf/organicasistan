import { prisma } from './prisma'

/**
 * Asistanın hafızası, kişiliği ve ayarları `Memory` tablosunda tutulur (şema değişikliği gerekmez):
 *   type='fact'     key=<slug>            value={"t":metin,"c":kategori,"at":ISO}
 *   type='persona'  key=about|style|address
 *   type='setting'  key=proactivity|quiet_start|quiet_end|morning_time|evening_time|onboarded
 *   type='weekly'   key=<gün>             value=["aktivite", ...]
 *   type='schedule' key=<action>@<HH:MM>  value={"time","action","description"}
 */

export const PERSONA_KEYS = ['about', 'style', 'address'] as const
export const SETTING_KEYS = ['proactivity', 'quiet_start', 'quiet_end', 'morning_time', 'evening_time'] as const

export interface Fact { key: string; text: string; category: string; at: string }

export interface AssistantMemory {
  names: { assistantName: string; userName: string }
  persona: Record<string, string>
  settings: Record<string, string>
  facts: Fact[]
  weekly: Record<string, string[]>
  schedules: Array<{ time: string; action: string; description: string }>
}

function safeJson<T>(raw: string, fallback: T): T {
  try { return JSON.parse(raw) as T } catch { return fallback }
}

export async function loadAssistantMemory(userId: string): Promise<AssistantMemory> {
  const [rows, settings, user] = await Promise.all([
    prisma.memory.findMany({
      where: { userId, type: { in: ['fact', 'persona', 'setting', 'weekly', 'schedule'] } },
    }),
    prisma.userSettings.findUnique({ where: { userId }, select: { assistantName: true, userName: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { name: true } }),
  ])

  const out: AssistantMemory = {
    names: {
      assistantName: settings?.assistantName || 'Yeliz',
      userName: settings?.userName || user?.name || 'Kullanıcı',
    },
    persona: {}, settings: {}, facts: [], weekly: {}, schedules: [],
  }

  for (const r of rows) {
    if (r.type === 'persona') out.persona[r.key] = r.value
    else if (r.type === 'setting') out.settings[r.key] = r.value
    else if (r.type === 'fact') {
      const f = safeJson<{ t?: string; c?: string; at?: string }>(r.value, {})
      if (f.t) out.facts.push({ key: r.key, text: f.t, category: f.c || 'genel', at: f.at || r.updatedAt.toISOString() })
    } else if (r.type === 'weekly') out.weekly[r.key] = safeJson<string[]>(r.value, [])
    else if (r.type === 'schedule') {
      const s = safeJson<{ time?: string; action?: string; description?: string }>(r.value, {})
      if (s.time && s.action) out.schedules.push({ time: s.time, action: s.action, description: s.description || '' })
    }
  }
  out.facts.sort((a, b) => (a.at < b.at ? 1 : -1))   // en yeni başta
  return out
}

export function isValidTime(v: unknown): v is string {
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
}
