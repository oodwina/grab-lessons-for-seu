// A snapshot of the current batch. No access to the enrollment queue or transport.
function renderTimetable(doc, courses, term) {
  const days = '一二三四五六日';
  const periods = '一 二 三 四 五 六 七 八 九 十 十一 十二 十三'.split(' ');
  const sessions = [];
  const unscheduled = [];
  const range = (a, b) => a === b ? String(a) : a + '-' + b;

  function weekNumbers(mask, label) {
    if (/^[01]{1,99}$/.test(mask) && String(mask).includes('1')) {
      return Array.from(mask, (bit, i) => bit === '1' ? i + 1 : 0).filter(Boolean);
    }
    // Only infer weeks from unambiguous labels. Keep unknown weeks visible.
    const text = String(label || '').replace(/\s/g, '');
    const match = /^(\d{1,2})(?:[-~至](\d{1,2}))?周(?:[（(]?([单双])周?[）)]?)?$/.exec(text);
    if (!match) return [];
    const start = Number(match[1]), end = Number(match[2] || start);
    const weeks = [];
    for (let i = start; i > 0 && i <= end; i++) {
      if (!match[3] || i % 2 === Number(match[3] === '单')) weeks.push(i);
    }
    return weeks;
  }

  // Older saved entries may only have the human-readable time and place.
  function readLocation(location) {
    return String(location || '').split(/<br\s*\/?>|[\n;；]/i).filter(s => s.trim()).map(line => {
      const parts = line.trim().match(/^(.+?周(?:[（(][单双]周?[）)])?)\s*星期([一二三四五六日天])\s*第?(\d+)(?:[-~至](\d+))?节\s*(.*)$/);
      if (!parts) return null;
      const [, weeks, day, start, end, room] = parts;
      return { weeks, day: day === '天' ? 7 : days.indexOf(day) + 1, start, end: end || start, room };
    });
  }

  for (const course of courses) {
    const rows = Array.isArray(course.meetings) && course.meetings.length
      ? course.meetings : readLocation(course.location);
    let missing = !rows.length;
    for (const row of rows) {
      const day = Number(row?.day), start = Number(row?.start), end = Number(row?.end);
      if (![day, start, end].every(Number.isInteger) || day < 1 || day > 7 ||
          start < 1 || end < start || end > periods.length) {
        missing = true;
        continue;
      }
      const weeks = weekNumbers(row.mask, row.weeks);
      const consecutive = weeks.length && weeks.at(-1) - weeks[0] + 1 === weeks.length;
      const weekText = consecutive ? range(weeks[0], weeks.at(-1)) : weeks.join('、');
      const label = row.weeks || (weekText ? weekText + '周' : '周次待定');
      sessions.push({ course, day, start, end, weeks, label, room: row.room });
    }
    if (missing) unscheduled.push(course);
  }

  function add(parent, tag, text) {
    const node = doc.createElement(tag);
    if (text != null) node.textContent = text;
    parent.append(node);
    return node;
  }

  doc.documentElement.lang = 'zh-CN';
  doc.title = '模拟课表 · 东南大学选课助手';
  const viewport = add(doc.head, 'meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1';
  add(doc.head, 'style', `
    * { box-sizing: border-box }
    /* An about:blank popup can use quirks mode and reset fonts on tables. */
    html { -webkit-text-size-adjust: 100%; text-size-adjust: 100% }
    body, table { color: #606266; font: 12px/1.45 Arial,"Microsoft YaHei",sans-serif }
    body { margin: 0; background: #eef3fa }
    main { margin: 0 auto; width: 100%; max-width: 1152px; min-height: 100vh; background: white; padding: 0 20px 32px }
    header, .toolbar { display: flex; align-items: center; gap: 12px }
    header { margin: 0 -20px 22px; padding: 0 32px; min-height: 54px; background: #2655c8; color: white }
    header strong { font: bold 18px KaiTi,serif; letter-spacing: 2px }
    header span { border-left: 1px solid #93afe4; padding-left: 12px; font-size: 16px }
    h1, h2 { margin: 0; font-size: 18px }
    h2 { margin: 30px 0 6px }
    .toolbar { flex-wrap: wrap; margin-bottom: 4px }
    .toolbar div { margin-right: auto }
    small { font-size: 12px; color: #798398 }
    select, button { padding: 5px 10px; border-radius: 4px; border: 1px solid #ccd6ed; color: #2650b6; background: white; font: inherit; cursor: pointer }
    button:hover, select:hover { background: #f2f6ff }
    section { overflow: auto }
    table { width: 100%; min-width: 1020px; border-collapse: collapse; table-layout: fixed; text-align: left; --slot: 49px }
    th, td { font: inherit; text-align: left; vertical-align: middle; border: 1px solid #dce1f7; padding: 0; overflow-wrap: anywhere }
    th { padding: 0 8px; background: white; height: var(--slot) }
    thead th { background: #e9f1fb; height: 26px }
    .grid col:first-child { width: 72px }
    .grid th { white-space: nowrap }
    .grid th:first-child { position: sticky; left: 0; z-index: 1 }
    .block { padding: 0 8px; white-space: pre-line; text-wrap: balance }
    .block > div + div { border-top: 1px dashed #bdc8e0; padding-top: 4px }
    .grid td[rowspan="1"] .block { line-height: 1.3 }
    .conflict { color: #aa3025; background: #fff4f0 }
    p { margin: 8px 0; color: #566583 }
    .list td, .list th { padding: 12px 8px; border-width: 0 0 1px; background: white }
    .list th { color: #798398 }
    .list td[colspan] { text-align: center; color: #798398 }
    @media (max-width: 720px) {
      main { padding: 0 10px 20px }
      header { margin: 0 -10px 16px; padding: 0 12px }
      .toolbar div { width: 100% }
      section { max-height: 75vh }
      thead th { position: sticky; top: 0; z-index: 2 }
      .grid thead th:first-child { z-index: 3 }
    }
    @media print {
      body, main { margin: 0; padding: 0; background: white }
      header, select, button { display: none }
      section, .block { max-height: none; overflow: visible }
      table { min-width: 0; font-size: 10px }
      .block { padding: 2px }
      .grid col:first-child { width: 65px }
      .grid th:first-child { position: static }
      tr { break-inside: avoid }
    }
  `);
  const main = add(doc.body, 'main');
  const header = add(main, 'header');
  add(header, 'strong', '东南大学');
  add(header, 'span', '选课助手');
  const toolbar = add(main, 'div');
  toolbar.className = 'toolbar';
  const heading = add(toolbar, 'div');
  add(heading, 'h1', '我的模拟课表');
  const subtitle = add(heading, 'small');
  const picker = add(toolbar, 'select');
  picker.setAttribute('aria-label', '选择教学周');
  const lastWeek = sessions.reduce((max, s) => Math.max(max, s.weeks.at(-1) || 0), 0);
  for (let i = 0; i <= lastWeek; i++) add(picker, 'option', i ? '第 ' + i + ' 周' : '全部周').value = i;
  add(toolbar, 'button', '打印课表').onclick = () => doc.defaultView.print();
  const notice = add(main, 'p');
  notice.setAttribute('role', 'status');

  function table(className, labels, title) {
    const table = add(add(main, 'section'), 'table');
    table.className = className;
    table.setAttribute('aria-label', title);
    if (className === 'grid') {
      const columns = add(table, 'colgroup');
      labels.forEach(() => add(columns, 'col'));
    }
    const row = table.createTHead().insertRow();
    for (const label of labels) add(row, 'th', label).scope = 'col';
    return table.createTBody();
  }

  const grid = table('grid', ['节次/星期', ...Array.from(days, d => '星期' + d)], '模拟课表');
  function draw() {
    const week = Number(picker.value);
    subtitle.textContent = [term, picker.selectedOptions[0].textContent, '待选 ' + courses.length + ' 门', '仅供模拟'].filter(Boolean).join(' · ');
    grid.replaceChildren();
    const rows = periods.map(n => {
      const row = grid.insertRow();
      add(row, 'th', '第' + n + '节').scope = 'row';
      return row;
    });
    const visible = sessions.filter(s => !week || !s.weeks.length || s.weeks.includes(week));
    const conflicts = new Set();
    for (let day = 1; day <= 7; day++) {
      const items = visible.filter(s => s.day === day).sort((a, b) => a.start - b.start);
      // Merge intersecting spans for layout only. Disjoint weeks can share a cell.
      let index = 0;
      for (let start = 1; start <= periods.length;) {
        const cell = rows[start - 1].insertCell();
        let end = start;
        const group = [];
        while (index < items.length && items[index].start <= end) {
          const item = items[index++];
          for (const other of group) {
            if (other.course !== item.course && other.end >= item.start &&
                item.weeks.some(w => other.weeks.includes(w))) {
              conflicts.add(item);
              conflicts.add(other);
            }
          }
          group.push(item);
          end = Math.max(end, item.end);
        }
        if (group.length) {
          cell.rowSpan = end - start + 1;
          const block = add(cell, 'div');
          block.className = 'block';
          for (const item of group) {
            const { course, label, room } = item;
            const name = [course.name, course.section].filter(Boolean).join('-');
            const when = label + ' ' + range(item.start, item.end) + '节';
            const where = [room, course.teacher].filter(Boolean).join(cell.rowSpan === 1 ? ' ' : '\n');
            const text = [name, when, where].filter(Boolean).join('\n');
            const entry = add(block, 'div', (conflicts.has(item) ? '时间冲突 · ' : '') + text);
            if (conflicts.has(item)) entry.className = 'conflict';
            entry.title = text;
          }
        }
        start = end + 1;
      }
    }
    const notes = [];
    if (!courses.length) notes.push('当前轮次暂无待选课程，请先在助手中添加课程。');
    else if (!visible.length) notes.push('当前视图暂无已排课时段。');
    if (conflicts.size) notes.push('时间冲突：' + [...new Set([...conflicts].map(s => s.course.name))].join('、'));
    if (visible.some(s => !s.weeks.length)) notes.push('部分周次无法识别，暂在每周显示，不参与冲突判断。');
    notice.textContent = notes.join('　');
    notice.hidden = !notes.length;
  }
  picker.onchange = draw;
  draw();

  add(main, 'h2', '未安排时间课程');
  const list = table('list', ['课程号', '课程', '上课教师', '时间说明', '学分/学时', '校区'], '未安排或时间待核实');
  for (const c of unscheduled) {
    const row = list.insertRow();
    const name = [c.name, c.section].filter(Boolean).join('-');
    for (const field of [c.number, name, c.teacher, c.location || '时间待核实',
      (c.credits || '—') + '/' + (c.hours || '—'), c.campus]) add(row, 'td', field || '—');
  }
  if (!unscheduled.length) add(list.insertRow(), 'td', '暂无数据').colSpan = 6;
}
