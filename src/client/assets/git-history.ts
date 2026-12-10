/**
 * The rail's Git-history button and the graph it shows in the bottom panel.
 *
 * The button lives in the tail slot above the terminal by default. Pressing it
 * reveals the shared bottom panel in graph mode, where the panel draws the
 * graph itself (panels/githistory/GitHistoryPanel.tsx).
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {} from '../contract/slots.ts'
import { GitHistoryButton } from '../buttons/tail/githistory/GitHistoryButton.tsx'
import type { TerminalPanel } from '../panels/terminal/terminal-state.ts'

/** Register the Git-history rail button. */
export function applyGitHistory(ctx: ClientContext, panel: TerminalPanel): void {
  /**
   * Whether the panel is showing the graph, as the rail button's selector hook
   * sees it. The panel can also be open on the terminal, and the graph button
   * must not read as pressed while that other view is what is on screen.
   */
  const activeFlag: ObservableSnapshot<boolean> = {
    getSnapshot: () => {
      const snapshot = panel.state.getSnapshot()
      return snapshot.open && snapshot.view === 'graph'
    },
    subscribe: listener => panel.state.subscribe(listener),
  }
  ctx.effect(
    () => ctx.slots.inject('sidebar.button.tail', () => ctx.slots.register({
      name: 'sidebar.button.tail',
      id: 'git-history',
      order: 20,
      label: () => 'Git 历史',
      locale: 'sidebar',
      inject: () => ({ open: () => panel.toggleGraph(), hooks: { active: activeFlag } }),
    }, GitHistoryButton)),
    'sidebar-git-history: rail button',
  )
}
