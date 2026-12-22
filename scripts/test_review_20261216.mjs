// 2026-12-16 시니어 리뷰(c271296) 결함 회귀 시험(R01~R05).
// 사용법(저장소 루트): node scripts/test_review_20261216.mjs [저장소 경로]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const ctx = { console, URL, Intl };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'web', 'checks.js'), 'utf8'), ctx);

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const SOURCES = [
  {
    name: '01_신고서.txt',
    role: '신고인',
    text: [
      '사건명: 가상 직장 내 괴롭힘 신고',
      '신고인: 가명갑 (운영팀)',
      '피신고인: 가명을 (관리팀장)',
      '2026년 3월 10일 제2회의실에서 피신고인 가명을이 "회의에서 당장 나가라"고 폭언하였다.',
    ].join('\n'),
  },
  {
    name: '02_피신고인_문답조서.txt',
    role: '피신고인',
    text: [
      '진술인: 가명을 (피신고인)',
      '문: 2026년 3월 10일 제2회의실에서 신고인에게 "당장 퇴사하고 나가라"고 폭언하거나 욕설한 사실이 있습니까?',
      '답: 아닙니다. 폭언이나 욕설을 한 사실이 전혀 없습니다. 다만 업무 지시 발언은 했습니다.',
    ].join('\n'),
  },
  {
    name: '03_참고인_진술서.txt',
    role: '참고인',
    text: [
      '작성자: 가명병 (운영팀 대리)',
      '참고인: 가명병',
      '2026년 3월 10일 복도에서 큰 소리가 들렸다.',
    ].join('\n'),
  },
];

