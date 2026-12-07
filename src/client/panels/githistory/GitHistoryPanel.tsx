/**
 * The interactive git-history graph, drawn natively in React.
 *
 * The picture is the same one the original standalone page drew, but the data is
 * real: the Host runs git and publishes a snapshot into the workspace, and this
 * component receives those commits as props. Nothing here invents history.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react'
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

/** The snapshot the Host published. */
export interface GitSnapshot {
  /** Working directory the history was read from. */
  readonly root: string
  /** Current branch, or a short hash when HEAD is detached. */
  readonly head: string
  /** Commits, newest first. */
  readonly commits: readonly GitCommit[]
  /** When the snapshot was taken, ISO 8601. */
  readonly takenAt: string
}

/** Row height, node radius, and lane pitch, in pixels. */
const ROW_H = 38
const R = 6
const LANE_W = 20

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
  return PALETTE[order % PALETTE.length] as string
}

/** What the panel shows while there is nothing to draw. */
export interface GitHistoryPanelProps {
  /** The published snapshot, or undefined while it is still being read. */
  readonly snapshot: GitSnapshot | undefined
  /** Whether a read is in flight. */
  readonly loading: boolean
  /** Why the snapshot could not be read, when it could not. */
  readonly error: string | undefined
  /** Reload the snapshot from the workspace. */
  readonly onRefresh: () => void
}

/**
 * Assign a lane to every commit.
 *
 * The HEAD chain sits in lane 0 and each merge's second parent starts a branch
 * that fills the next free lane, so a branch draws as a lane rather than as a
 * diagonal scratch across the picture.
 * @param commits - newest first.
 * @param head - current branch name.
 * @returns each commit's lane and the highest lane in use.
 */
function assignLanes(commits: readonly GitCommit[], head: string): { lanes: Map<string, number>; max: number } {
  const byId = new Map(commits.map(commit => [commit.id, commit]))
  const first = commits.find(commit => commit.refs.some(ref => ref === head)) ?? commits[0]
  const mainline = new Set<string>()
  for (let cur: string | undefined = first?.id; cur !== undefined && byId.has(cur);) {
    mainline.add(cur)
    cur = byId.get(cur)?.parents[0]
  }
  const lanes = new Map<string, number>([...mainline].map(id => [id, 0]))
  let next = 1
  const fill = (tip: string, lane: number): void => {
    let cur: string | undefined = tip
    while (cur !== undefined && byId.has(cur) && !lanes.has(cur)) {
      lanes.set(cur, lane)
      const commit = byId.get(cur)
      const second = commit?.parents[1]
      if (second !== undefined && !lanes.has(second)) fill(second, next++)
      cur = commit?.parents[0]
    }
  }
  const merges = commits.filter(commit => commit.parents.length > 1)
    .sort((left, right) => right.date.localeCompare(left.date))
  for (const merge of merges) {
    const second = merge.parents[1]
    if (second !== undefined && !lanes.has(second)) fill(second, next++)
  }
  for (const commit of commits) if (!lanes.has(commit.id)) fill(commit.id, next++)
  return { lanes, max: Math.max(0, ...lanes.values()) }
}

/**
 * Draw the git-history graph.
 * @param props - the published snapshot and its loading state.
 * @returns the branch list, the graph, the commit list and the selected commit.
 */
export function GitHistoryPanel({ snapshot, loading, error, onRefresh }: GitHistoryPanelProps): ReactNode {
  const commits = useMemo(() => snapshot?.commits ?? [], [snapshot])
  const head = snapshot?.head ?? ''
  const { lanes, max } = useMemo(() => assignLanes(commits, head), [commits, head])
  const indexOf = useMemo(() => new Map(commits.map((commit, index) => [commit.id, index])), [commits])
  const branches = useMemo(() => {
    const set = new Set<string>()
    for (const commit of commits) for (const ref of commit.refs) if (!ref.startsWith('tag: ')) set.add(ref)
    return [...set].sort((left, right) => left.localeCompare(right))
  }, [commits])
  const [picked, setPicked] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const listRef = useRef<HTMLDivElement | null>(null)

  const selected = picked !== null && indexOf.has(picked) ? picked : commits[0]?.id ?? null
  const graphWidth = 16 + (max + 1) * LANE_W + 16
  const graphHeight = commits.length * ROW_H
  const xOf = (id: string): number => 16 + (lanes.get(id) ?? 0) * LANE_W
  const yOf = (id: string): number => (indexOf.get(id) ?? 0) * ROW_H + ROW_H / 2
  const branchColor = (commit: GitCommit): string => {
    const name = commit.refs.find(ref => branches.includes(ref)) ?? commit.refs[0] ?? ''
    return colorOf(name, branches.indexOf(name))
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

  const edges = commits.flatMap(commit => commit.parents.map((parent, order) => ({
    key: `${parent}>${commit.id}-${order}`,
    d: pathOf(parent, commit.id),
    color: branchColor(commit),
    weight: order > 0 ? 2.5 : 2,
  })))

  /** Scroll the list so one commit sits in the middle, and select it. */
  const reveal = (id: string): void => {
    const list = listRef.current
    if (list !== null) list.scrollTop = Math.max(0, yOf(id) - list.clientHeight / 2)
    setPicked(id)
  }

  if (loading) {
    return <div className={css.state}>正在读取 Git 历史…</div>
  }
  if (error !== undefined) {
    return (
      <div className={css.state}>
        <span>{error}</span>
        <button type="button" className={css.retry} onClick={onRefresh}>重试</button>
      </div>
    )
  }
  if (snapshot === undefined) {
    return (
      <div className={css.state}>
        <span>这个工作区不是 Git 仓库，或还没有任何提交。</span>
        <button type="button" className={css.retry} onClick={onRefresh}>重新读取</button>
      </div>
    )
  }

  const detail = commits.find(commit => commit.id === selected)

  return (
    <div className={css.root}>
      <div className={css.branches} aria-label="分支">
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

      <div className={css.graph} style={{ width: graphWidth }}>
        <svg width={graphWidth} height={graphHeight} aria-hidden="true" style={{ transform: `translateY(${-scrollTop}px)` }}>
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
              stroke={selected === commit.id ? '#58a6ff' : hovered === commit.id ? '#e6edf3' : '#0d1117'}
              strokeWidth={selected === commit.id || hovered === commit.id ? 3 : 2}
            />
          ))}
        </svg>
      </div>

      <div className={css.list} ref={listRef} onScroll={(event) => { setScrollTop(event.currentTarget.scrollTop) }}>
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

      <aside className={css.detail}>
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
