// Display fields only. The preview never receives a queue task or its credentials.
function timetableEntry(c, code) {
  const name = String(c.courseName || code);
  return {
    ...(c.hasTest ? { lab: timetableEntry({
      courseNo: c.courseNo, courseName: name + '（实验）', sequence: core.labSequence(c),
      teacherName: c.lab?.teacherName, campus: c.campus, meetings: c.lab?.meetings,
      location: c.lab?.location || '实验时间待定',
    }, code) } : {}),
    code,
    number: c.courseNo || c.number || code, section: c.sequence || c.section,
    name: c.projectName && !name.includes(c.projectName) ? name + ' · ' + c.projectName : name,
    teacher: c.teacherName, location: c.location, campus: c.campus, credits: c.credits, hours: c.hours,
    meetings: Array.isArray(c.meetings) ? c.meetings.map(row => ({
      day: row?.day, start: row?.start, end: row?.end, mask: row?.mask, weeks: row?.weeks, room: row?.room,
    })) : [],
  };
}
const timetableDays = '一二三四五六日';
const timetablePeriods = '一 二 三 四 五 六 七 八 九 十 十一 十二 十三'.split(' ');
const periodRange = (a, b) => a === b ? String(a) : a + '-' + b;
function weekRanges(weeks) {
  const parts = [];
  for (let i = 0; i < weeks.length; i++) {
    const start = weeks[i];
    while (weeks[i + 1] === weeks[i] + 1) i++;
    parts.push(periodRange(start, weeks[i]));
  }
  return parts.join('、');
}

function timetableSessions(courses) {
  const sessions = [];
  const unscheduled = [];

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
      return { weeks, day: day === '天' ? 7 : timetableDays.indexOf(day) + 1, start, end: end || start, room };
    });
  }

  for (const course of courses.flatMap(c => c.lab ? [c, c.lab] : [c])) {
    const rows = Array.isArray(course.meetings) && course.meetings.length
      ? course.meetings : readLocation(course.location);
    let missing = !rows.length;
    for (const row of rows) {
      const day = Number(row?.day), start = Number(row?.start), end = Number(row?.end);
      if (![day, start, end].every(Number.isInteger) || day < 1 || day > 7 ||
          start < 1 || end < start || end > timetablePeriods.length) {
        missing = true;
        continue;
      }
      const weeks = weekNumbers(row.mask, row.weeks);
      const weekText = weekRanges(weeks);
      const label = row.weeks || (weekText ? weekText + '周' : '周次待定');
      sessions.push({ course, day, start, end, weeks, label, room: row.room });
    }
    if (missing) unscheduled.push(course);
  }
  return { sessions, unscheduled };
}

// An overlapping cell can contain unrelated sessions. Compare each pair's
// actual intersection, including weeks, before displaying a warning.
function timetableConflicts(sessions, week = 0) {
  const entries = sessions.filter(s => s.weeks.length && (!week || s.weeks.includes(week)))
    .sort((a, b) => a.day - b.day || a.start - b.start);
  const conflicts = new Set();
  const details = new Set();
  const title = c => [c.name, c.section].filter(Boolean).join('-');
  for (let i = 0; i < entries.length; i++) {
    const a = entries[i];
    for (let j = i + 1; j < entries.length; j++) {
      const b = entries[j];
      if (b.day !== a.day || b.start > a.end) break;
      if (a.course === b.course) continue;
      const common = week ? [week] : a.weeks.filter(w => b.weeks.includes(w));
      if (!common.length) continue;
      conflicts.add(a);
      conflicts.add(b);
      const time = '星期' + timetableDays[a.day - 1] + ' 第 ' + periodRange(b.start, Math.min(a.end, b.end)) + ' 节';
      const sameName = title(a.course) === title(b.course);
      const label = c => sameName ? c.number + ' ' + title(c) : title(c);
      details.add(time + ' · 第 ' + weekRanges(common) + ' 周　' + label(b.course) + '、' + label(a.course));
    }
  }
  return { conflicts, details: [...details] };
}

