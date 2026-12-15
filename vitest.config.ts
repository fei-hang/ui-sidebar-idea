/** Unit tests for the stores and path helpers. */
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      // The design system's real entry pulls a syntax-highlighting and
      // markdown tree into the test process; the services under test only
      // need the names this plugin imports to resolve.
      '@deepseek-ai/dsh-client-ui-primitives': resolve(import.meta.dirname, 'tests/stubs/primitives.ts'),
    },
  },
  test: {
    include: ['tests/**/*.spec.ts'],
    environment: 'jsdom',
    // A non-opaque origin: jsdom refuses to expose localStorage on 'about:blank',
    // and the setup file mirrors it onto the global the panel state reads.
    environmentOptions: {
      jsdom: { url: 'http://localhost/' },
    },
    setupFiles: ['tests/setup.ts'],
    // The Host suites build real repositories with `git` in the system temp
    // directory. On Windows that can take seconds per `git init`/`commit` under
    // a virus scanner, so the default five/ten-second budgets are too small for
    // both a test and the hook that seeds its fixture.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
})
