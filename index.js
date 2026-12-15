import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session';
import z from '@deepseek-ai/schemastery';

import { readPersona, renderPersona } from './src/persona.js';
import { DEFAULT_SELF_MAX_CHARS, renderSelf } from './src/self.js';
import { readTemplate, renderWorldPrompt } from './src/template.js';
import { createMemory } from './src/memory/service.js';
import { normalizeFind, normalizeRead, DEFAULT_FIND_LIMIT, TOOL_FIND_LIMIT } from './src/memory/service.js';
import { createNotes } from './src/memory/notes.js';
import { createArchiveStore } from './src/store.js';
import { conversationRecordId, extractConversationRecords, isOrdinarySession, visibleText } from './src/archive.js';
import { parseSections, errorText } from './src/util.js';
import { createRecallBlock } from './src/recall-block.js';

const HERE = dirname(fileURLToPath(import.meta.url));

export const name = 'persona-memory';
export const inject = ['sessionController'];

export const Config = z.object({
  dataDir: z.string().default(''),
  timeZone: z.string().default('Asia/Shanghai'),
  personaEnabled: z.boolean().default(true),
  memoryEnabled: z.boolean().default(true),
  recallEnabled: z.boolean().default(false),
  personaText: z.string().default('').description('人格内容；留空则用数据目录里的 persona.md'),
  personaFile: z.string().default(''),
  selfFile: z.string().default(''),
  templateFile: z.string().default(''),
  selfMaxChars: z.number().step(1).min(1).default(DEFAULT_SELF_MAX_CHARS),
  companionName: z.string().default('伙伴'),
  partnerName: z.string().default('你'),
  memoryTurns: z.number().step(1).min(0).default(30),
  noteLines: z.number().step(1).min(0).max(80).default(50),
  sessions: z.array(z.string()).default([]),
});

const truthy = (v) => v === true || v === 'true' || v === 1 || v === '1';
const cap = (n) => (Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0);

