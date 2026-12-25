// Synthetic offline server. The installed script never loads this fixture.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const groups = ['CX', 'RW', 'ZR', 'XL', 'MY'];
  const requested = new URLSearchParams(location.search).get('example');
  const pair = requested === 'PAIR';
  const labs = requested === 'LAB';
  const group = pair ? 'CX' : groups.includes(requested) ? requested : '';
  const type = labs ? 'TJKC' : group ? 'XGKC' : 'TYKC';
  $('example').value = labs ? 'LAB' : pair ? 'PAIR' : group || 'TYKC';
  const storageKey = 'seu-preview-410-' + $('example').value;
  $('example').onchange = () => { location.search = '?example=' + $('example').value; };
  const records = new Map();
  const selected = new Set();
  const batchId = 'preview-batch';
  const socket = Object.assign(new EventTarget(), { readyState: 1 });
  const other = groups[(groups.indexOf(group) + 1) % groups.length];
  const categories = pair ? [group, group, other, other] : [group, group, other];
  const names = pair ? ['科幻与创新', '设计思维', '文学与城市', '古典诗词'] : ['示例课甲', '示例课乙', '异类对照课'];
  const classes = group ? categories.map((category, i) => ({
    KCH: 'B00' + category + '00' + (i + 1), KCM: names[i],
    KXH: '01', SKJS: pair ? '甲乙丙丁'[i] + '老师' : '甲老师', JXBID: 'demo-' + category + '-' + i, secretVal: 'demo-' + category + '-' + i,
    YXRS: 30, KRL: 30, SFYM: '1', KKDW: '示例学院', YPSJDD: '示例教室', KCXZ: '选修', KCLB: '通选',
  })) : ['网球课', '乒乓球课', '篮球课'].map((TYXMMC, i) => ({
    KXH: '0' + (i + 1), JXBID: 'demo-' + (i + 1), TYXMMC, SKJS: ['甲老师', '乙老师', '丙老师'][i],
    secretVal: 'demo-' + i, YXRS: 30, KRL: 30, SFYM: '1', KKDW: '体育系', YPSJDD: '示例场馆', KCXZ: '必修', KCLB: '体育',
  }));
  classes[0].SKSJ = [{ SKXQ: 2, KSJC: 1, JSJC: 2, SKZC: '1111', SKDD: group ? '教室甲' : '网球场' }];
  classes[1].SKSJ = [{ SKXQ: 2, KSJC: 2, JSJC: 3, SKZC: '001111', SKDD: group ? '教室乙' : '乒乓球馆' }];
  classes[2].YPSJDD = '时间地点待定';
  if (pair) {
    classes[1].SKSJ = [{ SKXQ: 4, KSJC: 3, JSJC: 4, SKZC: '001111', SKDD: '教室乙' }];
    classes[2].SKSJ = [{ SKXQ: 2, KSJC: 2, JSJC: 3, SKZC: '001111', SKDD: '教室丙' }];
    classes[3].SKSJ = [{ SKXQ: 4, KSJC: 4, JSJC: 5, SKZC: '1111', SKDD: '教室丁' }];
    classes.forEach((c, i) => {
      c.YPSJDD = ['1-4周 星期二 第1-2节', '3-6周 星期四 第3-4节', '3-6周 星期二 第2-3节', '1-4周 星期四 第4-5节'][i];
    });
  }
  const labRows = new Map();
  if (labs) {
    $('labHint').hidden = $('labReply').hidden = false;
    classes.forEach((c,i) => {
      Object.assign(c, {hasTest:'1', TYXMMC:'', KKDW:'示例学院', KCLB:'专业课', YPSJDD:'', SFYM:'0', YXRS: 28});
      labRows.set(c.JXBID, ['01S01','01S02'].map((KXH,j) => ({
        KXH, JXBID:c.JXBID+'-lab-'+j, SKJS:['林','宋','张'][i]+(j?'助教':'老师'),
        SKSJ:[{SKXQ:j?3:5, KSJC:6, JSJC:9, SKZCMC:'8-14周(双)', SKDD:'实验楼 '+(201+i)}],
      })));
    });
    document.querySelector('.instructions').textContent = '点「一键预填」，依次绑定三个理论班的实验班。尝试给 01 班选 01S02，给 02 班选 01S01。模拟明确满员后观察下方提交记录。';
    document.querySelector('.course-heading h2').textContent = '机器人智能导论 · B6210061';
    $('timetableHelp').textContent = '勾选下方的容量不足，再开始循环抢课。每次点「实验班容量不足」，观察 01 → 02 → 03 → 01。切换模拟课表中的理论班可预览各自的实验时间。';
  }
  const rows = labs ? [{KCH:'B6210061', KCM:'机器人智能导论', tcList: classes}] : group ? classes.map(c => ({ KCH: c.KCH, KCM: c.KCM, tcList: [c] })) :
    [{ KCH: 'B18M0040', KCM: '体育示例', tcList: classes }];
  const order = pair ? '两组备选' : group ? '001 → 002' : '01 → 02 → 03';
  if (pair) {
    document.querySelector('.courses').classList.add('pair');
    document.querySelector('.instructions').textContent =
      '点「一键预填两组备选」，再打开「模拟课表」。各选一个备选班后，点「管理待选」→「将试排组合设为首选」→「保存到助手」即可统一调整顺序。无需点「一键抢课」。';
    document.querySelector('.course-heading h2').textContent = '模拟课表 · 两组备选';
    $('preset').textContent = '一键预填两组备选';
    $('timetableHelp').textContent = '两个首选在第 3–4 周的星期二第 2 节冲突。只切换一组会消除冲突，两组都切到备选时冲突移到星期四第 4 节。';
  } else if (group) {
    document.querySelector('.instructions').textContent =
      '先点示例课甲「添加」，再点示例课乙右侧的 ▾，把它挂到甲下面。两门都是 B00' + group +
      ' 类，班号和老师也相同，请按课程号区分。第三门是 B00' + other + ' 类，只应有独立添加。';
    document.querySelector('.course-heading h2').textContent = '通选课 · B00' + group + ' 类与异类对照';
    $('preset').textContent = '一键预填 ' + order;
  }
  let requests = 0, checks = 0;
  const current = () => records.get($('activeRequest').value);
  const notice = message => { $('notice').textContent = message; };
  function log(text) {
    const row = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    row.append(time, document.createTextNode(text));
    $('events').prepend(row);
    if ($('events').children.length > 60) $('events').lastElementChild.remove();
    $('counts').textContent = '模拟提交 ' + requests + ' 次　核对 ' + checks + ' 次';
  }
  function paint() {
    const active = current();
    $('result').textContent = active ? (active.queued ? '已入队，等待推送　' : '等待 HTTP 回应　') + active.title + '　·　' + active.requestId :
      (requests ? '暂无待处理请求，请查看右侧任务状态或等待下一次模拟提交。' : '尚未提交，在助手中点「一键抢课」开始。');
    for (const b of document.querySelectorAll('[data-reply]')) {
      b.disabled = !active || (active.queued && !['success', 'selected', 'wsFull'].includes(b.dataset.reply));
    }
    $('activeRequest').hidden = records.size < 2;
  }
  $('activeRequest').onchange = paint;
  $('reset').onclick = () => {
    try { window.localStorage.removeItem(storageKey); } catch {}
    location.reload();
  };
  function discard(req) {
    records.delete(req.requestId);
    req.option.remove();
    req.signal.removeEventListener('abort', req.abort);
    paint();
  }
  for (const b of document.querySelectorAll('[data-reply]')) {
    b.onclick = async () => {
      const req = current();
      if (!req) return;
      const mode = b.dataset.reply;
      log(req.title + '　' + b.textContent);
      if (mode === 'stale') {
        socket.dispatchEvent(new MessageEvent('message', {data: JSON.stringify({
          code: 500, msg: '课容量已满', data: { operationType: '1', clazzId: 'other', SFYM: '1' },
        })}));
        return notice('其他教学班的推送不会改变当前请求。');
      }
      if (['full', 'labFull', 'conflict', 'number', 'missing', 'mixed', 'stringCode'].includes(mode)) {
        const msg = { full: '课容量已满', labFull: '实验班容量不足', conflict: '时间冲突', number: '课容量已满',
          missing: '选课失败', mixed: '课容量已满或时间冲突', stringCode: '课容量已满' }[mode];
        req.resolve(reply({code: mode === 'stringCode' ? '500' : 500, msg, data: mode === 'number' ? { SFYM: 1 } : null}));
        discard(req);
        return;
      }
      if (!req.queued) {
        req.queued = true;
        req.resolve(reply({ code: 200, data: null, msg: '操作成功' }));
        paint();
      }
      if (mode === 'queue') return notice('仅确认入队。请选择推送，或等待 20 秒自动核实。');
      if (mode === 'success' || mode === 'selected') selected.add(req.clazzId);
      discard(req);
      if (mode === 'selected') return notice('未发送推送。等待助手自动核对，或停止后重新开始。');
      // Wait for the acknowledgement to be processed before delivering a push.
      await new Promise(resolve => setTimeout(resolve, 0));
      if (req.signal.aborted) return;
      const data = { operationType: '1', clazzId: req.clazzId, YXRS: 30 };
      if (mode === 'wsFull') data.SFYM = '1';
      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
        code: mode === 'wsFull' ? 500 : 200, msg: mode === 'wsFull' ? '课容量已满' : '选课成功', data,
      }) }));
    };
  }
  for (const c of classes) {
    const card = document.createElement('div');
    card.className = 'el-card jxb-card' + (group ? ' el-collapse-item' : '');
    const heading = labs ? '[' + c.KXH + '] ' + c.SKJS + ' · 含实验班' : group ? '<div class="course-id">' + c.KCH + '</div>' + c.KCM + ' [' + c.KXH + '] ' + c.SKJS :
      '<span>[' + c.KXH + '</span> <span>-' + c.TYXMMC + '</span> <span>]' + c.SKJS + '</span>';
    card.innerHTML = '<div class="el-card__body"><div class="card-item">' +
      '<div class="one-row">' + heading + '</div>' +
      '<p>' + (labs ? '两个配套实验班' : pair ? c.YPSJDD : '页面人数　30 / 30') + '</p>' +
      '<div class="el-row"><button class="el-button el-button--mini is-round">选择</button></div></div></div>';
    card.querySelector('button').onclick = () => notice('请用「添加」加入本地任务，演示页的「选择」不提交。');
    document.querySelector('.courses').append(card);
  }
  $('preset').onclick = () => {
    if (document.querySelector('#seu-list-wrap .delete-button')) return notice('请先重置演示，避免改动已有任务。');
    const cards = document.querySelectorAll('.jxb-card');
    for (const start of pair ? [0, 2] : [0]) {
      cards[start].querySelector('.add-course-button')?.click();
      for (const card of [...cards].slice(start + 1, start + (group ? 2 : 3))) {
        card.querySelector('.seu-alt-toggle')?.click();
        document.querySelector('#seu-alt-menu button')?.click();
      }
    }
    const panel = $('seu-panel');
    if (panel?.style.display === 'none') $('seu-helper-toggle').click();
    notice(pair ? '已设置两组备选，可在「模拟课表」中切换组合。' : '已设置 ' + order + '，点「一键抢课」后模拟回执。');
  };
  window.previewOrigin = new URL('https://preview.invalid/');
  window.axios = { defaults: { baseURL: new URL('/xsxk', window.previewOrigin).href, headers: { Authorization: 'demo' } } };
  window.grablessonsVue = {
    sock: socket, sysParam: {}, currentCampus: { code: 'demo' },
    lcParam: { currentBatch: { code: batchId, typeCode: '02', name: '离线演示学期' } },
    menuData: { menuList: [{ teachingClassType: type }] }, teachingClassType: type, courseList: rows,
    $message: info => notice(info.message),
    $confirm: async () => { throw new Error('演示页不提交二次确认'); },
  };
  // Confine storage to a dedicated key, including on file:// browsers.
  let cache;
  try { cache = window.localStorage.getItem(storageKey); } catch {}
  cache ||= JSON.stringify({ settings: { announcement: { hasRead: true }, mode: { enableSearch: false, isCyclic: true } } });
  const demoStorage = {
    getItem: () => cache,
    setItem: (_, value) => { cache = value; try { window.localStorage.setItem(storageKey, value); } catch {} },
  };
  window.previewStorage = demoStorage;
  const reply = body => ({ ok: true, status: 200, redirected: false, json: async () => body });
  window.fetch = async (url, options) => {
    const target = new URL(url);
    if (target.origin !== window.previewOrigin.origin || options.method !== 'POST') throw new Error('仅支持离线回执');
    if (target.pathname === '/xsxk/elective/select') {
      checks++;
      log('查询已选　' + selected.size + ' 门');
      return reply({ code: 200, data: [...selected].map(JXBID => ({ JXBID })) });
    }
    if (target.pathname === '/xsxk/elective/clazz/list') return reply({ code: 200, data: { rows, total: rows.length } });
    const params = new URLSearchParams(options.body);
    const clazzId = params.get('clazzId');
    if (labs && target.pathname === '/xsxk/elective/clazz/test/list') {
      const full = $('labFull').checked;
      log('查询实验班　' + clazzId + (full ? ' · 名单提示容量不足' : ''));
      return reply({code:200, data:labRows.get(clazzId)?.map(row => ({ ...row, SFYM: full ? '1' : '0' }))});
    }
    if (target.pathname !== '/xsxk/elective/clazz/add') throw new Error('未识别的离线请求');
    const attached = labRows.get(clazzId)?.find(r => r.JXBID === params.get('testClazzId'));
    if (labs && !attached) throw new Error('实验班与理论班不匹配');
    const course = classes.find(c => c.JXBID === clazzId);
    if (!course || params.get('clazzType') !== type || params.get('secretVal') !== course.secretVal) {
      throw new Error('课程类型或教学班凭据不匹配，请重置演示');
    }
    const requestId = 'R' + String(++requests).padStart(3, '0');
    const title = labs ? '理论 ' + course.KXH + ' + 实验 ' + attached.KXH : group ? course.KCH + ' · ' + course.KCM + ' [' + course.KXH + ']' : course.KXH + ' 班 · ' + course.TYXMMC;
    return new Promise((resolve, reject) => {
      const option = new Option(requestId + '　' + title, requestId, true, true);
      const req = { requestId, clazzId, title, resolve, signal: options.signal, option, queued: false };
      req.abort = () => {
        discard(req);
        reject(new DOMException('已中止模拟请求', 'AbortError'));
        notice('该请求已结束。未在 15 秒内选回执时会模拟超时。');
      };
      req.signal.addEventListener('abort', req.abort, { once: true });
      records.set(requestId, req);
      $('activeRequest').add(option);
      notice('请在 15 秒内选择模拟 HTTP 结果，或点「仅入队」等待推送。');
      log('模拟提交　' + title + '　' + requestId);
      paint();
    });
  };
  paint();
  log('离线环境就绪');
})();
