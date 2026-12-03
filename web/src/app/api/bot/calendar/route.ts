import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getCalendarEvents } from '@/lib/google-calendar'

import { isBotAuthorized } from '@/lib/bot-auth'

async function getBotUser(req: NextRequest) {
  const userId = req.headers.get('x-bot-user-id')
  if (userId) {
    const user = await prisma.user.findUnique({ where: { id: userId } })
    if (user) return user
  }
  return null
}

export async function GET(req: NextRequest) {
  if (!isBotAuthorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const user = await getBotUser(req)
  if (!user) return NextResponse.json({ error: 'No user' }, { status: 404 })

  const q = req.nextUrl.searchParams.get('date')
  const date = q && /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' })

  try {
    const events = await getCalendarEvents(user.id, date)
    return NextResponse.json(events)
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'unknown'
    console.error('[bot/calendar] error:', e)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
