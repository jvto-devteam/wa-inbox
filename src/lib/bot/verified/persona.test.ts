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

describe('cleanStyle regressions (review round 1)', () => {
  it('does not treat "air-conditioned" as "as an ai"', () => {
    const s = 'The hotel has an air-conditioned room {F:P1-hotels}.'
    expect(cleanStyle(s, later)).toBe(s)
    expect(BANNED_PHRASES.some((re) => re.test(s))).toBe(false)
    expect(cleanStyle('As an AI I cannot say. It is open {F:P1}.', later)).toBe('It is open {F:P1}.')
  })

  it('removes only the filler clause from a tagged or numeric sentence', () => {
    expect(cleanStyle('The price is *Rp1.000.000* for 2 people {F:P1-price}, hope this helps!', later)).toBe(
      'The price is *Rp1.000.000* for 2 people {F:P1-price}.',
    )
    expect(cleanStyle('Great question, the tour starts at 01:00 {F:P1}.', later)).toBe('The tour starts at 01:00 {F:P1}.')
  })

  it('keeps the source tag when it sat in the removed filler clause', () => {
    expect(cleanStyle('The price is Rp1, great question {F:P1}.', later)).toBe('The price is Rp1 {F:P1}.')
  })

  it('drops a sentence whose prohibited phrase spans a clause separator', () => {
    const opts = { isFirstBotReply: false, prohibitedWording: ['safe, guaranteed'] }
    expect(cleanStyle('It is safe, guaranteed {F:P1}. It starts at 01:00 {F:P2}.', opts)).toBe('It starts at 01:00 {F:P2}.')
  })

  it('still drops a filler-only sentence that has a number', () => {
    expect(cleanStyle('Our team will confirm in 2 days. It is open {F:P1}.', later)).toBe('It is open {F:P1}.')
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

  it('counts a prose line starting with a decimal as prose, not a list line', () => {
    const text = '2.5 hours to the crater. Then the sunrise. Then the lake. Then breakfast. Then the drive back.'
    expect(lengthViolation(text, { questionCount: 1, packageLines: 0 })).toBe(true)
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
    // D1: "I don't have the details" is never a connector, it is never said at all.
    expect(matches("I don't have the details on that.")).toBe(false)
    expect(matches('I don’t have that information.')).toBe(false)
    expect(matches('Here are the options from Rp4.050.000:')).toBe(false)
    expect(matches('Bromo is open on Friday.')).toBe(false)
  })
})

describe('VERIFIED_PERSONA', () => {
  it('carries the verified-path rules and drops the legacy ones', () => {
    for (const s of ['{F:', '{K:', 'for 2 people', 'English', '*single asterisks*', 'never **', 'never say you are an AI', 'volcano']) {
      expect(VERIFIED_PERSONA.toLowerCase()).toContain(s.toLowerCase())
    }
    expect(VERIFIED_PERSONA).not.toMatch(/\{F:\d/)
    expect(VERIFIED_PERSONA).toContain('{F:P1-price}')
    expect(VERIFIED_PERSONA).toContain('{K:1}')
    expect(VERIFIED_PERSONA).not.toMatch(/ALWAYS open with/i)
    expect(VERIFIED_PERSONA).not.toMatch(/genuinely helpful/i)
    expect(VERIFIED_PERSONA).not.toMatch(/team will confirm/i)
  })

  it('every connector named in the persona matches CONNECTOR_PHRASES', () => {
    const line = VERIFIED_PERSONA.split('\n').find((l) => l.includes('exact connector sentences'))!
    const named = [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1])
    expect(named.length).toBeGreaterThanOrEqual(5)
    for (const n of named) expect(CONNECTOR_PHRASES.some((re) => re.test(n))).toBe(true)
  })
})

describe('owner decision D1: never "I don\'t have the details", never "the nearest fact"', () => {
  it('cleanStyle removes every no-data variant and the meta phrase, and keeps the facts', () => {
    for (const s of [
      "I don't have the details on that.",
      "I don't have that information.",
      'I do not have details about the ATM.',
      "We don't have any information on that.",
      'There is no information about the ATM.',
      'The nearest fact is the deposit.',
    ]) {
      expect(cleanStyle(`${s} It starts at 01:00 {F:P1}.`, later), s).toBe('It starts at 01:00 {F:P1}.')
    }
    expect(cleanStyle("I don't have the details on that, but the tour starts at 01:00 {F:P1}.", later)).toBe('The tour starts at 01:00 {F:P1}.')
  })

  it('the persona never offers the acknowledgement, says what to do instead, and leaves the package list to code', () => {
    expect(VERIFIED_PERSONA).not.toMatch(/use exactly one of the two connector sentences/i)
    expect(VERIFIED_PERSONA).toMatch(/leave that part out/i)
    expect(VERIFIED_PERSONA).toMatch(/never say you don.t have/i)
    expect(VERIFIED_PERSONA).toMatch(/package list.*added by code|code adds/i)
    expect(VERIFIED_PERSONA).not.toMatch(/• \*Short name\* · price/)
  })
})
