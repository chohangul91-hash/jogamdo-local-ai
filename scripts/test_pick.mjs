// 골라서 쓰기(web/pick.js) 시험. 사용법(저장소 루트): node scripts/test_pick.mjs [저장소 경로]
// 앞쪽은 함수, 뒤쪽은 대조표까지 쓰고 멈춘 보고서 대화를 열어 고르기부터 한글 저장까지 가짜 모델로 해 본다. 자료는 모두 지어낸 것이다.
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
const TABLE = `#### 신고취지 1: [I1] 회의 중 폭언\n\n${HDR}
| 목소리를 높인 사실 | "소리를 질렀습니다" (신고서) | "목소리가 커진 건 맞습니다" (피신고인 문답조서) | 없음 | 확인(본인 인정) |
| "이따위로"라고 말한 사실 | "이따위로 하냐고 했습니다" (신고서) (전해 들음) | "그런 말은 안 했습니다" (피신고인 문답조서) | 없음 | 진술 충돌 |
| 참석 인원 | 없음 | "6명이었습니다" (피신고인 문답조서) | "참석 5명" (회의록) | 확인(양측 일치) ⚠ 숫자가 다름 |

#### 신고취지 2: [I2] 메일 제외\n\n${HDR}
| 메일 7건에서 빠진 사실 | "메일을 못 받았습니다" (신고서) | 없음 | "수신자 7건" (메일 기록) | 확인(독립 자료) |`;
const PURPOSE = '신고인은 조사를 요청하였다.\n가. 신고인은 회의에서 팀장이 목소리를 높여 폭언하였다고 주장하였다.\n나. 신고인은 업무 메일 수신자에서 제외되었다고 주장하였다.\n다. 신고인은 여름휴가 신청서가 두 차례 반려되었다고 주장하였다.';
const DOCS = [['신고서', '소리를 질렀습니다. 메일을 못 받았습니다. 이따위로 하냐고 했습니다.', '신고서'], ['피신고인 문답조서', '문 1. 목소리?\n답: 목소리가 커진 건 맞습니다. 그런 말은 안 했습니다. 6명이었습니다.', ''], ['회의록', '참석 5명', ''], ['메일 기록', '수신자 7건', ''], ['기관 회신', '회신합니다', '']];
const chat = () => ({
  id: 'c1', title: '가상 사건', task: 'report', messages: [{ role: 'user', content: '조사결과보고서 작성해줘', task: 'report', attachments: DOCS.map(([name, text, role]) => ({ name: name + '.txt', text, role })) }],
  progress: { task: 'report', pieces: [], issuePause: { stepIndex: 4, items: [{ id: 'I1', title: '회의 중 폭언', mode: 'main' }, { id: 'I2', title: '메일 제외', mode: 'main' }] },
    steps: [
      { title: 'Ⅰ·Ⅱ', slots: [['overview', '사건 개요'], ['progress', '조사 주요 경과']], text: '=== 사건 개요 ===\n사건번호: 20990001\n신고일: 2099. 3. 5.\n사건명: 회의 중 폭언 의혹\n신고인: 김가상\n피신고인: 박나상\n=== 조사 주요 경과 ===\n• 2099. 3. 5. 신고 접수' },
      { title: 'Ⅲ. 신고취지', slot: 'purpose', text: PURPOSE }, { title: 'Ⅳ-1. 기초사실', slot: 'basic', text: '가. 신고인은 기획팀 직원이다. [신고서]' },
      { title: 'Ⅳ-2', slot: 'statements', text: '가. 신고인 (김가상)\n(발언 관련)\n신고인은 큰소리를 들었다고 진술하였다. [신고서]\n신고인은 메일을 받지 못하였다고 진술하였다. [신고서]' },
      { title: '대조표', text: TABLE }
    ].map(sp => ({ sp, part: sp.text, meta: '', notes: [], issues: [] })) }
});
const ROWS = [[/메일 7건/, '자료에 따르면 메일 7건에서 신고인이 빠진 사실이 확인된다.'], [/목소리를 높인/, '피신고인은 목소리를 높인 사실을 인정하였다. [신고서]'], [/이따위로/, '신고인과 피신고인의 진술이 일치한다는 사실이 확인된다.']];
const MODEL = (ask, body) => {
  if (/A 또는 B 한 글자/.test(ask)) return odds(.05);
  if (/대조표 한 줄을 받아/.test(body.messages[0].content)) return { message: { content: ROWS.find(([k]) => k.test(ask))?.[1] || '' } };
  if (/욕은 없었음/.test(ask)) return { message: { content: '피신고인도 이를 인정하고 있다. 다만 욕은 없었던 것으로 판단된다.' } };
  if (/녹음/.test(ask)) return { message: { content: '총무팀은 회의실 녹음이 없다고 진술하였다.' } };
  return { message: { content: '징계를 요구할 필요가 있는 것으로 판단된다.' } };
};
async function open({ model = MODEL, asks } = {}) {
  const calls = [], posts = [];
  const fetch = async (url, opts = {}) => {
    url = String(url);
    const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    if (url.endsWith(':11434/api/tags')) return json({ models: [{ name: 'gemma4:e4b-it-qat' }] });
    if (url.endsWith(':11434/api/chat')) { calls.push(body); return json(await model(body.messages.at(-1).content, body)); }
    if (url.includes(':11434')) return json({ models: [] });
    if (url === '/api/state') return json(opts.method === 'PUT' ? { rev: 2 } : { projects: [], chats: [chat()], settings: {}, rev: 1 });
    if (url === '/api/home') return json({ home: '/home/test' });
    if (url === '/api/config') return json({ ctx: 40960, engine: 'ollama', regs: 0 });
    if (url === '/api/mcp/tools') return json({ servers: [] });
    if (url.startsWith('/api/regs')) return json({ regs: [] });
    if (url === '/api/export') { posts.push(body); return json({ files: ['/tmp/a.hwpx'] }); }
    return json({});
  };
  const s = openScreen(ROOT, { fetch, ...(asks ? { asks } : {}) });
  await until(() => s.run('stateLoaded') && !s.run('initBusy') && s.$('model').value, '화면이 열리지 않음');
  s.run("currentId = 'c1'; renderMsgs()");
  return { ...s, calls, posts };
}
const button = (s, re, box = s.$('msgs')) => box.querySelectorAll('button').find(b => re.test(b.textContent));
const start = async s => { button(s, /넣을 내용 골라서 쓰기/).click(); await until(() => /기관 회신/.test(s.$('pickLost').textContent), '고르기 화면이 열리지 않음'); return s.$('pickIssues').querySelectorAll('.pk-issue').map(el => ({ el, boxes: el.querySelectorAll('input[type="checkbox"]'), dir: el.querySelector('select'), memo: el.querySelectorAll('textarea')[0], why: el.querySelectorAll('textarea')[1] })); };
const fire = (s, el, on, v) => { if (typeof v === 'boolean') el.checked = v; else el.value = v; s.ctx.__e = el; s.run(`__e.${on}({})`); };
const finish = async s => { s.$('pickGo').click(); await until(() => s.run('polish && !polish.running && !polishLeft(polish.c.polish.items.facts)'), '마무리가 끝나지 않음'); };
const shown = (s, slot) => { const i = [...s.run('POLISH_PARTS.map(p => p.slot)')].indexOf(slot); return s.$('polishRows').querySelectorAll('.po-row')[i]; };

