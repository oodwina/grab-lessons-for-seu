const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const release = require('../package.json').version;
const script = fs.readFileSync(path.join(__dirname, `../东南大学抢课助手修改版-${release}.user.js`), 'utf8');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const teacher = { JXBID: 'fixture-class', KXH: '01', KCM: '测试课程', SKJS: '测试教师', secretVal: 'fixture-secret', YXRS: 5, KRL: 20 };
// Teaching-class ancestry and bracket spacing verified against the live page.
const card = '<div class="el-card jxb-card is-hover-shadow"><div class="el-card__body"><div class="card-item"><div class="one-row"><span>[01  ]</span>测试教师</div><div class="el-row"><button class="el-button el-button--primary el-button--mini is-round">选择</button></div></div></div></div>';

async function fixture(layout = 'mobile', stored, strategy = 'success', prepare = () => {}, source = script) {
  const markup = layout === 'mobile'
    ? `<div class="el-collapse-item"><div class="el-collapse-item__header">课程号: B09P0001</div>${card}</div>`
    : `<table><tbody><tr class="el-table__row expanded"><td><span>B09P0001</span></td></tr><tr><td class="el-table__expanded-cell">${card}</td></tr></tbody></table>`;
  const dom = new JSDOM(`<div id="xsxkapp">${markup}</div>`, { url: 'https://fixture.invalid/xsxk/elective/grablessons', runScripts: 'outside-only' });
  const w = dom.window;
  const calls = [], messages = [];
  let officialMessages = 0;
  const socket = new w.EventTarget();
  socket.readyState = 1;
  socket.addEventListener('message', () => officialMessages++);
  w.axios = { defaults: { baseURL: 'https://fixture.invalid/xsxk', headers: { Authorization: 'fixture-token' } } };
  w.grablessonsVue = {
    $message: info => messages.push(info), $confirm: async () => {}, sock: socket,
    lcParam: { currentBatch: { code: 'fixture-batch', typeCode: '02' } }, sysParam: {}, currentCampus: { code: 'fixture-campus' },
    menuData: { menuList: [{ teachingClassType: 'TJKC' }] }, teachingClassType: 'TJKC',
    courseList: [{ KCH: 'B09P0001', KCM: '测试课程', tcList: [{ ...teacher }] }],
  };
  w.fetch = async (url, options) => {
    calls.push({ path: new URL(url).pathname, ...options });
    if (url.endsWith('/elective/select')) return { ok: true, json: async () => ({ code: '200', data: [] }) };
    if (url.endsWith('/elective/clazz/add')) {
      if (strategy === 'success') w.setTimeout(() => socket.dispatchEvent(new w.MessageEvent('message', { data: JSON.stringify({ code: '200', data: { operationType: '1', clazzId: teacher.JXBID } }) })), 5);
      return { ok: true, json: async () => ({ code: 200 }) };
    }
    if (url.endsWith('/elective/clazz/list')) return { ok: true, json: async () => ({ code: 200, data: { rows: w.grablessonsVue.courseList, total: 1 } }) };
    throw new Error(`Unexpected route: ${new URL(url).pathname}`);
  };
  w.localStorage.setItem('july', stored ?? JSON.stringify({ settings: { announcement: { hasRead: true } } }));
  prepare(w);
  await w.eval(source);
  await sleep(10);
  return { dom, w, calls, messages, officialMessages: () => officialMessages };
}

function storedCourse(status, extra = {}) {
  return {
    classID: teacher.JXBID, courseBatch: 'fixture-batch', courseType: 'TJKC',
    courseName: teacher.KCM, status, ...extra,
  };
}
function saved(enrollDict, mode = {}) {
  return JSON.stringify({ enrollDict, settings: { mode: { enableSearch: false, ...mode }, announcement: { hasRead: true } } });
}
const start = f => f.w.document.getElementById('seu-enroll-button').click();
const stop = f => f.w.document.getElementById('seu-settings-stop-button').click();
const listText = f => f.w.document.getElementById('seu-list-wrap').textContent;
const response = data => ({ ok: true, json: async () => ({ code: 200, data }) });
function pushResult(w, socket = w.grablessonsVue.sock, clazzId = teacher.JXBID) {
  socket.dispatchEvent(new w.MessageEvent('message', { data: JSON.stringify({ code: '200', data: { operationType: '1', clazzId } }) }));
}

const baseline = fs.readFileSync(path.join(__dirname, '../东南大学抢课助手修改版-3.5.0.user.js'), 'utf8');
const stable353 = fs.readFileSync(path.join(__dirname, '../东南大学抢课助手修改版-3.5.3.user.js'), 'utf8');

// Run both generated userscripts against identical page data and local-only routes.
async function trace(source, scenario) {
  const timers = [];
  const f = await fixture('desktop', saved({}, { isCyclic: false }), 'queued', w => {
    w.axios.defaults.timeout = 60000;
    const timer = w.setTimeout.bind(w);
    w.setTimeout = (fn, ms, ...args) => {
      if (ms >= 10000) timers.push(ms);
      return timer(fn, scenario === 'timeout' && ms === 20000 ? 1 : ms, ...args);
    };
  }, source);
  try {
    const vue = f.w.grablessonsVue;
    const fetch = f.w.fetch;
    let confirms = 0;
    vue.$confirm = async () => { confirms++; };
    f.w.fetch = async (url, options) => {
      const result = await fetch(url, options);
      if (scenario === 'selected' && url.endsWith('/select')) return response([{ JXBID: teacher.JXBID }]);
      if (scenario === 'confirm' && url.endsWith('/add') && !new URLSearchParams(options.body).has('isConfirm')) {
        return { ok: true, json: async () => ({ code: '301', msg: '再次确认' }) };
      }
      return result;
    };
    f.w.document.querySelector('.add-course-button').click();
    if (scenario === 'menu') {
      vue.menuData.menuList.push({ teachingClassType: 'FANKC' });
      vue.teachingClassType = 'FANKC';
      Object.assign(vue.courseList[0].tcList[0], { SFYX: '1', secretVal: 'different' });
    }
    if (scenario === 'batch') Object.assign(vue.lcParam.currentBatch, { canSelect: '0', needConfirm: '1', isConfirmed: '0' });
    if (scenario === 'timeout') vue.courseList[0].tcList[0].SFYX = '1';
    start(f);
    await sleep(30);
    const first = listText(f);
    if (scenario === 'restart') {
      stop(f);
      await sleep(15);
      start(f);
      await sleep(1100);
    } else if (scenario === 'success') {
      pushResult(f.w);
    }
    return {
      first, last: listText(f), confirms, timers,
      requests: f.calls.map(({ method, path, body, headers }) => ({ method, path, body, headers: { ...headers } })),
    };
  } finally { f.dom.window.close(); }
}

for (const scenario of ['success', 'confirm', 'selected', 'menu', 'batch', 'timeout']) {
  test('对比 3.5.0 和 3.5.3 的请求、超时与结果处理 / ' + scenario, async () => {
    const old = await trace(baseline, scenario);
    const stable = await trace(stable353, scenario);
    const current = await trace(script, scenario);
    assert.deepEqual(current, stable);
    assert.deepEqual(current, old);
    const adds = current.requests.filter(r => r.path.endsWith('/add'));
    assert.equal(adds.length, scenario === 'selected' ? 0 : scenario === 'confirm' ? 2 : 1);
    assert.equal(current.timers.filter(t => t === 15000).length, current.requests.length);
    if (scenario === 'confirm') {
      assert.equal(current.confirms, 1);
      assert.equal(new URLSearchParams(adds[1].body).get('isConfirm'), '1');
    }
    if (scenario === 'timeout') {
      assert.ok(current.timers.includes(20000));
      assert.match(current.last, /待核实/);
    }
    if (scenario === 'success') assert.match(current.last, /还未选择课程/);
  });
}

test('对比 3.5.0 手动停止后重启，未选的课程只在修复版恢复发送', async () => {
  const [old, stable, current] = await Promise.all([baseline, stable353, script].map(source => trace(source, 'restart')));
  assert.deepEqual(current, stable);
  assert.match(old.first, /排队中/);
  assert.equal(old.first, current.first);
  assert.match(old.last, /待核实/);
  assert.match(current.last, /排队中/);
  assert.equal(old.requests.length, 3);
  assert.equal(current.requests.length, 4);
  assert.deepEqual(current.requests.slice(0, 3), old.requests);
  assert.deepEqual(current.requests[3], old.requests[1]);
});

for (const layout of ['mobile', 'desktop']) test(`${layout}：原面板挂载，教学班添加按钮幂等且正确绑定`, async () => {
  const f = await fixture(layout);
  try {
    assert.ok(f.w.document.getElementById('seu-panel'));
    assert.equal(f.w.document.querySelectorAll('.add-course-button').length, 1);
    f.w.document.querySelector('.add-course-button').click();
    assert.match(f.w.document.getElementById('seu-list-wrap').textContent, /测试课程/);
    f.w.document.getElementById('xsxkapp').appendChild(f.w.document.createElement('span'));
    await sleep(140);
    assert.equal(f.w.document.querySelectorAll('.add-course-button').length, 1);
    const stored = JSON.parse(f.w.localStorage.getItem('july'));
    assert.ok(stored.enrollDict.B09P000101);
    assert.doesNotMatch(JSON.stringify(stored), /fixture-secret|fixture-token/);
  } finally { f.dom.window.close(); }
});

for (const layout of ['desktop', 'mobile']) test(`${layout}：体育项目名在方括号内时，“添加”精确绑定两位和三位班号`, async () => {
  const f = await fixture(layout, saved({}), 'queued', w => {
    const vue = w.grablessonsVue;
    vue.teachingClassType = 'TYKC';
    vue.menuData.menuList.push({ teachingClassType: 'TYKC' });
    // 10 与 101 不能相互匹配，卡片里的其他方括号也不是课序号。
    const classes = ['10', '101', '36'].map(KXH => ({ ...teacher, KXH, JXBID: 'pe-' + KXH }));
    vue.courseList[0].tcList = classes;
    const first = w.document.querySelector('.jxb-card');
    const second = first.cloneNode(true);
    first.after(second);
    first.querySelector('.one-row').innerHTML = '<span>[101</span> <span>-网球课</span> <span>]测试教师</span>';
    first.querySelector('.card-item').append('场地 [10]');
    second.querySelector('.one-row').innerHTML = '<span>[36</span><span>-乒乓球课</span><span>]测试教师</span>';
  });
  try {
    const buttons = [...f.w.document.querySelectorAll('.add-course-button')];
    assert.deepEqual(buttons.map(b => b.dataset.seuCourseCode), ['B09P0001101', 'B09P000136']);
    for (const button of buttons) button.click();
    const { enrollDict } = JSON.parse(f.w.localStorage.getItem('july'));
    assert.equal(enrollDict.B09P0001101.classID, 'pe-101');
    assert.equal(enrollDict.B09P000136.classID, 'pe-36');
    assert.equal(enrollDict.B09P000136.courseType, 'TYKC');
    assert.equal(f.calls.length, 0);
  } finally { f.dom.window.close(); }
});

