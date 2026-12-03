import { NextRequest, NextResponse } from 'next/server'
import { randomBytes } from 'crypto'
import { auth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { loadAssistantMemory, isValidTime } from '@/lib/assistant-memory'

const FACT_CATEGORIES = ['kişi', 'hedef', 'tercih', 'alışkanlık', 'proje', 'olay', 'diğer']
const PROACTIVITY = ['off', 'low', 'normal', 'high']

async function requireUser(): Promise<string | null> {
  const session = await auth()
  return (session?.user?.id as string | undefined) ?? null
}

const slug = (s: string) =>
  s.toLowerCase()
    .replace(/ı/g, 'i').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ö/g, 'o').replace(/ç/g, 'c')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'not'

async function setOrClear(userId: string, type: string, key: string, value: string | undefined) {
  const v = (value ?? '').trim()
  if (!v) {
    await prisma.memory.deleteMany({ where: { userId, type, key } })
    return
  }
  await prisma.memory.upsert({
    where: { userId_type_key: { userId, type, key } },
    create: { userId, type, key, value: v },
    update: { value: v },
  })
}

// GET — kişilik, ayarlar ve hafıza
export async function GET() {
  const userId = await requireUser()
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return NextResponse.json(await loadAssistantMemory(userId))
}

// PUT — { names?, persona?, settings? }
export async function PUT(req: NextRequest) {
  const userId = await requireUser()
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const errors: string[] = []

  // İsimler (UserSettings)
  if (body.names) {
    const data: { assistantName?: string; userName?: string } = {}
    if (typeof body.names.assistantName === 'string' && body.names.assistantName.trim()) data.assistantName = body.names.assistantName.trim().slice(0, 40)
    if (typeof body.names.userName === 'string' && body.names.userName.trim()) data.userName = body.names.userName.trim().slice(0, 40)
    if (Object.keys(data).length) {
      await prisma.userSettings.upsert({
        where: { userId },
        update: data,
        create: { userId, assistantName: data.assistantName || 'Yeliz', userName: data.userName || '' },
      })
    }
  }

  // Kişilik
  if (body.persona) {
    const p = body.persona as Record<string, unknown>
    if (typeof p.about === 'string') await setOrClear(userId, 'persona', 'about', p.about.slice(0, 2000))
    if (typeof p.style === 'string') await setOrClear(userId, 'persona', 'style', p.style.slice(0, 500))
    if (p.address !== undefined) {
      if (p.address === 'sen' || p.address === 'siz') await setOrClear(userId, 'persona', 'address', p.address)
      else errors.push('address: sen veya siz olmalı')
    }
  }

  // Proaktiflik / saatler
  if (body.settings) {
    const s = body.settings as Record<string, unknown>
    if (s.proactivity !== undefined) {
      if (typeof s.proactivity === 'string' && PROACTIVITY.includes(s.proactivity)) await setOrClear(userId, 'setting', 'proactivity', s.proactivity)
      else errors.push('proactivity geçersiz')
    }
    for (const k of ['quiet_start', 'quiet_end', 'morning_time', 'evening_time']) {
      if (s[k] === undefined) continue
      if (isValidTime(s[k])) await setOrClear(userId, 'setting', k, s[k] as string)
      else errors.push(`${k}: HH:MM olmalı`)
    }
  }

  if (errors.length) return NextResponse.json({ ok: false, errors }, { status: 400 })
  return NextResponse.json({ ok: true })
}

// POST — hafızaya madde ekle ya da düzenle: { text, category, key? }
export async function POST(req: NextRequest) {
  const userId = await requireUser()
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { text, category, key } = await req.json()
  if (typeof text !== 'string' || !text.trim()) return NextResponse.json({ error: 'Metin boş olamaz.' }, { status: 400 })
  const cat = FACT_CATEGORIES.includes(category) ? category : 'diğer'
  const factKey = typeof key === 'string' && key ? key : `${slug(text)}-${randomBytes(2).toString('hex')}`

  const existing = key ? await prisma.memory.findUnique({ where: { userId_type_key: { userId, type: 'fact', key: factKey } } }) : null
  let at = new Date().toISOString()
  if (existing) { try { at = JSON.parse(existing.value).at || at } catch { /* eski kayıt */ } }

  const value = JSON.stringify({ t: text.trim().slice(0, 500), c: cat, at })
  await prisma.memory.upsert({
    where: { userId_type_key: { userId, type: 'fact', key: factKey } },
    create: { userId, type: 'fact', key: factKey, value },
    update: { value },
  })
  return NextResponse.json({ ok: true, key: factKey })
}

// DELETE ?key=  (veya ?all=1 → tüm hafıza maddeleri)
export async function DELETE(req: NextRequest) {
  const userId = await requireUser()
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  if (req.nextUrl.searchParams.get('all') === '1') {
    const r = await prisma.memory.deleteMany({ where: { userId, type: 'fact' } })
    return NextResponse.json({ ok: true, deleted: r.count })
  }
  const key = req.nextUrl.searchParams.get('key')
  if (!key) return NextResponse.json({ error: 'key required' }, { status: 400 })
  await prisma.memory.deleteMany({ where: { userId, type: 'fact', key } })
  return NextResponse.json({ ok: true })
}
