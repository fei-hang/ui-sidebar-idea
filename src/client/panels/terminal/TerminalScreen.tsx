/**
 * The xterm surface, drawn by the emulator this plugin bundles: the Host serves
 * one client bundle per package, and reaching a sibling chunk would mean going
 * through `require.async`, which the bundler does not emit for a dynamic import.
 *
 * The view it draws is Session-owned and outlives this component: unmounting
 * detaches the screen and leaves the shell process running, which is what lets
 * the panel close and reopen without losing the terminal.
 *
 * The terminal opens where the Host puts it — the Session's working directory —
 * and this screen neither knows nor changes that: a profile names a command
 * line, not a directory, so nothing is typed on the shell's behalf.
 */
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { TerminalView } from '@deepseek-ai/dsh-api-terminal-controller/client'
import css from './TerminalScreen.module.css'

/** Monospace stack the emulator draws with; it follows the shell's own choice. */
const FONT_STACK = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
const FONT_SIZE = 12
/** Scrollback used until the Session reports its own budget. */
const DEFAULT_SCROLLBACK = 1000
/**
 * How long the box has to hold still before an animated resize is refitted.
 *
 * The panel's open and close are a height transition, so the box changes on
 * every frame of a 260ms slide. Refitting during that rewraps the whole screen
 * on the way down, and each rewrap is a Host round trip — the text visibly
 * reflows inside a box that is still moving. Waiting for the motion to stop
 * instead keeps the previous grid for the length of the slide and refits once,
 * when the edge has arrived. A window resize lands on the same quiet period and
 * costs one refit rather than one per frame. A drag is the exception: the
 * pointer is tracking the edge, so that one refits every frame instead.
 */
const FIT_SETTLE_MS = 120

/**
 * Read one design token from the page, as a resolved colour.
 *
 * The emulator paints its own background rather than showing the box behind it,
 * so it cannot inherit the panel's fill from CSS: the value has to be read out of
 * the theme and handed to the terminal. Custom properties are already substituted
 * at computed-value time, so a token defined as another token arrives as a colour.
 * @param name - the custom property, including its leading dashes.
 * @param fallback - the colour to use when the page does not define it.
 * @returns a CSS colour the emulator can paint.
 */
function token(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback
  // DSH declares its palette tokens on the body (and marks dark mode there),
  // so reading the root element would miss them and always use the fallback.
  const value = window.getComputedStyle(document.body).getPropertyValue(name).trim()
  return value === '' ? fallback : value
}

/**
 * ANSI palette for the light terminal surface.
 *
 * xterm's stock sixteen colours assume a dark background: its bright white,
 * yellow and cyan are nearly invisible on white. These keep the same colour
 * families, darkened for the light theme; every entry clears 4.5:1 against the
 * base surface, so coloured output stays readable.
 */
const LIGHT_ANSI: ITheme = {
  black: '#24292f',
  red: '#cf222e',
  green: '#1a7f37',
  yellow: '#7d4e00',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#57606a',
  brightBlack: '#6e7781',
  brightRed: '#a40e26',
  brightGreen: '#116329',
  brightYellow: '#633c01',
  brightBlue: '#0550ae',
  brightMagenta: '#6639ba',
  brightCyan: '#0e6a73',
  brightWhite: '#424a53',
}

/**
 * The palette the emulator draws with, taken from the page's current theme.
 *
 * The background is the same fill every expanded panel uses, which is what makes
 * the terminal look like part of the sidebar instead of a black rectangle inside
 * it — and it follows a light theme, where a hardcoded black would be unreadable.
 * @returns the theme object to hand to the emulator.
 */
function readTheme(): ITheme {
  const dark = document.body.hasAttribute('data-ds-dark-theme')
  const background = token('--dsh-idea-body-fill', dark ? '#000' : '#fff')
  const foreground = token('--dsw-alias-label-primary', dark ? '#e6e6e6' : '#0f1115')
  const theme: ITheme = {
    background,
    foreground,
    cursor: foreground,
    // The text inside a block cursor, so it stays legible on either fill.
    cursorAccent: background,
    selectionBackground: token('--dsw-alias-interactive-bg-active', 'rgba(88, 166, 255, .3)'),
  }
  // Omitting the colour keys in dark mode lets the emulator restore its stock
  // palette, including when the page switches back from light while mounted.
  if (!dark) Object.assign(theme, LIGHT_ANSI)
  return theme
}