test('体育项目班号不唯一时不显示“添加”，保留普通课程的原匹配规则', async () => {
  const f = await fixture('desktop', saved({}), 'queued', w => {
    w.document.querySelector('.one-row').textContent = '[01 -网球课 ]测试教师';
  });
  try {
    assert.equal(f.w.document.querySelector('.add-course-button'), null);
    const vue = f.w.grablessonsVue;
    vue.menuData.menuList.push({ teachingClassType: 'TYKC' });
    vue.teachingClassType = 'TYKC';
    vue.courseList[0].tcList.push({ ...teacher, JXBID: 'other-class' });
    f.w.document.querySelector('.one-row').textContent = '[01 -篮球课 ]测试教师';
    await sleep(150);
    assert.equal(f.w.document.querySelector('.add-course-button'), null);
    assert.equal(f.calls.length, 0);
  } finally { f.dom.window.close(); }
});

test('实际生成文件：发送正确请求，只在最终推送后移除课程，保留官网监听器', async () => {
  const f = await fixture();
  try {
    f.w.document.querySelector('.add-course-button').click();
    f.w.document.getElementById('seu-enroll-button').click();
    assert.equal(f.w.document.getElementById('seu-input-box').disabled, true);
    await sleep(50);
    const adds = f.calls.filter(c => c.path.endsWith('/clazz/add'));
    assert.equal(adds.length, 1);
    assert.equal(new URLSearchParams(adds[0].body).get('clazzId'), 'fixture-class');
    assert.equal(adds[0].headers.batchId, 'fixture-batch');
    assert.equal(adds[0].headers.Authorization, 'fixture-token');
    assert.equal(f.officialMessages(), 1);
    assert.match(f.w.document.getElementById('seu-list-wrap').textContent, /还未选择课程/);
    f.w.document.getElementById('seu-settings-stop-button').click();
    await sleep(20);
    assert.equal(f.w.document.getElementById('seu-input-box').disabled, false);
  } finally { f.dom.window.close(); }
});

test('生成文件：排队中手动停止，再点开始会先查已选，再恢复未选课程', async () => {
  const f = await fixture('mobile', undefined, 'queued');
  try {
    f.w.document.querySelector('.add-course-button').click();
    f.w.document.getElementById('seu-enroll-button').click();
    await sleep(20);
    assert.match(f.w.document.getElementById('seu-list-wrap').textContent, /排队中/);
    f.w.document.getElementById('seu-settings-stop-button').click();
    await sleep(20);
    assert.match(f.w.document.getElementById('seu-list-wrap').textContent, /已暂停/);
    assert.equal(f.w.document.getElementById('seu-enroll-button').disabled, false);
    assert.equal(f.calls.length, 2);
    f.w.document.getElementById('seu-enroll-button').click();
    await sleep(1150);
    assert.deepEqual(f.calls.map(c => c.path), [
      '/xsxk/elective/select', '/xsxk/elective/clazz/add',
      '/xsxk/elective/select', '/xsxk/elective/clazz/add',
    ]);
    assert.match(f.w.document.getElementById('seu-list-wrap').textContent, /排队中/);
    f.w.document.getElementById('seu-settings-stop-button').click();
    await sleep(20);
    assert.match(f.w.document.getElementById('seu-list-wrap').textContent, /已暂停/);
    assert.ok(!f.messages.some(m => /待核实|AbortError/.test(m.message)));
  } finally { f.dom.window.close(); }
});

test('刷新后分组恢复，已选教学班跳过，只有未选的教学班重新提交', async () => {
  const stored = saved({
    B09P000101: storedCourse('paused'),
    B09P000102: storedCourse('paused', { classID: 'class-2' }),
  }, { isGrouped: true, isAsync: true, groupSize: 2 });
  const f = await fixture('desktop', stored, 'queued', w => {
    w.grablessonsVue.courseList[0].tcList.push({ ...teacher, JXBID: 'class-2', KXH: '02' });
  });
  try {
    const fetch = f.w.fetch;
    f.w.fetch = async (url, options) => {
      const result = await fetch(url, options);
      return url.endsWith('/select') ? response([{ tcList: [{ JXBID: teacher.JXBID }] }]) : result;
    };
    start(f);
    await sleep(25);
    assert.deepEqual(f.calls.filter(c => c.path.endsWith('/add')).map(c => new URLSearchParams(c.body).get('clazzId')), ['class-2']);
    assert.equal(JSON.parse(f.w.localStorage.getItem('july')).enrollDict.B09P000101, undefined);
    stop(f);
    await sleep(15);
    assert.equal(JSON.parse(f.w.localStorage.getItem('july')).enrollDict.B09P000102.status, 'paused');
  } finally { f.dom.window.close(); }
});

test('手动停止正在发送的请求，立即重启时的迟到成功阻止再次发送', async () => {
  const f = await fixture();
  try {
    const fetch = f.w.fetch;
    let submissions = 0;
    f.w.fetch = (url, options) => {
      if (!url.endsWith('/add')) return fetch(url, options);
      submissions++;
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
    };
    f.w.document.querySelector('.add-course-button').click();
    start(f);
    await sleep(20);
    stop(f);
    await sleep(20);
    assert.match(listText(f), /已暂停/);
    start(f);
    pushResult(f.w);
    await sleep(1100);
    assert.match(listText(f), /还未选择课程/);
    assert.equal(submissions, 1);
    assert.equal(f.w.document.getElementById('seu-enroll-button').disabled, false);
  } finally { f.dom.window.close(); }
});

test('待核实只核对官网，不弹窗、不重发，查到已选后移除', async () => {
  const f = await fixture('mobile', saved({ B09P000101: storedCourse('unknown') }), 'queued');
  try {
    let confirms = 0;
    f.w.grablessonsVue.$confirm = async () => { confirms++; };
    start(f);
    await sleep(15);
    assert.match(listText(f), /待核实/);
    assert.equal(f.calls.length, 1);
    const fetch = f.w.fetch;
    f.w.fetch = async (url, options) => {
      await fetch(url, options);
      return response([{ JXBID: teacher.JXBID }]);
    };
    start(f);
    await sleep(20);
    assert.equal(confirms, 0);
    assert.deepEqual(f.calls.map(c => c.path.split('/').at(-1)), ['select', 'select']);
    assert.match(listText(f), /还未选择课程/);
  } finally { f.dom.window.close(); }
});

test('重新开始核验时再次停止、查询异常或已选列表缺少教学班编号，均不发送', async () => {
  const f = await fixture('mobile', saved({ B09P000101: storedCourse('paused') }), 'queued');
  try {
    const paths = [];
    f.w.fetch = async (url, options) => {
      paths.push(new URL(url).pathname);
      if (paths.length === 1) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
      if (paths.length === 2) return { ok: false, status: 503 };
      return response([{ KXH: '01' }]);
    };
    start(f);
    stop(f);
    await sleep(10);
    assert.equal(f.messages.length, 0);
    for (let i = 0; i < 2; i++) {
      start(f);
      await sleep(10);
      assert.match(listText(f), /已暂停/);
    }
    assert.deepEqual(paths, Array(3).fill('/xsxk/elective/select'));
    assert.ok(f.messages.some(m => m.message.includes('503')));
    assert.ok(f.messages.some(m => m.message.includes('教学班编号')));
  } finally { f.dom.window.close(); }
});

test('官网推送连接清空或替换时，旧连接不能提交或结算新请求', async () => {
  const f = await fixture('mobile', undefined, 'queued');
  try {
    const vue = f.w.grablessonsVue;
    const old = vue.sock;
    f.w.document.querySelector('.add-course-button').click();
    vue.sock = null;
    start(f);
    await sleep(20);
    assert.equal(f.calls.filter(c => c.path.endsWith('/add')).length, 0);
    assert.ok(f.messages.some(m => m.message.includes('连接未就绪')));
    vue.sock = Object.assign(new f.w.EventTarget(), { readyState: 1 });
    start(f);
    await sleep(20);
    assert.equal(f.calls.filter(c => c.path.endsWith('/add')).length, 1);
    pushResult(f.w, old);
    assert.match(listText(f), /排队中/);
    pushResult(f.w);
    assert.match(listText(f), /还未选择课程/);
    stop(f);
    await sleep(10);
  } finally { f.dom.window.close(); }
});

test('官网二次确认期间切换轮次，阻止第二次请求', async () => {
  const f = await fixture('desktop', undefined, 'queued');
  try {
    const fetch = f.w.fetch;
    f.w.fetch = async (url, options) => {
      const result = await fetch(url, options);
      return url.endsWith('/add') ? { ok: true, json: async () => ({ code: '301' }) } : result;
    };
    f.w.grablessonsVue.$confirm = async () => { f.w.grablessonsVue.lcParam.currentBatch.code = 'new-batch'; };
    f.w.document.querySelector('.add-course-button').click();
    start(f);
    await sleep(20);
    assert.equal(f.calls.filter(c => c.path.endsWith('/add')).length, 1);
    assert.ok(f.messages.some(m => /轮次已变化/.test(m.message)));
    assert.match(listText(f), /还未选择课程/);
  } finally { f.dom.window.close(); }
});

test('官网菜单晚于助手加载，恢复时只使用同一轮次和教学班的新凭据', async () => {
  const f = await fixture('desktop', saved({ B09P000101: storedCourse('paused') }), 'queued', w => {
    w.grablessonsVue.menuData.menuList = [];
  });
  try {
    f.w.grablessonsVue.menuData.menuList.push({ teachingClassType: 'TJKC' });
    start(f);
    await sleep(20);
    const add = f.calls.find(c => c.path.endsWith('/add'));
    assert.equal(new URLSearchParams(add.body).get('secretVal'), teacher.secretVal);
    assert.doesNotMatch(f.w.localStorage.getItem('july'), /fixture-secret|fixture-token/);
    stop(f);
    await sleep(10);
  } finally { f.dom.window.close(); }
});

test('切换菜单和页面 SFYX 缓存不影响提交，保留添加时的类别与凭据', async () => {
  const f = await fixture('mobile', undefined, 'queued');
  try {
    const course = f.w.grablessonsVue.courseList[0];
    const current = course.tcList[0];
    f.w.document.querySelector('.add-course-button').click();
    f.w.grablessonsVue.menuData.menuList.push({ teachingClassType: 'FANKC' });
    f.w.grablessonsVue.teachingClassType = 'FANKC';
    current.SFYX = '1';
    course.SFYX = '1';
    current.secretVal = 'fresh-class-value';
    start(f);
    await sleep(15);
    assert.match(listText(f), /排队中/);
    const add = f.calls.find(c => c.path.endsWith('/add'));
    assert.equal(new URLSearchParams(add.body).get('clazzType'), 'TJKC');
    assert.equal(new URLSearchParams(add.body).get('secretVal'), teacher.secretVal);
    assert.doesNotMatch(f.w.localStorage.getItem('july'), /fresh-class-value/);
    stop(f);
    await sleep(10);
  } finally { f.dom.window.close(); }
});

