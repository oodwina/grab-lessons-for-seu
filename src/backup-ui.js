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
    const mask = document.getElementById('mask');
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
