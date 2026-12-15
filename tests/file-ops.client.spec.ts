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

/** One recorded reveal call, in the order the carrier received them. */
interface RevealCall {
  readonly path: string
  readonly action?: 'reveal'
}

/** The absolute path the reveal tests hand the Host. */
const MAIN_PATH = 'C:\\work\\app\\src\\main.ts'

/**
 * Build the actions over a service table keyed by full Cordis name.
 *
 * Each mounted Remote namespace is its own service (`remote.desktopFiles`,
 * `remote.session`), so the stub answers `ctx.get(name)` by that dotted name
 * rather than nesting namespaces under one `remote` object.
 * @param services - the services the context provides.
 * @returns the actions over that table.
 */
function opsWith(services: Record<string, unknown>) {
  return createFileOps({ get: (name: string) => services[name] } as never, () => WINDOWS_ROOT)
}

describe('reveal', () => {
  it('asks the remote.desktopFiles service when the Host has it', async () => {
    const calls: RevealCall[] = []
    const ops = opsWith({
      'remote.desktopFiles': {
        open: (request: RevealCall) => {
          calls.push(request)
          return Promise.resolve({ ok: true })
        },
      },
    })
    await expect(ops.reveal(WINDOWS_ROOT + '/src/main.ts')).resolves.toBe(true)
    expect(calls).toEqual([{ path: MAIN_PATH, action: 'reveal' }])
  })

  it('falls back to the pre-0.3 remote.session method', async () => {
    const calls: RevealCall[] = []
    const ops = opsWith({
      'remote.session': {
        openWorkspacePath: (request: RevealCall) => {
          calls.push(request)
          return Promise.resolve({ ok: true })
        },
      },
    })
    await expect(ops.reveal(WINDOWS_ROOT + '/src/main.ts')).resolves.toBe(true)
    expect(calls).toEqual([{ path: MAIN_PATH, action: 'reveal' }])
  })

  it('prefers remote.desktopFiles when both answer', async () => {
    const desktop: RevealCall[] = []
    const session: RevealCall[] = []
    const ops = opsWith({
      'remote.desktopFiles': {
        open: (request: RevealCall) => {
          desktop.push(request)
          return Promise.resolve({ ok: true })
        },
      },
      'remote.session': {
        openWorkspacePath: (request: RevealCall) => {
          session.push(request)
          return Promise.resolve({ ok: true })
        },
      },
    })
    await ops.reveal(WINDOWS_ROOT + '/src/main.ts')
    expect(desktop).toHaveLength(1)
    expect(session).toHaveLength(0)
  })

  it('does not read a namespace off the carrier object itself', async () => {
    // The carrier holds `$mount`, `$stream`, `$on` and friends, never the
    // namespaces, so a nested read would find nothing and reveal would fail.
    const calls: RevealCall[] = []
    const ops = opsWith({
      remote: {
        desktopFiles: {
          open: (request: RevealCall) => {
            calls.push(request)
            return Promise.resolve({ ok: true })
          },
        },
      },
    })
    await expect(ops.reveal(WINDOWS_ROOT + '/src/main.ts')).resolves.toBe(false)
    expect(calls).toHaveLength(0)
  })

  it('reports failure when the Host has neither carrier', async () => {
    await expect(opsOf(WINDOWS_ROOT).reveal(WINDOWS_ROOT + '/src/main.ts')).resolves.toBe(false)
  })

  it('reports failure when the service lookup throws', async () => {
    const ops = createFileOps({
      get: () => {
        throw new Error('cannot get property without inject')
      },
    } as never, () => WINDOWS_ROOT)
    await expect(ops.reveal(WINDOWS_ROOT + '/src/main.ts')).resolves.toBe(false)
  })

  it('reports failure when the carrier refuses', async () => {
    const ops = opsWith({ 'remote.desktopFiles': { open: () => Promise.resolve({ ok: false }) } })
    await expect(ops.reveal(WINDOWS_ROOT + '/src/main.ts')).resolves.toBe(false)
  })

  it('reports failure when the carrier throws', async () => {
    const ops = opsWith({
      'remote.desktopFiles': { open: () => Promise.reject(new Error('unreachable')) },
    })
    await expect(ops.reveal(WINDOWS_ROOT + '/src/main.ts')).resolves.toBe(false)
  })
})