test('教学班编号变化不自动替换旧记录，避免提交另一个同码教学班', async () => {
  const f = await fixture('mobile', saved({ B09P000101: storedCourse('paused') }), 'queued', w => {
    w.grablessonsVue.courseList[0].tcList[0].JXBID = 'new-class';
  });
  try {
    start(f);
    await sleep(20);
    assert.equal(f.calls.filter(c => c.path.endsWith('/add')).length, 0);
    assert.equal(JSON.parse(f.w.localStorage.getItem('july')).enrollDict.B09P000101.classID, teacher.JXBID);
    assert.match(listText(f), /已暂停/);
    assert.ok(f.messages.some(m => /编号已变更/.test(m.message)));
  } finally { f.dom.window.close(); }
});

test('刷新后其他菜单的同一教学班不能覆盖原类别和凭据', async () => {
  const f = await fixture('desktop', saved({ B09P000101: storedCourse('paused') }), 'queued', w => {
    w.grablessonsVue.menuData.menuList.push({ teachingClassType: 'FANKC' });
    w.grablessonsVue.teachingClassType = 'FANKC';
  });
  try {
    start(f);
    await sleep(20);
    assert.equal(f.calls.filter(c => c.path.endsWith('/add')).length, 0);
    const savedCourse = JSON.parse(f.w.localStorage.getItem('july')).enrollDict.B09P000101;
    assert.equal(savedCourse.courseType, 'TJKC');
    assert.equal(savedCourse.status, 'paused');
    assert.ok(f.messages.some(m => /重新搜索/.test(m.message)));
  } finally { f.dom.window.close(); }
});

test('志愿轮次、实验班查询失败与教材选项均不裸提交', async () => {
  const f = await fixture('mobile', undefined, 'queued', w => {
    w.grablessonsVue.courseList[0].tcList[0].hasTest = '1';
  });
  try {
    f.w.document.querySelector('.add-course-button').click();
    const vue = f.w.grablessonsVue;
    const batch = vue.lcParam.currentBatch;
    assert.deepEqual(f.calls.map(c => c.path), ['/xsxk/elective/clazz/test/list']);
    vue.lcParam.currentBatch = { ...batch, typeCode: '01' };
    start(f);
    await sleep(10);
    assert.equal(f.calls.length, 1);
    vue.lcParam.currentBatch = batch;
    start(f);
    await sleep(10);
    stop(f);
    await sleep(10);
    f.w.document.querySelector('.delete-button').click();
    vue.courseList[0].tcList[0].hasTest = '0';
    f.w.document.querySelector('.add-course-button').click();
    vue.sysParam.needBook = batch.canSelectBook = '1';
    start(f);
    await sleep(10);
    assert.equal(f.calls.filter(c => c.path.endsWith('/add')).length, 0);
    assert.ok(f.messages.some(m => /实验班查询失败/.test(m.message)));
    assert.ok(f.messages.some(m => /教材选项/.test(m.message)));
  } finally { f.dom.window.close(); }
});

test('窄屏启动先让出官网课程区域，悬浮按钮可展开原面板', async () => {
  const f = await fixture('mobile', undefined, 'queued', w => { w.innerWidth = 490; });
  try {
    const button = f.w.document.getElementById('seu-helper-toggle');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    f.w.document.querySelector('.add-course-button').click();
    button.click();
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.match(listText(f), /测试课程/);
    assert.equal(f.calls.length, 0);
  } finally { f.dom.window.close(); }
});

test('损坏的旧配置不会让整个助手无法启动', async () => {
  const f = await fixture('mobile', '{broken');
  try {
    assert.ok(f.w.document.getElementById('seu-panel'));
    assert.ok(f.messages.some(m => /旧配置无法读取/.test(m.message)));
  } finally { f.dom.window.close(); }
});

test('悬浮入口不依赖官网样式或图标字体，鼠标和键盘均能关闭并重新打开面板', async () => {
  const f = await fixture();
  try {
    const button = f.w.document.getElementById('seu-helper-toggle');
    const panel = f.w.document.getElementById('seu-panel');
    const style = f.w.getComputedStyle(button);
    assert.equal(style.width, '40px');
    assert.equal(style.height, '40px');
    assert.equal(style.color, 'rgb(255, 255, 255)');
    assert.equal(style.backgroundColor, 'rgb(43, 43, 43)');
    assert.equal(button.getAttribute('aria-controls'), panel.id);
    assert.ok(button.querySelector('svg path'));
    assert.equal(button.querySelector('img, use'), null);
    // A real mouse activation includes click after mouseup: it must toggle once.
    const mouseClick = () => {
      button.dispatchEvent(new f.w.MouseEvent('mousedown', { bubbles: true, button: 0 }));
      button.dispatchEvent(new f.w.MouseEvent('mouseup', { bubbles: true, button: 0 }));
      button.dispatchEvent(new f.w.MouseEvent('click', { bubbles: true, detail: 1 }));
    };
    mouseClick();
    assert.equal(panel.style.display, 'none');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.notEqual(f.w.getComputedStyle(button).display, 'none');
    mouseClick();
    assert.notEqual(panel.style.display, 'none');
    button.click(); // Native keyboard/programmatic click has detail === 0.
    assert.equal(panel.style.display, 'none');
    button.click();
    assert.notEqual(panel.style.display, 'none');
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(f.calls.length, 0);
  } finally { f.dom.window.close(); }
});

test('拖动悬浮入口只改变位置，不误开关面板', async () => {
  const f = await fixture();
  try {
    const button = f.w.document.getElementById('seu-helper-toggle');
    const panel = f.w.document.getElementById('seu-panel');
    button.dispatchEvent(new f.w.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 40, clientY: 260 }));
    f.w.document.dispatchEvent(new f.w.MouseEvent('mousemove', { clientX: 120, clientY: 320 }));
    f.w.document.dispatchEvent(new f.w.MouseEvent('mouseup', { button: 0 }));
    button.dispatchEvent(new f.w.MouseEvent('click', { bubbles: true, detail: 1 }));
    assert.notEqual(button.style.left, '30px');
    assert.notEqual(button.style.top, '250px');
    assert.notEqual(panel.style.display, 'none');
    assert.equal(f.w.document.onmousemove, null);
    assert.equal(f.w.document.onmouseup, null);
  } finally { f.dom.window.close(); }
});

test('设置切换后仍可保存同步和异步单个间隔 1 毫秒，更多设置的每组数量持久化', async () => {
  const f = await fixture();
  let restored;
  try {
    assert.equal(script.match(/\/\/ @version\s+(\S+)/)[1], release);
    assert.equal(script.match(/^\/\/ @author\s+(.+)$/m)[1].trim(), 'july, nada, zongmo');
    assert.ok(f.w.document.getElementById('seu-panel').textContent.includes('ver' + release));
    f.w.document.getElementById('seu-settings-stop-button').click();
    await sleep(5);
    const main = f.w.document.querySelector('.seu-temp');
    const interval = main.querySelector('#seu-interval');
    const choose = id => {
      const input = main.querySelector(`#${id}`);
      input.checked = true;
      input.dispatchEvent(new f.w.Event('change', { bubbles: true }));
    };
    const fill = (input, value) => {
      input.value = String(value);
      input.dispatchEvent(new f.w.Event('blur'));
    };
    const clickText = (parent, text) => [...parent.querySelectorAll('button')].find(button => button.textContent === text).click();
    choose('group-send');
    assert.equal(interval.min, '1000');
    choose('single-send');
    assert.equal(interval.min, '1');
    assert.equal(interval.step, '1');
    fill(interval, 1);
    choose('async-mode');
    fill(interval, 1);
    // Exercise the old stale-value bug: saving the initial value in another mode.
    fill(interval, 1000);
    choose('sync-mode');
    assert.equal(interval.value, '1');
    choose('async-mode');
    assert.equal(interval.value, '1000');
    fill(interval, 1);
    choose('group-send');
    clickText(main, '更多');
    const more = [...f.w.document.querySelectorAll('.seu-temp')].at(-1);
    const size = more.querySelector('#seu-group-size');
    fill(size, 5);
    clickText(more, '确定');
    clickText(main, '确定');
    const raw = f.w.localStorage.getItem('july');
    const saved = JSON.parse(raw).settings;
    assert.equal(saved.interval.sync.single, 1);
    assert.equal(saved.interval.async.single, 1);
    assert.equal(saved.mode.groupSize, 5);
    assert.equal(saved.mode.isGrouped, true);
    restored = await fixture('mobile', raw);
    assert.equal(JSON.parse(restored.w.localStorage.getItem('july')).settings.mode.groupSize, 5);
    assert.equal(JSON.parse(restored.w.localStorage.getItem('july')).settings.interval.async.single, 1);
  } finally { restored?.dom.window.close(); f.dom.window.close(); }
});

test('禁用搜索仍可进入更多设置；返回未确认的每组数量不会被保存', async () => {
  const f = await fixture('mobile', JSON.stringify({ settings: { mode: { enableSearch: false }, announcement: { hasRead: true } } }));
  try {
    f.w.document.getElementById('seu-settings-stop-button').click();
    const main = f.w.document.querySelector('.seu-temp');
    [...main.querySelectorAll('button')].find(button => button.textContent === '更多').click();
    const more = [...f.w.document.querySelectorAll('.seu-temp')].at(-1);
    const size = more.querySelector('#seu-group-size');
    const initial = size.value;
    size.value = '8';
    size.dispatchEvent(new f.w.Event('blur'));
    [...more.querySelectorAll('button')].find(button => button.textContent === '返回').click();
    [...main.querySelectorAll('button')].find(button => button.textContent === '确定').click();
    assert.equal(JSON.parse(f.w.localStorage.getItem('july')).settings.mode.groupSize, Number(initial));
  } finally { f.dom.window.close(); }
});

test('官网切换选择和退选的可见性或禁用选择时，添加入口同步更新', async () => {
  const f = await fixture();
  try {
    const row = f.w.document.querySelector('.el-row');
    const choose = row.querySelector('button');
    const drop = choose.cloneNode(false);
    drop.textContent = '退选';
    row.append(drop);
    choose.style.display = 'none';
    await sleep(150);
    assert.equal(row.querySelector('.add-course-button'), null);
    drop.hidden = true;
    choose.style.display = '';
    choose.disabled = true;
    await sleep(150);
    assert.equal(row.querySelector('.add-course-button'), null);
    choose.disabled = false;
    await sleep(150);
    assert.equal(row.querySelectorAll('.add-course-button').length, 1);
    choose.setAttribute('aria-disabled', 'true');
    await sleep(150);
    assert.equal(row.querySelector('.add-course-button'), null);
  } finally { f.dom.window.close(); }
});

test('Vue 复用卡片节点后，添加按钮重新绑定教学班；退选按钮旁移除旧添加按钮', async () => {
  const f = await fixture();
  try {
    const firstButton = f.w.document.querySelector('.add-course-button');
    const course = f.w.grablessonsVue.courseList[0];
    course.tcList[0].KXH = '02';
    course.tcList[0].JXBID = 'fixture-class-2';
    f.w.document.querySelector('.one-row span').firstChild.data = '[02  ]';
    await sleep(140);
    assert.equal(f.w.document.querySelector('.add-course-button'), firstButton);
    firstButton.click();
    const stored = JSON.parse(f.w.localStorage.getItem('july'));
    assert.equal(stored.enrollDict.B09P000102.classID, 'fixture-class-2');
    assert.equal(stored.enrollDict.B09P000101, undefined);
    f.w.document.querySelector('.el-row button').textContent = '退选';
    await sleep(140);
    assert.equal(f.w.document.querySelector('.add-course-button'), null);
  } finally { f.dom.window.close(); }
});


