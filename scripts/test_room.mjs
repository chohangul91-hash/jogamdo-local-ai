// 조사실(web/room.js) 시험. 사용법(저장소 루트): node scripts/test_room.mjs [저장소 경로]
// 앞쪽은 순수 함수, 뒤쪽은 web/index.html 을 그대로 열어 가짜 모델로 문답을 적어 본다. 자료는 모두 지어낸 것이다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { openScreen } from './fake_dom.mjs';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const require = createRequire(import.meta.url);
Object.assign(globalThis, require(path.join(ROOT, 'web/checks.js')));
const R = require(path.join(ROOT, 'web/room.js'));
const rejected = [];
process.on('unhandledRejection', e => rejected.push(e));

const odds = p => ({ message: { content: p >= .5 ? 'A' : 'B' }, logprobs: [{ top_logprobs: [{ token: 'A', logprob: Math.log(p) }, { token: 'B', logprob: Math.log(1 - p) }] }] });
const DOCS = [
  { name: '기관회신.txt', role: '기관 회신', text: '출입기록상 나피신은 2099. 3. 2. 19:10에 체육관에 들어왔습니다.\n가상유스호스텔 숙박비 3,200,000원을 이체하였습니다.' },
  { name: '신고인_문답조서.txt', role: '신고인', text: '문 그날 무슨 일이 있었나요?\n답 나피신이 체육관에서 소리를 질렀습니다.' }
];
const tests = [], t = (name, fn) => tests.push([name, fn]);

t('기록 문장마다 1부터 번호가 붙고, 번호로 그 문장과 앞뒤 문장을 되찾는다', () => {
  const rec = R.roomRecord(DOCS);
  rec.list.forEach((e, i) => assert.ok(rec.text.includes(`(${i + 1}) ${e.ask ? '문: ' : ''}${e.text}`)));
  const n = rec.list.findIndex(e => /숙박비/.test(e.text)) + 1;
  const src = R.roomPick({ message: { content: `(${n})` } }, rec, []);
  assert.equal(src.name, '기관회신.txt'); assert.match(src.text, /3,200,000원/); assert.match(src.prev, /출입기록/);
  assert.equal(src.next, '', '다른 자료의 문장이 뒤 문장으로 붙음');
  assert.equal(R.roomPick({ message: { content: '999' } }, rec, []), null);
  assert.equal(R.roomPick({ message: { content: `${rec.list.length + 1}` } }, rec, [{ q: '갔나요?', a: '안 갔습니다.' }]).text, '안 갔습니다.');
});
t('Ollama 와 llama-server 의 확률, 확률 없는 답을 모두 읽고 알아볼 수 없으면 null', () => {
  assert.ok(Math.abs(R.roomOdds(odds(.8)) - .8) < 1e-9);
  assert.ok(R.roomOdds({ choices: [{ message: { content: 'B' }, logprobs: { content: odds(.1).logprobs } }] }) < .5);
  assert.equal(R.roomOdds({ message: { content: 'A' } }), 1);
  assert.equal(R.roomOdds({ message: { content: 'B.' } }), 0);
  assert.equal(R.roomOdds({ message: { content: '어긋납니다' } }), null);
});
t('세 번 물을 때 앞부분(기록·문답)이 글자까지 같다: 달라지면 느린 PC 에서 답변마다 기록을 다시 읽는다', async () => {
  const rec = R.roomRecord(DOCS), sent = [], out = [odds(.9), { message: { content: '1' } }, odds(.9)];
  const r = await R.roomJudge(async m => { sent.push(m[1].content); return out.shift(); }, rec, '피신고인', [], '갔나요?', '그날 체육관에 가지 않았습니다.');
  assert.equal(r.state, 'clash'); assert.match(r.src.text, /19:10/);
  const talk = sent[0].slice(0, sent[0].indexOf('이 답변에 위 기록'));
  assert.equal(sent.length, 3); assert.ok(talk.includes('가지 않았습니다')); sent.forEach(s => assert.ok(s.startsWith(talk)));
});
t('잘못을 인정한 답과 규정 조문은 경고가 아니라 함께 볼 기록으로 낮춘다', async () => {
  const judge = async (docs, outs) => R.roomJudge(async () => outs.shift(), R.roomRecord(docs), '피신고인', [], '문', '답');
  assert.equal((await judge(DOCS, [odds(.9), { message: { content: '1' } }, odds(.1)])).state, 'look');
  const rule = [{ name: '회신.txt', role: '기관 회신', text: '- 제14조(실기 평정): 위원 3인 이상이 합의하여 평정한다.' }];
  assert.equal((await judge(rule, [odds(.9), { message: { content: '1' } }])).state, 'look');
  assert.equal((await judge(DOCS, [odds(.2)])).state, 'ok');
  assert.equal((await judge(DOCS, [{ message: { content: '글쎄요' } }])).state, 'fail');
});
t('기록에 없는 금액·날짜를 코드가 찾고, 기록·질문·앞선 답변에 있는 값은 알리지 않는다', () => {
  const nums = (q, a, before) => R.roomNumbers(q, a, DOCS, before);
  assert.deepEqual(nums('얼마였나요?', '숙박비로 2,300,000원을 2099. 3. 9.에 이체했습니다.').map(n => n.raw).sort(), ['2,300,000원', '2099. 3. 9.']);
  assert.deepEqual(nums('', '숙박비로 3,200,000원을 이체했습니다.'), []);
  assert.deepEqual(nums('2099. 5. 1.에 만났나요?', '네, 2099. 5. 1.에 만났습니다.'), []);
  assert.deepEqual(nums('', '500,000원이 맞습니다.', [{ q: '', a: '500,000원을 받았습니다.' }]), []);
  assert.deepEqual(nums('', '2092년부터 감독을 맡았습니다.'), []);
});
t('적은 문답이 문답조서 형식이 되고, 그 형식에서 질문을 되찾는다', () => {
  const text = R.roomTranscript([{ q: '갔나요?', a: '아니요.\n안 갔습니다.' }, { q: '', a: '' }, { q: '왜요?', a: '' }]);
  assert.equal(text, '문 1. 갔나요?\n답 : 아니요. 안 갔습니다.\n\n문 2. 왜요?\n답 :');
  assert.deepEqual(R.roomQuestions('#### [I1] 쟁점\n' + text), ['갔나요?', '왜요?']);
});

