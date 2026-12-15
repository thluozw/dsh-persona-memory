import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { formatLocalTime } from './time.js';
import { createMemoryStore } from './memory/store-core.js';
import { errorText } from './util.js';

/**
 * Archive store: a single SQLite database for conversation records and appended notes.
 * The database is the canonical copy; a daily JSONL export is written for humans.
 */
export function createArchiveStore(config, faults = { set() {}, clear() {} }) {
  if (!config || typeof config.dataDir !== 'string' || !config.dataDir)
    throw new TypeError('persona-memory: dataDir is required');
  const root = config.dataDir;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const directory = join(root, 'conversations');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(root, 'archive.sqlite'));
  let closed = false;
  db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
  CREATE TABLE IF NOT EXISTS records (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT, recordId TEXT NOT NULL UNIQUE,
    day TEXT NOT NULL, occurredAt TEXT NOT NULL, turnId TEXT NOT NULL, sourceSeq INTEGER NOT NULL,
    body TEXT NOT NULL, fileOffset INTEGER, fileBytes INTEGER
  );
  CREATE INDEX IF NOT EXISTS recordOrder ON records(day DESC, occurredAt DESC, recordId DESC);
  CREATE INDEX IF NOT EXISTS turnOrder ON records(turnId, sourceSeq);
  CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, exportedBytes INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS archiveMeta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
  INSERT OR IGNORE INTO archiveMeta VALUES ('revision', 0);
  CREATE TABLE IF NOT EXISTS progress (sessionId TEXT PRIMARY KEY, nextSeq INTEGER NOT NULL, turn INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS notes (sequence INTEGER PRIMARY KEY AUTOINCREMENT, line TEXT NOT NULL UNIQUE, retiredAt TEXT NOT NULL);`);

  const memory = createMemoryStore(db, { timeZone: config.timeZone || 'Asia/Shanghai' });
  const dayOf = (record) => formatLocalTime(new Date(record.occurredAt), config.timeZone || 'Asia/Shanghai').slice(0, 10);
  const fileFor = (day) => join(directory, `${day}.jsonl`);
  const bump = () => db.exec("UPDATE archiveMeta SET value = value + 1 WHERE key='revision'");

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function append(records) {
    if (!records || !records.length) return 0;
    let inserted = 0;
    transaction(() => {
      const insert = db.prepare(`INSERT OR IGNORE INTO records
        (recordId, day, occurredAt, turnId, sourceSeq, body) VALUES (?,?,?,?,?,?)`);
      for (const r of records) {
        const day = dayOf(r);
        const info = insert.run(r.recordId, day, r.occurredAt, r.turnId, r.sourceSeq, JSON.stringify(r));
        inserted += info.changes ?? 0;
      }
      if (inserted) bump();
    });
    return inserted;
  }

  function addNote(line) {
    let added = false;
    transaction(() => {
      const info = db.prepare('INSERT OR IGNORE INTO notes (line, retiredAt) VALUES (?, ?)').run(line, '');
      added = (info.changes ?? 0) > 0;
      if (added) bump();
    });
    return added;
  }

  function sessionIds() {
    // Sessions that actually have archived records. `progress` is a resume cursor and stays empty
    // here, so reading it made memory_find see no searchable sessions at all.
    return memory.sessionIds();
  }

  function progressOf(sessionId) {
    const row = db.prepare('SELECT nextSeq, turn FROM progress WHERE sessionId=?').get(sessionId);
    return row ? { nextSeq: row.nextSeq, turn: row.turn } : undefined;
  }

  function setProgress(sessionId, nextSeq, turn) {
    transaction(() => {
      db.prepare(`INSERT INTO progress (sessionId, nextSeq, turn) VALUES (?,?,?)
        ON CONFLICT(sessionId) DO UPDATE SET nextSeq=excluded.nextSeq, turn=excluded.turn`)
        .run(sessionId, nextSeq, turn);
    });
  }

  return {
    db,
    append,
    addNote,
    sessionIds,
    progressOf,
    setProgress,
    find: (params, sessions, upTo, take) => memory.find(params, sessions, upTo, take),
    count: (params, sessions, upTo) => memory.count(params, sessions, upTo),
    item: (record) => memory.item(record),
    byRecordId: (id) => memory.byRecordId(id),
    read: (ref, canSee) => memory.read(ref, canSee),
    snapshot: () => memory.snapshot(),
    close() { if (!closed) { closed = true; db.close(); } },
  };
}
