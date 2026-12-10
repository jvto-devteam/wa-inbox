import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatGate, markUnlocked } from './ChatGate'

vi.mock('./ChatLockScreen', () => ({ ChatLockScreen: ({ mode }: { mode: string }) => <div>layar kunci {mode}</div> }))

beforeEach(() => sessionStorage.clear())
const open = () => render(<ChatGate><div>isi inbox</div></ChatGate>)

describe('ChatGate', () => {
  it('baru dibuka (tanpa penanda): layar kunci, inbox tidak dirender', () => {
    open()
    expect(screen.getByText('layar kunci relock')).toBeInTheDocument()
    expect(screen.queryByText('isi inbox')).not.toBeInTheDocument()
  })
  it('sudah dibuka di sesi ini: inbox tampil', () => {
    markUnlocked()
    open()
    expect(screen.getByText('isi inbox')).toBeInTheDocument()
  })
})