const json = v => ({ ok: true, status: 200, statusText: 'OK', json: async () => v, text: async () => JSON.stringify(v) });
async function until(cond, why, ms = 5000) {
  for (const t0 = Date.now(); !cond();) {
    if (rejected.length) throw rejected[0];
    if (Date.now() - t0 > ms) throw new Error(why);
    await new Promise(r => setTimeout(r, 5));
  }
}
// model(물음, 요청) → 엔진 답. '체육관에 가지 않았' 이 든 답변만 어긋난다고 한다
const MODEL = ask => (/번호 하나만/.test(ask) ? { message: { content: '1' } }
  : odds(/지금 조사실에서 나온 문답[^]*체육관에 가지 않았/.test(ask) ? .97 : .03));
async function open(model = MODEL) {
  const calls = [], puts = [];
  const fetch = async (url, opts = {}) => {
    url = String(url);
    const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    if (url.endsWith(':11434/api/tags')) return json({ models: [{ name: 'fake-12b' }] });
    if (url.endsWith(':11434/api/chat')) {
      calls.push(body);
      const v = await model(body.messages.at(-1).content, body, opts.signal);
      if (opts.signal?.aborted) throw Object.assign(new Error('중단'), { name: 'AbortError' });
      return json(v);
    }
    if (url.includes(':11434')) return json({ models: [] });
    if (url === '/api/state') { if (opts.method === 'PUT') { puts.push(body); return json({ rev: 2 }); } return json({ projects: [], chats: [], settings: {}, rev: 1 }); }
    if (url === '/api/home') return json({ home: '/home/test' });
    if (url === '/api/config') return json({ ctx: 40960, engine: 'ollama', regs: 0 });
    if (url === '/api/mcp/tools') return json({ servers: [] });
    if (url.startsWith('/api/regs')) return json({ regs: [] });
    return json({});
  };
  const s = openScreen(ROOT, { fetch });
  await until(() => s.run('stateLoaded') && !s.run('initBusy') && s.$('model').value, '화면이 열리지 않음');
  return { ...s, calls, puts };
}
async function begin(s) {
  s.$('openRoom').click();
  s.ctx.__d = DOCS;
  s.run('roomPending = __d.map(x => ({ ...x })); roomRenderFiles();');
  s.$('roomName').value = '나피신';
  assert.equal(s.$('roomStart').disabled, false);
  s.$('roomStart').click();
  await until(() => s.run('room?.warm && !room.running'), '기록을 읽지 못함');
}
const areas = s => s.$('roomRows').querySelectorAll('textarea');
const press = (s, el, key, more = {}) => { s.ctx.__e = el; s.ctx.__k = { key, preventDefault() {}, ...more }; s.run('__e.onkeydown(__k)'); };
const type = (s, el, v) => { el.value = v; s.ctx.__e = el; s.run('__e.oninput({})'); };
const idle = s => until(() => s.run('!room.running && room.c.room.items.every(x => !/^(wait|run)$/.test(x.res?.state || ""))'), '맞춰 보기가 끝나지 않음');

