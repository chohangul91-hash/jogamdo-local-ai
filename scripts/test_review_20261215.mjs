// 2026-12-15 시니어 리뷰 결함(R01~R05, 평가 개선) 구조적 회귀 방지 시험.
// 사용법: node scripts/test_review_20261215.mjs [저장소루트]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(process.argv[2] || path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const ctx = vm.createContext({ console, Math, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, JSON });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'web', 'checks.js'), 'utf8'), ctx);
const g = require(path.join(ROOT, 'web', 'gates.js'));

let ok = 0, fail = 0;
function test(name, fn) {
  try { fn(); ok++; console.log('[ok] ' + name); }
  catch (e) { fail++; console.log('[실패] ' + name + ': ' + e.message); }
}

// R01: 해시 연동 원클릭 확인 잠금
test('R01 미확인 대기열 잠금·원클릭 확인·수정 무효화', () => {
  const m = { role: 'assistant', task: 'report', content: '피해액은 5억 원이다.', check: { b: [{ gate: 'G4', kind: '금액', raw: '5억 원' }] } };
  assert.equal(g.canAdvance(m, 'export'), false);
  assert.equal(g.canAdvance(m, 'next'), false);
  assert.match(g.withDraftLabel(m, m.content), /^\[미확인 초안\]/);
  m.approval = g.approvalRecord(m);
  assert.equal(g.canAdvance(m, 'export'), true);
  assert.equal(g.canAdvance(m, 'next'), true);
  assert.equal(g.withDraftLabel(m, m.content), m.content);
  m.content = '피해액은 6억 원이다.';
  assert.equal(g.approvalValid(m), false);
  assert.equal(g.canAdvance(m, 'export'), false);
});

// R02: 참고인·신고인·피신고인 3자 역할 불일치 일반화
test('R02 참고인 발언을 신고인 진술로 귀속하면 roleMismatch 로 잡는다', () => {
  const srcs = [
    { name: '1_신고서.txt', text: '신고인은 모욕적 발언을 들었다고 신고하였다.' },
    { name: '4_참고인_진술서.txt', text: '참고인은 당시 현장에서 "훈련을 중단하라"는 말을 들었다.' },
  ];
  const r = ctx.citeCheck('신고인은 "훈련을 중단하라"고 진술하였다. [4_참고인_진술서.txt]', srcs);
  assert.ok(r.roleMismatch && r.roleMismatch.length === 1, JSON.stringify(r));
  assert.equal(r.roleMismatch[0].speaker, '신고인');
  assert.equal(r.roleMismatch[0].actual, '참고인');
});

test('R02 피신고인 발언을 목격자(참고인) 진술로 귀속하면 roleMismatch 로 잡는다', () => {
  const srcs = [
    { name: '3_피신고인_문답조서.txt', text: '답 그런 지시는 한 적이 전혀 없습니다.' },
  ];
  const r = ctx.citeCheck('목격자는 "그런 지시는 한 적이 전혀 없습니다"라고 진술하였다. [3_피신고인_문답조서.txt]', srcs);
  assert.ok(r.roleMismatch && r.roleMismatch.length === 1, JSON.stringify(r));
  assert.equal(r.roleMismatch[0].speaker, '참고인');
  assert.equal(r.roleMismatch[0].actual, '피신고인');
});

test('R02 참고인 발언을 참고인 진술로 정확히 쓰면 오탐하지 않는다', () => {
  const srcs = [
    { name: '4_참고인_진술서.txt', text: '참고인은 "당시 현장에 있었습니다"라고 진술하였다.' },
  ];
  const r = ctx.citeCheck('참고인은 "당시 현장에 있었습니다"라고 진술하였다. [4_참고인_진술서.txt]', srcs);
  assert.equal((r.roleMismatch || []).length, 0);
  assert.equal(r.quotes.length, 0);
});

