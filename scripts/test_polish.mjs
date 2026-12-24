// 초안 다듬기(web/polish.js) 시험. 사용법(저장소 루트): node scripts/test_polish.mjs [저장소 경로]
// 앞쪽은 순수 함수, 뒤쪽은 web/index.html 을 그대로 열어 가짜 모델로 초안을 다듬어 본다. 자료는 모두 지어낸 것이다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { openScreen } from './fake_dom.mjs';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const require = createRequire(import.meta.url);
Object.assign(globalThis, require(path.join(ROOT, 'web/checks.js')), require(path.join(ROOT, 'web/room.js')));
const P = require(path.join(ROOT, 'web/polish.js'));
const rejected = [];
process.on('unhandledRejection', e => rejected.push(e));
const tests = [], t = (name, fn) => tests.push([name, fn]);
const odds = p => ({ message: { content: p >= .5 ? 'A' : 'B' }, logprobs: [{ top_logprobs: [{ token: 'A', logprob: Math.log(p) }, { token: 'B', logprob: Math.log(1 - p) }] }] });
const why = (kind, draft, text, under = '') => P.polishProblems(kind, { text: draft, under }, text).map(p => p.why).join(' / ');
const clean = (kind, draft, text, under) => assert.equal(why(kind, draft, text, under), '', `헛경보: ${text}`);

