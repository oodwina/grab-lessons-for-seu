// One draft for the whole timetable. Normal preview choices never enter the
// saved order unless the user explicitly promotes them.
function createTimetableEditor(doc, toolbar, api, updateSchedule) {
  function node(parent, tag, text, cls) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (cls) el.className = cls;
    parent.append(el);
    return el;
  }
  function button(parent, text, action, cls, title) {
    const el = node(parent, 'button', text, cls);
    el.type = 'button';
    if (title) {
      el.title = title;
      el.setAttribute('aria-label', title);
    }
    el.onclick = action;
    return el;
  }
  function selector(parent, label, pairs, change) {
    const el = node(parent, 'select');
    el.setAttribute('aria-label', label);
    for (const [value, name] of pairs) node(el, 'option', name).value = value;
    el.onchange = () => change(el.value);
    return el;
  }
  const css = node(doc.head, 'style');
  css.textContent = `
    button:disabled, select:disabled { opacity:.48; cursor:default }
    .manage-toggle, .manager .save { color:#fff; background:#2655c8; border-color:#2655c8 }
    .manage-toggle:hover, .manager .save:hover { background:#1842a4 }
    .manager { margin:14px 0; border:1px solid #d3dff4; border-radius:9px; color:#324463; overflow:visible }
    .manager .bar, .manager .row, .manager .actions { display:flex; flex-wrap:wrap; align-items:center; gap:6px }
    .manager .bar { padding:10px 12px; background:#f2f6fe; border-radius:8px 8px 0 0 }
    .manager .bar strong { margin-right:auto; font-size:14px }
    .manager .hint { color:#546886; line-height:1.65; margin:6px 12px }
    .manager .info { padding:7px 12px; color:#13534c; background:#e9f7f3; overflow-wrap:anywhere }
    .manager .info.error { background:#fff2e9; color:#993d14 }
    .manager .filter { display:flex; flex-wrap:wrap; gap:6px; margin:10px 12px }
    .manager input { flex:1; min-width:125px; padding:7px 9px; border:1px solid #b9cae4; border-radius:5px; font:inherit; color:inherit }
    .manager input:focus { outline:2px solid #b4cdf8; border-color:#376bcc }
    .manager .active { background:#e4edff; border-color:#7193dd; font-weight:bold }
    .manager .deck { max-height:42vh; overflow:auto; padding:0 12px 10px; overscroll-behavior:contain }
    .manager .group { border:1px solid #dae4f4; border-radius:6px; margin-bottom:8px }
    .manager .group:last-child { margin-bottom:0 }
    .manager .group-head { padding:6px 9px; background:#f6f9ff; border-radius:6px 6px 0 0 }
    .manager .group-head strong { margin-right:auto; color:#27477e }
    .manager .item { padding:8px; border-top:1px solid #e6ebf5 }
    .manager .desc { flex:1 1 240px; min-width:0; overflow-wrap:anywhere; line-height:1.65 }
    .manager .desc strong { color:#203958; font-size:13px }
    .manager .meta { display:block; color:#5c708e }
    .manager .rank { padding:3px 7px; border-radius:5px; font-size:12px; background:#eff2f7; color:#5a6884 }
    .manager .first { background:#e3efff; color:#1553a9 }
    .manager .current { color:#137062; margin-left:8px; font-weight:normal }
    .manager .focus { background:#fff8df }
    .manager button, .manager select { padding:5px 8px; max-width:100%; min-width:0 }
    .manager .remove { color:#a13c2b; border-color:#edd2c8 }
    .manager .pages { padding:0 12px 9px }
    .manager .pages[hidden], .manager[hidden], .manager [hidden] { display:none }
    .manager .lock { color:#835024 }
    .manager .empty { padding:12px; text-align:center; color:#5e6c83 }
    @media (max-width:720px) {
      .manager .bar strong { width:100% }
      .manager .item .actions { width:100% }
      .manager .deck { padding:0 7px 8px; max-height:48vh }
      .manager .desc { flex-basis:165px }
      .manager .filter { margin:8px }
      .manager .filter input { flex-basis:100% }
      .manager .actions button { min-height:30px }
    }
  `;
  let rows = [], initial = '', undo = [], tab = 'queue', replacing = '', focusCode = '';
  let results = [], history = [], nextPage = 0, loading = false, origin = '';
  const signature = () => JSON.stringify(rows.map(r => [r.current, r.codes]));
  const dirty = () => initial !== signature();
  const canPromote = row => {
    const shown = row.trial || row.current;
    return !row.locked && (shown !== row.codes[0] || shown !== row.current);
  };
  const label = c => [c.name, c.section && c.section + ' 班', c.teacher, c.lab && '实验 ' + c.lab.section].filter(Boolean).join(' · ');
  const entry = api.entry;
  const manager = doc.createElement('div');
  manager.className = 'manager';
  manager.id = 'course-manager';
  manager.hidden = true;
  toolbar.after(manager);
  const toggle = button(toolbar, '管理待选', () => {
    if (manager.hidden) open();
    else { manager.hidden = true; updateControls(); }
  }, 'manage-toggle');
  toggle.setAttribute('aria-controls', manager.id);
  const bar = node(manager, 'div', null, 'bar');
  const summary = node(bar, 'strong');
  const promote = button(bar, '将试排组合设为首选', promoteAll, 'promote');
  const revert = button(bar, '撤销上一步', () => {
    if (!undo.length) return;
    rows = undo.pop();
    replacing = ''; tab = 'queue'; query.value = ''; focusCode = '';
    refresh(dirty() ? '已撤销上一步，原有草稿仍可继续编辑。' : '已撤销修改，待选列表与助手一致。');
  }, 'undo');
  const reset = button(bar, '重新载入', reload, 'reload');
  const save = button(bar, '保存到助手', commit, 'save');
  node(manager, 'p', '修改先在课表中预览，保存后才同步到助手。移除仅影响本地待选，保存不会选课或退课。', 'hint');
  const message = node(manager, 'div', null, 'info');
  message.hidden = true;
  message.setAttribute('aria-live', 'polite');
  const filter = node(manager, 'div', null, 'filter');
  const queue = button(filter, '待选与优先级', () => switchTab('queue'), 'queue-tab');
  const add = button(filter, '添加课程', () => switchTab('catalog'), 'catalog-tab');
  const query = node(filter, 'input');
  query.type = 'search';
  query.placeholder = '按课程号、课程名、班号或教师筛选';
  query.setAttribute('aria-label', '筛选课程');
  query.oninput = () => { focusCode = ''; draw(); };
  const pages = node(manager, 'div', null, 'pages row');
  const categoryNames = { TJKC: '推荐课程', FANKC: '方案内课程', FAWKC: '方案外课程', TYKC: '体育项目', XGKC: '通选课' };
  const type = selector(pages, '查询课程类别', api.types().map(id => [id, categoryNames[id] || id]), () => {
    results = []; history = []; nextPage = 0; origin = '点击「读取课程」查询该类别'; draw();
  });
  const readPage = button(pages, '读取课程', () => request(1, []), 'fetch');
  const prev = button(pages, '上一页', () => request(history.at(-2), history.slice(0, -2)), 'prev');
  const next = button(pages, '下一页', () => request(nextPage, history), 'next');
  const local = button(pages, '读取官网当前页', loadLocal, 'local');
  const source = node(pages, 'span', '', 'meta');
  const cancel = button(pages, '取消换班', () => switchTab('queue'), 'cancel-replace');
  const deck = node(manager, 'div', null, 'deck');

  function say(text, error = false) {
    message.textContent = text || '';
    message.hidden = !text;
    message.classList.toggle('error', error);
  }
  function updateControls() {
    const count = rows.reduce((n, r) => n + r.codes.length, 0);
    const locked = rows.filter(r => r.locked).length;
    summary.textContent = rows.length + ' 个任务 · ' + count + ' 个教学班' +
      (locked ? ' · ' + locked + ' 组只读' : '') + (dirty() ? ' · 未保存' : '');
    toggle.textContent = (manager.hidden ? '管理待选' : '收起管理') + (dirty() ? ' · 未保存' : '');
    toggle.setAttribute('aria-expanded', String(!manager.hidden));
    const countToPromote = rows.filter(canPromote).length;
    promote.disabled = !countToPromote;
    promote.textContent = '将试排组合设为首选' + (countToPromote ? '（' + countToPromote + ' 组）' : '');
    revert.disabled = !undo.length;
    reset.textContent = dirty() ? '放弃修改并重载' : '重新载入';
    reset.disabled = loading;
    save.disabled = !dirty() || loading;
    pages.hidden = tab !== 'catalog';
    queue.classList.toggle('active', tab === 'queue');
    add.classList.toggle('active', tab === 'catalog');
    cancel.hidden = !replacing;
    source.textContent = origin;
    prev.disabled = loading || history.length < 2;
    next.disabled = loading || !nextPage;
    readPage.disabled = loading || !type.value;
    local.disabled = type.disabled = loading;
  }
  function start() {
    rows = api.read();
    initial = signature();
    undo = [];
    tab = 'queue'; replacing = ''; query.value = ''; focusCode = '';
    results = []; history = []; nextPage = 0;
    updateControls();
    updateSchedule(rows);
  }
  function reload() {
    try { start(); draw(); say('已载入助手当前列表。'); }
    catch (e) { say(e.message, true); }
  }
  function open(code) {
    manager.hidden = false;
    if (code) {
      tab = 'queue'; replacing = ''; focusCode = code; query.value = code;
    }
    if (!rows.length && !dirty() && !code) switchTab('catalog');
    else draw();
    if (code) {
      manager.scrollIntoView?.({block: 'nearest'});
      deck.querySelector('.focus')?.scrollIntoView?.({block:'nearest'});
    }
  }
  function switchTab(target, replace = '') {
    tab = target;
    replacing = replace;
    query.value = '';
    focusCode = '';
    say('');
    if (target === 'catalog' && !loading) loadLocal();
    else draw();
  }
  function loadLocal() {
    history = []; nextPage = 0; results = [];
    try {
      results = api.currentPage();
      origin = '官网当前页 · ' + results.length + ' 个班';
      say(replacing ? '请选择替换「' + label(entry(replacing)) + '」的教学班。' : '先显示官网当前页。只有主动读取其他页时才会查询课程列表。');
    } catch (e) { origin = ''; say(e.message, true); }
    draw();
  }
  async function request(page, visited) {
    if (loading || !page) return;
    loading = true;
    origin = '正在读取课程…';
    updateControls();
    try {
      const data = await api.page(type.value, page);
      results = data.codes;
      history = [...visited, page];
      nextPage = data.next;
      origin = categoryNames[type.value] + ' · 第 ' + page + ' 页起 · 共 ' + data.total + ' 条';
      say(replacing ? '请选择替换「' + label(entry(replacing)) + '」的教学班。' : '');
    } catch (e) { origin = ''; say(e.message, true); }
    finally { loading = false; draw(); }
  }
  function refresh(note) {
    updateSchedule(rows);
    draw();
    say(note || '已更新草稿，点击「保存到助手」后生效。');
  }
  function change(action, note) {
    undo.push(rows.map(r => ({ ...r, codes: [...r.codes] })));
    action();
    for (const row of rows) {
      if (!row.codes.includes(row.current)) row.current = row.codes[0];
      if (!row.codes.includes(row.trial)) delete row.trial;
    }
    refresh(note);
  }
  function promoteAll() {
    let promoted = 0;
    change(() => {
      for (const row of rows) {
        if (!canPromote(row)) continue;
        const shown = row.trial || row.current;
        row.codes.splice(row.codes.indexOf(shown), 1);
        row.codes.unshift(shown);
        row.current = shown;
        delete row.trial;
        promoted++;
      }
    });
    say('已在草稿中调整 ' + promoted + ' 组首选，其他班的相对顺序保留。只读任务未修改。');
  }
  function commit() {
    try {
      const actual = api.commit(rows, () => {
        if (dirty()) say('实验班已更新。请核对草稿后重新载入。');
        else reload();
      });
      rows = actual;
      initial = signature();
      undo = []; tab = 'queue'; query.value = ''; replacing = ''; focusCode = '';
      results = []; history = []; nextPage = 0;
      refresh('已保存到助手，原页面待选列表已更新。未提交选课或退课。');
    } catch (e) { say(e.message, true); }
  }
  function matches(code) {
    const c = entry(code);
    const text = [code, c.number, c.section, c.name, c.teacher, c.department, c.campus, c.location].join(' ').toUpperCase();
    return query.value.toUpperCase().trim().split(/\s+/).every(word => text.includes(word));
  }
  function info(parent, code, current) {
    const c = entry(code);
    const desc = node(parent, 'div', '', 'desc');
    node(desc, 'strong', label(c));
    if (current) node(desc, 'span', '当前', 'current');
    const location = timetableSessions([c]).sessions.map(s => [
      '星期' + timetableDays[s.day - 1], periodRange(s.start, s.end) + '节', s.label, s.room,
    ].filter(Boolean).join(' ')).join(' / ');
    const capacity = c.capacity !== '' && c.capacity != null ? '已选 ' + (c.count === '' || c.count == null ? '—' : c.count) + '/' + c.capacity : '';
    node(desc, 'span', [code, categoryNames[c.type], c.department, c.campus, c.credits && c.credits + ' 学分', capacity]
      .filter(Boolean).join(' · '), 'meta');
    node(desc, 'span', location || c.location || '时间地点待定', 'meta');
  }
  function targetPicker(parent, code, from) {
    const targets = rows.map((r, i) => [r, i])
      .filter(([r]) => !r.locked && r !== from && api.canJoin(r.codes, code));
    if (!targets.length) return;
    selector(parent, '将 ' + code + ' 设为备选', [['', '加入备选…'], ...targets.map(([r, i]) =>
      [String(i), '任务 ' + (i + 1) + ' · ' + label(entry(r.codes[0]))])], value => {
      const target = rows[Number(value)];
      if (!value || !targets.some(([r]) => r === target)) return;
      change(() => {
        if (from) removeCode(from, code);
        target.codes.push(code);
      });
    }).className = 'join';
  }
  function removeCode(row, code) {
    row.codes.splice(row.codes.indexOf(code), 1);
    if (row.codes.length === 0) rows.splice(rows.indexOf(row), 1);
    else if (row.current === code || !row.codes.includes(row.current)) row.current = row.codes[0];
    delete row.trial;
  }
  function reorder(row, i, destination) {
    const oldFirst = row.codes[0];
    row.codes.splice(destination, 0, row.codes.splice(i, 1)[0]);
    if (row.codes[0] !== oldFirst || destination === 0) row.current = row.codes[0];
    delete row.trial;
  }
  function showGroup(row, index) {
    const box = node(deck, 'div', '', 'group');
    const top = node(box, 'div', '', 'row group-head');
    node(top, 'strong', '任务 ' + (index + 1) + ' · ' + (row.codes.length > 1 ? row.codes.length + ' 个教学班' : '独立课程'));
    if (row.locked) node(top, 'span', row.locked + ' · 只读', 'lock');
    else {
      for (const [dir, name] of [[-1, '上移任务'], [1, '下移任务']]) {
        button(top, name, () => change(() => {
          rows.splice(index, 1);
          rows.splice(index + dir, 0, row);
        }), 'move-task').disabled = !rows[index + dir] || !!rows[index + dir].locked;
      }
      if (row.codes.length > 1) {
        button(top, '移除整组', () => change(() => rows.splice(index, 1)), 'remove');
      }
    }
    row.codes.forEach((code, i) => {
      const item = node(box, 'div', '', 'row item' + (code === focusCode ? ' focus' : ''));
      item.dataset.code = code;
      node(item, 'span', i ? '备选 ' + i : '首选', i ? 'rank' : 'rank first');
      info(item, code, code === row.current);
      if (row.locked) return;
      const controls = node(item, 'div', '', 'actions');
      if (row.codes.length > 1) {
        button(controls, '设为首选', () => change(() => reorder(row, i, 0)), 'primary').disabled = !i && code === row.current;
        button(controls, '↑', () => change(() => reorder(row, i, i - 1)), 'up', '上移 ' + code).disabled = !i;
        button(controls, '↓', () => change(() => reorder(row, i, i + 1)), 'down', '下移 ' + code).disabled = i === row.codes.length - 1;
        button(controls, '拆为独立', () => change(() => {
          removeCode(row, code);
          rows.push({ codes: [code], current: code });
        }), 'split');
      }
      targetPicker(controls, code, row);
      button(controls, '换班', () => switchTab('catalog', code), 'replace');
      button(controls, '移除', () => change(() => removeCode(row, code)), 'remove');
    });
  }
  function showResult(code) {
    const item = node(deck, 'div', '', 'row item');
    item.dataset.code = code;
    info(item, code, false);
    const buttons = node(item, 'div', '', 'actions');
    if (rows.some(r => r.codes.includes(code))) {
      node(buttons, 'span', '已在待选', 'meta');
    } else if (replacing) {
      const row = rows.find(r => r.codes.includes(replacing));
      if (!row || row.locked) return;
      const remaining = row.codes.filter(other => other !== replacing);
      if (remaining.length && !api.canJoin(remaining, code)) {
        node(buttons, 'span', '与本组不兼容', 'meta');
        return;
      }
      button(buttons, '替换此班', () => change(() => {
        const index = row.codes.indexOf(replacing);
        row.codes[index] = code;
        if (index === 0 || row.current === replacing) row.current = code;
        delete row.trial;
        focusCode = code;
        replacing = ''; tab = 'queue'; query.value = '';
      }), 'replace-with');
    } else {
      button(buttons, '添加', () => change(() => rows.push({ codes: [code], current: code })), 'add');
      targetPicker(buttons, code, null);
    }
  }
  function draw() {
    updateControls();
    const scroll = deck.scrollTop;
    deck.replaceChildren();
    if (tab === 'queue') {
      rows.forEach((row, i) => { if (row.codes.some(matches)) showGroup(row, i); });
    } else {
      for (const code of results.filter(matches)) showResult(code);
    }
    if (!deck.children.length) node(deck, 'div', tab === 'catalog' ?
      '本页没有匹配的教学班。可切换类别读取课程，或更改筛选条件。' :
      rows.length ? '没有匹配的待选课程。' : '待选列表为空。点「添加课程」选择教学班。', 'empty');
    deck.scrollTop = scroll;
  }
  return { start, dirty, open, updateTrials: updateControls };
}
