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

`npm run dev` — starts dev server (requires COOP/COEP headers, configured in vite.config.ts)

Run `npm run verify` for the production build, `npm test` and `npm run lint` in parallel. It builds into `.scratch/verify-dist` and leaves the running service's assets alone.

You can assume I'm running the app in the background, so you don't need to start it for me.

The app at `http://127.0.0.1:3001` runs as the user service `keeper.service`. When asked to rebuild or update the running app, use `systemctl --user restart keeper.service`; its startup step runs `npm run build` automatically. A standalone build changes the asset filenames, but the running server retains its old static asset routes, which can leave the page blank. If you run a standalone build while the service is running, restart the service afterward. Verify that the inbox renders in a browser before reporting success; an HTTP 200 alone is insufficient because missing asset requests can return the HTML fallback.

## Testing

This project prioritizes high-value integration tests over fastidious unit tests with mocks.

- Data layer (`src/db/__tests__/`): tests using real SQLite (better-sqlite3) to verify actual behavior including FTS5, triggers, foreign key constraints, and mock↔real DB conformance.
- UI layer (`src/__tests__/App.test.tsx`, `IconPicker.test.tsx`): integration tests using React Testing Library with a mock DB, covering modal interactions, search, multi-select, tag management, icon picker, empty states, settings, chat, and more.
- LLM layer (`src/__tests__/tool-executor.test.ts`, `mcp-parser.test.ts`, `llm-client.test.ts`, `streaming.test.ts`): tests covering tool execution, MCP response parsing, LLM client configuration, and streaming.
