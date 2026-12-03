import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isBotAuthorized, getBotUserId } from '@/lib/bot-auth'

export async function GET(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = await getBotUserId(req)
  if (!userId) return NextResponse.json({ error: 'x-bot-user-id header required' }, { status: 400 })

  const routines = await prisma.dailyRoutine.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } })
  return NextResponse.json(routines)
}

export async function POST(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = await getBotUserId(req)
  if (!userId) return NextResponse.json({ error: 'x-bot-user-id header required' }, { status: 400 })

  const { text, time } = await req.json()
  if (typeof text !== 'string' || !text.trim()) return NextResponse.json({ error: 'text required' }, { status: 400 })

  const routine = await prisma.dailyRoutine.create({
    data: { userId, text: text.trim(), time: typeof time === 'string' && time ? time : null },
  })
  return NextResponse.json(routine, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = await getBotUserId(req)
  if (!userId) return NextResponse.json({ error: 'x-bot-user-id header required' }, { status: 400 })

  const id = req.nextUrl.searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })
  await prisma.dailyRoutine.deleteMany({ where: { id, userId } })
  return NextResponse.json({ ok: true })
}
