# task-me

## 0.4.0

### Minor Changes

- [`c9327b0`](https://github.com/Hydhen/task-me/commit/c9327b0936992f6e330984d27eb64535da18cf17) Thanks [@Hydhen](https://github.com/Hydhen)! - **Show app** in the inbox and the review window brings the app tab of a review to the front, and reopens it if it was closed. **Shift+Enter** in a review window sends "Ok - reviewed".

## 0.3.0

### Minor Changes

- [`1ab6d3d`](https://github.com/Hydhen/task-me/commit/1ab6d3da307cbfc3fc2eb4ffda5d3a008c48f6d7) Thanks [@Hydhen](https://github.com/Hydhen)! - New setup window: a fixed 560 x 720 dark screen with the logo, the paths, the Claude Code and shortcut options, an animated loader while it works, and a result list that shows each step (with the error for one that failed). Uninstall has its own confirm and result screens. The notification-area icon now uses the dedicated tray mark, white on a dark taskbar and black on a light one, and follows the Windows theme.
  
  Uninstall no longer opens a console window: the delayed file removal used `ping` from a hidden shell, which flashed a prompt. It now uses a hidden batch file made only of `cmd` built-ins.

- [`1ab6d3d`](https://github.com/Hydhen/task-me/commit/1ab6d3da307cbfc3fc2eb4ffda5d3a008c48f6d7) Thanks [@Hydhen](https://github.com/Hydhen)! - The hub now lives in the notification area. The icon shows the hub is running and how many reviews wait for you; left click opens the dashboard, right click offers Open, Restart, Check for updates / Restart to update, and Quit. An installed update restarts the hub by itself when nothing is waiting, so the icon comes back on the new version.

## 0.2.1

### Patch Changes

- [`7532a78`](https://github.com/Hydhen/task-me/commit/7532a78edd13293d5192c35981cbe3c768c83721) Thanks [@Hydhen](https://github.com/Hydhen)! - After you send a verdict the whole review window is read-only (checkboxes, notes, pick, screenshot, annotation removal) and the hub refuses edits until you click Reopen, so the agent reads exactly what you sent. Windows are named `Tasklist - <ticket> - <summary>` and the ticket id is shown once (a leading copy of it in the title is dropped). Rounds also join a thread by the ticket id their title starts with, ignoring case, so an agent that forgets the label still reuses the window.

- [`7532a78`](https://github.com/Hydhen/task-me/commit/7532a78edd13293d5192c35981cbe3c768c83721) Thanks [@Hydhen](https://github.com/Hydhen)! - Markdown is now rendered everywhere an agent sends text: the brief (headings, nested and numbered lists, task lists, tables, quotes, code blocks, links), the checklist items (so `**bold**` and `code` no longer show their markers), titles and earlier rounds. Raw HTML stays inert.

## 0.2.0

### Minor Changes

- [`3896140`](https://github.com/Hydhen/task-me/commit/3896140e0802ea759e52332019a3fcba51f7cf53) Thanks [@Hydhen](https://github.com/Hydhen)! - New logo: the exe, the Start Menu shortcut, the Apps & features entry and every hub window now carry the three-checks icon.

- [`3896140`](https://github.com/Hydhen/task-me/commit/3896140e0802ea759e52332019a3fcba51f7cf53) Thanks [@Hydhen](https://github.com/Hydhen)! - Follow-up rounds of the same piece of work reuse your review window instead of opening a new one each time. After you send "Changes requested" the window shows a waiting state, then turns into the next round by itself, with your earlier rounds' notes kept at hand. Agents get this by passing the same label on each round.

- [`3896140`](https://github.com/Hydhen/task-me/commit/3896140e0802ea759e52332019a3fcba51f7cf53) Thanks [@Hydhen](https://github.com/Hydhen)! - Double-click the downloaded file to install: a setup window installs the hub for you only, registers it with Claude Code and adds a Start Menu shortcut. Uninstall from Windows Settings > Apps. No terminal needed any more.

- [`3896140`](https://github.com/Hydhen/task-me/commit/3896140e0802ea759e52332019a3fcba51f7cf53) Thanks [@Hydhen](https://github.com/Hydhen)! - The hub also looks for an update whenever you start a new Claude Code session or open the app, not only every few hours.
