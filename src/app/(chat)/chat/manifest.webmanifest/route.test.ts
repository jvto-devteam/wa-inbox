// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { GET } from './route'

describe('manifest /chat', () => {
  it('terbuka langsung di /chat', async () => {
    const res = GET()
    expect(res.headers.get('content-type')).toContain('application/manifest+json')
    expect(await res.json()).toMatchObject({ name: 'JVTO Chat', start_url: '/chat', scope: '/chat', display: 'standalone' })
  })
})