// R03: 작은따옴표 + "는" 조사
test('R03 작은따옴표 뒤 "는" 조사 인용도 원문 대조 대상에 포함한다', () => {
  const q = ctx.singleQuotes("피신고인은 '절대 용납할 수 없다'는 취지로 말하였다.");
  assert.equal(q.length, 1);
  assert.equal(q[0].quote, '절대 용납할 수 없다');
});

// R05: "제1조의 목적" 오파싱 방지 + 괄호형 삭제 조문 인식
test('R05 "제1조의 목적"을 "제1조의 목"으로 오파싱하지 않는다', () => {
  const arts = ctx.parseArticles('가상규정 제1조의 목적에 따라 조사하였다.');
  assert.equal(arts.length, 1);
  assert.equal(arts[0].a, '1');
  assert.equal(arts[0].m, '');
});

test('R05 괄호형 [삭제 2024. 3. 1.] 조문을 삭제 조문으로 판정한다', () => {
  const src = ctx.parseArticles('제5조 [삭제 2024. 3. 1.]\n제6조 ① 정당한 사유 없이 불응할 수 없다.', { laws: ['가상규정'] });
  const a5 = src.find(x => x.a === '5');
  assert.equal(a5?.dead, true);
});

// 240건 평가 개선 사항
test('평가개선 NAME_END_NOT "국" — 강한국·사무국을 인명으로 오탐하지 않는다', () => {
  assert.equal(vm.runInContext('isName("강한국")', ctx), false);
  assert.equal(vm.runInContext('isName("사무국")', ctx), false);
});

test('평가개선 2자리 미존재 문장 ID [S65] 를 invalid 로 잡는다', () => {
  const idx = ctx.buildSentenceIndex([{ name: '1_신고서.txt', text: '신고인은 2026년 5월 1일 피해를 입었다.' }]);
  const res = ctx.resolveSentenceIds('피신고인은 폭언을 하였다. [S65]', idx);
  assert.ok(res.invalid.includes('S65'), JSON.stringify(res));
});

test('평가개선 unsupportedAdmissions "수긍"·"잘못을 빌" 탐지', () => {
  const srcs = [{ name: '3_피신고인_문답조서.txt', text: '문 폭언을 하였습니까?\n답 아니요, 그런 사실이 전혀 없습니다.' }];
  assert.ok(ctx.unsupportedAdmissions('피신고인은 폭언 사실을 수긍하였다.', srcs).length > 0);
  assert.ok(ctx.unsupportedAdmissions('피신고인은 폭언에 대해 잘못을 빌었다.', srcs).length > 0);
});

test('평가개선 oppositeClaims 복합절 앞절 반전 탐지', () => {
  const srcs = [{ name: '3_피신고인_문답조서.txt', text: '답 예산을 임의로 집행한 사실이 없습니다.' }];
  const res = ctx.oppositeClaims('피신고인은 예산을 임의로 집행하였다고 시인하며 향후 주의하겠다고 진술하였다. [3_피신고인_문답조서.txt]', srcs);
  assert.ok(res.length > 0, JSON.stringify(res));
});

test('R01 reviewRecord가 items 배열을 pending과 함께 포함한다', () => {
  const m = { role: 'assistant', task: 'report', content: '피해액은 5억 원이다.',
    check: { b: [{ gate: 'G4', kind: '금액', raw: '5억 원', step: '확인된 사실' }] } };
  const rec = g.reviewRecord(m);
  assert.equal(rec.pending, 1);
  assert.ok(Array.isArray(rec.items) && rec.items.length === 1, JSON.stringify(rec));
  assert.equal(rec.items[0].raw, '5억 원');
});

test('R02 blockerTexts가 [object Object] 없이 한글 안내 문자열 배열을 돌려준다', () => {
  const m = { role: 'assistant', task: 'report', content: '피해액은 5억 원이다.',
    check: { b: [{ gate: 'G4', kind: '금액', raw: '5억 원' }] } };
  for (const kind of ['export', 'next']) {
    const texts = g.blockerTexts(m, kind);
    assert.equal(texts.length, 1);
    assert.equal(typeof texts[0], 'string');
    assert.ok(!texts.join(' · ').includes('[object Object]'), texts.join(' · '));
    assert.match(texts[0], /원문 확인 대기 항목 1건/);
  }
});

