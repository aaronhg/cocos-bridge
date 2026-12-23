# The HTTP endpoint: calling it, routes, config

For whoever calls the bridge from outside. What an answer means, and what it doesn't: `CLAUDE.md`.

## Call it

Find the port by project: each editor window has its own, and another bridge may answer next to this one.

```bash
P=/abs/path/to/CocosProject
for port in $(seq 3789 3838); do
  r=$(curl -s -m 5 -X POST http://127.0.0.1:$port/ready) || continue
  case "$r" in *"\"project\":\"$P\""*'"bridge":"cocos-bridge"'*) break ;; esac
  r=
done
token=$(printf %s "$r" | sed -E 's/.*"token":"([^"]*)".*/\1/')   # empty: no bridge for that project
curl -s -X POST http://127.0.0.1:$port/refresh -H "X-Bridge-Token: $token" -d '{"url":"db://assets/a.png"}'
```

- Read `error` first: every refusal has one, with the reason. The HTTP status may be 200.
- 401: the token changed, which it does on every start. Ask `/ready` again.
- No answer on any port: see "Starting it".

## Which route

| You did or want | Call |
|---|---|
| added, changed or deleted a file on disk, scripts too | `/refresh` with its url, or that of its folder. The editor doesn't look by itself until its window gets focus |
| see whether a known asset still imports | `/reimport` |
| a build | `/build` with `wait:true`, and a client timeout of minutes |
| changed the code of an extension | `/reload-extension` |

## Routes

All are `POST` with a JSON object; no body means `{}`. `url` is `db://assets/...`, never a path on disk. A field that a route doesn't read is refused, and the error lists the ones it does (`/ready` ignores them).

| Route | Body | Answer | Notes |
|---|---|---|---|
| `/ready` | `{}` | `{ready, version, project, token, bridge, routes}` | the only one without a token. `ready:false`: the asset database is still busy, wait |
| `/refresh` | `{url}` | `{ok, uuid}` | file or folder. `uuid:null` with `ok:true`: the asset is gone. Also what makes scripts compile |
| `/reimport` | `{url}` | `{ok, uuid}` | only for an asset the database knows; a new file needs `/refresh` |
| `/uuid` | `{url}` | `{uuid}` | null: not known |
| `/build` | `{platform, wait?, debug?, options?}` | `{started, platform}`, with `wait:true` `{ok, code, platform, outputName}` | `code` 36 success, 34 build failed, 32 invalid parameters ([manual](https://docs.cocos.com/creator/3.8/manual/en/editor/publish/publish-in-command-line.html)). Why it failed: the newest file in `<project>/temp/builder/log` |
| `/build-tasks` | `{}` | `{free, tasks}` | each task: `id`, `state`, `progress`, `message`, `platform`, `time` |
| `/reload-extension` | `{name?, path?}` | `{ok, name, path, reopened}` | one of the two. Open panels are opened again |

`/build`: what you leave out comes from the Build panel of that project. The output goes to `build/<platform>`; to leave that alone,
send `"options":{"outputName":"my-test"}`. The project's own build hooks run and may change files in it: compare `git status` before and after.

`/reload-extension`: several extensions with that name → the answer has `paths`, send one as `path`. It can take ~25 s for each open
panel that doesn't come back. Wait 2 s after a panel opened before you reload its extension again: 3.5.2 shows an "Object has been
destroyed" dialog otherwise, which is harmless.

## Auth

Every route but `/ready` wants `X-Bridge-Token`. That keeps web pages out, not programs on this machine: any of those can ask `/ready`. A `Host` other than `127.0.0.1`, `localhost` or `[::1]` gets a 403, so from a container send `Host: localhost`.

## Starting it

It starts with the editor when there is a `cocos-bridge.json`; the installers write one. Without a file: menu Panel ▸ Bridge ▸ start.

- `~/.CocosCreator/cocos-bridge.json`: all projects. `<project>/cocos-bridge.json`: that one, and its keys win.
- `{ "autoStart": false, "port": 3789 }`, both optional; `{}` starts it, an empty file doesn't.
- A file with any other key, a wrong type, or that can't be read counts as `{"autoStart":false}`. The editor's console says why.
- It takes the first free port of the 50 from `port`. Clients look at 3789–3838, so leave `port` alone unless you control the client.
