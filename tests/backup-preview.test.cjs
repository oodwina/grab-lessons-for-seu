const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { version } = require('../package.json');
const page = fs.readFileSync(path.join(__dirname, '..', `备选教学班离线验收-${version}.html`), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function preview(run, config = {}) {
  const errors = [];
  const vc = new VirtualConsole().on('jsdomError', err => errors.push(err.message));
  const fixture = new JSDOM(page, {
    url: 'file:///D:/preview.html' + (config.group ? '?example=' + config.group : ''), runScripts: 'dangerously', virtualConsole: vc,
    beforeParse(w) {
      const timer = w.setTimeout.bind(w);
      w.setTimeout = (fn, ms, ...args) => timer(fn, ms === 1000 ? 12 :
        (config.timeout && (ms === 20000 || ms === 2000) ? 80 : ms), ...args);
    },
  });
  const w = fixture.window;
  const el = selector => w.document.querySelector(selector);
  const click = selector => el(selector).click();
  const actions = {
    w, el, click, state: () => JSON.parse(w.previewStorage.getItem('july')),
    reply: kind => click('[data-reply="' + kind + '"]'),
    async waitFor(predicate) {
      for (let i = 0; i < 160; i++) {
        if (predicate()) return;
        await sleep(12);
      }
      assert.fail('未达到预期状态 ' + el('#result').textContent + ', ' + el('#notice').textContent);
    },
  };
  try {
    assert.match(el('meta[http-equiv]').content, /connect-src 'none'/);
    assert.equal(w.document.querySelectorAll('script[src], iframe, img').length, 0);
    assert.equal(w.document.querySelectorAll('.add-course-button').length, config.group === 'PAIR' ? 4 : 3);
    if (config.labFull) click('#labFull');
    click('#preset');
    assert.equal(actions.state().tasks[0].codes.length, config.group && config.group !== 'LAB' ? 2 : 3);
    if (config.once) {
      click('#seu-settings-stop-button');
      click('#single-cycle');
      el('.seu-temp').lastElementChild.lastElementChild.click();
      assert.equal(actions.state().settings.mode.isCyclic, false);
    }
    if (!config.previewOnly) {
      click('#seu-enroll-button');
      await actions.waitFor(() => el('#result').textContent.includes('R001'));
    }
    await run(actions);
    assert.deepEqual(errors, []);
  } finally { w.close(); }
}
test('实验班名单持续满员时仍按 A B C A B C A 提交组合，成功即停', async () => {
  await preview(async ({ el, click, state, reply, waitFor }) => {
    const pairs = ['01 + 实验 01S02','02 + 实验 01S01','03 + 实验 01S02'];
    for (const pair of pairs) {
      await waitFor(() => el('#seu-lab-picker'));
      const seq = pair.slice(-5);
      click('[data-sequence="' + seq + '"]');
      assert.equal(el('.seu-lab-confirm').disabled,false);
      assert.match(el('.seu-lab-choice').textContent,/容量不足/);
      click('.seu-lab-confirm');
      await sleep(5);
    }
    click('#seu-enroll-button');
    for (let i=0;i<7;i++) {
      const pair = pairs[i%3];
      await waitFor(() => el('#result').textContent.includes('R00'+(i+1)));
      assert.ok(el('#result').textContent.includes('理论 ' + pair));
      assert.equal(state().tasks[0].current,'B6210061'+pair.slice(0,2));
      assert.equal(el('#activeRequest').options.length,1);
      reply(i === 6 ? 'success' : i%2 ? 'full' : 'labFull');
    }
    await waitFor(() => state().tasks.length === 0 && !el('#seu-enroll-button').disabled);
    assert.match(el('#counts').textContent,/模拟提交 7 次/);
  },{group:'LAB', previewOnly:true, labFull:true});
});

test('实验班随理论班递补，试排的教师与时间同步切换，实验班不占任务或备选位', async () => {
  await preview(async ({ w, el, click, state, reply, waitFor }) => {
    for (const seq of ['01','02','03']) {
      await waitFor(() => el('#seu-lab-picker'));
      assert.match(el('#seu-lab-picker').textContent, new RegExp('理论班 ' + seq));
      assert.match(el('#seu-lab-picker').textContent, /星期五.*6-9节/);
      if (seq === '01') click('[data-sequence="01S02"]');
      click('.seu-lab-confirm');
      await sleep(5);
    }
    assert.equal(state().tasks.length,1);
    assert.equal(state().enrollDict.B621006101.lab.sequence,'01S02');
    assert.equal(state().alternates.B621006102.lab.sequence,'01S01');
    assert.doesNotMatch(JSON.stringify(state()),/-lab-|secretVal|testClazzId/);
    const pop = new JSDOM('').window;
    w.open = () => pop;
    try {
      click('#seu-timetable-button');
      const trial = pop.document.querySelector('.trials select');
      assert.equal(trial.options.length,3);
      const grid = pop.document.querySelector('.grid');
      assert.match(grid.textContent,/实验）-01S02[\s\S]*林助教/);
      trial.value='1';
      trial.dispatchEvent(new pop.Event('change'));
      assert.match(grid.textContent,/实验）-01S01[\s\S]*宋老师/);
      assert.doesNotMatch(grid.textContent,/01S02/);
    } finally { pop.close(); }
    click('#seu-enroll-button');
    await waitFor(() => el('#result').textContent.includes('理论 01 + 实验 01S02'));
    reply('conflict');
    await waitFor(() => el('#result').textContent.includes('R002'));
    assert.match(el('#result').textContent,/理论 01 \+ 实验 01S02/);
    reply('full');
    await waitFor(() => el('#result').textContent.includes('理论 02 + 实验 01S01'));
    reply('success');
    await waitFor(() => state().tasks.length === 0);
  },{group:'LAB', previewOnly:true});
});
test('离线课表两组四种组合按周更新页内冲突，试排不弹窗、不改队列、不发请求', async () => {
  await preview(async ({ w, el, click, state }) => {
    const old = state();
    assert.equal(old.tasks.length, 2);
    const original = el('.seu-time-warning').textContent;
    assert.match(original, /当前班有 1 处时间冲突.*\n星期二 第 2 节 · 第 3-4 周.*文学与城市.*科幻与创新/);
    const pop = new JSDOM('').window;
    let opened = 0, dialogs = 0;
    w.open = () => { opened++; return pop; };
    const dialog = () => { dialogs++; };
    w.confirm = pop.confirm = w.alert = pop.alert = w.grablessonsVue.$confirm = dialog;
    w.grablessonsVue.$message = dialog;
    try {
      click('#seu-timetable-button');
      const doc = pop.document;
      const [first, second] = doc.querySelectorAll('.trials select');
      const week = doc.querySelector('[aria-label="选择教学周"]');
      function choose(picker, value) {
        picker.value = String(value);
        picker.dispatchEvent(new pop.Event('change'));
      }
      const conflict = () => doc.querySelector('.time-warning')?.textContent || '';
      assert.match(conflict(), /星期二 第 2 节 · 第 3-4 周/);
      choose(week, 1);
      assert.equal(conflict(), '');
      choose(week, 3);
      assert.match(conflict(), /星期二 第 2 节 · 第 3 周/);
      choose(first, 1);
      assert.equal(conflict(), '');
      choose(second, 1);
      assert.match(conflict(), /试排方案有 1 处时间冲突.*星期四 第 4 节 · 第 3 周.*古典诗词.*设计思维/);
      assert.equal(doc.querySelectorAll('.grid .conflict').length, 2);
      choose(first, 0);
      assert.equal(conflict(), '');
      assert.equal(doc.querySelectorAll('.grid .conflict').length, 0);
      doc.querySelector('.trials button').click();
      assert.match(conflict(), /星期二 第 2 节/);
      assert.equal(week.value, '3');
      assert.equal(el('.seu-time-warning').textContent, original);
      assert.equal(dialogs, 0);
      assert.equal(opened, 1);
      assert.deepEqual(state(), old);
      assert.match(el('#counts').textContent, /模拟提交 0 次.*核对 0 次/);
      click('.delete-button');
      assert.equal(el('.seu-time-warning'), null);
    } finally { pop.close(); }
  }, { group: 'PAIR', previewOnly: true });
});

test('服务器时间冲突显示在原课程行内，不通知、不确认、不切班、不写入本地存储', async () => {
  await preview(async ({ w, el, state, reply, waitFor }) => {
    const dialogs = [];
    w.alert = w.confirm = w.grablessonsVue.$confirm = w.grablessonsVue.$message = info => dialogs.push(info);
    reply('conflict');
    await waitFor(() => el('#result').textContent.includes('R002'));
    assert.match(el('#seu-list-wrap td .seu-server-conflict').textContent, /上次回执.*时间冲突/);
    assert.doesNotMatch(JSON.stringify(state()), /时间冲突/);
    assert.equal(state().tasks[0].current, 'B18M004001');
    assert.deepEqual(dialogs, []);
    reply('missing');
    await waitFor(() => el('#result').textContent.includes('R003'));
    assert.equal(el('.seu-server-conflict'), null);
    assert.equal(state().tasks[0].current, 'B18M004001');
    reply('success');
    await waitFor(() => !state().tasks.length);
  });
});

test('当前班冲突仅提示，不阻止正常发送，收到明确满员而递补后清除旧冲突', async () => {
  await preview(async ({ el, state, reply, waitFor }) => {
    assert.match(el('.seu-time-warning').textContent, /星期二 第 2 节/);
    assert.match(el('#result').textContent, /科幻与创新/);
    reply('full');
    await waitFor(() => state().tasks[0].current === 'B00CX00201');
    assert.equal(el('.seu-time-warning'), null);
    await waitFor(() => el('#result').textContent.includes('R002'));
    assert.match(el('#result').textContent, /文学与城市/);
    reply('success');
    await waitFor(() => el('#result').textContent.includes('R003'));
    assert.match(el('#result').textContent, /设计思维/);
    reply('success');
    await waitFor(() => !state().tasks.length);
  }, { group: 'PAIR' });
});

for (const group of ['CX', 'RW', 'ZR', 'XL', 'MY']) test('通选课离线包 B00' + group + ' 同类跨课程递补，异类不加入', async () => {
  const prefix = 'B00' + group;
  const first = prefix + '00101', second = prefix + '00201';
  await preview(async ({ el, state, reply, waitFor }) => {
    assert.equal(el('#example').value, group);
    assert.deepEqual(state().tasks, [{ current: first, codes: [first, second] }]);
    assert.equal(state().alternates[second].courseType, 'XGKC');
    assert.equal(el('.jxb-card:last-child .seu-alt-toggle'), null);
    assert.match(el('#result').textContent, new RegExp(prefix + '001.*示例课甲'));
    reply('stale');
    assert.equal(state().tasks[0].current, first);
    reply('number');
    await waitFor(() => el('#result').textContent.includes('R002'));
    assert.equal(state().tasks[0].current, first);
    reply('conflict');
    await waitFor(() => el('#result').textContent.includes('R003'));
    assert.equal(state().tasks[0].current, first);
    reply('full');
    await waitFor(() => el('#result').textContent.includes('R004'));
    assert.match(el('#result').textContent, new RegExp(prefix + '002.*示例课乙'));
    assert.equal(state().tasks[0].current, second);
    assert.deepEqual(Object.keys(state().enrollDict), [second]);
    assert.deepEqual(Object.keys(state().alternates), [first]);
    assert.equal(el('#activeRequest').options.length, 1);
    reply('success');
    await waitFor(() => !state().tasks.length);
    assert.deepEqual(state().alternates, {});
    assert.doesNotMatch(el('#events').textContent, /异类对照课/);
  }, { group });
});
test('离线包循环从 01 到 02、03 再回 01，迟到和错误回执不改变班号，成功结束整组', async () => {
  await preview(async ({ el, state, reply, waitFor }) => {
    reply('stale');
    // There is no queue acknowledgement for a direct rejection.
    assert.match(el('#seu-list-wrap').textContent, /提交中/);
    assert.equal(state().enrollDict.B18M004001.status, 'unknown');
    let n = 1;
    for (const [kind, expected] of [['number', '01'], ['missing', '01'], ['conflict', '01'],
      ['mixed', '01'], ['stringCode', '01'], ['wsFull', '01'], ['full', '02'], ['full', '03'], ['full', '01']]) {
      reply(kind);
      const id = 'R' + String(++n).padStart(3, '0');
      await waitFor(() => el('#result').textContent.includes(id));
      assert.equal(state().tasks[0].current, 'B18M0040' + expected);
      assert.equal(el('#activeRequest').options.length, 1);
    }
    reply('success');
    await waitFor(() => state().tasks.length === 0);
    assert.deepEqual(state().alternates, {});
    assert.equal(el('#activeRequest').options.length, 0);
  });
});
test('离线包关闭循环后仅遍历一遍，第三个班满员即结束', async () => {
  await preview(async ({ el, state, reply, waitFor }) => {
    for (const id of ['R001', 'R002', 'R003']) {
      await waitFor(() => el('#result').textContent.includes(id));
      reply('full');
    }
    await waitFor(() => !el('#seu-enroll-button').disabled);
    assert.equal(el('#activeRequest').options.length, 0);
    assert.equal(state().tasks[0].current, 'B18M004003');
    assert.match(el('#counts').textContent, /模拟提交 3 次/);
  }, { once: true });
});
test('离线包无推送时先核对再等待，已选列表更新自动收尾，期间没有追加提交', async () => {
  await preview(async ({ el, state, reply, waitFor }) => {
    reply('queue');
    await waitFor(() => el('#seu-list-wrap').textContent.includes('排队中'));
    await waitFor(() => el('#seu-list-wrap').textContent.includes('待核实'));
    await waitFor(() => state().enrollDict.B18M004001?.status === 'unknown');
    assert.equal(state().tasks[0].current, 'B18M004001');
    reply('selected');
    await waitFor(() => state().tasks.length === 0);
    assert.match(el('#counts').textContent, /模拟提交 1 次/);
  }, { timeout: true });
});
