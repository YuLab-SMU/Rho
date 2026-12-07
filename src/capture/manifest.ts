import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CaptureError, type CaptureManifest } from './types.js';

const secretPattern = /"(token|secret|password|authorization)"\s*:\s*"[^"]{8,}"/gi;
const bearerPattern = /Bearer\s+[A-Za-z0-9._-]{16,}/g;

// Normalizes machine-specific prefixes out of diagnostic and path fields so capture manifests can
// be archived or shared safely without leaking home directory names or credentials.
export function redactText(text: string, extraPrefixes: string[] = []): string {
  const prefixes = [os.homedir(), os.tmpdir(), ...extraPrefixes]
    .filter(p => typeof p === 'string' && p.length > 3)
    .sort((a, b) => b.length - a.length);
  let out = text;
  const home = os.homedir();
  for (const prefix of prefixes) {
    const replacement = prefix === home ? '<home>' : '<path>';
    out = out.split(prefix).join(replacement);
  }
  return out;
}

export function serializeManifest(manifest: CaptureManifest, extraPrefixes: string[] = []): string {
  const safe: CaptureManifest = {
    ...manifest,
    outputs: manifest.outputs.map(o => ({ ...o, path: redactText(o.path, extraPrefixes) })),
    diagnostics: {
      ...manifest.diagnostics,
      pageErrors: manifest.diagnostics.pageErrors.map(e => redactText(e, extraPrefixes)),
      consoleErrors: manifest.diagnostics.consoleErrors.map(e => redactText(e, extraPrefixes)),
      httpErrors: manifest.diagnostics.httpErrors.map(e => ({ ...e, url: redactText(e.url, extraPrefixes) })),
    },
  };
  const text = JSON.stringify(safe, null, 2) + '\n';
  if (secretPattern.test(text) || bearerPattern.test(text)) {
    throw new CaptureError(
      'failed',
      'Refusing to write capture manifest because credential-like text was detected.',
      'Check that no tokens or secrets appear in storyboard names, URLs or error logs.',
    );
  }
  return text;
}

export async function writeManifest(filePath: string, manifest: CaptureManifest, extraPrefixes: string[] = []): Promise<string> {
  const target = path.resolve(filePath);
  const text = serializeManifest(manifest, extraPrefixes);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, text, 'utf8');
  return target;
}
