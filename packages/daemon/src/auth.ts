import { timingSafeEqual } from 'node:crypto'

// The token in the daemon's endpoint file is the only way in: the loopback port is reachable by
// any local process, and the token grants control of every agent the daemon runs.
export function authorized(token: string, presented: string): boolean {
  const expected = Buffer.from(token)
  const given = Buffer.from(presented)
  return expected.length > 0 && expected.length === given.length && timingSafeEqual(expected, given)
}
