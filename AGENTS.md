# AGENTS.md

## Build after every code change

**A build is required after modifying the code.** The plugin runs from `lib/`, not
from `src/`, so changes are invisible until the bundle is rebuilt.

After any change to files under `src/` (or other build inputs):

```sh
pnpm build
```

Before considering a change done, run:

```sh
pnpm check   # tsc --noEmit && vitest run && pnpm build && node scripts/smoke.mjs
```

At minimum run `pnpm build` after editing, and rerun it after any later edit.
Restart DSH to pick up the new bundle.

## Environment note

If `pnpm` or `node` is not available on `PATH`, invoke the bundled tooling with a
local Node binary, for example:

```powershell
$node = "C:\Users\PC\AppData\Local\Zed\node\node-v24.22.1-win-x64\node.exe"
& $node "node_modules\typescript\bin\tsc" --noEmit
& $node "node_modules\tsdown\dist\run.mjs"
& $node "node_modules\vitest\vitest.mjs" run
& $node "scripts\smoke.mjs"
```

Do not hand-edit `lib/`; always regenerate it with the build.
