// 피신고인 문답조서 보강 시험(노드만, 외부 패키지 없음). 사용법(저장소 루트): node scripts/test_qa_respondent.mjs
// 2026-12-21 실사용 검수에서 나온 결함(단체 피신고인 주어, 신고인 신원 노출, 다른 날짜 섞기, 메모체 질문, 위반 전제 표현,
// 소주제 중복, 스캔 문답조서 OCR 의 문·답 섞임)을 web/checks.js 의 순수 함수로 확인한다. 자료는 모두 지어낸 것이다.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const c = require('../web/checks.js');
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

const complaint = (resRow, extra = '') => ({ name: '신고서.txt', role: '신고인', text:
  '| 신고인 | 성명 | 김민서 | 생년월일 | 1998. 7. 15. |\n| | 소속 | 가상구청 | 연락처 | 010-2222-3333 |\n' + resRow + '\n신고 내용: 회의에서 폭언을 들었습니다.' + extra });

t('피신고인 유형: 명칭 칸이 단체면 단체, 개인 이름이면 개인(소속이 협회여도 개인)', () => {
  const org = c.respondentProfile([complaint('| 피신고인 | 명칭 | 가상체육협회 | 소속 | 해당 없음 |')]);
  assert.equal(org.type, 'organization'); assert.equal(org.name, '가상체육협회');
  const person = c.respondentProfile([complaint('| 피신고인 | 성명 | 박도윤 | 소속 | 가상체육협회 |')]);
  assert.equal(person.type, 'individual');
  const byLabel = c.respondentProfile([complaint('| 피신고인 | 법인·단체 | 가상운영본부 |')]);
  assert.equal(byLabel.type, 'organization');
  assert.equal(c.respondentProfile([complaint('| 피신고인 | 명칭 | 가상체육협회 |')], '피신고인은 개인입니다').type, 'individual');
  assert.equal(c.respondentProfile([complaint('| 피신고인 | 성명 | 박도윤 |')], '피신고인은 가상연맹 단체입니다').type, 'organization');
});

t('신고인 식별정보: 이름·소속·연락처·생년월일을 읽고, 피신고인과 같은 소속은 가리지 않는다', () => {
  const ids = c.reporterIdentifiers([complaint('| 피신고인 | 성명 | 박도윤 | 소속 | 가상시설팀 |')]);
  assert.ok(ids.names.includes('김민서'), JSON.stringify(ids));
  assert.ok(!ids.names.includes('박도윤'));
  assert.deepEqual(ids.affiliations, ['가상구청']);
  assert.deepEqual(ids.phones, ['010-2222-3333']);
  assert.deepEqual(ids.births, ['1998. 7. 15.']);
  const same = c.reporterIdentifiers([complaint('| 피신고인 | 성명 | 박도윤 | 소속 | 가상구청 |')]);
  assert.deepEqual(same.affiliations, [], '피신고인과 같은 소속을 가리면 피신고인 질문이 망가진다');
});

t('신고인 신원 가리기: 조사를 받침에 맞추고, 남은 것이 없으면 누출 0건', () => {
  const ids = c.reporterIdentifiers([complaint('| 피신고인 | 성명 | 박도윤 | 소속 | 가상시설팀 |')]);
  const q = '문 김민서 선수가 회의에서 들었다고 한 말을 기억하나요?\n문 김민서에게 연락처 010-2222-3333으로 전화한 사실이 있나요?\n문 가상구청 소속 직원과 김민서는 어떤 관계인가요?\n문 1998. 7. 15.생인 사람을 아나요?';
  const r = c.maskReporterIdentity(q, ids);
  assert.match(r.text, /신고인이 회의에서/);
  assert.match(r.text, /신고인에게 연락처 \(연락처 생략\)으로/);
  assert.match(r.text, /\(소속 생략\) 소속 직원과 신고인은/);
  assert.match(r.text, /\(생년월일 생략\)생인/);
  assert.doesNotMatch(r.text, /김민서|010-2222|가상구청/);
  assert.deepEqual(c.reporterLeaks(r.text, ids), []);
  assert.ok(c.reporterLeaks('문 김민서씨를 아나요?', ids).length, '가리기 전 글은 누출로 잡아야 한다');
  // 사건 날짜는 생년월일과 다르면 그대로 둔다
  assert.match(c.maskReporterIdentity('문 2099. 7. 15. 회의에 있었나요?', ids).text, /2099\. 7\. 15\./);
});

