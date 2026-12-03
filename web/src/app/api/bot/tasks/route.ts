import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isBotAuthorized, getBotUserId } from '@/lib/bot-auth'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

// Sunucu saat diliminden bağımsız: kullanıcının saat dilimindeki "bugün"
async function todayFor(userId: string): Promise<string> {
  const s = await prisma.userSettings.findUnique({ where: { userId }, select: { timezone: true } })
  return new Date().toLocaleDateString('sv-SE', { timeZone: s?.timezone || 'Europe/Istanbul' })
}

// GET /api/bot/tasks?date=YYYY-MM-DD
export async function GET(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = await getBotUserId(req)
  if (!userId) return NextResponse.json({ error: 'x-bot-user-id header required' }, { status: 400 })

  const q = req.nextUrl.searchParams.get('date')
  const date = q && DATE_RE.test(q) ? q : await todayFor(userId)

  const tasks = await prisma.task.findMany({
    where: { userId, date },
    orderBy: { time: 'asc' },
    select: { id: true, title: true, time: true, status: true },
  })
  return NextResponse.json(tasks)
}

// POST /api/bot/tasks — oluştur veya güncelle (tarih dahil)
export async function POST(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = await getBotUserId(req)
  if (!userId) return NextResponse.json({ error: 'x-bot-user-id header required' }, { status: 400 })

  const { id, title, time, date, status } = await req.json()
  if (typeof title !== 'string' || !title.trim()) return NextResponse.json({ error: 'title required' }, { status: 400 })
  if (typeof time !== 'string' || !TIME_RE.test(time)) return NextResponse.json({ error: 'time must be HH:MM' }, { status: 400 })
  const taskDate = typeof date === 'string' && DATE_RE.test(date) ? date : await todayFor(userId)
  const taskStatus = status === 'done' || status === 'skipped' ? status : 'pending'

  // Başka kullanıcının kaydını ezmemek için sahiplik kontrolü
  if (id) {
    const existing = await prisma.task.findUnique({ where: { id }, select: { userId: true } })
    if (existing && existing.userId !== userId) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    if (existing) {
      const task = await prisma.task.update({
        where: { id },
        data: { title: title.trim(), time, date: taskDate, status: taskStatus },   // date de güncellenir (başka güne taşıma)
      })
      return NextResponse.json(task)
    }
  }

  const task = await prisma.task.create({
    data: { id: id || undefined, userId, title: title.trim(), time, date: taskDate, status: taskStatus, source: 'telegram' },
  })
  return NextResponse.json(task)
}

// PATCH /api/bot/tasks — durum güncelle
export async function PATCH(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = await getBotUserId(req)
  if (!userId) return NextResponse.json({ error: 'x-bot-user-id header required' }, { status: 400 })

  const { id, status } = await req.json()
  if (!id || !['pending', 'done', 'skipped'].includes(status)) return NextResponse.json({ error: 'id and valid status required' }, { status: 400 })

  await prisma.task.updateMany({ where: { id, userId }, data: { status } })
  return NextResponse.json({ ok: true })
}

// DELETE /api/bot/tasks?id=
export async function DELETE(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = await getBotUserId(req)
  if (!userId) return NextResponse.json({ error: 'x-bot-user-id header required' }, { status: 400 })

  const id = req.nextUrl.searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

  await prisma.task.deleteMany({ where: { id, userId } })
  return NextResponse.json({ ok: true })
}
