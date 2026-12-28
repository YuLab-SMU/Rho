// Agent commands treat backslashes literally. The MCP editor also reads the
// JSON string escapes it writes in double quotes. Neither runs a shell.
export function commandWords(line: string, mode: 'literal' | 'json' = 'literal'): string[] | null {
  const words: string[] = [];
  let word = '', started = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (/\s/.test(char)) {
      if (started) words.push(word);
      word = '';
      started = false;
      continue;
    }
    started = true;
    if (char !== '"' && char !== "'") {
      word += char;
      continue;
    }
    const escaped = mode === 'json' && char === '"';
    const start = i++;
    while (i < line.length && line[i] !== char) {
      if (escaped && line[i] === '\\') i++;
      i++;
    }
    if (i >= line.length) return null;
    const value = line.slice(start + 1, i);
    if (escaped && value.includes('\\')) {
      try { word += JSON.parse(line.slice(start, i + 1)); }
      catch { word += value.replace(/\\(.)/g, '$1'); } // Legacy MCP escapes
    } else word += value;
  }
  if (started) words.push(word);
  return words;
}