t('대조표를 쟁점과 줄로 읽고, 확인된 줄만 미리 체크한다(⚠가 있으면 빼 둔다)', async () => {
  const s = await open(); s.ctx.T = TABLE;
  const x = JSON.parse(s.run('JSON.stringify(pickIssues(T))'));
  assert.deepEqual(x.map(i => [i.id, i.title, i.rows.map(r => r.on)]), [['I1', '회의 중 폭언', [true, false, false]], ['I2', '메일 제외', [true]]]);
  assert.deepEqual(x[0].rows[1].said, [[{ text: '이따위로 하냐고 했습니다', src: '신고서', heard: true }], [{ text: '그런 말은 안 했습니다', src: '피신고인 문답조서' }], []]);
  assert.equal(x[0].rows[2].warn, '숫자가 다름');
});
t('체크한 줄은 초안 한 줄로 적혔다가 그대로 다시 읽힌다', async () => {
  const s = await open(); s.ctx.T = TABLE;
  assert.equal(s.run('pickIssues(T).flatMap(i => i.rows).every(r => { const b = pickParse(pickLine(r)); return b.fact === r.fact && JSON.stringify(b.said) === JSON.stringify(r.said) && b.verdict === r.verdict && b.warn === Boolean(r.warn); })'), true);
  // 쉼표가 있거나 40자가 넘는 쟁점 이름도 소제목으로 읽혀야 그 아래 글이 제 쟁점에 붙는다
  s.ctx.K = { issues: [{ title: '선발위원장의 이해관계 위반, 채점 참여 및 회피 의무 불이행과 점수 조작 의혹 전반에', rows: [{ on: true, fact: '가', said: [[], [], []], verdict: '자료 없음' }], memo: '▸ 녹음 없음', why: '', dir: 'reject' }], measures: '' };
  const b = JSON.parse(s.run('JSON.stringify([pickDrafts(K).facts, pickDrafts(K).conclusion].map(polishBlocks))'));
  assert.deepEqual(b.map(l => l.map(x => (x.head ? '제목' : x.row ? '줄' : x.fixed ? '그대로: ' + x.res : x.text))), [['제목', '줄', '녹음 없음'], ['제목', '그대로: 이 부분 신고 내용은 사실로 인정하기 어렵다.']]);
});
t('줄과 어긋난 글은 잡고, 맞게 옮긴 글은 그대로 둔다', async () => {
  const s = await open();
  const why = (line, text) => { s.ctx.L = line; s.ctx.X = text; return [...s.run('pickProblems(pickParse(L), X)')].join(' / '); };
  const split = '▸ 문을 찼는지 여부 │ 신고인 "발로 찼습니다"(신고서) │ 피신고인 "차지 않았습니다"(문답조서) │ 진술 충돌', same = '▸ 횟수 │ 신고인 "3번입니다"(신고서) │ 피신고인 "3번 맞습니다"(문답조서) │ 확인(양측 일치)';
  assert.equal(why(split, '신고인은 피신고인이 문을 발로 찼다고 진술한 반면, 피신고인은 차지 않았다고 진술하였다.'), '');
  assert.match(why(split, '피신고인이 문을 찬 사실이 확인된다.'), /확인된 것처럼/);
  assert.match(why(split, '신고인은 문을 발로 찼다고 진술한 반면, 피신고인은 차지 않았다고 진술하였다.'), /누가 한 일인지/);
  assert.equal(why(split.replace('│ 진술 충돌', '│ 자료 "영상 없음"(기관 회신) │ 진술 충돌'), '신고인은 피신고인이 찼다고 진술하고, 피신고인은 부인한다고 진술하였다. 자료에 따르면 영상이 없는 사실이 확인된다.'), '');
  const deny = '▸ 기록 조작 여부 │ 신고인 "조작한 것이 분명합니다"(신고서) │ 피신고인 "손댄 적도 없습니다"(문답조서) │ 확인(양측 일치)';
  assert.match(why(deny, '피신고인이 기록을 조작한 사실에 관하여 신고인과 피신고인의 진술이 일치한다.'), /부인한 일을/);
  assert.equal(why('▸ 통보 여부 │ 신고인 "못 들었습니다"(신고서) │ 피신고인 "알리지 않았습니다"(문답조서) │ 확인(양측 일치)', '통보하지 않은 사실에 관하여 신고인과 피신고인의 진술이 일치한다.'), '');
  assert.match(why(same, '횟수에 관하여 신고인과 피신고인의 진술이 일치한다.'), /무엇이 일치/);
  assert.match(why(same, '피신고인이 5번 때린 사실에 관하여 진술이 일치한다.'), /없는 숫자: 5/);
  assert.match(why('▸ 가 │ 피신고인 "바빴습니다"(문답조서) │ 한쪽 진술뿐', '신고인은 피신고인이 바빴다고 진술하였다.'), /신고인의 말이 줄에 없음/);
  assert.match(why('▸ 가 │ 피신고인 "바빴습니다"(문답조서) │ 한쪽 진술뿐', '피신고인은 "미안하다"고 진술하였다.'), /없는 인용/);
  assert.equal(s.run(`pickManner('코치님이 "감독님이 왔다"고 하였다. 팀장님은 갔다. 손님이 왔다.')`), '코치가 "감독님이 왔다"고 하였다. 팀장은 갔다. 손님이 왔다.');
});
t('검사나 뜻 확인에 걸리면 원문 인용 문장으로 바꾸고, ⚠ 줄은 AI를 부르지 않는다. 자료 이름은 코드가 붙인다', async () => {
  const s = await open();
  const run = async (line, reply, p = .1) => { s.ctx.L = line; let n = 0; s.ctx.W = async () => { n++; return reply; }; s.ctx.J = async () => odds(p); const r = JSON.parse(await s.run('pickBlock(W, J, L).then(r => JSON.stringify(r))')); return { ...r, n }; };
  const line = '▸ 통보 여부 │ 신고인 "못 들었습니다"(신고서) │ 피신고인 "알리지 않았습니다"(문답조서) │ 확인(본인 인정)';
  let r = await run(line, '결과: 피신고인은 알리지 않은 사실을 인정하였다. [엉뚱한 자료]');
  assert.equal(r.text, '피신고인은 알리지 않은 사실을 인정하였다. [문답조서]'); assert.equal(r.plain, false);
  r = await run(line, '피신고인은 알린 사실을 인정하였다.', .9);
  assert.equal(r.text, '신고인은 "못 들었습니다"라고 진술하였고, 피신고인은 "알리지 않았습니다"라고 진술하였다. [신고서, 문답조서]'); assert.equal(r.plain, true);
  r = await run(line + ' ⚠', '아무 글'); assert.equal(r.n, 0); assert.equal(r.plain, true);
  r = await run('▸ 영상 │ 자료 없음', ''); assert.equal(r.text, '영상에 관한 자료는 확인되지 않는다.');
});
// 2026-12-22 새 사건을 처음부터 끝까지 돌렸을 때 경고 없이 나온 틀린 문장들
const CASE = [
  { name: '1_신고서.txt', role: '신고인', text: '신고인: 김신고 (가상공단 체육시설팀 주임)\n피신고인: 박피신 (가상공단 체육시설팀장)\n' },
  { name: '3_피신고인_문답조서.txt', role: '피신고인', text: '진술인: 박피신 (체육시설팀장)\n문: 부탁했나요\n답: 그런 부탁을 한 적이 없습니다.' },
  { name: '4_참고인_이참고_문답조서.txt', role: '참고인', text: '진술인: 이참고 (체육시설팀 주임)\n답: 그래서 9시 5분에 제가 찍었습니다.' },
  { name: '5_기관회신_출입기록.txt', role: '기관 회신', text: '퇴근 입력 21:05' },
  { name: '6_가상클린대표_확인서.txt', role: '참고인', text: '작성자: 최업체 (가상클린 대표)\n박피신 팀장과 식사하였습니다.\n - 23,000원 (카드 명의자 박피신)' }
];
t('참고인의 말에는 이름을 붙이고, 진술뿐인 줄은 확인된 일로 쓰지 못하며, 뒤바뀐 사람을 잡는다', async () => {
  const s = await open(); s.ctx.S = CASE;
  const deny = '피신고인 "그런 부탁을 한 적이 없습니다."(피신고인 문답조서)', did = `▸ 대리 입력 행위 │ ${deny} │ 자료 "그래서 9시 5분에 제가 찍었습니다."(참고인_이참고_문답조서.txt) │ 확인(독립 자료)`;
  const why = (line, text) => { s.ctx.L = line; s.ctx.X = text; return [...s.run('pickProblems(pickTag(pickParse(L), S), X)')].join(' / '); };
  s.ctx.L = did;
  assert.match(s.run('pickGiven(pickTag(pickParse(L), S))'), /참고인 이참고: "그래서 9시 5분에 제가 찍었습니다\."\n판정: 진술 충돌$/);
  assert.match(why(did, '자료에 따르면 2026. 10. 14. 9시 5분에 피신고인이 출입카드를 찍은 사실이 확인된다.'), /확인된 것처럼.*참고인의 말인지 없음/);
  assert.match(why(did, '피신고인은 부탁한 적이 없다고 진술한 반면, 참고인 이참고는 9시 5분에 피신고인이 찍었다고 진술하였다.'), /다른 사람이 한 일로/);
  assert.equal(why(did, '피신고인은 부탁한 적이 없다고 진술한 반면, 참고인 이참고는 9시 5분에 자신이 찍었다고 진술하였다.'), '');
  const ask = `▸ 요청 사실 │ ${deny} │ 자료 "팀장님이 전화해서 찍어 달라고 했습니다."(참고인_이참고_문답조서.txt) │ 진술 충돌`;
  s.ctx.L = ask; assert.match(s.run('pickGiven(pickTag(pickParse(L), S))'), /참고인 이참고: "피신고인이 전화해서/);
  assert.match(why(ask, '피신고인은 요청한 사실이 없다고 진술한 반면, 자료에 따르면 팀장이 전화하여 찍어 달라고 한 사실이 확인된다.'), /확인된 것처럼/);
  assert.deepEqual(JSON.parse(s.run(`JSON.stringify(['박피신 팀장과 갔다. 팀장님께서 왔다. 팀장은 갔다. 김신고 주임이', '박피신에게 줬다. 박피신이 왔다. 체육팀장실', '이참고 주임이 왔다. 주임은 갔다. 다른 팀 팀장이 왔다. 최업체 대표로부터', '늘어 있어서 팀장님이 또 썼다고. 김철수 팀장이 왔다'].map(t => pickRole(t, pickPeople(S))))`)),
    ['피신고인과 갔다. 피신고인이 왔다. 피신고인은 갔다. 신고인이', '피신고인에게 줬다. 피신고인이 왔다. 체육팀장실', '이참고 주임이 왔다. 주임은 갔다. 다른 팀 팀장이 왔다. 최업체 대표로부터', '늘어 있어서 피신고인이 또 썼다고. 김철수 팀장이 왔다']);
  assert.equal(s.run(`pickJosa({ said: [[], [], []] }, '신고인은 피신고인이 갔다고 진술하였고, 피신고인은 갔다고 진술하여 간 사실에 관하여 신고인과 피신고인의 진술이 일치한다. 피신고인은 2026. 10. 28. 식사를 한 사실에 관하여 신고인과 피신고인의 진술이 일치한다.')`), '신고인은 피신고인이 갔다고 진술하였고, 피신고인은 갔다고 진술하여 간 사실에 관하여 신고인과 피신고인의 진술이 일치한다. 피신고인이 2026. 10. 28. 식사를 한 사실에 관하여 신고인과 피신고인의 진술이 일치한다.');  // 주임은 두 사람이라 그대로 둔다
  assert.match(why('▸ 이유 │ 신고인 "태도가 불량하고 집중하지 않았다며"(신고서) │ 피신고인 "화가 났습니다"(피신고인 문답조서) │ 진술 충돌', '신고인은 피신고인이 태도가 불량하였다고 진술한 반면, 피신고인은 화가 났다고 진술하였다.'), /누구를 두고/);
  s.ctx.W = async () => { throw new Error('부르면 안 됨'); }; s.ctx.L = '▸ 납품 │ 자료 "납품은 없었습니다"(1_신고서.txt) │ 확인(독립 자료)';
  assert.equal((await s.run('pickBlock(W, null, L, S)')).text, '신고서에는 "납품은 없었습니다"라고 기재되어 있다. [1_신고서.txt]');
  s.ctx.U = [{ name: '2_신고인_문답조서.txt', text: '문: 무슨 말을 했나요? "바보냐"라고 했나요?\n답: 그날 회의였습니다. 과장님이 "머리는 장식이냐"라고 하셨고, 서류철을 던졌습니다.' }, { name: '3_피신고인_문답조서.txt', text: '문: "바보냐"라고 말했습니까?\n답: "그만둬라"는 말은 했습니다. 하지만 "바보냐"라는 말은 하지 않았습니다.' }];
  const plain = l => { s.ctx.L = l; return s.run('pickPlain(pickTag(pickParse(L), U))'); };
  assert.equal(plain('▸ "머리는 장식이냐" 발언 │ 신고인 "머리는 장식이냐" │ 피신고인 "그만둬라"(피신고인 문답조서) │ 진술 충돌'), `신고인은 "과장님이 '머리는 장식이냐'라고 하셨고"라고 진술하였으나, 피신고인은 "'그만둬라'는 말은 했습니다."라고 진술하였다.`);  // 신고인이 한 말로 읽히지 않게
  assert.equal(plain('▸ "바보냐" 발언 │ 피신고인 "바보냐"(피신고인 문답조서) │ 한쪽 진술뿐'), `피신고인은 "'바보냐'라는 말은 하지 않았습니다."라고 진술하였다.`);  // 부인한 말이 인정한 말로 읽히지 않게
  assert.equal(plain('▸ "바보냐" 발언 │ 신고인 "바보냐"(신고인 문답조서) │ 한쪽 진술뿐'), '신고인은 "바보냐"라는 말에 관하여 진술하였다.');  // 물은 말뿐이면 했다고도 안 했다고도 쓰지 않는다
  const eat = '▸ 식사 사실 │ 신고인 "식사했다고 합니다"(신고서) │ 피신고인 "식사를 한 것은 맞습니다."(피신고인 문답조서) │ 자료 "박피신 팀장과 식사하였습니다."(가상클린대표_확인서.txt) │ 확인(양측 일치)';
  assert.match(why(eat, '신고인은 들었다고 진술한 반면, 피신고인은 가상식당에서 박피신 팀장과 식사한 사실을 인정하였다.'), /박피신을 다른 사람처럼/);
  assert.match(why('▸ 퇴근 시각 │ 신고인 "6시에 갔습니다"(신고서) │ 피신고인 "밤 9시까지 일했습니다"(피신고인 문답조서) │ 자료 "출차 18:11"(기관회신_출입기록.txt) │ 확인(양측 일치)', '피신고인의 실제 퇴근 시각은 18:11로 확인된다.'), /양쪽 말을 빼고/);
  // 확인서에 붙은 전표는 말이 아니라 자료다. 이름을 끝에 한 번만 적은 칸도 읽는다
  s.ctx.L = '▸ 결제 │ 자료 "각자 계산하였습니다."(가상클린대표_확인서.txt) │ 자료 "23,000원 (카드 명의자 박피신)"(가상클린대표_확인서.txt) │ 확인(독립 자료)';
  assert.equal(s.run('pickPlain(pickTag(pickParse(L), S))'), '참고인 최업체는 "각자 계산하였습니다."라고 진술하였다. 가상클린대표 확인서에는 "23,000원 (카드 명의자 박피신)"이라고 기재되어 있다.');
  assert.deepEqual(JSON.parse(s.run(`JSON.stringify(pickCell('"가", "나"(회의록)').map(q => q.src))`)), ['회의록', '회의록']);
  s.ctx.W = async () => '피신고인은 부탁한 적이 없다고 진술한 반면, 참고인 이참고은 9시 5분에 자신이 찍었다고 진술하였다.'; s.ctx.L = did;
  assert.equal((await s.run('pickBlock(W, null, L, S)')).text, '피신고인은 부탁한 적이 없다고 진술한 반면, 참고인 이참고는 9시 5분에 자신이 찍었다고 진술하였다. [3_피신고인_문답조서.txt, 4_참고인_이참고_문답조서.txt]');
  // 참고인 말뿐이고 피신고인이 부인하면 미리 체크하지 않는다. 부인하지 않으면 체크해 둔다
  s.ctx.T = `#### 신고취지 1: [I1] 대리 입력\n\n${HDR}\n| 행위 | 없음 | "그런 부탁을 한 적이 없습니다." (피신고인 문답조서) | "제가 찍었습니다." (참고인_이참고_문답조서.txt) | 확인(독립 자료) |\n| 찍은 사람 | 없음 | 없음 | "제가 찍었습니다." (참고인_이참고_문답조서.txt) | 확인(독립 자료) |\n| 시각 | 없음 | "그런 부탁을 한 적이 없습니다." (피신고인 문답조서) | "퇴근 입력 21:05" (기관회신_출입기록.txt) | 확인(독립 자료) |`;
  assert.deepEqual(JSON.parse(s.run('JSON.stringify(pickIssues(T, S)[0].rows.map(r => [r.kind, r.on]))')), [['진술 충돌', false], ['참고인 진술', true], ['독립 자료', true]]);
});
t('양측 일치인데 시각·횟수가 다르거나 신고인 말이 짐작·전언이면 ⚠, 신고취지의 주어는 신고인으로 바로잡는다', async () => {
  const s = await open();
  const row = (a, b) => { s.ctx.C = ['세부', `"${a}"(신고서)`, `"${b}"(문답조서)`, '없음', '확인(양측 일치)']; s.ctx.D = [{ name: '신고서.txt', role: '신고인', text: a }, { name: '문답조서.txt', role: '피신고인', text: '답: ' + b }]; return [...s.run('checkRow(C, D)')].join(' / '); };
  assert.match(row('저녁 6시 조금 넘어 퇴근하는 것을 봤습니다.', '밤 9시까지 일했습니다.'), /시각이 다름/);
  assert.match(row('세 번 때렸습니다.', '1회 쳤습니다.'), /횟수가 다름/);
  assert.match(row('같은 방법이었을 것으로 생각합니다.', '직접 찍고 나갔습니다.'), /짐작이라/);
  assert.match(row('직접 본 것은 아니고 동료에게 전해 들었습니다.', '식사를 한 것은 맞습니다.'), /전해 들은 말/);
  for (const [a, b] of [['저녁 6시에 끝났습니다.', '18:05에 끝났습니다.'], ['두 번 때렸습니다.', '2회 친 것은 맞습니다.'], ['오만 원을 줬습니다.', '5만 원을 받은 것은 맞습니다.'], ['제가 직접 전해 들었습니다.', '그렇게 말한 것은 맞습니다.'], ['20분 동안 서 있었습니다.', '3시쯤 세워 둔 것은 맞습니다.']]) assert.equal(row(a, b), '', a);
  s.ctx.S = CASE; s.ctx.P = '가. 피신고인은 2026. 9. 12. 공용차량을 사용하였다고 주장하였다. [1_신고서.txt]\n나. 박피신 팀장은 식사를 대접받았다고 주장하였다.\n다. 신고인은 피신고인이 욕했다고 주장하였다.\n피신고인은 공단 직원이다.';
  assert.equal(s.run("postStep({ id: 'report' }, { slot: 'purpose' }, P, S, {}).text"), '가. 신고인은 피신고인이 2026. 9. 12. 공용차량을 사용하였다고 주장하였다. [1_신고서.txt]\n나. 신고인은 박피신 팀장이 식사를 대접받았다고 주장하였다.\n다. 신고인은 피신고인이 욕했다고 주장하였다.\n피신고인은 공단 직원이다.');
});
t('자료 이름을 줄여 적은 근거도 쓰인 것으로 보고, 규정은 묻지 않는다', async () => {
  const s = await open();
  s.ctx.S = ['4_기관회신_가상연맹.txt', '2_신고인_문답조서_완료본.txt', '6_출입 기록.pdf', '5_정관.txt'].map((name, i) => ({ name, text: '글', role: i === 3 ? '규정' : '' }));
  s.ctx.I = [{ rows: [{ said: [[{ text: '가', src: '신고인 문답조서' }], [], [{ text: '나', src: '기관회신' }]] }] }];
  assert.deepEqual([...s.run("['신고인 문답조서', '기관회신', '문답조서', '없는 자료'].map(n => pickFile(n, S.concat({ name: '3_피신고인_문답조서_완료본.txt' })))")], ['2_신고인_문답조서_완료본.txt', '4_기관회신_가상연맹.txt', '문답조서', '없는 자료']);  // 둘 이상이면 그대로 둔다
  assert.deepEqual([...s.run("pickUnused(['기획팀이다. [신고인 문답조서, 신고서]'], I, S)")], ['6_출입 기록.pdf']);
});
t('카드에서 고르기를 열면 빠진 신고 내용과 안 쓰인 자료, 안 넣는 것의 수를 알려 준다', async () => {
  const s = await open(), x = await start(s);
  assert.deepEqual(x.map(i => i.boxes.map(b => b.checked)), [[true, false, false], [true]]);
  assert.match(s.$('pickLost').textContent, /휴가 신청서/); assert.match(s.$('pickLost').textContent, /쓰이지 않은 자료: 기관 회신\.txt$/);
  assert.equal(s.$('pickSum').textContent, '넣음 2 · 직접 적음 0 · 안 넣음 2 (서로 말이 다른 것 1) · 결론 방향을 안 고른 쟁점 2');
  assert.match(x[0].el.textContent, /피신고인 "목소리가 커진 건 맞습니다" · 피신고인 문답조서/);
  button(s, /직접 적기/, s.$('pickLost')).click();
  const own = s.$('pickIssues').querySelectorAll('.pk-issue')[2];
  assert.match(own.querySelector('.pk-title').value, /휴가 신청서/);
});
t('체크한 것과 적은 것만으로 보고서가 되고, 결론 방향은 고른 그대로 들어가며, 한글로 저장된다', async () => {
  const s = await open(), x = await start(s);
  fire(s, x[0].memo, 'oninput', '회의실 녹음은 없다고 총무팀이 말해줌'); fire(s, x[0].why, 'oninput', '본인도 인정. 근데 욕은 없었음'); fire(s, x[0].dir, 'onchange', 'admit');
  fire(s, x[0].boxes[2], 'onchange', true); fire(s, s.$('pickMeasures'), 'oninput', '징계요구 해야함');
  await finish(s); await until(() => !s.run('polish.running'), '끝나지 않음');
  const facts = shown(s, 'facts').textContent, end = shown(s, 'conclusion').textContent;
  assert.match(facts, /가\. 회의 중 폭언 관련/); assert.match(facts, /목소리를 높인 사실을 인정하였다\. \[피신고인 문답조서\.txt\]/);
  assert.match(facts, /피신고인은 "6명이었습니다"라고 진술하였다\. 회의록에는 "참석 5명"이라고 기재되어 있다\.[^▸]*원문 인용으로 씀/);
  assert.match(facts, /녹음이 없다고 진술하였다\.[^▸]*직접 적음/); assert.match(facts, /나\. 메일 제외 관련/);
  assert.doesNotMatch(facts, /이따위로/);
  assert.match(end, /다만 욕은 없었던 것으로 판단된다\.[\s\S]*따라서 이 부분 신고 내용은 사실로 인정된다\./); assert.match(end, /\[결론 확인 필요\]/);
  assert.match(shown(s, 'statements').textContent, /메일을 받지 못하였다고 진술하였다/); assert.doesNotMatch(shown(s, 'statements').textContent, /직접 적음/);
  assert.ok(!s.calls.some(c => /기초사실|기획팀 직원/.test(c.messages.at(-1).content)), '분석이 쓴 장을 다시 다듬음');
  s.$('polishDone').click(); s.run('if (polish) polishLeave()');
  const m = s.run('current().messages.at(-1)');
  assert.deepEqual([...m.parts.map(p => p.slot)], ['overview', 'progress', 'purpose', 'basic', 'statements', 'facts', 'conclusion', 'measures', 'records']);
  assert.match(m.parts[4].text, /진술하였다\. \[신고서\]\n신고인은 메일/);
  button(s, /^한글\(\.hwpx\)/).click(); s.run("$('exportForm').onsubmit({ preventDefault() {} })");
  await until(() => s.posts.length, '한글 저장이 나가지 않음');
  assert.match(JSON.stringify(s.posts[0]), /사실로 인정된다/); assert.doesNotMatch(JSON.stringify(s.posts[0]), /▸|직접 적음/);
});
t('다시 고르면 적어 둔 것이 남아 있고, 바뀐 줄만 새로 쓰며, 직접 고친 글은 그대로다', async () => {
  const s = await open(); let x = await start(s);
  fire(s, x[0].why, 'oninput', '본인도 인정. 근데 욕은 없었음');
  await finish(s); await until(() => !s.run('polish.running'), '끝나지 않음');
  s.run("{ const b = polish.c.polish.items.facts.out.find(b => b.row); b.res = '사람이 고친 글'; b.edited = true; }");
  s.$('polishDone').click(); s.run('if (polish) polishLeave()');
  const n = s.calls.length;
  button(s, /다시 고르기/).click(); await until(() => s.run('pick'), '다시 열리지 않음');
  const el = s.$('pickIssues').querySelectorAll('.pk-issue')[0];
  assert.match(el.querySelectorAll('textarea')[1].value, /욕은 없었음/);
  fire(s, el.querySelectorAll('input[type="checkbox"]')[1], 'onchange', true);
  await finish(s); await until(() => !s.run('polish.running'), '끝나지 않음');
  const facts = shown(s, 'facts').textContent;
  assert.match(facts, /사람이 고친 글/); assert.match(facts, /전해 들었다고 진술하였으나, 피신고인은 "그런 말은 안 했습니다"라고 진술하였다/);
  assert.equal(s.calls.length - n, 1);  // 새로 체크한 줄 하나만
  assert.equal(s.run('current().messages.filter(m => m.polish).length'), 1);
});
t('아무것도 고르지 않으면 알리고, 고르기를 닫아도 자동 작성 카드는 그대로 남는다', async () => {
  const s = await open(), x = await start(s);
  x.forEach(i => i.boxes.forEach(b => fire(s, b, 'onchange', false)));
  s.$('pickGo').click(); await until(() => s.said.length, '알림이 없음'); assert.match(JSON.stringify(s.said), /하나 이상/);
  s.$('pickClose').click();
  s.run('renderMsgs()');
  assert.ok(button(s, /이 방향으로 계속 작성/)); assert.equal(s.run('current().messages.length'), 1);
});

let bad = 0;
for (const [name, fn] of tests) {
  try { await fn(); await new Promise(r => setTimeout(r, 0)); if (rejected.length) throw rejected.shift(); console.log('[ok] ' + name); }
  catch (e) { bad++; rejected.length = 0; console.log('[실패] ' + name + '\n  ' + (e.stack || e).toString().split('\n').slice(0, 12).join('\n  ')); }
}
console.log(bad ? `실패 ${bad}건` : `모두 통과 (${tests.length}건)`);
process.exit(bad ? 1 : 0);
