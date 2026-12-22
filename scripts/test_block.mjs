// 블록으로 보고서 만들기(web/block.js) 시험. 사용법(저장소 루트): node scripts/test_block.mjs [저장소 경로]
// 앞쪽은 함수, 뒤쪽은 분석이 끝난 대화를 열어 블록을 놓고 한글로 저장하기까지 가짜 모델로 해 본다. 자료는 모두 지어낸 것이다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openScreen } from './fake_dom.mjs';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const rejected = [];
process.on('unhandledRejection', e => rejected.push(e));
const tests = [], t = (name, fn) => tests.push([name, fn]);
const until = async (f, why) => { for (let i = 0; i < 400; i++) { if (await f()) return; await new Promise(r => setTimeout(r, 5)); } throw new Error(why); };
const json = v => ({ ok: true, status: 200, json: async () => v, text: async () => JSON.stringify(v), headers: { get: () => null } });
const odds = p => ({ message: { content: p >= .5 ? 'A' : 'B' }, logprobs: [{ top_logprobs: [{ token: 'A', logprob: Math.log(p) }, { token: 'B', logprob: Math.log(1 - p) }] }] });

const HDR = '| 세부사실 | 신고인 측 진술 | 피신고인 진술 | 관계인·자료 | 판정 |\n| :--- | :--- | :--- | :--- | :--- |';
const TABLE = `#### 신고취지 1: [I1] 창고 문 파손\n\n${HDR}
| 창고 문을 찬 사실 | "팀장님이 창고 문을 발로 찼습니다" (신고서) | "문을 찬 것은 맞습니다" (피신고인 문답조서) | 없음 | 확인(본인 인정) |
| 문을 찬 횟수 | "두 번 찼습니다" (신고서) | "한 번뿐이었습니다" (피신고인 문답조서) | "문 차는 소리를 한 번 들었습니다" (참고인 최다상 확인서) | 진술 충돌 |
| 수리비 | 없음 | 없음 | "수리비 120,000원" (수리 내역) | 확인(독립 자료) |

#### 신고취지 2: [I2] 야간 근무 지시\n\n${HDR}
| 야간 근무를 시킨 사실 | "밤에 나오라고 했습니다" (신고서) | 없음 | 없음 | 한쪽 진술뿐 |`;
const DOCS = [['신고서', '팀장님이 창고 문을 발로 찼습니다. 두 번 찼습니다. 밤에 나오라고 했습니다.', '신고서'], ['피신고인 문답조서', '문 1. 문을 찼습니까?\n답: 문을 찬 것은 맞습니다. 한 번뿐이었습니다.', ''], ['참고인 최다상 확인서', '문 차는 소리를 한 번 들었습니다.', '참고인'], ['수리 내역', '수리비 120,000원', '']];
const STEPS = [
  { title: 'Ⅰ·Ⅱ', slots: [['overview', '사건 개요'], ['progress', '조사 주요 경과']], text: '=== 사건 개요 ===\n사건번호: 20990002\n신고일: 2099. 4. 1.\n사건명: 창고 문 파손 의혹\n신고인: 김가상\n피신고인: 박나상\n=== 조사 주요 경과 ===\n• 2099. 4. 1. 신고 접수\n• 2099. 4. 9. 피신고인 박나상 대면조사' },
  { title: 'Ⅲ. 신고취지', slot: 'purpose', text: '신고인은 조사를 요청하였다. [신고서]\n가. 신고인은 피신고인이 창고 문을 찼다고 주장하였다. [신고서]' },
  { title: 'Ⅳ-1. 기초사실', slot: 'basic', text: '가. 신고인은 창고팀 직원이다. [신고서]' },
  { title: 'Ⅳ-2', slot: 'statements', text: '가. 신고인 (김가상)\n(파손 관련)\n팀장이 창고 문을 찼다고 진술하였다. [신고서]\n\n나. 참고인 최다상\n문 차는 소리를 들었다고 진술하였다. [참고인 최다상 확인서]\n\n다. 피신고인 박나상\n(파손 관련) 문을 찬 것은 맞다고 진술하였다. [피신고인 문답조서]' },
  { title: '대조표', text: TABLE }
];
const user = () => ({ role: 'user', content: '조사결과보고서 작성해줘', task: 'report', attachments: DOCS.map(([name, text, role]) => ({ name: name + '.txt', text, role })) });
const paused = () => ({ id: 'c1', title: '가상 사건', task: 'report', messages: [user()], progress: { task: 'report', pieces: [], issuePause: { stepIndex: 4, items: [{ id: 'I1', title: '창고 문 파손', mode: 'main' }, { id: 'I2', title: '야간 근무 지시', mode: 'main' }] }, steps: STEPS.map(sp => ({ sp: { ...sp }, part: sp.text, meta: '', notes: [], issues: [] })) } });
const finished = () => ({ id: 'c1', title: '끝난 사건', task: 'report', messages: [user(), { role: 'assistant', task: 'report', content: '보고서', parts: [...STEPS, { title: 'Ⅳ-3. 확인된 사실', slot: 'facts', text: '가. 문을 찬 사실이 확인된다.' }] }] });

