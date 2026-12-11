// 원문 대조 검증기(web/checks.js) 시험. 사용법(저장소 루트): node scripts/test_verifier.mjs
// 앞부분은 반례 9건(고친 방향), 뒷부분은 표기만 다른 같은 사실을 잘못 짚지 않는지(오탐) 확인한다.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const C = createRequire(import.meta.url)(path.resolve(here, '../web/checks.js'));

const SRC = [
  { name: '2_신고인_문답조서.txt', text: '진술인: 김가명\n문 피신고인이 어떤 말을 하였습니까?\n답 일을 이따위로 하려면 나가라고 했습니다.\n문 피해 규모는?\n답 3.5억 원 상당이라고 들었습니다.' },
  { name: '3_피신고인_문답조서.txt', text: '진술인: 박나명\n문 욕설을 하였습니까?\n답 맞습니다만 그런 의도는 전혀 없었습니다.' },
];
const missing = (out, srcs) => C.verifyFacts(out, srcs).missing;
const ok = (out, srcs) => assert.equal(missing(out, srcs).length, 0, JSON.stringify(missing(out, srcs)));
const bad = (out, srcs) => assert.ok(missing(out, srcs).length > 0, `미탐: ${out}`);

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

// ---- 반례 9건 (모두 걸러져야 함) ----
t('CE-01 지어낸 항·호', () => bad('제3조 제9항 제7호에 따라 징계한다', ['제3조 제2항 제1호에 따른다']));
t('CE-03 12억 ↔ 자료 1,200만', () => bad('횡령액은 12억 원이다', ['횡령액은 1,200만 원이다']));
t('CE-03 3억 5,000만 ↔ 자료 5,000만', () => bad('피해액은 3억 5,000만 원이다', ['피해액은 5,000만 원이다']));
t('CE-04 직함 없는 지어낸 이름', () => bad('이몽룡이 폭언하였다.', ['박영희 팀장이 폭언하였다.']));
t('CE-05 피신고인 말을 신고인 진술로 인용', () => {
  const v = C.citeCheck('신고인은 "맞습니다만 그런 의도는 전혀 없었습니다"라고 진술하였다. [3_피신고인_문답조서.txt]', SRC);
  assert.ok(v.quotes.length > 0 || v.unknown.length > 0, JSON.stringify(v));
  assert.equal(v.roleMismatch[0].speaker, '신고인');
});
t('CE-06 무관한 주장에 실재 ID', () => {
  const idx = C.buildSentenceIndex(SRC);
  const sid = idx.list.find(e => e.text.includes('나가라고')).id;
  const v = C.resolveSentenceIds(`피신고인은 5억 원을 횡령하였다. [${sid}]`, idx);
  assert.ok(v.invalid.includes(sid), JSON.stringify(v));
  assert.ok(!v.text.includes('2_신고인_문답조서.txt'), v.text);
});
t('CE-07 색인이 3.5억을 보존', () => {
  const texts = C.buildSentenceIndex(SRC).list.map(e => e.text);
  assert.ok(texts.some(x => x.includes('3.5억')));
  assert.ok(!texts.some(x => x.startsWith('5억')));
});
t('CE-07 원문 그대로 인용을 찾음', () => assert.ok(C.findQuote('3.5억 원 상당이라고 들었습니다', SRC).length > 0));
t('CE-07 틀린 값 5억은 찾지 못함', () => assert.equal(C.findQuote('5억 원 상당이라고 들었습니다', SRC).length, 0));

// ---- 금액 표기가 달라도 같은 값이면 통과 ----
t('FP 1억 2,000만 원 ↔ 120,000,000원', () => { ok('피해액은 1억 2,000만 원이다', ['피해액 120,000,000원']); ok('피해액은 120,000,000원이다', ['1억 2,000만 원']); });
t('FP 1.2억 ↔ 1억 2천만 원', () => { ok('1.2억 원을 횡령', ['1억 2천만 원']); ok('1억2천만원', ['1.2억']); });
t('FP 3,000만원을 ↔ 3천만 원', () => { ok('3,000만원을 받았다', ['3천만 원']); ok('3천만 원', ['3,000만원을 받았다']); });
t('FP 조사 붙은 금액', () => { ok('횡령액은 12억 원이다', ['12억 원이다']); ok('5,000만원을 받았다', ['5,000만 원']); });
t('FP 3억 5,000만 = 350,000,000원', () => ok('3억 5,000만 원', ['350,000,000원']));
t('금액 아닌 말: 제23조·3원칙·5만 명', () => {
  const k = C.extractFacts('제23조에 따른 3원칙과 5만 명').filter(f => f.kind === '금액');
  assert.equal(k.length, 0, JSON.stringify(k));
});