t('소제목은 그대로 두고 이어진 줄은 한 문단으로, 번호 붙은 문장은 번호를 떼어 따로 묶는다', () => {
  const b = P.polishBlocks('가. 폭언 관련\n2/18 회의때 소리지름\n본인도 인정\n\n나. 신고인은 23.3 입사함\n(발언 관련)\n욕함\n2. 18. 회의 열림');
  assert.deepEqual(b.map(x => x.head || `${x.mark}|${x.text}`), ['가. 폭언 관련', '|2/18 회의때 소리지름\n본인도 인정', '나.|신고인은 23.3 입사함', '(발언 관련)', '|욕함\n2. 18. 회의 열림']);
  assert.equal(b[1].under, '가. 폭언 관련'); assert.equal(b[4].under, '가. 폭언 관련 (발언 관련)');
  assert.deepEqual(P.polishBlocks(' \n\n'), []);
});
t('줄만 바꿔 적어도 가. 나. 다.가 붙고, 소제목 아래는 1) 2) 3)이 된다. 하나뿐이면 번호를 붙이지 않는다', () => {
  const f = (d, k, names) => P.polishBlocks(d, k, names).map(x => x.head ? `# ${x.head}` : `${x.mark}|${x.text}`);
  assert.deepEqual(f('과장이 소리지름\n문도 참\n\n징계 원함', 'claim'), ['가.|과장이 소리지름', '나.|문도 참', '다.|징계 원함']);
  assert.deepEqual(f('과장이 소리지름', 'claim'), ['|과장이 소리지름']);
  assert.deepEqual(f('- 소리지름\n- 문 참', 'fact'), ['가.|소리지름', '나.|문 참']);
  assert.deepEqual(f('폭언 관련\n소리지름\n본인도 인정\n물품 관련\n던짐', 'fact'), ['# 가. 폭언 관련', '1)|소리지름', '2)|본인도 인정', '# 나. 물품 관련', '|던짐']);
  assert.equal(f(Array.from({ length: 15 }, (_, i) => `줄${i} 적음`).join('\n'), 'fact')[14], '거.|줄14 적음');
});
t('진술요지는 사람을 소제목으로 알아보고, 사람이 아닌 줄은 소제목으로 만들지 않는다', () => {
  const f = (d, names) => P.polishBlocks(d, 'said', names).map(x => x.head ? `# ${x.head}` : `${x.mark}|${x.text}`);
  assert.deepEqual(f('신고인 (나신고)\n소리 들음\n욕은 없었음\n피신고인: 회의한건 맞음\n욕은 안함\n참고인 이가람\n못들음\n동료 (바참고)\n모름'),
    ['# 가. 신고인 (나신고)', '1)|소리 들음', '2)|욕은 없었음', '# 나. 피신고인', '1)|회의한건 맞음', '2)|욕은 안함', '# 다. 참고인 이가람', '|못들음', '# 라. 동료 (바참고)', '|모름']);
  assert.deepEqual(f('피신고인\n창고 간건 맞음\n신고인 퇴사함'), ['# 가. 피신고인', '1)|창고 간건 맞음', '2)|신고인 퇴사함']);
});
t('사람이 적은 번호와 고르기·블록에서 온 초안은 그대로 두고, 예전에 묶어 고친 글도 나누지 않는다', () => {
  const f = (d, k, keep) => P.polishBlocks(d, k, [], keep).map(x => x.head ? `# ${x.head}` : `${x.mark}|${x.text}`);
  assert.deepEqual(f('가. 소리를 질렀음\n문도 찼음\n나. 사과 안함', 'claim'), ['가.|소리를 질렀음\n문도 찼음', '나.|사과 안함']);
  assert.deepEqual(f('폭언 관련\n소리지름\n본인도 인정', ''), ['|폭언 관련\n소리지름\n본인도 인정']);
  assert.deepEqual(f('소리지름\n본인도 인정\n문 참', 'fact', ['소리지름\n본인도 인정']), ['가.|소리지름\n본인도 인정', '나.|문 참']);
});
t('날짜와 시각을 보고서 표기로 바꾸고, 며칠인지 모른다는 말은 "3월경"이 된다. 따옴표 속 말과 날짜가 아닌 수는 그대로 둔다', () => {
  for (const [a, b] of [['99년 3월 며칠인지 모르겠는데 밀침', '2099년 3월경 밀침'], ['날짜는 모르겠는데 3월쯤 밀침', '3월경 밀침'], ['3월 ?일 밀침', '3월경 밀침'], ['12월말쯤 회의', '12월 말경 회의'],
    ['99/3/5 오후 2시반쯤 소리침', '2099. 3. 5. 14:30경 소리침'], ['99.11.3 회의', '2099. 11. 3. 회의'], ['신고인 23.3 입사', '신고인 2023년 3월 입사'], ['메일 12/4 12/9', '메일 12. 4., 12. 9.'], ['3월 18일쯤', '3. 18.경']]) assert.equal(P.polishWhen(a), b);
  for (const x of ['"3/5 3시까지 해와"라고 함', '위원 2/3 이상 찬성', '평균 12.5 시간', '2시간 회의', '3월 5일부터 7일까지', '규정을 변경하였다', '환경 정리']) assert.equal(P.polishWhen(x), x);
  assert.equal(P.polishWhen('정확한 날짜는 기억안나고 12월초쯤임', true), '정확한 날짜는 기억안나고 12월초쯤임');  // 진술요지에서는 그것도 진술이다
});
t('주어 → 일시 순서로 맞추고, 언제인지 없으면 일시 자리에 표시한다. 요청·하지 않은 일·본 사람에게는 묻지 않는다', () => {
  const f = (d, x, k = 'claim') => P.polishOrder(k, d, x);
  assert.equal(f('3. 5. 창고에서 정과장이 소리침', '신고인은 3. 5. 창고에서 피신고인 정 과장이 소리쳤다고 주장하였다.'), '신고인은 피신고인 정 과장이 3. 5. 창고에서 소리쳤다고 주장하였다.');
  assert.equal(f('회의때 과장이 서류 던짐', '신고인은 회의 때 피신고인 과장이 서류를 던졌다고 주장하였다.'), '신고인은 피신고인 과장이 [일시 확인 필요] 회의 때 서류를 던졌다고 주장하였다.');
  assert.equal(f('휴가 쓴다니까 실장이 눈치줌', '신고인은 피신고인 실장이 신고인이 휴가를 쓴다고 하자 눈치를 주었다고 주장하였다.'), '신고인은 피신고인 실장이 [일시 확인 필요] 신고인이 휴가를 쓴다고 하자 눈치를 주었다고 주장하였다.');
  assert.equal(f('', '2099. 3. 5. 정 과장은 창고에서 소리쳤다.', 'fact'), '정 과장은 2099. 3. 5. 창고에서 소리쳤다.');
  for (const [d, x] of [['과장이 사과 안함', '신고인은 피신고인 과장이 사과하지 않았다고 주장하였다.'], ['과장 징계 원함', '신고인은 피신고인 과장에 대한 징계를 요청하였다.'], ['동료 바참고가 봄', '신고인은 동료 바참고가 보았다고 주장하였다.']]) assert.equal(f(d, x), x);
  assert.equal(f('', '2. 18. 회의에서 안건 3개가 상정되었다.', 'fact'), '2. 18. 회의에서 안건 3개가 상정되었다.');
});
t('"나"를 신고인으로, 이름을 역할로 맞춘다. 따옴표 속 말과 자료 이름, 비슷하게 생긴 다른 말은 건드리지 않는다', () => {
  const me = x => P.polishSelf(x, '신고인'), who = [['도피신', '피신고인', '과장'], ['나신고', '신고인', '']];
  for (const [a, b] of [['저를 과장이 밀침', '신고인을 과장이 밀침'], ['나한테만 시킴', '신고인에게만 시킴'], ['과장이 내 물건 버림', '과장이 신고인의 물건 버림'], ['문찬건 애매', '문찬 건 애매']]) assert.equal(me(a), b);
  for (const x of ['기한 내 제출함', '"나는 몰라"라고 함', '안건 3건과 물건', '나중에 옴']) assert.equal(me(x), x);
  assert.equal(P.polishRole('fact', '도피신 과장은 소리쳤다. 피신고인 도피신(과장)이 갔다. "도피신이 왔다" [도피신 문답조서]', who), '피신고인은 소리쳤다. 피신고인이 갔다. "도피신이 왔다" [도피신 문답조서]');
  assert.equal(P.polishRole('claim', '신고인은 피신고인 도 과장이 왔다고 주장하였다.', who), '신고인은 피신고인 과장이 왔다고 주장하였다.');
  const two = [...who, ['라피신', '피신고인', '팀장']];
  assert.equal(P.polishRole('fact', '도피신 과장은 소리쳤다.', two), '도피신 과장은 소리쳤다.');  // 피신고인이 둘이면 누구인지 남긴다
  assert.deepEqual(P.polishSides('신고인: 나신고\n피신고인: 도피신(과장), 라피신(팀장)\n피해자: '), [['나신고', '신고인', ''], ['도피신', '피신고인', '과장'], ['라피신', '피신고인', '팀장']]);
});
t('신고취지: 틀이 빠지면 AI에게 다시 묻지 않고 씌우고, "때림"을 "폭행"으로 올리지 않으며, 본 사람을 피신고인으로 쓰면 알린다', async () => {
  const go = async (d, x) => { let n = 0; const r = await P.polishBlock(async () => (n++, x), null, 'claim', { text: d }, [], [['도피신', '피신고인', '과장']]); return [r.text, r.probs.map(p => p.why).join('/'), n]; };
  assert.deepEqual(await go('사과 안함', '피신고인은 사과하지 않았다.'), ['신고인은 피신고인이 사과하지 않았다고 주장하였다.', '', 1]);
  assert.deepEqual(await go('나를 과장이 99년 3월 며칠인지 모르겠는데 때림', '신고인은 2099년 3월경 피신고인 과장이 신고인을 폭행하였다고 주장하였다.'), ['신고인은 피신고인 과장이 2099년 3월경 신고인을 때렸다고 주장하였다.', '', 1]);
  assert.equal((await go('과장이 3/5 밀침', '신고인은 피신고인 도피신이 3월 5일 신고인을 밀쳤다고 주장하였다.'))[0], '신고인은 피신고인 과장이 3. 5. 신고인을 밀쳤다고 주장하였다.');
  assert.match((await go('신고인 우는거 동료 바참고가 봄', '신고인은 피신고인 바참고가 신고인이 우는 것을 보았다고 주장하였다.'))[1], /바참고은\(는\) 피신고인이 아닌데/);
  assert.match((await go('작년 5월에 밀침', '신고인은 피신고인이 작년 5월에 신고인을 밀쳤다고 주장하였다.'))[1], /"작년"은\(는\) 언제인지/);
  assert.match(why('fact', '본인도 인정', '신고인도 이를 인정하였다.'), /"본인"이 신고인으로/);
  assert.match(why('claim', '회의 안불러줌', '신고인은 회의에 참석하지 않았다고 주장하였다.'), /스스로 빠진 일로/);
});
t('AI에게는 날짜를 풀어서 보여 주고, 앞 줄은 그것을 가리키는 줄에만 보여 준다. 뜻은 틀을 벗긴 알맹이로 견준다', async () => {
  assert.match(P.polishMessages('fact', { text: '12. 11. 고깃집 회식 "3. 5."' })[1].content, /초안:\n12월 11일 고깃집 회식 "3\. 5\."/);
  const b = P.polishBlocks('3/5 과장이 소리지름\n본인도 인정\n서류 접수됨', 'fact');
  assert.deepEqual(b.map(x => P.polishAround(b, x)), ['', '3. 5. 과장이 소리지름', '']);
  let ask = '';
  await P.polishSame(async m => { ask = m[1].content; return odds(.1); }, 'claim', { text: '나를 과장이 3/5 밀침' }, '신고인은 피신고인 과장이 3. 5. 신고인을 밀쳤다고 주장하였다.', [['도피신', '피신고인', '과장']]);
  assert.match(ask, /메모\):\n신고인을 피신고인이 3\. 5\. 밀침\n\n고친 글:\n피신고인이 3\. 5\. 신고인을 밀쳤다\.\n/);
});
t('초안에 적힌 사람 이름이 사라지거나 앞 글자가 떨어지면 알린다', () => {
  const S = [{ name: '1_신고서.txt', text: '신고인: 나신고 (주무관)\n피신고인: 도피신 (과장)' }, { name: '5_확인서.txt', text: '확 인 서\n작성자: 바참고 (사서과장)' }], who = knownPeople(S);
  assert.deepEqual(who, [['나신고', '신고인'], ['도피신', '피신고인'], ['바참고', '']]);
  const miss = (d, x) => P.polishProblems('view', { text: d, under: '' }, x, who).map(p => p.why).join('/');
  assert.match(why('view', '26일은 신고인 말뿐이고 6/9 세탁물은 마참고가 간거라 신고인 심부름은 아님', '26일은 신고인의 말뿐이며, 6월 9일 세탁물은 참고가 간 것이므로 신고인의 심부름은 아니다.'), /이름이 빠졌거나 달라졌어요: 마참고/);
  assert.match(miss('바참고는 소리만 들음', '사서과장은 소리만 들었다.'), /바참고/);
  assert.equal(miss('도피신이 시킴. 나신고는 거절 못함', '피신고인이 시켰고 신고인은 거절하지 못하였다.'), '');  // 역할로 바꿔 부른 것은 괜찮다
  assert.match(miss('나신고가 갔음', '피신고인이 갔다.'), /나신고/);
  clean('view', '이사회 결정이라 전화로 알림', '이사회의 결정이므로 전화로 알렸다.');
});
t('이름 뒤 조사와 날짜 표기를 맞추되, 따옴표 속 말과 자료 이름은 건드리지 않는다', () => {
  const f = x => tidyWords(x, ['나신고', '도피신', '김가은']);
  assert.equal(f('신고인 나신고은 주무관이다. 도피신가 갔고 나신고이 봤다. 도피신 과장는 나신고과 있었다.'), '신고인 나신고는 주무관이다. 도피신이 갔고 나신고가 봤다. 도피신 과장은 나신고와 있었다.');
  assert.equal(f('김가은 선수가 왔다. 나신고의 말. 나신고인지 모른다.'), '김가은 선수가 왔다. 나신고의 말. 나신고인지 모른다.');
  assert.equal(f('2099년 6월 11일에 40권이 들어왔다. 회의는 2099년 06월 17일.'), '2099. 6. 11.에 40권이 들어왔다. 회의는 2099. 6. 17.');
  const keep = '신고인은 "나신고은 2099년 6월 3일에 왔다"라고 하였다. [2099년 6월 3일 회신.txt] 2099년 6월 3일부터 11일까지였다. 6월 4일에 갔다.';
  assert.equal(f(keep), keep);
});
t('사건 개요와 조사 경과는 AI 없이 옮기고, 모르는 칸은 [확인 필요], 없는 연도는 지어내지 않는다', () => {
  assert.equal(P.polishForm('사건번호: \n신고일: 2026/3/5\n피 신고인 : 박가상(팀장)'), '사건번호: [확인 필요]\n신고일: 2026. 3. 5.\n사건명: [확인 필요]\n신고인: [확인 필요]\n피신고인: 박가상(팀장)\n피해자: [확인 필요]\n참고인: [확인 필요]');
  assert.equal(P.polishForm('사건번호: \n신고일: '), '');
  assert.equal(P.polishLines('- 3/5 신고 접수\n26/3/9 신고인 대면조사\n\n'), '• 3. 5. 신고 접수\n• 2026. 3. 9. 신고인 대면조사');
});
t('빠진 숫자와 지어낸 숫자를 찾고, 표기만 바꾼 같은 숫자는 알리지 않는다', () => {
  assert.match(why('fact', '12/4 고깃집 65만원 결제', '12. 4. 고깃집에서 식대를 결제하였다.'), /숫자가 빠졌어요: 65만/);
  assert.match(why('fact', '고깃집 65만원 결제', '2099. 12. 4. 고깃집에서 65만 원을 결제하였다.'), /없는 숫자예요: 2099/);
  assert.match(why('fact', '12. 11. 고깃집 회식', '11. 12. 고깃집에서 회식을 하였다.'), /없는 날짜예요: 11\. 12\./);  // 숫자는 같은데 달과 날이 뒤집힘
  clean('fact', '12/4 고깃집 65만원 결제', '12. 4. 고깃집에서 650,000원을 결제하였다.');
  clean('fact', '밤9시40분쯤 코치가 선수 두명 불러세움', '코치는 21:40경 선수 2명을 불러 세웠다.');
  clean('fact', '신고인 23.3 입사', '신고인은 2023. 3. 입사하였다.');
});
t('확실하지 않다·아니다·기억나지 않는다는 말이 빠지면 알린다', () => {
  assert.match(why('fact', '참고인은 들었다함 확실친않음', '참고인은 들었다고 진술하였다.'), /확실하지 않다는 말/);
  assert.match(why('said', '욕은 안함', '피신고인은 욕을 하였다고 진술하였다.', '나. 피신고인 (박가상)'), /아니라는 말/);
  assert.match(why('fact', '신고인 회의 안불름', '신고인은 회의에 불참하였다.'), /아니라는 말/);
  clean('claim', '팀장이 이따위로 일하면 안된다고 소리지름', '신고인은 팀장이 "이따위로 일하면 안된다"고 소리를 질렀다고 주장하였다.');
  clean('fact', '안건 3개 올라옴 안내문 붙임', '안건 3개가 상정되었고 게시문을 붙였다.');
  clean('fact', '외부위원 둘다 회의에 안옴', '외부위원 2명은 회의에 불참하였다.');
  assert.match(why('said', '욕했는지 기억안남', '피신고인은 욕을 하지 않았다고 진술하였다.', '나. 피신고인 (박가상)'), /기억나지 않는다는 말/);
});
t('조사관이 적은 사실과 누가 한 말이 서로 바뀌면 알리고, 말한 사람이 없으면 알린다', () => {
  assert.match(why('fact', '2/18 회의때 박가상이 소리지름', '박가상은 2. 18. 회의에서 소리를 질렀다고 진술하였다.'), /누가 한 말이 없는데/);
  assert.match(why('fact', '사과했다함', '사과하였다.'), /확인된 사실처럼/);
  assert.match(why('fact', '사과했다함 근데 신고인은 못받았다함', '사과하였다고 진술하였으나, 신고인은 받지 못하였다고 진술하였다.'), /누가 한 말인지 적혀 있지 않아요/);
  clean('fact', '담당자는 국장이 구두로 하라고 했다는데 국장은 기억없대', '담당자는 국장이 구두로 하라고 하였다고 진술하였으나, 국장은 기억이 없다고 진술하였다.');
});
t('앞으로 할 조치를 이미 한 일처럼 쓰면 알리고, 문서에 적힌 것은 누가 한 말로 보지 않는다', () => {
  assert.match(why('plan', '징계요구 해야함. 기록조작은 기각', '징계를 요구함이 타당하다고 판단된다. 기록 조작은 기각되었다.'), /이미 한 일처럼/);
  assert.match(why('plan', '경고. 회피조항 넣으라고 권고', '회피 조항을 넣도록 권고함.'), /"~다"로 끝나지[^]*"경고"이\(가\) 빠졌/);
  clean('plan', '징계요구 해야함. 기록조작은 기각', '징계를 요구함이 타당하다고 판단된다. 기록 조작은 기각함이 타당하다고 판단된다.');
  clean('fact', '회의록엔 위원 5명중 2명 불참이라고 되어있음', '회의록에는 위원 5명 중 2명이 불참했다고 기재되어 있다.');
});
t('오타를 바로잡은 말은 "초안에 없는 말"이 아니다(징게 → 징계). 정말 없던 말과 빠진 근거 표시는 알린다', () => {
  clean('fact', '징게위원회 3/20 열림', '징계위원회가 3. 20. 열렸다.');
  assert.match(why('said', '바빠서 그랬음', '피신고인은 바빠서 그랬다며 반성한다고 진술하였다.', '나. 피신고인 (박가상)'), /초안에 없는 말이에요: 반성/);
  assert.match(why('view', '소리친건 인정됨', '소리친 사실은 인정되며 이는 제12조 위반이다.'), /제12조/);
  assert.match(why('fact', '본인도 인정 [피신고인 문답조서]', '본인도 이를 인정하였다.'), /근거 표시가 빠졌어요/);
});
t('초안에 없던 낱말만 골라 표시한다: 뜻이 뒤집힌 자리가 보이고, 활용만 바뀐 말은 표시하지 않는다', () => {
  assert.deepEqual(P.polishNew('회의 안불름. 메일도 빠짐 7번', '회의에 불참하였으며 메일도 7회 누락하였다.'), ['불참하였으며', '누락하였다']);
  assert.deepEqual(P.polishNew('큰소리는 들음 욕은 못들음', '큰 소리는 들었으나 욕은 듣지 못하였다고 진술하였다.'), []);
  assert.deepEqual(P.polishNew('단톡으로 통보', '단체 대화방으로 통보하였다.', P.polishTerms(P.POLISH_TERMS)), []);
});
t('근거 표시는 마침표 뒤로 옮기고, [확인 필요] 표시와 코드블록·머리말은 알맞게 다룬다', () => {
  assert.equal(P.polishClean('결과: 본인도 인정하였다 [피신고인 문답조서]. 참고인은 못 들었다고 진술하였다 [확인서] [회신].'), '본인도 인정하였다. [피신고인 문답조서] 참고인은 못 들었다고 진술하였다. [확인서] [회신]');
  assert.equal(P.polishClean('```\n[진술자 확인 필요]은 진술하였다.\n조항은 [확인 필요].\n```'), '[진술자 확인 필요]은 진술하였다. 조항은 [확인 필요].');
});
t('기관 용어는 초안에 나온 것만 지시문에 넣고, 긴 말을 먼저 본다', () => {
  const terms = P.polishTerms('단톡=단체 대화방\n단톡방=단체 대화방\n빈줄\ncctv=CCTV\n=x');
  assert.deepEqual(P.polishTermsIn('CCTV 있음 단톡방에 올림', terms).map(x => x[0]).sort(), ['cctv', '단톡방']);
  assert.ok(!P.polishMessages('fact', { text: '회의함' }, terms)[1].content.includes('낱말은'));
});
t('문제가 보이면 한 번만 다시 쓰게 하고, 나아지지 않으면 처음 글을 둔다. 뜻 확인이 실패해도 글은 남는다', async () => {
  const run = async (outs, judge) => { const sent = []; const r = await P.polishBlock(async m => { sent.push(m); return outs.shift(); }, judge, 'fact', { text: '12/4 65만원 결제' }); return { ...r, sent }; };
  let r = await run(['12. 4. 결제하였다.', '결과: 12. 4. 65만 원을 결제하였다.'], async () => odds(.1));
  assert.equal(r.text, '12. 4. 65만 원을 결제하였다.'); assert.deepEqual(r.probs, []); assert.equal(r.sent.length, 2); assert.match(r.sent[1].at(-1).content, /65만/);
  r = await run(['12. 4. 결제하였다.', '결제하였다.'], async () => { throw new Error('확률 없음'); });
  assert.equal(r.text, '12. 4. 결제하였다.'); assert.equal(r.probs.length, 1);
  r = await run(['12. 4. 65만 원을 결제하였다.'], async () => odds(.9));
  assert.equal(r.sent.length, 1); assert.match(r.probs[0].why, /뜻이 초안과 달라졌을/);
  await assert.rejects(run(['12. 4. 65만 원을 결제하였다.'], async () => { throw Object.assign(new Error('중단'), { name: 'AbortError' }); }), /중단/);
});

