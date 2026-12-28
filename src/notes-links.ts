// Link discovery and plain text labels do not need a Markdown syntax tree.
export function notesPath(target: string): string | null {
  let value = target.trim().replace(/^<|>$/g, '');
  if (!value || value.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  value = value.replace(/[?#].*$/, '');
  if (value.endsWith('/')) return null;
  try { value = decodeURIComponent(value); } catch { /* kept as written */ }
  value = value.replace(/^\.?\//, '').replace(/\/+$/, '');
  if (!value || value.split('/').some(part => part === '..' || part === '.git' || part === '.rho')) return null;
  return value;
}

const linkPattern = /(!?)\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const codePath = /`([\w@.\/-]+\.[A-Za-z0-9]{1,6})`/g;
const fileExtension = /\.(csv|tsv|txt|json|jsonl|ya?ml|toml|md|qmd|rmd|ipynb|html?|pdf|png|jpe?g|gif|svg|webp|tiff?|py|r|jl|sh|js|mjs|ts|sql|xlsx?|parquet|feather|rds|rdata|h5|h5ad|hdf5|npy|npz|pkl|log|gz|zip|bam|sam|vcf|bed|gtf|gff3?|fasta|fa|fastq|fq|mtx|nc)$/i;

export function linksOf(source: string): string[] {
  const found = new Set<string>();
  const add = (target: string) => { const path = notesPath(target); if (path) found.add(path); };
  for (const m of source.matchAll(linkPattern)) add(m[3]!);
  for (const m of source.replace(linkPattern, ' ').matchAll(codePath)) if (m[1]!.includes('/') || fileExtension.test(m[1]!)) add(m[1]!);
  return [...found];
}

export function plainText(source: string): string {
  const unmarked = source.replace(linkPattern, (_, _image, label) => label).replace(/^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/gm, '');
  const code: string[] = [];
  const held = unmarked.replace(/`([^`]*)`/g, (_, inner) => '\u0000' + (code.push(inner) - 1) + '\u0000');
  const plain = held.replace(/(\*{1,3})(?=\S)([^*]+?)(?<=\S)\1/g, '$2').replace(/(^|[^\w])(_{1,3})(?=\S)([^_]+?)(?<=\S)\2(?![\w])/g, '$1$3');
  return plain.replace(/\u0000(\d+)\u0000/g, (_, i) => code[Number(i)]!).replace(/\s+/g, ' ').trim();
}
