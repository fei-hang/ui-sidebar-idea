/**
 * The rail's Git-status button and the working-tree panel it opens.
 *
 * The button belongs to the top rail, directly under the file-tree button, so
 * it is one of the controls that replace the sidebar's second column rather
 * than opening the shared bottom panel.
 *
 * The Host finds the repositories the workspace holds with the same walk the
 * history graph uses, runs `git status` in each of them, and answers with the
 * staged and unstaged lists already separated (host/git-status.ts). This module
 * owns the seat, the fetch, and the click that opens a changed file in the right
 * Sidebar.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
// The seats this module registers into, the selector hooks its body receives,
// and the right Sidebar service a row opens files through.
import type {} from '../../contract/slots.ts'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { GitStatusButton } from '../../buttons/top/gitstatus/GitStatusButton.tsx'
import { GitStatusBody, NS } from './GitStatusBody.tsx'
import {
  parseCommitAnswer, parseStatusReply,
  type GitCommitAnswer, type GitStatusReply,
} from './status.ts'
import { de, en, es, fr, ja, pt, ru, zh, type SidebarGitStatusIdeaKey } from '../../locales/gitstatus.ts'

/** The rail button's id, which also names the panel body it opens. */
const BUTTON_ID = 'git-status'

/**
 * The Host route that reads the Session's working tree. It takes the workspace
 * directory and answers with the staged and unstaged paths.
 */
const STATUS_PATH = '/_sidebar-idea/git-status'

/**
 * The Host route that stages and commits the chosen paths. It takes the same
 * workspace directory, the commit message, the repository-relative paths, and
 * whether to push afterwards.
 */
const COMMIT_PATH = '/_sidebar-idea/git-status/commit'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Copy for the Git-status button and the panel it opens. */
    sidebarGitStatusIdea: SidebarGitStatusIdeaKey
  }
}

/** The answer one status read produced. */
export type GitStatusResult =
  | { readonly ok: true; readonly status: GitStatusReply }
  | {
    readonly ok: false
    /** A workspace outside any repository is a state, not an error. */
    readonly code: 'not-a-repository' | 'failed'
    /** The line to print when the read failed. */
    readonly message: string
  }

/** The business face the panel body receives. */
export interface GitStatusPanelInjected {
  /**
   * Read one Session's working-tree status.
   * @param sessionId - the Session whose workspace is read.
   * @param signal - ends the read when the panel closes or refreshes again.
   * @returns one snapshot per repository the workspace holds, or why none could be read.
   */
  readonly status: (sessionId: SessionId, signal: AbortSignal) => Promise<GitStatusResult>
  /**
   * Open one changed file in the Session's right Sidebar.
   * @param sessionId - the Session the file is read in.
   * @param path - the file's absolute path, as the Host reported it.
   */
  readonly open: (sessionId: SessionId, path: string) => void
  /**
   * Stage and commit the chosen paths.
   * @param sessionId - the Session whose workspace is committed.
   * @param repo - the repository to commit in, relative to the workspace.
   * @param message - the commit message.
   * @param paths - repository-relative paths, including a rename's old path.
   * @param push - whether to push the branch after committing.
   * @returns the new commit, or why nothing was committed.
   */
  readonly commit: (
    sessionId: SessionId,
    repo: string,
    message: string,
    paths: readonly string[],
    push: boolean,
  ) => Promise<GitCommitAnswer>
}

/**
 * Register the Git-status rail button and its panel body.
 * @param ctx - client root context carrying Slots, copy, Sessions, and the right Sidebar.
 */
export function applyGitStatus(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(
    () => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }),
    'sidebar-git-status-idea: dictionaries',
  )
  // The Session's workspace root, which the route runs git in. Read at call
  // time because the Session list can change under a mounted panel.
  const workspaceOf = (sessionId: SessionId): string | undefined => (
    ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
  )
  const status: GitStatusPanelInjected['status'] = async (sessionId, signal) => {
    const root = workspaceOf(sessionId)
    if (root === undefined) {
      return { ok: false, code: 'failed', message: '没有找到这个会话的工作区。' }
    }
    const response = await fetch(`${STATUS_PATH}?root=${encodeURIComponent(root)}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    })
    // A workspace that is not a repository is answered as a state the panel
    // can explain, not as a failure with a stack trace.
    if (response.status === 404) return { ok: false, code: 'not-a-repository', message: '' }
    if (!response.ok) return { ok: false, code: 'failed', message: `Host 返回了 ${response.status}。` }
    const reply = parseStatusReply(await response.text())
    if (reply === undefined) return { ok: false, code: 'failed', message: 'Git 状态格式无法识别。' }
    if (reply.repos.length === 0) return { ok: false, code: 'not-a-repository', message: '' }
    return { ok: true, status: reply }
  }
  // A changed path opens like a tree entry: the right Sidebar reveals the file
  // and the panel stays where it is, so the reader keeps the list in view.
  const open: GitStatusPanelInjected['open'] = (sessionId, path) => {
    ctx.sidebarRight.openResourceIn(sessionId, fileAddressFor(sessionId, workspaceOf(sessionId), path))
  }
  const commit: GitStatusPanelInjected['commit'] = async (sessionId, repo, message, paths, push) => {
    const root = workspaceOf(sessionId)
    if (root === undefined) return { ok: false, message: '没有找到这个会话的工作区。' }
    const response = await fetch(COMMIT_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, repo, message, paths, push }),
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (!response.ok) return { ok: false, message: `Host 返回了 ${response.status}。` }
    const answer = parseCommitAnswer(await response.text())
    if (answer === undefined) return { ok: false, message: '提交结果格式无法识别。' }
    return answer
  }
  ctx.effect(
    () => ctx.slots.inject('sidebar.button.top', () => ctx.slots.register({
      name: 'sidebar.button.top',
      id: BUTTON_ID,
      // Directly under the file-tree button (order 10), above the rest.
      order: 15,
      label: () => t('button.label'),
      locale: NS,
    }, GitStatusButton)),
    'sidebar-git-status-idea: rail button',
  )
  ctx.effect(
    () => ctx.slots.inject('sidebar.button.panel', () => ctx.slots.register({
      name: 'sidebar.button.panel',
      id: BUTTON_ID,
      locale: NS,
      inject: () => ({ status, open, commit }),
    }, GitStatusBody)),
    'sidebar-git-status-idea: status panel',
  )
}

export type { SidebarGitStatusIdeaKey }