t('흔한 일상말은 보고서 낱말로 알려 준다. 앞말로 뜻을 가리고, 판단이 들어가는 말과 따옴표 속 말은 건드리지 않는다', () => {
  const f = (x, terms) => P.polishWords(x, terms).map(w => w.join('→')).join(', ');
  assert.equal(f('300만원 빌려준건 맞음'), '빌려준건→대여'); assert.equal(f('돈 빌렸음'), '빌렸음→차용'); assert.equal(f('물품계약 맺음'), '맺음→체결');
  assert.equal(f('영수증 늦게 냄'), '냄→제출'); assert.equal(f('회의 날짜를 안 알려줌'), '알려줌→통지'); assert.equal(f('기획팀에서 일함'), '일함→근무');
  for (const x of ['화를 냄', '서류 보고 소리 냄', '보고서 냄새', '생일함 받음', '짜장면 시킴', '회의실 문 열림', '영수증 안내줌', '300만원 준비', '비밀을 알려줌', '돈 속여서 빼돌림', '일부러 가짜로 만듦', '"돈 빌려줘"라고 함']) assert.equal(f(x), '', x);
  assert.equal(f('돈 빌려줌', [['빌려줌', '융통']]), '', '사람이 적은 말이 먼저여야 함');
  assert.match(P.polishMessages('fact', { text: '돈 빌려줌' }, [])[1].content, /빌려줌 → 대여/);
});
t('같은 사람의 문장은 끝말만 바꿔 잇는다. 누구의 일인지 흐려지거나 끝말이 확실하지 않으면 그대로 둔다', () => {
  assert.equal(P.polishJoin('신고인은 회의에 참석하였다고 진술하였다. 신고인은 욕은 듣지 않았다고 진술하였다.'), '신고인은 회의에 참석하였고, 욕은 듣지 않았다고 진술하였다.');
  assert.equal(P.polishJoin('피신고인은 목소리가 커진 사실은 인정하였다. 피신고인은 서류를 던진 것이 아니라고 진술하였다.'), '피신고인은 목소리가 커진 사실은 인정하였으나, 서류를 던진 것이 아니라고 진술하였다.');
  // 앞 문장 속에 다른 사람이 있으면 바깥에서 잇는다. 안에서 이으면 연락을 못 받은 사람이 피신고인처럼 읽힌다
  assert.equal(P.polishJoin('신고인은 피신고인이 소리를 질렀다고 진술하였다. 신고인은 연락을 받지 못하였다고 진술하였다.'), '신고인은 피신고인이 소리를 질렀다고 진술하였고, 연락을 받지 못하였다고 진술하였다.');
  assert.equal(P.polishJoin('큰소리를 낸 사실은 인정된다. 서류를 던진 사실은 단정하기 어렵다.'), '큰소리를 낸 사실은 인정되나, 서류를 던진 사실은 단정하기 어렵다.');
  for (const x of ['신고인은 물건을 만든다. 신고인은 퇴사하였다.', '돈을 받은 사람은 과장이다. 돈을 받은 날은 모른다.', '신고인은 회의에 갔다. 피신고인은 가지 않았다.', '신고인은 갔다. 신고인은 왔다. [진술서]', '신고인은 "갔다. 왔다."라고 하였다.']) assert.equal(P.polishJoin(x), x);
  const long = `신고인은 ${'가나다라마 '.repeat(15)}하였다. 신고인은 ${'가나다라마 '.repeat(15)}하였다.`;
  assert.equal(P.polishJoin(long), long, '너무 긴 문장이 만들어짐');
  assert.equal(P.polishJoin('신고인은 갔다. 신고인은 왔다. 신고인은 먹었다. 신고인은 잤다.'), '신고인은 갔고, 왔고, 먹었다. 신고인은 잤다.', '한 문장에 셋까지만 이어야 함');
  assert.equal(P.polishJoin('신고인은 과장이 왔다고 진술하였다. 신고인은 과장이 갔다고 진술하였다. 신고인은 과장이 잤다고 진술하였다.'), '신고인은 과장이 왔다고 진술하였고, 과장이 갔다고 진술하였다. 신고인은 과장이 잤다고 진술하였다.', '같은 끝말이 되풀이됨');
});
t('입말 토씨와 금액 띄어쓰기는 코드가 고치고, 되풀이된 판단은 하나만 남긴다. 따온 말은 그대로 둔다', () => {
  assert.equal(P.polishClean('거래업체이랑 회의를 하였다. 물품이랑 300만원을 직원한테 주었다.'), '거래업체이랑 회의를 하였다. 물품과 300만 원을 직원에게 주었다.');
  assert.equal(P.polishClean('"300만원 직원한테 줘"라고 하였다. 1,200,000원이다. 3만원짜리와 2억원을 냈다.'), '"300만원 직원한테 줘"라고 하였다. 1,200,000원이다. 3만 원짜리와 2억 원을 냈다.');
  assert.equal(P.polishOnce('돈을 대여한 사실은 인정된다. 본인이 인정하는 점, 장부에 있는 점을 종합하면, 돈을 대여한 사실은 인정된다.'), '본인이 인정하는 점, 장부에 있는 점을 종합하면, 돈을 대여한 사실은 인정된다.');
  assert.equal(P.polishOnce('가한 사실은 인정된다. 나한 사실은 인정된다.'), '가한 사실은 인정된다. 나한 사실은 인정된다.');
  assert.match(why('view', '회의 안알려준건 인정됨 공지에 신고인만 빠져있음', '공지에 신고인이 누락된 점에 비추어, 피신고인이 회의를 통지하지 않은 사실은 인정된다.'), /"~만"이라는 말이 빠졌어요/);
  clean('view', '회의 안알려준건 인정됨 공지에 신고인만 빠져있음', '공지에 신고인만 누락된 점에 비추어, 피신고인이 회의를 통지하지 않은 사실은 인정된다.');
  assert.match(why('view', '근무 안한건 인정하기 어려움 출입기록만 없고 동료는 같이 일했다함', '동료가 함께 근무하였다고 진술한 점에 비추어, 근무하지 않은 사실은 인정하기 어렵다.'), /자료가 빠졌어요: 기록/);
  clean('view', '근무 안한건 인정하기 어려움 출입기록만 없고 동료는 같이 일했다함', '출입 기록은 없으나, 동료가 함께 근무하였다고 진술한 점에 비추어, 근무하지 않은 사실은 인정하기 어렵다.');
  clean('fact', '카톡이랑 단톡방에 올림. cctv 없음', '카카오톡과 단체 대화방에 올렸다. CCTV는 확인되지 않는다.');
  assert.match(why('view', '일부러 그런건지는 모르겠음 담당자 말만 있음', '담당자는 일부러 그런 것인지는 모르겠다고 진술하였다.'), /누가 한 말로 바뀌었어요/);
  assert.match(why('claim', '영수증 달라고 하니까 안냄', '신고인은 피신고인이 영수증을 달라고 하니까 제출하지 않았다고 주장하였다.'), /말하듯 쓴 말/);
});
t('판단의 세기는 초안대로 되돌리고, 자료에 나온 것과 본인이 인정한 것이 근거 하나로 합쳐지면 알린다', () => {
  assert.equal(P.polishWeigh('빼돌렸다는건 인정안됨. 수량 맞음', '수량이 맞는 점에 비추어, 빼돌린 사실은 인정하기 어렵다.'), '수량이 맞는 점에 비추어, 빼돌린 사실은 인정되지 않는다.');
  assert.equal(P.polishWeigh('근무 안한건 인정하기 어려움', '근무하지 않은 사실은 인정하기 어렵다.'), '근무하지 않은 사실은 인정하기 어렵다.');
  assert.equal(P.polishWeigh('일부러 그런건지는 모르겠음', '일부러 그런 것인지 모르겠다고 단정하기 어렵다.'), '일부러 그런 것인지 단정하기 어렵다.');
  assert.equal(P.polishWeigh('일부러 그런건지는 모르겠음', '일부러 그런 것인지는 모르겠다.'), '일부러 그런 것인지는 단정하기 어렵다.');
  assert.equal(P.polishWeigh('출장보고서도 없음', '피신고인이 출장 보고서가 없는 점, 피신고인이 이를 인정하는 점을 종합하면'), '출장 보고서가 없는 점, 피신고인이 이를 인정하는 점을 종합하면');
  assert.equal(P.polishWeigh('빼돌렸다는건 인정안됨', '유니폼을 빼돌렸다고 단정하기 어렵다.'), '유니폼을 빼돌렸다는 사실은 인정되지 않는다.');
  assert.match(why('view', '근무 안한건 인정하기 어려움 출입기록만 없고 동료는 같이 일했다함', '출입 기록만 존재하고 동료가 함께 근무했다고 진술한 점에 비추어, 근무하지 않은 사실은 인정하기 어렵다.'), /기록이\(가\) 없다는 말이 뒤집혔을/);
  for (const x of ['영수증은 확인되지 않는다.', '영수증이 없다.', '영수증은 찾지 못하였다.']) clean('fact', '영수증 없음', x);
  const d = '출장비 두번 받은건 인정됨. 통장에 두번 들어왔고 본인도 맞다함';
  assert.match(why('view', d, '피신고인이 통장에 출장비가 두 번 입금된 사실을 인정하고 있는 점에 비추어, 출장비를 두 번 받은 사실은 인정된다.'), /근거 하나로 합쳐졌어요/);
  clean('view', d, '통장에 출장비가 두 번 입금된 점, 피신고인도 이를 인정하고 있는 점을 종합하면, 출장비를 두 번 받은 사실은 인정된다.');
  clean('view', '일부러 그런건지는 모르겠음 담당자 말만 있음', '담당자의 진술 외에 다른 자료가 없는 점에 비추어, 일부러 그런 것인지 단정하기 어렵다.');
});
t('한 줄에 "진술하였으며, 진술하였다"가 되풀이되면 묶고, 이음말은 한 문장에 둘까지만 둔다', () => {
  assert.equal(P.polishJoin('피신고인은 창고에 두었다고 진술하였으며, 나중에 주려고 했다고 진술하였다.'), '피신고인은 창고에 두었고, 나중에 주려고 했다고 진술하였다.');
  const x = '피신고인은 비가 와서 가지 못하였으며, 돈을 반환하지 않은 사실은 인정하였다. 피신고인은 유니폼은 창고에 있고, 나중에 주려고 했다고 진술하였다.';
  for (const s of P.polishJoin(x, true).split(/(?<=다\.)\s/)) assert.ok((s.match(/(?:고|며|으나|나), /g) || []).length <= 2, s);
});
t('자료가 없다는 말이 "제출하지 않았다"로 바뀌면 알리고, 선수들을 신고된 사람으로 쓰지 않는다', async () => {
  assert.match(why('view', '출장 안간건 인정됨 출장보고서도 없음', '피신고인이 출장보고서를 제출하지 않은 점에 비추어, 출장을 가지 않은 사실은 인정된다.'), /제출하지 않았다는 말로 바뀌었어요/);
  clean('view', '영수증 안낸건 인정됨 장부에 영수증 없음', '장부에 영수증을 제출하지 않은 내용이 있는 점에 비추어, 영수증을 제출하지 않은 사실은 인정된다.');
  const r = await P.polishBlock(async () => '신고인은 피신고인 선수들에게 줄 유니폼을 나눠 주지 않았다고 주장하였다.', null, 'claim', { text: '선수들한테 줄 유니폼 안 나눠줌' });
  assert.equal(r.text, '신고인은 피신고인이 선수들에게 줄 유니폼을 나눠 주지 않았다고 주장하였다.');
  assert.deepEqual(P.polishWords('왜 안주냐고 물어보니까 화냄'), []); assert.deepEqual(P.polishWords('통장에 25만원 들어감'), [['들어감', '입금되다']]);
});
t('이어도 숫자·이름·따온 말·아니라는 말은 하나도 바뀌지 않는다', () => {
  const src = ['장부에는 300만 원이 지출된 것으로 기재되어 있다.', '통장에는 2099. 1. 10. 300만 원이 입금된 사실이 확인된다.', '회장은 "그런 적 없다."라고 진술하였다.', '참고인 2명은 이를 보지 못하였다고 진술하였다.'], out = P.polishJoin(src.join(' '), true);
  const pick = s => s.match(/\d[\d.]*|"[^"]*"|없|못|않|아니/g).join();
  assert.equal(pick(out), pick(src.join(' '))); assert.ok(out.length < src.join(' ').length + 4); assert.notEqual(out, src.join(' '));
});
t('"안 알려준 적 없음"이 "알려준 적 없다"로 뒤집히거나 신고된 사람을 피고인·대상자로 부르면 알린다', () => {
  assert.match(why('said', '회의 날짜 안알려준적 없음', '피신고인은 회의 날짜를 알려준 적이 없다고 진술하였다.', '나. 피신고인 (박가상)'), /뜻이 거꾸로/);
  clean('said', '회의 날짜 안알려준적 없음', '피신고인은 회의 날짜를 알려 주지 않은 적이 없다고 진술하였다.', '나. 피신고인 (박가상)');
  clean('said', '욕한 적 없음', '피신고인은 욕을 한 적이 없다고 진술하였다.', '나. 피신고인 (박가상)');
  assert.match(why('view', '회의 안알려준건 인정됨', '피고인이 회의를 알리지 않은 사실은 인정된다.'), /부르는 말이에요: 피고인/);
});

