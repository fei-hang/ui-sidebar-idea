/**
 * Host plugin body.
 *
 * The package contributes browser presentation, but its Host duties need the
 * web server, so `inject` has to be re-exported here as well: the loader reads
 * the plugin's entry module, and a name exported only from an inner module is
 * invisible to it. Without this the fiber mounted before any web server
 * existed, `ctx.webServer` was undefined, and the routes were never registered.
 *
 * Cordis calls one `apply` per plugin, so every route is mounted from here
 * rather than by exporting several entry points: the git-history scan, the
 * working-tree status read, and the file tree's write actions.
 */
import type { Context } from '@deepseek-ai/cordis'
import { apply as applyGitHistory } from './host/git-history.ts'
import { apply as applyGitStatus } from './host/git-status.ts'
import { apply as applyFileOps } from './host/file-ops.ts'

/** Required Host services: the route carrier both halves register against. */
export const inject = ['webServer']

/**
 * Host plugin body: mount every route this package serves.
 * @param ctx - Host context carrying `webServer`.
 */
export function apply(ctx: Context): void {
  applyGitHistory(ctx)
  applyGitStatus(ctx)
  applyFileOps(ctx)
}
