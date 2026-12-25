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
      editable(plan.taskFor(code)) && document.getElementById('mask')?.style.display !== 'block';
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