const json = v => ({ ok: true, status: 200, statusText: 'OK', json: async () => v, text: async () => JSON.stringify(v) });
async function until(cond, why, ms = 5000) {
  for (const t0 = Date.now(); !cond();) {
    if (rejected.length) throw rejected[0];
    if (Date.now() - t0 > ms) throw new Error(why);
    await new Promise(r => setTimeout(r, 5));
  }
}
// 가짜 모델: 초안을 그대로 돌려주되 정해 둔 초안은 정해 둔 글로 바꾼다
const OUT = { '2월 18일 회의때 박가상이 소리지름': '박가상은 2. 18. 회의에서 소리를 질렀다.', '회의 안불름': '신고인은 회의에 불참하였다.', '숙박비 230만원 냄': '숙박비로 230만 원을 냈다.' };
const MODEL = (ask, body) => (body.options.num_predict === 1 ? odds(.02) : { message: { content: OUT[(body.messages[1].content.match(/초안:\n([^]*)\n\n결과:$/) || [])[1]] || '문장이다.' } });
async function open(model = MODEL) {
  const calls = [], puts = [], posts = [];
  const fetch = async (url, opts = {}) => {
    url = String(url);
    const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    if (url.endsWith(':11434/api/tags')) return json({ models: [{ name: 'gemma4:e4b-it-qat' }] });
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
    if (url === '/api/export') { posts.push(body); return json({ files: ['/tmp/a.hwpx'] }); }
    return json({});
  };
  const s = openScreen(ROOT, { fetch });
  await until(() => s.run('stateLoaded') && !s.run('initBusy') && s.$('model').value, '화면이 열리지 않음');
  return { ...s, calls, puts, posts };
}
const at = (s, slot) => { const i = P.POLISH_PARTS.findIndex(p => p.slot === slot), row = s.$('polishRows').querySelectorAll('.po-row')[i]; return { draft: row.querySelector('.po-draft'), go: row.querySelector('.po-go'), res: row.querySelector('.po-res') }; };
const type = (s, el, v) => { el.value = v; s.ctx.__e = el; s.run('__e.oninput({})'); };
const idle = s => until(() => s.run('!polish.running'), '다듬기가 끝나지 않음');
const close = s => { s.$('polishDone').click(); s.run('if (polish) polishLeave()'); };
const labels = s => s.$('msgs').querySelectorAll('button').map(b => b.textContent);

