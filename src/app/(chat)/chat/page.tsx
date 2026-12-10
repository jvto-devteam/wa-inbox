import { cookies } from 'next/headers'
import { prisma } from '@/lib/db'
import { verifySessionToken } from '@/lib/auth/session'
import { SESSION_COOKIE_NAME } from '@/lib/auth/get-session'
import { CHAT_UNLOCK_COOKIE, verifyUnlockToken } from '@/lib/chat-auth/cookies'
import { ChatGate } from '@/components/chat/ChatGate'
import { ChatLockScreen } from '@/components/chat/ChatLockScreen'
import { NewShell } from '@/components/new/Shell'
import { InboxView } from '@/components/new/views/InboxView'

export const dynamic = 'force-dynamic'

// /chat publik di middleware, jadi sesi, pencabutan (tokenVersion), dan bukti buka kunci diperiksa DI SINI.
async function unlocked(): Promise<boolean> {
  const jar = await cookies()
  const sessionToken = jar.get(SESSION_COOKIE_NAME)?.value
  const unlockToken = jar.get(CHAT_UNLOCK_COOKIE)?.value
  if (!sessionToken || !unlockToken) return false
  const [session, unlock] = await Promise.all([verifySessionToken(sessionToken), verifyUnlockToken(unlockToken)])
  if (!session || !unlock || unlock.accountId !== session.accountId || unlock.tokenVersion !== session.tokenVersion) return false
  const account = await prisma.account.findUnique({ where: { id: session.accountId }, select: { tokenVersion: true } })
  return account?.tokenVersion === session.tokenVersion
}

export default async function ChatPage() {
  if (!(await unlocked())) {
    return (
      <div className="nwa">
        <ChatLockScreen mode="first" />
      </div>
    )
  }
  return (
    <ChatGate>
      <NewShell chatOnly>
        <InboxView basePath="/chat" />
      </NewShell>
    </ChatGate>
  )
}
