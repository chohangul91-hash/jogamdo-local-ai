// 오탈자 검수(web/typo.js) 시험. 사용법(저장소 루트): node scripts/test_typo.mjs [저장소 경로]
// 앞쪽은 순수 함수, 뒤쪽은 web/index.html 을 그대로 열어 가짜 모델로 검수해 본다. 자료는 모두 지어낸 것이다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openScreen } from './fake_dom.mjs';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const rejected = [];
process.on('unhandledRejection', e => rejected.push(e));
const tests = [], t = (name, fn) => tests.push([name, fn]);
const until = async (ok, why) => { for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 5)); } throw new Error(why); };
const json = d => ({ ok: true, status: 200, json: async () => structuredClone(d), text: async () => JSON.stringify(d), headers: { get: () => null } });
const lib = openScreen(ROOT, { fetch: async () => json({}) });
const js = (code, vars = {}) => { Object.assign(lib.ctx, vars); return JSON.parse(lib.run(`JSON.stringify(${code})`)); };
const rules = (T, N = []) => js('typoRules(T, N).map(f => f.a + "→" + f.b)', { T, N });
const kind = (a, b, N = []) => js('typoKind(A, B, N)', { A: a, B: b, N });

t('뻔한 오탈자는 AI 없이 찾고, 비슷하게 생긴 바른 말은 건드리지 않는다', () => {
  assert.deepEqual(rules('사실이 확인됀다. 부탁하엿고 멍이 들엇으나 병원에 가지 안았다고 하였다. 거절할수 없었다. 몇일 뒤 노트북을를 보았다. 그냥 서명하였다다고 말했다.. 사실 사실이 있다. 해당돼지 않는다.'),
    ['확인됀다→확인된다', '부탁하엿고→부탁하였고', '들엇으나→들었으나', '안았다고→않았다고', '거절할수→거절할 수', '몇일→며칠', '노트북을를→노트북을', '서명하였다다고→서명하였다고', '말했다..→말했다.', '사실 사실이→사실이', '해당돼지→해당되지']);
  assert.deepEqual(rules('무엇으로 빼앗다. 실수 없이 하였다. 토지 안으로 들어갔다. 협의의 의의가 있다. 하나 하나 보았다. 비웃으며 벗었다. 그것은 이가명 선수가 한 말이다. 말이 많다... 바다가 넓다고 했다. 돼지 두 마리가 있다.'), []);
});
t('이름 뒤 조사와 한 글자 틀린 이름을 찾되, 비슷한 이름의 다른 사람은 건드리지 않는다', () => {
  const doc = '신고인: 나신고\n참고인: 마참고\n신고인 나신고은 직원이다. 참고인 마참고는 보았다. 참고인 마참고의 말이다. 참고인 마참거는 갔다.';
  assert.deepEqual(js('typoRules(T, typoNames(T)).map(f => f.a + "→" + f.b)', { T: doc }), ['나신고은→나신고는', '마참거는→마참고는']);
  assert.deepEqual(rules('참고인 김민수는 갔다. 참고인 김민주는 왔다.', ['김민수', '김민주']), []);
});
t('AI가 바꾼 것 가운데 오탈자만 남기고 말투·숫자·이름을 바꾼 것은 버린다', () => {
  assert.equal(kind('요쳥하였다', '요청하였다'), '오타'); assert.equal(kind('괸하여', '관하여'), '오타'); for (const [a, b] of [['부탁한적은', '부탁한 적은'], ['다녀온것은', '다녀온 것은'], ['바쁘기때문에', '바쁘기 때문에'], ['하지않는다', '하지 않는다'], ['할수있다', '할 수 있다'], ['두건은', '두 건은'], ['확인 된다', '확인된다'], ['팀장 이', '팀장이']]) assert.equal(kind(a, b), '띄어쓰기', a);
  assert.equal(kind('피신고인는', '피신고인은'), '조사'); assert.equal(kind('신고인의의', '신고인의'), '중복'); assert.equal(kind('사실 사실이', '사실이'), '중복');
  for (const [a, b] of [['근무평정을', '근무평가를'], ['시켰습니다.', '시켰다.'], ['260권만', '26권만'], ['확인된다', '확인된다.'], ['말했다', '진술하였다'], ['있다.(주', '있다. (주'], ['또 사용했다고', '사용했다고'], ['대면조사', '대면 조사'], ['적혀있다', '적혀 있다'], ['일하였다고', '일했다고'], ['본인의', '본인'], ['시간이 늘어', '시간이 늘어나'], ['신고 내용', '신고내용'], ['초과근무수당', '초과 근무 수당'], ['확인된다', '확인 된다'], ['차를 썼다', '그 차를 썼다'], ['조 사 결 과', '조사결과'], ['그냥', '']]) assert.equal(kind(a, b), '', `${a}→${b}`);
  assert.equal(kind('나신고', '나 신고', ['나신고']), ''); assert.equal(kind('진술하\n였다', '진술하였다'), '');  // PDF에서 줄이 갈라진 낱말
});
t('자료 이름표는 보지 않고, 겹친 자리는 하나로, 고친 뒤에도 나머지 글은 그대로다', () => {
  const d = js('typoDiff(T, R).edits', { T: '말을 하였다. [3_피신고인_문답조서.txt] 병언에 갔다.', R: '말을 하였다. 병원에 갔다.' });
  assert.deepEqual(d.map(e => [e.a, e.b]), [['병언에', '병원에']]);
  const T = '가. 병언에 갔고 확인됀다.\n나. 병언에 갔다.', L = [{ i: T.lastIndexOf('병언'), a: '병언', b: '병원' }, { i: T.indexOf('확인됀'), a: '확인됀다', b: '확인된다' }];
  assert.equal(js('typoApply(T, L)', { T, L }), '가. 병언에 갔고 확인된다.\n나. 병원에 갔다.');
  const long = '가나다라 마바사 아자차. '.repeat(120), cut = js('typoCut(T)', { T: long + '\n짧은 줄입니다' });
  assert.ok(cut.every(p => p.text.length <= 620)); assert.ok(cut.every(p => (long + '\n짧은 줄입니다').slice(p.i, p.i + p.text.length) === p.text));
});

