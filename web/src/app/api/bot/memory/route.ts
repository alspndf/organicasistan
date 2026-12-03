import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isBotAuthorized, getBotUserId } from '@/lib/bot-auth'
import { loadAssistantMemory } from '@/lib/assistant-memory'

const BOT_WRITABLE_TYPES = ['fact', 'weekly', 'schedule', 'setting']   // kişilik (persona) yalnızca web panelinden değişir
const MAX_VALUE = 4000

// GET /api/bot/memory — botun her 5 dakikada bir tazelediği tam hafıza/kişilik/ayar paketi
export async function GET(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = await getBotUserId(req)
  if (!userId) return NextResponse.json({ error: 'x-bot-user-id header required' }, { status: 400 })
  return NextResponse.json(await loadAssistantMemory(userId))
}

// PUT /api/bot/memory  { type, key, value }
export async function PUT(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = await getBotUserId(req)
  if (!userId) return NextResponse.json({ error: 'x-bot-user-id header required' }, { status: 400 })

  const { type, key, value } = await req.json()
  if (!BOT_WRITABLE_TYPES.includes(type) || typeof key !== 'string' || !key || typeof value !== 'string') {
    return NextResponse.json({ error: 'invalid body' }, { status: 400 })
  }
  if (value.length > MAX_VALUE || key.length > 120) return NextResponse.json({ error: 'too long' }, { status: 413 })

  await prisma.memory.upsert({
    where: { userId_type_key: { userId, type, key } },
    create: { userId, type, key, value },
    update: { value },
  })
  return NextResponse.json({ ok: true })
}

// DELETE /api/bot/memory?type=&key=
export async function DELETE(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = await getBotUserId(req)
  if (!userId) return NextResponse.json({ error: 'x-bot-user-id header required' }, { status: 400 })

  const type = req.nextUrl.searchParams.get('type') || ''
  const key  = req.nextUrl.searchParams.get('key') || ''
  if (!BOT_WRITABLE_TYPES.includes(type) || !key) return NextResponse.json({ error: 'type and key required' }, { status: 400 })

  await prisma.memory.deleteMany({ where: { userId, type, key } })
  return NextResponse.json({ ok: true })
}