t('질문 어미: 메모체를 대면조사 의문문으로 바꾸고, 이미 의문문이면 그대로 둔다', () => {
  const cases = [
    ['신고인에게 그런 말을 한 사실이 있는지.', '신고인에게 그런 말을 한 사실이 있나요.'],
    ['그렇게 결정한 경위가 무엇인지.', '그렇게 결정한 경위는 무엇인가요.'],
    ['회의 당시 누가 있었는지', '회의 당시 누가 있었나요?'],
    ['그 기준이 적절한지?', '그 기준이 적절한가요?'],
    ['사과 여부', '사과 여부를 말씀해 주세요.'],
    ['"그만두라"고 말했는지', '"그만두라"고 말했나요?'],
    ['당시 있었던 일을 기억나는 대로 말씀해 주세요.', '당시 있었던 일을 기억나는 대로 말씀해 주세요.'],
    ['그 자리에 누가 있었나요?', '그 자리에 누가 있었나요?'],
  ];
  for (const [a, b] of cases) assert.equal(c.toSpokenQuestion(a), b, a);
});

t('전제 표현: "~임에도"·"강행"·"규정 위반에 대해"를 중립으로 바꾸고, 따옴표 인용은 건드리지 않는다', () => {
  assert.equal(c.neutralizeQuestion('실격된 상황임에도 경기를 강행한 이유는 무엇인가요?').text, '실격된 상황에서 경기를 진행한 이유는 무엇인가요?');
  assert.equal(c.neutralizeQuestion('해당 규정 위반에 대해 설명해 주세요.').text, '해당 규정 적용에 대해 설명해 주세요.');
  const quoted = '접수된 신고 내용에는 "실격된 상황임에도 경기가 강행되었습니다"라고 기재되어 있습니다.';
  assert.equal(c.neutralizeQuestion(quoted).text, quoted);
  const lint = c.lintQA('[쟁점 1: 회의]\n문 규정을 위반한 사실을 알고 있었나요?\n답\n문 그때 누가 있었는지.\n답');
  assert.ok(lint.some(x => /위반·결론을 전제/.test(x)), lint.join('\n'));
  assert.ok(lint.some(x => /메모체 어미/.test(x)), lint.join('\n'));
});

