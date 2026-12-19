/**
 * The rail's terminal button and the bottom panel it opens.
 *
 * The button sits in the rail's tail row, so it is one of the buttons that hang
 * upward from the bottom of the strip. Unlike a top-row button it does not take
 * over the sidebar's second column: it opens `shell.bottom`, the frame's
 * bottom seat, which pushes the columns up by the panel's height.
 *
 * The panel declares one child seat of its own, `sidebar.terminal.panel`,
 * scoped to the current Session. `shell.bottom` carries no Session binding, so
 * that child is how the terminal learns which Session it belongs to.
 *
 * Each tab is its own terminal: the tab's occurrence key and content id are
 * derived from the tab id, so two tabs in one Session hold two Host processes
 * and a reload rebinds each of them to the shell it was showing.
 *
 * The controller keeps a Host-side "window hold" alive only for terminal
 * occurrences the layout reports as open. That list belongs to the page rather
 * than to this plugin, and the right sidebar's own terminal tabs rewrite it
 * wholesale, which releases this plugin's hold. A released hold ends the Host
 * terminal, so the view cannot be refreshed back to life: this module watches
 * for that failure and opens a fresh terminal in its place.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// The seats this module registers into and the services it reads.
import type {} from '../../contract/slots.ts'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {
  ClientTerminals, TerminalView,
} from '@deepseek-ai/dsh-api-terminal-controller/client'
import type { TerminalShell } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { de, en, es, fr, ja, pt, ru, zh, type SidebarTerminalIdeaKey } from '../../locales/terminal.ts'
import { TerminalButton } from '../../buttons/tail/terminal/TerminalButton.tsx'
import { shellNameOf } from './terminal-shell.ts'
import { TerminalBody } from './TerminalBody.tsx'
import { GitHistoryBody } from '../githistory/GitHistoryBody.tsx'
import type { GitAction, GitActionResult, GitSnapshot } from '../githistory/GitHistoryPanel.tsx'
import { parseIndex, parseSnapshotText, type GitIndex } from '../githistory/snapshot.ts'
import { TerminalPanel } from './TerminalPanel.tsx'
import { TerminalSettingsSection } from './TerminalSettingsSection.tsx'
import { createTerminalPanel, type TerminalPanel as TerminalPanelStore } from './terminal-state.ts'

/** The rail button's id, which also names the panel body it opens. */
const BUTTON_ID = 'terminal'
/**
 * Base of every terminal's occurrence key and content identity. One occurrence
 * per tab, so the tab id is appended to both: the key names this plugin's own
 * slot in that Session's terminal table, and the content id is what the Host
 * uses to rebind the same shell after a reload.
 */
const TERMINAL_KEY = 'idea-bottom-terminal'
const TERMINAL_CONTENT = 'dsh-client-ui-sidebar-idea/terminal'
/** How many times one view may be replaced before the panel settles on its error. */
const MAX_RECOVERIES = 3
/**
 * The keyboard command that reveals the panel. It is this plugin's own id: the
 * stock right sidebar terminal owns `terminal.new`, and a command id is claimed
 * by exactly one package, so reusing that one would either collide on
 * registration or hand the gesture to whichever package registered first.
 */
const OPEN_COMMAND = 'sidebarTerminalIdea.terminal' as ShortcutCommandId

/**
 * The Host route that scans a workspace for repositories. The Host half of this
 * plugin registers it; the graph body asks for a scan through it.
 */
const SCAN_PATH = '/_sidebar-idea/git-history/scan'

/**
 * The Host route that reads one branch's history. Clicking a branch draws it
 * without checking it out, so this is a read like the scan and not an action.
 */
const BRANCH_PATH = '/_sidebar-idea/git-history/branch'

/** The Host route that runs a branch operation: checkout, update, or create. */
const ACTION_PATH = '/_sidebar-idea/git-history/action'

/** Copy for the terminal button, the panel, and the emulator's states. */
export const NS = 'sidebarTerminalIdea'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Copy for the terminal rail button and the bottom panel. */
    sidebarTerminalIdea: SidebarTerminalIdeaKey
  }
}

/** What this module exposes to the rest of the plugin. */
export interface SidebarTerminalActions {
  /** Open the bottom terminal panel when closed, close it when open. */
  toggle(): void
  /** Show the git-history graph in the shared bottom panel. */
  showGraph(): void
  /** Toggle the graph view: open it, switch to it, or close the panel. */
  toggleGraph(): void
  /** The panel store, for another rail button to switch its view. */
  panel: TerminalPanelStore
}

