import { describe, expect, it } from 'vitest'
import { createLineDecoder } from './daemon-protocol'

describe('createLineDecoder', () => {
  it('keeps a character whole when its bytes arrive in different chunks', () => {
    const lines: string[] = []
    const decode = createLineDecoder((line) => lines.push(line))
    const bytes = Buffer.from('{"text":"中文"}\n{"b":1}\n')
    // Split inside the first character: 中 is three bytes in UTF-8.
    const cut = bytes.indexOf(Buffer.from('中')) + 1
    decode(bytes.subarray(0, cut))
    decode(bytes.subarray(cut))
    expect(lines).toEqual(['{"text":"中文"}', '{"b":1}'])
  })

  it('decodes multi-chunk large lines and multi-line chunks in linear order', () => {
    const lines: string[] = []
    const decode = createLineDecoder((line) => lines.push(line))
    const payload = 'x'.repeat(50_000)
    decode(payload.slice(0, 16_000))
    decode(payload.slice(16_000, 32_000))
    decode(`${payload.slice(32_000)}\nsecond\n\nthird\n`)
    expect(lines).toEqual([payload, 'second', 'third'])
  })

  it('keeps a line that only reaches the limit', () => {
    const lines: string[] = []
    let overflows = 0
    const decode = createLineDecoder((line) => lines.push(line), {
      maxBytes: 10,
      onOverflow: () => overflows++
    })
    decode('0123456789')
    decode('\n')
    expect(lines).toEqual(['0123456789'])
    expect(overflows).toBe(0)
  })

  it('reports a line that grows past the limit once', () => {
    const lines: string[] = []
    let overflows = 0
    const decode = createLineDecoder((line) => lines.push(line), {
      maxBytes: 8,
      onOverflow: () => overflows++
    })
    decode('01234567')
    decode('8')
    decode('9\nstill decoded? no\n')
    expect(lines).toEqual([])
    expect(overflows).toBe(1)
  })
})