t('답변을 적고 Enter 를 누르면 어긋나는 기록 문장이 원문 그대로 옆에 뜨고 다음 문항으로 간다', async () => {
  const s = await open();
  await begin(s);
  assert.equal(s.calls[0].options.num_predict, 1, '기록을 미리 읽는 요청이 글을 쓰게 함');
  type(s, areas(s)[0], '그날 어디 있었나요?'); press(s, areas(s)[0], 'Enter');
  type(s, areas(s)[1], '그날 체육관에 가지 않았습니다.');
  press(s, areas(s)[1], 'Enter', { isComposing: true });
  assert.equal(areas(s).length, 2, '한글을 조합하는 중의 Enter 에 넘어감');
  press(s, areas(s)[1], 'Enter');
  assert.equal(areas(s).length, 4, '다음 문항이 생기지 않음');
  await idle(s);
  const box = s.$('roomRows').querySelectorAll('.room-res')[0];
  assert.match(box.className, /clash/); assert.ok(box.textContent.includes(DOCS[0].text.split('\n')[0]));
  assert.match(s.$('roomState').textContent, /어긋나 보이는 답변 1개/);
  assert.ok(s.calls.every(c => c.options.num_predict <= 6 && c.stream === false), 'AI 에게 긴 글을 쓰게 함');
  box.querySelectorAll('button').find(b => /표시 끄기/.test(b.textContent)).click();
  assert.doesNotMatch(s.$('roomState').textContent, /어긋나 보이는/);
});
t('맞춰 보는 사이에 고친 답변은 고친 글로 다시 본다', async () => {
  let hold; const gate = new Promise(r => { hold = r; });
  let first = true;
  const s = await open(async ask => { if (first && /지금 조사실/.test(ask)) { first = false; await gate; } return MODEL(ask); });
  await begin(s);
  type(s, areas(s)[1], '그날 체육관에 가지 않았습니다.'); press(s, areas(s)[1], 'Enter');
  await until(() => !first, '확인이 시작되지 않음');
  type(s, areas(s)[1], '그날 체육관에 갔습니다.'); s.run('__e.onblur()');
  hold(); await idle(s);
  assert.equal(s.run('room.c.room.items[0].res.state'), 'ok');
});
t('닫으면 문답조서로 대화에 남고, AI 가 다시 쓰는 단추는 없고, 보고서에는 진술 자료로 넘어간다', async () => {
  const s = await open();
  await begin(s);
  type(s, areas(s)[0], '갔나요?'); type(s, areas(s)[1], '그날 체육관에 갔습니다.'); press(s, areas(s)[1], 'Enter');
  await idle(s);
  s.$('roomDone').click();
  s.run("if (room) roomLeave()");  // 가짜 브라우저의 dialog 는 close 이벤트를 내지 않을 수 있다
  const c = s.run('current()');
  assert.equal(c.title, '조사실 · 피신고인 나피신');
  assert.match(c.messages[1].content, /문 1\. 갔나요\?\n답 : 그날 체육관에 갔습니다\./);
  assert.deepEqual([...c.messages[0].attachments].map(a => a.name), DOCS.map(d => d.name));
  const labels = s.$('msgs').querySelectorAll('button').map(b => b.textContent);
  assert.ok(!labels.some(x => /다시 생성|다시 작성|고치기/.test(x)), '사람이 적은 문답을 AI 가 다시 쓰는 단추가 있음: ' + labels);
  assert.ok(labels.includes('조사실 화면 열기') && labels.some(x => /^한글\(\.hwpx\)/.test(x)));
  s.$('msgs').querySelectorAll('button').find(b => /이어가기/.test(b.textContent)).click();
  const last = s.run('pending.at(-1)');
  assert.equal(last.name, '피신고인_문답조서_완료본.txt'); assert.equal(last.role, '피신고인'); assert.match(last.text, /갔습니다/);
  await until(() => s.puts.some(p => p.chats.some(x => x.room?.items[0].a === '그날 체육관에 갔습니다.')), '저장되지 않음');
});
t('앞서 만든 질문지와 첨부를 불러와 시작하고, 다음 사람 조사에는 앞 문답이 기록으로 들어간다', async () => {
  const s = await open();
  s.ctx.__d = DOCS;
  s.run(`{ const c = { id: 'q1', title: '질문지', task: 'qa_respondent', projectId: null, messages: [{ role: 'user', content: '작성해줘', attachments: __d },
    { role: 'assistant', task: 'qa_respondent', parts: [], content: '\`\`\`\\n문 1. 갔나요?\\n답 :\\n\\n문 2. 왜 갔나요?\\n답 :\\n\`\`\`' }] }; state.chats = [c]; currentId = 'q1'; renderMsgs(); }`);
  s.$('openRoom').click();
  assert.match(s.$('roomSheetText').textContent, /2문항/);
  s.$('roomStart').click();
  await until(() => s.run('room?.warm && !room.running'), '기록을 읽지 못함');
  assert.deepEqual([...s.run('room.c.room.items.map(x => x.q)')], ['갔나요?', '왜 갔나요?']);
  assert.equal(s.run('state.chats.length'), 2, '원래 대화가 바뀌거나 사라짐');
  type(s, areas(s)[1], '그날 체육관에 갔습니다.'); press(s, areas(s)[1], 'Enter');
  await idle(s);
  s.$('roomDone').click(); s.run('if (room) roomLeave()');
  s.$('openRoom').click();
  assert.deepEqual([...s.run('roomPending.map(a => a.name)')], [...DOCS.map(d => d.name), '피신고인_문답조서_완료본.txt']);
});
t('엔진이 꺼져 있어도 문답은 저장되고, 이유가 보인다', async () => {
  const s = await open(async () => { throw new Error('연결 거부'); });
  s.$('openRoom').click();
  s.ctx.__d = DOCS; s.run('roomPending = __d.map(x => ({ ...x })); roomRenderFiles();');
  s.$('roomStart').click();
  await until(() => s.run('room?.fail && !room.running'), '실패를 알리지 않음');
  assert.match(s.$('roomState').textContent, /연결되지 않았어요/);
  type(s, areas(s)[1], '갔습니다.'); s.run('__e.onblur()');
  assert.match(s.run('current().messages[1].content'), /갔습니다/);
});
t('기록이 기억 한도를 넘으면 답변과 가까운 대목만 넣는다', async () => {
  const s = await open();
  s.$('openRoom').click();
  const far = Array.from({ length: 3000 }, (_, i) => `${i}번째 회의에서는 예산 집행 계획과 물품 구입 절차를 논의하였습니다.`).join('\n');
  s.ctx.__d = [{ name: '회의록.txt', role: '기타', text: far }, DOCS[0]];
  s.run('roomPending = __d.map(x => ({ ...x })); roomRenderFiles();');
  assert.match(s.$('roomRoom').textContent, /넘어서/);
  s.$('roomStart').click();
  await until(() => s.run('room?.record && !room.running'), '준비되지 않음');
  type(s, areas(s)[1], '그날 체육관에 가지 않았습니다.'); press(s, areas(s)[1], 'Enter');
  await idle(s);
  const ask = s.calls.find(c => /체육관에 가지/.test(c.messages.at(-1).content)).messages.at(-1).content;
  assert.ok(ask.length < 9000, `넣은 글 ${ask.length}자`); assert.match(ask, /19:10에 체육관에/);
});

let bad = 0;
for (const [name, fn] of tests) {
  rejected.length = 0;
  try { await fn(); if (rejected.length) throw rejected[0]; console.log('[ok] ' + name); }
  catch (e) { bad++; console.log(`[실패] ${name}\n   ${String(e.stack || e).split('\n').slice(0, 4).join('\n   ')}`); }
}
console.log(bad ? `실패 ${bad}건` : `모두 통과 (${tests.length}건)`);
process.exit(bad ? 1 : 0);
