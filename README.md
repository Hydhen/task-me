# task-me: review hub

Agents hand you a brief and a checklist. You review in a detached Edge window, point at things with DevTools, and the agent gets your verdict.

```
agent ──MCP / CLI──▶  daemon (127.0.0.1:4780)  ◀── review window (msedge --app)
                          │  stores reviews on disk
                          └──CDP (127.0.0.1:9223)──▶  Edge "review" profile ── app tab you inspect
```

- Each review is its own `--app` window (no tabs or address bar) named `Tasklist - <ticket> - <summary>`. Run as many as you like.
- **Show app** (inbox and review window) brings the app tab of that review to the front, and opens a new one if you closed it. The link between a review and its tab is saved, and later rounds inherit it.
- **Shift+Enter** in a review window sends "Ok - reviewed", asking first if items are unchecked.
- The inbox (the Start Menu shortcut, or `review-hub inbox`) lists every review, pending first, and reopens any window.
- **Pick element** (crosshair icon) enters DevTools inspect mode in the app tab. You click, and the review gets the selector, HTML, computed styles, Angular component name (dev builds) and a cropped screenshot, attached to the checklist item.
- Console errors, exceptions and failed requests from the app tab are recorded and returned with the verdict.
- Notes and checkboxes autosave, so closing a window loses nothing.
- Agent text is rendered as markdown: the brief takes headings, nested and numbered lists, task lists, tables, quotes and code blocks; checklist items and titles take inline markdown (`**bold**`, `*italic*`, `` `code` ``, links). The renderer is `web/markdown.js`, dependency-free, and raw HTML in agent text is shown as text, never run.
- The hub never starts your app. The agent passes the running app's address as `app_url`.

## Install (Windows)