/** One tab's terminal occurrence: the two identities the controller is keyed by. */
interface Occurrence {
  /** Terminal table key for this tab. */
  readonly tabId: string
  /** Content identity used to rebind the same shell after a reload. */
  readonly contentId: string
}

/**
 * The right sidebar's open tabs, as this panel reads them. Its declared type
 * carries a private inventory class, so only the observable surface is named.
 */
type ClientOpenTabs = ObservableSnapshot<readonly {
  readonly sessionId: SessionId
  readonly tabId: string
  readonly kind: string
  readonly contentId: string
}[]>

/** One held terminal: an occurrence plus the Session whose table it lives in. */
interface Held extends Occurrence {
  /** Session owning the terminal. */
  readonly sessionId: SessionId
}

/**
 * Derive one tab's terminal occurrence.
 * @param tab - the panel tab's id.
 * @returns the occurrence key and content identity for that tab.
 */
function occurrenceOf(tab: string): Occurrence {
  return { tabId: `${TERMINAL_KEY}.${tab}`, contentId: `${TERMINAL_CONTENT}/${tab}` }
}

/**
 * Register the terminal button, the bottom panel, and the Session-bound body.
 * @param ctx - client Cordis context; `webTerminals` must be available.
 * @returns the panel's toggle, for a package that wants to open it.
 */
