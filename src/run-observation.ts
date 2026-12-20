// A fixed, narrow wire format from the optional R runner. It shares the
// script process and stdout. A well-formed record is an observation, never
// independent proof of execution, causality, or exhaustive dependency use.
export type ObservedItem = {
  kind: 'file' | 'child' | 'package' | 'setting';
  name: string; sha256: string | null; version: string | null;
};
export type RunObservation = {
  runtime: { version: string; platform: string };
  inputs: { argument: number; sha256: string }[];
  items: ObservedItem[];
  partial: boolean;
};

const prefix = 'RHO_OBSERVATION_V1\t';
const digest = /^[0-9a-f]{64}$/;
const isDigest = (s: unknown): s is string => typeof s === 'string' && digest.test(s);
const publicName = /^RHO_PUBLIC_(?![A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASS|AUTH|CREDENTIAL|PRIVATE))[A-Z][A-Z0-9_]{0,51}$/;
const safeFile = (s: string) => Buffer.byteLength(s) <= 256 && /^[\p{L}\p{N}_-][\p{L}\p{N}_./-]*\.[Rr]$/u.test(s) &&
  s.split('/').every(p => p && !p.startsWith('.') && !p.endsWith('.'));

// Apply the same projection at intake and on offline graph reads. In
// particular, never echo unknown data, child arguments or unselected settings.
export function checkedObservation(raw: any, options: any, inputs: { argument: number }[]): RunObservation | undefined {
  const selected = options?.publicSettings;
  if (!Array.isArray(selected) || selected.length > 8 || !selected.every(s => typeof s === 'string' && publicName.test(s)) ||
      typeof raw?.partial !== 'boolean' || !Array.isArray(raw.inputs) || !Array.isArray(raw.items) ||
      raw.items.length + raw.inputs.length > 32) return;
  const { version, platform } = raw.runtime ?? {};
  if (typeof version !== 'string' || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version) ||
      typeof platform !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(platform)) return;
  const result: RunObservation = { runtime: { version, platform }, partial: raw.partial, inputs: [], items: [] };
  for (const i of raw.inputs) {
    if (!isDigest(i?.sha256) || !inputs.some(x => x.argument === i.argument) ||
        result.inputs.some(x => x.argument === i.argument)) return;
    result.inputs.push({ argument: i.argument, sha256: i.sha256 });
  }
  for (const entry of raw.items) {
    const { kind, name, version, sha256 } = entry ?? {};
    if (typeof name !== 'string' || result.items.some(e => e.kind === kind && e.name === name)) return;
    if (kind === 'package') {
      if (!/^[A-Za-z][A-Za-z0-9.]{0,63}$/.test(name) || sha256 !== null || typeof version !== 'string' ||
          version.length > 64 || !/^\d+(?:[.-]\d+)+$/.test(version)) return;
    } else {
      if (version !== null || !isDigest(sha256)) return;
      if (kind === 'setting' ? !selected.includes(name) : !['file', 'child'].includes(kind) || !safeFile(name)) return;
    }
    result.items.push({ kind, name, version, sha256 });
  }
  return result;
}

export function readObservation(lines: string[], options: unknown, inputs: { argument: number }[]) {
  const matches = lines.filter(s => s.startsWith(prefix));
  if (matches.length !== 1) return;
  const [version, platform, flag, ...cells] = matches[0]!.slice(prefix.length).split('\t');
  if ((flag !== '0' && flag !== '1') || cells.length % 3 || cells.length > 96) return;
  const raw = { runtime: { version, platform }, partial: flag === '1', inputs: [] as unknown[], items: [] as unknown[] };
  for (let i = 0; i < cells.length; i += 3) {
    const kind = cells[i], name = cells[i + 1]!, value = cells[i + 2];
    if (kind === 'input') {
      if (!/^[1-9]\d?$/.test(name)) return;
      raw.inputs.push({ argument: Number(name), sha256: value });
    } else raw.items.push({ kind, name, version: kind === 'package' ? value : null, sha256: kind === 'package' ? null : value });
  }
  return checkedObservation(raw, options, inputs);
}
