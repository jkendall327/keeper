# Keeper

Read SPEC.md if you need to understand the project and its goals.

## Style

We are using React Compiler, so avoid `useMemo`/`useCallback` if deemed appropriate.

We are moving towards CSS Modules; any new component styling should use modules.

`npm run build` will generate strongly-typed interfaces for the CSS modules in `.d.ts` files.

### Avoiding useEffect antipatterns

The validation mechanism will prevent you from writing stuff like this:

```
  useEffect(() => {
    setSomeState(valueFromProps);
  }, [valueFromProps]);
```

  or:

```
  useEffect(() => {
    if (!enabled) setCount(0);
  }, [enabled]);
```

Don't use effects just to make state match props; reconsider the state strategy.

## Build

`npm run dev` starts the API server on port 3001 and Vite. If Keeper is already running, use `npm run dev:vite`. It proxies `/api` to port 3001, so the dev UI then edits the live notes.

In a git worktree, run `npm ci` first and after `package-lock.json` changes. Node otherwise finds missing packages in the parent checkout and loads a second React. Vitest refuses to start when the installed packages don't match the lockfile.

Run `npm run verify` for the production build, `npm test` and `npm run lint` in parallel. It builds into `.scratch/verify-dist` and leaves the running service's assets alone.

You can assume I'm running the app in the background, so you don't need to start it for me.

The app at `http://127.0.0.1:3001` runs as the user service `keeper.service`. When asked to rebuild or update the running app, use `systemctl --user restart keeper.service`; its startup step runs `npm run build` automatically. A standalone build changes the asset filenames, but the running server retains its old static asset routes, which can leave the page blank. If you run a standalone build while the service is running, restart the service afterward. Verify that the inbox renders in a browser before reporting success; an HTTP 200 alone is insufficient because missing asset requests can return the HTML fallback.

## Testing

This project prioritizes high-value integration tests over fastidious unit tests with mocks.

- Data layer (`src/db/__tests__/`): tests using real SQLite (better-sqlite3), including FTS5, triggers, foreign keys, migrations and property tests.
- Server (`server/__tests__/`): Fastify routes, mobile sync, reminders, link previews and scheduled backups against real SQLite.
- UI layer (`src/__tests__/app-*.test.tsx`, `src/components/__tests__/`): React Testing Library tests. The `app-*` tests render the whole app against the real Fastify routes and SQLite through `app-test-utils.tsx`.
- Browser extension (`src/__tests__/extension-*.test.ts`): runs the real `extension/` scripts against the same routes with an in-memory `chrome` API from `extension-test-utils.ts`.
- LLM layer (`src/__tests__/tool-executor.test.ts`, `mcp-parser.test.ts`, `llm-client.test.ts`, `streaming.test.ts`): tests covering tool execution, MCP response parsing, LLM client configuration, and streaming.
