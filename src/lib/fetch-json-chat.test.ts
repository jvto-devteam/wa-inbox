import { describe, expect, it, vi, afterEach } from 'vitest'
import { redirectToLogin } from './fetch-json'

afterEach(() => vi.unstubAllGlobals())

describe('redirectToLogin di /chat', () => {
  it('kembali ke /chat (layar kunci), bukan /login', () => {
    const location = { pathname: '/chat', search: '?conversation=c1', href: '' }
    vi.stubGlobal('location', location)
    redirectToLogin()
    expect(location.href).toBe('/chat')
  })
})
