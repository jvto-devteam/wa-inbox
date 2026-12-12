import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getSession } from '@/lib/auth/get-session'
import { DraftError, dismissDraftInfographic } from '@/lib/inbox/message-draft'

const paramsSchema = z.object({ id: z.string().trim().min(1), messageId: z.string().trim().min(1) })

/** Buang gambar pendamping dari draft (teks tetap). Terbuka untuk semua yang login, sama seperti route draft lain. */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string; messageId: string }> }) {
  const session = await getSession(req)
  if (!session) return NextResponse.json({ error: 'Tidak terautentikasi' }, { status: 401 })

  const parsedParams = paramsSchema.safeParse(await params)
  if (!parsedParams.success) return NextResponse.json({ error: 'Alamat pesan tidak valid' }, { status: 400 })

  try {
    const draft = await dismissDraftInfographic({ conversationId: parsedParams.data.id, messageId: parsedParams.data.messageId })
    return NextResponse.json(draft)
  } catch (error) {
    if (error instanceof DraftError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error('DELETE /api/conversations/[id]/messages/[messageId]/draft/infographic gagal', error)
    return NextResponse.json({ error: 'Gagal membuang gambar' }, { status: 500 })
  }
}