Download `review-hub-win-x64.exe` from the [latest release](https://github.com/Hydhen/task-me/releases/latest) and **double-click it**. A setup window opens:

- installs for you only, into `%LOCALAPPDATA%\review-hub`, no administrator rights,
- registers the `review-hub` MCP server with Claude Code (user scope), if Claude Code is installed,
- adds a Start Menu shortcut, which opens your review inbox,
- adds an entry to Windows Settings > Apps > Installed apps.

The window shows where everything goes before you click, offers the Claude Code and shortcut options (Claude Code's is greyed out, with a note, if it isn't installed), shows an animation while it works, then lists what was done. A step that fails is shown with its error and the others still count. Enter presses the main button, Escape cancels.

Then start a **new** Claude Code session. Running the same download again updates or reinstalls over an existing copy, and says which.

Uninstall from Windows Settings > Apps > Review hub. It keeps your reviews unless you tick the box to delete them too.

Without the wizard (scripts, remote sessions): `review-hub-win-x64.exe install [--no-register] [--no-shortcut]` and `review-hub.exe uninstall --yes [--purge]`.

The executable isn't Authenticode-signed, so Windows SmartScreen may warn about an unknown publisher on the first run: **More info**, then **Run anyway**. Corporate antivirus occasionally flags unsigned single-file executables; the build is reproducible from this repository.

Needs Microsoft Edge. Nothing else: the Node runtime is inside the executable.

## Tray icon

While the hub runs it shows an icon in the notification area (it may sit under the ^ overflow arrow; drag it out to keep it visible). It is how you see that the hub is alive and what it is doing.

- **Left click** opens the dashboard (the inbox), or brings it to the front.
- **Right click** shows the status (`Review hub v0.3.0 - 2 waiting for you`) and:
  - **Open dashboard**
  - **Restart**: the hub stops and starts again by itself. Your reviews are kept.
  - **Check for updates**, which becomes **Restart to update to vX** once an update is installed, with a balloon notification when that happens.
  - **Quit**: stops the hub. It asks first if reviews are waiting. An agent asking for a review starts it again.
- The hover text shows how many reviews wait for you.

The icon belongs to the hub process: it appears when the hub starts (an agent asks for a review, or you open the app) and disappears when the hub stops, even if the hub crashes. When a background update is installed and no review is waiting, the hub restarts itself, so the icon comes straight back on the new version. Windows PowerShell draws the icon (no extra files, nothing to install); set `REVIEW_TRAY=0` to run without it.

## Updates

The daemon checks the latest GitHub release shortly after it starts and every 6 hours. A check also runs when something **launches**: a new Claude Code session starts, or you open the app from the Start Menu (at most once per 30 minutes). When there is a newer version it downloads `review-hub-win-x64.exe` and its signature, and installs it only if all of these hold:

1. the Ed25519 signature matches the public key baked into the running build (`scripts/update-public-key.pem`),
2. the downloaded build starts and reports the expected version,
3. the version is newer than the running one.

The old executable is renamed aside (a running `.exe` can be renamed, not overwritten) and the new one takes its place. After a background check, if no review is waiting on you the daemon restarts itself on the new version (without a tray icon it just exits, and the next agent call starts the new version). After a launch-triggered check it keeps running, since you may be looking at it, and the inbox shows an "installed, restart" banner. Reviews and the Edge profile live in `%LOCALAPPDATA%\review-hub\data` and are untouched by updates.

```powershell
review-hub update          # check and install now
review-hub version
```

Set `REVIEW_AUTO_UPDATE=0` to turn the checks off. For a private repository, set `REVIEW_UPDATE_TOKEN` to a token with read access.

## Rounds

When you answer "Changes requested", the agent fixes things and asks again. Rounds of the same piece of work share a **thread**, named by the `label` (the ticket id), else the ticket id the title starts with, else an explicit `thread`; matching ignores case. A new round in the same thread:

- reuses your review window: after you send your verdict the window shows a waiting state, then turns into the next round by itself,
- reuses the app tab,
- keeps your earlier rounds' notes under "Earlier rounds",
- replaces a previous round nobody answered (an agent waiting on it is released with status `superseded`).

Reviews with no label, no ticket id in the title and no `thread` are their own thread and open a new window.

The window and the inbox show the ticket id once: `title` should be the summary only (`label` carries the ticket id, the Round chip carries the round), and a leading copy of the ticket id in the title is dropped when displaying.

Once you send a verdict the whole window is read-only (checkboxes, notes, pick, screenshot, annotations) so the agent reads exactly what you sent; the hub refuses edits to a sent review until you click Reopen.

## Agent interface

MCP tools: `request_review`, `wait_for_review`, `get_review`, `list_reviews`.

`request_review` returns an id immediately. `wait_for_review` blocks up to `timeout_seconds` (default 120, max 600) and returns `status: pending` if you are still reviewing, so the agent calls it again.

Suggested instruction for your agents:

> When the change is ready, call `request_review` with a title, a `label` (the ticket id), a `title` that is only the summary (no ticket id, no round number), a brief of what changed, a checklist of concrete things to verify in the running app, and the `app_url` to start from. Then call `wait_for_review` until it returns a verdict. If changes are requested, address the notes and pointed-at elements, then call `request_review` again with the **same label** so the reviewer keeps the same window.

CLI equivalent for agents without MCP:

```powershell
review-hub open spec.json   # { "title", "brief", "checklist": [...], "app_url", "label" } -> {"id","url"}
review-hub wait <id> 300    # blocks; exit code 0 = verdict, 2 = still pending
review-hub get <id> --summary
review-hub list
```

Verdicts: `reviewed` (the "Ok - reviewed" button) or `changes_requested`. Screenshots are PNG files under `<data>/reviews/<id>/shots/`; their absolute paths are in the result, and MCP returns them as images too.

## Configuration (environment variables)

| Variable | Default | |
|---|---|---|
| `REVIEW_PORT` | 4780 | daemon port |
| `REVIEW_CDP_PORT` | 9223 | Edge remote-debugging port |
| `REVIEW_DATA_DIR` | `%LOCALAPPDATA%\review-hub\data` (exe), `./data` (source) | reviews, screenshots, Edge profile |
| `REVIEW_EDGE_PATH` | auto-detected | path to `msedge.exe` |
| `REVIEW_HEADLESS` | off | `1` runs Edge headless (used by the tests) |
| `REVIEW_AUTO_UPDATE` | on | `0` disables every update check |
| `REVIEW_TRAY` | on (Windows) | `0` runs the hub without the notification-area icon |
| `REVIEW_UPDATE_TOKEN` | none | GitHub token, only for a private repository |

## Security notes

- Reviews run in a dedicated Edge profile because Chromium refuses `--remote-debugging-port` on the default one. The debug port gives any local process full control of that profile. It is bound to 127.0.0.1 and only that profile is exposed, so don't browse with it.
- The daemon rejects requests with an unexpected `Host` (DNS rebinding) or foreign `Origin` (other websites).
- Updates are verified with an Ed25519 signature, so a compromised release page alone can't push code to installed copies. The private key lives only in the `UPDATE_SIGNING_KEY` GitHub secret.

## Development

Needs Node 22+ and Edge.

```powershell
npm install
node src/cli.js <command>     # same commands as the exe, from source
claude mcp add --scope user review-hub -- node C:/dev/task-me/src/cli.js mcp
npm test                      # real headless Edge against a fixture app (also: REVIEW_EXE=build/review-hub.exe npm test)
npm run build                 # build/review-hub.exe
npm run test:setup            # the double-click wizard and uninstall, against build/review-hub.exe (paths redirected to temp)
npm run test:setup-ui          # the wizard page itself in headless Edge: every screen, a real failed step, keyboard, no overflow (needs build/review-hub.exe)
npm run test:tray             # the notification-area icon: real helper, daemon logic, update restart (REVIEW_EXE=... for the exe)
npm run test:update           # builds 0.1.0 and 0.2.0 and exercises self-update against a fake release feed (~1 min)
```

The setup window (`web/setup.html`, `web/setup.css`) is a fixed 560 x 720 page with the Geist fonts bundled (`web/geist-*.woff2`, SIL Open Font License, see `web/geist-LICENSE.txt`) because setup runs offline. The tray icons are `web/tray-white.ico` (dark taskbar) and `web/tray-black.ico` (light taskbar); the tray switches between them with the Windows theme.

The logo lives in `assets/` (source SVG and PNG) and `web/favicon.*` (shown in the windows). `build` stamps `assets/review-hub.ico` and the version info into the exe with rcedit. If the logo changes, regenerate the icon with `node scripts/make-icon.mjs <logo kit>/png` and replace `web/favicon.*`.

## Releasing

Same flow as Tracket. Work lands on `develop` through pull requests, each with a changeset (`npm run changeset`, see `.changeset/README.md`). To ship, push `develop` to `release` (fast-forward). The Release workflow then:

1. gathers the changesets into `CHANGELOG.md` and raises the version,
2. merges that commit back into `develop`,
3. runs the tests, builds `review-hub-win-x64.exe`, signs it, publishes release `v<version>`, and re-downloads the assets to check the signature.

Installed copies pick it up on their next check.

### One-time setup

1. Create the GitHub repository (`package.json` and `.changeset/config.json` assume `Hydhen/task-me`; change both if it differs) with `develop` and `release` branches.
2. The signing key pair already exists: the public key is committed in `scripts/update-public-key.pem`, the private key is in `~\.review-hub-signing\update-private-key.pem`. Add the private key's contents as the repository secret `UPDATE_SIGNING_KEY`, then keep the file in a password manager and delete it from disk. **Losing or replacing the key strands every installed copy**, because they only trust updates signed by the key they were built with.
3. Allow GitHub Actions to create releases and push to branches (Settings > Actions > General > Workflow permissions: read and write).