const ROWS = [[/수리비/, '수리 내역에 따르면 수리비가 120,000원인 사실이 확인된다.'], [/창고 문을 찬/, '피신고인은 창고 문을 찬 사실을 인정하였다.'], [/야간 근무/, '신고인은 피신고인이 밤에 나오라고 했다고 진술하였다.']];
const MODEL = (ask, body) => {
  if (/A 또는 B 한 글자/.test(ask)) return odds(.05);
  const sys = body.messages[0].content;
  if (/신고취지"를 쓴다/.test(sys)) return { message: { content: '신고인은 피신고인이 밤에 나오라고 했다고 주장하였다.' } };
  if (/대조표 한 줄을 받아/.test(sys)) return { message: { content: ROWS.find(([k]) => k.test(ask))?.[1] || '' } };
  if (/문 수리는 끝남/.test(ask)) return { message: { content: '창고 문 수리는 완료되었다.' } };
  return { message: { content: '피신고인이 스스로 인정한 점을 고려하였다.' } };
};
async function open({ model = MODEL, chats = [paused()], at = 'c1', asks } = {}) {
  const calls = [], posts = [];
  const fetch = async (url, opts = {}) => {
    url = String(url);
    const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    if (url.endsWith(':11434/api/tags')) return json({ models: [{ name: 'gemma4:e4b-it-qat' }] });
    if (url.endsWith(':11434/api/chat')) { calls.push(body); return json(await model(body.messages.at(-1).content, body)); }
    if (url.includes(':11434')) return json({ models: [] });
    if (url === '/api/state') return json(opts.method === 'PUT' ? { rev: 2 } : { projects: [], chats, settings: {}, rev: 1 });
    if (url === '/api/home') return json({ home: '/home/test' });
    if (url === '/api/config') return json({ ctx: 40960, engine: 'ollama', regs: 0 });
    if (url === '/api/mcp/tools') return json({ servers: [] });
    if (url.startsWith('/api/regs')) return json({ regs: [] });
    if (url === '/api/export') { posts.push(body); return json({ files: ['/tmp/a.hwpx'] }); }
    return json({});
  };
  const s = openScreen(ROOT, { fetch, ...(asks ? { asks } : {}) });
  await until(() => s.run('stateLoaded') && !s.run('initBusy') && s.$('model').value, '화면이 열리지 않음');
  s.run(`currentId = ${JSON.stringify(at)}; renderMsgs()`);
  return { ...s, calls, posts };
}
const button = (s, re, box = s.$('msgs')) => box.querySelectorAll('button').find(b => re.test(b.textContent));
const start = async s => { button(s, /^블록으로 (?:보고서 )?만들기$/).click(); await until(() => s.run('Boolean(block)') && s.$('blockDlg').open, '블록 화면이 열리지 않음'); await new Promise(r => setTimeout(r, 5)); };
const put = s => JSON.parse(s.run('JSON.stringify(block.bk.put)'));
const cards = s => s.$('blockList').querySelectorAll('.bl-card');
const card = (s, re) => cards(s).find(e => re.test(e.querySelector('.bl-text').textContent));
const SLOT = ['progress', 'purpose', 'basic', 'statements', 'facts', 'conclusion', 'measures'];
const part = (s, slot) => s.$('blockParts').querySelectorAll('.bl-part')[SLOT.indexOf(slot)];
const zone = (s, slot, i = 0) => part(s, slot).querySelectorAll('.bl-zone')[i];
const drag = (from, to, y = 0) => {
  const e = { preventDefault() {}, stopPropagation() {}, clientY: y, dataTransfer: { setData() {}, types: [] } };
  from.ondragstart(e); to.ondragover?.(e); to.ondrop(e); from.ondragend(e);
};
const finish = async s => { s.$('blockGo').click(); await until(() => s.run('polish && !polish.running && POLISH_PARTS.every(p => polishByCode(p) || !polishLeft(polish.c.polish.items[p.slot]))'), '마무리가 끝나지 않음'); };
const shown = (s, slot) => { const i = [...s.run('POLISH_PARTS.map(p => p.slot)')].indexOf(slot); return s.$('polishRows').querySelectorAll('.po-row')[i].textContent; };
const drafts = s => JSON.parse(s.run('JSON.stringify(blockDrafts(block.bk, block.sources, block.ix))'));

t('분석이 쓴 글과 대조표가 한 줄씩 블록이 되고, 처음에는 어울리는 칸에 놓인다(말이 다르거나 한쪽 말뿐인 것은 빼 둔다)', async () => {
  const s = await open(); await start(s);
  const p = put(s);
  assert.deepEqual(p.progress, ['progress:0', 'progress:1']); assert.deepEqual(p.purpose, ['purpose:0', 'purpose:1']); assert.deepEqual(p.basic, ['basic:0']);
  assert.deepEqual([p['statements:0'], p['statements:1'], p['statements:2']], [['statements:0'], ['statements:1'], ['statements:2']]);
  assert.deepEqual(p['facts:I1'], ['I1:0', 'I1:2']); assert.equal(p['facts:I2'], undefined);
  assert.equal(cards(s).length, 12);
  assert.match(card(s, /문을 찬 횟수/).textContent, /서로 말이 다름/); assert.doesNotMatch(card(s, /문을 찬 횟수/).textContent, /넣은 곳/);
  assert.match(card(s, /창고 문을 찬 사실/).textContent, /넣은 곳: 확인된 사실/);
  assert.equal(s.$('blockSum').textContent, '넣음 10 · 안 넣음 2 (서로 말이 다른 것 1) · 결론 방향을 안 고른 쟁점 1');
});
t('그대로 두고 만들면 분석이 쓴 글이 바뀌지 않는다', async () => {
  const s = await open(); await start(s);
  const d = drafts(s), plain = x => x.replace(/^= /gm, '');
  assert.equal(d.progress, '2099. 4. 1. 신고 접수\n2099. 4. 9. 피신고인 박나상 대면조사');
  assert.equal(plain(d.purpose), STEPS[1].text); assert.equal(plain(d.basic), STEPS[2].text);
  assert.equal(plain(d.statements), '가. 신고인 (김가상)\n(파손 관련) 팀장이 창고 문을 찼다고 진술하였다. [신고서]\n\n나. 참고인 최다상\n문 차는 소리를 들었다고 진술하였다. [참고인 최다상 확인서]\n\n다. 피신고인 박나상\n(파손 관련) 문을 찬 것은 맞다고 진술하였다. [피신고인 문답조서]');
});
t('끌어다 놓으면 그 칸에 들어가고, 같은 블록을 여러 칸에 넣을 수 있고, 놓은 것을 옮기면 앞 칸에서는 빠진다', async () => {
  const s = await open(); await start(s);
  drag(card(s, /야간 근무를 시킨/), zone(s, 'purpose')); drag(card(s, /야간 근무를 시킨/), zone(s, 'facts', 1));
  assert.ok(put(s).purpose.includes('I2:0')); assert.deepEqual(put(s)['facts:I2'], ['I2:0']);
  assert.match(card(s, /야간 근무를 시킨/).textContent, /넣은 곳: 신고취지, 확인된 사실/);
  assert.match(zone(s, 'facts', 1).textContent, /⚠ 한쪽 말뿐이라 확인된 사실로 쓰지 않고 진술로 써요/); assert.match(zone(s, 'purpose').textContent, /신고인의 주장으로 써요/);
  const item = () => zone(s, 'facts', 1).querySelector('.bl-item');
  drag(item(), zone(s, 'conclusion', 1)); assert.deepEqual(put(s)['facts:I2'], []); assert.deepEqual(put(s)['conclusion:I2'], ['I2:0']);
  drag(card(s, /야간 근무를 시킨/), zone(s, 'purpose')); assert.equal(put(s).purpose.filter(x => x === 'I2:0').length, 1);  // 같은 칸에는 한 번만
  const it = zone(s, 'purpose').querySelectorAll('.bl-item'); drag(it.at(-1), it[1], -1); assert.deepEqual(put(s).purpose, ['purpose:0', 'I2:0', 'purpose:1']);  // 놓인 블록 앞으로
  assert.match(drafts(s).purpose, /^= 신고인은 조사를[^\n]*\n가\. ▸ 야간 근무[^\n]*\n= 나\. 신고인은 피신고인이 창고/);
  button(s, /^빼기$/, zone(s, 'conclusion', 1)).click(); assert.deepEqual(put(s)['conclusion:I2'], []);
});
t('밖에서 끌고 온 글은 받지 않고, 끌지 않고도 눌러서 넣을 수 있다', async () => {
  const s = await open(); await start(s);
  const before = JSON.stringify(put(s)), z = zone(s, 'purpose');
  z.ondrop({ preventDefault() { throw new Error('받으면 안 됨'); }, stopPropagation() {}, dataTransfer: {} }); assert.equal(JSON.stringify(put(s)), before);
  assert.equal(button(s, /여기에 넣기/, s.$('blockParts')), undefined);
  card(s, /문을 찬 횟수/).querySelector('.bl-pick').click();
  assert.match(card(s, /문을 찬 횟수/).className, /sel/);
  button(s, /여기에 넣기/, zone(s, 'facts', 0)).click();
  assert.deepEqual(put(s)['facts:I1'], ['I1:0', 'I1:2', 'I1:1']); assert.equal(button(s, /여기에 넣기/, s.$('blockParts')), undefined);
  assert.match(zone(s, 'facts', 0).textContent, /⚠ 서로 말이 달라/);
});
t('장 위에 놓으면 제 쟁점과 말한 사람의 칸으로 가고, 그 사람의 말만 들어간다', async () => {
  const s = await open(); await start(s);
  drag(card(s, /문을 찬 횟수/), part(s, 'statements'));
  const p = put(s); assert.deepEqual([p['statements:0'].at(-1), p['statements:1'].at(-1), p['statements:2'].at(-1)], ['I1:1', 'I1:1', 'I1:1']);
  const [a, b, c] = drafts(s).statements.split('\n\n');
  assert.match(a, /\(창고 문 파손 관련\) 신고인은 "두 번 찼습니다"라고 진술하였다\. \[신고서\.txt\]$/); assert.doesNotMatch(a, /한 번/);
  assert.match(b, /참고인은 "문 차는 소리를 한 번 들었습니다"라고 진술하였다\. \[참고인 최다상 확인서\.txt\]$/); assert.match(c, /피신고인은 "한 번뿐이었습니다"라고 진술하였다\. \[피신고인 문답조서\.txt\]$/);
  drag(card(s, /^수리비$/), zone(s, 'statements', 0)); assert.ok(!put(s)['statements:0'].includes('I1:2')); assert.match(s.$('blockSum').textContent, /신고인.*의 말이 없어/);
  drag(card(s, /야간 근무를 시킨/), part(s, 'facts')); assert.deepEqual(put(s)['facts:I2'], ['I2:0']);
  drag(card(s, /^신고 접수|신고 접수$/), part(s, 'facts')); assert.match(s.$('blockSum').textContent, /어느 쟁점인지/);
  button(s, /여기에 넣기/, zone(s, 'facts', 1)).click(); assert.deepEqual(put(s)['facts:I2'], ['I2:0', 'progress:0']);  // 고르기만 하면 되게 블록이 골라져 있다
  const tab = re => button(s, re, s.$('blockJump')); assert.match(s.$('blockJump').textContent, /조사 주요 경과 2.*신고취지 2/);
  drag(card(s, /야간 근무를 시킨/), tab(/^신고취지/)); assert.ok(put(s).purpose.includes('I2:0')); assert.match(tab(/^신고취지/).textContent, /3$/);
});
t('조사 경과는 날짜 순으로 놓이고, 해가 빠지면 사건의 해를 채우고, 날짜가 없으면 알린다', async () => {
  const s = await open(); await start(s);
  for (const x of ['4/5 창고 현장 확인', '추가 자료 요청']) { s.$('blockText').value = x; s.$('blockAdd').click(); button(s, /여기에 넣기/, zone(s, 'progress')).click(); }
  assert.equal(drafts(s).progress, '2099. 4. 1. 신고 접수\n2099. 4. 5. 창고 현장 확인\n2099. 4. 9. 피신고인 박나상 대면조사\n추가 자료 요청');
  assert.deepEqual(zone(s, 'progress').querySelectorAll('.bl-item').map(e => e.querySelector('.bl-text').textContent), ['2099. 4. 1. 신고 접수', '4/5 창고 현장 확인', '2099. 4. 9. 피신고인 박나상 대면조사', '추가 자료 요청']);
  assert.match(zone(s, 'progress').textContent, /⚠ 날짜가 없어/);
  for (const [raw, want] of [['2099년 4월 3일 방문', '2099. 4. 3. 방문'], ['2098. 12. 30. 접수', '2098. 12. 30. 접수'], ['3명 조사', '3명 조사'], ['2099. 4. 1. ~ 4. 3. 현장 조사', '2099. 4. 1. ~ 4. 3. 현장 조사']]) { s.ctx.R = raw; assert.equal(s.run("blockDate(R, '2099').text"), want, raw); }
});
t('다른 칸으로 옮긴 진술에는 누구의 말인지 붙고, 신고인의 말이 없는 사실은 신고취지에서 알려 준다', async () => {
  const s = await open(); await start(s);
  drag(card(s, /문 차는 소리를 들었다고/), zone(s, 'facts', 0)); assert.match(drafts(s).facts, /= 참고인 최다상은 문 차는 소리를 들었다고 진술하였다/);
  drag(card(s, /^수리비$/), zone(s, 'purpose')); assert.match(zone(s, 'purpose').textContent, /⚠ 기록에서 신고인의 말을 찾지 못했어요/);
});
t('신고취지 문장: 주장으로 쓰지 않았거나 신고인의 말과 어긋나면 원문 인용으로 바꾼다', async () => {
  const s = await open(); s.ctx.S = DOCS.map(([name, text, role]) => ({ name: name + '.txt', text, role })); s.ctx.L = '▸ 창고 문을 찬 사실 │ 신고인 "팀장님이 창고 문을 발로 찼습니다"(신고서) │ 신고 내용';
  const claim = async text => { s.ctx.W = async () => text; return s.run('pickClaim(W, null, L, S)'); };
  let r = await claim('신고인은 피신고인이 창고 문을 발로 찼다고 주장하였다.'); assert.equal(r.text, '신고인은 피신고인이 창고 문을 발로 찼다고 주장하였다. [신고서.txt]'); assert.equal(r.plain, false);
  for (const bad of ['피신고인이 창고 문을 발로 찬 사실이 확인된다.', '신고인은 피신고인이 창고 문을 3번 찼다고 주장하였다.']) { r = await claim(bad); assert.equal(r.plain, true, bad); assert.equal(r.text, '신고인은 창고 문을 찬 사실과 관련하여 "팀장님이 창고 문을 발로 찼습니다"라고 주장하였다. [신고서.txt]'); }
  s.ctx.L = '▸ 문을 찬 횟수 │ 신고인 "두 번 찼습니다"(신고서) │ 신고 내용';
  assert.equal((await claim('신고인은 피신고인이 창고 문을 찼다고 주장하였다.')).text, '신고인은 문을 찬 횟수와 관련하여 "두 번 찼습니다"라고 주장하였다. [신고서.txt]');  // 횟수가 빠짐
  for (const good of ['신고인은 피신고인이 두 차례 찼다고 주장하였다.', '신고인은 피신고인이 2회 찼다고 주장하였다.']) assert.equal((await claim(good)).plain, false, good);
  s.ctx.L = '▸ 5월 26일 운반 지시 │ 신고인 "5월 12일과 5월 26일에 짐을 날랐고"(신고서) │ 신고 내용';
  assert.equal((await claim('신고인은 피신고인의 지시로 5월 26일에 짐을 날랐다고 주장하였다.')).plain, false); assert.equal((await claim('신고인은 피신고인의 지시로 짐을 날랐다고 주장하였다.')).plain, true);
  s.ctx.L = '▸ 짐 운반 지시 │ 신고인 "짐을 찾아다 드렸습니다"(신고서) │ 신고 내용'; assert.deepEqual([...(await claim('신고인은 피신고인이 짐을 찾아다 드렸다고 주장하였다.')).why], ['한 사람이 바뀜']);
  r = await claim('신고인은 피신고인의 지시로 짐을 찾아다 드렸다고 주장하였다.'); assert.equal(r.plain, false); assert.match(r.text, /지시로 짐을 찾아다 주었다고 주장하였다/);
  s.ctx.L = '▸ 야간 근무 지시 │ 신고인 "밤까지 남아서 정리했습니다"(신고서) │ 신고 내용'; assert.deepEqual([...(await claim('신고인은 피신고인이 밤까지 남아서 정리했다고 주장하였다.')).why], ['시킨 일인데 피신고인이 한 일로 씀']);
  s.ctx.L = '▸ 서류철이 팔에 맞은 사실 │ 신고인 "서류철이 제 팔에 맞았습니다"(신고서) │ 신고 내용'; assert.deepEqual([...(await claim('신고인은 피신고인이 서류철로 자신을 때렸다고 주장하였다.')).why], ['신고 내용에 없는 말: 때렸']);
  s.ctx.S = [{ name: '1_신고서.txt', role: '신고서', text: '신고인: 김가상(사원)\n피신고인: 박나상(팀장)' }]; s.ctx.L = '▸ 자녀 등원 지시 │ 신고인 "팀장님 자녀를 데려다줬고"(신고서) │ 신고 내용';
  assert.equal((await claim('신고인은 피신고인이 자신의 자녀를 데려다주라고 지시했다고 주장하였다.')).text, '신고인은 피신고인이 피신고인의 자녀를 데려다주라고 지시했다고 주장하였다. [1_신고서.txt]');
  s.ctx.S = DOCS.map(([name, text, role]) => ({ name: name + '.txt', text, role })); s.ctx.L = '▸ 야간 근무 지시 │ 신고인 "밤까지 남아서 정리했습니다"(신고서) │ 신고 내용';
  assert.equal((await claim('신고인은 피신고인이 자신에게 밤까지 남아서 정리하게 했다고 주장하였다.')).plain, false);
  s.ctx.L = '▸ 수리비 부담 │ 신고 내용'; r = await claim('쓰면 안 됨'); assert.equal(r.text, '신고인은 수리비 부담을 주장하였다.'); assert.match(r.probs[0].why, /신고인의 말을 찾지 못했어요/);
});
t('놓은 것만으로 보고서가 되고, 칸마다 문장이 다르고, 고른 결론은 그대로 들어가며, 한글로 저장된다', async () => {
  const s = await open(); await start(s);
  drag(card(s, /야간 근무를 시킨/), zone(s, 'purpose')); drag(card(s, /야간 근무를 시킨/), zone(s, 'facts', 1));
  button(s, /직접 적기/, zone(s, 'basic')).click();
  const a = zone(s, 'basic').querySelector('.bl-type'); a.value = '창고 문 수리는 끝남'; a.onkeydown({ key: 'Enter', preventDefault() {} });
  assert.ok(zone(s, 'basic').querySelector('.bl-type'), '이어서 적을 수 있어야 함');
  const w = zone(s, 'basic').querySelector('.bl-type'); w.value = ''; w.onblur();
  const dir = zone(s, 'conclusion', 0).querySelector('select'); dir.value = 'admit'; dir.onchange({});
  await finish(s);
  assert.match(shown(s, 'purpose'), /나\. 신고인은 피신고인이 밤에 나오라고 했다고 주장하였다\. \[신고서\.txt\]/);
  assert.match(shown(s, 'facts'), /나\. 야간 근무 지시 관련[\s\S]*신고인은 "밤에 나오라고 했습니다"라고 진술하였다/); assert.match(shown(s, 'facts'), /수리비가 120,000원인 사실이 확인된다/); assert.doesNotMatch(shown(s, 'facts'), /횟수/);
  assert.match(shown(s, 'basic'), /나\. 창고 문 수리는 완료되었다\.[^▸]*직접 적음/); assert.match(shown(s, 'conclusion'), /이 부분 신고 내용은 사실로 인정된다[\s\S]*\[결론 확인 필요\]/);
  assert.ok(!s.calls.some(c => /창고팀 직원|대면조사/.test(c.messages.at(-1).content)), '분석이 쓴 글을 다시 다듬음');
  s.$('polishDone').click(); s.run('if (polish) polishLeave()');
  button(s, /^한글\(\.hwpx\)/).click(); s.run("$('exportForm').onsubmit({ preventDefault() {} })");
  await until(() => s.posts.length, '한글 저장이 나가지 않음');
  const slots = s.posts[0].slots; assert.equal(slots.purpose.split('\n').length, 3); assert.match(slots.progress, /^• 2099\. 4\. 1\. 신고 접수\n• 2099\. 4\. 9\./); assert.match(slots.overview, /20990002/);
  assert.doesNotMatch(JSON.stringify(s.posts[0]), /▸|"= |\\n= |│/);
});
t('다시 놓으면 배치와 직접 적은 것이 남아 있고, 바뀐 블록만 새로 쓴다', async () => {
  const s = await open(); await start(s);
  s.$('blockText').value = '창고 문 수리는 끝남'; s.$('blockAdd').click(); button(s, /여기에 넣기/, zone(s, 'basic')).click();
  await finish(s); s.$('polishDone').click(); s.run('if (polish) polishLeave()');
  const n = s.calls.filter(c => !/A 또는 B/.test(c.messages.at(-1).content)).length;
  button(s, /블록 다시 놓기/).click(); await until(() => s.run('Boolean(block)'), '다시 열리지 않음');
  assert.deepEqual(put(s).basic, ['basic:0', 'own:1']);
  drag(card(s, /야간 근무를 시킨/), zone(s, 'facts', 1));
  await finish(s);
  assert.equal(s.calls.filter(c => !/A 또는 B/.test(c.messages.at(-1).content)).length - n, 1); assert.match(shown(s, 'basic'), /완료되었다/);
  assert.equal(s.run('current().messages.filter(m => m.polish).length'), 1);
});
t('직접 적은 블록은 고치고 지울 수 있고, 처음 배치로 되돌려도 남으며, 모두 빼면 빈 화면이 된다', async () => {
  const s = await open(); await start(s);
  s.$('blockText').value = '문 수리는 끝남'; s.$('blockAdd').click(); button(s, /여기에 넣기/, zone(s, 'measures')).click();
  button(s, /고치기/, card(s, /문 수리는/)).click(); s.$('blockText').value = '문 수리는 끝났음'; s.$('blockAdd').click();
  assert.match(zone(s, 'measures').textContent, /끝났음/); assert.equal(cards(s).filter(e => /문 수리/.test(e.textContent)).length, 1);
  button(s, /^빼기$/, zone(s, 'facts', 0)).click(); s.$('blockAuto').click();
  assert.deepEqual(put(s)['facts:I1'], ['I1:0', 'I1:2']); assert.deepEqual(put(s).measures, ['own:1']);
  s.$('blockEmpty').click(); assert.deepEqual(put(s), {}); assert.match(s.$('blockSum').textContent, /^넣음 0 · 안 넣음 13/);
  s.$('blockGo').click(); await until(() => s.said.some(x => /하나 이상/.test(JSON.stringify(x))), '알림이 없음'); assert.ok(s.$('blockDlg').open);
  button(s, /지우기/, card(s, /문 수리는/)).click(); assert.equal(cards(s).length, 12);
});
t('쟁점을 더해 직접 적은 것을 넣을 수 있고, 쟁점 이름이 소제목이 된다', async () => {
  const s = await open(); await start(s);
  button(s, /쟁점 더하기/, part(s, 'facts')).click();
  const name = zone(s, 'facts', 2).querySelector('.pk-title'); name.value = '출입 기록'; name.oninput({}); name.onchange({});
  s.$('blockText').value = '출입 기록은 없음'; s.$('blockAdd').click(); button(s, /여기에 넣기/, zone(s, 'facts', 2)).click();
  assert.match(drafts(s).facts, /나\. 출입 기록 관련\n출입 기록은 없음\.$/); assert.match(drafts(s).conclusion, /나\. 출입 기록 관련\n= \[결론 확인 필요\]$/);
  button(s, /쟁점 지우기/, zone(s, 'facts', 2)).click(); assert.doesNotMatch(drafts(s).facts, /출입/); assert.ok(card(s, /출입 기록은/), '적은 블록은 남아야 함');
});
t('다 쓴 보고서에서도 다시 분석하지 않고 열리고, 메뉴에서는 분석이 있는 대화를 고르게 한다', async () => {
  const s = await open({ chats: [finished(), { id: 'c2', title: '빈 대화', messages: [] }] }); await start(s);
  assert.deepEqual(put(s)['facts:I1'], ['I1:0', 'I1:2']); assert.equal(s.calls.length, 0); s.$('blockClose').click();
  s.run("currentId = 'c2'; renderMsgs()"); s.$('openBlock').click();
  assert.match(s.$('blockCases').textContent, /창고 문 파손 의혹/); assert.ok(s.$('blockWork').hidden); assert.doesNotMatch(s.$('blockCases').textContent, /빈 대화/);
  button(s, /창고 문 파손 의혹/, s.$('blockCases')).click(); await until(() => s.run('Boolean(block)'), '열리지 않음');
  assert.equal(s.run('currentId'), 'c1'); assert.ok(s.$('blockCases').hidden); assert.ok(!s.$('blockWork').hidden);
});
t('분석을 다시 하면 새 블록으로 바뀌고, 직접 적은 블록과 결론 방향은 그 쟁점으로 옮겨진다', async () => {
  const s = await open(); await start(s);
  s.$('blockText').value = '문 수리는 끝남'; s.$('blockAdd').click(); button(s, /여기에 넣기/, zone(s, 'facts', 1)).click();
  const dir = zone(s, 'conclusion', 1).querySelector('select'); dir.value = 'reject'; dir.onchange({}); s.$('blockClose').click();
  s.ctx.T = TABLE.replace('| 수리비 |', '| 창고 문 수리비 |').replace('[I2]', '[I3]');
  s.run('current().progress.steps[4].sp.text = T; current().progress.issuePause.items[1].id = "I3"; renderMsgs()'); await start(s);
  assert.ok(card(s, /창고 문 수리비/)); assert.deepEqual(put(s)['facts:I3'], ['own:1']); assert.equal(s.run("block.bk.issues[1].dir"), 'reject');
});
t('분석이 없는 대화만 있으면 먼저 분석하라고 알린다', async () => {
  const s = await open({ chats: [{ id: 'c1', title: '빈 대화', messages: [] }] });
  s.$('openBlock').click(); assert.match(JSON.stringify(s.said), /먼저 사건기록을 넣고/); assert.ok(!s.$('blockDlg').open);
});

let bad = 0;
for (const [name, fn] of tests) {
  try { await fn(); await new Promise(r => setTimeout(r, 0)); if (rejected.length) throw rejected.shift(); console.log('[ok] ' + name); }
  catch (e) { bad++; rejected.length = 0; console.log('[실패] ' + name + '\n  ' + (e.stack || e).toString().split('\n').slice(0, 14).join('\n  ')); }
}
console.log(bad ? `실패 ${bad}건` : `모두 통과 (${tests.length}건)`);
process.exit(bad ? 1 : 0);