// ---- 조항 ----
t('FP 제3조제2항 ↔ 제3조 제2항', () => ok('제3조제2항에 따라', ['제3조 제2항에 따른다']));
t('FP 항만 쓴 결과물(제3조 ↔ 제3조 제2항 제1호)', () => ok('제3조에 따라', ['제3조 제2항 제1호']));
t('FP 나열된 항(제3조 제1항, 제2항)', () => ok('제3조 제2항', ['제3조 제1항, 제2항을 적용']));
t('조항 호 불일치', () => bad('제3조 제2항 제7호', ['제3조 제2항 제1호']));
t('조항 다른 조', () => bad('제13조', ['제3조 제13항']));

// ---- 이름 ----
t('FP 자료에 있는 이름', () => ok('박영희가 폭언하였다.', ['박영희 팀장이 폭언하였다.']));
for (const w of ['이번에는 확인했다.', '정도가 심하다.', '조사를 하였다.', '김치를 먹었다.', '장소는 회의실이다.', '신고인은 진술하였다.', '피신고인이 부인하였다.', '이야기를 나누었다.', '조사관이 확인하였다.', '신고서를 제출하였다.'])
  t(`FP 일반 낱말: ${w}`, () => assert.equal(C.extractFacts(w).filter(f => f.kind === '이름').length, 0, w));

// ---- 인용·근거 ----
t('FP 원문 그대로 인용', () => {
  const v = C.citeCheck('피신고인은 "맞습니다만 그런 의도는 전혀 없었습니다"라고 진술하였다. [3_피신고인_문답조서.txt]', SRC);
  assert.deepEqual(v.quotes, []); assert.equal(v.roleMismatch, undefined);
});
t('FP 상대방을 가리키는 호칭(피신고인은 신고인에게)', () => {
  const v = C.citeCheck('피신고인은 신고인에게 "맞습니다만 그런 의도는 전혀 없었습니다"라고 진술하였다. [3_피신고인_문답조서.txt]', SRC);
  assert.deepEqual(v.quotes, []);
});
t('FP 숫자 없이 풀어 쓴 주장 + 실재 ID', () => {
  const idx = C.buildSentenceIndex(SRC);
  const sid = idx.list.find(e => e.text.includes('나가라고')).id;
  const v = C.resolveSentenceIds(`피신고인이 나가라고 말했다고 신고인이 진술하였다. [${sid}]`, idx);
  assert.deepEqual(v.invalid, []); assert.ok(v.text.includes('2_신고인_문답조서.txt'), v.text);
});
t('FP 숫자가 인용 문장과 일치하는 주장', () => {
  const idx = C.buildSentenceIndex(SRC);
  const sid = idx.list.find(e => e.text.includes('3.5억')).id;
  const v = C.resolveSentenceIds(`피해 규모는 3.5억 원 상당이다. [${sid}]`, idx);
  assert.deepEqual(v.invalid, []);
});
t('FP 인용 시작이 날짜 중간인 경우는 유지', () => {
  assert.ok(C.findQuote('5. 14. 훈련', [{ name: 'a.txt', text: '답 2026. 5. 14. 훈련에 참석했습니다.' }]).length > 0);
});
t('문답 번호는 계속 뗌 / 소수·시각은 보존', () => {
  assert.equal(C.formatQA('문 1. 당시 상황은요?\n답 네.').includes('문 당시 상황은요?'), true);
  assert.equal(C.formatQA('문 피해 규모는?\n답 3.5억 원입니다.').includes('답 3.5억 원입니다.'), true);
  assert.equal(C.formatQA('문 언제?\n답 10:30경입니다.').includes('답 10:30경입니다.'), true);
});

let pass = 0;
for (const [name, fn] of tests) {
  try { fn(); pass++; console.log(`[ok] ${name}`); } catch (e) { console.log(`[실패] ${name}: ${String(e.message).split('\n')[0].slice(0, 200)}`); }
}
console.log(`RESULT ok=${pass}/${tests.length}`);
process.exit(pass === tests.length ? 0 : 1);
