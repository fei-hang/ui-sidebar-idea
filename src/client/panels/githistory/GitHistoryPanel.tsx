/**
 * The interactive git-history graph, drawn natively in React.
 *
 * The picture is the same one the original standalone page drew, but the data is
 * real: the Host scans the workspace for repositories, runs git in each of them,
 * and answers with their history. This component receives those repositories
 * as props and draws the one that is selected.
 *
 * The branch column is a view switch, not a checkout. Picking a branch asks the
 * Host for that branch's commits and draws them in place; HEAD, the index and
 * the working tree are untouched. Only the branch menu — right-click, on a
 * branch that is not checked out — runs git commands that change anything.
 */
import {
  useMemo, useRef, useState,
  type ComponentProps, type ComponentType, type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react'
import { Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { GitRepository } from './snapshot.ts'
import css from './GitHistoryPanel.module.css'

/** One commit, as the Host read it from `git log`. */
export interface GitCommit {
  /** Full object id. */
  readonly id: string
  /** Parent ids, first parent first. */
  readonly parents: readonly string[]
  /** Subject line. */
  readonly msg: string
  /** Author name. */
  readonly author: string
  /** Author date, `YYYY-MM-DD HH:mm`. */
  readonly date: string
  /** Branches and tags pointing at this commit. */
  readonly refs: readonly string[]
}

/** One branch of the repository, local or remote-tracking. */
export interface GitBranch {
  /** Branch name: `main` locally, `origin/main` for a remote-tracking branch. */
  readonly name: string
  /** Whether this is a remote-tracking branch rather than one of the repository's own. */
  readonly remote: boolean
  /** Whether HEAD is on this branch right now. */
  readonly current: boolean
  /** Commits this branch has that its upstream does not. */
  readonly ahead: number
  /** Commits its upstream has that this branch does not. */
  readonly behind: number
}

/** The snapshot the Host published for one repository. */
export interface GitSnapshot {
  /** Working directory the history was read from. */
  readonly root: string
  /** Current branch, or a short hash when HEAD is detached. */
  readonly head: string
  /** The revision whose commits these are. */
  readonly rev: string
  /** Local and remote branches, current branch first. */
  readonly branches: readonly GitBranch[]
  /** Commits, newest first. */
  readonly commits: readonly GitCommit[]
  /** When this snapshot was taken, ISO 8601. */
  readonly takenAt: string
}

/** One branch operation the menu can run. */
export type GitAction = 'checkout' | 'update' | 'create'

/** What one branch operation answered. */
export interface GitActionResult {
  /** Whether git accepted the operation. */
  readonly ok: boolean
  /** What happened, in a line the panel shows. */
  readonly message: string
}

/** Row height, node radius, and lane pitch, in pixels. */
const ROW_H = 38
const R = 6
const LANE_W = 20
/**
 * Widest the lane column may get before it scrolls sideways. A busy repository
 * can open dozens of lanes at once; without this cap the column would take over
 * the panel and squeeze the commit list and the detail pane out of view.
 */
const MAX_GRAPH_WIDTH = 480
/**
 * Default lane column: the left gutter plus three lane pitches, stopping just
 * before a fourth node would peek in at the right edge.
 */
const DEFAULT_GRAPH_WIDTH = 16 + 3 * LANE_W - 8
/** Narrowest lane column that still shows one lane with its gutter. */
const MIN_GRAPH_WIDTH = 60
/** Default and narrowest widths of the repository, branch and detail columns. */
const DEFAULT_REPOS_WIDTH = 160
const DEFAULT_BRANCHES_WIDTH = 150
const DEFAULT_DETAIL_WIDTH = 300
const MIN_SIDE_WIDTH = 100
const MAX_SIDE_WIDTH = 320
const MIN_DETAIL_WIDTH = 180
const MAX_DETAIL_WIDTH = 600

/**
 * A stable colour per branch, picked from the name so new branches get one too.
 * The palette is resolved by CSS so light and dark can keep their own inks;
 * SVG presentation attributes do not resolve var(), so the graph hands these
 * names to the node through its style.
 */
const PALETTE = Array.from({ length: 8 }, (_, index) => `var(--dsh-git-branch-${index})`)

/**
 * Pick a branch's colour.
 * @param branch - branch name.
 * @param order - position in the sorted branch list, used to spread the palette.
 * @returns a CSS colour.
 */
function colorOf(branch: string, order: number): string {
  if (branch === 'main' || branch === 'master') return PALETTE[0] as string
  // An unknown branch has no order; wrap it into the palette rather than
  // indexing with -1, which would yield `undefined` and paint the node black.
  const slot = ((order % PALETTE.length) + PALETTE.length) % PALETTE.length
  return PALETTE[slot] as string
}

/**
 * The local name a remote-tracking branch would have.
 *
 * A remote-tracking branch is `origin/topic`, and checking it out creates the
 * local branch `topic`; this is how the menu knows whether that local branch
 * already exists.
 * @param branch - a branch entry.
 * @returns the name the branch carries in the local list.
 */
function localNameOf(branch: GitBranch): string {
  if (!branch.remote) return branch.name
  const slash = branch.name.indexOf('/')
  return slash === -1 ? branch.name : branch.name.slice(slash + 1)
}

/** A point in client (viewport) coordinates, as a pointer reports it. */
interface PointerAnchor {
  readonly x: number
  readonly y: number
}

/**
 * The host's `Menu` anchors a pointer-opened menu with `anchorPoint`, the
 * replacement for the retired `getAnchorRect`. The primitives build this
 * package compiles against predates that prop, so the widened alias below adds
 * it to the prop type; the component itself is the same runtime export.
 */
const PointMenu = Menu as ComponentType<
  ComponentProps<typeof Menu> & { readonly anchorPoint?: PointerAnchor | undefined }
>

/** The branch menu that is open, and where the pointer opened it. */
interface MenuState {
  readonly at: PointerAnchor
  readonly branch: GitBranch
}

/**
 * A question the panel has to ask before running anything.
 *
 * Two situations need one: checking out a remote branch whose local counterpart
 * already exists (switch to it, or update it first), and creating a branch,
 * which needs a name.
 */
type Prompt =
  | { readonly kind: 'remote'; readonly local: string; readonly remote: string }
  | { readonly kind: 'create'; readonly from: string }

/** The line the panel shows after an operation, or when one failed. */
interface Notice {
  readonly ok: boolean
  readonly message: string
}

/** What the panel is given. */
export interface GitHistoryPanelProps {
  /** Repositories the Host found, each with the history it read. */
  readonly repos: readonly GitRepository[]
  /** Whether a read is in flight. */
  readonly loading: boolean
  /** Why the index could not be read, when it could not. */
  readonly error: string | undefined
  /** Scan the workspace again. */
  readonly onRefresh: () => void
  /**
   * Read one branch's history without checking it out.
   * @param repo - repository path relative to the workspace.
   * @param rev - branch to read.
   * @returns that branch's snapshot.
   */
  readonly loadBranch: (repo: string, rev: string) => Promise<GitSnapshot>
  /**
   * Run one branch operation in the repository.
   * @param repo - repository path relative to the workspace.
   * @param action - the operation to run.
   * @param branch - branch to act on, or the new branch's name.
   * @param base - branch a new branch starts from; the checked-out one when omitted.
   * @returns whether it worked, with the line to show.
   */
  readonly runAction: (
    repo: string, action: GitAction, branch: string, base?: string,
  ) => Promise<GitActionResult>
}

/**
 * Assign a lane to every commit, the way a desktop git log does.
 *
 * One "tip" is kept per lane: the parent that lane is waiting to draw next.
 *
 * - Lane 0 belongs to the branch being drawn. Its tip and its whole first-parent
 *   chain stay in the far-left column as one continuous line.
 * - A commit continues the lane that was waiting for it and hands that lane to
 *   its first parent. Extra parents either reuse a lane already waiting for
 *   them or open the leftmost free one.
 * - Lanes that lose their tip are compacted left immediately, so freed columns
 *   are reused instead of leaving holes, and the graph stays narrow the way
 *   IntelliJ's log does.
 * @param commits - newest first; every parent appears after its children.
 * @param rev - branch whose tip owns lane 0.
 * @returns each commit's lane and the highest lane in use.
 */
function assignLanes(commits: readonly GitCommit[], rev: string): { lanes: Map<string, number>; max: number } {
  const byId = new Map(commits.map(commit => [commit.id, commit]))
  const first = commits.find(commit => commit.refs.some(ref => ref === rev)) ?? commits[0]
  const lanes = new Map<string, number>()
  if (first === undefined) return { lanes, max: 0 }
  // The first-parent chain of the drawn branch. Those commits own lane 0,
  // whatever other branch happens to run through them.
  const mainline = new Set<string>()
  for (let cur: string | undefined = first.id; cur !== undefined && byId.has(cur);) {
    mainline.add(cur)
    cur = byId.get(cur)?.parents[0]
  }
  /** The commit each lane expects next; null on a free lane. */
  const tips: (string | null)[] = [first.id]
  /** First free column at or after `from`; appends when the row is full. */
  const claim = (from: number): number => {
    for (let index = from; index < tips.length; index += 1) {
      if (tips[index] === null) return index
    }
    tips.push(null)
    return tips.length - 1
  }
  /** Slide every lane left over a free column; lane 0 stays while the branch runs. */
  const compact = (protectZero: boolean): void => {
    for (let index = protectZero ? 1 : 0; index + 1 < tips.length; index += 1) {
      const next = tips[index + 1]
      if (tips[index] !== null || next === null || next === undefined) continue
      tips[index] = next
      tips[index + 1] = null
    }
    while (tips.length > 0 && tips[tips.length - 1] === null) tips.pop()
  }
  for (const commit of commits) {
    const isMainline = mainline.has(commit.id)
    let lane = tips.indexOf(commit.id)
    if (isMainline) {
      // Whatever lane was pointing here, the drawn branch is in lane 0.
      if (lane !== 0) {
        if (lane > 0) tips[lane] = null
        tips[0] = commit.id
        lane = 0
      }
    } else if (lane === -1) {
      lane = claim(mainline.size > 0 ? 1 : 0)
      tips[lane] = commit.id
    }
    // Another lane waiting for the same commit is a fork closing here.
    for (let index = 0; index < tips.length; index += 1) {
      if (index !== lane && tips[index] === commit.id) tips[index] = null
    }
    tips[lane] = null
    lanes.set(commit.id, lane)
    mainline.delete(commit.id)
    // Only parents inside the loaded window can be drawn; a truncated history
    // stops here and the lane is simply released.
    const parents = commit.parents.filter(parent => byId.has(parent))
    const firstParent = parents[0]
    if (firstParent !== undefined) tips[lane] = firstParent
    for (const parent of parents.slice(1)) {
      if (tips.includes(parent)) continue
      const slot = claim(mainline.size > 0 ? 1 : 0)
      tips[slot] = parent
    }
    compact(mainline.size > 0)
  }
  return { lanes, max: Math.max(0, ...lanes.values()) }
}

/**
 * Draw the git-history graph.
 * @param props - the repositories the Host found, the branch routes, and the loading state.
 * @returns the repository list, the branch list, the graph, the commit list and the detail pane.
 */
export function GitHistoryPanel({
  repos, loading, error, onRefresh, loadBranch, runAction,
}: GitHistoryPanelProps): ReactNode {
  const [pickedRepo, setPickedRepo] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  // Which branch the graph is drawing. Null means "the checked-out branch",
  // which is the snapshot the scan already carries.
  const [viewBranch, setViewBranch] = useState<string | null>(null)
  const [branchSnapshot, setBranchSnapshot] = useState<GitSnapshot | null>(null)
  const [loadingRev, setLoadingRev] = useState<string | null>(null)
  const [localOpen, setLocalOpen] = useState(true)
  const [remoteOpen, setRemoteOpen] = useState(false)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [promptName, setPromptName] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busy, setBusy] = useState(false)
  // Column widths are owned here because the splitters between them are this
  // panel's own gesture; nothing outside needs to read them.
  const [reposWidth, setReposWidth] = useState(DEFAULT_REPOS_WIDTH)
  const [branchesWidth, setBranchesWidth] = useState(DEFAULT_BRANCHES_WIDTH)
  const [graphSize, setGraphSize] = useState(DEFAULT_GRAPH_WIDTH)
  const [detailWidth, setDetailWidth] = useState(DEFAULT_DETAIL_WIDTH)
  const [resizing, setResizing] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  // The branch the newest read was asked for. Clicks land faster than git
  // answers, so a slower reply for a branch the reader already left is dropped
  // instead of flashing its history over the one on screen.
  const wanted = useRef<string | null>(null)

  /**
   * Move the picture to the list's offset without a React render.
   *
   * The list can hold thousands of rows; going through state made every scroll
   * event re-render all of them plus every path and node, so the graph followed
   * the wheel a frame or more behind. Writing the transform straight to the SVG
   * keeps the two in step even during a fast flick.
   * @param top - the list's current scrollTop, in pixels.
   */
  const syncGraph = (top: number): void => {
    const svg = svgRef.current
    if (svg !== null) svg.style.transform = `translateY(` + String(-top) + `px)`
  }

  const active = repos.find(entry => entry.root === pickedRepo) ?? repos[0]
  const snapshot = active?.snapshot
  const head = snapshot?.head ?? ''
  // A branch equal to the checked-out one is already in the scan's answer, so
  // it needs no second read and no second copy of the same history.
  const activeRev = viewBranch !== null && viewBranch !== head ? viewBranch : null
  const shown = activeRev !== null && branchSnapshot?.rev === activeRev ? branchSnapshot : snapshot
  const commits = useMemo(() => shown?.commits ?? [], [shown])
  const branchList = useMemo(() => shown?.branches ?? [], [shown])
  const drawnRev = shown?.rev ?? head
  const { lanes, max } = useMemo(() => assignLanes(commits, drawnRev), [commits, drawnRev])
  const indexOf = useMemo(() => new Map(commits.map((commit, index) => [commit.id, index])), [commits])
  const branchNames = useMemo(() => branchList.map(branch => branch.name), [branchList])
  const localBranches = useMemo(() => branchList.filter(branch => !branch.remote), [branchList])
  const remoteBranches = useMemo(() => branchList.filter(branch => branch.remote), [branchList])

  const selected = picked !== null && indexOf.has(picked) ? picked : commits[0]?.id ?? null
  const laneWidth = 16 + (max + 1) * LANE_W + 16
  const graphHeight = commits.length * ROW_H
  const xOf = (id: string): number => 16 + (lanes.get(id) ?? 0) * LANE_W
  const yOf = (id: string): number => (indexOf.get(id) ?? 0) * ROW_H + ROW_H / 2
  const branchColor = (commit: GitCommit): string => {
    // Only a commit a branch/tag points at has a branch colour of its own. A
    // plain commit has no refs, so it takes its lane's colour: otherwise the
    // lookup falls through to an undefined palette entry and paints it black.
    const name = commit.refs.find(ref => branchNames.includes(ref))
    if (name !== undefined) return colorOf(name, branchNames.indexOf(name))
    return PALETTE[(lanes.get(commit.id) ?? 0) % PALETTE.length] as string
  }

  /**
   * The path from one commit down to its parent, rounding the corner where it
   * changes lane so a branch reads as a branch.
   * @param parent - the older commit.
   * @param child - the newer commit the edge leaves from.
   * @returns the SVG path.
   */
  const pathOf = (parent: string, child: string): string => {
    const x1 = xOf(parent)
    const y1 = yOf(parent)
    const x2 = xOf(child)
    const y2 = yOf(child)
    if (Math.abs(x1 - x2) < 1) return `M` + String(x1) + `,` + String(y1) + ` L` + String(x2) + `,` + String(y2)
    const sx = x2 > x1 ? 1 : -1
    const sy = y2 > y1 ? 1 : -1
    const r = Math.min(10, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2)
    const ym = (y1 + y2) / 2
    return `M` + String(x1) + `,` + String(y1) + ` L` + String(x1) + `,` + String(ym - sy * r)
      + ` Q` + String(x1) + `,` + String(ym) + ` ` + String(x1 + sx * r) + `,` + String(ym)
      + ` L` + String(x2 - sx * r) + `,` + String(ym) + ` Q` + String(x2) + `,` + String(ym)
      + ` ` + String(x2) + `,` + String(ym + sy * r) + ` L` + String(x2) + `,` + String(y2)
  }

  // A parent outside the loaded window has no row to land on: drawing it would
  // send a line back to the top of the graph, so only edges inside the window
  // are kept.
  const edges = commits.flatMap(commit => commit.parents
    .filter(parent => indexOf.has(parent))
    .map((parent, order) => ({
      key: parent + `>` + commit.id + `-` + String(order),
      d: pathOf(parent, commit.id),
      color: branchColor(commit),
      weight: order > 0 ? 2.5 : 2,
    })))

  /**
   * Switch to another repository, dropping everything that belonged to the old one.
   * @param root - the repository's path inside the workspace.
   */
  const pickRepo = (root: string): void => {
    wanted.current = null
    setPickedRepo(root)
    setPicked(null)
    setHovered(null)
    setViewBranch(null)
    setBranchSnapshot(null)
    setLoadingRev(null)
    setMenu(null)
    setNotice(null)
    if (listRef.current !== null) listRef.current.scrollTop = 0
    syncGraph(0)
  }

  /**
   * Draw another branch's history, without checking it out.
   * @param branch - the branch whose commits to draw.
   */
  const openBranch = (branch: GitBranch): void => {
    if (branch.current) {
      wanted.current = null
      setViewBranch(null)
      setPicked(null)
      return
    }
    if (viewBranch === branch.name) return
    wanted.current = branch.name
    setViewBranch(branch.name)
    setPicked(null)
    setHovered(null)
    setNotice(null)
    setLoadingRev(branch.name)
    if (listRef.current !== null) listRef.current.scrollTop = 0
    syncGraph(0)
    void loadBranch(active?.root ?? '', branch.name).then((next) => {
      if (wanted.current !== branch.name) return
      setBranchSnapshot(next)
      setLoadingRev(null)
    }).catch((reason: unknown) => {
      if (wanted.current !== branch.name) return
      setLoadingRev(null)
      setViewBranch(null)
      setNotice({ ok: false, message: reason instanceof Error ? reason.message : String(reason) })
    })
  }

  /**
   * Run one operation, then read the repository again: the working tree it just
   * changed is what the graph draws.
   * @param action - the operation to run.
   * @param branch - branch to act on, or the new branch's name.
   * @param base - branch a new branch starts from.
   */
  const act = (action: GitAction, branch: string, base = ''): void => {
    setBusy(true)
    setNotice(null)
    void runAction(active?.root ?? '', action, branch, base).then((result) => {
      setBusy(false)
      setNotice({ ok: result.ok, message: result.message })
      if (!result.ok) return
      setViewBranch(null)
      setBranchSnapshot(null)
      onRefresh()
    }).catch((reason: unknown) => {
      setBusy(false)
      setNotice({ ok: false, message: reason instanceof Error ? reason.message : String(reason) })
    })
  }

  /**
   * Answer the open question.
   * @param id - the choice the reader made; `cancel` closes it.
   */
  const resolvePrompt = (id: string): void => {
    const asked = prompt
    setPrompt(null)
    if (asked === null || id === 'cancel') return
    if (asked.kind === 'remote') {
      if (id === 'update') act('update', asked.local)
      else act('checkout', asked.local)
      return
    }
    const name = promptName.trim()
    if (name === '') {
      setNotice({ ok: false, message: '分支名不能为空。' })
      return
    }
    act('create', name, asked.from)
  }

  /**
   * Drag one column boundary. The pointer is followed on the window, so a fast
   * drag that leaves the five-pixel handle still resizes instead of sticking.
   * @param kind - which column the handle controls.
   * @param event - the press that started the drag.
   */
  const startResize = (
    kind: 'repos' | 'branches' | 'graph' | 'detail',
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    event.preventDefault()
    const startX = event.clientX
    const start = kind === 'repos'
      ? reposWidth
      : kind === 'branches'
        ? branchesWidth
        : kind === 'graph'
          ? graphSize
          : detailWidth
    // Leave at least a little room for the flexible commit list; a column that
    // can swallow the whole panel is not a useful boundary.
    const panelWidth = rootRef.current?.clientWidth ?? window.innerWidth
    const limit = Math.max(240, Math.round(panelWidth * 0.6))
    const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))
    setResizing(kind)
    const move = (moveEvent: PointerEvent): void => {
      const delta = moveEvent.clientX - startX
      if (kind === 'repos') setReposWidth(clamp(start + delta, MIN_SIDE_WIDTH, MAX_SIDE_WIDTH))
      else if (kind === 'branches') setBranchesWidth(clamp(start + delta, MIN_SIDE_WIDTH, MAX_SIDE_WIDTH))
      else if (kind === 'graph') setGraphSize(clamp(start + delta, MIN_GRAPH_WIDTH, Math.min(MAX_GRAPH_WIDTH, limit)))
      else setDetailWidth(clamp(start - delta, MIN_DETAIL_WIDTH, Math.min(MAX_DETAIL_WIDTH, limit)))
    }
    const end = (): void => {
      setResizing(null)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  /**
   * One vertical gutter that resizes the column on its left.
   * @param kind - the column the handle controls.
   * @param label - what the separator is called for a screen reader.
   * @returns the handle.
   */
  const splitter = (
    kind: 'repos' | 'branches' | 'graph' | 'detail',
    label: string,
  ): ReactNode => (
    <div
      className={css.splitter}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      onPointerDown={(event) => { startResize(kind, event) }}
    />
  )

  if (loading) {
    return <div className={css.state}>正在扫描工作区前三层的 Git 仓库…</div>
  }
  if (error !== undefined) {
    return (
      <div className={css.state}>
        <span>{error}</span>
        <button type="button" className={css.retry} onClick={onRefresh}>重试</button>
      </div>
    )
  }
  if (repos.length === 0) {
    return (
      <div className={css.state}>
        <span>扫描完成：工作区前三层里没有 Git 仓库，或仓库里还没有任何提交。</span>
        <button type="button" className={css.retry} onClick={onRefresh}>重新扫描</button>
      </div>
    )
  }
  if (snapshot === undefined) {
    return (
      <div className={css.state}>
        <span>没有读到这个仓库的历史。</span>
        <button type="button" className={css.retry} onClick={onRefresh}>重新扫描</button>
      </div>
    )
  }

  const detail = commits.find(commit => commit.id === selected)
  const drawingBranch = activeRev !== null

  /**
   * One row of the branch column.
   * @param branch - the branch to draw.
   * @returns the row, with its current marker and its drift from upstream.
   */
  const branchRow = (branch: GitBranch): ReactNode => {
    const activeRow = drawingBranch ? branch.name === activeRev : branch.current
    const localExists = branch.remote
      && branchList.some(entry => !entry.remote && entry.name === localNameOf(branch))
    return (
      <button
        key={branch.name}
        type="button"
        className={activeRow ? css.branchRow + ' ' + css.branchRowActive : css.branchRow}
        title={branch.remote && localExists
          ? branch.name + '（本地已有 ' + localNameOf(branch) + '）'
          : branch.name}
        onClick={() => { openBranch(branch) }}
        onContextMenu={(event) => {
          event.preventDefault()
          // Every branch answers a right-click, the checked-out one included: it
          // has no checkout of its own, but it is the one branch a reader most
          // often wants to update or branch off.
          setMenu({ at: { x: event.clientX, y: event.clientY }, branch })
        }}
      >
        <span className={css.dot} style={{ background: colorOf(branch.name, branchNames.indexOf(branch.name)) }} />
        <span className={css.branchName}>{branch.name}</span>
        {(branch.current || branch.ahead > 0 || branch.behind > 0) && (
          <span className={css.tags}>
            {branch.current && <span className={css.current} title="当前分支">●</span>}
            {branch.ahead > 0 && <span className={css.badgeUp} title={'领先上游 ' + String(branch.ahead) + ' 个提交'}>↑{branch.ahead}</span>}
            {branch.behind > 0 && <span className={css.badgeDown} title={'落后上游 ' + String(branch.behind) + ' 个提交'}>↓{branch.behind}</span>}
          </span>
        )}
      </button>
    )
  }

  // The checked-out branch stays at the top of the local group whatever the sort
  // order was, so the one row the reader looks for is always in the same place.
  const orderedLocal = [...localBranches].sort((left, right) => {
    if (left.current !== right.current) return left.current ? -1 : 1
    return left.name.localeCompare(right.name)
  })

  // Every row offers only what it can actually do: the checked-out branch has
  // nothing to check out, a remote branch already lands on its newest commit
  // when it is checked out, and the branch a new one starts from is the row the
  // reader clicked rather than a fixed "current branch".
  const menuItems: MenuEntry[] = menu === null
    ? []
    : [
      ...(menu.branch.current
        ? []
        : [{ id: 'checkout', label: menu.branch.remote ? '签出（建立本地分支）' : '签出' }]),
      ...(menu.branch.remote
        ? []
        : [{ id: 'update', label: menu.branch.current ? '更新（rebase）' : '签出并更新（rebase）' }]),
      { type: 'separator', id: 'separator-create' },
      { id: 'create', label: '从 ' + menu.branch.name + ' 新建分支并签出' },
    ]

  return (
    <div className={css.root} ref={rootRef} data-resizing={resizing ?? undefined}>
      <div className={css.repos} style={{ width: reposWidth }} aria-label="仓库">
        <div className={css.sectionTitle}>仓库 ({repos.length})</div>
        {repos.map(entry => (
          <button
            key={entry.root === '' ? '.' : entry.root}
            type="button"
            className={entry === active ? css.repoRow + ' ' + css.repoRowActive : css.repoRow}
            title={entry.root === '' ? '工作区根目录' : entry.root}
            onClick={() => { pickRepo(entry.root) }}
          >
            <span className={css.repoName}>{entry.name}</span>
            <span className={css.repoHead}>{entry.snapshot.head}</span>
          </button>
        ))}
      </div>
      {splitter('repos', '调整仓库列表宽度')}

      <div className={css.branches} style={{ width: branchesWidth }} aria-label="分支">
        <div className={css.sectionTitle}>分支</div>
        <button
          type="button"
          className={css.groupHeader}
          aria-expanded={localOpen}
          onClick={() => { setLocalOpen(value => !value) }}
        >
          <span className={localOpen ? css.chevron + ' ' + css.chevronOpen : css.chevron} aria-hidden="true">›</span>
          {'本地分支 (' + String(orderedLocal.length) + ')'}
        </button>
        {localOpen && orderedLocal.map(branchRow)}
        <button
          type="button"
          className={css.groupHeader}
          aria-expanded={remoteOpen}
          onClick={() => { setRemoteOpen(value => !value) }}
        >
          <span className={remoteOpen ? css.chevron + ' ' + css.chevronOpen : css.chevron} aria-hidden="true">›</span>
          {'远程分支 (' + String(remoteBranches.length) + ')'}
        </button>
        {remoteOpen && remoteBranches.map(branchRow)}
        {remoteOpen && remoteBranches.length === 0 && <div className={css.groupEmpty}>没有远程分支</div>}
        {drawingBranch && (
          <button
            type="button"
            className={css.backToCurrent}
            onClick={() => { setViewBranch(null); setPicked(null) }}
          >
            {'回到当前分支 ' + head}
          </button>
        )}
      </div>
      {splitter('branches', '调整分支列表宽度')}

      <div
        className={css.graph}
        style={{ width: graphSize }}
        onWheel={(event) => {
          // The graph is only a picture of the list. A wheel over it scrolls the
          // commits, otherwise the wide, mostly empty lane area swallows the
          // gesture and the panel looks frozen.
          const list = listRef.current
          if (list !== null && event.deltaY !== 0) {
            list.scrollTop += event.deltaY
            syncGraph(list.scrollTop)
          }
        }}
      >
        <svg ref={svgRef} width={laneWidth} height={graphHeight} aria-hidden="true">
          {edges.map(edge => (
            <path key={edge.key} d={edge.d} style={{ fill: 'none', stroke: edge.color }} strokeWidth={edge.weight} opacity={0.75} />
          ))}
          {commits.map(commit => (
            <circle
              key={commit.id}
              cx={xOf(commit.id)}
              cy={yOf(commit.id)}
              r={R}
              style={{
                fill: branchColor(commit),
                stroke: selected === commit.id
                  ? 'var(--dsw-alias-brand-primary)'
                  : hovered === commit.id
                    ? 'var(--dsw-alias-label-primary)'
                    : 'var(--dsh-idea-body-fill, var(--dsw-alias-bg-base))',
              }}
              // The ring is drawn from the theme too: an accent for the selected
              // commit, the primary label for the hovered one, and the panel's own
              // surface for the rest, so a node never shows a dark halo on a light
              // theme.
              strokeWidth={selected === commit.id || hovered === commit.id ? 3 : 2}
            />
          ))}
        </svg>
      </div>
      {splitter('graph', '调整泳道宽度')}

      <div className={css.list} ref={listRef} onScroll={(event) => { syncGraph(event.currentTarget.scrollTop) }}>
        {loadingRev !== null
          ? <div className={css.state}>{'正在读取 ' + loadingRev + ' 的历史…'}</div>
          : commits.map(commit => (
            <button
              key={commit.id}
              type="button"
              className={commit.id === selected ? css.row + ' ' + css.rowSelected : commit.id === hovered ? css.row + ' ' + css.rowHover : css.row}
              onMouseEnter={() => { setHovered(commit.id) }}
              onMouseLeave={() => { setHovered(null) }}
              onClick={() => { setPicked(commit.id) }}
            >
              <span className={css.message}>
                <span className={css.hash}>
                  {commit.id.slice(0, 8)}
                  {commit.refs.length > 0 ? ' [' + commit.refs.join(' ') + ']' : ''}
                </span>
                {commit.msg}
              </span>
              <span className={css.author}>{commit.author}</span>
              <span className={css.date}>{commit.date}</span>
            </button>
          ))}
      </div>
      {splitter('detail', '调整详情宽度')}

      <aside className={css.detail} style={{ width: detailWidth }}>
        {detail === undefined
          ? <p className={css.placeholder}>点击任意提交查看详情</p>
          : (
            <>
              <h3 className={css.detailTitle}>提交详情</h3>
              <div className={css.detailHash}>{detail.id}</div>
              <div className={css.detailMeta}>{detail.author} · {detail.date}<br />{detail.msg}</div>
              <div className={css.detailSection}>父提交 ({detail.parents.length})</div>
              {detail.parents.map(parent => (
                <div key={parent} className={css.fileRow}>
                  <span className={css.fileName}>{parent.slice(0, 8)}</span>
                </div>
              ))}
              <div className={css.detailSection}>引用</div>
              {detail.refs.length === 0
                ? <div className={css.fileRow}><span className={css.fileName}>（无）</span></div>
                : detail.refs.map(ref => (
                  <div key={ref} className={css.fileRow}><span className={css.fileName}>{ref}</span></div>
                ))}
            </>
          )}
      </aside>

      <PointMenu
        open={menu !== null}
        anchor={null}
        items={menuItems}
        anchorPoint={menu?.at}
        onSelect={(id) => {
          const target = menu?.branch ?? null
          setMenu(null)
          if (target === null) return
          const local = localNameOf(target)
          if (id === 'checkout') {
            // A remote branch that already has a local branch is ambiguous: the
            // local one may be behind, so the reader is asked instead of guessed.
            if (target.remote && branchList.some(entry => !entry.remote && entry.name === local)) {
              setPrompt({ kind: 'remote', local, remote: target.name })
              return
            }
            act('checkout', target.name)
            return
          }
          if (id === 'update') {
            act('update', target.name)
            return
          }
          if (id === 'create') {
            setPromptName('')
            setPrompt({ kind: 'create', from: target.name })
          }
        }}
        onClose={() => { setMenu(null) }}
        align="start"
        side="bottom"
        portal
        contextual
        autoFocus
      />

      {prompt !== null && (
        <div className={css.backdrop} role="presentation" onClick={() => { resolvePrompt('cancel') }}>
          <div
            className={css.dialog}
            role="dialog"
            aria-modal="true"
            aria-label={prompt.kind === 'remote' ? '本地已有这个分支' : '新建分支'}
            onClick={(event) => { event.stopPropagation() }}
          >
            <div className={css.dialogTitle}>
              {prompt.kind === 'remote' ? '本地已有这个分支' : '新建分支'}
            </div>
            <div className={css.dialogText}>
              {prompt.kind === 'remote'
                ? '本地已经有 ' + prompt.local + '，它是 ' + prompt.remote + ' 的本地分支。先把它更新到最新再签出吗？'
                : '从 ' + prompt.from + ' 建立新分支并签出，工作区会跟着切换过去。'}
            </div>
            {prompt.kind === 'create' && (
              <input
                className={css.dialogInput}
                value={promptName}
                autoFocus
                spellCheck={false}
                aria-label="新分支名"
                onChange={(event) => { setPromptName(event.currentTarget.value) }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') resolvePrompt('ok')
                  else if (event.key === 'Escape') resolvePrompt('cancel')
                }}
              />
            )}
            <div className={css.dialogActions}>
              {prompt.kind === 'remote' ? (
                <>
                  <button type="button" className={css.dialogButton} onClick={() => { resolvePrompt('cancel') }}>取消</button>
                  <button type="button" className={css.dialogButton} onClick={() => { resolvePrompt('plain') }}>直接签出</button>
                  <button type="button" className={css.dialogButton + ' ' + css.dialogPrimary} onClick={() => { resolvePrompt('update') }}>更新并签出</button>
                </>
              ) : (
                <>
                  <button type="button" className={css.dialogButton} onClick={() => { resolvePrompt('cancel') }}>取消</button>
                  <button type="button" className={css.dialogButton + ' ' + css.dialogPrimary} onClick={() => { resolvePrompt('ok') }}>建立并签出</button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {(notice !== null || busy) && (
        <div className={notice !== null && !notice.ok ? css.notice + ' ' + css.noticeError : css.notice} role="status">
          {busy ? '正在执行…' : notice?.message}
        </div>
      )}
    </div>
  )
}