/** Props of one drawn terminal. */
export interface TerminalScreenProps {
  /** The Session's terminal view, already mounted by its owner. */
  readonly view: TerminalView
  /** Accessible name of the emulator's input surface. */
  readonly label: string
  /** Whether the panel holding this screen is open on screen. */
  readonly visible: boolean
}

/**
 * Draw one terminal view and keep the emulator in step with its state.
 * @param props - the view and the input surface's accessible name.
 * @returns the host element the emulator draws into.
 */
export function TerminalScreen({ view, label, visible }: TerminalScreenProps): ReactNode {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const labelRef = useRef(label)
  const revisionRef = useRef(0)
  labelRef.current = label
  const snapshot = useSyncExternalStore(
    (listener) => view.state.subscribe(listener),
    () => view.state.getSnapshot(),
  )

  // The view owns the process; mounting attaches this DOM lifetime to it and
  // detaching leaves the shell running, so closing the panel is not a kill.
  useEffect(() => view.mount(), [view])

  // The caret follows the screen the user is looking at. Both ways of arriving
  // here land on this one effect: a tab switch remounts the screen with the panel
  // already open, and opening a panel that kept its screen flips `visible` on the
  // mount that was already there. Focus is what the textarea needs to take keys,
  // and it is deliberately not tied to `writable`: a shell that is still
  // attaching should already hold the caret, so the first keystroke after it
  // becomes usable is not swallowed by a click.
  useEffect(() => {
    if (!visible) {
      // Closing the panel leaves the textarea in the document at zero height;
      // keeping the caret there would send the next keystrokes to a shell the
      // user can no longer see.
      terminalRef.current?.blur()
      return
    }
    terminalRef.current?.focus()
  }, [visible])

  // Fit the emulator to its box, never past what the Host accepts.
  const fitScreen = (): void => {
    const terminal = terminalRef.current
    const fit = fitRef.current
    if (terminal === null || fit === null) return
    // A closed panel is a zero-height box, and measuring it asks the emulator to
    // fit a grid that does not exist: the Host refuses the degenerate size and
    // the view fails, which its owner reads as a lost process and answers by
    // opening a new one. The screen is simply not measurable while the row is
    // shut, so it keeps the grid it had until the row is on screen again.
    const host = hostRef.current
    if (host === null || host.clientWidth === 0 || host.clientHeight === 0) return
    // A closed panel keeps its screen mounted at zero height, which is not a
    // terminal that lost its process: refusing to measure it here is what keeps
    // the shell — and the scrollback it has written — alive across a close.
    if (host.closest('[data-terminal-panel]')?.hasAttribute('data-terminal-open') !== true) return
    let proposed: { cols: number; rows: number } | undefined
    try {
      proposed = fit.proposeDimensions()
    } catch {
      // A hidden or zero-sized host has no dimensions to propose.
      return
    }
    if (proposed === undefined) return
    const environment = view.state.getSnapshot().environment
    const cols = Math.max(2, Math.min(proposed.cols, environment?.maxCols ?? proposed.cols))
    const rows = Math.max(1, Math.min(proposed.rows, environment?.maxRows ?? proposed.rows))
    if (cols === terminal.cols && rows === terminal.rows) return
    terminal.resize(cols, rows)
    view.resize(cols, rows)
  }

  useLayoutEffect(() => {
    const host = hostRef.current
    if (host === null) return undefined
    const environment = view.state.getSnapshot().environment
    const terminal = new Terminal({
      minimumContrastRatio: 4.5,
      cursorBlink: true,
      fontSize: FONT_SIZE,
      fontFamily: FONT_STACK,
      scrollback: environment?.scrollback ?? DEFAULT_SCROLLBACK,
      theme: readTheme(),
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(host)
    terminal.textarea?.setAttribute('aria-label', labelRef.current)
    terminalRef.current = terminal
    fitRef.current = fit
    const input = terminal.onData((data) => { view.write(data) })
    // A resize observer fires per layout change, and a panel that is animating
    // or being dragged changes layout on every frame. Refitting is not free: a
    // grid reflow plus a resize frame to the Host, and the Host answers each one
    // by repainting the whole screen.
    //
    // Leaving the grid alone for the whole gesture is worse than the cost it
    // saves. The grid is anchored to the top of the screen box, so a box that
    // grows upward drags every line of text up with it: the rows do not rewrap,
    // they slide, and the block of text the user is reading travels the whole
    // distance of the drag. That is what reads as the screen swimming.
    //
    // So the grid follows the box instead, one refit per animation frame while
    // the pointer is down. Rows are added and removed at the bottom, the prompt
    // stays on the last line, and the text the user is reading holds still
    // against the window. One refit per frame is also the most the Host can be
    // asked for without queueing frames it cannot keep up with.
    //
    // Every other resize — the open/close slide, a window resize — is refitted
    // once after the box has been still for FIT_SETTLE_MS. Those are animations
    // the user is not tracking with a pointer, so the grid can wait for them to
    // finish instead of chasing every frame.
    const panel = host.closest('[data-terminal-panel]')
    let timer: number | null = null
    let frame: number | null = null
    const run = (): void => {
      frame = null
      fitScreen()
    }
    const schedule = (): void => {
      if (panel?.hasAttribute('data-dragging') === true) {
        // One refit per frame, coalesced: a burst of observer reports inside a
        // single frame must not become a burst of Host round trips.
        if (timer !== null) {
          window.clearTimeout(timer)
          timer = null
        }
        if (frame === null) frame = window.requestAnimationFrame(run)
        return
      }
      if (frame !== null) {
        window.cancelAnimationFrame(frame)
        frame = null
      }
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        fitScreen()
      }, FIT_SETTLE_MS)
    }
    const observer = new ResizeObserver(() => { schedule() })
    observer.observe(host)
    // The release of a drag does not resize the box: the last pointermove
    // already wrote that height, so the observer stays silent. Watching the
    // drag flag itself gives the release its own refit, which is the one that
    // lands on the final height.
    const dragWatch = panel === null
      ? null
      : new MutationObserver(() => {
        if (panel.hasAttribute('data-dragging')) return
        schedule()
      })
    dragWatch?.observe(panel as Element, { attributes: true, attributeFilter: ['data-dragging'] })
    // The emulator holds the colours it was created with, so a theme switch has
    // to be pushed back in. The page announces one by rewriting the root
    // element's attributes; the system's own light/dark preference is the other
    // way the tokens can change underneath a mounted screen.
    const repaint = (): void => { terminal.options.theme = readTheme() }
    const themeWatch = new MutationObserver(repaint)
    const themeAttributes = [
      'class', 'style', 'data-theme', 'data-color-scheme',
      'data-ds-dark-theme', 'data-ds-theme-source',
    ]
    for (const element of [document.documentElement, document.body]) {
      themeWatch.observe(element, { attributes: true, attributeFilter: themeAttributes })
    }
    const scheme = window.matchMedia('(prefers-color-scheme: dark)')
    scheme.addEventListener('change', repaint)
    fitScreen()
    return () => {
      observer.disconnect()
      dragWatch?.disconnect()
      themeWatch.disconnect()
      scheme.removeEventListener('change', repaint)
      if (timer !== null) window.clearTimeout(timer)
      input.dispose()
      terminalRef.current = null
      fitRef.current = null
      terminal.dispose()
    }
    // Rebuilding the emulator is only ever right for a different view; the
    // label is read through a ref so a locale change does not lose the screen.
  }, [view])

  // One screen write at a time: the view releases the next frame only after
  // the emulator reports it parsed the previous one.
  useLayoutEffect(() => {
    const terminal = terminalRef.current
    if (terminal === null) return
    terminal.options.disableStdin = !snapshot.writable
    const render = snapshot.render
    if (render === undefined) return
    if (render.revision <= revisionRef.current) return
    revisionRef.current = render.revision
    const frame = render.frame
    if (frame.type === 'snapshot') {
      terminal.reset()
      const info = snapshot.info
      if (info !== undefined) terminal.resize(info.cols, info.rows)
      terminal.write(frame.screen, () => { view.acknowledge(render.revision) })
      return
    }
    terminal.write(frame.data, () => { view.acknowledge(render.revision) })
  }, [snapshot, view])

  return <div ref={hostRef} className={css.screen} data-terminal-screen="" />
}