async function timetableFixture(t, stored, prepare) {
  const f = await fixture('desktop', stored, 'success', prepare);
  // Match an empty window.open popup, including Chromium's quirks-mode table defaults.
  const preview = new JSDOM('').window;
  t.after(() => { preview.close(); f.w.close(); });
  f.w.open = (url, target) => {
    assert.equal(url, '');
    assert.equal(target, '_blank');
    return preview;
  };
  const open = () => f.w.document.querySelector('#seu-timetable-button').click();
  const select = week => {
    const picker = preview.document.querySelector('select');
    picker.value = week;
    picker.dispatchEvent(new preview.Event('change'));
  };
  return { ...f, open, select, preview, doc: preview.document };
}

test('模拟课表按星期、节次合并连堂，保留多个时段，不泄露凭据或触发请求', async t => {
  const { w, doc, preview, calls, open, select } = await timetableFixture(t, undefined, w => {
    w.grablessonsVue.lcParam.currentBatch.name = '测试学期';
    w.grablessonsVue.courseList[0].tcList[0].SKSJ = [
      { SKXQ: '2', KSJC: '3', JSJC: '5', SKZC: '1111', SKDD: '教室甲', token: 'nested-credential' },
      { SKXQ: 7, KSJC: 13, JSJC: 13, SKZCMC: '2周', SKDD: '<img src=x>' },
    ];
  });
  w.document.querySelector('.add-course-button').click();
  const savedList = w.localStorage.getItem('july');
  assert.doesNotMatch(savedList, /nested-credential|fixture-secret/);
  open();
  assert.equal(preview.opener, null);
  assert.match(doc.body.textContent, /测试学期/);
  assert.doesNotMatch(doc.documentElement.outerHTML, /fixture-secret|fixture-token|nested-credential/);
  const grid = doc.querySelector('.grid');
  assert.equal(doc.compatMode, 'BackCompat');
  assert.equal(grid.querySelectorAll('col').length, 8);
  assert.equal(preview.getComputedStyle(grid).fontSize, '12px');
  assert.equal(preview.getComputedStyle(grid.querySelector('th')).whiteSpace, 'nowrap');
  assert.equal(grid.tHead.rows[0].cells.length, 8);
  const rows = grid.tBodies[0].rows;
  assert.equal(rows.length, 13);
  assert.equal(rows[2].cells[2].rowSpan, 3);
  assert.match(rows[2].cells[2].textContent, /测试课程-01\n1-4周 3-5节\n教室甲\n测试教师/);
  assert.equal(rows[3].cells.length, 7);
  assert.equal(rows[5].cells.length, 8);
  assert.match(rows[12].cells[7].textContent, /<img src=x>/);
  const blocks = grid.querySelectorAll('.block');
  assert.equal(blocks.length, 2);
  for (const block of blocks) {
    assert.equal(preview.getComputedStyle(block).fontSize, preview.getComputedStyle(blocks[0]).fontSize);
    assert.notEqual(preview.getComputedStyle(block).overflow, 'auto');
  }
  assert.equal(doc.querySelector('img'), null);
  select(1);
  assert.equal(rows[12].cells[7].textContent, '');
  assert.equal(w.localStorage.getItem('july'), savedList);
  assert.equal(calls.length, 0);
});

test('模拟课表区分单双周、部分重叠与未知周次，仅显示当前轮次', async t => {
  const course = (id, start, end, mask) => storedCourse('paused', {
    classID: id, courseName: id, meetings: [{ day: 1, start, end, mask }],
  });
  const { open, doc, select } = await timetableFixture(t, saved({
    A: course('单周', 1, 2, '1010'), B: course('双周', 1, 2, '0101'),
    C: course('交叉', 2, 4, '0010'), D: course('未知', 4, 5, ''),
    E: storedCourse('ready', { courseName: '历史课程', courseBatch: 'other' }),
  }));
  open();
  assert.doesNotMatch(doc.body.textContent, /历史课程/);
  assert.equal(doc.querySelector('td').rowSpan, 5);
  assert.equal(doc.querySelectorAll('.conflict').length, 2);
  assert.match(doc.querySelector('[role=status]').textContent, /交叉、单周/);
  select(2);
  assert.equal(doc.querySelectorAll('.conflict').length, 0);
  assert.match(doc.querySelector('.grid').textContent, /双周/);
  assert.doesNotMatch(doc.querySelector('.grid').textContent, /单周|交叉/);
  assert.match(doc.querySelector('.grid').textContent, /未知/);
  select(3);
  assert.equal(doc.querySelectorAll('.conflict').length, 2);
});

test('旧列表的时间文本可恢复；未排课、非法节次列在表格下方', async t => {
  const { open, doc, select } = await timetableFixture(t, saved({
    A: storedCourse('ready', { location: '1-4周(单) 星期一 第1-2节 测试教室<br>1-4周 星期日 第3节 测试场地' }),
    B: storedCourse('ready', { classID: 'missing', courseName: '待排课' }),
    C: storedCourse('ready', { classID: 'invalid', courseName: '异常课', meetings: [{ day: 1, start: 4, end: 14 }] }),
  }));
  open();
  const grid = doc.querySelector('.grid');
  assert.match(grid.textContent, /测试教室/);
  assert.match(doc.querySelector('.list').textContent, /待排课.*异常课/);
  select(2);
  assert.doesNotMatch(grid.textContent, /测试教室/);
  assert.match(grid.textContent, /测试场地/);
});

test('空列表仍显示完整课表，弹窗被拦截时提示用户', async t => {
  const { w, open, doc, messages } = await timetableFixture(t);
  open();
  assert.equal(doc.querySelectorAll('.grid td').length, 7 * 13);
  assert.match(doc.body.textContent, /暂无待选课程/);
  w.open = () => null;
  open();
  assert.match(messages.at(-1).message, /弹窗/);
});

function managerUI(doc) {
  const by = selector => {
    const el = doc.querySelector(selector);
    assert.ok(el, '找不到 ' + selector);
    return el;
  };
  const click = selector => by(selector).click();
  const choose = (selector, value) => {
    const el = by(selector);
    el.value = String(value);
    assert.equal(el.value, String(value));
    el.dispatchEvent(new doc.defaultView.Event(el.type === 'search' ? 'input' : 'change'));
  };
  const item = (code, action = '') => '.manager [data-code="' + code + '"] ' + action;
  return { click, by, choose, item };
}

test('管理待选从空课表查询、添加、换班、合并、拆分、删除和撤销，保存一次生效', async t => {
  const f = await timetableFixture(t, saved({}), w => {
    setupAlternates(w);
    const [one, two] = w.grablessonsVue.courseList[0].tcList;
    one.SKSJ = [{ SKXQ: '1', KSJC: 1, JSJC: 2, SKZC: '1111', SKDD: '第一教室' }];
    two.SKSJ = [{ SKXQ: '1', KSJC: 2, JSJC: 3, SKZC: '001111', SKDD: '第二教室' }];
  });
  const before = localPlan(f);
  const [a,b,c] = ['01','02','03'].map(n => 'B09P0001' + n);
  const { click, by, choose, item } = managerUI(f.doc);
  f.open();
  click('.manage-toggle');
  choose('.manager input', '同课02');
  assert.equal(f.doc.querySelectorAll('.manager .item').length, 1);
  click(item(b, '.add'));
  assert.match(by('.grid').textContent, /第二教室/);
  click('.queue-tab');
  click(item(b, '.replace'));
  click(item(a, '.replace-with'));
  assert.match(by('.grid').textContent, /第一教室/);
  click('.catalog-tab');
  choose(item(b, '.join'), 0);
  click(item(c, '.add'));
  click('.queue-tab');
  assert.equal(f.doc.querySelectorAll('.manager .group').length, 2);
  click(item(b, '.split'));
  assert.equal(f.doc.querySelectorAll('.manager .group').length, 3);
  assert.match(by('.time-warning').textContent, /第 3-4 周/);
  choose(item(b, '.join'), 0);
  assert.equal(f.doc.querySelector('.time-warning'), null);
  click(item(a, '.down'));
  click('.manager .group .move-task:nth-of-type(2)');
  click(item(a, '.remove'));
  click('.manager .undo');
  assert.deepEqual(localPlan(f), before);
  assert.equal(f.calls.length, 0);
  assert.doesNotMatch(f.doc.documentElement.outerHTML, /fixture-secret|private-02|fixture-token/);
  click('.manager .save');
  assert.deepEqual(localPlan(f).tasks, [{ current:c, codes:[c] }, { current:b, codes:[b,a] }]);
  assert.deepEqual(Object.keys(localPlan(f).alternates),[a]);
  assert.doesNotMatch(f.w.localStorage.getItem('july'), /fixture-secret|private-02|fixture-token/);
  assert.equal(f.w.document.querySelectorAll('.delete-button').length,2);
  click('.grid [role=button]');
  assert.equal(by('.manager input').value, b);
  assert.equal(by('.manager .focus').dataset.code, b);
  click('.group-head .remove');
  click('.manager .save');
  assert.deepEqual(localPlan(f).tasks,[{ current:c,codes:[c] }]);
  click('.list [role=button]');
  click(item(c, '.remove'));
  click('.manager .save');
  assert.deepEqual(localPlan(f).tasks,[]);
  assert.match(listText(f), /还未选择课程/);
  assert.equal(f.calls.length, 0);
});

test('管理待选一次将多组试排变为首选，保留其余备选与原有提交参数，旧课表无法覆盖', async t => {
  const f = await timetableFixture(t, saved({}, { isCyclic: false }), w => {
    setupElectives(w);
    const vue = w.grablessonsVue;
    vue.courseList[3].KCH = vue.courseList[3].tcList[0].KCH = 'B00RW004';
    w.document.querySelectorAll('table')[3].querySelector('td').textContent = 'B00RW004';
  });
  const [a,b,c,d] = f.w.document.querySelectorAll('.add-course-button');
  for (const [first, second] of [[a,b],[c,d]]) {
    first.click();
    second.nextElementSibling.click();
    f.w.document.querySelector('#seu-alt-menu button').click();
  }
  const old = localPlan(f);
  f.open();
  const stale = new JSDOM('').window;
  t.after(() => stale.close());
  f.w.open = () => stale;
  f.open();
  const oldUI = managerUI(stale.document);
  oldUI.click('.manage-toggle');
  oldUI.click('.manager .item .remove');
  const {click, choose, by} = managerUI(f.doc);
  choose('.trials label:nth-of-type(1) select',1);
  choose('.trials label:nth-of-type(2) select',1);
  click('.manage-toggle');
  click('.manager .promote');
  assert.deepEqual(localPlan(f),old);
  assert.equal(by('.manager .save').disabled,false);
  click('.manager .save');
  const updated = localPlan(f);
  assert.deepEqual(updated.tasks,old.tasks.map(r=>({current:r.codes[1], codes:[...r.codes].reverse()})));
  assert.equal(f.calls.length,0);
  oldUI.click('.manager .save');
  assert.match(oldUI.by('.manager .error').textContent,/变化/);
  assert.deepEqual(localPlan(f),updated);
  oldUI.click('.manager .reload');
  assert.match(oldUI.by('.manager .item').textContent,/示例课乙/);
  start(f);
  await sleep(55);
  const adds=f.calls.filter(c=>c.path.endsWith('/add'));
  assert.equal(adds.length,1);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(adds[0].body)),
    {clazzId:'class-B00CX002', clazzType:'XGKC', secretVal:'private-B00CX002'});
});