// Cache only the last displayed schedule, independent of request status changes.
let lastSchedule;
function currentTimetableWarning(codes, dict) {
  if (codes.length < 2 && !dict[codes[0]]?.hasTest) {
    lastSchedule = null;
    return '';
  }
  const previous = lastSchedule?.items;
  if (previous?.length === codes.length && codes.every((code, i) => {
    const old = previous[i], c = dict[code];
    return old.course === c && old.meetings === c.meetings && old.location === c.location && old.lab === c.lab;
  })) return lastSchedule.warning;
  const items = codes.map(code => ({ course: dict[code], meetings: dict[code].meetings, location: dict[code].location, lab: dict[code].lab }));
  const { sessions } = timetableSessions(codes.map(code => timetableEntry(dict[code], code)));
  const { details } = timetableConflicts(sessions);
  const warning = details.length ? '当前班有 ' + details.length + ' 处时间冲突\n' + details[0] +
    (details.length > 1 ? '\n其余冲突可在「模拟课表」查看' : '') : '';
  lastSchedule = { items, warning };
  return warning;
}

function renderTimetable(doc, api, term) {
  const days = timetableDays, periods = timetablePeriods;
  let tasks = [], sessions = [], unscheduled = [], courses = [];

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
    .trials { margin: 14px 0; padding: 12px; background: #f3f7ff; border-radius: 6px }
    .trials summary { color: #254ca6; font-weight: bold; cursor: pointer }
    .trials label { display: flex; align-items: center; gap: 10px; margin: 8px 0 }
    .trials select { min-width: 0; max-width: 100%; flex: 1 }
    small { font-size: 12px; color: #798398 }
    select, button { padding: 5px 10px; border-radius: 4px; border: 1px solid #ccd6ed; color: #2650b6; background: white; font: inherit; cursor: pointer }
    button:hover, select:hover { background: #f2f6ff }
    .block [role=button], .list [role=button] { cursor:pointer }
    .block [role=button]:hover, .list [role=button]:hover { background:#edf4ff; outline:1px solid #a8c6fa }
    .block [role=button]:focus-visible, .list [role=button]:focus-visible { outline:2px solid #2655c8 }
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
    .time-warning { color: #982d1d; background: #fff4f0; border-left: 3px solid #c54b32; border-radius: 4px; padding: 9px 12px }
    .time-warning ul { margin: 4px 0 0; padding-left: 18px; overflow-wrap: anywhere }
    .time-warning li + li { margin-top: 3px }
    [role=status] { margin: 10px 0; line-height: 1.6; overflow-wrap: anywhere }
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
      header, select, button, .trials, .manager { display: none !important }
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
  add(toolbar, 'button', '打印课表').onclick = () => doc.defaultView.print();
  const trialSlot = add(main, 'div');
  function updateSchedule(rows) {
    tasks = rows.map(row => ({
      row, current: row.codes.indexOf(row.current), options: row.codes.map(api.entry),
    }));
    ({ sessions, unscheduled } = timetableSessions(tasks.flatMap(t => t.options)));
    courses = tasks.map(t => api.entry(t.row.trial || t.row.current));
    const week = Number(picker.value);
    const lastWeek = sessions.reduce((max, s) => Math.max(max, s.weeks.at(-1) || 0), 0);
    picker.replaceChildren();
    for (let i = 0; i <= lastWeek; i++) add(picker, 'option', i ? '第 ' + i + ' 周' : '全部周').value = i;
    picker.value = String(Math.min(lastWeek, week));
    const opened = trialSlot.firstElementChild?.open ?? true;
    trialSlot.replaceChildren();
    draw();
    if (!tasks.some(t => t.options.length > 1)) return;
    const panel = add(trialSlot, 'details');
    panel.className = 'trials';
    panel.open = opened;
    add(panel, 'summary', '试排备选教学班');
    add(panel, 'p', '切换班级仅供预览。要采用这套组合，请在「管理待选」里将试排组合设为首选，再保存到助手。');
    const trials = new Map();
    tasks.forEach(({ row, current, options }, index) => {
      if (options.length < 2) return;
      const label = add(panel, 'label');
      add(label, 'span', '任务 ' + (index + 1));
      const select = add(label, 'select');
      options.forEach((c, i) => {
        const priority = (i ? '备选 ' + i : '首选') + (i === current ? '（当前）' : '');
        const desc = [priority, c.number, c.name, c.section && c.section + ' 班', c.teacher, c.lab && '实验 ' + c.lab.section];
        add(select, 'option', desc.filter(Boolean).join(' · ')).value = i;
      });
      select.selectedIndex = options.indexOf(courses[index]);
      trials.set(index, select);
      select.onchange = () => {
        courses[index] = options[select.selectedIndex];
        row.trial = courses[index].code;
        editor.updateTrials();
        draw();
      };
    });
    add(panel, 'button', '恢复当前班').onclick = () => {
      for (const [index, select] of trials) {
        const { options, current } = tasks[index];
        select.selectedIndex = current;
        courses[index] = options[current];
        delete tasks[index].row.trial;
      }
      editor.updateTrials();
      draw();
    };
  }
  const notice = add(main, 'div');
  notice.setAttribute('role', 'status');
  notice.setAttribute('aria-atomic', 'true');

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
  add(main, 'h2', '未安排时间课程');
  const list = table('list', ['课程号', '课程', '上课教师', '时间说明', '学分/学时', '校区'], '未安排或时间待核实');
  const editor = createTimetableEditor(doc, toolbar, api, updateSchedule);
  function linkToCourse(node, course) {
    node.setAttribute('role', 'button');
    node.tabIndex = 0;
    node.title = '管理待选 · ' + course.name;
    node.onclick = () => editor.open(course.code);
    node.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); node.click(); }
    };
  }
  function draw() {
    const week = Number(picker.value);
    const selected = new Set(courses.flatMap(c => c.lab ? [c, c.lab] : [c]));
    const changed = tasks.some((t, i) => courses[i] !== t.options[t.current]);
    subtitle.textContent = [term, picker.selectedOptions[0].textContent, '待选 ' + courses.length + ' 门',
      changed ? '含试排班级，未改动抢课顺序' : '仅供模拟', editor.dirty() && '含未保存的修改'].filter(Boolean).join(' · ');
    grid.replaceChildren();
    const rows = periods.map(n => {
      const row = grid.insertRow();
      add(row, 'th', '第' + n + '节').scope = 'row';
      return row;
    });
    const visible = sessions.filter(s => selected.has(s.course) && (!week || !s.weeks.length || s.weeks.includes(week)));
    const { conflicts, details } = timetableConflicts(visible, week);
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
            const when = label + ' ' + periodRange(item.start, item.end) + '节';
            const where = [room, course.teacher].filter(Boolean).join(cell.rowSpan === 1 ? ' ' : '\n');
            const text = [name, when, where].filter(Boolean).join('\n');
            const entry = add(block, 'div', (conflicts.has(item) ? '时间冲突 · ' : '') + text);
            if (conflicts.has(item)) entry.className = 'conflict';
            linkToCourse(entry, course);
          }
        }
        start = end + 1;
      }
    }
    const notes = [];
    if (!courses.length) notes.push('当前轮次暂无待选课程，可在「管理待选」里添加课程。');
    else if (!visible.length) notes.push('当前视图暂无已排课时段。');
    if (visible.some(s => !s.weeks.length)) notes.push('部分周次无法识别，暂在每周显示，不参与冲突判断。');
    notice.replaceChildren();
    if (details.length) {
      const warning = add(notice, 'div');
      warning.className = 'time-warning';
      add(warning, 'strong', (changed ? '试排方案' : editor.dirty() ? '编辑草稿' : '当前班') + '有 ' + details.length + ' 处时间冲突');
      const items = add(warning, 'ul');
      for (const detail of details) add(items, 'li', detail);
    }
    for (const note of notes) add(notice, 'p', note);
    notice.hidden = !details.length && !notes.length;
    list.replaceChildren();
    for (const c of unscheduled) {
      if (!selected.has(c)) continue;
      const row = list.insertRow();
      linkToCourse(row, c);
      const name = [c.name, c.section].filter(Boolean).join('-');
      for (const field of [c.number, name, c.teacher, c.location || '时间待核实',
        (c.credits || '—') + '/' + (c.hours || '—'), c.campus]) add(row, 'td', field || '—');
    }
    if (!list.rows.length) add(list.insertRow(), 'td', '暂无数据').colSpan = 6;
  }
  picker.onchange = draw;
  editor.start();
}
