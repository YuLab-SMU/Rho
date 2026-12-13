import { readFileSync } from 'node:fs';
import { parseSkillFile, SkillDeclaration, digest } from '@rho-workspace/plugin-contracts';

const readSkillFile = (url: URL) => parseSkillFile(url.href, readFileSync(url, 'utf8'));

// Operational guidance for Agent Visual Lens, served as rho.visual-lens.
const visualLensContent = readSkillFile(new URL('../skills/rho/operations/rho-visual-lens/SKILL.md', import.meta.url)).body;

export const visualLensSkill: SkillDeclaration = {
  id: 'rho.visual-lens',
  version: '1.0',
  content: visualLensContent,
  digest: digest(visualLensContent),
  intent: 'Inspect rendered Rho WebUI pages and the person\'s active live browser tab as a compact Shadow-DOM/iframe visual tree and optional multimodal image via rho_visual_read, visual.read or rho visual.',
  requires: ['visual.read'],
  example: { method: 'visual.read', input: { mode: 'tree', target: 'live' } },
  failureRecipes: [
    { kind: 'unavailable', message: 'No Chromium-based browser could be started for pixel rendering.', next: 'Run "rho visual doctor" and install Chrome/Edge, or call visual.read with mode="tree" when a live browser tab is open.' },
    { kind: 'conflict', message: 'Visual renderer concurrency limit reached.', next: 'Wait briefly for the active render to finish or pass mode="tree" to read the synced live visual tree immediately.' },
    { kind: 'limit', message: 'Visual payload exceeded maxImageBytes or maxTreeBytes.', next: 'Pass format="webp", a smaller maxWidth (e.g. 960), or crop a single pane with view="<viewId>".' },
  ],
  verify: {
    command: 'npm run test:visual',
    description: 'Verifies live browser session sync, warm headless rendering with idle TTL, Shadow-DOM and sandboxed iframe extraction, multimodal MCP image+text delivery and rho visual CLI.',
  },
};