test('管理待选只在手动读取时查询课程列表，分页后保持课程类别与任务，课程信息不含凭据', async t => {
  const f = await timetableFixture(t, saved({}), w => {
    w.grablessonsVue.menuData.menuList.push({teachingClassType:'TYKC'});
    const fetch=w.fetch;
    w.fetch=async (url, options)=>{
      await fetch(url,options);
      assert.ok(url.endsWith('/list'));
      const body=JSON.parse(options.body);
      assert.equal(body.teachingClassType,'TYKC');
      const seq=body.pageNumber === 1 ? '101' : '102';
      return response({total:21,rows:[{KCH:'B18M0040',KCM:'体育',tcList:[{...teacher,
        KXH:seq,TYXMMC:'网球课',JXBID:'class-'+seq,secretVal:'extra-secret'}]}]});
    };
  });
  f.open();
  const {click, choose, item, by} = managerUI(f.doc);
  click('.manage-toggle');
  choose('.pages select','TYKC');
  assert.equal(f.calls.length,0);
  click('.manager .fetch');
  await sleep(20);
  assert.match(by('.manager .item').textContent,/网球课/);
  click(item('B18M0040101','.add'));
  click('.pages .next');
  await sleep(20);
  choose(item('B18M0040102','.join'),0);
  click('.manager .save');
  assert.equal(localPlan(f).enrollDict.B18M0040101.courseType,'TYKC');
  assert.equal(localPlan(f).alternates.B18M0040102.sequence,'102');
  assert.deepEqual(f.calls.map(c=>JSON.parse(c.body).pageNumber),[1,2]);
  assert.doesNotMatch(f.doc.documentElement.outerHTML+f.w.localStorage.getItem('july'),/extra-secret|fixture-token/);
});

test('管理待选保留只读任务、其他轮次、无关输入和迟到回执，禁止暂停或待核实组被覆盖', async t => {
  const state = JSON.parse(saved({
    A01:storedCourse('paused',{classID:'pause',courseName:'暂停课'}),
    B01:storedCourse('unknown',{classID:'uncertain',courseName:'待核实课'}),
    C01:storedCourse('ready',{classID:'else',courseName:'旧轮次',courseBatch:'other'}),
  }));
  const f = await timetableFixture(t, JSON.stringify(state));
  f.open();
  const {click,by,item} = managerUI(f.doc);
  click('.manage-toggle');
  assert.equal(f.doc.querySelectorAll('.manager .lock').length,2);
  assert.equal(f.doc.querySelectorAll('.manager .item button').length,0);
  assert.doesNotMatch(by('.manager').textContent,/旧轮次/);
  const input = f.w.document.getElementById('seu-input-box');
  input.value='B09P000101 Z991234501';
  click('.catalog-tab');
  click(item('B09P000101','.add'));
  click('.save');
  assert.equal(input.value,'Z991234501');
  const updated=localPlan(f);
  assert.equal(updated.enrollDict.A01.status,'paused');
  assert.equal(updated.enrollDict.B01.status,'unknown');
  assert.equal(updated.enrollDict.C01.courseBatch,'other');
  assert.ok(updated.enrollDict.B09P000101);
  click(item('B09P000101','.remove'));
  pushResult(f.w, f.w.grablessonsVue.sock, 'uncertain');
  click('.save');
  assert.match(by('.manager .error').textContent,/变化/);
  assert.ok(!localPlan(f).enrollDict.B01);
  assert.ok(localPlan(f).enrollDict.B09P000101);
  assert.equal(f.calls.length,0);
});

test('管理待选重新载入也不会覆盖另一选课标签页保存的新列表', async t => {
  const f = await timetableFixture(t, saved({}), setupAlternates);
  buttonsFor(f, '01').click();
  f.open();
  const { click, by } = managerUI(f.doc);
  click('.manage-toggle');
  const external = JSON.stringify({ ...localPlan(f), tasks: [], enrollDict: {} });
  f.w.localStorage.setItem('july', external);
  click('.manager .reload');
  click('.manager .item .remove');
  click('.manager .save');
  assert.match(by('.manager .error').textContent, /其他页面/);
  assert.equal(f.w.localStorage.getItem('july'), external);
  assert.match(listText(f), /测试课程/);
  assert.equal(f.calls.length, 0);
});

test('管理待选调整三班优先级后保留未选中的相对顺序，刷新后仍按新顺序展示', async t => {
  const f = await timetableFixture(t, saved({}), setupAlternates);
  buttonsFor(f,'01').click();
  chooseBackup(f,'02');
  chooseBackup(f,'03');
  f.open();
  const { click, by, choose, item } = managerUI(f.doc);
  const [a,b,c] = ['01','02','03'].map(n => 'B09P0001' + n);
  choose('.trials select', 2);
  click('.manage-toggle');
  click('.manager .promote');
  assert.deepEqual([...f.doc.querySelectorAll('.manager .item')].map(el => el.dataset.code), [c,a,b]);
  click(item(b,'.up'));
  assert.equal(by('.trials select').value, '0');
  assert.equal(localPlan(f).tasks[0].current, a);
  click('.manager .save');
  const stored = f.w.localStorage.getItem('july');
  const restored = await timetableFixture(t, stored, setupAlternates);
  restored.open();
  assert.deepEqual(localPlan(restored).tasks, [{ current:c, codes:[c,b,a] }]);
  assert.match(restored.doc.querySelector('.trials select').selectedOptions[0].textContent, /首选.*03 班/);
  assert.equal(f.calls.length + restored.calls.length, 0);
});

test('管理待选主动批量采用已递补的当前班时，只有可编辑的组会改变首选', async t => {
  const item = (no, seq, state) => storedCourse(state, {
    classID: no + seq, courseNo: no, sequence: seq, courseName: no,
  });
  const state = JSON.parse(saved({
    A02: item('A', '02', 'ready'), B02: item('B', '02', 'paused'),
  }));
  state.alternates = { A01: item('A', '01', 'ready'), B01: item('B', '01', 'ready') };
  state.tasks = ['A', 'B'].map(n => ({ current:n + '02', codes:[n + '01', n + '02'] }));
  const f = await timetableFixture(t, JSON.stringify(state));
  f.open();
  const { click, by, choose } = managerUI(f.doc);
  click('.manage-toggle');
  choose('.trials label:nth-of-type(2) select', 0);
  assert.match(by('.manager .promote').textContent, /1 组/);
  click('.manager .promote');
  assert.deepEqual(localPlan(f).tasks, state.tasks);
  click('.manager .save');
  assert.deepEqual(localPlan(f).tasks, [{current:'A02', codes:['A02','A01']}, state.tasks[1]]);
  assert.equal(localPlan(f).enrollDict.B02.status, 'paused');
  assert.equal(f.calls.length, 0);
});

test('管理待选写入失败、切换轮次及关闭原页面时不改主列表', async t => {
  const f = await timetableFixture(t,saved({}),setupAlternates);
  buttonsFor(f,'01').click();
  f.open();
  const {click, by} = managerUI(f.doc);
  click('.manage-toggle');
  click('.manager .item .remove');
  const old=localPlan(f);
  const store=f.w.Storage.prototype.setItem;
  f.w.Storage.prototype.setItem=()=>{throw new Error('quota')};
  click('.manager .save');
  assert.match(by('.manager .error').textContent,/存储/);
  f.w.Storage.prototype.setItem=store;
  assert.deepEqual(localPlan(f),old);
  assert.match(listText(f), /测试课程/);
  f.w.grablessonsVue.lcParam.currentBatch.code='new';
  click('.manager .save');
  assert.match(by('.manager .error').textContent,/切换轮次/);
  f.w.grablessonsVue.lcParam.currentBatch.code='fixture-batch';
  f.w.dispatchEvent(new f.w.Event('pagehide'));
  click('.manager .save');
  assert.match(by('.manager .error').textContent,/原选课页/);
  assert.deepEqual(localPlan(f),old);
  assert.equal(f.calls.length,0);
});

function setupAlternates(w) {
  const c = w.grablessonsVue.courseList[0];
  const first = w.document.querySelector('.jxb-card');
  for (const sequence of ['02', '03']) {
    c.tcList.push({ ...teacher, KXH: sequence, SKJS: '同课' + sequence, secretVal: 'private-' + sequence, JXBID: 'class-' + sequence });
    const copy = first.cloneNode(true);
    copy.querySelector('.one-row').textContent = '[' + sequence + '] 同课' + sequence;
    first.parentElement.append(copy);
  }
}
const buttonsFor = (f, seq) => f.w.document.querySelector('[data-seu-course-code="B09P0001' + seq + '"]');
const chooseBackup = (f, seq, target = '01') => {
  buttonsFor(f, seq).nextElementSibling.click();
  f.w.document.querySelector('[data-seu-target="B09P0001' + target + '"]').click();
};
const localPlan = f => JSON.parse(f.w.localStorage.getItem('july'));
const details = f => [...f.w.document.querySelectorAll('#seu-list-wrap button')].find(b => b.textContent === '更多').click();
const editClick = (f, text, idx = 0) => [...f.w.document.querySelectorAll('.seu-temp button')].filter(b => b.textContent === text)[idx].click();

const labRows = () => ['01S01', '01S02'].map((KXH,i) => ({
  KXH, JXBID: 'private-lab-'+i, SKJS: '实验教师'+i, YPSJDD: '8-14周(双) 星期五 6-9节',
  secretVal: 'private-lab-secret', token: 'private-lab-token',
}));
async function labFixture(t, { open = true, stored, labs = () => response(labRows()), add } = {}) {
  const queries = [], sends = [];
  const f = await fixture('desktop', stored || saved({}, { isCyclic:false }), 'queued', w => {
    setupAlternates(w);
    w.grablessonsVue.courseList[0].tcList[0].hasTest = '1';
    w.grablessonsVue.lcParam.currentBatch.canSelect = open ? '1' : '0';
    const fetch = w.fetch, timer = w.setTimeout.bind(w);
    w.setTimeout = (fn,ms,...args) => timer(fn, ms === 1000 ? 8 : ms,...args);
    w.fetch = async (url, options) => {
      const params = Object.fromEntries(new URLSearchParams(options.body));
      if (url.endsWith('/test/list')) {
        queries.push(params);
        return labs(params, queries.length);
      }
      if (url.endsWith('/add')) {
        sends.push(params);
        if (add) return add(params, sends.length);
      }
      return fetch(url,options);
    };
  });
  t.after(() => f.w.close());
  const by = s => f.w.document.querySelector(s);
  const wait = async predicate => {
    for (let i=0;i<100;i++) {
      if (predicate()) return;
      await sleep(8);
    }
    assert.fail(listText(f)+' '+JSON.stringify(f.messages));
  };
  return Object.assign(f,{queries,sends,by,wait,openBatch(){f.w.grablessonsVue.lcParam.currentBatch.canSelect='1';}});
}

