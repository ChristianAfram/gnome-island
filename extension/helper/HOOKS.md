# Hook setup for Claude "needs you" (phase 9, only with the owner present)

`island-hook.sh` is called by Claude Code. Phase 9 copies the extension folder to
`~/.local/share/gnome-shell/extensions/island@christianafram.github.io/` (the script keeps its executable bit; `chmod +x helper/island-hook.sh` after copying) and merges the block below into the `hooks` key of `~/.claude/settings.json`. Nothing here has been applied.

```json
{
  "hooks": {
    "Notification": [
      { "matcher": "permission_prompt|idle_prompt|elicitation_dialog",
        "hooks": [ { "type": "command", "command": "\"$HOME/.local/share/gnome-shell/extensions/island@christianafram.github.io/helper/island-hook.sh\"", "timeout": 5 } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "\"$HOME/.local/share/gnome-shell/extensions/island@christianafram.github.io/helper/island-hook.sh\"", "timeout": 5 } ] }
    ],
    "PreToolUse": [
      { "matcher": "*",
        "hooks": [ { "type": "command", "command": "\"$HOME/.local/share/gnome-shell/extensions/island@christianafram.github.io/helper/island-hook.sh\"", "timeout": 5 } ] }
    ],
    "PostToolUse": [
      { "matcher": "*",
        "hooks": [ { "type": "command", "command": "\"$HOME/.local/share/gnome-shell/extensions/island@christianafram.github.io/helper/island-hook.sh\"", "timeout": 5 } ] }
    ],
    "Stop": [
      { "hooks": [ { "type": "command", "command": "\"$HOME/.local/share/gnome-shell/extensions/island@christianafram.github.io/helper/island-hook.sh\"", "timeout": 5 } ] }
    ],
    "SessionEnd": [
      { "hooks": [ { "type": "command", "command": "\"$HOME/.local/share/gnome-shell/extensions/island@christianafram.github.io/helper/island-hook.sh\"", "timeout": 5 } ] }
    ]
  }
}
```

Notes
- The settings file already has hooks of its own: ADD these entries to each event's array, do not replace the array.
- Field names (from code.claude.com/docs/en/hooks, read 2026-12-06): stdin JSON has `session_id`, `cwd`, `hook_event_name`; Notification adds `message` and `notification_type` (`permission_prompt`, `idle_prompt`, `elicitation_dialog`, ...). The script itself ignores other notification types, so the matcher is a second filter, not the only one.
- Only `permission_prompt` and `elicitation_dialog` mean "Claude is blocked on you right now". `idle_prompt` means "Claude has finished and waits for your next message". If the owner finds that noisy, drop it from the matcher (one word).
- The script prints nothing, exits 0 always, about 5 ms for a clear and 8 ms for a needs event (measured on this PC). For events that do not need a file it exits before any process is started.
- PreToolUse/PostToolUse run on every tool call; the script only does work when a needs-file for that session exists.
- Event files live in `$XDG_RUNTIME_DIR/island/claude/` (tmpfs, gone at logout). To remove the hooks again: delete these six entries.
