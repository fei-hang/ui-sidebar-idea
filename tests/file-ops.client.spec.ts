// @vitest-environment jsdom
/** The tree key spellings the row actions copy and hand to the Host. */
import { describe, expect, it } from 'vitest'
import { createFileOps } from '../src/client/panels/files/ops.ts'

const WINDOWS_ROOT = 'C:\\work\\app'
const POSIX_ROOT = '/home/me/app'

/**
 * Build the actions over one fixed root.
 * @param root - the workspace root.
 * @returns the actions, with a context that carries no Session Remote.
 */
function opsOf(root: string | undefined) {
  return createFileOps({ get: () => undefined } as never, () => root)
}

describe('absoluteOf', () => {
  it('spells a Windows key with backslashes', () => {
    expect(opsOf(WINDOWS_ROOT).absoluteOf(WINDOWS_ROOT + '/src/main.ts')).toBe('C:\\work\\app\\src\\main.ts')
  })

  it('leaves a POSIX key alone', () => {
    expect(opsOf(POSIX_ROOT).absoluteOf(POSIX_ROOT + '/src/main.ts')).toBe('/home/me/app/src/main.ts')
  })
})

describe('relativeOf', () => {
  it('drops the Windows root', () => {
    expect(opsOf(WINDOWS_ROOT).relativeOf(WINDOWS_ROOT + '/src/main.ts')).toBe('src/main.ts')
  })

  it('drops the POSIX root', () => {
    expect(opsOf(POSIX_ROOT).relativeOf(POSIX_ROOT + '/src/main.ts')).toBe('src/main.ts')
  })

  it('names a top-level entry by its own name', () => {
    expect(opsOf(WINDOWS_ROOT).relativeOf(WINDOWS_ROOT + '/README.md')).toBe('README.md')
  })
})
