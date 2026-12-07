import { readFileSync } from 'node:fs';
import { parseSkillFile, SkillDeclaration, digest } from '@rho-workspace/plugin-contracts';

const readSkillFile = (url: URL) => parseSkillFile(url.href, readFileSync(url, 'utf8'));

// Operational guidance for Rho's built-in UI and action capture subsystem, served as rho.capture.
const captureContent = readSkillFile(new URL('../skills/rho/operations/rho-capture/SKILL.md', import.meta.url)).body;

export const captureSkill: SkillDeclaration = {
  id: 'rho.capture',
  version: '1.0',
  content: captureContent,
  digest: digest(captureContent),
  intent: 'Capture Rho screens, deterministic layout storyboards, live CDP motion interactions and read-only conversation replays to PNG, GIF, MP4 or WebM with a redacted manifest.',
  failureRecipes: [
    { kind: 'browser_missing', message: 'No Chromium-based browser could be started.', next: 'Run "rho capture doctor" and install Chrome/Edge or pass --browser PATH.' },
    { kind: 'encoder_missing', message: 'ffmpeg or ffprobe is required for GIF, MP4 or WebM.', next: 'Install ffmpeg (e.g. brew install ffmpeg), or export a PNG screenshot instead.' },
    { kind: 'busy', message: 'Another capture is already running (maxConcurrent = 1).', next: 'Wait for the active capture to finish, then retry.' },
    { kind: 'limit', message: 'Capture exceeded a declared viewport, step, frame, duration or output byte budget.', next: 'Reduce viewport, width, fps, maxDurationMs or step count and capture again.' },
  ],
  verify: {
    command: 'node --test test/capture.test.mjs',
    description: 'Verifies URL addressing, ffmpeg even-dimension encoding, manifest redaction, paint-settled storyboard capture, read-only replay, CDP motion capture and browser:local export authorization.',
  },
};
