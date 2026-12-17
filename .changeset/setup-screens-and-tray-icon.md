---
"task-me": minor
---

New setup window: a fixed 560 x 720 dark screen with the logo, the paths, the Claude Code and shortcut options, an animated loader while it works, and a result list that shows each step (with the error for one that failed). Uninstall has its own confirm and result screens. The notification-area icon now uses the dedicated tray mark, white on a dark taskbar and black on a light one, and follows the Windows theme.

Uninstall no longer opens a console window: the delayed file removal used `ping` from a hidden shell, which flashed a prompt. It now uses a hidden batch file made only of `cmd` built-ins.