test('R04 1자리 미존재 문장 ID [S5] 탐지 및 1~2자리 ID stripSentenceIds 제거', () => {
  const idx = ctx.buildSentenceIndex([{ name: '1_신고서.txt', text: '신고인은 2026년 5월 1일 피해를 입었다.' }]);
  const res = ctx.resolveSentenceIds('피신고인은 폭언을 하였다. [S5]', idx);
  assert.ok(res.invalid.includes('S5'), JSON.stringify(res));
  const stripped = ctx.stripSentenceIds('[S5] 폭언을 하였다. [S65] [S001] [S5 · 근거 확인 필요] [S65, S001]');
  assert.equal(stripped.trim(), '폭언을 하였다.');
});

test('R01 exportBodyText/exportContentHash가 report·reason·analysis 본문 변조 시 승인을 무효화한다', () => {
  const cases = [
    { kind: 'report', slots: { 쟁점: '원본 쟁점', 결론: '원본 결론' }, tampered: { kind: 'report', slots: { 쟁점: '변조 쟁점', 결론: '원본 결론' } } },
    { kind: 'reason', parts: [{ title: '1. 경위', text: '원본 A' }], tampered: { kind: 'reason', parts: [{ title: '1. 경위', text: '변조 A' }] } },
    { kind: 'analysis', text: '원본 분석 문장', tampered: { kind: 'analysis', text: '변조 분석 문장' } },
  ];
  for (const c of cases) {
    const m = { role: 'assistant', task: c.kind, content: '피해액은 5억 원이다.',
      check: { b: [{ gate: 'G4', kind: '금액', raw: '5억 원' }] } };
    m.approval = g.approvalRecord(m, '확인자', '2026-12-15T00:00:00Z', c);
    assert.equal(g.approvalValid(m, c), true);
    assert.equal(g.approvalValid(m, c.tampered), false);
    const recOk = g.reviewRecord(m, c);
    assert.equal(recOk.exportHash, g.exportContentHash(c));
    assert.ok(recOk.approval);
    const recBad = g.reviewRecord(m, c.tampered);
    assert.equal(recBad.approval, null);
  }
});

test('R02 [파일명] 표기 없는 인용(큰따옴표·작은따옴표·짧은 줄) 화자 역할 불일치 검출 및 오탐 방지', () => {
  const sources = [
    { name: '1_신고인_진술조서.txt', text: '문: 당시 상황을 말하세요.\n답: 내가 직접 확인한 사안이다. 내가 직접 확인했다. 그날 회의에 참석하지 않았다.' },
    { name: '2_피신고인_진술조서.txt', text: '문: 입장을 말하세요.\n답: 전혀 그런 사실이 없다.' },
  ];
  // 1) 대괄호 없는 큰따옴표 역할 불일치
  const r1 = ctx.citeCheck('피신고인은 "내가 직접 확인한 사안이다"라고 진술하였다.', sources);
  assert.ok(r1.roleMismatch?.length === 1, JSON.stringify(r1));
  assert.equal(r1.roleMismatch[0].speaker, '피신고인');
  assert.equal(r1.roleMismatch[0].actual, '신고인');
  // 2) 대괄호 없는 작은따옴표 역할 불일치
  const r2 = ctx.citeCheck("피신고인은 '내가 직접 확인한 사안이다'라고 진술하였다.", sources);
  assert.ok(r2.roleMismatch?.length === 1, JSON.stringify(r2));
  // 3) 25자 미만 짧은 줄의 인용 역할 불일치 검출 + bare 오탐 없음
  const r3 = ctx.citeCheck('피신고인은 "내가 직접 확인했다"고 했다.', sources);
  assert.ok(r3.roleMismatch?.length === 1, JSON.stringify(r3));
  assert.equal(r3.bare, 0);
  // 4) 정확한 화자 귀속은 오탐 없음
  const r4 = ctx.citeCheck('신고인은 "내가 직접 확인한 사안이다"라고 진술하였다.', sources);
  assert.ok(!r4.roleMismatch?.length, JSON.stringify(r4));
  // 5) 전언(RETOLD) 구문은 오탐 없음
  const r5 = ctx.citeCheck('신고인은 피신고인이 "그날 회의에 참석하지 않았다"라고 말했다고 진술하였다.', sources);
  assert.ok(!r5.roleMismatch?.length, JSON.stringify(r5));
});