test('实验班从模拟课表添加，在课表页弹出并刷新实验时间，同时提示冲突',async t=>{
  const f=await labFixture(t);
  const pop=new JSDOM('').window;
  t.after(()=>pop.close());
  f.w.open=()=>pop;
  f.w.grablessonsVue.courseList[0].tcList[1].SKSJ=[{SKXQ:5,KSJC:7,JSJC:8,SKZCMC:'8-10周'}];
  f.by('#seu-timetable-button').click();
  const {click,by,item}=managerUI(pop.document);
  click('.manage-toggle');
  click(item('B09P000101','.add'));
  click(item('B09P000102','.add'));
  click('.save');
  await f.wait(()=>pop.document.querySelector('.seu-lab-confirm'));
  assert.equal(f.by('#seu-lab-picker'),null);
  click('[data-sequence="01S02"]');
  click('.seu-lab-confirm');
  await f.wait(()=>by('.grid').textContent.includes('01S02'));
  assert.match(by('.time-warning').textContent,/星期五.*8、10 周/);
  assert.match(f.by('.seu-time-warning').textContent,/01S02/);
  assert.equal(f.sends.length,0);
});

test('实验班可在未开选时手填，按编码添加的课程保留绑定并直接匹配',async t=>{
  const f=await labFixture(t,{open:false});
  const input=f.by('#seu-input-box');
  input.value='B09P000101';
  input.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter'}));
  await f.wait(()=>f.by('.delete-button'));
  details(f);
  f.by('.seu-edit-lab').click();
  await f.wait(()=>f.by('#seu-lab-picker input'));
  const manual=f.by('#seu-lab-picker input');
  manual.value='01s02';
  manual.dispatchEvent(new f.w.Event('input'));
  f.by('.seu-lab-confirm').click();
  await sleep(10);
  editClick(f,'保存');
  assert.equal(f.queries.length,0);
  f.openBatch();
  start(f);
  await f.wait(()=>f.sends.length);
  assert.equal(f.sends[0].testClazzId,'private-lab-1');
  pushResult(f.w);
});

test('实验班开选前只存默认号，开选后唯一匹配用实时 ID，301 保留组合并过滤错班推送', async t => {
  const f = await labFixture(t,{open:false,labs:()=>response(labRows().slice(0,1)),add:(_,n)=>({
    ok:true,status:200,json:async()=>n===1?{code:301,msg:'再次确认'}:{code:200,data:null}
  })});
  buttonsFor(f,'01').click();
  assert.equal(localPlan(f).enrollDict.B09P000101.lab.sequence,'01S01');
  assert.equal(f.queries.length,0);
  f.openBatch();
  start(f);
  await f.wait(()=>f.sends.length===2);
  assert.deepEqual(f.queries,[{clazzType:'TJKC',clazzId:teacher.JXBID}]);
  const form = {clazzType:'TJKC',clazzId:teacher.JXBID,secretVal:teacher.secretVal,testClazzId:'private-lab-0',needBook:''};
  assert.deepEqual(f.sends,[form,{...form,isConfirm:'1'}]);
  const push = id => f.w.grablessonsVue.sock.dispatchEvent(new f.w.MessageEvent('message',{
    data:JSON.stringify({code:200,data:{operationType:'1',clazzId:teacher.JXBID,testTeachingClassID:id}})
  }));
  push('wrong-lab');
  assert.match(listText(f),/排队中/);
  push('private-lab-0');
  assert.equal(localPlan(f).tasks.length,0);
});

test('实验班添加弹窗保存偏好，更多取消与保存分离，刷新不沿用旧 ID', async t => {
  const f=await labFixture(t);
  buttonsFor(f,'01').click();
  await f.wait(()=>f.by('.seu-lab-confirm'));
  assert.match(f.by('#seu-lab-picker').textContent,/实验教师1.*8-14周/);
  assert.equal(f.by('[aria-pressed="true"].seu-lab-choice').dataset.sequence,'01S01');
  f.by('.seu-lab-confirm').click();
  await sleep(10);
  for (const action of ['取消','保存']) {
    details(f);
    f.by('.seu-edit-lab').click();
    await f.wait(()=>f.by('.seu-lab-confirm'));
    f.by('[data-sequence="01S02"]').click();
    f.by('.seu-lab-confirm').click();
    await sleep(10);
    editClick(f,action);
    assert.equal(localPlan(f).enrollDict.B09P000101.lab.sequence,action==='取消'?'01S01':'01S02');
  }
  const stored=f.w.localStorage.getItem('july');
  assert.doesNotMatch(stored,/private-lab|secretVal|testClazzId/);
  const g=await labFixture(t,{stored,labs:()=>response(labRows().map(row=>({...row,JXBID:row.KXH+'-updated'})))});
  assert.equal(g.queries.length,0);
  assert.match(listText(g),/01S02/);
  start(g);
  await g.wait(()=>g.sends.length);
  assert.equal(g.sends[0].testClazzId,'01S02-updated');
  pushResult(g.w);
});

test('实验班选择期间普通任务继续，手动选择后仅恢复对应理论班',async t=>{
  const f=await labFixture(t,{open:false});
  buttonsFor(f,'01').click();
  buttonsFor(f,'02').click();
  f.openBatch();
  start(f);
  await f.wait(()=>f.sends.length===1 && f.by('.seu-lab-confirm'));
  assert.equal(f.sends[0].clazzId,'class-02');
  assert.equal(f.sends[0].testClazzId,undefined);
  pushResult(f.w,undefined,'class-02');
  f.by('[data-sequence="01S02"]').click();
  f.by('.seu-lab-confirm').click();
  await f.wait(()=>f.sends.length===2);
  assert.equal(f.sends[1].testClazzId,'private-lab-1');
  pushResult(f.w);
  assert.equal(localPlan(f).tasks.length,0);
});

test('实验班取名单期间停止、切轮次或取消选择均不提交，迟到名单不能重启任务',async t=>{
  for (const mode of ['stop','batch','cancel','stopDialog']) {
    let resolve;
    const f=await labFixture(t,{open:false,labs:()=>new Promise(r=>{resolve=r;})});
    buttonsFor(f,'01').click();
    f.openBatch();
    start(f);
    await f.wait(()=>resolve);
    if (mode==='stop') stop(f);
    if (mode==='batch') f.w.grablessonsVue.lcParam.currentBatch.code='other';
    resolve(response(labRows()));
    if (mode==='cancel'||mode==='stopDialog') {
      await f.wait(()=>f.by('#seu-lab-picker'));
      f.by('#seu-lab-picker footer button:nth-child('+(mode==='cancel'?2:1)+')').click();
    }
    await f.wait(()=>!f.by('#seu-enroll-button').disabled);
    assert.equal(f.sends.length,0);
    assert.equal(f.by('#seu-lab-picker'),null);
    assert.equal(localPlan(f).enrollDict.B09P000101.status,'ready');
  }
});

const labRejection = msg => ({ok:true, status:200, json:async()=>({code:500,data:null,msg})});
test('忽略旧轮数，三班组持续循环 ABC，独立任务同时继续，手动停止生效',async t=>{
  const f=await labFixture(t,{open:false, stored:saved({}, {isCyclic:true,cycleCount:2,isAsync:true,isGrouped:true,groupSize:2}),
    labs:({clazzId},n)=>response([{...labRows()[0],JXBID:clazzId+'-lab-'+n,XKSM:'1'}]),
    add:()=>labRejection('课容量不足')});
  const row=f.w.grablessonsVue.courseList[0];
  row.tcList.forEach(c=>c.hasTest='1');
  buttonsFor(f,'01').click();
  chooseBackup(f,'02');
  chooseBackup(f,'03');
  f.w.grablessonsVue.courseList.push({KCH:'B09P0002',KCM:'独立',tcList:[{...teacher,JXBID:'single'}]});
  const input=f.by('#seu-input-box');
  input.value='B09P000201';
  input.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter'}));
  await f.wait(()=>localPlan(f).tasks.length===2);
  assert.equal(Object.hasOwn(localPlan(f).settings.mode,'cycleCount'),false);
  f.openBatch();
  start(f);
  await f.wait(()=>f.sends.filter(s=>s.testClazzId).length>=10);
  stop(f);
  await f.wait(()=>!f.by('#seu-enroll-button').disabled);
  const abc=[teacher.JXBID,'class-02','class-03'];
  const sent=f.sends.filter(s=>s.clazzId!=='single').map(s=>s.clazzId);
  assert.deepEqual(sent,sent.map((_,i)=>abc[i%3]));
  assert.ok(f.sends.filter(s=>s.clazzId==='single').length>=10);
  assert.deepEqual(f.sends.filter(s=>s.testClazzId).map(s=>s.testClazzId),f.queries.map((q,i)=>q.clazzId+'-lab-'+(i+1)));
  assert.equal(localPlan(f).tasks[0].current,'B09P00010'+(sent.length%3+1));
});

test('循环只尝试原绑定，名单满员、普通失败或混合原因不授权递补，入队后不再发送',async t=>{
  const f=await labFixture(t,{open:false, stored:saved({}, {isCyclic:true}),
    labs:()=>response([{...labRows()[0],SFYM:'1'},labRows()[1]]),
    add:(_,n)=>n===1?labRejection('普通失败'):n===2?labRejection('实验班容量不足或时间冲突'):response(null)});
  buttonsFor(f,'01').click();
  chooseBackup(f,'02');
  f.openBatch();
  start(f);
  await f.wait(()=>listText(f).includes('排队中'));
  await sleep(40);
  assert.equal(f.sends.length,3);
  assert.ok(f.sends.every(s=>s.clazzId===teacher.JXBID && s.testClazzId==='private-lab-0'));
  assert.equal(f.by('#seu-lab-picker'),null);
  pushResult(f.w);
  await f.wait(()=>localPlan(f).tasks.length===0);
});

test('循环模式下单个实验班容量不足持续重试，手动停止可结束',async t=>{
  const f=await labFixture(t,{open:false, stored:saved({}, {isCyclic:true}),
    labs:()=>response([{...labRows()[0],BKXYY:'课容量不足'}]),add:()=>labRejection('实验班容量不足')});
  buttonsFor(f,'01').click();
  f.openBatch();
  start(f);
  await f.wait(()=>f.sends.length>=3);
  stop(f);
  await f.wait(()=>!f.by('#seu-enroll-button').disabled);
  const count=f.sends.length;
  await sleep(40);
  assert.equal(f.sends.length,count);
  assert.ok(f.sends.every(s=>s.testClazzId==='private-lab-0'));
  assert.equal(localPlan(f).tasks.length,1);
});

