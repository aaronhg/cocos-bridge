# CLAUDE.md

cocos-bridge is a Cocos Creator 3.5–3.8 extension. `main.js` runs in the editor's main process and opens an HTTP endpoint on
127.0.0.1, so that a tool outside can use the editor that is already open.

**What belongs here.** Only what can't be done from outside the editor: forwarding to its Editor API. Needs project files → the
client reads them itself, or **coir** (static analysis). Needs the running game (`cc.*`, a scene script) → **copse2**. No log
parsing, no editing, no judging of a project.

## Commands

```bash
npm install && npm run check   # lint + tests against a fake editor, about a second
node test/smoke.cjs            # main.js on Node 14.16, the one inside Cocos 3.5.2; CI does that
node test/reload-extension.mjs --install <project>   # live test, only when asked: writes a probe extension into the project.
                               # The user restarts the editor; then run it without --install, then with --uninstall
```

After a global install the editor runs this checkout: a change to `main.js` is live after its next restart.
Installing changes the user's editor setup, so ask first; `install-global.sh` again after a new editor version.

## Where things are

| path | what |
|---|---|
| `main.js` | config · `listenFrom` (port scan) · `buildOp` · `reloadExtensionOp` · `ROUTES` (the one list of routes and their fields) · `handle` (Host, token, body) · `bringUp` / `stop` |
| `package.json` | also the manifest the editor reads: menu, messages |
| `install.sh`, `install-global.sh` | a copy into one project · links for every editor. Both replace only a link or an installed copy |
| `test/helper.mjs` | the fake `Editor`, a temp home, ports away from a real editor's: use it, not an editor |
| `docs/HTTP.md` | how to call it: routes, auth, config. The test holds its table to `ROUTES` |

## Rules no check can hold

- **No runtime dependencies, and Node 14.** Lint knows most of what 14.16 lacks, not methods on objects (`server.closeAllConnections`).
- **Public repo.** No client, game, project or person names: not in files, tests, commit messages. Look for them before a push.
- **The editor says ok to things it didn't do**: `reload` given a name, or an extension that is turned off; `refresh-asset` given a
  path on disk. Before you forward something new, try in a real editor what it answers when it does nothing.
- **The fake `Editor` answers what was measured or documented**, never what `main.js` expects.
- **The waits in `/reload-extension` were measured** in real editors. Measure again before changing them.
- **`add-task`, never `command-build`**: that one makes an open editor rebuild for ever (`buildOp`).
- **Clients bind to names.** Add fields to an answer, don't rename or remove them, and keep the status of a refusal: some clients
  throw on a 4xx. A new name in a request or in `cocos-bridge.json` is refused by every bridge installed before it.
- **Few tests.** Add one only where the break could plausibly happen and would hurt a user, and see it fail once.

## What an answer means

- `error` is there on every refusal, with the reason; the HTTP status may still be 200.
- `/refresh` `{ok:true, uuid:null}`: the asset is gone, or was never there. A wrong path under `db://` looks the same.
- `/refresh` `ok` says the rescan ran, not that a script compiled or an asset imported without errors.
- `/build` without `wait` says it was asked for, not that it runs. With `wait`, `ok` is the editor's code 36; 34 may also be the
  project's own build hook. The reason is in the newest file in `<project>/temp/builder/log`.
- `/reload-extension` `ok` says the manager reloaded it and the open panels are back, not that its new code works.
- `/ready` `ready:false`: the asset database is still busy; wait.
- 401: the editor or the bridge was restarted. Ask `/ready` for the new token.
