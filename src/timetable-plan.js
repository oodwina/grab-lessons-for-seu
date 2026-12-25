// Lives in the original userscript. The timetable receives only display fields
// and commands for editing the local queue. No enrollment action is exposed.
function timetablePlan(preview, batch) {
  const batchTasks = () => plan.tasks.filter(t => batch && enrollDict[t.current]?.courseBatch === batch);
  const catalog = new Map();
  const display = new Map();
  const cached = new Set();
  let loaded;
  let detached = false;
  const stale = '助手列表已经变化。请重新载入，核对后再编辑。';
  const lost = '原选课页已关闭或切换轮次，请从原页面重新打开模拟课表。';
  const inUse = '助手正在运行或搜索，请结束后再保存。';
  const originalPage = document;
  const close = () => { detached = true; };
  window.addEventListener('pagehide', close, { once: true });
  preview.addEventListener('pagehide', () => {
    close();
    window.removeEventListener('pagehide', close);
  }, { once: true });

  function checkPage() {
    if (detached || window.closed || preview.closed || document !== originalPage ||
        !app.isConnected || !batch || batchId() !== batch) throw new Error(lost);
  }
  function fingerprint() {
    return JSON.stringify(plan.tasks.map(t => [t.current, t.codes.map(code => {
      const c = enrollDict[code];
      return [code, c.courseBatch, c.classID, c.courseType, c.status, c.lab];
    })]));
  }
  function checkFresh() {
    checkPage();
    if (fingerprint() !== loaded) throw new Error(stale);
  }
  function remember(code, course) {
    catalog.set(code, course);
    display.set(code, {
      ...timetableEntry(course, code), code, department: course.department,
      capacity: course.totalCapacity, count: course.selectedCount, type: course.courseType,
    });
  }
  function read() {
    checkPage();
    catalog.clear();
    display.clear();
    cached.clear();
    loaded = fingerprint();
    return batchTasks().map(t => {
      for (const code of t.codes) remember(code, enrollDict[code]);
      const status = enrollDict[t.current].status;
      return {
        current: t.current, codes: [...t.codes],
        locked: core.pending(status) ? labels[status] || '处理中' : '',
      };
    });
  }

  // Resolve each code against exactly one class in the selected menu. As on
  // the official cards, ambiguous course/section combinations are omitted.
  function loadRows(rows, type) {
    const index = new Map();
    if (!availableTypes().includes(type) || !Array.isArray(rows)) return [];
    for (const row of rows) {
      for (const section of Array.isArray(row?.tcList) ? row.tcList : [row]) {
        const no = core.codeOf(row?.KCH ?? section?.KCH).trim().toUpperCase();
        const seq = core.codeOf(section?.KXH).trim().toUpperCase();
        const code = no + seq;
        if (!no || !seq || !/^[A-Z0-9]+$/.test(code)) continue;
        index.set(code, index.has(code) ? null : { row, section });
      }
    }
    const results = [];
    for (const [code, entry] of index) {
      if (!entry) continue;
      const { row, section } = entry;
      const item = core.findCourse(code, [{ ...row, tcList: [section] }], type, batch);
      if (!item || item.courseNo + item.sequence !== code) continue;
      if (!item.projectName && type === 'TYKC') {
        const card = document.querySelector('#xsxkapp .add-course-button[data-seu-course-code="' + code + '"]');
        if (card?.dataset.seuClassId === item.classID) item.projectName = card.dataset.seuProject || '';
      }
      const known = catalog.get(code) || enrollDict[code];
      if (known && (core.keyOf(known) !== core.keyOf(item) || known.courseType !== item.courseType)) continue;
      if (!known && (plan.hasClass(item) || cached.has(item.classID))) continue;
      if (!known) {
        remember(code, item);
        cached.add(item.classID);
      }
      if (display.has(code)) results.push(code);
    }
    return results;
  }
  function currentPage() {
    checkPage();
    return loadRows(grablessonsVue.courseList, grablessonsVue.teachingClassType);
  }
  // Only an explicit page request reads the same course list as the main UI.
  async function page(type, pageNumber) {
    checkFresh();
    if (busyEditing()) throw new Error(inUse);
    if (!availableTypes().includes(type) || !Number.isSafeInteger(pageNumber) || pageNumber < 1) {
      throw new Error('课程类别或页码无效。');
    }
    searching = true;
    methods.updateUIState();
    try {
      const size = settings.search.pageSize;
      const data = await methods.searchCourse(type, pageNumber, size);
      checkFresh();
      const count = data.courseList.length;
      const next = count && (pageNumber - 1) * size + count < data.total
        ? pageNumber + Math.max(1, Math.ceil(count / size)) : 0;
      return { codes: loadRows(data.courseList, type), next, total: data.total };
    } finally {
      searching = false;
      methods.updateUIState();
    }
  }
  function canJoin(codes, code) {
    const item = catalog.get(code);
    return !!item && codes.length > 0 && codes.every(key => plan.compatible(catalog.get(key), item));
  }

  function commit(draft, refresh) {
    checkFresh();
    if (busyEditing()) throw new Error(inUse);
    if (document.getElementById('mask')?.style.display === 'block') {
      throw new Error('请先在助手中关闭正在编辑的设置或课程详情。');
    }
    // Protect every pending task, including its identity. An outstanding
    // selected-list lookup may hold a reference to that exact task object.
    const original = batchTasks();
    const locked = new Map();
    for (const task of original) {
      if (!task.codes.some(code => core.pending(enrollDict[code].status))) continue;
      const same = draft.find(row => row.current === task.current);
      if (!same || JSON.stringify(same.codes) !== JSON.stringify(task.codes)) {
        throw new Error('暂停、排队或待核实的任务不能修改。');
      }
      locked.set(task.current, task);
    }
    const next = new core.CoursePlan(Object.create(null));
    const pending = [...draft];
    const invalid = '列表包含重复、失效或不兼容的教学班，未保存。';
    function append(row) {
      const { current, codes } = row;
      if (!codes.length || !codes.includes(current)) throw new Error(invalid);
      const protectedTask = locked.get(current);
      let task;
      for (const code of codes) {
        const item = catalog.get(code);
        if (!item || item.courseBatch !== batch || (enrollDict[code] && enrollDict[code] !== item) ||
            (!enrollDict[code] && (!item.secretVal || !availableTypes().includes(item.courseType))) ||
            (core.pending(item.status) && !protectedTask) || Object.hasOwn(next.dict, code) || next.hasClass(item) ||
            (task && !next.canJoin(task.codes, item))) throw new Error(invalid);
        next.dict[code] = item;
        if (!task) task = { current, codes: [] };
        task.codes.push(code);
      }
      next.tasks.push(protectedTask || task);
    }
    for (const task of plan.tasks) {
      if (enrollDict[task.current].courseBatch === batch) {
        if (pending.length) append(pending.shift());
      } else {
        next.tasks.push(task);
        for (const code of task.codes) {
          if (Object.hasOwn(next.dict, code)) throw new Error(invalid);
          next.dict[code] = enrollDict[code];
        }
      }
    }
    for (const row of pending) append(row);
    const removed = Object.keys(enrollDict).filter(code => !next.dict[code]);
    const added = Object.keys(next.dict).filter(code => !enrollDict[code]);
    const touched = new Set([...removed, ...draft.flatMap(row => row.codes)]);
    const cleanInput = value => core.parseCodes(value).filter(code => !touched.has(code)).join(' ');
    const input = document.getElementById('input-box');
    const savedCourseCodes = cleanInput(settings.savedCourseCodes);
    const payload = JSON.stringify(next.save({ ...settings, savedCourseCodes }));
    // Persist first. A quota error must not leave the assistant half updated.
    // A second official tab may have written different data before even
    // opening this preview. Reloading the editor cannot resolve that race.
    let latestData;
    try { latestData = localStorage.getItem('july'); }
    catch { throw new Error('无法读取本地存储，助手列表未修改。'); }
    if (latestData !== lastSavedPlan) throw new Error('其他页面已修改本地列表，请回到选课页核对并刷新。');
    try {
      localStorage.setItem('july', payload);
      lastSavedPlan = payload;
    } catch {
      throw new Error('本地存储写入失败，助手列表未修改。请检查浏览器存储空间。');
    }
    for (const code of removed) {
      ledger.records.delete(core.keyOf(enrollDict[code]));
      delete enrollDict[code];
    }
    Object.assign(enrollDict, next.dict);
    plan.tasks = next.tasks;
    settings.savedCourseCodes = savedCourseCodes;
    if (input && core.parseCodes(input.value).some(code => touched.has(code))) input.value = cleanInput(input.value);
    Components.reloadList();
    Components.refreshAlternates();
    methods.updateUIState();
    for (const code of added) offerLab(code, preview, refresh);
    return read();
  }
  return { read, currentPage, page, canJoin, commit, types: availableTypes, entry: code => display.get(code) };
}