test('实验班容量不足与冲突、限制或其他原因同时存在，循环也不发送',async t=>{
  for(const extra of [{SFCT:'1'},{SFXZXK:1},{BKXYY:'选课限制'},{BKXYY:'课容量不足或时间冲突'}]){
    const f=await labFixture(t,{open:false, stored:saved({}, {isCyclic:true,cycleCount:2}),
      labs:()=>response([{...labRows()[0],SFYM:'1',...extra}])});
    buttonsFor(f,'01').click();
    chooseBackup(f,'02');
    f.openBatch();
    start(f);
    await f.wait(()=>!f.by('#seu-enroll-button').disabled);
    assert.deepEqual(f.sends,[]);
    assert.equal(localPlan(f).tasks[0].current,'B09P000101');
  }
});

test('实验班名单、限制或冲突不能触发递补，失配也不回退到第一个实验班',async t=>{
  const [first,second]=labRows();
  for(const rows of [[],[first,first],[{...first,JXBID:''}],[{...first,KCH:'OTHER'}],
    [{...second,SKJS:''}], ...['SFCT','SFYM','SFXZXK','XKSM'].map(key=>[{...first,[key]:'1',SKJS:''}])]) {
    const f=await labFixture(t,{open:false,labs:()=>response(rows)});
    buttonsFor(f,'01').click();
    chooseBackup(f,'02');
    f.openBatch();
    start(f);
    await f.wait(()=>!f.by('#seu-enroll-button').disabled);
    assert.deepEqual(f.sends,[]);
    assert.equal(localPlan(f).tasks[0].current,'B09P000101');
    assert.match(listText(f),/实验班/);
  }
});

test('课表试排只影响当前预览，切换后仍按原顺序提交，未排课、冲突和打印同步更新', async t => {
  const f = await timetableFixture(t, saved({}, { isCyclic: false }), w => {
    setupAlternates(w);
    const [one, two, three] = w.grablessonsVue.courseList[0].tcList;
    one.SKSJ = [{ SKXQ: '1', KSJC: 1, JSJC: 2, SKZC: '11' }];
    two.SKSJ = [{ SKXQ: '1', KSJC: 2, JSJC: 3, SKZC: '0111' }];
    three.SKSJ = [{ SKXQ: '1', KSJC: 3, JSJC: 4, SKZC: '011' }];
  });
  buttonsFor(f, '01').click();
  chooseBackup(f, '02');
  buttonsFor(f, '03').click();
  const stored = f.w.localStorage.getItem('july');
  f.open();
  const grid = f.doc.querySelector('.grid');
  const trial = f.doc.querySelector('.trials select');
  assert.match(grid.textContent, /测试课程-01/);
  assert.doesNotMatch(grid.textContent, /测试课程-02/);
  assert.equal(grid.querySelectorAll('.conflict').length, 0);
  assert.equal(f.doc.querySelector('[aria-label="选择教学周"]').options.length, 5);
  f.select(2);
  trial.value = '1';
  trial.dispatchEvent(new f.preview.Event('change'));
  assert.equal(f.doc.querySelector('[aria-label="选择教学周"]').value, '2');
  assert.doesNotMatch(grid.textContent, /测试课程-01/);
  assert.match(grid.textContent, /测试课程-02/);
  assert.equal(grid.querySelectorAll('.conflict').length, 2);
  let printed = '';
  f.preview.print = () => { printed = f.doc.querySelector('.toolbar small').textContent; };
  f.doc.querySelector('.toolbar button').click();
  assert.match(printed, /第 2 周.*含试排/);
  f.doc.querySelector('.trials button').click();
  assert.equal(trial.value, '0');
  assert.equal(grid.querySelectorAll('.conflict').length, 0);
  trial.value = '1';
  trial.dispatchEvent(new f.preview.Event('change'));
  assert.equal(f.w.localStorage.getItem('july'), stored);
  assert.equal(f.calls.length, 0);
  start(f);
  await sleep(60);
  const adds = f.calls.filter(c => c.path.endsWith('/add'));
  assert.equal(adds.length, 1);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(adds[0].body)),
    { clazzType: 'TJKC', clazzId: teacher.JXBID, secretVal: teacher.secretVal });
  assert.match(grid.textContent, /测试课程-02/);
  assert.doesNotMatch(f.doc.documentElement.outerHTML, /private-|fixture-secret|fixture-token/);
});

test('恢复 3.6.0 备选和 3.5.3 课表数据，已递补的组从当前班开始试排', async t => {
  const plan = JSON.parse(saved({
    B18M004002: storedCourse('paused', {
      courseType: 'TYKC', classID: 'p2', courseNo: 'B18M0040', courseName: '体育', sequence: '02',
      projectName: '网球', meetings: [{ day: 2, start: 1, end: 2, mask: '11' }],
    }),
    D123456701: storedCourse('ready', {
      classID: 'previous', courseName: '旧版课程', number: 'D1234567', section: '01',
    }),
  }));
  plan.version = 360;
  plan.alternates = { B18M004001: storedCourse('ready', {
    courseType: 'TYKC', classID: 'p1', courseNo: 'B18M0040', courseName: '体育', sequence: '01', projectName: '篮球',
  }) };
  plan.tasks = [{ current: 'B18M004002', codes: ['B18M004001', 'B18M004002'] }];
  const f = await timetableFixture(t, JSON.stringify(plan));
  f.open();
  const trial = f.doc.querySelector('.trials select');
  const grid = f.doc.querySelector('.grid');
  const list = f.doc.querySelector('.list');
  assert.equal(trial.value, '1');
  assert.match(grid.textContent, /网球-02/);
  assert.match(list.textContent, /D1234567旧版课程-01/);
  assert.doesNotMatch(list.textContent, /篮球/);
  trial.value = '0';
  trial.dispatchEvent(new f.preview.Event('change'));
  assert.doesNotMatch(grid.textContent, /网球/);
  assert.match(list.textContent, /篮球-01/);
  f.doc.querySelector('.trials button').click();
  assert.equal(trial.value, '1');
  assert.doesNotMatch(list.textContent, /篮球/);
  assert.equal(localPlan(f).tasks[0].current, 'B18M004002');
  assert.equal(f.calls.length, 0);
});

test('实际安装包按 TJKC 抓包结构直接换班，业务成功后等待无请求编号的推送', async () => {
  const f = await fixture('desktop', saved({}, { isCyclic: false }), 'queued', w => {
    setupAlternates(w);
    const timer = w.setTimeout.bind(w);
    w.setTimeout = (fn, ms, ...args) => timer(fn, ms === 1000 ? 12 : ms, ...args);
  });
  try {
    const fetch = f.w.fetch;
    f.w.fetch = async (url, options) => {
      const result = await fetch(url, options);
      if (!url.endsWith('/add')) return result;
      const first = new URLSearchParams(options.body).get('clazzId') === teacher.JXBID;
      return {ok:true,status:200,url,redirected:false,json:async()=>first ?
        {code:500,msg:'课容量已满',data:null} : {code:200,msg:'操作成功',data:null}};
    };
    buttonsFor(f,'01').click();
    chooseBackup(f,'02');
    chooseBackup(f,'03');
    start(f);
    for (let i=0; i<80 && !listText(f).includes('排队中'); i++) await sleep(10);
    assert.match(listText(f), /排队中/);
    assert.equal(localPlan(f).tasks[0].current,'B09P000102');
    assert.deepEqual(f.calls.filter(c => c.path.endsWith('/add')).map(c => Object.fromEntries(new URLSearchParams(c.body))), [
      {clazzType:'TJKC',clazzId:teacher.JXBID,secretVal:teacher.secretVal},
      {clazzType:'TJKC',clazzId:'class-02',secretVal:'private-02'},
    ]);
    const push = clazzId => f.w.grablessonsVue.sock.dispatchEvent(new f.w.MessageEvent('message',
      { data:JSON.stringify({ code:200,msg:'选课成功',data:{clazzId,operationType:'1',YXRS:103} }) }));
    push(teacher.JXBID);
    assert.equal(localPlan(f).tasks[0].current,'B09P000102');
    push('class-02');
    assert.deepEqual(localPlan(f).tasks,[]);
    assert.equal(f.calls.filter(c=>c.path.endsWith('/add')).length,2);
  } finally { f.w.close(); }
});

test('重定向、切换批次、手动停止后的迟到满员响应不能驱动下一班', async () => {
  for (const action of ['redirect','batch','stop']) {
    const f = await fixture('mobile',saved({}, { isCyclic:false }),'queued',setupAlternates);
    try {
      const fetch = f.w.fetch;
      let release;
      f.w.fetch = async (url,options) => {
        const result = await fetch(url, options);
        if (!url.endsWith('/add')) return result;
        return new Promise(resolve => {
          release = () => resolve({ok:true,status:200,url,redirected:action === 'redirect',
            json:async()=>({code:500,msg:'课容量已满',data:null})});
        });
      };
      buttonsFor(f,'01').click();
      chooseBackup(f,'02');
      start(f);
      for (let i=0; i<60 && !release; i++) await sleep(10);
      if (action === 'batch') f.w.grablessonsVue.lcParam.currentBatch.code = 'other';
      if (action === 'stop') stop(f);
      release();
      await sleep(45);
      assert.equal(localPlan(f).tasks[0].current, 'B09P000101',action);
      assert.equal(f.calls.filter(c=>c.path.endsWith('/add')).length,1);
      if (action === 'stop') assert.match(listText(f), /已暂停/);
    } finally { f.w.close(); }
  }
});

function setupElectives(w) {
  const vue = w.grablessonsVue;
  vue.teachingClassType = 'XGKC';
  vue.menuData.menuList.push({ teachingClassType: 'XGKC' });
  const ids = ['B00CX001', 'B00CX002', 'B00RW003', 'B00CX004'];
  const mobile = !!w.document.querySelector('.el-collapse-item');
  const host = w.document.getElementById('xsxkapp');
  host.innerHTML = ids.map(id => mobile ?
    `<div class="el-collapse-item"><div class="el-collapse-item__header">${id}</div>${card}</div>` :
    `<table><tbody><tr><td>${id}</td></tr><tr><td class="el-table__expanded-cell">${card}</td></tr></tbody></table>`
  ).join('');
  vue.courseList = ids.map((KCH, i) => {
    const row = { ...teacher, KCH, KCM: '示例课' + '甲乙丙丁'[i], JXBID: 'class-' + KCH, secretVal: 'private-' + KCH };
    return mobile ? row : { KCH, KCM: row.KCM, tcList: [row] };
  });
}

test('模拟课表能区分同类通选课，每组只显示所试排的课程', async t => {
  const f = await timetableFixture(t, saved({}), setupElectives);
  const [a, b, other] = f.w.document.querySelectorAll('.add-course-button');
  a.click();
  b.nextElementSibling.click();
  f.w.document.querySelector('#seu-alt-menu button').click();
  other.click();
  f.open();
  const trial = f.doc.querySelector('.trials select');
  assert.deepEqual([...trial.options].map(o => o.textContent.match(/B00\w+/)[0]), ['B00CX001', 'B00CX002']);
  const list = f.doc.querySelector('.list');
  assert.match(list.textContent, /示例课甲.*示例课丙/);
  assert.doesNotMatch(list.textContent, /示例课乙/);
  trial.value = '1';
  trial.dispatchEvent(new f.preview.Event('change'));
  assert.match(list.textContent, /示例课乙.*示例课丙/);
  assert.doesNotMatch(list.textContent, /示例课甲/);
  assert.equal(localPlan(f).tasks[0].current, 'B00CX00101');
  assert.equal(f.calls.length, 0);
});

