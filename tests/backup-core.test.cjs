const { test } = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/seu-core.js');

const code = n => 'B0900000' + n;
const item = n => ({ courseBatch: 'b', courseNo: 'B0900000', sequence: n, classID: 'c' + n,
  courseType: 'TYKC', status: 'ready', secretVal: 'secret-' + n, token: 'dummy' });
const elective = (courseNo, classID, extra = {}) => ({ ...item('01'), courseType: 'XGKC', courseNo, classID, ...extra });
async function direct(course, opts = {}) {
  const ledger = opts.ledger || new core.Ledger(r => { r.course.status = r.state; });
  const signal = opts.signal || new AbortController().signal;
  await core.attempt({ course, ledger, signal, timeoutMs: 5, confirm: async () => true, verify: async () => false,
    submit: opts.submit || (async () => core.addReply({code: 500, msg: '课容量已满', data: null, ...opts.body},
      opts.status ?? 200, opts.batch ?? course.courseBatch, opts.id ?? course.classID)) });
  return ledger.records.get(core.keyOf(course));
}
function group() {
  const plan = new core.CoursePlan(Object.create(null));
  const a = item('01'), b = item('02'), c = item('03');
  plan.add(code('01'), a);
  const task = plan.tasks[0];
  plan.add(code('02'), b, task);
  plan.add(code('03'), c, task);
  return { plan, task, a, b, c };
}
function packet(n, fields = {}, status = 'DEMO_FULL') {
  return { code: status, msg: '容量已满', data: {
    operationType: '1', clazzId: 'c' + n, batchId: 'b', requestId: 'R1', SFYM: '1', final: true, ...fields,
  } };
}
function queue(course, id = 'R1') {
  const ledger = new core.Ledger(r => { r.course.status = r.state; });
  const record = ledger.start(course);
  ledger.acknowledge(record, { data: { requestId: id } });
  return { ledger, record };
}
test('通选课按课程号 B00 后两位逐类比较，5 种同类和 20 种跨类组合', () => {
  const plan = new core.CoursePlan(Object.create(null));
  const categories = ['CX', 'RW', 'ZR', 'XL', 'MY'];
  for (const first of categories) {
    const a = elective('B00' + first + '001', 'a');
    assert.equal(core.electiveGroup(a), first);
    for (const second of categories) {
      const b = elective('B00' + second + '002', 'b');
      assert.equal(plan.compatible(a, b), first === second, first + '/' + second);
    }
  }
});
test('通选课只按有效的 KCH 和原始菜单放宽，不能靠名称、班号、其他菜单或不同批次跨课', () => {
  const plan = new core.CoursePlan(Object.create(null));
  const a = elective('B00RW001', 'a');
  const b = elective('B00RW002', 'b');
  for (const changed of [
    { courseType: 'TYKC' }, { courseType: 'FAWKC' }, { courseType: '' }, { courseBatch: 'other' },
    { courseName: 'B00RW003', courseNo: 'B00ZZ003' }, { courseNo: 'B00', sequence: 'RW00301' },
    { courseNo: 'AB00RW002' }, { courseNo: 'B01RW002' }, { courseNo: 'B00RW' },
    { courseNo: 'B00RW-002' }, { courseNo: '' }, { courseNo: null }, { sequence: '' }, { classID: 'a' },
  ]) {
    assert.equal(plan.compatible(a, { ...b, ...changed }), false, JSON.stringify(changed));
    assert.equal(plan.compatible({ ...b, ...changed }, a), false, JSON.stringify(changed));
  }
  assert.equal(plan.compatible(elective('B00ZZ001', 'a'), elective('B00ZZ002', 'b')), false);
  assert.equal(plan.compatible(elective('B00ZZ001', 'a'), elective('B00ZZ001', 'b', { sequence: '02' })), true);
  assert.equal(plan.compatible({ ...a, courseType: 'TJKC' }, { ...b, courseType: 'TJKC' }), false);
});
test('交叉菜单不能借相同课程号混入通选类备选，直接添加、编辑及刷新均校验整组', () => {
  const plan = new core.CoursePlan(Object.create(null));
  const ids = ['B00MY00101', 'B00MY00102', 'B00MY00201'];
  const first = elective('B00MY001', 'a');
  const regular = elective('B00MY001', 'b', { courseType: 'FANKC', sequence: '02' });
  const next = elective('B00MY002', 'c');
  plan.add(ids[0], first);
  const task = plan.tasks[0];
  assert.equal(plan.add(ids[1], regular, task), true);
  assert.equal(plan.add(ids[2], next, task), false);
  assert.equal(plan.add(ids[2], next), true);
  assert.equal(plan.edit(task, ids, []), false);
  const state = plan.save({});
  state.tasks = [{ current: ids[0], codes: ids }];
  state.alternates[ids[2]] = state.enrollDict[ids[2]];
  delete state.enrollDict[ids[2]];
  const restored = new core.CoursePlan(Object.create(null));
  restored.restore(state);
  assert.deepEqual(restored.tasks[0].codes, ids.slice(0, 2));
  assert.deepEqual(restored.active('b'), [ids[0]]);
});
test('通选课各班独立保存，本次有效满员才可在原位跨课程切换，刷新后保留当前及原优先级', async () => {
  const plan = new core.CoursePlan(Object.create(null));
  const a = elective('B00XL001', 'c01'), b = elective('B00XL002', 'c02');
  plan.add('B00XL00101', a);
  plan.add('B00XL00201', b);
  plan.add(code('03'), item('03'));
  const task = plan.tasks[0];
  assert.deepEqual(plan.active('b'), ['B00XL00101', 'B00XL00201', code('03')]);
  assert.equal(plan.edit(task, ['B00XL00101', 'B00XL00201'], []), true);
  const { ledger, record } = queue(a);
  ledger.receive(packet('01'), 'b');
  assert.equal(plan.advance(task, record, true), false);
  assert.equal(plan.advance(task, await direct(a), true), true);
  const restored = new core.CoursePlan(Object.create(null));
  restored.restore(plan.save({}));
  assert.deepEqual(restored.active('b'), ['B00XL00201', code('03')]);
  assert.deepEqual(restored.tasks[0].codes, ['B00XL00101', 'B00XL00201']);
  assert.equal(restored.selectedCourse(restored.tasks[0], new Set(['c01'])).courseNo, 'B00XL001');
  assert.equal(restored.selectedCourse(restored.tasks[0], new Set(['c99'])), undefined);
});

