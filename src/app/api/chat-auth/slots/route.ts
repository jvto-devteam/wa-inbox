import { NextResponse } from 'next/server'
import { slotStatus } from '@/lib/chat-auth/slot-store'

export const dynamic = 'force-dynamic'

export async function GET() {
  const slots = await slotStatus()
  return NextResponse.json({ slots, anyFilled: slots.some((s) => s.filled) }, { headers: { 'Cache-Control': 'no-store' } })
}