export function applyTerminal(ctx: ClientContext): SidebarTerminalActions {
  const t = ctx.locale.bind(NS)
  const panel = createTerminalPanel()
  /**
   * Whether the panel is showing the terminal, as the rail button's selector
   * hook sees it. The panel can also be open on the graph, and the terminal
   * button must not read as pressed while that other view is what is on screen.
   */
  const openFlag: ObservableSnapshot<boolean> = {
    getSnapshot: () => {
      const snapshot = panel.state.getSnapshot()
      return snapshot.open && snapshot.view === 'terminal'
    },
    subscribe: (listener) => panel.state.subscribe(listener),
  }
  /** Shells the Host reported for the current Session, as the Settings table offers them. */
  const discovered: SnapshotStore<readonly TerminalShell[]> = createSnapshotStore<readonly TerminalShell[]>([])
  const shellsFlag: ObservableSnapshot<readonly TerminalShell[]> = {
    getSnapshot: () => discovered.getSnapshot(),
    subscribe: (listener) => discovered.subscribe(listener),
  }
  /** The view the panel is drawing; replaced whenever a terminal has to be reopened. */
  const current: SnapshotStore<TerminalView | undefined> = createSnapshotStore<TerminalView | undefined>(undefined)
  /** The Session the panel last resolved; every other Session's terminals are released. */
  let session: SessionId | undefined
  /** One state subscription per live terminal view, released when that view is replaced. */
  const keepers = new Map<TerminalView, () => void>()
  /**
   * Reopen attempts per tab, counted across view replacements.
   *
   * A view is thrown away by every reopen, so a counter kept inside one view
   * would reset exactly when it is needed and the tab would reopen forever.
   */
  const recoveries = new Map<string, number>()
  /** Live views, keyed by Session and tab. */
  const views = new Map<string, TerminalView>()
  /** The occurrence each live view is held under, keyed the same way. */
  const claimed = new Map<string, { readonly sessionId: SessionId; readonly tab: string } & Occurrence>()
  /** The claim last handed to the controller, used to skip redundant writes. */
  let claimKey = ''
  /** Discovery for the shell list, cancelled when the Session changes. */
  let discovering: AbortController | undefined

  /**
   * The terminal service, read lazily: the package-level `inject` list must not
   * name it, or a profile without the terminal controller would lose the whole
   * sidebar instead of just the bottom panel.
   * @returns the controller, or undefined when the profile does not run one.
   */
  const terminals = (): ClientTerminals | undefined => {
    try {
      return ctx.get('webTerminals')
    } catch {
      return undefined
    }
  }
  /**
   * The Session the main view is showing, which is the one Settings seeds from.
   *
   * Settings is a root-scoped seat, so it has no Session of its own; the Session
   * area in the frame is what names the one on screen.
   * @returns that Session, or undefined while no Session is open.
   */
  const visibleSession = (): SessionId | undefined => {
    try {
      const state = ctx.sessions.list.getSnapshot()
      return Object.values(state.byId).find(entry => (entry.retainedBy.mainView ?? 0) > 0)?.id
    } catch {
      return undefined
    }
  }
  /**
   * The right sidebar's tab list, read lazily for the same reason as the
   * terminal controller: a profile without that service still gets the panel.
   * @returns the observable tab list, or undefined when the service is absent.
   */
  const openTabsOf = (): ClientOpenTabs | undefined => {
    try {
      return ctx.sidebarRight.openTabs
    } catch {
      return undefined
    }
  }
  /**
   * The terminal occurrences the right sidebar holds open.
   *
   * The controller keeps one window-wide list of held terminals, and the right
   * sidebar rewrites that list from its own tabs alone. Reading its list here is
   * what lets this panel add its claims to that one instead of replacing it.
   * @returns the right sidebar's terminal tabs, or nothing without the service.
   */
  const rightTabs = (): readonly Held[] => {
    const tabs = openTabsOf()
    if (tabs === undefined) return []
    return tabs.getSnapshot()
      .filter(tab => tab.kind === 'terminal')
      .map(tab => ({ sessionId: tab.sessionId, tabId: tab.tabId, contentId: tab.contentId }))
  }
  /**
   * Tell the controller which terminal occurrences this window keeps alive.
   *
   * The list is shared with every other package that owns terminal tabs and each
   * write replaces it, so this writes the union of both: the right sidebar's tabs
   * and this panel's claims. Writing only its own claims would release the other
   * panel's Host terminals, which cannot be revived — the view would settle on
   * "terminal unavailable" instead.
   * @param force - write the union again even when it has not changed; the other
   * panel writes its own list whenever its tabs change, and this has to follow.
   * @returns nothing; the controller reconciles its Host-side holds.
   */
  const syncHolds = (force = false): void => {
    const controller = terminals()
    if (controller === undefined) return
    const tabs: Held[] = [
      ...rightTabs(),
      ...[...claimed.values()].map((claim) => ({
        sessionId: claim.sessionId,
        tabId: claim.tabId,
        contentId: claim.contentId,
      })),
    ]
    const key = tabs.map(tab => `${tab.sessionId}\u0000${tab.tabId}`).sort().join(',')
    if (!force && key === claimKey) return
    claimKey = key
    controller.retainTabs(tabs)
  }
  /**
   * Drop one view's watcher.
   * @param view - the terminal being replaced or released.
   */
  const forget = (view: TerminalView): void => {
    keepers.get(view)?.()
    keepers.delete(view)
  }
  /**
   * Close one tab's Host terminal and forget its view.
   * @param key - Session and tab, as `claimKeyOf` builds it.
   */
  const release = (key: string): void => {
    const claim = claimed.get(key)
    const view = views.get(key)
    if (view !== undefined) forget(view)
    views.delete(key)
    claimed.delete(key)
    recoveries.delete(key)
    if (claim !== undefined) terminals()?.close(claim.sessionId, claim.tabId, claim.contentId)
    if (view !== undefined && current.getSnapshot() === view) current.set(undefined)
    syncHolds(true)
  }
  /**
   * The claim a tab holds in any Session, which is what a move has to release.
   * @param tab - the panel tab whose shell is being taken over.
   * @returns that tab's claim, or undefined when it has none.
   */
  const claimOfTab = (tab: string): [string, Held] | undefined => {
    for (const [key, claim] of claimed) {
      if (claim.tab === tab) return [key, claim]
    }
    return undefined
  }
  /**
   * End the shell a tab holds in the Session it was opened in.
   *
   * A terminal occurrence is unique per Session, so a tab that moves to another
   * workspace has to give up the one it had: the Host refuses to create the same
   * occurrence twice, and the tab would settle on "already owned" forever. The
   * move is an explicit user action, so this is the one place a tab's shell is
   * closed without the tab going away.
   * @param tab - the panel tab being moved.
   */
  const releaseTabShell = (tab: string): void => {
    const found = claimOfTab(tab)
    if (found !== undefined) release(found[0])
  }
  /**
   * Watch a terminal for a lost Host process and open a replacement for it.
   *
   * `missingTerminal` is the one failure the view cannot retry: the terminal it
   * is bound to is gone, and the binding has to be dropped before a new one can
   * be allocated. Any other failure keeps its terminal, so a refresh is enough.
   * @param view - the terminal to watch.
   * @param key - Session and tab the view belongs to.
   * @param sessionId - the Session that terminal belongs to.
   */
  const watch = (view: TerminalView, key: string, sessionId: SessionId): void => {
    if (keepers.has(view)) return
    let phase = view.state.getSnapshot().phase
    const unsubscribe = view.state.subscribe(() => {
      const snapshot = view.state.getSnapshot()
      if (snapshot.phase === phase) return
      phase = snapshot.phase
      if (snapshot.phase === 'connected') {
        recoveries.delete(key)
        return
      }
      // A full Session is not a broken terminal: refreshing cannot free a slot,
      // so the cap is left to the user, who is the one who can close a tab.
      if (snapshot.issue === 'terminalLimit') return
      // The count belongs to the TAB, not to one view: a reopen replaces the
      // view, and a counter that lived on the view would start from zero again
      // on every attempt. That is an endless loop — each round closes a terminal
      // and asks for another, and every close leaves a cleanup record in browser
      // storage until it fills up and no terminal can be created at all.
      const attempts = recoveries.get(key) ?? 0
      if (snapshot.phase !== 'failed' || attempts >= MAX_RECOVERIES) return
      // A tab keeps its own workspace, so a shell in a Session the panel is not
      // showing is still that tab's terminal and still gets replaced: the tab
      // bar lists it either way, and a shell that died in a background
      // workspace must not be left failed until the user switches back.
      recoveries.set(key, attempts + 1)
      // A terminal that never got an identity failed in its own creation: the
      // shell it asked for is gone, the Session is full, or discovery failed.
      // Refreshing repeats that same request against the same dead binding, so
      // the tab would settle on "unavailable". Reopening drops the binding and
      // lets the Host start its own default shell instead.
      if (snapshot.issue === 'missingTerminal' || snapshot.info === undefined) reopen(key, sessionId)
      else {
        syncHolds()
        void view.refresh()
      }
    })
    keepers.set(view, unsubscribe)
  }
  /**
   * Open a fresh terminal in place of one whose Host process is gone.
   *
   * A released hold ends the terminal itself, so the replacement cannot reuse
   * the identity: closing the occurrence drops the binding, and the next
   * `view` call allocates a new terminal for the same content id.
   * @param key - Session and tab whose terminal has to be reopened.
   * @param sessionId - the Session that terminal belongs to.
   */
  const reopen = (key: string, sessionId: SessionId): void => {
    const controller = terminals()
    if (controller === undefined) return
    const claim = claimed.get(key)
    if (claim === undefined) return
    const previous = views.get(key)
    if (previous !== undefined) forget(previous)
    views.delete(key)
    controller.close(sessionId, claim.tabId, claim.contentId)
    syncHolds(true)
    const view = controller.view(sessionId, claim.tabId, claim.contentId)
    syncHolds(true)
    views.set(key, view)
    watch(view, key, sessionId)
    // Only the tab the panel is drawing may replace the view it draws: a shell
    // recovering in a workspace the user has left must not pull the screen back
    // to that workspace.
    if (panel.state.getSnapshot().activeTab === claim.tab && session === sessionId) current.set(view)
  }
  /**
   * Retry one tab after the user asked for it.
   *
   * A terminal whose Host process is gone cannot be refreshed back to life: the
   * view would ask for the same dead identity and fail with `missingTerminal`
   * again, so pressing retry would leave the panel saying "unavailable" for
   * ever. That one failure drops the binding and opens a fresh terminal
   * instead; every other failure keeps its process and only needs a reattach.
   * @param sessionId - the Session the tab's terminal belongs to.
   * @param tab - the panel tab to recover.
   */
  const recoverTab = (sessionId: SessionId, tab: string): void => {
    const key = claimKeyOf(sessionId, tab)
    // A press is a fresh decision by the user, so it clears the automatic cap:
    // otherwise a tab that spent its three automatic attempts could never be
    // retried again, and the button would look dead.
    recoveries.delete(key)
    const view = views.get(key)
    if (view === undefined) {
      ensure(sessionId, tab)
      return
    }
    const state = view.state.getSnapshot()
    // A terminal that never started has nothing to reattach to: the create
    // itself is what failed, and repeating it with the same shell would fail
    // again. Reopening allocates a new terminal on the Host's own default.
    if (state.issue === 'missingTerminal' || state.info === undefined) {
      reopen(key, sessionId)
      return
    }
    syncHolds()
    view.connect()
  }
  /**
   * Key one Session's tab.
   * @param sessionId - the Session the tab belongs to.
   * @param tab - the panel tab's id.
   * @returns a key that is unique across Sessions and tabs.
   */
  const claimKeyOf = (sessionId: SessionId, tab: string): string => `${sessionId}\u0000${tab}`
  /**
   * Drop the terminals of tabs the panel no longer holds.
   *
   * A tab belongs to the Session it was opened in and keeps running there when
   * the user switches workspaces, so only a closed tab ends its shell. The
   * Session is not part of this test on purpose: the panel shows one workspace
   * at a time, and a shell in another one is held by its own tab, not by the
   * one on screen.
   */
  const reconcileTabs = (): void => {
    const tabs = new Map(panel.state.getSnapshot().tabs.map(tab => [tab.id, tab]))
    for (const [key, claim] of [...claimed]) {
      const tab = tabs.get(claim.tab)
      // A tab that left the panel takes its shell with it. A tab that moved to
      // another workspace is released by the move itself, before its state
      // changes, so this only has to handle tabs that are gone.
      if (tab === undefined) release(key)
    }
  }
  /**
   * The current Session's terminal for one tab, created on first use.
   * @param sessionId - the Session the panel's Session area resolved.
   * @param tab - the panel tab to draw.
   * @param shellPath - shell to launch for a new terminal; ignored once it exists.
   * @returns that tab's terminal view, or undefined without the controller.
   */
  const ensure = (sessionId: SessionId, tab: string, shellPath = ''): TerminalView | undefined => {
    if (session !== sessionId) {
      session = sessionId
      current.set(undefined)
      discoverShells(sessionId)
    }
    const key = claimKeyOf(sessionId, tab)
    const existing = views.get(key)
    if (existing !== undefined) {
      if (current.getSnapshot() !== existing) current.set(existing)
      return existing
    }
    const controller = terminals()
    if (controller === undefined) return undefined
    const occurrence = occurrenceOf(tab)
    // A saved shell can stop existing — an uninstalled Git, a moved PowerShell —
    // and the Host refuses to launch a path it did not report. Falling back to
    // its own default here is what keeps such a tab from failing every time it
    // is opened; once discovery has run, that list is the only truth.
    const known = discovered.getSnapshot()
    const launchable = shellPath === '' || known.length === 0 || known.some(shell => shell.path === shellPath)
    // The claim has to be in place before the view exists: `view` opens its own
    // hold and then reconciles, which drops any hold no tab claims.
    claimed.set(key, { sessionId, tab, ...occurrence })
    syncHolds(true)
    const view = controller.view(
      sessionId,
      occurrence.tabId,
      occurrence.contentId,
      undefined,
      launchable && shellPath !== '' ? shellPath : undefined,
    )
    syncHolds(true)
    views.set(key, view)
    watch(view, key, sessionId)
    current.set(view)
    return view
  }
  /**
   * Ask the Host which shells it can launch, and seed the settings table from
   * them the first time. A shell the Host did not report cannot be started, so
   * the table never offers one.
   * @param sessionId - the Session whose execution environment to ask.
   */
  function discoverShells(sessionId: SessionId): void {
    const controller = terminals()
    if (controller === undefined) return
    discovering?.abort()
    const abort = new AbortController()
    discovering = abort
    void controller.launchShells(sessionId, abort.signal).then((result) => {
      if (abort.signal.aborted) return
      discovered.set(result.shells)
      panel.seedProfiles(result.shells.map(shell => ({
        id: '',
        name: shell.name === '' ? shellNameOf(shell.path) : shell.name,
        shellPath: shell.path,
      })))
    }).catch(() => {
      // A profile whose Host cannot list shells still has the default shell.
    })
  }

  ctx.effect(
    () => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }),
    'sidebar-terminal-idea: dictionaries',
  )

  ctx.effect(() => {
    const unsubscribe = panel.state.subscribe(() => {
      syncHolds()
      reconcileTabs()
    })
    syncHolds()
    return () => {
      unsubscribe()
      discovering?.abort()
      for (const stop of keepers.values()) stop()
      keepers.clear()
      views.clear()
      claimed.clear()
      claimKey = ''
      // Only this panel's claims go; the right sidebar's terminals stay held.
      terminals()?.retainTabs(rightTabs())
    }
  }, 'sidebar-terminal-idea: window holds')

  // The right sidebar writes the shared hold list from its own tabs alone, which
  // drops this panel's holds and ends its Host terminals. Putting the union back
  // has to happen after that write, so it is queued: a microtask runs once every
  // subscriber of the same change has finished.
  ctx.effect(() => {
    let queued = false
    const restore = (): void => {
      if (queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        syncHolds(true)
      })
    }
    const tabs = openTabsOf()
    if (tabs === undefined) return () => {}
    const unsubscribe = tabs.subscribe(restore)
    return () => {
      unsubscribe()
    }
  }, 'sidebar-terminal-idea: shared holds')

  ctx.effect(
    () => ctx.slots.inject('sidebar.button.tail', () => ctx.slots.register({
      name: 'sidebar.button.tail',
      id: BUTTON_ID,
      order: 10,
      label: () => t('button.label'),
      locale: NS,
      inject: () => ({ toggle: panel.toggleTerminal, hooks: { open: openFlag } }),
    }, TerminalButton)),
    'sidebar-terminal-idea: rail button',
  )

  ctx.effect(
    () => ctx.slots.inject('shell.bottom', () => ctx.slots.register({
      name: 'shell.bottom',
      locale: NS,
      inject: () => ({
        panel,
        closeTab: panel.closeTab,
        // A tab moving to another workspace has to give up the terminal it holds
        // in the old one first: the occurrence is unique per Session, so the new
        // Session would refuse to create it and the tab would wait forever.
        releaseTabShell: (tabId: string) => { releaseTabShell(tabId) },
        showGraph: () => panel.showView('graph'),
      }),
      children: {
        'sidebar.terminal.panel': { kind: 'single', scope: 'session-maybe' },
        'sidebar.gitHistory.panel': { kind: 'single', scope: 'session-maybe' },
      },
    }, TerminalPanel)),
    'sidebar-terminal-idea: bottom panel',
  )

  ctx.effect(
    () => ctx.slots.inject('sidebar.terminal.panel', () => ctx.slots.register({
      name: 'sidebar.terminal.panel',
      locale: NS,
      inject: (sessionId) => ({
        sessionId,
        // The tab bar compares every tab against the workspace the panel is
        // showing, and only this seat resolves that Session.
        workspaceRoot: sessionId === undefined ? '' : workspaceOf(sessionId),
        panel,
        ensure,
        recover: recoverTab,
        discover: (id: SessionId) => { if (discovered.getSnapshot().length === 0) discoverShells(id) },
        hooks: { panel: panel.state, terminal: current },
      }),
    }, TerminalBody)),
    'sidebar-terminal-idea: terminal body',
  )

  // The graph reads the workspace of the Session the panel is showing, so it
  // takes the same child seat the terminal does: `shell.bottom` has no Session
  // of its own.
  /**
   * The workspace of one Session.
   * @param id - the Session to look up.
   * @returns its working directory.
   */
  const workspaceOf = (id: SessionId): string => {
    const root = ctx.sessions.list.getSnapshot().byId[id]?.cwd
    if (root === undefined) throw new Error('没有找到这个会话的工作区。')
    return root
  }

  ctx.effect(
    () => ctx.slots.inject('sidebar.gitHistory.panel', () => ctx.slots.register({
      name: 'sidebar.gitHistory.panel',
      locale: NS,
      inject: (sessionId) => ({
        sessionId,
        scan: async (id: SessionId, force: boolean): Promise<GitIndex> => {
          const root = workspaceOf(id)
          // The scan runs on the Host, and a Cordis event raised in this fiber
          // never reaches it: the browser and Host halves are separate fibers.
          // The Host half registers this route for exactly this request, and its
          // reply carries the whole history, so nothing is read back afterwards.
          const query = `root=${encodeURIComponent(root)}${force ? '&force=1' : ''}`
          const response = await fetch(`${SCAN_PATH}?${query}`, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
          })
          if (!response.ok) throw new Error(`扫描失败：Host 返回了 ${response.status}。`)
          const index = parseIndex(await response.text())
          if (index === undefined) throw new Error('扫描结果格式无法识别。')
          return index
        },
        // Drawing another branch is a read: it changes nothing in the working
        // tree, so it takes the same GET-style query the scan does.
        loadBranch: async (id: SessionId, repo: string, rev: string): Promise<GitSnapshot> => {
          const root = workspaceOf(id)
          const query = `root=${encodeURIComponent(root)}&repo=${encodeURIComponent(repo)}`
            + `&rev=${encodeURIComponent(rev)}`
          const response = await fetch(`${BRANCH_PATH}?${query}`, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
          })
          if (!response.ok) throw new Error(`读取分支失败：Host 返回了 ${response.status}。`)
          const snapshot = parseSnapshotText(await response.text())
          if (snapshot === undefined) throw new Error('分支历史格式无法识别。')
          return snapshot
        },
        // The one route that changes the repository, so it carries a body and
        // its answer says what happened rather than only what the history is.
        runAction: async (
          id: SessionId, repo: string, action: GitAction, branch: string, base = '',
        ): Promise<GitActionResult> => {
          const root = workspaceOf(id)
          const response = await fetch(ACTION_PATH, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ root, repo, action, branch, base }),
          })
          const text = await response.text()
          let parsed: unknown
          try {
            parsed = JSON.parse(text)
          } catch {
            throw new Error(`分支操作失败：Host 返回了 ${response.status}。`)
          }
          const result = parsed as Partial<GitActionResult>
          if (typeof result.ok !== 'boolean') {
            throw new Error(`分支操作失败：Host 返回了 ${response.status}。`)
          }
          return { ok: result.ok, message: typeof result.message === 'string' ? result.message : '' }
        },
      }),
    }, GitHistoryBody)),
    'sidebar-git-history: graph body',
  )

  // The shell table belongs to Settings, not to the panel: the panel is the tab
  // strip and the screen, and a command line's location is chosen once rather
  // than per tab.
  ctx.effect(
    () => ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: 'terminal',
      order: 60,
      label: () => t('settings.nav'),
      locale: NS,
      inject: () => {
        const sessionId = visibleSession()
        return {
          sessionId,
          panel,
          discover: (id: SessionId) => { if (discovered.getSnapshot().length === 0) discoverShells(id) },
          hooks: { panel: panel.state, shells: shellsFlag },
        }
      },
    }, TerminalSettingsSection)),
    'sidebar-terminal-idea: settings page',
  )

  // The panel is the frame's bottom seat, not a sidebar body, so no rail
  // handler ever reaches it: the keyboard command is how it opens. A closed
  // panel is revealed with the tabs it kept; an open one grows a tab, which is
  // what pressing the key again should do.
  //
  // The gesture is the stock right sidebar terminal's: that package claims
  // `terminal.new` and the registry refuses two commands on one default, so a
  // load that still mounts it fails this registration. The failure is swallowed
  // here — losing the key is survivable, losing the column is not — and the
  // bundle's patch layer disables that package so the key is this panel's.
  ctx.effect(() => {
    const reveal = (): void => {
      if (panel.state.getSnapshot().open) panel.openDefaultTab()
      else panel.open()
    }
    try {
      return ctx.shortcuts.register({
        id: OPEN_COMMAND,
        label: () => t('shortcut.open'),
        aliases: ['terminal', 'shell', 'panel'],
        defaults: {
          'desktop:macos': { code: 'Backquote', modifiers: ['control'] },
          'desktop:windows': { code: 'Backquote', modifiers: ['control'] },
          'desktop:linux': { code: 'Backquote', modifiers: ['control'] },
          'web:macos': { code: 'Backquote', modifiers: ['control'] },
          'web:windows': { code: 'Backquote', modifiers: ['control'] },
        },
        regions: ['page', 'editable', 'terminal'],
        modals: [],
        resolve: () => ({ status: 'handled', run: reveal }),
      })
    } catch {
      return () => {}
    }
  }, 'sidebar-terminal-idea: shortcut')

  ctx.reflect.provide('sidebarTerminalIdea', { toggle: panel.toggle, showGraph: () => panel.showView('graph'), toggleGraph: panel.toggleGraph, panel } satisfies SidebarTerminalActions)
  return { toggle: panel.toggle, showGraph: () => panel.showView('graph'), toggleGraph: panel.toggleGraph, panel }
}