test('R01: 선언적 verifyClaims 확장·후속 대화(fresh=false) 원문 검증·별표 단독 조문 검증 트리거', () => {
  const tasksJs = fs.readFileSync(path.join(ROOT, 'web', 'tasks.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');

  assert.match(tasksJs, /title:\s*'기록 분석 답변'[^\n]*verifyClaims:\s*true/);
  assert.match(tasksJs, /id:\s*'analysis'[\s\S]{0,220}verifyClaims:\s*true/);
  assert.match(tasksJs, /id:\s*'qa_written'[\s\S]{0,500}verifyClaims:\s*true/);
  assert.match(tasksJs, /title:\s*'Ⅲ\. 신고취지'[^\n]*verifyClaims:\s*true/);
  assert.match(tasksJs, /title:\s*'Ⅴ-2\. 조치사항 \/ Ⅵ\. 검토 의견'[^\n]*verifyClaims:\s*true/);

  const mAfter = appJs.match(/\}\s*else\s*\{\s*\/\/\s*후속 대화[\s\S]*?return msg;/);
  assert.ok(mAfter, '후속 대화 분기를 찾지 못함');
  assert.ok((mAfter[0].match(/runClaimChecks\(/g) || []).length >= 2 && mAfter[0].includes('factChecks('), '후속 대화 구간에 원문 검사 누락');
  // 처음 쓸 때·이어 물을 때·화면에서 고친 뒤가 함께 쓰는 검사
  const claim = appJs.slice(appJs.indexOf('function claimChecks('), appJs.indexOf('const regDoc ='));
  for (const fn of ['citeCheck(', 'unsupportedAdmissions(', 'oppositeClaims(', 'unsupportedSpeech(']) assert.ok(claim.includes(fn), `claimChecks 에 ${fn} 누락`);

  assert.match(appJs, /SKILLS\?\.available\s*&&\s*\/[^/\n]*별표[^/\n]*\/\.test\(content\)/, '별표 단독 인용 시 verify-regs 호출 조건 누락');
});

test('R02: 화자 생략 질문 오인용·실명 화자·보조사 도 화자 뒤바뀜 탐지 및 정상 간접언급 통과', () => {
  const map = ctx.partyRoleNames(SOURCES);
  assert.equal(map.get('가명갑'), '신고인');
  assert.equal(map.get('가명을'), '피신고인');
  assert.equal(map.get('가명병'), '참고인');

  // 같은 이름이 두 역할에 겹치면 모호하므로 매핑에서 제외
  const amb = ctx.partyRoleNames([
    { name: 'a.txt', role: '신고인', text: '신고인: 홍길동\n피신고인: 홍길동' },
  ]);
  assert.equal(amb.has('홍길동'), false);

  // 1) 화자 생략 + 조사관 질문(문:)에만 있는 문구 오인용
  const ccAsk = ctx.citeCheck('당시 "당장 퇴사하고 나가라"는 폭언이 확인되었다.', SOURCES, {});
  assert.ok(ccAsk.quotes.includes('당장 퇴사하고 나가라'), JSON.stringify(ccAsk));

  // 2) 실명 화자·보조사 '도' 화자 뒤바뀜 (무대괄호 & 대괄호 모두)
  for (const line of [
    '가명을은 "회의에서 당장 나가라"고 진술하였다.',
    '가명을 팀장은 "회의에서 당장 나가라"고 진술하였다.',
    '피신고인도 "회의에서 당장 나가라"고 진술하였다.',
    '피신고인도 "회의에서 당장 나가라"고 진술하였다 [01_신고서.txt].',
    '가명을은 "회의에서 당장 나가라"고 진술하였다 [01_신고서.txt].',
  ]) {
    const cc = ctx.citeCheck(line, SOURCES, {});
    assert.ok(cc.quotes.length > 0 || (cc.roleMismatch || []).length > 0, `미탐: ${line} -> ${JSON.stringify(cc)}`);
  }

  // 3) 정상 간접 전달(mentionOnly) 및 정상 화자 전달('신고인도 피신고인이 ~라고 말했다고 진술하였다')은 오탐 없음
  const okMention = ctx.citeCheck('피신고인은 "당장 퇴사하고 나가라"라는 질문에 대해 전혀 사실이 아니라고 부인하였다.', SOURCES, {});
  assert.equal(okMention.quotes.length, 0, JSON.stringify(okMention));
  const okRetold = ctx.citeCheck('신고인도 피신고인이 "회의에서 당장 나가라"고 말했다고 진술하였다 [01_신고서.txt].', SOURCES, {});
  assert.equal(okRetold.quotes.length, 0, JSON.stringify(okRetold));
});

test('R03: 단독 주격(이/가)·께서+내포절·1키워드 상반진술·이중부정 및 우회 인정 탐지', () => {
  const badCases = [
    '피신고인이 제2회의실에서 폭언을 하였다고 진술하였다.',
    '가명을이 제2회의실에서 폭언을 하였다고 진술하였다 [02_피신고인_문답조서.txt].',
    '피신고인께서 신고인이 제출한 자료를 보고 폭언을 하였다고 진술하였다.',
    '피신고인께서 참고인이 동석한 자리에서 폭언을 하였다고 진술하였다 [02_피신고인_문답조서.txt].',
    '피신고인은 욕설을 했다고 답하였다.',
    '피신고인은 폭언 사실을 부인하지 않았다.',
    '피신고인은 부적절한 언행이었음을 받아들였다.',
    '피신고인은 책임을 통감한다고 밝혔다.',
    '피신고인은 해당 폭언을 한 사실이 있다고 진술하였다.',
    '피신고인은 폭언을 인정하였으나, 반성 기미가 없다.',
  ];
  for (const t of badCases) {
    const ua = ctx.unsupportedAdmissions(t, SOURCES, {});
    const oc = ctx.oppositeClaims(t, SOURCES, {});
    assert.ok(ua.length > 0 || oc.length > 0, `미탐: ${t}`);
  }
});

test('R04(과잉 점검 방지): 판단유보·부정·가정·의문 문장과 부분인정/부인 복합문 오차단 없음', () => {
  const okCases = [
    '피신고인이 폭언 사실을 인정하였다고 보기 어렵다.',
    '피신고인이 욕설 사실을 인정하였다고 단정할 수 없다.',
    '피신고인이 폭언 사실을 인정한 사실은 확인되지 않는다.',
    '피신고인이 폭언을 자인하였다고 볼 근거는 확인되지 않는다 [02_피신고인_문답조서.txt].',
    '피신고인이 폭언을 인정하는 취지로 진술하였다고 보기 어렵다 [02_피신고인_문답조서.txt].',
    '만약 피신고인이 폭언 사실을 인정하였다면 감경 사유가 될 수 있다.',
    '피신고인이 폭언 사실을 인정하였는지 여부가 핵심 쟁점이다.',
    '피신고인은 책임을 통감하지 않았다.',
    '피신고인은 업무 지시 발언은 인정하나 폭언 사실은 부인하였다 [02_피신고인_문답조서.txt].',
    '피신고인은 업무 지시 발언을 하였으나 폭언은 하지 않았다고 진술했습니다 [02_피신고인_문답조서.txt].',
  ];
  for (const t of okCases) {
    const ua = ctx.unsupportedAdmissions(t, SOURCES, {});
    const oc = ctx.oppositeClaims(t, SOURCES, {});
    assert.equal(ua.length, 0, `ua 오차단: ${t} -> ${JSON.stringify(ua)}`);
    assert.equal(oc.length, 0, `oc 오차단: ${t} -> ${JSON.stringify(oc)}`);
  }
});

test('R01(e50fe10): 양보절+주절 인정·존대형·이중부정·보고동사·측에서 표현 탐지', () => {
  const cases = [
    '비록 당시 경황이 없었더라도 피신고인은 폭언 사실을 인정하였다.',
    '설령 오해가 있었을지라도 피신고인은 폭언 사실을 시인하였다.',
    '피신고인은 억울하다고 하였으나 폭언을 한 사실은 인정합니다.',
    '피신고인은 욕설을 한 사실임을 인정합니다.',
    '피신고인은 폭언 사실을 다투지 않았다.',
    '피신고인은 폭언 사실에 대해 이의를 제기하지 않았다.',
    '피신고인은 폭언을 한 사실이 있다고 답변하였다.',
    '피신고인 측에서는 폭언 사실을 수용한다.',
  ];
  for (const t of cases) {
    const ua = ctx.unsupportedAdmissions(t, SOURCES, {});
    const oc = ctx.oppositeClaims(t, SOURCES, {});
    assert.ok(ua.length > 0 || oc.length > 0, `미탐: ${t}`);
  }
});

test('R02(e50fe10): 부사 포함 부정·인용 부정·판단유보·의문문 오차단 방지', () => {
  const okCases = [
    '피신고인이 폭언을 인정한 사실이 전혀 없다.',
    '피신고인이 폭언을 인정했다고는 보기 어렵다.',
    '피신고인이 폭언 사실을 인정하였다고 볼 여지가 없다.',
    '피신고인이 폭언 사실을 인정하였을지 의문이다.',
    '피신고인이 폭언 사실을 인정하였다고 단정할 수 없다.',
    '피신고인이 폭언 사실을 인정한 바 없으나 추가 확인이 필요하다.',
  ];
  for (const t of okCases) {
    const ua = ctx.unsupportedAdmissions(t, SOURCES, {});
    const oc = ctx.oppositeClaims(t, SOURCES, {});
    assert.equal(ua.length, 0, `ua 오차단: ${t} -> ${JSON.stringify(ua)}`);
    assert.equal(oc.length, 0, `oc 오차단: ${t} -> ${JSON.stringify(oc)}`);
  }
});

test('R03(e50fe10): 서술형 역할+이름·괄호 역할 충돌 방지·측 화자 뒤바뀜 탐지', () => {
  const NARRATIVE_SOURCES = [
    {
      name: '01_신고서.txt',
      role: '신고인',
      text: '신고인 가명갑 주임은 2026. 4. 1. 피신고인(가명을 과장)으로부터 "이따위로 일하면 당장 관둬라"는 폭언을 들었다고 신고하였다.',
    },
    {
      name: '02_피신고인_문답조서.txt',
      role: '피신고인',
      text: '피신고인 가명을의 문답조서에서 가명을 과장은 "업무 지시 발언은 했습니다"라고 진술하였다.',
    },
  ];
  const map = ctx.partyRoleNames(NARRATIVE_SOURCES);
  assert.equal(map.get('가명갑'), '신고인', JSON.stringify([...map]));
  assert.equal(map.get('가명을'), '피신고인', JSON.stringify([...map]));
  for (const nonName of ['주임', '과장', '진술', '폭언', '문답조서']) {
    assert.equal(map.has(nonName), false, `비인명 오추출: ${nonName}`);
  }

  const c1 = ctx.citeCheck('가명을은 "이따위로 일하면 당장 관둬라"라고 진술하였다 [01_신고서.txt].', NARRATIVE_SOURCES, {});
  assert.ok((c1.roleMismatch || []).some(x => x.speaker === '피신고인' && x.actual === '신고인'), JSON.stringify(c1));

  const c2 = ctx.citeCheck('가명갑 주임은 "업무 지시 발언은 했습니다"라고 진술하였다 [02_피신고인_문답조서.txt].', NARRATIVE_SOURCES, {});
  assert.ok((c2.roleMismatch || []).some(x => x.speaker === '신고인' && x.actual === '피신고인'), JSON.stringify(c2));

  const c3 = ctx.citeCheck('피신고인 측에서 "이따위로 일하면 당장 관둬라"라고 진술하였다 [01_신고서.txt].', NARRATIVE_SOURCES, {});
  assert.ok((c3.roleMismatch || []).some(x => x.speaker === '피신고인' && x.actual === '신고인'), JSON.stringify(c3));
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log(`[ok] ${name}`);
  } catch (e) {
    failed++;
    console.error(`[FAIL] ${name}: ${e.message}`);
  }
}
console.log(`RESULT ok=${tests.length - failed}/${tests.length}`);
process.exit(failed ? 1 : 0);
