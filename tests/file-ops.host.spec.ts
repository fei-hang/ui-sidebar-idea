/**
 * The tree's write actions, exercised against a real temporary directory.
 *
 * What matters here is the refusal side: a name that is not one segment, a
 * destination that already exists, and a path that leaves the workspace must
 * all be turned away before anything on disk moves.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mutate } from '../src/host/file-ops.ts'

let base = ''
let outside = ''

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dsh-files-'))
  outside = mkdtempSync(join(tmpdir(), 'dsh-outside-'))
  mkdirSync(join(base, 'src'))
  writeFileSync(join(base, 'src', 'a.ts'), 'x')
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('creating entries', () => {
  it('creates a folder inside the named directory', async () => {
    const created = await mutate({ op: 'mkdir', root: base, path: join(base, 'src'), name: 'deep' })

    expect(created).toBe(join(base, 'src', 'deep'))
    expect(existsSync(created)).toBe(true)
  })

  it('creates an empty file inside the named directory', async () => {
    const created = await mutate({ op: 'createFile', root: base, path: join(base, 'src'), name: 'b.ts' })

    expect(created).toBe(join(base, 'src', 'b.ts'))
    expect(existsSync(created)).toBe(true)
  })

  it('refuses a name that already exists', async () => {
    await expect(mutate({ op: 'createFile', root: base, path: join(base, 'src'), name: 'a.ts' }))
      .rejects.toMatchObject({ code: 'exists' })
    expect(readdirSync(join(base, 'src'))).toEqual(['a.ts'])
  })

  it('refuses a name that is not one path segment', async () => {
    await expect(mutate({ op: 'mkdir', root: base, path: join(base, 'src'), name: '../escape' }))
      .rejects.toMatchObject({ code: 'bad-request' })
    expect(existsSync(join(base, 'escape'))).toBe(false)
  })
})

describe('renaming', () => {
  it('renames an entry in place', async () => {
    const renamed = await mutate({ op: 'rename', root: base, path: join(base, 'src', 'a.ts'), name: 'c.ts' })

    expect(renamed).toBe(join(base, 'src', 'c.ts'))
    expect(readdirSync(join(base, 'src'))).toEqual(['c.ts'])
  })

  it('refuses to clobber the destination', async () => {
    writeFileSync(join(base, 'src', 'b.ts'), 'y')

    await expect(mutate({ op: 'rename', root: base, path: join(base, 'src', 'a.ts'), name: 'b.ts' }))
      .rejects.toMatchObject({ code: 'exists' })
    expect(readdirSync(join(base, 'src')).sort()).toEqual(['a.ts', 'b.ts'])
  })
})

describe('the workspace boundary', () => {
  it('refuses a target outside the workspace', async () => {
    await expect(mutate({ op: 'mkdir', root: base, path: outside, name: 'x' }))
      .rejects.toMatchObject({ code: 'outside-workspace' })
    expect(readdirSync(outside)).toEqual([])
  })
})