t('초안을 적고 다듬으면 옆에 고친 글이 나오고, 초안에 없던 낱말에 점선이 생긴다. 바뀐 문단만 다시 묻는다', async () => {
  const s = await open();
  s.$('openPolish').click();
  assert.equal(s.run('state.chats.length'), 0, '열기만 했는데 빈 대화가 생김');
  const f = at(s, 'facts');
  assert.equal(f.go.disabled, true);
  type(s, f.draft, '가. 폭언 관련\n2/18 회의때 박가상이 소리지름\n\n회의 안불름');
  assert.equal(f.go.disabled, false); assert.equal(s.$('polishAll').disabled, false, '모두 다듬기가 켜지지 않음');
  s.$('polishAll').click(); await idle(s); assert.equal(s.$('polishAll').disabled, true);
  assert.match(at(s, 'facts').res.textContent, /가\. 폭언 관련[^]*1\) 박가상은 2\. 18\. 회의에서 소리를 질렀다\.[^]*2\) [^]*불참하였다/);
  assert.deepEqual(at(s, 'facts').res.querySelectorAll('mark').map(m => m.textContent), ['불참하였다']);
  assert.match(s.$('polishState').textContent, /나란히 볼 곳 1곳/);  // "안 부름"의 아니라는 말이 빠짐
  assert.equal(f.go.disabled, true); assert.equal(f.go.textContent, '다듬음');
  const n = s.calls.length;
  type(s, f.draft, '가. 폭언 관련\n2/18 회의때 박가상이 소리지름\n\n숙박비 230만원 냄');
  f.go.click(); await idle(s);
  assert.equal(s.calls.length - n, 2, '바뀌지 않은 문단까지 다시 다듬음');
  assert.ok(!at(s, 'facts').res.textContent.includes('불참'));
});
t('다듬은 글을 눌러 고치면 그 글이 남고, 초안의 다른 문단을 고쳐 다시 다듬어도 지워지지 않는다', async () => {
  const s = await open();
  s.$('openPolish').click();
  const f = at(s, 'facts');
  type(s, f.draft, '회의 안불름'); f.go.click(); await idle(s);
  at(s, 'facts').res.querySelector('.po-text').click();
  const box = at(s, 'facts').res.querySelector('textarea');
  box.value = '신고인은 회의에 부름을 받지 못하였다.'; s.ctx.__e = box; s.run('__e.onblur()');
  assert.match(at(s, 'facts').res.textContent, /부름을 받지 못하였다[^]*직접 고침/);
  assert.equal(at(s, 'facts').res.querySelectorAll('.po-prob').length, 0);
  type(s, f.draft, '회의 안불름\n\n2/18 회의때 박가상이 소리지름'); f.go.click(); await idle(s);
  assert.match(at(s, 'facts').res.textContent, /부름을 받지 못하였다[^]*소리를 질렀다/);
});
t('닫으면 보고서로 대화에 남고 한글 저장에 장별로 들어간다. AI 가 통째로 다시 쓰는 단추는 없다', async () => {
  const s = await open();
  s.ctx.__d = [{ name: '기관회신.txt', role: '기관 회신', text: '2099. 2. 18. 회의가 열렸습니다. 숙박비는 3,200,000원입니다.' }];
  s.run("{ const c = { id: 'q1', title: '기록', task: 'record_qa', projectId: null, messages: [{ role: 'user', content: '봐줘', attachments: __d }] }; state.chats = [c]; currentId = 'q1'; renderMsgs(); }");
  s.$('openPolish').click();
  await until(() => s.run('polish.sources.length') === 1, '기록을 가져오지 못함');
  type(s, at(s, 'overview').draft, '사건번호: 20990001\n사건명: 회의 중 고성 의혹\n피신고인: 박가상');
  type(s, at(s, 'progress').draft, '2099/3/5 신고 접수');
  type(s, at(s, 'facts').draft, '2/18 회의때 박가상이 소리지름\n\n숙박비 230만원 냄');
  type(s, at(s, 'conclusion').draft, '아직 안 다듬은 초안');
  at(s, 'facts').go.click(); await idle(s);
  assert.match(at(s, 'facts').res.textContent, /기록에 없는 금액: 230만 원/);
  assert.doesNotMatch(at(s, 'facts').res.textContent, /기록에 없는 날짜/);
  close(s);
  const c = s.run('current()'), m = c.messages[1];
  assert.equal(c.title, '보고서 초안 · 회의 중 고성 의혹'); assert.equal(s.run('state.chats.length'), 2);
  assert.match(m.content, /■ Ⅱ\. 조사 주요 경과\n\n• 2099\. 3\. 5\. 신고 접수/); assert.match(m.meta, /아직 다듬지 않은 초안: Ⅴ-1\. 결론/);
  assert.ok(!labels(s).some(x => /다시 생성|다시 작성|재작성|고치기/.test(x)), '사람이 적은 글을 AI 가 통째로 다시 쓰는 단추가 있음: ' + labels(s));
  s.$('msgs').querySelectorAll('button').find(b => /^한글\(\.hwpx\)/.test(b.textContent)).click();
  s.ctx.__k = { preventDefault() {} }; await s.run('$("exportForm").onsubmit(__k)');
  const slots = s.posts[0].slots;
  assert.equal(s.posts[0].kind, 'report'); assert.equal(s.posts[0].meta.caseNo, '20990001');
  assert.deepEqual(Object.keys(slots), ['overview', 'progress', 'facts', 'records']);
  assert.match(slots.facts, /^가\. [^\n]*소리를 질렀다\.\n나\. 숙박비로 230만 원을 냈다\.$/); assert.match(slots.records, /기관회신/);
  s.$('msgs').querySelectorAll('button').find(b => b.textContent === '초안 화면 열기').click();
  assert.equal(at(s, 'conclusion').draft.value, '아직 안 다듬은 초안'); assert.match(at(s, 'facts').res.textContent, /질렀다/);
  await until(() => s.puts.some(p => p.chats.some(x => x.polish?.items.facts?.out.length === 2)), '저장되지 않음');
});
t('한 문단으로 잇기를 누르면 항목이 한 문단이 되고 보고서에도 그렇게 들어간다. 고친 글은 말없이 지워지지 않고, 다시 나눌 수 있다', async () => {
  const TWO = { '장부에 300만원 나감': '장부에는 300만 원이 지출된 것으로 기재되어 있다.', '통장에 300만원 들어옴': '통장에는 300만 원이 입금된 사실이 확인된다.', '회의 안불름': '신고인은 회의에 불참하였다.' };
  const s = await open((ask, body) => (body.options.num_predict === 1 ? odds(.02) : { message: { content: TWO[(body.messages[1].content.match(/초안:\n([^]*)\n\n결과:$/) || [])[1]] || '문장이다.' } }));
  s.$('openPolish').click();
  const f = at(s, 'facts'), press = x => at(s, 'facts').res.querySelectorAll('button').find(b => b.textContent === x).click(), body = () => s.run("polishText(POLISH_PARTS.find(p => p.slot === 'facts'), polish.c.polish.items.facts)");
  type(s, f.draft, '가. 돈 관련\n장부에 300만원 나감\n통장에 300만원 들어옴'); f.go.click(); await idle(s);
  const items = body(), n = s.calls.length;
  press('한 문단으로 잇기');
  assert.equal(body(), '가. 돈 관련\n장부에는 300만 원이 지출된 것으로 기재되어 있고, 통장에는 300만 원이 입금된 사실이 확인된다.');
  assert.equal(s.calls.length, n, '잇는 데 AI를 부름'); assert.equal(at(s, 'facts').res.querySelectorAll('.po-text').length, 1);
  press('다시 나누기'); assert.equal(body(), items);
  press('한 문단으로 잇기');
  // 오탈자 검수에서 고친 글자는 이은 문단의 제자리에 들어가고, 나눈 뒤에도 남는다
  s.run("{ const c = polish.c, i = 0, x = polishText(POLISH_PARTS.find(p => p.slot === 'facts'), c.polish.items.facts), m = { parts: [{ slot: 'facts', title: '확인된 사실', text: x }] }; typoIntoPolish(c, m, new Map([[0, [{ i: x.indexOf('입금'), a: '입금', b: '이체' }]]])); globalThis.__m = m.parts[0].text; }");
  assert.match(body(), /기재되어 있고, 통장에는 300만 원이 이체된 사실이 확인된다\.$/); assert.equal(s.run('__m'), body());
  s.run("polishPaint(polish, POLISH_PARTS.find(p => p.slot === 'facts'))");
  at(s, 'facts').res.querySelector('.po-text').click();
  const box = at(s, 'facts').res.querySelector('textarea'); box.value = '직접 고친 문단이다.'; s.ctx.__e = box; s.run('__e.onblur()');
  assert.match(body(), /직접 고친 문단이다\.$/);
  s.ctx.confirm = () => false; type(s, f.draft, f.draft.value + '\n회의 안불름'); f.go.click(); await idle(s);
  assert.match(body(), /직접 고친 문단이다\.$/, '묻고 아니라고 했는데 고친 글이 사라짐');
  s.ctx.confirm = () => true; f.go.click(); await idle(s);
  assert.match(body(), /1\) 장부에는[^]*2\) 통장에는 300만 원이 이체된[^]*3\) 신고인은 회의에 불참하였다\.$/);
});
t('대화 화면에서 날짜로 시작하는 줄을 번호 목록으로 그리지 않는다', async () => {
  const s = await open(), md = x => s.run(`md(${JSON.stringify(x)})`);
  for (const x of ['2. 18. 회의에서 소리를 질렀다.', '2099. 3. 5. 신고를 접수하였다.']) assert.equal(md(x), `<p>${x}</p>`);
  assert.match(md('1. 12. 4. 결제\n2. 다음'), /^<ol><li>12\. 4\. 결제<\/li><li>다음/); assert.match(md('3) 셋째'), /<ol start="3">/);
});
t('다듬는 모델은 업무용 모델과 따로 고르고, 다음에 열 때도 그 모델을 쓴다', async () => {
  const s = await open();
  s.run("{ const o = document.createElement('option'); o.value = 'gemma4:12b'; o.textContent = 'gemma4:12b'; $('model').appendChild(o); $('model').value = 'gemma4:12b'; }");
  s.$('openPolish').click();
  assert.equal(s.$('polishModel').value, 'gemma4:e4b-it-qat');  // 고른 적이 없으면 가벼운 모델
  type(s, at(s, 'facts').draft, '회의 안불름'); at(s, 'facts').go.click(); await idle(s);
  assert.deepEqual([...new Set(s.calls.map(c => c.model))], ['gemma4:e4b-it-qat']); assert.equal(s.$('model').value, 'gemma4:12b');
  s.$('polishModel').value = 'gemma4:12b'; s.run("$('polishModel').onchange()");
  close(s); s.$('openPolish').click();
  assert.equal(s.$('polishModel').value, 'gemma4:12b');
});
t('엔진이 꺼져 있어도 초안은 저장되고, 이유가 보이고, 다시 누를 수 있다', async () => {
  let dead = true;
  const s = await open((ask, body) => { if (dead) throw new Error('연결 거부'); return MODEL(ask, body); });
  s.$('openPolish').click();
  const f = at(s, 'facts');
  type(s, f.draft, '회의 안불름'); f.go.click();
  await until(() => s.run('polish.fail && !polish.running'), '실패를 알리지 않음');
  assert.match(s.$('polishState').textContent, /답하지 않았어요/); assert.match(at(s, 'facts').res.textContent, /연결 거부/); assert.equal(f.go.disabled, false);
  assert.equal(s.run('state.chats[0].polish.items.facts.draft'), '회의 안불름');
  dead = false; f.go.click(); await idle(s);
  assert.match(at(s, 'facts').res.textContent, /불참하였다/); assert.doesNotMatch(s.$('polishState').textContent, /답하지/);
});
t('다듬는 중에 닫으면 멈추고, 다시 열면 남은 문단만 이어서 다듬는다', async () => {
  let hold, stuck = true;
  const s = await open(async (ask, body) => { if (stuck && /소리지름/.test(ask) && body.options.num_predict > 1) await new Promise(r => { hold = r; }); return MODEL(ask, body); });
  s.$('openPolish').click();
  type(s, at(s, 'facts').draft, '회의 안불름\n\n2/18 회의때 박가상이 소리지름'); at(s, 'facts').go.click();
  await until(() => hold, '둘째 문단에 이르지 못함');
  close(s); stuck = false; hold();
  await new Promise(r => setTimeout(r, 30));
  assert.match(s.run('current().messages[1].content'), /불참/); assert.doesNotMatch(s.run('current().messages[1].content'), /질렀다/);
  s.$('openPolish').click();  // 초안 대화를 보고 있을 때는 그 초안을 다시 연다
  assert.equal(at(s, 'facts').go.disabled, false);
  const n = s.calls.length; s.$('polishAll').click(); await idle(s);
  assert.match(at(s, 'facts').res.textContent, /불참[^]*질렀다/); assert.equal(s.calls.length - n, 3);  // 쓰기 한 번, 닫느라 못 한 뜻 확인까지 두 번
});

let bad = 0;
for (const [name, fn] of tests) {
  rejected.length = 0;
  try { await fn(); if (rejected.length) throw rejected[0]; console.log('[ok] ' + name); }
  catch (e) { bad++; console.log(`[실패] ${name}\n   ${String(e.stack || e).split('\n').slice(0, 9).join('\n   ')}`); }
}
console.log(bad ? `실패 ${bad}건` : `모두 통과 (${tests.length}건)`);
process.exit(bad ? 1 : 0);
