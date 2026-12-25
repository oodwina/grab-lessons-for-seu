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
if (typeof module !== 'undefined' && module.exports) module.exports = createSeuCore(require('./capacity.js'));
