// An optional section of the producer report. A missing section is normal for
// older scripts. Reject the whole section on ambiguity, independently of the
// checked inventory and input reads. Never copy arbitrary producer fields.
type Dependencies = {
  files: Array<{ path: string; sha256: string }>;
  packages: Array<{ name: string; version: string; sha256?: string }>;
  settings: Array<{ name: string; sha256: string }>;
};
export type DependencyReport = { dependencies?: Dependencies; dependencyIssue?: 'limit' | 'invalid' };

const sha = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const projectPath = (name: unknown) => typeof name === 'string' && name.length <= 256 &&
  !/[\x00-\x1f\x7f\\:*?"<>|]/.test(name) && name.split('/').every(part =>
    part.length && part.trim() === part && !part.endsWith('.') && !['.rho', '.git'].includes(part.toLowerCase()));

export function dependencyReport(data: any): DependencyReport {
  if (data === undefined) return {};
  const invalid = { dependencyIssue: 'invalid' } as const;
  if (!Array.isArray(data?.files) || !Array.isArray(data.packages) || !Array.isArray(data.settings)) return invalid;
  const count = data.files.length + data.packages.length + data.settings.length;
  if (count > 32) return { dependencyIssue: 'limit' };
  if (!count) return invalid;
  const dependencies: Dependencies = { files: [], packages: [], settings: [] };
  for (const f of data.files) {
    if (!projectPath(f?.path) || !sha(f.sha256) || dependencies.files.some(x => x.path === f.path)) return invalid;
    dependencies.files.push({ path: f.path, sha256: f.sha256 });
  }
  for (const p of data.packages) {
    if (typeof p?.name !== 'string' || !/^[A-Za-z][A-Za-z0-9.]{0,63}$/.test(p.name) ||
        typeof p.version !== 'string' || p.version.length > 64 || !/^\d+(?:[.-]\d+)+$/.test(p.version) ||
        (p.sha256 !== undefined && !sha(p.sha256)) || dependencies.packages.some(x => x.name === p.name)) return invalid;
    dependencies.packages.push({ name: p.name, version: p.version, ...(p.sha256 ? { sha256: p.sha256 } : {}) });
  }
  for (const s of data.settings) {
    if (typeof s?.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(s.name) ||
        !sha(s.sha256) || dependencies.settings.some(x => x.name === s.name)) return invalid;
    dependencies.settings.push({ name: s.name, sha256: s.sha256 });
  }
  return { dependencies };
}
