import { describe, expect, it } from 'vitest'
import { authorized } from './auth'

describe('daemon request authorization', () => {
  it('accepts the token the daemon wrote to its endpoint', () => {
    expect(authorized('a'.repeat(64), 'a'.repeat(64))).toBe(true)
  })

  it('rejects another token of the same length', () => {
    expect(authorized('a'.repeat(64), 'b'.repeat(64))).toBe(false)
  })

  it('rejects a token of another length', () => {
    expect(authorized('a'.repeat(64), 'a'.repeat(63))).toBe(false)
  })

  it('rejects an empty token', () => {
    expect(authorized('a'.repeat(64), '')).toBe(false)
  })
})
