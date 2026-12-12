import { writeFileSync, renameSync, existsSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';

/** Atomic-ish durable write: same directory temp file + rename, so readers never see a half-written file. */
export function durableWrite(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, text, 'utf8');
  try {
    renameSync(tmp, file);
  } catch (error) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw error;
  }
}

/** Split markdown by `## heading` into a Map of heading -> body. */
export function parseSections(text, known) {
  const result = new Map();
  const lines = String(text ?? '').split(/\r?\n/);
  let current = null;
  let buf = [];
  const flush = () => {
    if (current === null) return;
    result.set(current, buf.join('\n').trim());
    buf = [];
  };
  for (const line of lines) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) {
      flush();
      const name = m[1].trim();
      if (!known || known.includes(name)) current = name;
      else current = null;
    } else if (current !== null) {
      buf.push(line);
    }
  }
  flush();
  return result;
}

export const errorText = (error) => error instanceof Error ? error.message : String(error);
