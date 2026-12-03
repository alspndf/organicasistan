import { NextRequest } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { prisma } from './prisma'

/**
 * Bot → web iç API yetkilendirmesi.
 * Eski sürümde BOT_SECRET tanımlı değilse herkesin bildiği "organic-bot-internal" sabit şifresi geçerliydi.
 * Artık BOT_SECRET tanımlı DEĞİLSE bot endpoint'leri tamamen kapalıdır.
 */
export function isBotAuthorized(req: Request | NextRequest): boolean {
  const expected = process.env.BOT_SECRET
  if (!expected) return false
  const given = req.headers.get('x-bot-secret') || ''
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** x-bot-user-id başlığındaki kullanıcıyı doğrular; yoksa null. */
export async function getBotUserId(req: Request | NextRequest): Promise<string | null> {
  const userId = req.headers.get('x-bot-user-id')
  if (!userId) return null
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
  return user?.id ?? null
}

/** Cron endpoint'leri: CRON_SECRET tanımlı değilse REDDEDER (eski sürümde tanımsızsa herkese açıktı). */
export function isCronAuthorized(req: Request | NextRequest): boolean {
  const expected = process.env.CRON_SECRET
  if (!expected) return false
  const given = req.headers.get('x-cron-secret') || ''
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
