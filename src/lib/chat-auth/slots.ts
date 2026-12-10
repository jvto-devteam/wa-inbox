export type SlotKey = 'david' | 'inant' | 'sam'

/** Tiga slot tetap /chat. Email hanya pengenal akun di belakang layar -- tidak pernah dipakai login password. */
export const CHAT_SLOTS: readonly { key: SlotKey; name: string; email: string }[] = [
  { key: 'david', name: 'David', email: 'david@chat.jvto.internal' },
  { key: 'inant', name: 'Inant', email: 'inant@chat.jvto.internal' },
  { key: 'sam', name: 'SAM', email: 'sam@chat.jvto.internal' },
]

export const findSlot = (key: unknown) => CHAT_SLOTS.find((s) => s.key === key)