/* ---------- 화면 ---------- */
const REPORT = { role: 'assistant', task: 'report', content: '■ Ⅳ-3. 확인된 사실\n\n병언에 간 사실이 확인됀다. 신고인은 "병언에 갓다"라고 진술하였다.', parts: [{ title: 'Ⅳ-3. 확인된 사실', slot: 'facts', text: '병언에 간 사실이 확인됀다. 신고인은 "병언에 갓다"라고 진술하였다.' }] };
const FIX = ask => ask.replaceAll('병언에', '병원에').replaceAll('확인됀다', '확인된다').replaceAll('갓다', '갔다');
async function open({ model = FIX, message = REPORT, extract } = {}) {
  const calls = [], c = { id: 'c1', title: '시험', task: 'report', messages: [{ role: 'user', content: '써줘', attachments: [{ name: '1_신고서.txt', role: '신고인', text: '신고인: 나신고\n병언에 갓다' }] }, structuredClone(message)] };
  const fetch = async (url, opts = {}) => {
    url = String(url);
    if (url.endsWith('/api/tags')) return json({ models: [{ name: 'gemma4:12b-it-qat' }, { name: 'gemma4:e4b-it-qat' }] });
    if (url.endsWith('/api/chat')) { const body = JSON.parse(opts.body); calls.push(body); return json({ message: { content: await model(body.messages.at(-1).content, body) } }); }
    if (url === '/api/state') return json(opts.method === 'PUT' ? { rev: 2 } : { projects: [], chats: [c], settings: {}, rev: 1 });
    if (url === '/api/config') return json({ ctx: 40960, engine: 'ollama', regs: 0 });
    if (url === '/api/mcp/tools') return json({ servers: [] });
    if (url.startsWith('/api/regs')) return json({ regs: [] });
    if (url.startsWith('/api/extract')) return json(extract || {});
    return json({ models: [] });
  };
  const s = openScreen(ROOT, { fetch });
  await until(() => s.run('stateLoaded') && !s.run('initBusy') && s.$('model').value, '화면이 열리지 않음');
  s.run("currentId = 'c1'; renderMsgs()");
  return { ...s, calls };
}
const button = (s, re, box = s.$('msgs')) => box.querySelectorAll('button').find(b => re.test(b.textContent));
const idle = s => until(() => s.run('typo && !typo.busy'), '검수가 끝나지 않음');
const rows = s => s.$('typoRows').querySelectorAll('.ty-row').map(r => [r.querySelector('input').checked, r.querySelector('.ty-fix').textContent]);