function resolveDataDir(config) {
  const raw = config.dataDir || '';
  // Default outside the package so an install upgrade never touches the user's memory.
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  const fallback = join(dshHome, 'persona-memory');
  const dir = raw ? (isAbsolute(raw) ? raw : resolve(raw)) : fallback;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Read a text file, returning '' when absent or unreadable. */
function readText(file) {
  try { return file && existsSync(file) ? readFileSync(file, 'utf8').trim() : ''; }
  catch { return ''; }
}

export function apply(ctx, inputConfig) {
  const config = {
    dataDir: '', timeZone: 'Asia/Shanghai',
    personaEnabled: true, memoryEnabled: true, recallEnabled: false,
    personaFile: '', selfFile: '', templateFile: '',
    personaText: '',
    selfMaxChars: DEFAULT_SELF_MAX_CHARS,
    companionName: '伙伴', partnerName: '你',
    memoryTurns: 30, noteLines: 50, sessions: [],
    ...(inputConfig || {}),
  };
  const dataDir = resolveDataDir(config);
  const timeZone = config.timeZone || 'Asia/Shanghai';
  const personaOn = truthy(config.personaEnabled);
  const memoryOn = truthy(config.memoryEnabled);

  // Files live under dataDir by default; explicit Config paths win.
  const personaFile = config.personaFile || join(dataDir, 'persona.md');
  const selfFile = config.selfFile || join(dataDir, '我.md');
  const templateFile = config.templateFile || join(HERE, 'template.md');
  const companionName = config.companionName || '伙伴';
  const partnerName = config.partnerName || '你';
  const noteFile = join(dataDir, 'note.md');
  const wikiDir = join(dataDir, '认识');
  const diaryDir = join(dataDir, 'diary');
  for (const dir of [wikiDir, diaryDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });

  const faults = { set() {}, clear() {} };
  const store = memoryOn ? createArchiveStore({ dataDir, timeZone }, faults) : undefined;

  // ---- Memory service (file-backed: notes / diary / wiki + chat archive) ----
  const notes = memoryOn ? createNotes({ file: noteFile, now: () => new Date() }) : undefined;
  const memory = memoryOn
    ? createMemory({
        store,
        timeZone,
        sources: { wikiDir, diaryDir },
        now: () => new Date(),
        visible: (sessionId) => {
          const allowed = (config.sessions || []).map(String);
          return allowed.length === 0 || allowed.includes(sessionId);
        },
      })
    : undefined;

  // ---- Persona module: one system-prompt section per agent ----
  const personaDisposers = new Map();
  if (personaOn) {
    const sectionText = () => {
      // Read the live config object each time so a settings/session toggle takes effect without a restart.
      const on = truthy(config.personaEnabled);
      if (!on) return '';
      // personaText (edited in Settings) wins over the file on disk.
      const persona = config.personaText && String(config.personaText).trim()
        ? String(config.personaText).trim()
        : renderPersona(readPersona(personaFile));
      const template = readTemplate(templateFile).text;
      const self = { file: selfFile, text: renderSelf(selfFile, config.selfMaxChars), maxChars: config.selfMaxChars };
      const memOn = truthy(config.memoryEnabled);
      const body = renderWorldPrompt({
        names: { companion: config.companionName || companionName, partner: config.partnerName || partnerName },
        conversationsDir: join(dataDir, 'conversations'),
        memoryTools: memOn,
        wikiDir: memOn ? wikiDir : undefined,
        noteFile: memOn ? noteFile : undefined,
        ...(memOn ? { life: { roomDir: dataDir, diaryDir, schedule: () => ({ wake: '09:00' }) } } : {}),
      }, template, self, false);
      return [persona, body].filter(Boolean).join('\n\n');
    };
    const registerPersona = (agent) => {
      if (personaDisposers.has(agent)) return;
      const prompt = agent.ctx?.systemPrompt;
      if (!prompt) return;
      const personaOrder = typeof prompt.getSectionOrder === 'function'
        ? prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') : 0;
      const dispose = prompt.section({
        name: 'persona-memory/persona',
        order: (Number.isFinite(personaOrder) ? personaOrder : 0) + 1,
        text: () => sectionText(),
      });
      const off = () => { dispose(); personaDisposers.delete(agent); };
      personaDisposers.set(agent, off);
      agent.ctx.effect(() => off);
    };
    ctx.on('agent/created', ({ agent }) => registerPersona(agent));
    // A plugin reload (for example after the persona is edited in Settings) must also cover
    // agents that already exist, otherwise those sessions keep the previous text.
    try {
      for (const agent of ctx.get('agents')?.list?.() ?? []) registerPersona(agent);
    } catch { /* the registry may not be ready yet */ }
  }

  // ---- Memory tools ----
  const toolDisposers = new Map();
  if (memoryOn) {
    const toolDef = (name, description, parameters, run) => ({
      name,
      description,
      parameters,
      output: {
        schema: { type: 'string' },
        render: (_args, result) => [{ type: 'text', text: String(result ?? '') }],
      },
      execute: async (args) => {
        try { return await run(args || {}); }
        catch (error) { return `错误：${errorText(error)}`; }
      },
    });
    const findTool = toolDef(
      'memory_find',
      '按关键词、时间、种类或来源查找长期记忆：聊天、日记和认识页。词按空格分开，最多 5 个；同处命中越多排越前。',
      {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要找的词，空格分隔，最多 5 个' },
          kinds: { type: 'array', items: { type: 'string', enum: ['conversation', 'diary', 'wiki'] } },
          from: { type: 'string', description: '起始时间（ISO 8601）' },
          to: { type: 'string', description: '结束时间（ISO 8601）' },
          sourceId: { type: 'string' },
          limit: { type: 'number' },
          order: { type: 'string', enum: ['newest', 'oldest'] },
        },
      },
      async (args) => {
        const input = {
          ...args,
          ...(args.from ? { fromMs: Date.parse(args.from) } : {}),
          ...(args.to ? { toMs: Date.parse(args.to) } : {}),
          limit: cap(args.limit) || TOOL_FIND_LIMIT,
          order: args.order === 'oldest' ? 'oldest' : 'newest',
        };
        const page = await memory.find(input);
        const lines = page.items.map((item, i) => {
          const text = item.content ? item.content.slice(0, 300) : (item.excerpt || '');
          return `${i + 1}. [${item.kind}] ${item.title} ${item.time}\n   ${String(text).replace(/\s+/g, ' ')}\n   ref=${item.ref}`;
        });
        return `找到 ${page.items.length} 条，还有 ${page.remaining} 条。\n${lines.join('\n')}${page.items.length ? '\n\n用 memory_read 按 ref 读全文。' : '\n照字面没找到，可以换个词，或去掉 query 翻那几天。'}`;
      },
    );
    const readTool = toolDef(
      'memory_read',
      '按 memory_find 给出的 ref 读一条记忆的全文。',
      {
        type: 'object',
        properties: { ref: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } },
        required: ['ref'],
      },
      async (args) => {
        const item = await memory.read({ ref: args.ref, offset: cap(args.offset), limit: cap(args.limit) || 4000 });
        const head = `[${item.kind}] ${item.title} ${item.time}\n`;
        return head + item.content;
      },
    );
    const noteTool = toolDef(
      'note_add',
      '把下次开口前想先记得的事写成笔记，一条一行，只往后加。',
      {
        type: 'object',
        properties: { notes: { type: 'array', items: { type: 'string' }, description: '要记下的条目，一条一件事' } },
        required: ['notes'],
      },
      async (args) => {
        const given = typeof args.notes === 'string' ? [args.notes] : args.notes;
        if (!Array.isArray(given) || !given.length || given.length > 20)
          throw new Error('notes 要 1 到 20 条文字');
        const stamped = given.map((n) => `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} ${String(n).replace(/\s+/g, ' ').trim().replace(/^[-*]\s*/, '')}`);
        for (const line of stamped) await notes.add(line);
        store.addNote(stamped.join('\n'));
        return `记下了 ${stamped.length} 条。`;
      },
    );
    const registerTools = (agent) => {
      if (toolDisposers.has(agent)) return;
      const reg = agent.ctx?.tools?.register;
      if (!reg) return;
      const offs = [findTool, readTool, noteTool].map((t) => reg.call(agent.ctx.tools, t));
      const off = () => { for (const o of offs) o?.(); toolDisposers.delete(agent); };
      toolDisposers.set(agent, off);
      agent.ctx.effect(() => off);
    };
    ctx.on('agent/created', ({ agent }) => registerTools(agent));
    // Tools registered on agent.ctx outlive a plugin reload, so cover agents that already exist
    // (a reload must not leave an existing session without memory tools).
    try {
      for (const agent of ctx.get('agents')?.list?.() ?? []) registerTools(agent);
    } catch { /* the registry may not be ready yet */ }
  }

  // ---- Memory block injection: build once, leave in the session, rebuild on refresh ----
  if (memoryOn && store && truthy(config.recallEnabled)) {
    const recall = createRecallBlock({
      store, dataDir, timeZone, config,
      memoryTurns: Number.isFinite(config.memoryTurns) ? config.memoryTurns : 30,
      noteLines: Number.isFinite(config.noteLines) ? config.noteLines : 50,
    });
    // Per-session state: whether the next step should rebuild the block.
    const states = new Map();
    const stateOf = (sessionId) => {
      let s = states.get(sessionId);
      if (!s) { s = { reload: true, lastRequestAt: undefined, pendingId: undefined }; states.set(sessionId, s); }
      return s;
    };
    const coldHours = 24;

    // Refresh triggers: a new session starts with reload=true; a compaction or a cold return sets it again.
    ctx.on('session/event', (session, event) => {
      if (!isOrdinarySession(session.header)) return;
      const s = stateOf(session.id);
      if (event.type === 'compaction/end' && event.data?.error === undefined) s.reload = true;
      if (event.type === 'turn/start' && s.lastRequestAt !== undefined &&
          Date.now() - s.lastRequestAt >= coldHours * 3600_000) s.reload = true;
    });
    ctx.on('agent/request', async (payload, next) => {
      const s = stateOf(payload.agent.session.id);
      s.lastRequestAt = Date.now();
      return next();
    });

    ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
      let decision = await next();
      if (decision.kind !== 'enter' || signal.aborted) return decision;
      const s = stateOf(agent.session.id);
      if (!s.reload) return decision;
      // Only a turn that actually brings a user message should start with a memory block.
      const startsChat = step === 1 && decision.messages.some(m => m.source?.kind === 'user');
      if (!startsChat) return decision;
      const block = recall.build();
      if (!block) { s.reload = false; return decision; }
      s.pendingId = block.id;
      return { ...decision, messages: [block, ...decision.messages] };
    });
    // Once the block is admitted, stop rebuilding; it stays in the session history.
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'user/message') return;
      const s = states.get(session.id);
      if (s && s.pendingId && event.data?.id === s.pendingId) {
        s.reload = false;
        s.pendingId = undefined;
      }
    });
    ctx.on('agent/disposed', ({ agent }) => states.delete(agent.session.id));
  }

  // ---- Archive conversation events into sqlite (post-commit, never blocks the agent) ----
  if (memoryOn && store) {
    ctx.on('session/event', (session, event) => {
      if (!isOrdinarySession(session.header)) return;
      if (!isAppendSurfaceEvent(event)) return;
      if (event.type !== 'user/message' && event.type !== 'assistant/message') return;
      const records = extractConversationRecords(event, {
        header: session.header,
        worldId: 'persona-memory',
        inheritedEventCount: 0,
        turn: event.type === 'assistant/message' ? event.data.turn : (store.progressOf(session.id)?.turn || 1),
      });
      if (records.length) store.append(records);
    });
  }

  // ---- Settings API: the Settings page and the header toggle read/write this ----
  const API_PATH = '/persona-memory-api';
  const readBody = (req, limit = 1_000_000) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
  const currentSettings = () => ({
    personaEnabled: truthy(config.personaEnabled),
    memoryEnabled: truthy(config.memoryEnabled),
    recallEnabled: truthy(config.recallEnabled),
    personaText: String(config.personaText ?? ''),
    companionName: String(config.companionName ?? ''),
    partnerName: String(config.partnerName ?? ''),
    memoryTurns: Number(config.memoryTurns ?? 30),
    noteLines: Number(config.noteLines ?? 50),
    dataDir,
  });
  /** Persist a partial settings update through the profile config editor. */
  const saveSettings = async (patch) => {
    const editor = ctx.get('configEditor');
    if (!editor) throw new Error('这个 profile 无法保存配置（缺少 configEditor）');
    const entry = ctx.fiber?.entry
      ?? editor.entries().find((e) => e?.id === 'persona-memory' || e?.options?.id === 'persona-memory');
    if (!entry) throw new Error('找不到本插件的配置条目');
    await editor.edit(entry, (current) => ({ ...current, ...patch }));
  };
  const webServer = ctx.get('webServer');
  if (webServer) {
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: API_PATH,
      async handler(req, res) {
        const send = (status, obj) => {
          res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify(obj));
        };
        try {
          if (req.method === 'GET') { send(200, currentSettings()); return; }
          if (req.method !== 'POST') { send(405, { error: 'method not allowed' }); return; }
          const body = await readBody(req);
          const patch = JSON.parse(body || '{}');
          const allowed = ['personaEnabled', 'memoryEnabled', 'recallEnabled', 'personaText',
            'companionName', 'partnerName', 'memoryTurns', 'noteLines'];
          const next = {};
          for (const key of allowed) {
            if (patch[key] === undefined) continue;
            if (key === 'personaEnabled' || key === 'memoryEnabled' || key === 'recallEnabled') next[key] = truthy(patch[key]);
            else if (key === 'memoryTurns' || key === 'noteLines') next[key] = Math.max(0, Number(patch[key]) || 0);
            else next[key] = String(patch[key]);
          }
          await saveSettings(next);
          Object.assign(config, next);
          send(200, { ok: true, settings: currentSettings() });
        } catch (error) {
          send(500, { error: errorText(error) });
        }
      },
    }), 'persona-memory: settings API');
  }

  ctx.effect(() => () => {
    for (const off of personaDisposers.values()) off();
    personaDisposers.clear();
    for (const off of toolDisposers.values()) off();
    toolDisposers.clear();
    store?.close();
  });

  ctx.logger?.info?.(`persona-memory: persona=${personaOn} memory=${memoryOn} dataDir=${dataDir}`);
}
