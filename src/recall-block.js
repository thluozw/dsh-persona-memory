import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { blockShares, notesSection } from './memory/notes.js';

/**
 * The memory block a session starts with: the wiki catalog (a map to look over first), then her notes,
 * then the most recent chat turns. Built once per trigger, left in the session history afterwards, and
 * rebuilt only when a new session, a compaction, or a cold return asks for it.
 */
export function createRecallBlock({ store, dataDir, timeZone, config, memoryTurns, noteLines }) {
  const wikiDir = join(dataDir, '认识');
  const noteFile = join(dataDir, 'note.md');
  const memorySource = 'persona-memory/recall';
  let blockScope = 0;

  const readText = (file) => {
    try { return file && existsSync(file) ? readFileSync(file, 'utf8').trim() : ''; }
    catch { return ''; }
  };

  /** The catalog she wrote, capped; pages are named here, their bodies stay on disk. */
  function catalog() {
    const text = readText(join(wikiDir, '目录.md'));
    if (!text) return '';
    const chars = Array.from(text);
    const cap = 2000;
    return chars.length > cap ? `${chars.slice(0, cap).join('')}\n（目录后面还有 ${chars.length - cap} 字）` : text;
  }

  function notes() {
    const text = readText(noteFile);
    if (!text) return [];
    return text.split(/\r?\n/).map(l => l.trimEnd()).filter(Boolean).slice(-noteLines);
  }

  /** The most recent archived turns, oldest-first, as short JSON lines. */
  function recentTurns(count) {
    if (!store || count <= 0) return '';
    try {
      const rows = store.db.prepare(`SELECT json_extract(body,'$.role') role,
        json_extract(body,'$.content') content, json_extract(body,'$.occurredAt') at
        FROM records ORDER BY sequence DESC LIMIT ?`).all(count).reverse();
      if (!rows.length) return '';
      const lines = rows.map(r => JSON.stringify({
        role: r.role === 'user' ? 'user' : 'assistant',
        time: String(r.at || '').slice(0, 16).replace('T', ' '),
        content: String(r.content || '').slice(0, 800),
      }));
      return `这是我们最近的聊天记录（最近 ${rows.length} 条）：\n${lines.join('\n')}`;
    } catch { return ''; }
  }

  /** Build the block. Called only when a refresh is due, not every step. */
  function build() {
    const cat = catalog();
    const ns = notes();
    const shares = blockShares({ notes: noteLines, turns: memoryTurns }, ns.length);
    const shown = shares.notes ? ns.slice(-shares.notes) : [];
    const chat = recentTurns(shares.turns);
    const body = [
      cat,
      shown.length ? notesSection(shown, noteFile) : '',
      chat,
    ].filter(Boolean).join('\n\n');
    if (!body) return undefined;
    blockScope += 1;
    return createUserMessage({
      content: [{ type: 'text', text: body }],
      source: { kind: memorySource, form: 'recall', scope: blockScope },
    });
  }

  return {
    kind: memorySource,
    /** True when a message is one of our injected blocks. */
    isBlock: (message) => message?.source?.kind === memorySource,
    build,
    /** Rebuild triggers: a new session, a compaction ending, or a cold return. */
    shouldRefresh(session, state) {
      return state.reload === true;
    },
  };
}