test('本次直接回应严格区分 HTTP、数字业务码、空 data、完整原因和所属班', async () => {
  for (const [name, opts, advance] of [
    ['符合样本结构，使用示例文字', {}, true],
    ['完整句', {body: {msg:'该教学班人数已满！'}}, true],
    ['确认后的短句', {body: {msg:'选课失败：课容量不足。'}}, true],
    ['HTTP 500', {status:500}, false], ['HTTP 0', {status:0}, false],
    ['HTTP 201', {status:201}, false], ['另一班', {id:'c02'}, false], ['另一批', {batch:'old'}, false],
    ['非数字业务码', {body:{code:'500'}}, false], ['其他业务码', {body:{code:409}}, false],
    ['缺 data', {body:{data:undefined}}, false], ['非空 data', {body:{data:{SFYM:'1'}}}, false],
    ['有其他矛盾字段', {body:{success:true}}, false], ['其他操作', {body:{operationType:'2'}}, false],
    ['标签不是原文', {body:{msg:'满员相关'}}, false], ['空消息', {body:{msg:null}}, false],
    ['混合', {body:{msg:'课容量已满或时间冲突'}}, false], ['限额', {body:{msg:'个人学分上限已满'}}, false],
    ['条件句', {body:{msg:'如果课容量已满，请重新选择'}}, false],
    ['否定', {body:{msg:'课容量未满'}}, false], ['系统忙', {body:{msg:'服务器繁忙，请稍后重试'}}, false],
    ['前缀不能代表确认', {body:{msg:'不确定是否课容量已满'}}, false],
    ['排队', {body:{msg:'选课队列已满'}}, false], ['无来源', {submit:async()=>({httpStatus:200,code:500,msg:'课容量已满',data:null})}, false],
  ]) {
    const {plan,task,a} = group();
    const record = await direct(a,opts);
    assert.equal(plan.advance(task,record,false), advance, name);
    assert.equal(task.current, code(advance ? '02' : '01'), name);
  }
});

test('本次 301 再确认的直接满员结果可递补，停止、早到成功或同班旧结果不可递补', async () => {
  const {plan,task,a} = group();
  const ledger = new core.Ledger(r => { r.course.status = r.state; });
  const full = () => core.addReply({code:500,msg:'课容量已满',data:null},200,'b',a.classID);
  const former = await direct(a,{ledger});
  const current = await direct(a,{ledger,body:{msg:'冲突'}});
  assert.equal(plan.advance(task,former,true),false);
  assert.equal(plan.advance(task,current,true),false);
  const stopped = new AbortController();
  const paused = await direct(a,{ledger,signal:stopped.signal,submit:async()=>{
    stopped.abort(core.manualStop); return full();
  }});
  assert.equal(paused.state,'paused');
  assert.equal(plan.advance(task,paused,true),false);
  const earlyLedger = new core.Ledger(r => { r.course.status = r.state; });
  const settled = await direct(a,{ledger:earlyLedger,submit:async()=>{
    earlyLedger.receive(packet('01',{},200),'b'); return full();
  }});
  assert.equal(settled.state,'success');
  assert.equal(plan.advance(task,settled,true),false);
  const confirmed = await direct(a,{submit: async data => data.isConfirm ? full() : {code:301,msg:'确认'}});
  assert.equal(plan.advance(task,confirmed,false),true);
  assert.equal(task.current,code('02'));
});