for (const layout of ['mobile', 'desktop']) test(layout + '：通选课同班号和同教师能按课程号手动合组、重排及刷新', async () => {
  const f = await fixture(layout, saved({}, { isCyclic: false }), 'queued', setupElectives);
  let restored;
  try {
    const doc = f.w.document;
    const [a, b, other, d] = doc.querySelectorAll('.add-course-button');
    assert.equal(doc.querySelectorAll('.seu-alt-toggle').length, 0);
    a.click();
    assert.equal(other.nextElementSibling, null);
    b.click();
    assert.equal(localPlan(f).tasks.length, 2);
    d.nextElementSibling.click();
    const choices = [...doc.querySelectorAll('#seu-alt-menu button')];
    assert.equal(choices.length, 2);
    assert.match(choices[0].textContent, /B00CX001 示例课甲 \[01\]/);
    assert.match(choices[1].textContent, /B00CX002 示例课乙 \[01\]/);
    choices[0].click();
    assert.equal(other.nextElementSibling, null);
    other.click();
    details(f);
    const select = doc.querySelector('#seu-alt-edit select');
    assert.deepEqual([...select.options].map(o => o.value), ['', 'B00CX00201']);
    select.value = 'B00CX00201';
    select.dispatchEvent(new f.w.Event('change'));
    editClick(f, '↑', 1);
    editClick(f, '保存');
    const groups = [{ current: 'B00CX00401', codes: ['B00CX00401', 'B00CX00101', 'B00CX00201'] },
      { current: 'B00RW00301', codes: ['B00RW00301'] }];
    assert.deepEqual(localPlan(f).tasks, groups);
    assert.match(listText(f), /示例课丁 B00CX004 \[01\] \+2/);
    assert.equal(f.calls.length, 0);
    assert.doesNotMatch(f.w.localStorage.getItem('july'), /private-|fixture-token/);
    restored = await fixture(layout, f.w.localStorage.getItem('july'), 'queued', setupElectives);
    assert.deepEqual(localPlan(restored).tasks, groups);
    assert.equal(restored.calls.length, 0);
    start(restored);
    await sleep(45);
    const adds = restored.calls.filter(c => c.path.endsWith('/add'));
    assert.equal(adds.length, 1);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(adds[0].body)),
      { clazzType: 'XGKC', clazzId: 'class-B00CX004', secretVal: 'private-B00CX004' });
    stop(restored);
    await sleep(15);
  } finally { f.w.close(); restored?.w.close(); }
});

for (const delayed of [false, true]) test('通选课核实显示实际已选的备选课程，保留未入组同类课程的独立性 / ' + (delayed ? '排队超时' : '启动时'), async () => {
  const f = await fixture('desktop', saved({}, { isCyclic: false }), 'queued', w => {
    setupElectives(w);
    const timer = w.setTimeout.bind(w);
    w.setTimeout = (fn, ms, ...args) => timer(fn, ms === 20000 ? 20 : ms, ...args);
  });
  try {
    const [a, b] = f.w.document.querySelectorAll('.add-course-button');
    a.click();
    b.nextElementSibling.click();
    f.w.document.querySelector('#seu-alt-menu button').click();
    let checks = 0;
    const fetch = f.w.fetch;
    f.w.fetch = async (url, options) => {
      const result = await fetch(url, options);
      if (!url.endsWith('/select')) return result;
      if (delayed && checks++ === 0) return response([{ JXBID: 'class-B00CX004' }]);
      return response([{ JXBID: 'class-B00CX002' }]);
    };
    start(f);
    await sleep(110);
    assert.deepEqual(localPlan(f).tasks, []);
    assert.equal(f.calls.filter(c => c.path.endsWith('/add')).length, delayed ? 1 : 0);
    assert.match(f.messages.at(-1).message, /示例课乙 B00CX002/);
    assert.doesNotMatch(f.messages.at(-1).message, /示例课甲/);
  } finally { f.w.close(); }
});

test('恢复期间收到成功回执后，后到的搜索结果不应复活本组任何教学班', async () => {
  const state = JSON.parse(saved({ B09P000101: storedCourse('unknown', { courseNo: 'B09P0001', sequence: '01' }) }, { enableSearch: true }));
  state.tasks = [{ current: 'B09P000101', codes: ['B09P000101', 'B09P000102'] }];
  state.alternates = { B09P000102: storedCourse('ready', { courseNo: 'B09P0001', sequence: '02', classID: 'class-02' }) };
  let finish;
  const f = await fixture('mobile', JSON.stringify(state), 'queued', w => {
    setupAlternates(w);
    const vue = w.grablessonsVue, rows = vue.courseList;
    vue.courseList = [];
    const timer = w.setTimeout.bind(w);
    w.setTimeout = (fn, ms, ...args) => timer(fn, ms === 1000 ? 1 : ms, ...args);
    w.fetch = () => new Promise(resolve => { finish = () => resolve(response({ rows, total: 1 })); });
  });
  try {
    pushResult(f.w);
    assert.equal(localPlan(f).tasks.length, 0);
    finish();
    await sleep(35);
    assert.deepEqual(localPlan(f).tasks, []);
    assert.deepEqual(localPlan(f).alternates, {});
    assert.equal(f.w.document.getElementById('seu-input-box').value, '');
  } finally { f.w.close(); }
});

test('同课默认独立，通过下拉指定归属，重复点击不会把备选变成独立任务', async () => {
  const f = await fixture('desktop', saved({}), 'queued', setupAlternates);
  try {
    assert.equal(f.w.document.querySelectorAll('.seu-alt-toggle').length, 0);
    buttonsFor(f, '01').click();
    buttonsFor(f, '02').click();
    assert.equal(localPlan(f).tasks.length, 2);
    buttonsFor(f, '03').nextElementSibling.click();
    assert.equal(f.w.document.querySelectorAll('#seu-alt-menu button').length, 2);
    f.w.document.querySelector('[data-seu-target="B09P000102"]').click();
    buttonsFor(f, '03').click();
    assert.deepEqual(localPlan(f).tasks.map(t => t.codes), [['B09P000101'], ['B09P000102', 'B09P000103']]);
    assert.equal(f.w.document.querySelectorAll('.delete-button').length, 2);
    assert.match(listText(f), /\+1/);
    assert.equal(f.calls.length, 0);
    assert.doesNotMatch(f.w.localStorage.getItem('july'), /private-|fixture-secret|fixture-token/);
  } finally { f.w.close(); }
});

test('更多支持取消、调整首选、独立和转入已有班，刷新保留顺序和单个任务，删除整组', async () => {
  const f = await fixture('mobile', saved({}), 'queued', setupAlternates);
  let restored;
  try {
    buttonsFor(f, '01').click();
    chooseBackup(f, '02');
    buttonsFor(f, '03').click();
    const before = localPlan(f).tasks;
    details(f);
    editClick(f, '↑', 1);
    editClick(f, '取消');
    assert.deepEqual(localPlan(f).tasks, before);
    details(f);
    editClick(f, '↑', 1);
    const field = f.w.document.querySelector('#seu-alt-edit select');
    field.value = 'B09P000103';
    field.dispatchEvent(new f.w.Event('change'));
    editClick(f, '保存');
    const primary = 'B09P000102';
    assert.deepEqual(localPlan(f).tasks, [{ current: primary, codes: [primary, 'B09P000101', 'B09P000103'] }]);
    restored = await fixture('mobile', f.w.localStorage.getItem('july'), 'queued', setupAlternates);
    assert.deepEqual(localPlan(restored).tasks, localPlan(f).tasks);
    assert.match(listText(restored), /\[02\] \+2/);
    details(restored);
    editClick(restored, '独立', 2);
    editClick(restored, '保存');
    assert.equal(localPlan(restored).tasks.length, 2);
    restored.w.document.querySelector('.delete-button').click();
    assert.deepEqual(Object.keys(localPlan(restored).enrollDict), ['B09P000103']);
    assert.deepEqual(localPlan(restored).alternates, {});
    assert.equal(restored.calls.length, 0);
  } finally { f.w.close(); restored?.w.close(); }
});

test('校园脚本不接受模拟协议，已选备选班使整组结束且不再提交', async () => {
  const f = await fixture('desktop', saved({}, { isCyclic: false }), 'queued', setupAlternates);
  try {
    assert.doesNotMatch(script, /DEMO_FULL|previewStorage|previewOrigin/);
    buttonsFor(f, '01').click();
    chooseBackup(f, '02');
    start(f);
    await sleep(30);
    assert.ok(buttonsFor(f, '03').disabled);
    const vue = f.w.grablessonsVue;
    vue.sock.dispatchEvent(new f.w.MessageEvent('message', { data: JSON.stringify({
      code: 'DEMO_FULL', msg: '容量已满', data: { operationType: '1', batchId: 'fixture-batch',
        clazzId: teacher.JXBID, SFYM: '1', requestId: 'demo', final: true },
    }) }));
    await sleep(15);
    assert.equal(localPlan(f).tasks[0].current, 'B09P000101');
    stop(f);
    await sleep(15);
    const fetch = f.w.fetch;
    f.w.fetch = async (url, options) => { await fetch(url, options); return response([{ JXBID: 'class-02' }]); };
    start(f);
    await sleep(20);
    assert.deepEqual(localPlan(f).tasks, []);
    assert.equal(f.calls.filter(x => x.path.endsWith('/add')).length, 1);
  } finally { f.w.close(); }
});

test('待核实按间隔自动查询，其他课程继续；已选列表迟到时无需弹窗或再次开始', async () => {
  const f = await fixture('mobile', saved({ B09P000101: storedCourse('unknown') }, { isCyclic: false }), 'queued', w => {
    setupAlternates(w);
    const original = w.setTimeout.bind(w);
    w.setTimeout = (fn, ms, ...args) => original(fn, ms === 2000 ? 85 : ms, ...args);
  });
  try {
    const fetch = f.w.fetch;
    let checks = 0, prompts = 0;
    f.w.grablessonsVue.$confirm = async () => { prompts++; };
    f.w.fetch = async (url, options) => {
      const outcome = await fetch(url, options);
      if (url.endsWith('/select') && ++checks >= 2) return response([{ JXBID: teacher.JXBID }]);
      return outcome;
    };
    buttonsFor(f, '02').click();
    start(f);
    await sleep(200);
    assert.equal(prompts, 0);
    assert.equal(localPlan(f).enrollDict.B09P000101, undefined);
    assert.deepEqual(f.calls.filter(c => c.path.endsWith('/add')).map(c => new URLSearchParams(c.body).get('clazzId')), ['class-02']);
    stop(f);
    await sleep(15);
  } finally { f.w.close(); }
});
