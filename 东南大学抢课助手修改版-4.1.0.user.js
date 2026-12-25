// ==UserScript==
// @name        东南大学选课助手（稳定版）
// @namespace   http://tampermonkey.net/
// @version     4.1.0
// @description 理论班绑定实验班，按组递补。支持模拟课表、备选排序、冲突提示和队列结果核实。
// @author      july, nada, zongmo
// @license     MIT
// @match       https://newxk.urp.seu.edu.cn/xsxk/elective/grablessons*
// @run-at      document-idle
// @grant       none
// ==/UserScript==

(async function () {
  'use strict';
  // The 55 redacted add responses show the envelope, not the original wording.
// Match complete, unambiguous phrases. Never use the broad recorder hint here.
// The return value is a fixed label suitable for inclusion in a redacted report.
function matchCapacityReply(httpStatus, body, hasLab = false) {
  if (httpStatus !== 200 || !body || typeof body !== 'object' || Array.isArray(body) ||
      !Object.hasOwn(body, 'code') || body.code !== 500 ||
      !Object.hasOwn(body, 'data') || body.data !== null ||
      !Object.hasOwn(body, 'msg') || typeof body.msg !== 'string' || body.msg.length > 80) return '';
  // Unknown business fields can contradict the apparent reason. Only allow
  // ancillary transport metadata in addition to the observed response fields.
  if (Object.keys(body).some(k => !['code', 'data', 'msg', 'timestamp', 'time', 'traceId', 'requestId'].includes(k))) return '';
  const text = body.msg.trim().replace(/[。！!.]$/, '').trim();
  // Accept a fixed failure prefix only. Never strip arbitrary text or a second cause.
  const reason = text.replace(/^选课失败[，,:：！!。]\s*/, '');
  if (hasLab && /^(?:该|本|此)?实验班(?:已满|课?容量(?:不足|已满))$/.test(reason)) return reason;
  const phrases = [
    '课容量已满', '课容量不足', '课程容量已满', '课程容量不足', '容量已满',
    '选课人数已满', '选课人数已达上限', '选课人数已达到上限', '人数已满',
    '教学班已满', '教学班已满员', '教学班人数已满', '教学班容量已满', '教学班容量不足',
    '课程已满', '课程已满员', '课程人数已满', '课程名额已满', '课程已选满',
    '选课名额已满', '课余量不足', '课程余量不足', '已满员', '已满额',
  ];
  for (const phrase of phrases) {
    if (reason === phrase) return phrase;
    if (/^(课程|教学班|选课人数|课容量)/.test(phrase)) {
      for (const prefix of ['该', '此', '本']) if (reason === prefix + phrase) return prefix + phrase;
    }
  }
  return '';
}

  // Pure protocol/state logic. The userscript build embeds this factory unchanged.
function createSeuCore(matchCapacityReply) {
  const codeOf = value => String(value ?? '');
  const terminal = state => ['success', 'failed', 'cancelled'].includes(state);
  const keyOf = course => `${course.courseBatch}:${course.classID}`;
  const manualStop = 'manual-stop';
  const resumable = state => state === 'paused' || state === 'unknown';
  const pending = state => state === 'submitting' || state === 'queued' || resumable(state);
  const savedState = state => state === 'paused' ? 'paused' : pending(state) ? 'unknown' : 'ready';

  function groupSize(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(parsed))) : 3;
  }

  function intervalMs(value, grouped = false) {
    const parsed = Number(value);
    const minimum = grouped ? 1000 : 1;
    return Number.isFinite(parsed) ? Math.max(minimum, Math.min(60000, Math.trunc(parsed))) : 1000;
  }

  function parseCodes(value) {
    return [...new Set(String(value || '').toUpperCase().split(/[\s,，;；]+/).filter(Boolean))];
  }

  // Keep only display fields. The original teaching-class objects can contain credentials.
  function meetings(rows) {
    if (!Array.isArray(rows)) return [];
    return rows.map(row => ({
      day: codeOf(row?.SKXQ), start: codeOf(row?.KSJC), end: codeOf(row?.JSJC),
      mask: codeOf(row?.SKZC), weeks: codeOf(row?.SKZCMC), room: codeOf(row?.SKDD),
    }));
  }

  // A lab is a preference on its parent, never an independent plan entry.
  // Only the current list response supplies IDs. Never persist a raw lab row.
  const labSequence = course => course.lab?.sequence || '01S01';
  const validLab = value => typeof value === 'string' && /^[A-Z0-9_-]{1,32}$/.test(value);
  function labOptions(rows, course) {
    if (!Array.isArray(rows)) return [];
    const seen = new Set(), ids = new Set();
    const options = [];
    for (const row of rows) {
      const sequence = codeOf(row?.KXH).trim().toUpperCase();
      const id = typeof row?.JXBID === 'string' || Number.isSafeInteger(row?.JXBID) ? String(row.JXBID).trim() : '';
      if (!validLab(sequence) || !id || id === course.classID || seen.has(sequence) || ids.has(id) ||
          (row.KCH && String(row.KCH).trim().toUpperCase() !== course.courseNo)) return [];
      seen.add(sequence);
      ids.add(id);
      const info = {
        sequence, teacherName: codeOf(row.SKJS).trim(),
        location: codeOf(row.YPSJDD || row.teachingPlace).replace(/<br\s*\/?>/gi, '\n').trim(),
        meetings: meetings(row.SKSJ),
      };
      const fullFlag = [row.SFYM, row.XKSM].some(flag => codeOf(flag) === '1');
      const detail = codeOf(row.BKXYY).trim();
      const reasons = [codeOf(row.SFCT) === '1' && '时间冲突', codeOf(row.SFXZXK) === '1' && '选课限制',
        fullFlag && '容量不足', detail].filter(Boolean);
      // A capacity hint can be stale. It can never advance a task; only addReply can do that.
      const capacityOnly = reasons.length > 0 && reasons.every(text =>
        /^(?:实验班)?(?:课)?容量(?:不足|已满)$/.test(text) || text === '实验班已满');
      options.push({ id, parent: keyOf(course), info, reason: [...new Set(reasons)].join('、'), capacityOnly });
    }
    return options;
  }

  function findCourse(code, rows, type, batch) {
    for (const course of rows || []) {
      const classes = Array.isArray(course.tcList) ? course.tcList : [course];
      for (const teacher of classes) {
        if (`${course.KCH ?? teacher.KCH}${teacher.KXH ?? ''}`.toUpperCase() !== code) continue;
        if (!teacher.JXBID || !teacher.secretVal) return null;
        return {
          courseBatch: String(batch), classID: String(teacher.JXBID), courseType: type,
          courseNo: codeOf(course.KCH ?? teacher.KCH).trim().toUpperCase(), sequence: codeOf(teacher.KXH).trim(),
          projectName: codeOf(teacher.TYXMMC ?? course.TYXMMC).trim(),
          secretVal: teacher.secretVal, courseName: course.KCM || teacher.KCM || code,
          teacherName: teacher.SKJS || '', department: teacher.KKDW || course.KKDW || '',
          location: teacher.YPSJDD || teacher.teachingPlace || '',
          meetings: meetings(teacher.SKSJ), campus: codeOf(teacher.XQ ?? course.XQ),
          credits: codeOf(teacher.XF ?? course.XF), hours: codeOf(teacher.XS ?? course.XS),
          selectedCount: teacher.YXRS ?? teacher.numberOfSelected ?? '',
          totalCapacity: teacher.KRL ?? teacher.classCapacity ?? '',
          courseNature: teacher.KCXZ || course.KCXZ || '', courseCategory: teacher.KCLB || course.KCLB || '',
          hasTest: codeOf(teacher.hasTest) === '1', hasBook: codeOf(teacher.hasBook) === '1',
          ...(codeOf(teacher.hasTest) === '1' ? { lab: { sequence: '01S01' } } : {}),
          selected: codeOf(teacher.SFYX) === '1', status: 'ready', message: '',
        };
      }
    }
    return null;
  }

  function selectedIds(rows, ids = new Set()) {
    if (!Array.isArray(rows)) throw new Error('已选课程响应结构变化，请在官网核实结果');
    for (const row of rows) {
      const id = codeOf(row?.JXBID).trim();
      if (id) ids.add(id);
      if (Array.isArray(row?.tcList) && row.tcList.length) selectedIds(row.tcList, ids);
      else if (!id) throw new Error('已选课程缺少教学班编号，已停止提交，请在官网核实结果');
    }
    return ids;
  }

  function containsClass(rows, classID) { return selectedIds(rows).has(String(classID)); }

  // Only the KCH of a 通选课 can widen the usual same-course rule. KXH,
  // display labels and the currently open menu are not classification data.
  function electiveGroup(course) {
    if (course?.courseType !== 'XGKC' || typeof course.courseNo !== 'string') return '';
    return /^B00(CX|RW|ZR|XL|MY)[A-Z0-9]+$/.exec(course.courseNo)?.[1] || '';
  }

  // Only the transport wrapper of the original add operation can attach this
  // metadata. Never trust an httpStatus, class or batch asserted by JSON itself.
  const submitMeta = new WeakMap();
  function addReply(body, status, batch, classID, labId) {
    if (body && typeof body === 'object') submitMeta.set(body, { status, batch, classID, labId });
    return body;
  }
  // A record can be consumed only until the next attempt for this course.
  const latest = new WeakMap();
  class Ledger {
    constructor(onChange = () => {}) {
      this.records = new Map();
      this.onChange = onChange;
    }
    start(course, retry = false) {
      const key = keyOf(course);
      const old = this.records.get(key);
      if (old && pending(old.state) && !(retry && resumable(old.state))) return null;
      const record = { course, state: 'submitting', message: '正在提交', listeners: new Set() };
      latest.set(course, record);
      this.records.set(key, record);
      this.change(record, 'submitting', record.message);
      return record;
    }
    restore(course) {
      const state = course.status === 'paused' ? 'paused' : 'unknown';
      const record = { course, state, message: course.message || '', listeners: new Set() };
      latest.set(course, record);
      this.records.set(keyOf(course), record);
      return record;
    }
    change(record, state, message) {
      // A WebSocket result can arrive before the HTTP acknowledgement.
      if (terminal(record.state)) return;
      record.state = state;
      record.message = message || '';
      this.onChange(record);
      for (const fn of record.listeners) fn();
    }
    acknowledge(record, response) {
      const id = response?.data?.requestId;
      if (typeof id === 'string' && id.trim()) record.requestId = id;
      this.change(record, 'queued', '已入队，等待最终结果');
    }
    receive(packet, batch) {
      if (!packet || packet.code == null || packet.data === 'heart' || codeOf(packet.data?.operationType) !== '1') return false;
      const data = packet.data;
      if (data.batchId != null && String(data.batchId) !== String(batch)) return false;
      const record = this.records.get(`${batch}:${data.clazzId}`);
      if (!record || !pending(record.state)) return false;
      if (record.labId && [data.testTeachingClassID, data.testClazzId].some(id => id != null && id !== '' &&
          String(id) !== record.labId)) return false;
      if (record.requestId && data.requestId != null && data.requestId !== record.requestId) return false;
      const success = codeOf(packet.code) === '200';
      // An asynchronous notification never authorizes advancing the task.
      this.change(record, success ? 'success' : 'failed', packet.msg || '服务器返回选课处理结果');
      return true;
    }
    wait(record, timeoutMs, signal) {
      if (terminal(record.state) || signal?.aborted) return Promise.resolve(record.state);
      return new Promise(resolve => {
        const done = () => {
          clearTimeout(timer);
          record.listeners.delete(check);
          signal?.removeEventListener('abort', done);
          resolve(record.state);
        };
        const check = () => { if (terminal(record.state)) done(); };
        const timer = setTimeout(done, timeoutMs);
        record.listeners.add(check);
        signal?.addEventListener('abort', done, { once: true });
        if (signal?.aborted) done();
      });
    }
  }

  async function attempt({ course, lab, cyclic = false, ledger, submit, confirm, verify, signal, retry = false, timeoutMs = 20000 }) {
    if (signal?.aborted) return 'cancelled';
    const payload = { clazzType: course.courseType, clazzId: course.classID, secretVal: course.secretVal };
    if (course.hasTest) {
      if (!lab?.id || lab.parent !== keyOf(course) || lab.info?.sequence !== labSequence(course) ||
          (lab.reason && !(cyclic && lab.capacityOnly))) return 'cancelled';
      payload.testClazzId = lab.id;
      payload.needBook = '';
    }
    const record = ledger.start(course, retry);
    if (!record) return 'unknown';
    record.labId = payload.testClazzId;
    const unresolved = message => {
      if (signal?.reason === manualStop) ledger.change(record, 'paused', '已暂停，再次开始时先核对官网已选课程');
      else ledger.change(record, 'unknown', message || '提交结果待核实，请查看官网已选课程');
    };
    try {
      let response = await submit({ ...payload });
      if (terminal(record.state)) return record.state;
      if (codeOf(response?.code) === '301') {
        const confirmed = signal?.aborted ? false : await untilStopped(confirm(response.msg || '此课程需要再次确认'), signal);
        if (terminal(record.state)) return record.state;
        if (!confirmed) {
          ledger.change(record, 'cancelled', '已取消二次确认');
          return record.state;
        }
        if (signal?.aborted) {
          ledger.change(record, 'cancelled', '已停止');
          return record.state;
        }
        response = await submit({ ...payload, isConfirm: 1 });
      }
      if (terminal(record.state)) return record.state;
      if (codeOf(response?.code) !== '200') {
        const meta = submitMeta.get(response);
        submitMeta.delete(response);
        if (signal?.aborted) {
          unresolved();
          return record.state;
        }
        if (meta && meta.batch === course.courseBatch && meta.classID === course.classID && meta.labId === record.labId &&
            record.state === 'submitting' && ledger.records.get(keyOf(course)) === record) {
          record.confirmedFull = !!matchCapacityReply(meta.status, response, !!record.labId);
        }
        ledger.change(record, 'failed', response?.msg || '服务器拒绝提交');
        return record.state;
      }
      ledger.acknowledge(record, response);
      await ledger.wait(record, timeoutMs, signal);
      if (terminal(record.state)) return record.state;
      const verified = !signal?.aborted && await verify(course);
      if (terminal(record.state)) return record.state;
      if (verified) {
        record.verifiedCourse = verified === true ? course : verified;
        ledger.change(record, 'success', '已在官方已选课程记录中确认');
        return record.state;
      }
      unresolved();
    } catch (error) {
      // A rejected verification query says nothing about an earlier accepted POST.
      if (record.state === 'submitting' && error?.definitive) ledger.change(record, 'failed', error.message);
      else if (!terminal(record.state)) unresolved(error?.message);
    }
    return record.state;
  }

  function delay(ms, signal) {
    if (signal?.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, Math.max(0, ms));
      signal?.addEventListener('abort', finish, { once: true });
      if (signal?.aborted) finish();
    });
  }

  function untilStopped(promise, signal) {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      const stop = () => { cleanup(); resolve(false); };
      const cleanup = () => signal?.removeEventListener('abort', stop);
      signal?.addEventListener('abort', stop, { once: true });
      Promise.resolve(promise).then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
      if (signal?.aborted) stop();
    });
  }

  async function run({ getCourses, send, mode, interval, signal, retries = new Set(), sleep = delay }) {
    const active = new Map();
    let failed = false, failure;
    const width = mode.isGrouped ? groupSize(mode.groupSize) : 1;
    const pauseMs = intervalMs(interval, mode.isGrouped);
    try {
      while (!signal.aborted && !failed) {
        const courses = getCourses().filter(c => c.status !== 'cancelled' && c.status !== 'success' &&
          (!pending(c.status) || (resumable(c.status) && retries.has(c))));
        if (!courses.length) break;
        for (let i = 0; i < courses.length && !signal.aborted && !failed; i += width) {
          const batch = [];
          for (const course of courses.slice(i, i + width)) {
            if (signal.aborted || failed) break;
            const key = keyOf(course);
            if (active.has(key)) continue;
            while (active.size >= width && !signal.aborted && !failed) await Promise.race(active.values());
            if (signal.aborted || failed) break;
            // Observe async failures immediately, even while the scheduler sleeps.
            const task = Promise.resolve().then(() => {
              // A late result may have settled this course while another group ran.
              if (signal.aborted || failed || course.status === 'success') return;
              return send(course, retries.delete(course));
            })
              .catch(error => { if (!failed) failure = error; failed = true; })
              .finally(() => active.delete(key));
            active.set(key, task);
            batch.push(task);
          }
          if (!mode.isAsync) await Promise.all(batch);
          if (!signal.aborted && !failed) await sleep(pauseMs, signal);
        }
        // A new cycle cannot overtake unresolved attempts from the previous cycle.
        await Promise.all(active.values());
        if (!mode.isCyclic) break;
      }
    } finally {
      await Promise.allSettled(active.values());
    }
    if (failed) throw failure;
  }

  // A task owns a fixed queue slot. Only its current class enters run().
  // Retain only current classes in the v3.5.x dictionary so an older script
  // cannot accidentally send all the alternatives as independent tasks.
  class CoursePlan {
    constructor(dict) {
      this.dict = dict;
      this.tasks = [];
    }
    taskFor(code) { return this.tasks.find(task => task.codes.includes(code)); }
    active(batch) { return this.tasks.map(task => task.current).filter(code => this.dict[code]?.courseBatch === batch); }
    compatible(a, b) {
      if (!a?.courseNo || !b?.courseNo || !a.sequence || !b.sequence || !a.courseBatch ||
          a.courseBatch !== b.courseBatch || !a.classID || !b.classID || keyOf(a) === keyOf(b)) return false;
      if (a.courseNo === b.courseNo) return true;
      const group = electiveGroup(a);
      return !!group && group === electiveGroup(b);
    }
    // Same KCH can appear in multiple menus. A single XGKC class must not
    // bridge a regular course to an unrelated KCH, even after reordering.
    canJoin(codes, item) {
      return codes.length > 0 && codes.every(code => this.compatible(this.dict[code], item));
    }
    hasClass(item) { return Object.values(this.dict).some(other => keyOf(other) === keyOf(item)); }
    add(code, item, target = null) {
      if (!item || !item.classID || Object.hasOwn(this.dict, code) || this.hasClass(item)) return false;
      if (target) {
        if (!this.tasks.includes(target) || !this.canJoin(target.codes, item) ||
            pending(this.dict[target.current].status) || pending(item.status)) return false;
        target.codes.push(code);
      } else this.tasks.push({ current: code, codes: [code] });
      this.dict[code] = item;
      return true;
    }
    selectedCourse(task, ids) {
      const code = task.codes.find(key => ids.has(String(this.dict[key].classID)));
      return code ? this.dict[code] : undefined;
    }
    remove(task) {
      if (!this.tasks.includes(task)) return;
      for (const code of task.codes) delete this.dict[code];
      this.tasks.splice(this.tasks.indexOf(task), 1);
    }
    // An editor draft has no effect until saved. Validate it as one transaction.
    edit(task, codes, detached) {
      if (!this.tasks.includes(task) || !codes.length || pending(this.dict[task.current].status)) return false;
      const original = task.codes;
      const seen = new Set();
      for (const code of [...codes, ...detached]) {
        const item = this.dict[code];
        if (!item || pending(item.status) || seen.has(code)) return false;
        if (!original.includes(code) && (this.taskFor(code)?.codes.length !== 1 ||
            !this.compatible(this.dict[task.current], item))) return false;
        if (seen.size && seen.size < codes.length && !this.canJoin([...seen], item)) return false;
        seen.add(code);
      }
      this.tasks = this.tasks.filter(t => t === task || !codes.includes(t.current));
      for (const code of original) {
        if (!seen.has(code)) delete this.dict[code];
        else if (detached.includes(code)) this.tasks.push({ current: code, codes: [code] });
      }
      if (original[0] !== codes[0] || !codes.includes(task.current)) task.current = codes[0];
      task.codes = [...codes];
      return true;
    }
    advance(task, record, cyclic) {
      if (!task || task.codes.length < 2 || !this.tasks.includes(task) || !record ||
          record.state !== 'failed' || record.confirmedFull !== true || latest.get(record.course) !== record ||
          this.dict[task.current] !== record.course || record.course.status !== 'failed') return false;
      const next = task.codes.indexOf(task.current) + 1;
      if (!next || (!cyclic && next === task.codes.length)) return false;
      const code = task.codes[next % task.codes.length];
      const item = this.dict[code];
      if (!this.compatible(record.course, item) || pending(item.status)) return false;
      task.current = code;
      item.status = 'ready';
      item.message = '';
      record.confirmedFull = false;
      return true;
    }
    save(settings) {
      const state = serializable(this.dict, settings);
      state.alternates = {};
      state.tasks = this.tasks.map(({ current, codes }) => {
        for (const code of codes) {
          if (code === current) continue;
          state.alternates[code] = state.enrollDict[code];
          delete state.enrollDict[code];
        }
        return { current, codes: [...codes] };
      });
      state.settings.savedCourseCodes = parseCodes(state.settings.savedCourseCodes).filter(c => !this.dict[c]).join(' ');
      return state;
    }
    restore(state) {
      const read = (table, code) => {
        if (typeof code !== 'string' || !/^[A-Z0-9]+$/.test(code) || !table || !Object.hasOwn(table, code)) return null;
        const raw = table[code];
        if (!raw?.classID || !raw.courseBatch) return null;
        const { secretVal, token, ...item } = raw;
        if (item.hasTest && !validLab(item.lab?.sequence)) item.lab = { sequence: '01S01' };
        if (!item.hasTest) delete item.lab;
        item.courseBatch = String(item.courseBatch);
        item.status = savedState(item.status);
        item.message = item.status === 'paused' ? '已暂停' : item.status === 'unknown' ?
          '上次提交结果待核实' : '需要重新获取当前会话课程信息';
        return item;
      };
      const primary = state?.enrollDict;
      if (!primary || typeof primary !== 'object') return;
      for (const saved of Array.isArray(state.tasks) ? state.tasks : []) {
        if (!Array.isArray(saved?.codes)) continue;
        const current = saved.current;
        const item = read(primary, current);
        if (!this.add(current, item)) continue;
        const task = this.taskFor(current);
        const codes = [];
        for (const code of new Set(saved.codes)) {
          if (code === current) { codes.push(code); continue; }
          if (Object.hasOwn(primary, code)) continue;
          const alt = read(state.alternates, code);
          if (!this.compatible(item, alt) || (codes.length && !this.canJoin(codes, alt)) ||
              pending(alt.status) || this.hasClass(alt) || Object.hasOwn(this.dict, code) ||
              code !== alt.courseNo + alt.sequence || current !== item.courseNo + item.sequence) continue;
          this.dict[code] = alt;
          codes.push(code);
        }
        if (!codes.includes(current)) codes.unshift(current);
        task.codes = codes;
      }
      for (const code of Object.keys(primary)) this.add(code, read(primary, code));
    }
  }

  function serializable(enrollDict, settings) {
    const cleanSettings = JSON.parse(JSON.stringify(settings));
    delete cleanSettings.token;
    const cleanCourses = {};
    for (const [key, course] of Object.entries(enrollDict)) {
      const clean = { ...course };
      delete clean.secretVal;
      delete clean.token;
      clean.status = savedState(clean.status);
      clean.message = ''; // Do not persist server messages.
      cleanCourses[key] = clean;
    }
    return { version: 360, enrollDict: cleanCourses, settings: cleanSettings };
  }

  return { codeOf, manualStop, pending, savedState, keyOf, groupSize, intervalMs, parseCodes, findCourse, labSequence, validLab, labOptions, selectedIds, containsClass, electiveGroup, addReply, Ledger, CoursePlan, attempt, delay, untilStopped, run, serializable };
}

  const core = createSeuCore(matchCapacityReply);
  const started = Date.now();
  while (!(window.grablessonsVue?.lcParam?.currentBatch?.code && window.axios && document.getElementById('xsxkapp'))) {
    if (Date.now() - started > 30000) { console.warn('[东大选课助手] 页面未就绪，请进入课程列表后刷新'); return; }
    await core.delay(200);
  }
  if (document.getElementById('seu-helper-root')) return;
  const grablessonsVue = window.grablessonsVue;
  const tip = options => grablessonsVue.$message(options);
  const version = [4,1,0];
  let isRunning = false, shouldStop = false;
  const enrollDict = Object.create(null);
  const plan = new core.CoursePlan(enrollDict);
  const defaultSettings = {
    savedCourseCodes: '',
    mode: {isAsync: false, isCyclic: true, isGrouped: false, groupSize: 3, enableSearch: true},
    interval: {sync: {single: 1000, group: 1000}, async: {single: 1000, group: 1000}},
    search: {pageSize: 20, pageDelay: 1000}, announcement: {hasRead: false}
  };
  let settings = JSON.parse(JSON.stringify(defaultSettings));
  const Components = {};
  const app = document.createElement('div');
  app.id = 'seu-helper-root';
  document.body.appendChild(app);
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
    if (document.getElementById('seu-mask')?.style.display === 'block') {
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
    const input = document.getElementById('seu-input-box');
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

  // 组件生成
  ((self) => {
    // 生成组件
    self.mount = () => {
      self.createTag();
      self.createPanel();
      self.createMask();
      self.addEnrollButton();
    };

    // 生成节点
    self.createNode = ({ tagName, text, HTML, obj, ev, children }) => {
      let node = document.createElement(tagName);
      if (obj) {
        for (let key of Object.keys(obj)) {
          node.setAttribute(key, obj[key]);
        }
      }
      if (text) {
        node.textContent = String(text);
      }
      if (HTML) {
        node.innerHTML = HTML;
      }
      if (ev) {
        for (let key of Object.keys(ev)) {
          node.addEventListener(key, ev[key]);
        }
      }
      if (children) {
        children.map((x) => node.appendChild(x));
      }
      return node;
    };

    // 生成打开和关闭面板的按钮
    self.createTag = () => {
      let node = self.createNode({
        tagName: "div",
        obj: {
          class: "slideMenu",
          style: `
              position: fixed;
              top: 250px;
              left:30px;width:
              40px;z-index: 1314;
          `,
        },
        children: [
          self.createNode({
            tagName: "div",
            obj: {
              class: "centre-btn item el-icon-date",
              style: `background-color: #2b2b2b`,
            },
            ev: {
              mousedown: (e) => {
                methods.drag(e, node);
              },
            },
          }),
        ],
      });
      app.appendChild(node);
    };

    // 生成面板
    self.createPanel = () => {
      app.appendChild(
        self.createNode({
          tagName: "div",
          obj: {
            id: "seu-panel",
            style: `
              position: fixed;
              right: 0;
              top:0 ;
              z-index: 520;
              width: min(350px, 100vw);
              height: 100%;
              box-sizing: border-box;
              overflow-y: auto;
              background-color: rgba(61,72,105,0.8);
              display: grid;
              grid-template-columns: 1fr 1fr;
              grid-template-rows: auto auto auto auto minmax(70px, 1fr) auto auto;
            `,
          },
          children: [
            self.createNode({ tagName: "hr", obj: { style: "grid-column: 1 / -1; width: 100%" } }),
            self.createNode({
              tagName: "div",
              obj: {
                style: "grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; margin: 10px",
              },
              children: [
                self.createNode({
                  tagName: "h1", text: "东大抢课脚本",
                  obj: { style: "color: #c7e6e6; margin: 0" },
                }),
                self.createNode({
                  tagName: "button", text: "模拟课表",
                  obj: {
                    type: "button", id: "seu-timetable-button",
                    class: "el-button el-button--small is-round",
                    title: "在新标签页预览当前轮次待选课程",
                  },
                  ev: { click: methods.openTimetable },
                }),
              ],
            }),
            self.createNode({ tagName: "hr", obj: { style: "grid-column: 1 / -1; width: 100%" } }),
            self.createNode({
              tagName: "input",
              obj: {
                id: "seu-input-box",
                class: "el-input__inner",
                style: `
                  width: 96%;
                  grid-column: 1 / -1;
                  margin-left: 2%;
                  height: 30px
                `,
                placeholder: "输入课程代码(不区分大小写)，按回车确定",
              },
              ev: {
                keydown: methods.enter,
              },
            }),
            self.createNode({
              tagName: "div",
              obj: {
                id: "seu-list-wrap",
                style: `
                  overflow: auto;
                  margin: 10px;
                  border:1px solid white;
                  grid-column: 1 / -1;
                  min-height: 0
                `,
              },
            }),
            self.createNode({
              tagName: "button",
              obj: {
                id: "seu-enroll-button",
                class: "el-button el-button--primary el-button--small is-round",
                style: `
                  margin: 6px 14px;
                  justify-self: end;
                `,
              },
              text: "一键抢课",
              ev: {
                click: async () => {
                  if (shouldStop) {
                    tip({
                      type: "error",
                      message: "请稍候，正在终止上一个抢课进程",
                      duration: 1000,
                    });
                    return;
                  }
                  if (isRunning) {
                    return;
                  }
                  await methods.enroll();
                },
              },
            }),
            self.createNode({
              tagName: "button",
              obj: {
                id: "seu-settings-stop-button",
                class: `el-button el-button--${
                  isRunning ? "danger" : "info"
                } el-button--small is-round`,
                style: `
                  margin: 6px 14px;
                  justify-self: start;
                `,
              },
              text: isRunning ? "停止抢课" : "更多设置",
              ev: {
                click: async () => {
                  if (isRunning) {
                    await methods.stopEnrolling();
                  } else {
                    document.getElementById("seu-mask").style.display = "block";
                    self.updatePopup(settings.mode.enableSearch, settings);
                  }
                },
              },
            }),
            self.createNode({
              tagName: "div",
              obj: {
                style: `
                      grid-column: 1 / -1;
                      margin: 0 18px 10px;
                      color: white;
                      justify-self: end;
                  `,
              },
              text: "ver" + version.join("."),
            }),
          ],
        })
      );
      self.reloadList();
    };

    // 生成抢课表格
    self.reloadList = () => {
      let list_wrap = document.querySelector("#seu-panel #seu-list-wrap");
      list_wrap.innerHTML = "";
      const keys = plan.active(batchId());
      const warning = currentTimetableWarning(keys, enrollDict);
      if (warning) {
        list_wrap.appendChild(self.createNode({
          tagName: "div", text: warning,
          obj: { class: "seu-time-warning", role: "status", "aria-atomic": "true" },
        }));
      }
      if (!keys.length) {
        list_wrap.innerHTML =
          "<h3 style='text-align: center;color:lightblue;margin-top: 50%'>还未选择课程</h3>";
      } else {
        if (keys.some(key => plan.taskFor(key).codes.length > 1)) {
          list_wrap.appendChild(self.createNode({
            tagName: "div", text: backupNotice, obj: { class: "seu-alt-status" },
          }));
        }
        list_wrap.appendChild(
          self.createNode({
            tagName: "table",
            obj: {
              width: "100%",
              border: "1",
              style: `
                background-color: rgba(0,0,0,0);
                color: lightblue
            `,
            },
            children: [
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `
                    height: 30px;
                    background-color: #255e95
                `,
                },
                HTML: `
                <th style="text-align:center;width: 55%">课程</th>
                <th style="text-align:center;width: 15%">教师</th>
                <th style="text-align:center;width: 30%">操作</th>
              `,
              }),
              ...keys.map((key) => {
                  const previousConflict = serverConflicts.get(enrollDict[key]);
                  const labNote = labNotes.get(enrollDict[key]);
                  return self.createNode({
                    tagName: "tr",
                    obj: {
                      style: `height: 30px`,
                    },
                    children: [
                      self.createNode({
                        tagName: "td",
                        obj: {
                          style: `text-align: center`,
                        },
                        text: methods.displayCourse(enrollDict[key], key),
                        children: [labNote && self.createNode({
                          tagName: "div", text: labNote, obj: { class: "seu-lab-note" },
                        }), previousConflict && self.createNode({
                          tagName: "div", text: "上次回执 · " + previousConflict,
                          obj: { class: "seu-server-conflict" },
                        })].filter(Boolean),
                      }),
                      self.createNode({
                        tagName: "td",
                        obj: {
                          style: `text-align: center`,
                        },
                        text: enrollDict[key].teacherName,
                      }),
                      self.createNode({
                        tagName: "td",
                        obj: {
                          style: `text-align: center`,
                        },
                        children: [
                          self.createNode({
                            tagName: "button",
                            text: "删除",
                            obj: {
                              class: "delete-button",
                              style: `
                                color: red;
                                background: transparent;
                                border: 1px solid red;
                                border-radius: 6px;
                                text-align: center;
                                cursor: pointer;
                                text-decoration: none;
                                margin-right: 2px
                              `,
                            },
                            ev: {
                              click: () => {
                                const course = enrollDict[key];
                                if (!course || isRunning || searching || shouldStop) return;
                                if (core.pending(course.status)) {
                                  if (!window.confirm('本课程的服务器处理结果尚未确认。删除只移除本地任务和备选，不会取消服务器队列。确认仍要删除本地记录吗？')) return;
                                }
                                removeTask(plan.taskFor(key));
                                methods.saveData();
                                tip({
                                  type: "success",
                                  message: `${course.teacherName} 的 ${course.courseName} 已删除`,
                                  duration: 1000,
                                });
                                self.reloadList();
                                self.refreshAlternates();
                              },
                            },
                          }),
                          self.createNode({
                            tagName: "button",
                            text: "更多",
                            obj: {
                              style: `
                                color: orange;
                                background: transparent;
                                border: 1px solid orange;
                                border-radius: 6px;
                                text-align: center;
                                cursor: pointer;
                                text-decoration: none;
                                margin-left: 2px
                              `,
                            },
                            ev: {
                              click: () => {
                                self.openAlternates(key);
                              },
                            },
                          }),
                        ],
                      }),
                    ],
                  });
                }),
            ],
          })
        );
      }
    };

    // 生成遮罩
    self.createMask = () => {
      let node = self.createNode({
        tagName: "div",
        obj: {
          id: "seu-mask",
          style: `
              position: fixed;
              left: 0;
              top: 0;
              width: 100%;
              height: 100%;
              z-index: 2002;
              background-color: rgba(66, 66, 66, 0.6);
              display: none
          `,
        },
        ev: {
          click: () => {
            node.style.display = "none";
            document.querySelectorAll(".seu-temp").forEach((el) => {
              if (el.parentNode) el.parentNode.removeChild(el);
            });
          },
        },
      });
      app.appendChild(node);
    };

    // 生成弹出窗
    self.createPopUp = (title, node, onConfirm, width, height, onExtend) => {
      const popupNode = self.createNode({
        tagName: "div",
        obj: {
          class: "seu-temp",
          style: `
            position: fixed;
            left: 50%;
            top: 50%;
            transform: translate(-50%, -50%);
            width: min(94vw, max(390px, ${width || 40}%));
            min-height: min(90vh, ${height || 40}%);
            max-height: 90vh;
            z-index: 2021;
            background-color: white;
            border-radius: 30px;
            overflow: auto;
          `,
        },
        children: [
          self.createNode({
            tagName: "h1",
            obj: {
              style: `
                margin: 20px 0;
                width: 100%;
                text-align: center;
              `,
            },
            text: title,
          }),
          node,
          self.createNode({
            tagName: "div",
            obj: {
              style: `
                width: 80%;
                margin: 24px auto;
                display: flex;
                justify-content: space-between;
                align-items: center;
              `,
            },
            children: [
              // 左侧按钮组
              self.createNode({
                tagName: "div",
                obj: {
                  style: "display: flex; gap: 10%;",
                },
                children: [
                  ...(onExtend
                    ? [
                        self.createNode({
                          tagName: "button",
                          obj: {
                            class:
                              "el-button el-button--primary el-button--large is-round",
                          },
                          text: "更多",
                          ev: { click: onExtend },
                        }),
                      ]
                    : []),
                  // 如果存在其他temp类元素,说明当前不是第一层弹窗
                  ...(document.querySelectorAll(".seu-temp").length > 0
                    ? [
                        self.createNode({
                          tagName: "button",
                          obj: {
                            class:
                              "el-button el-button--warning el-button--large is-round",
                          },
                          text: "返回",
                          ev: {
                            click: () => {
                              // 移除当前弹窗
                              if (popupNode.parentNode) {
                                popupNode.parentNode.removeChild(popupNode);
                              }
                            },
                          },
                        }),
                      ]
                    : []),
                ],
              }),
              // 右侧确认按钮
              self.createNode({
                tagName: "button",
                obj: {
                  class:
                    "el-button el-button--default el-button--large is-round",
                },
                text: "确定",
                ev: {
                  click: () => {
                    if (onConfirm) onConfirm();
                    if (document.querySelectorAll(".seu-temp").length > 1) {
                      if (popupNode.parentNode) {
                        popupNode.parentNode.removeChild(popupNode);
                      }
                    } else {
                      // 否则清除所有弹窗
                      document.getElementById("seu-mask").style.display = "none";
                      document.querySelectorAll(".seu-temp").forEach((el) => {
                        if (el.parentNode) el.parentNode.removeChild(el);
                      });
                    }
                  },
                },
              }),
            ],
          }),
        ],
        ev: {
          // 阻止默认的表单提交行为
          submit: (e) => e.preventDefault(),
          // 阻止回车冒泡
          keydown: (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
            }
          },
        },
      });

      app.appendChild(popupNode);
      return popupNode;
    };

    self.currentPopup = null;

    // 更新弹窗
    self.updatePopup = (enableSearch, tempSettings) => {
      // 如果存在旧弹窗，先移除
      if (self.currentPopup && self.currentPopup.parentNode) {
        self.currentPopup.parentNode.removeChild(self.currentPopup);
      }

      const mainSettings = self.showSettings(tempSettings);

      // 创建新弹窗
      self.currentPopup = self.createPopUp(
        "设置",
        mainSettings.node,
        () => {
          Object.assign(settings, mainSettings.tempSettings);
          methods.saveData();
          tip({
            type: "success",
            message: "设置已保存",
            duration: 1000,
          });
        },
        30,
        45,
        () => {
              const searchSettings = self.showSearchSettings(mainSettings.tempSettings);
              self.createPopUp(
                "更多设置",
                searchSettings.node,
                () => {
                  mainSettings.tempSettings.mode.groupSize = searchSettings.tempSettings.mode.groupSize;
                  mainSettings.tempSettings.search = searchSettings.tempSettings.search;
                  Object.assign(settings, JSON.parse(JSON.stringify(mainSettings.tempSettings)));
                  methods.saveData();
                  tip({
                    type: "success",
                    message: "设置已保存",
                    duration: 1000,
                  });
                },
                30,
                45
              );
            }
      );
    };

    // 数值输入框
    self.createNumberInput = (options) => {
      const {
        value, // 初始值
        min, // 最小值
        max, // 最大值
        step, // 步进值
        style, // 样式
        onSave, // 保存回调
        updateValue, // 值更新回调(可选)
      } = options;

      let inputElement = null;
      let currentBaseValue = value;

      // 自动保存函数
      const autoSave = () => {
        if (!inputElement) return;
        const parsed = Number(inputElement.value);
        const candidate = inputElement.value.trim() && Number.isFinite(parsed) ? Math.trunc(parsed) : currentBaseValue;
        const currentValue = Math.max(Number(inputElement.min), Math.min(Number(inputElement.max), candidate));
        inputElement.value = currentValue;
        onSave(currentValue);
        currentBaseValue = currentValue;
      };

      // 创建输入框
      inputElement = self.createNode({
        tagName: "input",
        obj: {
          class: "el-input__inner",
          type: "number",
          value: value,
          min: min,
          max: max,
          step: step,
          style:
            style ||
            "width: 60%; margin-left: 2%; margin-right: 2%; height: 30px",
        },
        ev: {
          blur: autoSave, // 失去焦点时自动保存
          wheel: (e) => {
            e.preventDefault();
            const delta = e.deltaY > 0 ? -parseInt(step) : parseInt(step);
            const newValue = Math.max(
              parseInt(inputElement.min),
              Math.min(parseInt(inputElement.max), parseInt(e.target.value) + delta)
            );
            e.target.value = newValue;
            autoSave(); // 滚轮修改后立即保存
            if (updateValue) updateValue(newValue);
          },
          keydown: (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              autoSave(); // 按回车时自动保存
              e.target.blur(); // 失去焦点
            } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const delta =
                e.key === "ArrowUp" ? parseInt(step) : -parseInt(step);
              const newValue = Math.max(
                parseInt(inputElement.min),
                Math.min(parseInt(inputElement.max), parseInt(e.target.value) + delta)
              );
              e.target.value = newValue;
              autoSave(); // 方向键修改后立即保存
              if (updateValue) updateValue(newValue);
            }
          },
        },
      });

      return {
        input: inputElement,
      };
    };

    // 设置
    self.showSettings = (tempSettings) => {
      tempSettings = tempSettings
        ? JSON.parse(JSON.stringify(tempSettings))
        : JSON.parse(JSON.stringify(settings));

      const intervalInput = self.createNumberInput({
        value: methods.getCurrentInterval(tempSettings),
        min: tempSettings.mode.isGrouped ? "1000" : "1",
        max: "60000",
        step: "1",
        onSave: (value) => {
          const mode = tempSettings.mode.isAsync ? "async" : "sync";
          const type = tempSettings.mode.isGrouped ? "group" : "single";
          tempSettings.interval[mode][type] = value;
        },
      });

      intervalInput.input.id = "seu-interval";
      intervalInput.input.setAttribute("aria-label", "发送间隔（毫秒）");
      const settingsNode = self.createNode({
        tagName: "div",
        obj: {
          style: "margin-left: 10%",
        },
        children: [
          // 抢课方式选择
          self.createNode({
            tagName: "div",
            obj: {
              style: "margin-bottom: 5%",
            },
            children: [
              self.createNode({
                tagName: "label",
                text: "抢课方式：",
                obj: {
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "cycle-mode",
                  id: "single-cycle",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isCyclic = !e.target.checked;
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 单次抢课",
                obj: {
                  for: "single-cycle",
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "cycle-mode",
                  id: "multi-cycle",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isCyclic = e.target.checked;
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 循环抢课",
                obj: {
                  for: "multi-cycle",
                  title: "不限轮数。当前组合明确满员才递补，最后一组满员后回到首选。选课成功或手动停止后结束。",
                },
              }),
            ],
          }),
          // 发送模式选择
          self.createNode({
            tagName: "div",
            obj: {
              style: "margin-bottom: 5%",
            },
            children: [
              self.createNode({
                tagName: "label",
                text: "发送模式：",
                obj: {
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "send-mode",
                  id: "sync-mode",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isAsync = !e.target.checked;
                    const newValue = methods.getCurrentInterval(tempSettings);
                    intervalInput.input.value = newValue;
                    intervalInput.input.min = tempSettings.mode.isGrouped ? "1000" : "1";
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 同步模式",
                obj: {
                  for: "sync-mode",
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "send-mode",
                  id: "async-mode",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isAsync = e.target.checked;
                    const newValue = methods.getCurrentInterval(tempSettings);
                    intervalInput.input.value = newValue;
                    intervalInput.input.min = tempSettings.mode.isGrouped ? "1000" : "1";
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 异步模式",
                obj: {
                  for: "async-mode",
                },
              }),
            ],
          }),
          // 发送方式选择
          self.createNode({
            tagName: "div",
            obj: {
              style: "margin-bottom: 5%",
            },
            children: [
              self.createNode({
                tagName: "label",
                text: "发送方式：",
                obj: {
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "group-mode",
                  id: "single-send",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isGrouped = !e.target.checked;
                    const newValue = methods.getCurrentInterval(tempSettings);
                    intervalInput.input.value = newValue;
                    intervalInput.input.min = tempSettings.mode.isGrouped ? "1000" : "1";
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 单个发送",
                obj: {
                  for: "single-send",
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "group-mode",
                  id: "group-send",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isGrouped = e.target.checked;
                    const newValue = methods.getCurrentInterval(tempSettings);
                    intervalInput.input.value = newValue;
                    intervalInput.input.min = tempSettings.mode.isGrouped ? "1000" : "1";
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 分组发送",
                obj: {
                  for: "group-send",
                },
              }),
            ],
          }),
          // 时间间隔设置
          self.createNode({
            tagName: "div",
            obj: {
              style: "display: flex; align-items: center",
            },
            children: [
              self.createNode({
                tagName: "label",
                text: "时间间隔(ms)：",
                obj: {
                  style: "margin-right: 10px",
                },
              }),
              intervalInput.input,
            ],
          }),
          // 搜索功能启用开关
          self.createNode({
            tagName: "div",
            obj: {
              style: "margin-top: 5%",
            },
            children: [
              self.createNode({
                tagName: "label",
                text: "启用搜索功能：",
                obj: {
                  style: "margin-right: 5%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "checkbox",
                  id: "enable-search",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.enableSearch = e.target.checked;
                    self.updatePopup(e.target.checked, tempSettings);
                  },
                },
              }),
            ],
          }),
        ],
      });

      // 创建完成后进行初始化
      setTimeout(() => {
        // 获取所有需要初始化的单选按钮
        const singleCycleInput = settingsNode.querySelector("#single-cycle");
        const multiCycleInput = settingsNode.querySelector("#multi-cycle");
        const syncModeInput = settingsNode.querySelector("#sync-mode");
        const asyncModeInput = settingsNode.querySelector("#async-mode");
        const singleSendInput = settingsNode.querySelector("#single-send");
        const groupSendInput = settingsNode.querySelector("#group-send");
        const enableSearchInput = settingsNode.querySelector("#enable-search");

        // 根据设置初始化抢课方式
        if (tempSettings.mode.isCyclic) {
          multiCycleInput.checked = true;
        } else {
          singleCycleInput.checked = true;
        }

        // 根据设置初始化发送模式
        if (tempSettings.mode.isAsync) {
          asyncModeInput.checked = true;
        } else {
          syncModeInput.checked = true;
        }

        // 根据设置初始化发送方式
        if (tempSettings.mode.isGrouped) {
          groupSendInput.checked = true;
        } else {
          singleSendInput.checked = true;
        }

        // 根据设置初始化搜索功能开关
        if (tempSettings.mode.enableSearch) {
          enableSearchInput.checked = true;
        }
      }, 0);

      return {
        node: settingsNode,
        tempSettings: tempSettings,
      };
    };

    // 搜索设置
    self.showSearchSettings = (source = settings) => {
      // 创建临时设置对象和引用变量
      const tempSettings = JSON.parse(JSON.stringify(source));

      const groupSizeInput = self.createNumberInput({
        value: tempSettings.mode.groupSize,
        min: "1", max: String(Number.MAX_SAFE_INTEGER), step: "1",
        onSave: value => { tempSettings.mode.groupSize = core.groupSize(value); },
      });
      groupSizeInput.input.id = "seu-group-size";
      const pageSizeInput = self.createNumberInput({
        value: tempSettings.search.pageSize,
        min: "10",
        max: "100",
        step: "10",
        onSave: (value) => {
          tempSettings.search.pageSize = value;
        },
      });

      const pageDelayInput = self.createNumberInput({
        value: tempSettings.search.pageDelay,
        min: "1000",
        max: "60000",
        step: "100",
        onSave: (value) => {
          tempSettings.search.pageDelay = value;
        },
      });

      const settingsNode = self.createNode({
        tagName: "div",
        obj: { style: "margin: 10%" },
        children: [
          self.createNode({
            tagName: "div",
            obj: { style: "margin-bottom: 5%" },
            children: [
              self.createNode({ tagName: "label", text: "每组课程数：", obj: { for: "seu-group-size", style: "margin-right: 10%" } }),
              groupSizeInput.input,
            ],
          }),
          // 每页数量设置
          self.createNode({
            tagName: "div",
            obj: { style: "margin-bottom: 5%" },
            children: [
              self.createNode({
                tagName: "label",
                text: "每页数量：",
                obj: { style: "margin-right: 10%" },
              }),
              pageSizeInput.input,
            ],
          }),
          // 翻页延迟设置
          self.createNode({
            tagName: "div",
            obj: { style: "margin-bottom: 5%" },
            children: [
              self.createNode({
                tagName: "label",
                text: "翻页延迟：",
                obj: { style: "margin-right: 10%" },
              }),
              pageDelayInput.input,
            ],
          }),
        ],
      });

      return {
        node: settingsNode,
        tempSettings: tempSettings,
      };
    };

    // 生成课程详情信息
    self.showCourseDetails = (course) => {
      return self.createNode({
        tagName: "div",
        obj: {
          style: `margin:5%`,
        },
        children: [
          self.createNode({
            tagName: "table",
            obj: {
              width: "80%",
              border: "1",
              style: `
            background-color: rgba(0,0,0,0);
            color: black;
            margin: 0 auto;
          `,
            },
            children: [
              // 表头
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `
                height: 30px;
                background-color: #255e95;
                color: lightblue;
              `,
                },
                HTML: `
              <th style="text-align:center;width: 30%">属性</th>
              <th style="text-align:center;width: 70%">值</th>
            `,
              }),
              // 课程号和课程名
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `height: 30px`,
                },
                children: [
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: "课程信息",
                  }),
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: `${methods.displayCourse(course)} ${course.message || ""}`,
                  }),
                ],
              }),
              // 学院和教师
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `height: 30px`,
                },
                children: [
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: "开课单位/教师",
                  }),
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: `${course.department} ${course.teacherName}`,
                  }),
                ],
              }),
              // 授课地点
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `height: 30px`,
                },
                children: [
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: "授课地点",
                  }),
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: course.location || "待定",
                  }),
                ],
              }),
              // 课程性质和类别
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `height: 30px`,
                },
                children: [
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: "课程属性",
                  }),
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: `${course.courseNature} ${course.courseCategory}`,
                  }),
                ],
              }),
              // 选课人数
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `height: 30px`,
                },
                children: [
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: "选课人数",
                  }),
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: `${course.selectedCount}/${course.totalCapacity}`,
                  }),
                ],
              }),
            ],
          }),
        ],
      });
    };

    // 显示公告弹窗
    self.showAnnouncement = () => {
      // 显示弹窗时立即标记为已读
      settings.announcement.hasRead = true;
      methods.saveData();

      const announcementNode = self.createNode({
        tagName: "div",
        obj: {
          style: `
            margin: 5% 10%;
            padding: 20px;
            background-color: #fff3cd;
            border: 2px solid #ffc107;
            border-radius: 10px;
          `,
        },
        children: [
          self.createNode({
            tagName: "p",
            obj: {
              style: `
                color: #333;
                line-height: 1.8;
                text-indent: 2em;
                margin-bottom: 10px;
              `,
            },
            text: "请各位同学秉持诚信原则参与选课，严禁使用脚本、代码等任何手段(无论有意或无意)干扰、破坏选课秩序；学校将对选课数据进行后台异常监测，一经查实违规行为，将直接判定选课结果无效，并根据情节轻重依规给予相应纪律处分。",
          }),
          self.createNode({
            tagName: "p",
            obj: {
              style: `
                color: #333;
                line-height: 1.8;
                text-indent: 2em;
              `,
            },
            text: "在此提醒大家，自觉抵制各类非法课程资源交易。若发现网上存在非法售卖本校课程资源、诱导同学参与违规交易等情况，请第一时间向学院或教务处提供线索。让我们携手监督、共同行动，以实际行动维护公平、诚信、有序的选课氛围，筑牢校园学术诚信防线。",
          }),
        ],
      });

      // 关闭公告弹窗的函数（需要在使用前定义）
      const closeAnnouncement = () => {
        const mask = document.getElementById("seu-mask");
        if (mask) mask.style.display = "none";
        if (popupNode && popupNode.parentNode) {
          popupNode.parentNode.removeChild(popupNode);
        }
      };

      const popupNode = self.createNode({
        tagName: "div",
        obj: {
          class: "announcement-popup",
          style: `
            position: fixed;
            left: 25%;
            top: 20%;
            width: 50%;
            max-height: 60%;
            z-index: 2021;
            background-color: white;
            border-radius: 30px;
            overflow: auto;
            box-shadow: 0 4px 20px rgba(0,0,0,0.3);
          `,
        },
        children: [
          self.createNode({
            tagName: "h1",
            obj: {
              style: `
                margin: 20px 0;
                width: 100%;
                text-align: center;
                color: #d9534f;
              `,
            },
            text: "特别提醒（转）",
          }),
          announcementNode,
          self.createNode({
            tagName: "div",
            obj: {
              style: `
                position: relative;
                width: 80%;
                left: 10%;
                margin: 20px 0;
                display: flex;
                justify-content: space-between;
                align-items: center;
              `,
            },
            children: [
              self.createNode({
                tagName: "div",
                obj: {
                  style: "display: flex; align-items: center;",
                },
                children: [
                  self.createNode({
                    tagName: "input",
                    obj: {
                      type: "checkbox",
                      id: "dont-show-again",
                      checked: true,
                      style: "margin-right: 8px; cursor: pointer;",
                    },
                    ev: {
                      change: (e) => {
                        settings.announcement.hasRead = e.target.checked;
                        methods.saveData();
                      },
                    },
                  }),
                  self.createNode({
                    tagName: "label",
                    text: "不再弹出",
                    obj: {
                      for: "dont-show-again",
                      style: "cursor: pointer; user-select: none;",
                    },
                  }),
                ],
              }),
              self.createNode({
                tagName: "button",
                obj: {
                  class:
                    "el-button el-button--primary el-button--large is-round",
                },
                text: "我知道了",
                ev: {
                  click: closeAnnouncement,
                },
              }),
            ],
          }),
        ],
      });

      // 显示遮罩，并设置点击事件
      const mask = document.getElementById("seu-mask");
      if (mask) {
        mask.style.display = "block";
        // 为遮罩添加一次性点击事件监听器
        const maskClickHandler = (e) => {
          if (e.target === mask) {
            closeAnnouncement();
            mask.removeEventListener("click", maskClickHandler);
          }
        };
        mask.addEventListener("click", maskClickHandler);
      }

      app.appendChild(popupNode);
    };

  })(Components);

  // A normal click always adds an independent task. The arrow is the only
  // shortcut that appends directly to another task.
  const backupStyles = document.createElement('style');
  backupStyles.textContent = `
    #xsxkapp .add-course-button.seu-split {border-radius:20px 0 0 20px!important;padding-right:10px!important}
    #xsxkapp button.seu-alt-toggle {margin-left:0!important;border-radius:0 20px 20px 0!important;
      padding-left:7px!important;padding-right:9px!important;border-left-color:#ffffff80!important;vertical-align:baseline}
    #seu-alt-menu, #seu-alt-edit {font:14px/1.5 "Microsoft YaHei",system-ui,sans-serif;text-align:left;color:#1d3552}
    #seu-alt-menu {position:fixed;z-index:2300;width:min(286px,94vw);max-height:min(330px,47vh);overflow:auto;
      background:white;border:1px solid #d8e4f0;box-shadow:0 9px 32px #16375330;border-radius:12px;padding:6px;box-sizing:border-box}
    #seu-alt-menu strong {display:block;font-size:13px;padding:6px 10px}
    #seu-alt-menu strong,#seu-alt-menu button {overflow-wrap:anywhere}
    #seu-alt-menu button {display:block;width:100%;text-align:left;padding:9px 10px;border:0;border-radius:7px;
      font:inherit;background:white;color:#194e80;white-space:normal;cursor:pointer}
    #seu-alt-menu button:is(:hover,:focus-visible) {background:#ecf5ff}
    #seu-alt-menu small,#seu-alt-edit small {display:block;color:#586d82;font-size:12px;line-height:1.6}
    #seu-alt-menu small {padding:4px 10px}
    #seu-alt-edit {margin:18px 0 0;padding:14px;border:1px solid #d8e5f5;border-radius:12px;background:#f6f9fd}
    #seu-alt-edit h3 {font-size:15px;margin:0 0 6px;color:#1d426d}
    #seu-alt-edit .seu-order {display:flex;flex-wrap:wrap;gap:5px;align-items:center;padding:9px 0;border-bottom:1px solid #dce6f1}
    #seu-alt-edit .seu-caption {flex:1 1 146px;overflow-wrap:anywhere}
    #seu-alt-edit .seu-rank {display:inline-block;font-size:12px;color:#1666b1;background:#e0efff;padding:2px 5px;border-radius:5px;margin-right:6px}
    #seu-alt-edit .seu-tools {display:flex;gap:4px;align-items:center}
    #seu-alt-edit button, #seu-alt-edit select {appearance:auto;font:inherit;border:1px solid #ceddec;border-radius:6px;
      min-height:30px;margin:0;padding:3px 7px;background:white;color:#155185;cursor:pointer}
    #seu-alt-edit button:hover:enabled {border-color:#2683dd;background:#ecf5ff}
    #seu-alt-edit button:disabled {opacity:.4;cursor:default}
    #seu-alt-edit button.seu-remove {color:#ac382e}
    #seu-alt-edit select {margin-top:12px;width:100%;text-overflow:ellipsis}
    #seu-alt-edit .seu-hint {margin-top:9px}
    #seu-panel #seu-list-wrap td {overflow-wrap:anywhere}
    #seu-panel #seu-list-wrap td:last-child {white-space:nowrap}
    #seu-panel .seu-alt-status {font-size:12px;line-height:1.55;padding:8px 10px;color:#fff4cb;background:#12294780}
    #seu-panel .seu-alt-status span {color:#e0ebff}
    #seu-panel .seu-time-warning {color:#902b1d;background:#fff2eb;border-left:3px solid #c54b32;
      padding:8px 10px;font-size:12px;line-height:1.55;white-space:pre-line;overflow-wrap:anywhere}
    #seu-panel .seu-server-conflict {margin:3px 2px;padding:2px 4px;border-radius:4px;
      font-size:12px;line-height:1.5;color:#902b1d;background:#fff2eb;overflow-wrap:anywhere}
  `;
  app.append(backupStyles);

  // Different electives often have identical class numbers (even the same teacher).
  const shortClass = info => [
    core.electiveGroup(info) && [info.courseNo, info.courseName].filter(Boolean).join(' '),
    info.sequence && '[' + info.sequence + ']', info.projectName, info.teacherName,
  ].filter(Boolean).join(' ') || info.courseName;
  const busyEditing = () => isRunning || searching || shouldStop;
  const editable = task => plan.tasks.includes(task) && !busyEditing() &&
    enrollDict[task.current]?.courseBatch === batchId() && !core.pending(enrollDict[task.current].status);
  const backupNotice = '仅本次选课直接返回明确满员提示时递补。其他情况保留当前班。';
  function altNode(tag, text, name) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (name) el.className = name;
    return el;
  }
  function savePlan() {
    methods.saveData();
    Components.reloadList();
    Components.refreshAlternates();
    methods.updateUIState();
  }

  let openMenu;
  Components.closeAlternates = () => {
    if (!openMenu) return;
    openMenu.trigger.setAttribute('aria-expanded', 'false');
    openMenu.menu.remove();
    openMenu = null;
  };
  document.addEventListener('pointerdown', event => {
    if (openMenu && !openMenu.menu.contains(event.target) && event.target !== openMenu.trigger) Components.closeAlternates();
  }, true);
  document.addEventListener('keydown', event => {
    if (openMenu && event.key === 'Escape' && !document.getElementById('seu-lab-picker')) {
      openMenu.trigger.focus();
      Components.closeAlternates();
    }
  });
  window.addEventListener('resize', Components.closeAlternates);
  window.addEventListener('scroll', event => {
    if (openMenu && !openMenu.menu.contains(event.target)) Components.closeAlternates();
  }, true);

  function cardCourse(button) {
    const code = button.dataset.seuCourseCode;
    const type = grablessonsVue.teachingClassType;
    if (!availableTypes().includes(type) || !button.isConnected) return null;
    const info = core.findCourse(code, grablessonsVue.courseList, type, batchId());
    if (!info || info.classID !== button.dataset.seuClassId) return null;
    if (!info.projectName && type === 'TYKC') info.projectName = button.dataset.seuProject || '';
    return info;
  }
  function destinations(info) {
    return plan.tasks.filter(task => editable(task) && plan.canJoin(task.codes, info));
  }
  function showTargets(button, trigger) {
    const toggleOff = openMenu?.trigger === trigger;
    Components.closeAlternates();
    const info = cardCourse(button);
    if (toggleOff || !info || busyEditing() || plan.hasClass(info) || enrollDict[button.dataset.seuCourseCode]) return;
    const choices = destinations(info);
    if (!choices.length) return;
    const menu = altNode('div');
    menu.id = 'seu-alt-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', '选择备选班所属任务');
    menu.append(altNode('strong', '将 ' + shortClass(info) + ' 设为备选'));
    if (core.electiveGroup(info)) menu.append(altNode('small', '通选课 · B00' + core.electiveGroup(info) + ' 类，同组只选一门'));
    for (const task of choices) {
      const first = enrollDict[task.codes[0]];
      const option = altNode('button', shortClass(first) + (task.codes.length > 1 ? '  +' + (task.codes.length - 1) : ''));
      option.type = 'button';
      option.dataset.seuTarget = task.codes[0];
      option.addEventListener('click', event => {
        event.stopPropagation();
        Components.closeAlternates();
        const fresh = cardCourse(button);
        if (!fresh || core.keyOf(fresh) !== core.keyOf(info) || !editable(task) ||
            !plan.add(button.dataset.seuCourseCode, fresh, task)) {
          tip({ type: 'warning', message: '教学班信息已变化，请重新选择', duration: 2500 });
          return;
        }
        savePlan();
        offerLab(button.dataset.seuCourseCode);
        tip({ type: 'success', message: shortClass(fresh) + ' 已加入备选', duration: 1600 });
      });
      menu.append(option);
    }
    menu.append(altNode('small', backupNotice));
    app.append(menu);
    const rect = trigger.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 6)) + 'px';
    menu.style.top = Math.max(6, rect.bottom + 6 + menu.offsetHeight <= window.innerHeight ?
      rect.bottom + 6 : rect.top - menu.offsetHeight - 6) + 'px';
    trigger.setAttribute('aria-expanded', 'true');
    openMenu = { menu, trigger };
    menu.querySelector('button')?.focus({ preventScroll: true });
  }

  function updateArrow(button) {
    const current = button.nextElementSibling;
    let arrow = current?.classList.contains('seu-alt-toggle') ? current : null;
    const info = cardCourse(button);
    const show = !!info && !enrollDict[button.dataset.seuCourseCode] && !plan.hasClass(info) &&
      plan.tasks.some(t => plan.canJoin(t.codes, info) && !core.pending(enrollDict[t.current].status));
    button.classList.toggle('seu-split', show);
    if (!show) {
      if (arrow === openMenu?.trigger) Components.closeAlternates();
      arrow?.remove();
      return;
    }
    if (!arrow) {
      arrow = altNode('button', '▾', 'el-button el-button--primary el-button--mini is-round seu-alt-toggle');
      arrow.type = 'button';
      arrow.setAttribute('aria-expanded', 'false');
      arrow.addEventListener('click', event => { event.stopPropagation(); showTargets(button, arrow); });
      button.after(arrow);
    }
    arrow.title = '设为备选教学班';
    arrow.setAttribute('aria-label', '将 ' + shortClass(info) + ' 设为备选教学班');
    if (arrow.disabled !== busyEditing()) arrow.disabled = busyEditing();
  }
  Components.refreshAlternates = () => {
    Components.closeAlternates();
    for (const button of document.querySelectorAll('#xsxkapp .add-course-button')) updateArrow(button);
  };

  Components.openAlternates = key => {
    const task = plan.taskFor(key);
    if (!task) return;
    const current = enrollDict[key];
    const content = Components.showCourseDetails(current);
    const editor = altNode('section');
    editor.id = 'seu-alt-edit';
    content.append(editor);
    const codes = task.codes.slice();
    const detached = new Set();
    const labs = new Map();
    const canEdit = editable(task);
    const group = core.electiveGroup(current);
    function draw() {
      editor.replaceChildren(altNode('h3', '教学班优先级'), altNode('small', backupNotice));
      if (group) editor.append(altNode('small', '通选课 · B00' + group + ' 类，可手动添加同类课程。同组任一门选中后整组结束。'));
      const active = codes[0] !== task.codes[0] || !codes.includes(key) ? codes[0] : key;
      codes.forEach((code, index) => {
        const row = altNode('div', '', 'seu-order');
        row.dataset.seuCode = code;
        const caption = altNode('div', '', 'seu-caption');
        caption.append(altNode('span', index ? '备选' + index : '首选', 'seu-rank'),
          document.createTextNode(shortClass(enrollDict[code]) + (active === code && codes.length > 1 ? ' · 当前' : '')));
        row.append(caption);
        const course = enrollDict[code];
        if (course.hasTest) {
          const info = labs.get(course) || course.lab || { sequence: '01S01' };
          const text = ['实验班 ' + info.sequence, info.teacherName, labTime(info)].filter(Boolean).join(' · ');
          caption.append(altNode('small', text));
          if (canEdit) {
            const choose = altNode('button', '选择实验班', 'seu-edit-lab');
            choose.type = 'button';
            choose.onclick = async () => {
              choose.disabled = true;
              choose.textContent = '查询中…';
              const valid = () => choose.isConnected && editable(task) && course === enrollDict[code];
              const options = await queryPreference(course);
              if (!valid()) return;
              const selected = await pickLab(course, info, options, valid);
              if (selected) labs.set(course, selected);
              if (valid()) draw();
            };
            caption.append(choose);
          }
        }
        if (canEdit) {
          const controls = altNode('div', '', 'seu-tools');
          const control = (label, action, disabled, click) => {
            const btn = altNode('button', label, label === '移除' ? 'seu-remove' : '');
            btn.type = 'button';
            btn.title = action;
            btn.setAttribute('aria-label', action + ' ' + shortClass(enrollDict[code]));
            btn.disabled = disabled;
            btn.onclick = () => { click(); draw(); };
            controls.append(btn);
          };
          if (codes.length > 1) {
            control('↑', '上移', !index, () => codes.splice(index - 1, 0, codes.splice(index, 1)[0]));
            control('↓', '下移', index === codes.length - 1, () => codes.splice(index + 1, 0, codes.splice(index, 1)[0]));
            control('独立', '恢复为独立任务', false, () => { codes.splice(index, 1); detached.add(code); });
            control('移除', '从本地任务移除', false, () => { codes.splice(index, 1); });
          }
          row.append(controls);
        }
        editor.append(row);
      });
      if (!canEdit) {
        editor.append(altNode('small', '运行、暂停或结果待核实时保留当前班。', 'seu-hint'));
        return;
      }
      const choices = plan.tasks.filter(other => other !== task && other.codes.length === 1 && editable(other));
      const available = new Set([...choices.map(t => t.current), ...detached]
        .filter(code => !codes.includes(code) && (code === key || plan.compatible(current, enrollDict[code])) &&
          plan.canJoin(codes, enrollDict[code])));
      if (available.size) {
        const select = altNode('select');
        select.setAttribute('aria-label', '从独立任务转为备选');
        select.add(new Option('＋ 从独立任务转为备选', ''));
        for (const code of available) select.add(new Option(shortClass(enrollDict[code]), code));
        select.onchange = () => {
          if (!available.has(select.value)) return;
          codes.push(select.value);
          detached.delete(select.value);
          draw();
        };
        editor.append(select);
      }
      const guide = codes.length > 1 ? '独立会另建任务，移除仅删除本地记录。保存后按新顺序执行。' :
        '直接添加为独立任务。可通过「添加」右侧的 ▾ 手动加入本组。';
      editor.append(altNode('small', guide, 'seu-hint'));
    }
    draw();
    const mask = document.getElementById('seu-mask');
    mask.style.display = 'block';
    const save = () => {
      if (!canEdit) return;
      const removed = task.codes.filter(code => !codes.includes(code) && !detached.has(code));
      const removedItems = removed.map(code => enrollDict[code]).filter(Boolean);
      if (!editable(task) || !plan.edit(task, codes, [...detached])) {
        tip({ type: 'warning', message: '任务状态已变化，未修改备选顺序', duration: 2500 });
        return;
      }
      for (const item of removedItems) ledger.records.delete(core.keyOf(item));
      for (const [item, lab] of labs) {
        if (!Object.values(enrollDict).includes(item)) continue;
        item.lab = lab;
        labNotes.delete(item);
      }
      savePlan();
    };
    const popup = Components.createPopUp('详细信息', content, save, 43, 50);
    const confirm = popup.lastElementChild.lastElementChild;
    if (canEdit) {
      confirm.textContent = '保存';
      confirm.classList.add('el-button--primary');
      const cancel = altNode('button', '取消', 'el-button el-button--default el-button--large is-round');
      cancel.type = 'button';
      cancel.onclick = () => mask.click();
      popup.lastElementChild.firstElementChild.append(cancel);
    }
  };

  // Never read the hidden official dialog. Its checked radio can belong to a previous class.
  const labStyles = document.createElement('style');
  labStyles.textContent = `
    #seu-lab-picker {position:fixed;inset:0;z-index:4000;margin:auto;width:min(490px,94vw);height:fit-content;
      max-height:88vh;overflow:auto;box-sizing:border-box;padding:22px;border:0;border-radius:16px;background:white;
      box-shadow:0 16px 54px #12294742;color:#193553;text-align:left;font:14px/1.55 "Microsoft YaHei",system-ui,sans-serif}
    #seu-lab-picker::backdrop {background:#112b4a66}
    #seu-lab-picker h3 {font-size:19px;line-height:1.35;color:#153960;margin:0 0 6px}
    #seu-lab-picker p {margin:6px 0 14px;color:#536a81;overflow-wrap:anywhere}
    #seu-lab-picker button,#seu-lab-picker input {box-sizing:border-box;min-height:34px;padding:6px 11px;
      color:#155185;background:white;border:1px solid #c8d9ec;border-radius:8px;font:inherit;cursor:pointer}
    #seu-lab-picker input {width:100%;cursor:text;margin:8px 0}
    #seu-lab-picker button:hover:enabled {border-color:#2683dd;background:#edf6ff}
    #seu-lab-picker button:disabled {cursor:default;opacity:.65}
    #seu-lab-picker .seu-lab-choice {width:100%;margin:4px 0;padding:10px 13px;text-align:left;overflow-wrap:anywhere}
    #seu-lab-picker .seu-lab-choice[aria-pressed=true] {border-color:#3696f2;background:#eff7ff}
    #seu-lab-picker small {display:block;white-space:pre-line;color:#526b84;font-size:13px}
    #seu-lab-picker .seu-lab-error {color:#a04528}
    #seu-lab-picker footer {display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:14px}
    #seu-lab-picker .seu-lab-confirm {background:#1974c9;color:#fff}
    #seu-lab-picker .seu-lab-confirm:hover:enabled {background:#135a9c}
    #seu-panel .seu-lab-note {font-size:12px;color:#fff1b8;line-height:1.5}
  `;
  app.append(labStyles);
  const labNotes = new WeakMap();
  function labTime(info) {
    const { sessions } = timetableSessions([info]);
    return sessions.map(row => [row.label, '星期' + timetableDays[row.day - 1],
      periodRange(row.start, row.end) + '节', row.room].filter(Boolean).join(' ')).join('\n') || info.location || '';
  }
  const hasLabDetails = options => options.some(({info}) => info.teacherName && labTime(info));
  async function getLabs(course) {
    const result = await post('/elective/clazz/test/list', {
      clazzType: course.courseType, clazzId: course.classID,
    }, { batch: course.courseBatch });
    if (core.codeOf(result.code) !== '200') return [];
    return core.labOptions(result.data, course);
  }

  // Serialize only the chooser, so a batch add cannot stack dialogs or exchange choices.
  let pickerTail = Promise.resolve();
  let closeLabPicker;
  function pickLab(course, current, options, valid, signal, host = document) {
    const show = () => !valid() ? null : new Promise(resolve => {
      const dialog = altNode('dialog');
      dialog.id = 'seu-lab-picker';
      dialog.setAttribute('aria-labelledby', 'seu-lab-title');
      const title = altNode('h3', '选择实验班');
      title.id = 'seu-lab-title';
      dialog.append(title, altNode('strong', course.courseName + ' · 理论班 ' + course.sequence + ' · ' + course.teacherName),
        altNode('p', options.length ? '实验班随该理论班一起提交和递补。每个理论班只绑定一个实验班。' :
          '暂时无法获取名单。可先填写课序号，提交前将用官网实时名单核对。'));
      let selected = current?.sequence || '01S01';
      const actions = altNode('footer');
      const save = altNode('button', '确定', 'seu-lab-confirm');
      const error = altNode('small', '', 'seu-lab-error');
      function finish(info) {
        if (closeLabPicker !== abort) return;
        closeLabPicker = null;
        host.defaultView?.removeEventListener('pagehide', abort);
        signal?.removeEventListener('abort', abort);
        if (dialog.open) dialog.close?.();
        dialog.remove();
        resolve(info && valid() ? { ...info, chosen: true } : null);
      }
      const abort = () => finish(null);
      closeLabPicker = abort;
      host.defaultView?.addEventListener('pagehide', abort, { once:true });
      signal?.addEventListener('abort', abort, {once:true});
      dialog.oncancel = e => { e.preventDefault(); abort(); };
      const close = altNode('button', signal ? '跳过本次' : '取消');
      close.onclick = abort;
      if (signal) {
        const stop = altNode('button', '停止抢课');
        stop.onclick = () => methods.stopEnrolling();
        actions.append(stop);
      }
      const buttons = [];
      // Allow binding a full lab in advance. Submission still checks the active mode.
      const canBind = option => option && (!option.reason || option.capacityOnly && (!signal || settings.mode.isCyclic));
      function update() {
        for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.sequence === selected));
        const match = options.find(o => o.info.sequence === selected);
        save.disabled = options.length ? !canBind(match) : !core.validLab(selected);
        error.textContent = save.disabled ? '请指定可用的实验班课序号。' : '';
        save.textContent = save.disabled ? '确定' : '确定 · ' + selected;
      }
      for (const option of options) {
        const { info, reason, capacityOnly } = option;
        const btn = altNode('button', info.sequence + '　' + (info.teacherName || '教师待定'), 'seu-lab-choice');
        btn.dataset.sequence = info.sequence;
        btn.append(altNode('small', labTime(info) || '时间地点待定'));
        if (reason) btn.append(altNode('small', capacityOnly ? '容量不足 · 循环模式下随理论班尝试' : reason, 'seu-lab-error'));
        btn.disabled = !canBind(option);
        btn.onclick = () => { selected = info.sequence; update(); };
        buttons.push(btn);
        dialog.append(btn);
      }
      if (!options.length) {
        const input = altNode('input');
        input.setAttribute('aria-label', '实验班课序号');
        input.maxLength = 32;
        input.value = selected;
        input.oninput = () => { selected = input.value.trim().toUpperCase(); update(); };
        dialog.append(input);
      }
      save.onclick = () => {
        const match = options.find(o => o.info.sequence === selected && canBind(o));
        if (match) finish(match.info);
        else if (!options.length && core.validLab(selected)) finish({sequence:selected});
      };
      update();
      actions.append(close, save);
      dialog.append(error, actions);
      if (host !== document) dialog.append(labStyles.cloneNode(true));
      host.body.append(dialog);
      if (dialog.showModal) {
        try { dialog.showModal(); } catch { abort(); return; }
      } else dialog.setAttribute('open', '');
      (dialog.querySelector('input') || dialog.querySelector('[aria-pressed=true]:enabled') || close).focus();
    });
    const result = pickerTail.then(show);
    pickerTail = result.catch(() => null);
    return pickerTail;
  }

  const labLookups = new WeakMap();
  function queryPreference(course) {
    if (String(grablessonsVue.lcParam.currentBatch.canSelect) === '0') return Promise.resolve([]);
    const pending = labLookups.get(course);
    if (pending) return pending;
    const request = getLabs(course).catch(() => []).finally(() => labLookups.delete(course));
    labLookups.set(course, request);
    return request;
  }
  function offerLab(code, preview, refresh) {
    const course = enrollDict[code];
    if (!course?.hasTest) return;
    const current = course.lab;
    const host = preview?.document || document;
    const generation = runController;
    const valid = () => generation === runController && (!preview || (!preview.closed && preview.document === host && host.body)) &&
      enrollDict[code] === course && course.lab === current &&
      editable(plan.taskFor(code)) && document.getElementById('seu-mask')?.style.display !== 'block';
    queryPreference(course).then(async options => {
      if (!valid()) return;
      if (!hasLabDetails(options)) {
        labNotes.set(course, '提交前核对实验班，可在「更多」修改');
        Components.reloadList();
        return;
      }
      const info = await pickLab(course, current, options, valid, null, host);
      if (!valid()) return;
      if (info) {
        course.lab = info;
        labNotes.delete(course);
        savePlan();
        refresh?.();
      }
    });
  }
  async function prepareLab(course, cyclic, valid, defer) {
    const options = await getLabs(course);
    if (!valid()) return;
    const match = options.find(o => o.info.sequence === core.labSequence(course));
    // If the list first became available at opening, offer the choice once.
    // A single usable default needs no further interaction during submission.
    const retryFull = cyclic && match?.capacityOnly;
    if (!course.lab?.chosen && !retryFull && hasLabDetails(options) && options.some(o => !o.reason || cyclic && o.capacityOnly) &&
        (options.length > 1 || !match || match.reason)) {
      defer(options);
      return;
    }
    if (!options.length) throw new Error('实验班名单暂不可用或编号重复，请稍后重试');
    if (!match) throw new Error('未找到实验班 ' + core.labSequence(course) + '，请在「更多」修改');
    if (match.reason && !retryFull) throw new Error('实验班 ' + match.info.sequence + ' · ' + match.reason);
    course.lab = { ...match.info, chosen: true };
    labNotes.delete(course);
    return match;
  }

  // Embedded inside the userscript, after the retained v3 UI definitions.
  let searching = false;
  let lastSavedPlan;
  let runController = null;
  let runPromise = null;
  let attachedSocket = null;
  let socketBatch = '';
  const controllers = new Set();
  let checkTimer;
  let checkGeneration = 0;
  const recheckDelays = [2000, 5000, 10000];
  function cancelRechecks() {
    clearTimeout(checkTimer);
    checkGeneration++;
  }
  // One selected-list read covers all uncertain tasks. A missing entry is never
  // evidence of failure. This path never submits a class or changes priority.
  function scheduleRecheck(batch, step = 0) {
    if (step >= recheckDelays.length || batchId() !== batch || shouldStop) return;
    const unknown = () => plan.active(batch).filter(code => enrollDict[code].status === 'unknown');
    if (!unknown().length) return;
    clearTimeout(checkTimer);
    const generation = ++checkGeneration;
    checkTimer = setTimeout(async () => {
      if (generation !== checkGeneration || batch !== batchId() || !unknown().length) return;
      const tasks = unknown().map(code => plan.taskFor(code));
      try {
        const selected = await selectedClasses(batch);
        if (generation !== checkGeneration || batch !== batchId()) return;
        for (const task of tasks) {
          if (!plan.tasks.includes(task) || enrollDict[task.current]?.status !== 'unknown') continue;
          finishIfSelected(task, selected);
        }
      } catch (error) {
        if (generation !== checkGeneration || error.definitive) return;
      }
      if (generation === checkGeneration) scheduleRecheck(batch, step + 1);
    }, recheckDelays[step]);
  }
  function removeTask(task) {
    for (const code of task.codes) ledger.records.delete(core.keyOf(enrollDict[code]));
    const keep = code => !task.codes.includes(code);
    settings.savedCourseCodes = core.parseCodes(settings.savedCourseCodes).filter(keep).join(' ');
    const input = document.getElementById('seu-input-box');
    if (input && core.parseCodes(input.value).some(code => !keep(code))) {
      input.value = core.parseCodes(input.value).filter(keep).join(' ');
    }
    plan.remove(task);
  }
  function finishIfSelected(task, selected) {
    const course = plan.selectedCourse(task, selected);
    if (!course) return;
    removeTask(task);
    tip({ type: 'success', message: `${methods.displayCourse(course)} 已在官网已选列表中，已跳过`, duration: 3000 });
    methods.saveData();
    Components.reloadList();
    Components.refreshAlternates();
    methods.updateUIState();
  }
  const labels = { ready: '', submitting: '提交中', queued: '排队中', paused: '已暂停', unknown: '待核实', failed: '失败', cancelled: '已取消' };
  // Display only. The last conflict stays readable while the same class retries.
  const serverConflicts = new WeakMap();
  const ledger = new core.Ledger(record => {
    const entry = Object.entries(enrollDict).find(([, course]) => course === record.course);
    if (!entry) return;
    const [key, course] = entry;
    const task = plan.taskFor(key);
    if (!task || task.current !== key) return;
    course.status = record.state;
    course.message = record.message;
    if (record.state === 'failed' && typeof record.message === 'string' &&
        /冲突|撞课|(?:时间|时段|课程|上课).*(?:重叠|相撞)/.test(record.message)) {
      serverConflicts.set(course, record.message);
    } else if (['success', 'failed', 'cancelled'].includes(record.state)) {
      serverConflicts.delete(course);
    }
    if (record.state === 'paused') course.pausedAt = Date.now();
    else delete course.pausedAt;
    if (record.state === 'success') {
      removeTask(task);
      Components.refreshAlternates();
      tip({ type: 'success', message: `${methods.displayCourse(record.verifiedCourse || course)} 已确认选课成功`, duration: 3000 });
    } else if (record.state === 'unknown') {
      scheduleRecheck(course.courseBatch);
    } else if (record.state === 'failed' && !serverConflicts.has(course) && (!record.confirmedFull || task.codes.length === 1)) {
      tip({ type: 'warning', message: `${course.courseName}：${record.message}`, duration: 4000 });
    }
    if (record.state === 'failed' && !isRunning) Components.refreshAlternates();
    methods.saveData();
    Components.reloadList();
    methods.updateUIState();
  });

  function batchId() { return core.codeOf(grablessonsVue.lcParam?.currentBatch?.code); }
  function availableTypes() {
    const allowed = ['TJKC', 'FANKC', 'FAWKC', 'TYKC', 'XGKC'];
    const shown = (grablessonsVue.menuData?.menuList || []).map(item => item.teachingClassType);
    return allowed.filter(type => shown.includes(type));
  }
  function attachSocket() {
    const socket = grablessonsVue.sock;
    if (socket === attachedSocket) return;
    if (attachedSocket) attachedSocket.removeEventListener('message', onSocketMessage);
    attachedSocket = socket;
    socketBatch = batchId();
    socket?.addEventListener('message', onSocketMessage);
  }
  function onSocketMessage(event) {
    if (event.currentTarget !== grablessonsVue.sock || socketBatch !== batchId()) return;
    try { ledger.receive(JSON.parse(event.data), socketBatch); } catch { /* Ignore heartbeat/non-JSON frames. */ }
  }
  function clamp(value, min, max, fallback) {
    return Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Math.trunc(Number(value)))) : fallback;
  }
  function definitiveError(message, controller = runController) {
    controller?.abort();
    return Object.assign(new Error(message), { definitive: true });
  }
  function normalizeSettings() {
    for (const mode of ['sync', 'async']) {
      for (const kind of ['single', 'group']) settings.interval[mode][kind] = core.intervalMs(settings.interval[mode][kind], kind === 'group');
    }
    settings.mode.groupSize = core.groupSize(settings.mode.groupSize);
    settings.search.pageSize = clamp(settings.search.pageSize, 10, 100, 20);
    settings.search.pageDelay = clamp(settings.search.pageDelay, 1000, 60000, 1000);
  }
  async function post(path, data, { json = false, batch = batchId() } = {}) {
    const owner = isRunning ? runController : null;
    const base = new URL(window.axios.defaults.baseURL, location.href);
    if (base.origin !== location.origin || base.pathname.replace(/\/$/, '') !== '/xsxk') throw definitiveError('官网接口地址变化，已停止提交');
    const authKey = window.axiosKey || 'Authorization';
    const auth = window.axios.defaults.headers[authKey] || window.axios.defaults.headers.common?.[authKey];
    if (!auth) throw definitiveError('请先在官网登录');
    const controller = new AbortController();
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${base.origin}/xsxk${path}`, {
        method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { [authKey]: auth, batchId: batch, 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded' },
        body: json ? JSON.stringify(data) : new URLSearchParams(data).toString(),
      });
      if (!response.ok) {
        if ([401, 402, 403, 429].includes(response.status)) throw definitiveError(`官网拒绝请求（HTTP ${response.status}），已停止，请检查登录状态`, owner);
        throw new Error(`官网请求返回 HTTP ${response.status}，请检查登录和网络`);
      }
      let body;
      try { body = await response.json(); } catch (error) {
        if (controller.signal.aborted) throw error;
        owner?.abort();
        throw new Error('官网返回了非 JSON 内容，请检查 VPN 或重新登录');
      }
      if (['401', '402', '403', '429'].includes(core.codeOf(body?.code))) {
        throw definitiveError('登录失效或请求受限，已停止，请回官网检查', owner);
      }
      if (!body || body.code == null) {
        owner?.abort();
        throw new Error('官网响应结构变化，已停止');
      }
      if (path === '/elective/clazz/test/list' && (controller.signal.aborted || response.redirected ||
          (response.url && response.url !== base.origin + '/xsxk' + path) || batch !== batchId())) {
        throw new Error('实验班名单来源变化，请重新查询');
      }
      if (path === '/elective/clazz/add' && !shouldStop && !runController?.signal.aborted && !controller.signal.aborted &&
          !response.redirected && (!response.url || response.url === base.origin + '/xsxk' + path) &&
          batch === batchId()) {
        return core.addReply(body, response.status, batch, data.clazzId, data.testClazzId);
      }
      return body;
    } finally {
      clearTimeout(timer);
      controllers.delete(controller);
    }
  }
  function checkBatch(batch) {
    if (!batch || batchId() !== batch) throw definitiveError('选课轮次已变化，请刷新官网并核对课程');
    const current = grablessonsVue.lcParam.currentBatch;
    if (String(current.typeCode) === '01') throw definitiveError('当前为志愿轮次，请使用官网填写志愿');
  }
  function checkSubmission(batch) {
    checkBatch(batch);
    attachSocket();
    if (attachedSocket?.readyState !== 1 || socketBatch !== batch) throw definitiveError('官网结果推送连接未就绪，请等待连接恢复或刷新官网');
  }
  async function selectedClasses(batch) {
    checkBatch(batch);
    const result = await post('/elective/select', {}, { batch });
    checkBatch(batch);
    if (core.codeOf(result.code) !== '200' || !Array.isArray(result.data)) throw new Error('无法核对已选课程，请在官网检查');
    return core.selectedIds(result.data);
  }

  async function reconcile(batch, signal) {
    const selected = await selectedClasses(batch);
    if (signal.aborted) return;
    for (const task of [...plan.tasks]) {
      if (enrollDict[task.current].courseBatch === batch) finishIfSelected(task, selected);
    }
  }

  async function confirmAction(message) {
    try {
      await grablessonsVue.$confirm(message, '提醒', { type: 'warning', closeOnClickModal: false });
      return true;
    } catch { return false; }
  }

  let methods = {
    async init() {
      let raw;
      try { raw = JSON.parse(localStorage.getItem('july') || 'null'); }
      catch { tip({ type: 'warning', message: '旧配置无法读取，使用默认设置', duration: 3000 }); }
      if (raw?.settings && typeof raw.settings === 'object') {
        const merge = (target, source) => {
          for (const key of Object.keys(target)) {
            if (source?.[key] === undefined) continue;
            if (target[key] && typeof target[key] === 'object') merge(target[key], source[key]);
            else if (typeof target[key] === typeof source[key]) target[key] = source[key];
          }
        };
        merge(settings, raw.settings);
      }
      normalizeSettings();
      const restoreCodes = [];
      plan.restore(raw);
      for (const [code, course] of Object.entries(enrollDict)) {
        if (core.pending(course.status)) ledger.restore(course);
        if (course.courseBatch === batchId()) restoreCodes.push(code);
      }
      attachSocket();
      const watch = setInterval(attachSocket, 500);
      window.addEventListener('pagehide', () => {
        clearInterval(watch);
        cancelRechecks();
        runController?.abort();
        for (const controller of controllers) controller.abort();
        attachedSocket?.removeEventListener('message', onSocketMessage);
      }, { once: true });
      Components.reloadList();
      Components.refreshAlternates();
      scheduleRecheck(batchId());
      methods.updateUIState();
      const input = document.getElementById('seu-input-box');
      input.value = core.parseCodes([settings.savedCourseCodes || '', ...restoreCodes].join(' ')).join(' ');
      // Restored course credentials always come from the current session.
      if (input.value) await methods.resolveCodes(input.value, true);
      methods.saveData();
      if (!settings.announcement.hasRead) Components.showAnnouncement();
    },
    saveData() {
      normalizeSettings();
      try {
        const payload = JSON.stringify(plan.save(settings));
        localStorage.setItem('july', payload);
        lastSavedPlan = payload;
      }
      catch { tip({ type: 'warning', message: '本地设置未能保存，请勿在结果未明时刷新重试', duration: 3000 }); }
    },
    openTimetable() {
      const preview = window.open('', '_blank');
      if (!preview) {
        tip({ type: 'warning', message: '课表窗口被拦截，请允许本站打开弹窗后重试', duration: 4000 });
        return;
      }
      preview.opener = null;
      const batch = batchId();
      const current = grablessonsVue.lcParam?.currentBatch;
      const term = current?.schoolTermName || current?.termName || current?.name;
      renderTimetable(preview.document, timetablePlan(preview, batch), term);
    },
    togglePanel() {
      const panel = document.getElementById('seu-panel');
      const open = panel.style.display === 'none';
      panel.style.display = open ? 'grid' : 'none';
      document.getElementById('seu-helper-toggle')?.setAttribute('aria-expanded', String(open));
    },
    drag(e, node) {
      if (e.button !== 0) return;
      let moved = false;
      const x = e.pageX - node.offsetLeft, y = e.pageY - node.offsetTop;
      document.onmousemove = event => { node.style.left = `${event.pageX - x}px`; node.style.top = `${event.pageY - y}px`; moved = true; };
      document.onmouseup = () => {
        document.onmousemove = document.onmouseup = null;
        if (!moved) methods.togglePanel();
      };
    },
    updateUIState() {
      const busy = isRunning || searching || shouldStop;
      if (busy) Components.closeAlternates();
      for (const node of document.querySelectorAll('#seu-input-box, #seu-enroll-button, button.delete-button, button.add-course-button, button.seu-alt-toggle')) {
        node.disabled = busy;
        node.style.opacity = busy ? '0.5' : '1';
        node.style.cursor = busy ? 'not-allowed' : 'pointer';
      }
      const stop = document.getElementById('seu-settings-stop-button');
      if (stop) {
        stop.disabled = searching;
        stop.className = `el-button el-button--${isRunning ? 'danger' : 'info'} el-button--small is-round`;
        stop.textContent = shouldStop ? '正在停止' : isRunning ? '停止抢课' : '扩展设置';
      }
    },
    async enter(event) {
      if (event.key !== 'Enter' || isRunning || searching) return;
      event.preventDefault();
      await methods.resolveCodes(document.getElementById('seu-input-box').value);
    },
    async resolveCodes(value, restoring = false) {
      searching = true;
      const previous = new Set(Object.values(enrollDict));
      methods.updateUIState();
      let remaining = core.parseCodes(value);
      // A late success can settle a saved group during an asynchronous search.
      // Its now-removed alternatives must never be recovered as new tasks.
      const restored = new Map(remaining.filter(c => enrollDict[c]).map(c => [c, enrollDict[c]]));
      const relevant = code => !restored.has(code) || restored.get(code) === enrollDict[code];
      try {
        remaining = methods.addEnrollDict(remaining.join(' '), null, null, !restoring);
        if (remaining.length && settings.mode.enableSearch) {
          for (const type of availableTypes()) {
            let page = 1;
            const seen = new Set();
            for (let pages = 0; remaining.length && pages < 500; pages++) {
              await core.delay(settings.search.pageDelay);
              const { courseList, total } = await methods.searchCourse(type, page, settings.search.pageSize);
              if (!courseList.length) break;
              const signature = JSON.stringify(courseList.map(c => [c.KCH, c.JXBID, c.tcList?.map(t => t.JXBID)]));
              if (seen.has(signature)) throw new Error('查询重复返回同一页，已停止翻页，请在官网查找剩余课程');
              seen.add(signature);
              remaining = methods.addEnrollDict(remaining.filter(relevant).join(' '), type, courseList, false);
              if ((page - 1) * settings.search.pageSize + courseList.length >= total) break;
              // The official client caches up to three pages per response.
              page += Math.max(1, Math.ceil(courseList.length / settings.search.pageSize));
            }
            if (!remaining.length) break;
          }
        }
      } catch (error) { tip({ type: 'warning', message: error.message, duration: 4000 }); }
      finally {
        remaining = remaining.filter(relevant);
        document.getElementById('seu-input-box').value = remaining.join(' ');
        settings.savedCourseCodes = remaining.join(' ');
        searching = false;
        methods.saveData();
        Components.reloadList();
        methods.updateUIState();
        if (!restoring) for (const [code, course] of Object.entries(enrollDict)) {
          if (!previous.has(course)) offerLab(code);
        }
      }
    },
    addEnrollDict(value, type = null, rows = null, showTip = true) {
      type ||= grablessonsVue.teachingClassType;
      rows ||= grablessonsVue.courseList;
      const remaining = [];
      for (const code of core.parseCodes(value)) {
        const old = enrollDict[code];
        if (old && old.courseBatch === batchId()) {
          if (old.secretVal) continue;
          if (old.courseType && old.courseType !== type) { remaining.push(code); continue; }
        }
        const found = availableTypes().includes(type) ? core.findCourse(code, rows, type, batchId()) : null;
        if (!found) { remaining.push(code); continue; }
        if (old && old.courseBatch === batchId() && core.keyOf(old) !== core.keyOf(found)) {
          remaining.push(code);
          tip({ type: 'warning', message: `${code} 的教学班编号已变更，请先核对原课程`, duration: 4000 });
          continue;
        }
        if (old && core.keyOf(old) === core.keyOf(found)) {
          const pending = core.pending(old.status);
          Object.assign(old, found, {
            lab: found.hasTest ? old.lab || found.lab : undefined,
            status: pending ? old.status : found.status, message: pending ? old.message : '',
            projectName: found.projectName || old.projectName || '',
          });
        } else if (!plan.add(code, found)) {
          if (showTip) tip({ type: 'warning', message: '该教学班已在列表中或其他批次有同码记录', duration: 2500 });
          continue;
        }
        if (showTip) tip({ type: 'success', message: `${found.courseName} 已添加到本地待选列表`, duration: 1500 });
      }
      methods.saveData();
      Components.reloadList();
      Components.refreshAlternates();
      methods.updateUIState();
      return remaining;
    },
    addSingleCourse(button) {
      if (busyEditing()) return;
      const info = cardCourse(button);
      const code = button.dataset.seuCourseCode;
      if (!info) {
        tip({ type: 'warning', message: '教学班信息已变化，请刷新课程列表', duration: 2000 });
        return;
      }
      if (enrollDict[code] || plan.hasClass(info)) {
        if (enrollDict[code] && !enrollDict[code].secretVal) methods.addEnrollDict(code);
        else tip({ type: 'info', message: '该教学班已是独立任务或备选班', duration: 1600 });
        return;
      }
      if (plan.add(code, info)) {
        savePlan();
        offerLab(code);
        tip({ type: 'success', message: `${info.courseName} 已添加到本地待选列表`, duration: 1500 });
      }
    },
    getCurrentInterval(value) {
      return core.intervalMs(value.interval[value.mode.isAsync ? 'async' : 'sync'][value.mode.isGrouped ? 'group' : 'single'], value.mode.isGrouped);
    },
    async enroll() {
      if (runPromise || searching) return;
      closeLabPicker?.();
      cancelRechecks();
      isRunning = true;
      shouldStop = false;
      runController = new AbortController();
      const signal = runController.signal;
      const originalBatch = batchId();
      const getCourses = () => plan.active(originalBatch).map(code => enrollDict[code]);
      methods.updateUIState();
      runPromise = (async () => {
        checkBatch(originalBatch);
        if (!getCourses().length) throw new Error('请先添加当前轮次的课程');
        // Give late pushes a brief chance to settle before checking the official list.
        const lastPause = Math.max(0, ...getCourses().filter(c => c.status === 'paused').map(c => Number(c.pausedAt) || 0));
        const grace = Math.min(1000, lastPause + 1000 - Date.now());
        if (grace > 0) await core.delay(grace, signal);
        if (signal.aborted || !getCourses().length) return;
        await reconcile(originalBatch, signal);
        if (signal.aborted) return;

        // A manual pause can resume after reconciliation. An ambiguous outcome
        // is only rechecked, never silently resubmitted.
        scheduleRecheck(originalBatch);
        const retries = new Set();
        for (const course of getCourses()) {
          if (course.status === 'cancelled') course.status = 'ready';
          if (course.status === 'paused') retries.add(course);
        }
        const mode = { ...settings.mode };
        const interval = methods.getCurrentInterval(settings);
        // In non-cyclic mode only tasks with a confirmed advance get another pass.
        let followups;
        const choosing = new Map(), resumed = new Set();
        function deferLab(course, retry, options, valid) {
          // A human decision may take minutes. Free the slot and re-query on resume.
          const choice = pickLab(course, course.lab, options, valid, signal).then(info => {
            if (!valid()) return;
            if (info) {
              course.lab = info;
              if (retry) retries.add(course);
              resumed.add(course);
              labNotes.delete(course);
            } else {
              if (!core.pending(course.status)) course.status = 'cancelled';
              labNotes.set(course, '已跳过本次实验班选择');
            }
            methods.saveData();
            Components.reloadList();
          }).finally(() => choosing.delete(course));
          choosing.set(course, choice);
        }
        const send = async (course, retry) => {
            if (signal.aborted) return;
            resumed.delete(course);
            checkBatch(originalBatch);
            const code = plan.active(originalBatch).find(key => enrollDict[key] === course);
            const task = plan.taskFor(code);
            if (!task || task.current !== code) return;
            // On reload the menu can arrive after init(). Only recover missing credentials.
            if (!course.secretVal && course.courseType === grablessonsVue.teachingClassType && availableTypes().includes(course.courseType)) {
              const found = core.findCourse(code, grablessonsVue.courseList, course.courseType, originalBatch);
              if (found && core.keyOf(found) === core.keyOf(course)) {
                course.secretVal = found.secretVal;
                course.hasTest = found.hasTest;
              }
            }
            if (!course.secretVal || (String(grablessonsVue.sysParam.needBook) === '1' && String(grablessonsVue.lcParam.currentBatch.canSelectBook) === '1')) {
              if (!core.pending(course.status)) course.status = 'cancelled';
              course.message = !course.secretVal ? '请重新搜索本课程，获取当前会话信息' : '本课程需填写教材选项，请使用官网选择';
              tip({ type: 'warning', message: `${course.courseName}：${course.message}`, duration: 4000 });
              return;
            }
            let lab;
            if (course.hasTest) {
              const valid = () => !signal.aborted && originalBatch === batchId() && plan.taskFor(code) === task &&
                task.current === code && enrollDict[code] === course;
              try {
                lab = await prepareLab(course, mode.isCyclic, valid, options => deferLab(course, retry, options, valid));
              } catch (error) {
                if (error.definitive) throw error;
                if (valid()) {
                  if (!core.pending(course.status)) course.status = 'cancelled';
                  const note = error.message?.includes('实验班') ? error.message : '实验班查询失败，请稍后重试';
                  labNotes.set(course, note);
                  Components.reloadList();
                  tip({ type: 'warning', message: course.courseName + ' · ' + note, duration: 4000 });
                }
                return;
              }
              if (!valid() || !lab) return;
            }
            checkSubmission(originalBatch);
            await core.attempt({ course, lab, cyclic: mode.isCyclic, ledger, signal, retry,
              submit: data => {
                if (data.isConfirm) checkSubmission(originalBatch);
                return post('/elective/clazz/add', data, { batch: originalBatch });
              },
              confirm: message => confirmAction(`${message}，确认选择这门课程吗？`),
              verify: async () => {
                const ids = await selectedClasses(originalBatch);
                return !signal.aborted && plan.tasks.includes(task) && plan.selectedCourse(task, ids);
              },
            });
            if (signal.aborted || batchId() !== originalBatch || !plan.tasks.includes(task)) return;
            const result = ledger.records.get(core.keyOf(course));
            if (plan.advance(task, result, mode.isCyclic)) {
              const next = enrollDict[task.current];
              if (!mode.isCyclic) followups.add(next);
              methods.saveData();
              Components.reloadList();
              methods.updateUIState();
              const pairName = item => shortClass(item) + (item.hasTest ? ' + 实验 ' + core.labSequence(item) : '');
              tip({ type: 'info', message: `${pairName(course)} 满员，下一次尝试 ${pairName(next)}`, duration: 2500 });
            } else if (result?.confirmedFull && task.codes.length > 1 && !mode.isCyclic) {
              tip({ type: 'info', message: '当前班满员，本组已尝试完毕', duration: 2500 });
            }
        };
        let pass;
        do {
          followups = new Set();
          await core.run({
            signal, mode, interval, send, retries,
            getCourses: () => getCourses().filter(course => !choosing.has(course) &&
              (mode.isCyclic || !pass || pass.has(course))),
          });
          if (!signal.aborted && choosing.size && !resumed.size && !followups.size) {
            await Promise.race(choosing.values());
          }
          pass = new Set([...followups, ...resumed]);
          resumed.clear();
        } while (!signal.aborted && (pass.size || choosing.size));
      })();
      try { await runPromise; }
      catch (error) {
        if (signal.reason !== core.manualStop) tip({ type: 'warning', message: error.message || '运行中断，请检查官网', duration: 4000 });
      }
      finally {
        runController.abort();
        isRunning = false; shouldStop = false; runPromise = null;
        Components.refreshAlternates();
        methods.saveData(); Components.reloadList(); methods.updateUIState();
      }
    },
    async stopEnrolling() {
      shouldStop = true;
      cancelRechecks();
      runController?.abort(core.manualStop);
      for (const controller of controllers) controller.abort();
      methods.updateUIState();
      // Stopping cannot undo a request already accepted by the server.
      if (runPromise) await runPromise.catch(() => {});
    },
    async searchCourse(type, pageNumber, pageSize) {
      const result = await post('/elective/clazz/list', {
        teachingClassType: type, pageNumber, pageSize, orderBy: '', campus: grablessonsVue.currentCampus.code,
      }, { json: true });
      if (core.codeOf(result.code) !== '200' || !Array.isArray(result.data?.rows) || !Number.isFinite(Number(result.data.total))) throw new Error(result.msg || '课程查询响应结构变化');
      return { courseList: result.data.rows, total: Number(result.data.total) };
    },
    displayCourse(course, key) {
      const count = key ? (plan.taskFor(key)?.codes.length || 1) - 1 : 0;
      const full = course.status === 'failed' && ledger.records.get(core.keyOf(course))?.confirmedFull;
      const status = full ? ' [满员]' : labels[course.status] ? ` [${labels[course.status]}]` : '';
      const distinguish = !key || count || course.courseType === 'TYKC' || Object.values(enrollDict).some(other =>
        other !== course && other.courseBatch === course.courseBatch && other.courseNo === course.courseNo);
      const sequence = distinguish && course.sequence ? ` [${course.sequence}]` : '';
      const project = course.projectName ? ` ${course.projectName}` : '';
      const number = core.electiveGroup(course) && (count || !key) ? ` ${course.courseNo}` : '';
      const lab = course.hasTest && key ? ' · 实验 ' + core.labSequence(course) : '';
      return `${course.courseName}${number}${status}${sequence}${project}${lab}${count ? ' +' + count : ''}`;
    },
  };

  // Keep original page handlers intact. Add one helper button per teaching-class card.
  Components.addEnrollButton = () => {
    let scheduled = false;
    const scan = () => {
      scheduled = false;
      const retained = new Set();
      const supported = availableTypes().includes(grablessonsVue.teachingClassType);
      const isSports = grablessonsVue.teachingClassType === 'TYKC';
      // 体育课将项目名放在班号后的同一对方括号内，如 [101 -网球课 ]。
      const optionalProject = isSports ? String.raw`(?:-[^\[\]]+)?` : '';
      const host = document.getElementById('xsxkapp');
      for (const select of host.querySelectorAll('button.el-button')) {
        if (!supported || select.classList.contains('add-course-button') || select.textContent.trim() !== '选择') continue;
        if (select.disabled || select.hidden || select.classList.contains('is-disabled') || select.getAttribute('aria-disabled') === 'true') continue;
        const style = getComputedStyle(select);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const parent = select.parentElement;
        if (!parent) continue;
        const card = select.closest('.el-card__body') || select.closest('tr');
        if (!card) continue;
        const container = select.closest('.el-collapse-item') || select.closest('td.el-table__expanded-cell')?.parentElement?.previousElementSibling || card;
        const title = container.textContent || '';
        const heading = isSports ? card.querySelector('.one-row') : null;
        const text = (heading || card).textContent || '';
        const matches = [];
        for (const course of grablessonsVue.courseList || []) {
          if (!title.includes(course.KCH)) continue;
          for (const teacher of course.tcList || [course]) {
            const sequence = String(teacher.KXH || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (sequence && new RegExp(`\\[\\s*${sequence}\\s*${optionalProject}\\]`).test(text)) {
              matches.push({ code: `${course.KCH}${teacher.KXH}`, id: core.codeOf(teacher.JXBID) });
            }
          }
        }
        if (matches.length !== 1) continue;
        let button = parent.querySelector('.add-course-button');
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          button.className = 'el-button el-button--primary el-button--mini is-round add-course-button';
          button.textContent = '添加';
          button.addEventListener('click', event => { event.stopPropagation(); methods.addSingleCourse(button); });
          parent.appendChild(button);
        }
        if (button.dataset.seuClassId !== matches[0].id) Components.closeAlternates();
        button.dataset.seuCourseCode = matches[0].code;
        button.dataset.seuClassId = matches[0].id;
        button.dataset.seuProject = heading?.textContent.match(/\[\s*\d+\s*-([^\]]+)\]/)?.[1].trim() || '';
        if (button.disabled !== busyEditing()) button.disabled = busyEditing();
        updateArrow(button);
        retained.add(button);
      }
      for (const button of host.querySelectorAll('button.add-course-button')) if (!retained.has(button)) button.remove();
      for (const arrow of host.querySelectorAll('.seu-alt-toggle')) if (!retained.has(arrow.previousElementSibling)) arrow.remove();
      if (openMenu && !openMenu.trigger.isConnected) Components.closeAlternates();
    };
    const observer = new MutationObserver(changes => {
      if (scheduled || changes.every(change => change.target.matches?.('.add-course-button,.seu-alt-toggle'))) return;
      scheduled = true;
      setTimeout(scan, 100);
    });
    observer.observe(document.getElementById('xsxkapp'), {
      childList: true, characterData: true, subtree: true,
      attributeFilter: ['style', 'class', 'disabled', 'hidden', 'aria-disabled'],
    });
    scan();
    window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
  };

  // The helper lives outside #xsxkapp: do not depend on host-scoped launcher CSS
  // or Element UI's icon font for the only way to reopen the panel.
  Components.createTag = () => {
    const node = document.createElement('button');
    node.id = 'seu-helper-toggle';
    node.type = 'button';
    node.title = '打开或关闭选课助手（可拖动）';
    node.setAttribute('aria-label', '打开或关闭选课助手');
    node.setAttribute('aria-controls', 'seu-panel');
    node.setAttribute('aria-expanded', 'true');
    node.style.cssText = `position:fixed;top:250px;left:30px;z-index:1314;
      display:flex;align-items:center;justify-content:center;box-sizing:border-box;
      width:40px;height:40px;min-width:40px;min-height:40px;padding:0;margin:0;
      border:0;border-radius:50%;background:#2b2b2b;color:#fff;
      cursor:pointer;user-select:none;box-shadow:0 2px 8px rgba(0,0,0,.25);`;
    node.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24"
      aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8"
      stroke-linecap="round" stroke-linejoin="round" style="display:block;pointer-events:none;flex-shrink:0">
      <rect x="3" y="5" width="18" height="16" rx="2"/>
      <path d="M16 3v4M8 3v4M3 11h18M7 15h2M11 15h2M15 15h2M7 18h2M11 18h2"/>
    </svg>`;
    node.addEventListener('mousedown', event => methods.drag(event, node));
    // Mouse activation is handled on mouseup, preserving the original drag/click
    // distinction. Native keyboard activation has no mousedown/mouseup pair.
    node.addEventListener('click', event => { if (event.detail === 0) methods.togglePanel(); });
    app.appendChild(node);
  };

  Components.mount();
  // Keep teaching-class controls reachable on the narrow layout.
  if (window.innerWidth < 720) methods.togglePanel();
  window.matchMedia?.('(max-width: 719px)').addEventListener('change', event => {
    if (event.matches && !isRunning && document.getElementById('seu-panel').style.display !== 'none') methods.togglePanel();
  });
  methods.init().catch(error => tip({ type: 'warning', message: error.message || '助手初始化失败', duration: 5000 }));

})();
