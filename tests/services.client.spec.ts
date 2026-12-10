// @vitest-environment jsdom
/**
 * The two services this package leaves for other packages: `sidebarRail`
 * reveals one rail item's body, `sidebarFiles` reveals a workspace path.
 */
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

const SESSION = 'reveal-session' as SessionId
const ROOT = 'C:\\work'
const keyOf = (...segments: string[]): string => [ROOT, ...segments].join('/')

interface Face {
  reportCollapsed: (collapsed: boolean) => void
  hooks: { selectedButton: { getSnapshot: () => string | null } }
}

interface PanelFace {
  hooks: { tree: { getSnapshot: () => { sessions: Record<string, { expanded: readonly string[]; current: string | null }> } } }
  reference: (sessionId: SessionId, path: string, directory: boolean) => void
}

/**
 * @param root - the Session's workspace root, or null for one the list does not hold.
 * @returns a context carrying every declared service, and the face the column injects.
 */
async function bench(root: string | null = ROOT) {
  const ctx = new Context()
  onTestFinished(() => { void ctx.fiber.dispose() })
  const registered: { readonly seat: string; readonly options: Record<string, unknown> }[] = []
  const disposers: (() => void)[] = []
  ctx.provide('slots', {
    inject: (_seat: string, callback: () => unknown) => {
      const produced = callback()
      if (produced !== null && typeof produced === 'object' && Symbol.iterator in produced) {
        for (const disposer of produced as Iterable<() => void>) disposers.push(disposer)
      }
      return () => { for (const dispose of disposers.splice(0)) dispose() }
    },
    register: (options: Record<string, unknown>) => {
      registered.push({ seat: String(options.name), options })
      return () => {}
    },
    registerFactory: () => () => {},
    entriesOfSlot: () => [],
    subscribe: () => () => {},
  } as never)
  ctx.provide('locale', {
    register: () => () => {},
    subscribe: () => () => {},
    bind: () => (key: string) => key,
  } as never)
  ctx.provide('shortcuts', { catalog: createSnapshotStore([]), register: () => () => {} } as never)
  const toggleSidebar = vi.fn()
  ctx.provide('layout', { toggleSidebar, selectPanel: vi.fn() } as never)
  const list = vi.fn()
  ctx.provide('remote', { workspaceFiles: { list } } as never)
  ctx.provide('remote.workspaceFiles', { list } as never)
  const openResourceIn = vi.fn()
  ctx.provide('sidebarRight', { openResourceIn } as never)
  // The composer face the reference action borrows. Its shell records what was
  // written and where, so a test can tell a caret insertion from an append.
  const addFiles = vi.fn(() => true)
  const focus = vi.fn()
  const requestDraftInitialization = vi.fn(() => 'applied' as const)
  ctx.provide('conversation', {
    input: {
      for: () => ({ focus, addFiles }),
      requestDraftInitialization,
    },
  } as never)
  // The composer is addressed through a retained Session binding, so the bench
  // hands out the same object every time the way the Session service does.
  const binding = { sessionId: SESSION, ctx: {}, session: {} }
  ctx.provide('sessions', {
    list: createSnapshotStore({
      ids: root === null ? [] : [SESSION],
      byId: root === null ? {} : { [SESSION]: { id: SESSION, cwd: root } },
      phase: 'ready',
      projectionsBySession: {},
    }),
    binding: () => binding,
  } as never)
  await ctx.plugin({ inject: [...inject], apply }).await()
  const faceOf = <T>(seat: string): T | undefined =>
    registered.find(entry => entry.seat === seat)?.options['inject'] as (() => T) | undefined
  const face = faceOf<Face>('sidebar')?.()
  const panel = faceOf<PanelFace>('sidebar.button.panel')?.()
  return { ctx, toggleSidebar, openResourceIn, face, panel, addFiles, requestDraftInitialization, focus }
}

describe('the rail service', () => {
  it('declares the services the column and the tree need', () => {
    expect(inject).toEqual(['slots', 'locale', 'shortcuts', 'layout', 'remote', 'remote.workspaceFiles', 'sidebarRight', 'sessions'])
  })

  it('selects the body a caller names without touching the column', async () => {
    const { ctx, toggleSidebar, face } = await bench()

    ctx.sidebarRail.select('files')

    expect(face?.hooks.selectedButton.getSnapshot()).toBe('files')
    expect(toggleSidebar).not.toHaveBeenCalled()
  })

  it('opens a collapsed column before showing the body', async () => {
    const { ctx, toggleSidebar, face } = await bench()
    face?.reportCollapsed(true)

    ctx.sidebarRail.select('files')

    expect(toggleSidebar).toHaveBeenCalledOnce()
    expect(face?.hooks.selectedButton.getSnapshot()).toBe('files')
  })

  it('returns to the sidebar body without touching the column', async () => {
    const { ctx, toggleSidebar, face } = await bench()
    face?.reportCollapsed(true)
    ctx.sidebarRail.select('files')

    ctx.sidebarRail.select(null)

    expect(face?.hooks.selectedButton.getSnapshot()).toBeNull()
    expect(toggleSidebar).toHaveBeenCalledOnce()
  })
})