t('보고서 아래 단추 한 번으로 검수하고, 따온 말은 고르지 않은 채 두며, 고른 것만 고친다', async () => {
  const s = await open();
  button(s, /오탈자 검수/).click(); await idle(s);
  assert.equal(s.$('typoSetup').hidden, true);
  assert.deepEqual(rows(s), [[true, '병언에 → 병원에'], [true, '확인됀다 → 확인된다'], [false, '병언에 → 병원에'], [false, '갓다 → 갔다']]);
  assert.match(s.$('typoRows').textContent, /기록에도 이렇게 적혀 있어요/);
  assert.equal(s.calls[0].model, 'gemma4:e4b-it-qat'); assert.equal(s.calls[0].options.temperature, 0);
  s.$('typoDone').click(); await until(() => !s.$('typoDlg').open, '닫히지 않음');
  assert.equal(s.run("current().messages[1].parts[0].text"), '병원에 간 사실이 확인된다. 신고인은 "병언에 갓다"라고 진술하였다.');
  assert.match(s.run('current().messages[1].content'), /병원에 간 사실이 확인된다/);
});
t('초안 화면에서 쓴 보고서는 그 화면의 글도 함께 고쳐, 다시 열어도 되돌아가지 않는다', async () => {
  const s = await open({ message: { ...REPORT, polish: true, content: '', parts: [] } });
  s.run(`(() => { const c = current(), m = c.messages[1]; c.polish = { items: { facts: { draft: '가. 병언에 관련\\n병언에 감', done: '가. 병언에 관련\\n병언에 감', out: [{ head: '가. 병언에 관련' }, { mark: '', text: '병언에 감', under: '가. 병언에 관련', res: '병언에 간 사실이 확인됀다.' }] } } };
    polishWrite({ c, sources: [] }); renderMsgs(); })()`);
  button(s, /오탈자 검수/).click(); await idle(s); s.$('typoDone').click(); await until(() => !s.$('typoDlg').open, '닫히지 않음');
  const want = '가. 병원에 관련\n병원에 간 사실이 확인된다.';
  assert.equal(s.run('current().messages[1].parts[0].text'), want);
  s.run('polishWrite({ c: current(), sources: [] })'); assert.equal(s.run('current().messages[1].parts[0].text'), want);
  assert.equal(s.run('polishLeft(current().polish.items.facts)'), false);  // 다시 다듬을 것으로 보이지 않는다
});
t('왼쪽 메뉴에서 파일을 넣거나 글을 붙여 넣어 검수하고, 고친 글을 복사한다', async () => {
  const s = await open({ extract: { text: '병언에 갔다고 진술하였다.' } }), copied = [];
  s.ctx.navigator.clipboard = { writeText: async x => { copied.push(x); } };
  s.$('openTypo').click(); assert.equal(s.$('typoSetup').hidden, false); assert.match(s.$('typoHere').textContent, /조사결과보고서 검수/);
  await s.run("typoFromFile([{ name: '보고서.hwpx' }])"); await idle(s);
  assert.deepEqual(rows(s), [[true, '병언에 → 병원에']]);
  s.$('typoDone').click(); await until(() => copied.length, '복사되지 않음'); assert.equal(copied[0], '병원에 갔다고 진술하였다.');
  s.$('typoText').value = '사실이 확인됀다고 하였다.'; s.$('typoStart').click(); await idle(s);
  assert.deepEqual(rows(s), [[true, '확인됀다고 → 확인된다고']]);
});
t('엔진이 답하지 않아도 코드가 찾은 것은 남고, 닫으면 멈춘다. 옮기다 문장을 빠뜨리면 알린다', async () => {
  let s = await open({ model: async () => { throw new Error('꺼짐'); } });
  button(s, /오탈자 검수/).click(); await idle(s);
  assert.ok(rows(s).some(r => /확인됀다/.test(r[1]))); assert.match(s.$('typoSum').textContent, /다 보지 못했어요/);
  s = await open({ model: () => '네.' }); button(s, /오탈자 검수/).click(); await idle(s);
  assert.match(s.$('typoSum').textContent, /1문단은 AI가 제대로 읽지 못했어요/);
  let hold; s = await open({ model: () => new Promise(r => { hold = r; }) });
  button(s, /오탈자 검수/).click(); await until(() => hold, '부르지 않음'); s.$('typoDlg').close(); s.$('typoDlg').dispatchEvent(new s.ctx.Event('close')); hold('네.');
  await new Promise(r => setTimeout(r, 20)); assert.equal(s.run('typo'), null);
});

let bad = 0;
for (const [name, fn] of tests) {
  rejected.length = 0;
  try { await fn(); if (rejected.length) throw rejected[0]; console.log('[ok] ' + name); }
  catch (e) { bad++; console.log(`[실패] ${name}\n   ${String(e.stack || e).split('\n').slice(0, 14).join('\n   ')}`); }
}
console.log(bad ? `실패 ${bad}건` : `모두 통과 (${tests.length}건)`);
process.exit(bad ? 1 : 0);
