/**
 * The interactive git-history graph, drawn natively in React.
 *
 * The picture is the same one the original standalone page drew, but the data is
 * real: the Host scans the workspace for repositories, runs git in each of them,
 * and answers with their history. This component receives those repositories
 * as props and draws the one that is selected.
 */
import {
  useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react'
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

/** The snapshot the Host published for one repository. */
export interface GitSnapshot {
  /** Working directory the history was read from. */
  readonly root: string
  /** Current branch, or a short hash when HEAD is detached. */
  readonly head: string
  /** Commits, newest first. */
  readonly commits: readonly GitCommit[]
  /** When this snapshot was taken, ISO 8601. */
  readonly takenAt: string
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

/** A stable colour per branch, picked from the name so new branches get one too. */
const PALETTE = ['#4f8cff', '#f7b955', '#a78bfa', '#34d399', '#ff6b6b', '#38bdf8', '#f472b6', '#a3e635']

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
}

/**
 * Assign a lane to every commit, the way a desktop git log does.
 *
 * One "tip" is kept per lane: the parent that lane is waiting to draw next.
 *
 * - Lane 0 belongs to the checked-out branch. HEAD and its whole first-parent
 *   chain stay in the far-left column as one continuous line.
 * - A commit continues the lane that was waiting for it and hands that lane to
 *   its first parent. Extra parents either reuse a lane already waiting for
 *   them or open the leftmost free one.
 * - Lanes that lose their tip are compacted left immediately, so freed columns
 *   are reused instead of leaving holes, and the graph stays narrow the way
 *   IntelliJ's log does.
 * @param commits - newest first; every parent appears after its children.
 * @param head - current branch name.
 * @returns each commit's lane and the highest lane in use.
 */
function assignLanes(commits: readonly GitCommit[], head: string): { lanes: Map<string, number>; max: number } {
  const byId = new Map(commits.map(commit => [commit.id, commit]))
  const first = commits.find(commit => commit.refs.some(ref => ref === head)) ?? commits[0]
  const lanes = new Map<string, number>()
  if (first === undefined) return { lanes, max: 0 }
  // The first-parent chain of HEAD. Those commits own lane 0, whatever other
  // branch happens to run through them.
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
  /** Slide every lane left over a free column; lane 0 stays while HEAD runs. */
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
      // Whatever lane was pointing here, the current branch is drawn in lane 0.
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
 * @param props - the repositories the Host found and the loading state.
 * @returns the repository list, the graph, the commit list and the selected commit.
 */
export function GitHistoryPanel({ repos, loading, error, onRefresh }: GitHistoryPanelProps): ReactNode {
  const [pickedRepo, setPickedRepo] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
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
    if (svg !== null) svg.style.transform = `translateY(${-top}px)`
  }

  const active = repos.find(entry => entry.root === pickedRepo) ?? repos[0]
  const snapshot = active?.snapshot
  const commits = useMemo(() => snapshot?.commits ?? [], [snapshot])
  const head = snapshot?.head ?? ''
  const { lanes, max } = useMemo(() => assignLanes(commits, head), [commits, head])
  const indexOf = useMemo(() => new Map(commits.map((commit, index) => [commit.id, index])), [commits])
  const branches = useMemo(() => {
    const set = new Set<string>()
    for (const commit of commits) for (const ref of commit.refs) if (!ref.startsWith('tag: ')) set.add(ref)
    return [...set].sort((left, right) => left.localeCompare(right))
  }, [commits])

  const selected = picked !== null && indexOf.has(picked) ? picked : commits[0]?.id ?? null
  const laneWidth = 16 + (max + 1) * LANE_W + 16
  const graphHeight = commits.length * ROW_H
  const xOf = (id: string): number => 16 + (lanes.get(id) ?? 0) * LANE_W
  const yOf = (id: string): number => (indexOf.get(id) ?? 0) * ROW_H + ROW_H / 2
  const branchColor = (commit: GitCommit): string => {
    // Only a commit a branch/tag points at has a branch colour of its own. A
    // plain commit has no refs, so it takes its lane's colour: otherwise the
    // lookup falls through to an undefined palette entry and paints it black.
    const name = commit.refs.find(ref => branches.includes(ref))
    if (name !== undefined) return colorOf(name, branches.indexOf(name))
    return PALETTE[(lanes.get(commit.id) ?? 0) % PALETTE.length] as string
  }

  /**
   * The path from one commit down to its parent, rounding the corner where it
   * changes lane so a branch reads as a branch.
   */
  const pathOf = (parent: string, child: string): string => {
    const x1 = xOf(parent)
    const y1 = yOf(parent)
    const x2 = xOf(child)
    const y2 = yOf(child)
    if (Math.abs(x1 - x2) < 1) return `M${x1},${y1} L${x2},${y2}`
    const sx = x2 > x1 ? 1 : -1
    const sy = y2 > y1 ? 1 : -1
    const r = Math.min(10, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2)
    const ym = (y1 + y2) / 2
    return `M${x1},${y1} L${x1},${ym - sy * r} Q${x1},${ym} ${x1 + sx * r},${ym} `
      + `L${x2 - sx * r},${ym} Q${x2},${ym} ${x2},${ym + sy * r} L${x2},${y2}`
  }

  // A parent outside the loaded window has no row to land on: drawing it would
  // send a line back to the top of the graph, so only edges inside the window
  // are kept.
  const edges = commits.flatMap(commit => commit.parents
    .filter(parent => indexOf.has(parent))
    .map((parent, order) => ({
      key: `${parent}>${commit.id}-${order}`,
      d: pathOf(parent, commit.id),
      color: branchColor(commit),
      weight: order > 0 ? 2.5 : 2,
    })))

  /** Scroll the list so one commit sits in the middle, and select it. */
  const reveal = (id: string): void => {
    const list = listRef.current
    if (list !== null) {
      list.scrollTop = Math.max(0, yOf(id) - list.clientHeight / 2)
      syncGraph(list.scrollTop)
    }
    setPicked(id)
  }

  /** Switch to another repository, dropping the selection that belonged to the old one. */
  const pickRepo = (root: string): void => {
    setPickedRepo(root)
    setPicked(null)
    setHovered(null)
    if (listRef.current !== null) listRef.current.scrollTop = 0
    syncGraph(0)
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

  /** One vertical gutter that resizes the column on its left. */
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
        {branches.map(branch => (
          <button
            key={branch}
            type="button"
            className={css.branchRow}
            onClick={() => {
              const tip = commits.find(commit => commit.refs.includes(branch))
              if (tip !== undefined) reveal(tip.id)
            }}
          >
            <span className={css.dot} style={{ background: colorOf(branch, branches.indexOf(branch)) }} />
            <span className={css.branchName}>{branch}</span>
            {branch === head && <span className={css.current}>●</span>}
          </button>
        ))}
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
            <path key={edge.key} d={edge.d} fill="none" stroke={edge.color} strokeWidth={edge.weight} opacity={0.75} />
          ))}
          {commits.map(commit => (
            <circle
              key={commit.id}
              cx={xOf(commit.id)}
              cy={yOf(commit.id)}
              r={R}
              fill={branchColor(commit)}
              // The ring is drawn from the theme too: an accent for the selected
              // commit, the primary label for the hovered one, and the panel's own
              // surface for the rest, so a node never shows a dark halo on a light
              // theme.
              stroke={selected === commit.id
                ? 'var(--dsw-alias-brand-primary)'
                : hovered === commit.id
                  ? 'var(--dsw-alias-label-primary)'
                  : 'var(--dsh-idea-body-fill, var(--dsw-alias-bg-base))'}
              strokeWidth={selected === commit.id || hovered === commit.id ? 3 : 2}
            />
          ))}
        </svg>
      </div>
      {splitter('graph', '调整泳道宽度')}

      <div className={css.list} ref={listRef} onScroll={(event) => { syncGraph(event.currentTarget.scrollTop) }}>
        {commits.map(commit => (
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
                {commit.refs.length > 0 ? ` [${commit.refs.join(' ')}]` : ''}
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
    </div>
  )
}
