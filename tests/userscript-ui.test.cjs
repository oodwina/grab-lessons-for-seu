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
  test('对比 3.5.0 的请求、超时与结果处理 / ' + scenario, async () => {
    const old = await trace(baseline, scenario);
    const current = await trace(script, scenario);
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
  const [old, current] = await Promise.all([trace(baseline, 'restart'), trace(script, 'restart')]);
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

test('旧版待核实可取消或确认恢复，确认后再查一次已选', async () => {
  const f = await fixture('mobile', saved({ B09P000101: storedCourse('unknown') }), 'queued');
  try {
    let confirms = 0;
    f.w.grablessonsVue.$confirm = async () => { if (++confirms === 1) throw new Error('cancel'); };
    start(f);
    await sleep(15);
    assert.match(listText(f), /待核实/);
    assert.equal(f.calls.length, 1);
    start(f);
    await sleep(20);
    assert.equal(confirms, 2);
    assert.deepEqual(f.calls.map(c => c.path.split('/').at(-1)), ['select', 'select', 'select', 'add']);
    assert.match(listText(f), /排队中/);
    stop(f);
    await sleep(10);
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

test('沿用原版的志愿轮次、实验班与教材处理', async () => {
  const f = await fixture('mobile', undefined, 'queued', w => {
    w.grablessonsVue.courseList[0].tcList[0].hasTest = '1';
  });
  try {
    f.w.document.querySelector('.add-course-button').click();
    const vue = f.w.grablessonsVue;
    const batch = vue.lcParam.currentBatch;
    vue.lcParam.currentBatch = { ...batch, typeCode: '01' };
    start(f);
    await sleep(10);
    assert.equal(f.calls.length, 0);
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
    assert.equal(f.messages.filter(m => /实验班或教材/.test(m.message)).length, 2);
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
    assert.match(script, /\/\/ @author\s+july, nada\s/);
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
    B: storedCourse('ready', { courseName: '待排课' }),
    C: storedCourse('ready', { courseName: '异常课', meetings: [{ day: 1, start: 4, end: 14 }] }),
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
