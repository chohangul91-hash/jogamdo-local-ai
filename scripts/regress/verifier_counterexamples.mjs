// 원문 대조 검증기(web/checks.js) 반례 재현기(배포 전 리뷰 2026-12의 CE-01~07). scripts/ci.sh 가 커밋마다 돌린다.
// 사용법: node scripts/regress/verifier_counterexamples.mjs <조감도 루트>
// 각 줄: 지어낸 값이 통과(미탐)하거나 원문 그대로가 걸리면(오탐) [재현]. 종료 코드: 재현 수(0이어야 통과).
import { createRequire } from 'node:module';
import path from 'node:path';
const C = createRequire(import.meta.url)(path.resolve(process.argv[2] || '.', 'web/checks.js'));
const SRC = [
  { name: '2_신고인_문답조서.txt', text: '진술인: 김가명\n문 피신고인이 어떤 말을 하였습니까?\n답 일을 이따위로 하려면 나가라고 했습니다.\n문 피해 규모는?\n답 3.5억 원 상당이라고 들었습니다.' },
  { name: '3_피신고인_문답조서.txt', text: '진술인: 박나명\n문 욕설을 하였습니까?\n답 맞습니다만 그런 의도는 전혀 없었습니다.' },
];
let n = 0;
const row = (bad, label, v) => { n += bad ? 1 : 0; console.log(`[${bad ? '재현' : '해소'}] ${label.padEnd(40)} ${JSON.stringify(v).slice(0, 170)}`); };
let v = C.verifyFacts('제3조 제9항 제7호에 따라 징계한다', ['제3조 제2항 제1호에 따른다']);
row(v.missing.length === 0, 'CE-01 지어낸 항·호(제9항 제7호)', v);
v = C.verifyFacts('횡령액은 12억 원이다', ['횡령액은 1,200만 원이다']);
row(v.missing.length === 0, 'CE-03 12억 ↔ 자료 1,200만', v);
v = C.verifyFacts('피해액은 3억 5,000만 원이다', ['피해액은 5,000만 원이다']);
row(v.missing.length === 0, 'CE-03 3억 5,000만 ↔ 자료 5,000만', v);
v = C.verifyFacts('이몽룡이 폭언하였다.', ['박영희 팀장이 폭언하였다.']);
row(v.missing.length === 0, 'CE-04 직함 없는 지어낸 이름', v);
v = C.citeCheck('신고인은 "맞습니다만 그런 의도는 전혀 없었습니다"라고 진술하였다. [3_피신고인_문답조서.txt]', SRC);
row(v.quotes.length === 0 && v.unknown.length === 0, 'CE-05 피신고인 말을 신고인 진술로 인용', v);
const idx = C.buildSentenceIndex(SRC);
const sid = idx.list.find(e => e.text.includes('나가라고')).id;
v = C.resolveSentenceIds(`피신고인은 5억 원을 횡령하였다. [${sid}]`, idx);
row(!(v.invalid || []).length, `CE-06 무관한 주장에 실재 ID [${sid}]`, v.text);
const texts = idx.list.map(e => e.text);
row(!texts.some(t => t.includes('3.5억')), 'CE-07 색인이 "3.5억"을 "5억"으로 바꿈', texts.filter(t => t.includes('억')));
row(C.findQuote('3.5억 원 상당이라고 들었습니다', SRC).length === 0, 'CE-07 원문 그대로 인용을 못 찾음(오탐)', C.findQuote('3.5억 원 상당이라고 들었습니다', SRC));
row(C.findQuote('5억 원 상당이라고 들었습니다', SRC).length > 0, 'CE-07 틀린 값 "5억"이 원문으로 확인됨(미탐)', C.findQuote('5억 원 상당이라고 들었습니다', SRC));
console.log(`RESULT reproduced=${n}/9`);
process.exit(n);
