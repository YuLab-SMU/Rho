# Capturing Rho screens, storyboards and replays

`rho capture` ships with `@rho-workspace/rho` (`rho capture --help`, `rho capture doctor [--json]`). PNG shots need Chromium/Chrome/Edge (or Playwright Chromium); GIF, MP4 and WebM encoding also uses `ffmpeg` and `ffprobe`.

The canonical workflow is the operation Skill [`rho.capture`](../operations/rho-capture/SKILL.md). When connected over MCP or from a shell, read it via SEP-2640 `skills/get` (`rho.capture`), `skill.read`, or `rho tool skills rho.capture --as NAME`. This reference stays a thin pointer so the capture workflow has one source of truth.
