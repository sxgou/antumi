import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { antumiHome, antumiPaths } from './paths'

describe('daemon transport paths', () => {
  it('names the endpoint and its lock by protocol version, in the home', () => {
    expect(antumiPaths('/home/me/.antumi').daemonEndpoint).toBe('/home/me/.antumi/daemon-v4.json')
    expect(antumiPaths('/home/me/.antumi').daemonLock).toBe('/home/me/.antumi/daemon-v4.lock')
  })
})

describe('home directory', () => {
  it('takes ANTUMI_HOME where it is set', () => {
    expect(antumiHome({ ANTUMI_HOME: '/a' }, '/home/me')).toBe(path.resolve('/a'))
  })

  it('defaults to ~/.antumi', () => {
    expect(antumiHome({}, '/home/me')).toBe(path.join('/home/me', '.antumi'))
  })

  it('keeps installed skills under home', () => {
    expect(antumiPaths('/home/me/.antumi').skills).toBe(path.join('/home/me/.antumi', 'skills'))
  })
})