test('默认独立，手动合组不改变队列位置；跨课、跨轮次、重复 ID 均拒绝', () => {
  const { plan, task, b } = group();
  assert.equal(plan.add('duplicate', { ...b }, task), false);
  assert.equal(plan.add('different', { ...item('04'), courseNo: 'B0900001' }, task), false);
  assert.equal(plan.add('otherBatch', { ...item('04'), courseBatch: 'other' }, task), false);
  assert.equal(plan.add(code('04'), item('04')), true);
  assert.deepEqual(plan.active('b'), [code('01'), code('04')]);
  assert.equal(plan.edit(task, ['04', '01', '02', '03'].map(code), []), true);
  assert.deepEqual(plan.active('b'), [code('04')]);
  assert.equal(plan.edit(task, ['01', '02'].map(code), [code('04')]), true);
  assert.deepEqual(plan.active('b'), ['01', '04'].map(code));
  assert.equal(plan.dict[code('03')], undefined);
  plan.remove(task);
  assert.deepEqual(plan.active('b'), [code('04')]);
  assert.equal(plan.dict[code('02')], undefined);
});

test('循环递补仅消耗一次完整的本次满员失败回执，队列位置不变', async () => {
  const { plan, task } = group();
  plan.add(code('04'), item('04'));
  for (const [from, to] of [['01', '02'], ['02', '03'], ['03', '01']]) {
    assert.equal(task.current, code(from));
    const record = await direct(plan.dict[task.current]);
    assert.equal(plan.advance(task, record, true), true);
    assert.equal(plan.advance(task, record, true), false);
    assert.deepEqual(plan.active('b'), [code(to), code('04')]);
  }
});

test('仅有推送字段、课程缓存和推送失败文字不能换班', () => {
  const { plan, task, a } = group();
  Object.assign(a, { SFYM: '1', YXRS: 100, KRL: 100 });
  const { ledger, record } = queue(a);
  ledger.receive(packet('01'), 'b');
  assert.equal(plan.advance(task, record, true), false);
  assert.equal(task.current, code('01'));
});

test('回执身份、满员字段、结果或原因任一不符均保持原班，成功优先', () => {
  for (const [name, fields, status] of [
    ['数字', { SFYM: 1 }], ['零', { SFYM: '0' }], ['缺失', { SFYM: undefined }],
    ['布尔', { SFYM: true }], ['带空格', { SFYM: '1 ' }], ['空', { SFYM: null }],
    ['其他提交', { requestId: 'R0' }], ['缺编号', { requestId: undefined }], ['教学班', { clazzId: 'c02' }],
    ['退选', { operationType: '2' }], ['其他批次', { batchId: 'other' }], ['无批次', { batchId: undefined }],
    ['非最终', { final: false }], ['通用错误', {}, 500], ['冲突', {}, 'CONFLICT'], ['成功', {}, 200],
  ]) {
    const { plan, task, a } = group();
    const { ledger, record } = queue(a);
    ledger.receive(packet('01', fields, status), 'b');
    assert.equal(plan.advance(task, record, true), false, name);
    assert.equal(task.current, code('01'), name);
    if (name === '成功') assert.equal(record.state, 'success');
  }
  for (const state of ['submitting', 'unknown', 'paused']) {
    const { plan, task, a } = group();
    const { ledger, record } = queue(a);
    ledger.change(record, state, '');
    ledger.receive(packet('01'), 'b');
    assert.equal(plan.advance(task, record, true), false, state);
  }
});

test('手动停后旧尝试的满员推送不能驱动新任务', () => {
  const { plan, task, a } = group();
  const { ledger, record } = queue(a);
  ledger.change(record, 'paused');
  const retry = ledger.start(a, true);
  ledger.acknowledge(retry, { data: { requestId: 'R2' } });
  assert.equal(ledger.receive(packet('01'), 'b'), false);
  assert.equal(retry.state, 'queued');
  assert.equal(plan.advance(task, retry, true), false);
  assert.equal(ledger.receive(packet('01', { requestId: 'R2' }, '200'), 'b'), true);
  assert.equal(retry.state, 'success');
});

test('恢复顺序与当前班，旧版只能读到当前班，不保存任一教学班凭据', async () => {
  const { plan, task, a } = group();
  const record = await direct(a);
  plan.advance(task, record, true);
  plan.dict[task.current].status = 'queued';
  const raw = plan.save({ savedCourseCodes: task.codes.join(' ') });
  assert.deepEqual(Object.keys(raw.enrollDict), [code('02')]);
  assert.equal(raw.settings.savedCourseCodes, '');
  assert.doesNotMatch(JSON.stringify(raw), /secret-|secretVal|token|dummy|容量已满|R1/);
  const restored = new core.CoursePlan(Object.create(null));
  restored.restore(JSON.parse(JSON.stringify(raw)));
  assert.deepEqual(restored.tasks, plan.tasks);
  assert.equal(restored.dict[code('02')].status, 'unknown');
  assert.equal(restored.selectedCourse(restored.tasks[0], new Set(['c03'])).classID, 'c03');
  assert.equal(restored.edit(restored.tasks[0], [code('01')], []), false);
  assert.equal(restored.add(code('04'), item('04'), restored.tasks[0]), false);
});
