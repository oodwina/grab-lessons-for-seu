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
    const input = document.getElementById('input-box');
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
      const input = document.getElementById('input-box');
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
      const panel = document.getElementById('panel');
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
      for (const node of document.querySelectorAll('#input-box, #enroll-button, button.delete-button, button.add-course-button, button.seu-alt-toggle')) {
        node.disabled = busy;
        node.style.opacity = busy ? '0.5' : '1';
        node.style.cursor = busy ? 'not-allowed' : 'pointer';
      }
      const stop = document.getElementById('settings-stop-button');
      if (stop) {
        stop.disabled = searching;
        stop.className = `el-button el-button--${isRunning ? 'danger' : 'info'} el-button--small is-round`;
        stop.textContent = shouldStop ? '正在停止' : isRunning ? '停止抢课' : '扩展设置';
      }
    },
    async enter(event) {
      if (event.key !== 'Enter' || isRunning || searching) return;
      event.preventDefault();
      await methods.resolveCodes(document.getElementById('input-box').value);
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
        document.getElementById('input-box').value = remaining.join(' ');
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
    node.setAttribute('aria-controls', 'panel');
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
    if (event.matches && !isRunning && document.getElementById('panel').style.display !== 'none') methods.togglePanel();
  });
  methods.init().catch(error => tip({ type: 'warning', message: error.message || '助手初始化失败', duration: 5000 }));
