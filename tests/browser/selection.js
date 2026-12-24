// Browser fixture only. No credentials or requests to the university.
'use strict';
const byId = id => document.getElementById(id);
const socket = Object.assign(new EventTarget(), { readyState: 1 });
const teachers = ['19', '20', '21'].map((KXH, i) => ({
  KXH, JXBID: 'demo-' + KXH, SKJS: '教师' + KXH, secretVal: 'demo',
  SKSJ: i === 2 ? [] : [{
    SKXQ: '2', KSJC: 1 + i, JSJC: 2 + i, SKDD: '教室' + KXH,
    SKZC: i ? '001111' : '1111', SKZCMC: i ? '3-6周' : '1-4周',
  }],
}));
const courses = [{ KCH: 'B15M0140', KCM: '测试课程', tcList: teachers }];
const selected = new Set();
let lastId = '', queries = 0, submissions = 0;
const notice = text => { byId('notice').textContent = text; };
function log(text) {
  byId('counts').textContent = '查已选 ' + queries + ' 次　模拟提交 ' + submissions + ' 次　已选 ' + selected.size + ' 门';
  const row = document.createElement('li');
  row.textContent = text;
  byId('events').append(row);
  byId('events').scrollTop = byId('events').scrollHeight;
}
function succeed(id, push) {
  if (!id) return notice('请先在助手中提交测试课程');
  selected.add(id);
  log(id + (push ? ' 推送成功' : ' 已选记录已更新，未推送'));
  if (push) socket.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ code: '200', data: { operationType: '1', clazzId: id } }),
  }));
}
byId('late').onclick = () => succeed(lastId, true);
byId('other').onclick = () => {
  if (!lastId) return notice('请先在助手中提交测试课程');
  log(lastId + ' 收到退选结果，选课仍应等待');
  socket.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ code: '200', data: { operationType: '2', clazzId: lastId } }),
  }));
};
byId('selected').onclick = () => succeed(lastId, false);
byId('clear').onclick = () => { localStorage.removeItem('july'); location.reload(); };
for (const teacher of teachers) {
  const card = document.createElement('div');
  card.className = 'el-card jxb-card is-hover-shadow';
  card.innerHTML = '<div class="el-card__body"><div class="card-item">' +
    '<div class="one-row"><span>[' + teacher.KXH + '  ]</span>　' + teacher.SKJS + '</div>' +
    '<div class="el-row"><button class="el-button el-button--primary el-button--mini is-round">选择</button>' +
    '<button class="el-button" style="display:none">退选</button></div></div></div>';
  card.querySelector('button').onclick = () => notice('本地测试请点击助手的“添加”');
  document.querySelector('.course-jxb').append(card);
  if (teacher.KXH === '21') {
    const [choose, drop] = card.querySelectorAll('button');
    byId('switch').onclick = () => {
      const enabled = choose.style.display === 'none';
      choose.style.display = enabled ? '' : 'none';
      drop.style.display = enabled ? 'none' : '';
    };
  }
}
window.axios = { defaults: { baseURL: location.origin + '/xsxk', headers: { Authorization: 'demo' }, timeout: 60000 } };
window.grablessonsVue = {
  sock: socket, sysParam: {}, currentCampus: { code: 'demo' },
  lcParam: { currentBatch: { code: 'demo-round', typeCode: '02' } },
  menuData: { menuList: [{ teachingClassType: 'TJKC' }] }, teachingClassType: 'TJKC', courseList: courses,
  $message: info => notice(info.message),
  $confirm: message => window.confirm(message) ? Promise.resolve() : Promise.reject(new Error('cancel')),
};
if (!localStorage.getItem('july')) localStorage.setItem('july', JSON.stringify({
  settings: { announcement: { hasRead: true }, mode: { isCyclic: false } },
}));
const reply = body => Response.json(body);
window.fetch = async (url, options) => {
  const target = new URL(url);
  if (target.origin !== location.origin || options.method !== 'POST') throw new Error('测试仅允许模拟本地请求');
  const mode = byId('mode').value;
  switch (target.pathname) {
    case '/xsxk/elective/select':
      queries++;
      log('查询已选' + (mode === 'error' ? ' 失败' : ''));
      if (mode === 'error') return new Response('', { status: 503 });
      return reply({ code: '200', data: [...selected].map(JXBID => ({ JXBID })) });
    case '/xsxk/elective/clazz/list':
      return reply({ code: '200', data: { rows: courses, total: courses.length } });
    case '/xsxk/elective/clazz/add': {
      const params = new URLSearchParams(options.body);
      const id = params.get('clazzId');
      if (!teachers.some(t => t.JXBID === id)) throw new Error('未知教学班');
      lastId = id;
      submissions++;
      const confirmed = params.get('isConfirm') === '1';
      log((confirmed ? '二次确认提交 ' : '提交 ') + id);
      if (mode === 'confirm' && !confirmed) {
        log(id + ' 需要二次确认，尚未入队');
        return reply({ code: 301, msg: '本地模拟需要再次确认' });
      }
      if (mode === 'network') throw new Error('模拟网络中断');
      if (mode === 'slow') await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 50000);
        options.signal.addEventListener('abort', () => { clearTimeout(timer); reject(options.signal.reason); }, { once: true });
      });
      if (mode === 'success') setTimeout(() => succeed(id, true), 200);
      log(id + ' 已入队');
      return reply({ code: '200' });
    }
    default: throw new Error('未配置的模拟请求');
  }
};
log('本地测试环境已就绪');
