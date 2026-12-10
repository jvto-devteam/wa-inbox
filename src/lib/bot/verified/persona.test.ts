import { describe, expect, it } from 'vitest'
import { BANNED_PHRASES, CONNECTOR_PHRASES, VERIFIED_PERSONA, cleanStyle, lengthViolation } from './persona'

const later = { isFirstBotReply: false, prohibitedWording: [] as string[] }

describe('cleanStyle', () => {
  it('drops greeting and filler on a later reply', () => {
    expect(cleanStyle('Hi! Great question. It is *Rp7.500.000*. Hope this helps!', later)).toBe('It is *Rp7.500.000*.')
  })

  it('keeps the first emoji and drops the rest', () => {
    const out = cleanStyle('It is open 😊 and fun 🙏', later)
    expect(out).toContain('😊')
    expect(out).not.toContain('🙏')
    expect(out).toBe('It is open 😊 and fun')
  })

  it('turns ** into *', () => {
    expect(cleanStyle('**Rp7.500.000**', later)).toBe('*Rp7.500.000*')
  })

  it('keeps the greeting on the first bot reply', () => {
    expect(cleanStyle('Hi! It is *Rp7.500.000*.', { isFirstBotReply: true, prohibitedWording: [] })).toBe('Hi! It is *Rp7.500.000*.')
  })

  it('drops sentences containing governance prohibited wording', () => {
    const out = cleanStyle('The trek is guaranteed safe. It starts at 01:00.', { isFirstBotReply: false, prohibitedWording: ['guaranteed safe'] })
    expect(out).toBe('It starts at 01:00.')
  })

  it('removes every banned phrase', () => {
    for (const s of [
      'Thanks for reaching out!',
      'Let me check with our team.',
      'Let me check that with the team.',
      'Our team will confirm shortly.',
      'Our team will get back to you.',
      'Please feel free to ask.',
      'As an AI I cannot say.',
    ]) {
      expect(BANNED_PHRASES.some((re) => re.test(s))).toBe(true)
      expect(cleanStyle(`${s} It is open.`, later)).toBe('It is open.')
    }
  })

  it('keeps list lines and source tags intact', () => {
    const input = 'Here are the options:\n• *Bromo Sunrise* · Rp1.000.000 · https://x.test/a {F:3}\n• *Ijen* · Rp2.000.000 · https://x.test/b {F:4}'
    expect(cleanStyle(input, later)).toBe(input)
  })
})

describe('lengthViolation', () => {
  it('multi-question: 3 lines for 3 questions is fine, 5 lines is not', () => {
    const three = 'Open daily. {F:1}\nRp1.000.000 per person. {F:2}\nPickup is 01:00. {F:3}'
    expect(lengthViolation(three, { questionCount: 3, packageLines: 0 })).toBe(false)
    expect(lengthViolation(`${three}\nExtra one.\nExtra two.`, { questionCount: 3, packageLines: 0 })).toBe(true)
  })

  it('flags 5 ordinary sentences', () => {
    expect(lengthViolation('One. Two. Three. Four. Five.', { questionCount: 1, packageLines: 0 })).toBe(true)
    expect(lengthViolation('One. Two. Three.', { questionCount: 1, packageLines: 0 })).toBe(false)
  })

  it('allows 1 sentence + 3 package lines', () => {
    const text = 'Here are the options:\n• A · Rp1 · https://x.test/a\n• B · Rp2 · https://x.test/b\n• C · Rp3 · https://x.test/c'
    expect(lengthViolation(text, { questionCount: 1, packageLines: 3 })).toBe(false)
    expect(lengthViolation(`${text}\n• D · Rp4 · https://x.test/d`, { questionCount: 1, packageLines: 3 })).toBe(true)
  })

  it('flags more than 400 characters outside URLs but not long URLs', () => {
    expect(lengthViolation('a'.repeat(450), { questionCount: 1, packageLines: 0 })).toBe(true)
    expect(lengthViolation(`See https://x.test/${'a'.repeat(450)}`, { questionCount: 1, packageLines: 0 })).toBe(false)
  })

  it('ignores source tags when counting', () => {
    expect(lengthViolation(`${'a'.repeat(395)} {F:123456}`, { questionCount: 1, packageLines: 0 })).toBe(false)
  })
})

describe('CONNECTOR_PHRASES', () => {
  const matches = (s: string) => CONNECTOR_PHRASES.some((re) => re.test(s))
  it('matches factless connectors only', () => {
    expect(matches('Here are the options:')).toBe(true)
    expect(matches('Happy to help with your booking.')).toBe(true)
    expect(matches('You can book here:')).toBe(true)
    expect(matches('Hi!')).toBe(true)
    expect(matches('Here are the options from Rp4.050.000:')).toBe(false)
    expect(matches('Bromo is open on Friday.')).toBe(false)
  })
})

describe('VERIFIED_PERSONA', () => {
  it('carries the verified-path rules and drops the legacy ones', () => {
    for (const s of ['{F:', '{K:', 'for 2 people', 'English', '*single asterisks*', 'never **', 'never say you are an AI', 'volcano']) {
      expect(VERIFIED_PERSONA.toLowerCase()).toContain(s.toLowerCase())
    }
    expect(VERIFIED_PERSONA).not.toMatch(/ALWAYS open with/i)
    expect(VERIFIED_PERSONA).not.toMatch(/genuinely helpful/i)
    expect(VERIFIED_PERSONA).not.toMatch(/team will confirm/i)
  })
})