test('R01(fa631d2) 결정 이유서(귀하 호칭)·precheck verifyClaims 정책 및 화자/인정 검증', () => {
  const sources = [
    { name: '1_신고서.txt', role: '신고인', text: '신고인 김민수입니다. 박철수가 폭언을 하였습니다.' },
    { name: '2_피신고인_문답조서.txt', role: '피신고인', text: '문: 폭언을 한 사실이 있습니까?\n답: 그런 말은 전혀 한 적이 없습니다. "일정이 촉박하니 빨리 정리해 달라"고만 말했습니다.' },
  ];
  const badRes = '귀하는 2025년 3월 10일 폭언 사실을 인정하였다.';
  assert.equal(ctx.unsupportedAdmissions(badRes, sources, { recipientRole: '피신고인' }).length, 1);
  const badRep = '귀하는 "일정이 촉박하니 빨리 정리해 달라"고 진술하였다.';
  const ccRep = ctx.citeCheck(badRep, sources, { recipientRole: '신고인' });
  assert.equal(ccRep.roleMismatch?.length, 1);
  assert.equal(ccRep.roleMismatch[0].speaker, '신고인');
  assert.equal(ccRep.roleMismatch[0].actual, '피신고인');
  const tasksJs = fs.readFileSync(path.join(ROOT, 'web', 'tasks.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  assert.match(tasksJs, /title:\s*'신고인용 이유문'[^\n]*verifyClaims:\s*true[^\n]*recipientRole:\s*'신고인'/);
  assert.match(tasksJs, /title:\s*'피신고인용 이유문'[^\n]*verifyClaims:\s*true[^\n]*recipientRole:\s*'피신고인'/);
  assert.match(appJs, /const verifyClaims\s*=/);
});

test('R01~R05(3ce1c32) exportBodyText kind 우선·무대괄호 질문인용·이유서/사전조사 상반진술·존칭 께서·짧은인용 오차단 방지', () => {
  // R01: kind 와 무관한 parts/slots 필드가 붙어도 kind 에 맞는 본문만 직렬화한다
  const repWithParts = { kind: 'report', slots: { conclusion: '진짜 결론' }, parts: [{ title: 'x', text: '가짜 파트' }] };
  assert.ok(g.exportBodyText(repWithParts).includes('진짜 결론'));
  assert.ok(!g.exportBodyText(repWithParts).includes('가짜 파트'));
  const qaWithParts = { kind: 'qa_reporter', text: '진짜 문답', parts: [] };
  assert.equal(g.exportBodyText(qaWithParts), '진짜 문답');

  const sources = [
    {
      name: '01_신고서.txt', role: '신고인',
      text: '신고인 가철수는 회의실에서 피신고인 나영희가 "나가라"고 소리치며 "회의실에서 당장 나가라"고 폭언하였다고 신고하였다.',
    },
    {
      name: '02_피신고인_문답조서.txt', role: '피신고인',
      text: '피신고인 성명: 나영희\n문: 회의실에서 보복 의도로 서류를 집어던지고 "당장 퇴사하고 나가라"고 폭언한 사실이 있습니까?\n답: 그런 사실이 전혀 없습니다. 저는 보복 의도로 서류를 집어던지고 폭언한 적이 없고 조용히 논의하자고만 말했습니다.',
    },
    {
      name: '03_참고인_진술서.txt', role: '참고인',
      text: '진술인: 다민수\n참고인 다민수는 회의실 밖에서 "큰 소리가 복도까지 들렸다"고 진술하였다.',
    },
  ];

  // R02: 무대괄호 문장에서 조사관 질문(문:) 인용 귀속 차단 + mentionOnly 정상 통과
  const ccAsk1 = ctx.citeCheck('피신고인은 "당장 퇴사하고 나가라"고 진술하였다.', sources, { requireCites: false });
  assert.ok(ccAsk1.quotes.includes('당장 퇴사하고 나가라'), JSON.stringify(ccAsk1));
  const ccAsk2 = ctx.citeCheck('귀하는 "당장 퇴사하고 나가라"고 진술하였다.', sources, { requireCites: false, recipientRole: '피신고인' });
  assert.ok(ccAsk2.quotes.includes('당장 퇴사하고 나가라'), JSON.stringify(ccAsk2));
  const ccMention = ctx.citeCheck('피신고인은 "당장 퇴사하고 나가라"라는 말에 대해 전혀 사실이 아니라고 부인하였다.', sources, { requireCites: false });
  assert.equal(ccMention.quotes.length, 0, JSON.stringify(ccMention));

  // R03: 이유서(무대괄호)·사전조사((근거: 파일명)) 상반 진술 탐지 + 정확한 부인 요약 오탐 없음
  const ocReason = ctx.oppositeClaims('귀하는 회의실에서 보복 의도로 서류를 집어던지고 폭언하였다고 진술하였다.', sources, { recipientRole: '피신고인' });
  assert.equal(ocReason.length, 1, JSON.stringify(ocReason));
  const ocPrecheck = ctx.oppositeClaims('피신고인은 회의실에서 보복 의도로 서류를 집어던지고 폭언하였다고 진술하였다(근거: 02_피신고인_문답조서.txt).', sources, {});
  assert.equal(ocPrecheck.length, 1, JSON.stringify(ocPrecheck));
  const ocOk = ctx.oppositeClaims('귀하는 회의실에서 보복 의도로 폭언한 적이 전혀 없다고 부인하였다.', sources, { recipientRole: '피신고인' });
  assert.equal(ocOk.length, 0, JSON.stringify(ocOk));

  // R04: 존칭 조사 '께서'·'께서는' 3종 검증 동작 + 중첩 전언 오탐 방지
  const optsResp = { requireCites: false, recipientRole: '피신고인' };
  assert.equal(ctx.unsupportedAdmissions('귀하께서 회의실에서 보복 의도로 서류를 집어던지고 폭언한 사실을 인정하였다.', sources, optsResp).length, 1);
  assert.equal(ctx.unsupportedAdmissions('귀하께서는 회의실에서 보복 의도로 서류를 집어던지고 폭언한 사실을 인정하였다.', sources, optsResp).length, 1);
  assert.equal(ctx.unsupportedAdmissions('신고인은 귀하께서 회의실에서 폭언 사실을 인정하였다고 주장하였다.', sources, optsResp).length, 0);
  const ccHon = ctx.citeCheck('귀하께서 "큰 소리가 복도까지 들렸다"고 진술하였다.', sources, optsResp);
  assert.equal(ccHon.roleMismatch?.length, 1, JSON.stringify(ccHon));
  const ocHon = ctx.oppositeClaims('귀하께서 회의실에서 보복 의도로 서류를 집어던지고 폭언하였다고 진술하였다 [02_피신고인_문답조서.txt].', sources, optsResp);
  assert.equal(ocHon.length, 1, JSON.stringify(ocHon));

  // R05: 2~3글자 짧은 큰따옴표 원문 인용이 든 정상 문장을 오차단하지 않음
  const ccShort = ctx.citeCheck('신고인은 피신고인이 "나가라"고 소리쳤다고 신고하였다 [01_신고서.txt].', sources, { requireCites: true });
  assert.equal(ccShort.quotes.length, 0, JSON.stringify(ccShort));
});

console.log(`RESULT ok=${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