describe('the files service', () => {
  it('opens a directory chain and selects the tree', async () => {
    const { ctx, face, panel } = await bench()

    ctx.sidebarFiles.openDirectory(SESSION, ROOT + '\\src\\app')

    expect(panel?.hooks.tree.getSnapshot().sessions[SESSION]).toEqual({
      expanded: [keyOf('src'), keyOf('src', 'app')],
      current: null,
    })
    expect(face?.hooks.selectedButton.getSnapshot()).toBe('files')
  })

  it('marks a file current and opens it at the requested line', async () => {
    const { ctx, openResourceIn, face, panel } = await bench()
    const path = ROOT + '\\src\\app\\index.ts'

    ctx.sidebarFiles.openFile(SESSION, path, { line: 42 })

    expect(panel?.hooks.tree.getSnapshot().sessions[SESSION]).toEqual({
      expanded: [keyOf('src'), keyOf('src', 'app')],
      current: keyOf('src', 'app', 'index.ts'),
    })
    expect(openResourceIn).toHaveBeenCalledWith(
      SESSION,
      fileAddressFor(SESSION, ROOT, path),
      { params: { line: 42 } },
    )
  })

  it('opens a file without a line when the caller names none', async () => {
    const { ctx, openResourceIn } = await bench()
    const path = ROOT + '\\src\\index.ts'

    ctx.sidebarFiles.openFile(SESSION, path)

    expect(openResourceIn).toHaveBeenCalledWith(SESSION, fileAddressFor(SESSION, ROOT, path))
  })

  it('inserts a file mention as a chip the composer places at the caret', async () => {
    const { panel, addFiles, requestDraftInitialization } = await bench()

    panel?.reference(SESSION, ROOT + '\\src\\app\\index.ts', false)

    // The chip carries the short label and the full token, which is what the
    // model reads and what the reader sees.
    expect(addFiles).toHaveBeenCalledWith(
      [{
        source: 'reference',
        ref: '@src/app/index.ts',
        label: 'index.ts',
        appearance: 'file',
        clipboardText: '@src/app/index.ts',
      }],
      [],
    )
    // The chip path wrote the mention, so nothing was appended behind it.
    expect(requestDraftInitialization).not.toHaveBeenCalled()
  })

  it('spells a directory mention with a trailing slash', async () => {
    const { panel, addFiles } = await bench()

    panel?.reference(SESSION, ROOT + '\\src\\app', true)

    expect(addFiles).toHaveBeenCalledWith(
      [expect.objectContaining({ ref: '@src/app/', label: 'app/', appearance: 'folder' })],
      [],
    )
  })

  it('falls back to appending when the composer refuses the insertion', async () => {
    const { panel, addFiles, requestDraftInitialization } = await bench()
    addFiles.mockReturnValueOnce(false)

    panel?.reference(SESSION, ROOT + '\\src\\app', true)

    expect(requestDraftInitialization).toHaveBeenCalledWith(
      expect.anything(),
      { prompt: '@src/app/ ', whenDraftExists: 'append' },
    )
  })

  it('takes the keyboard before inserting, so the caret lands behind the chip', async () => {
    const { panel, focus, addFiles } = await bench()
    const order: string[] = []
    focus.mockImplementation(() => { order.push('focus') })
    addFiles.mockImplementation(() => { order.push('insert'); return true })

    panel?.reference(SESSION, ROOT + '\\src\\app\\index.ts', false)

    // Inserting into an editor that does not hold the keyboard updates the
    // draft but leaves the DOM caret in front of the new chip; focusing first
    // is what makes the editor place the caret behind it.
    expect(order.slice(0, 2)).toEqual(['focus', 'insert'])
  })

  it('keeps asking for the composer until the caret really lands in it', async () => {
    const { panel, focus } = await bench()
    // The menu hands focus back to the panel as it closes, so the first focus
    // call loses the composer. Only the second one sticks, which is what a
    // reader sees as "I have to click before I can type".
    const composer = document.createElement('div')
    composer.setAttribute('data-composer-input', '')
    composer.tabIndex = -1
    document.body.append(composer)
    onTestFinished(() => { composer.remove() })
    focus.mockImplementation(() => {
      if (focus.mock.calls.length > 1) composer.focus()
    })

    panel?.reference(SESSION, ROOT + '\\src\\app\\index.ts', false)

    await vi.waitFor(() => { expect(document.activeElement).toBe(composer) })
    expect(focus.mock.calls.length).toBeGreaterThan(1)
  })

  it('stops asking for the composer once the menu keeps focus to itself', async () => {
    const { panel, focus } = await bench()
    // Nothing ever takes the caret, so the retries are bounded rather than
    // running for as long as the page is open. The ceiling is the frame budget
    // the chip path allows itself, plus the one call already counted.
    panel?.reference(SESSION, ROOT + '\\src\\app\\index.ts', false)

    await vi.waitFor(() => { expect(focus.mock.calls.length).toBeGreaterThan(1) })
    await new Promise(resolve => { setTimeout(resolve, 200) })
    expect(focus.mock.calls.length).toBeLessThanOrEqual(5)
  })

  it('reveals nothing but still opens the tree for a Session with no root', async () => {
    const { ctx, face, panel } = await bench(null)

    ctx.sidebarFiles.openDirectory(SESSION, '/elsewhere/lib')

    expect(panel?.hooks.tree.getSnapshot().sessions[SESSION]).toBeUndefined()
    expect(face?.hooks.selectedButton.getSnapshot()).toBe('files')
  })
})
