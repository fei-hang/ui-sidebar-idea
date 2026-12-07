/**
 * Host plugin body.
 *
 * The package contributes browser presentation, but its one Host duty — serving
 * the git-history scan route — needs the web server, so `inject` has to be
 * re-exported here as well: the loader reads the plugin's entry module, and a
 * name exported only from an inner module is invisible to it. Without this the
 * fiber mounted before any web server existed, `ctx.webServer` was undefined,
 * and the scan route was never registered — which is why the panel waited out
 * its timeout instead of getting an answer.
 */
export { apply, inject } from './host/git-history.ts'
