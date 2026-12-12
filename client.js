/**
 * persona-memory — Client 半边。
 * 1) DSH 设置页的一级菜单「人格与记忆」（settings.section）
 * 2) 会话标题栏的人格/记忆开关（conversation.session.header.actions）
 * 两处共用本插件 Host 半的 HTTP 接口 /persona-memory-api。
 * 注册 id 必须等于 npm 包名（不是 patch 行 id）。
 */
window.__ModuleLoader__.load({ id: '@local/persona-memory', factory: (require) => {
  const React = require('react');
  const h = React.createElement;

  /** 反代子路径部署时，插件自己的 HTTP 路由也要带同一前缀。 */
  const detectBase = () => {
    try {
      const src = document.currentScript && document.currentScript.src;
      if (!src) return '';
      const m = /^(.*?)\/plugins\//.exec(new URL(src, document.baseURI).pathname);
      return m ? m[1].replace(/\/+$/, '') : '';
    } catch { return ''; }
  };
  let base = null;
  const apiUrl = () => {
    if (base === null) base = detectBase();
    return `${base}/persona-memory-api`;
  };
  const api = async (method, body) => {
    const res = await fetch(apiUrl(), {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  };

  const T = {
    title: '人格与记忆',
    intro: '这里编辑的人格内容会作为人格注入系统提示词；记忆模块负责聊天归档、检索与笔记。',
    personaEnabled: '启用人格注入',
    memoryEnabled: '启用分层记忆系统',
    companionName: '她的名字',
    partnerName: '她对你的称呼',
    memoryTurns: '记忆里带的原文轮数',
    noteLines: '记忆里带的笔记条数',
    personaText: '人格内容',
    personaHint: '留空则使用数据目录里的 persona.md。',
    placeholder: '在此粘贴或修改人格设定……',
    save: '保存',
    saving: '保存中…',
    saved: '已保存',
    failed: '保存失败',
    loading: '读取中…',
    loadFailed: '读取配置失败',
    note: '改动保存后插件会重载；已经打开的会话需要新开一轮或压缩一次，人格才会按新内容刷新。',
    togglePersona: '人格',
    toggleMemory: '记忆',
    on: '开',
    off: '关',
    toggleTip: '人格与记忆开关（全局，所有会话生效）',
  };

  const row = (children, style) => h('div', { style: Object.assign({ margin: '14px 0' }, style || {}) }, children);
  const label = (text) => h('div', { style: { fontWeight: 600, marginBottom: 4 } }, text);
  const hint = (text) => h('div', { style: { opacity: 0.65, fontSize: 12, marginTop: 4 } }, text);

  function PersonaMemorySettings() {
    const [settings, setSettings] = React.useState(null);
    const [error, setError] = React.useState('');
    const [status, setStatus] = React.useState('');
    const [pending, setPending] = React.useState(false);

    React.useEffect(() => {
      let alive = true;
      api('GET').then((data) => { if (alive) setSettings(data); })
        .catch((e) => { if (alive) setError(e.message || String(e)); });
      return () => { alive = false; };
    }, []);

    if (error) return h('div', { style: { padding: 8 } }, `${T.loadFailed}：${error}`);
    if (!settings) return h('div', { style: { padding: 8, opacity: 0.7 } }, T.loading);

    const update = (key, value) => setSettings((prev) => Object.assign({}, prev, { [key]: value }));
    const save = async () => {
      setPending(true); setStatus(T.saving);
      try {
        const data = await api('POST', {
          personaEnabled: settings.personaEnabled,
          memoryEnabled: settings.memoryEnabled,
          companionName: settings.companionName,
          partnerName: settings.partnerName,
          memoryTurns: settings.memoryTurns,
          noteLines: settings.noteLines,
          personaText: settings.personaText,
        });
        if (data.settings) setSettings(data.settings);
        setStatus(T.saved);
      } catch (e) { setStatus(`${T.failed}：${e.message || e}`); }
      finally { setPending(false); }
    };

    const switchRow = (key, text) => h('label', {
      style: { display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0', cursor: pending ? 'default' : 'pointer' },
    },
      h('input', {
        type: 'checkbox', role: 'switch', checked: settings[key] === true, disabled: pending,
        onChange: (e) => update(key, e.currentTarget.checked),
      }),
      h('span', null, text),
    );
    const textInput = (key, type) => h('input', {
      type: type || 'text',
      value: settings[key] ?? '',
      disabled: pending,
      onChange: (e) => update(key, type === 'number' ? Number(e.currentTarget.value) : e.currentTarget.value),
      style: { width: '100%', maxWidth: 420, padding: '6px 8px', boxSizing: 'border-box' },
    });

    return h('section', { style: { padding: '4px 2px', maxWidth: 760 } },
      h('h2', { style: { margin: '0 0 8px', fontSize: 16 } }, T.title),
      h('p', { style: { opacity: 0.75, margin: '0 0 12px' } }, T.intro),
      switchRow('personaEnabled', T.personaEnabled),
      switchRow('memoryEnabled', T.memoryEnabled),
      row([label(T.companionName), textInput('companionName')]),
      row([label(T.partnerName), textInput('partnerName')]),
      row([label(T.memoryTurns), textInput('memoryTurns', 'number')]),
      row([label(T.noteLines), textInput('noteLines', 'number')]),
      row([
        label(T.personaText),
        h('textarea', {
          value: settings.personaText ?? '',
          placeholder: T.placeholder,
          disabled: pending,
          rows: 16,
          onChange: (e) => update('personaText', e.currentTarget.value),
          style: { width: '100%', padding: 8, boxSizing: 'border-box', fontFamily: 'monospace', resize: 'vertical' },
        }),
        hint(T.personaHint),
      ]),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 } },
        h('button', { type: 'button', disabled: pending, onClick: save, style: { padding: '6px 16px', cursor: pending ? 'default' : 'pointer' } }, T.save),
        status ? h('span', { style: { opacity: 0.8, fontSize: 13 } }, status) : null,
      ),
      h('p', { style: { marginTop: 14, opacity: 0.65, fontSize: 12 } }, T.note),
    );
  }

  /** 会话标题栏的两个全局开关。 */
  function HeaderToggle() {
    const [settings, setSettings] = React.useState(null);
    const [busy, setBusy] = React.useState(false);

    React.useEffect(() => {
      let alive = true;
      api('GET').then((d) => { if (alive) setSettings(d); }).catch(() => {});
      return () => { alive = false; };
    }, []);

    const toggle = async (key) => {
      if (!settings || busy) return;
      const next = !(settings[key] === true);
      setBusy(true);
      setSettings((prev) => Object.assign({}, prev, { [key]: next }));
      try {
        const data = await api('POST', { [key]: next });
        if (data.settings) setSettings(data.settings);
      } catch { setSettings((prev) => Object.assign({}, prev, { [key]: !next })); }
      finally { setBusy(false); }
    };

    if (!settings) return null;
    const btn = (labelText, key) => {
      const on = settings[key] === true;
      return h('button', {
        type: 'button',
        title: T.toggleTip,
        disabled: busy,
        onClick: () => toggle(key),
        style: {
          padding: '2px 8px', marginLeft: 4, cursor: busy ? 'default' : 'pointer',
          border: '1px solid var(--dsw-alias-border, #8888)', borderRadius: 10,
          background: on ? 'var(--dsw-alias-accent, #2b7fc0)' : 'transparent',
          color: on ? 'var(--dsw-alias-on-accent, #fff)' : 'inherit',
          fontSize: 12, lineHeight: '18px',
        },
      }, `${labelText} ${on ? T.on : T.off}`);
    };
    return h('span', { style: { display: 'inline-flex', alignItems: 'center' } },
      btn(T.togglePersona, 'personaEnabled'),
      btn(T.toggleMemory, 'memoryEnabled'),
    );
  }

  return {
    inject: ['slots'],
    apply(ctx) {
      const slots = ctx.get('slots');
      if (slots === undefined) return;
      slots.inject('settings.section', () => slots.register(
        { name: 'settings.section', id: 'persona-memory', order: 26, label: T.title },
        () => h(PersonaMemorySettings, null),
      ));
      slots.inject('conversation.session.header.actions', () => slots.register(
        { name: 'conversation.session.header.actions', id: 'persona-memory-toggle', order: 40, label: T.toggleTip },
        () => h(HeaderToggle, null),
      ));
    },
  };
}});