t('소주제 중복: [마무리 확인] 다음 [마무리]는 [마무리] 하나로 합친다', () => {
  const out = c.mergeDupSections('[쟁점 1: 회의]\n문 a?\n답\n\n[마무리 확인]\n문 관계는요?\n답\n\n[마무리]\n문 더 할 말이 있나요?\n답');
  assert.equal((out.match(/^\[마무리/gm) || []).length, 1, out);
  assert.match(out, /\[마무리\]\n문 관계는요\?\n답\n문 더 할 말이 있나요\?/);
  assert.match(out, /\[쟁점 1: 회의\]/);
});

t('다른 날짜 섞기: 한 쟁점 소주제에 다른 날짜가 둘 이상이면 알린다', () => {
  const w = c.mixedDateSections('[쟁점 1: 2099. 9. 11. 가상대회 경기 운영]\n문 9월 11일 경기 뒤 무슨 일이 있었나요?\n답\n문 4월 3일 가상컵에서도 같은 일이 있었나요?\n답');
  assert.equal(w.length, 1, w.join('\n'));
  assert.match(w[0], /9\. 11\..*4\. 3\./);
  assert.deepEqual(c.mixedDateSections('[쟁점 1: 2099. 9. 11. 가상대회]\n문 9월 11일 경기 뒤 무슨 일이 있었나요?\n답'), []);
});

t('단체 피신고인: 출석자 본인의 행위로 묻는 질문을 알린다(직위·출석 질문은 제외)', () => {
  const w = c.orgSubjectLint('문 본인이 직접 경기 진행을 지시했나요?\n답\n문 본인이 단체에서 맡은 직위와 담당 업무를 말씀해 주세요.\n답\n문 단체가 그 일을 언제 알았나요?\n답');
  assert.equal(w.length, 1, w.join('\n'));
});

t('스캔 문답조서 OCR: 한 줄에 붙은 문·답을 나누고, 문 표시를 잃은 질문이 답 인용에 섞이지 않게 한다', () => {
  const qb = c.quoteBlocks('문 1. 그날 회의실에 누가 있었나요?\n답 저와 팀장이 있었습니다.\n2. 그때 피신고인이 한 말을\n기억나나요?\n답 네, 그만두라고 했습니다.\n문 그 뒤 어떻게 됐나요? 답 그냥 나갔습니다.');
  assert.deepEqual(qb.map(b => [b.ask ? '문' : '답', b.text]), [
    ['문', '그날 회의실에 누가 있었나요?'], ['답', '저와 팀장이 있었습니다.'],
    ['문', '그때 피신고인이 한 말을\n기억나나요?'], ['답', '네, 그만두라고 했습니다.'],
    ['문', '그 뒤 어떻게 됐나요?'], ['답', '그냥 나갔습니다.'],
  ]);
  // 질문 어미로 끝나지 않는 답은 그대로 둔다(답이 여러 줄이어도)
  const keep = c.quoteBlocks('문 무슨 말을 했나요?\n답 그만두라고 했습니다.\n그 말은 두 번 했습니다.\n답 기억나는 것은 그것뿐입니다.');
  assert.equal(keep.filter(b => b.ask).length, 1);
});

t('스캔 자료(OCR) 인용은 따옴표 대신 취지로 제시한다', () => {
  const src = { name: '03_신고인_서면문답.pdf', role: '신고인', text: '[스캔 PDF — 문자 인식 결과. 오탈자가 있을 수 있으니 원본과 대조하세요]\n답 경기가 계속 진행되었습니다.' };
  const q = c.showQuestion({ src: '03_신고인_서면문답.pdf', quote: '경기가 계속 진행되었습니다' }, [src]);
  assert.doesNotMatch(q, /"/, q);
  assert.match(q, /경기가 계속 진행되었습니다라는 취지의 내용이 있습니다/);
  const digital = { ...src, name: '04_결과보고서.txt', role: '기관 회신', text: '특이사항: 없음' };
  assert.match(c.showQuestion({ src: '04_결과보고서.txt', quote: '특이사항: 없음' }, [digital]), /"특이사항: 없음"라고 기재/);
});

t('마무리 정리(finishQA): 어미·전제 표현·중복 소주제·신원 가리기를 한 번에 하고 누출을 돌려준다', () => {
  const ids = c.reporterIdentifiers([complaint('| 피신고인 | 명칭 | 가상체육협회 |')]);
  const r = c.finishQA('```text\n[쟁점 1: 회의]\n문 김민서에게 경기를 강행한 사실이 있는지.\n답\n\n[마무리 확인]\n문 관계는 무엇인지.\n답\n\n[마무리]\n```', { ids });
  assert.match(r.text, /문 신고인에게 경기를 진행한 사실이 있나요\./);
  assert.match(r.text, /\[마무리\]\n문 관계는 무엇인가요\./);
  assert.doesNotMatch(r.text, /마무리 확인|김민서/);
  assert.deepEqual(r.leaks, []);
  assert.equal(r.spoken, 2); assert.equal(r.neutral, 1); assert.ok(r.masked >= 1);
});

let pass = 0;
for (const [name, fn] of tests) {
  try { await fn(); pass++; console.log(`[ok] ${name}`); }
  catch (e) { console.log(`[실패] ${name}: ${String(e?.stack || e).split('\n').slice(0, 4).join(' / ').slice(0, 500)}`); }
}
console.log(`RESULT ok=${pass}/${tests.length}`);
process.exit(pass === tests.length ? 0 : 1);
