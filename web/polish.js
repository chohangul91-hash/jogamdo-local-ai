/* 초안 다듬기: 사람이 대충 적은 초안을 AI가 보고서 문장으로 고친다. 내용은 사람이 정하고 AI는 말투와 오탈자만 맡는다.
   모델을 키워도 뜻이 뒤집히는 일이 가끔 있어(시험: review/초안다듬기_검토_2026-12-22.md), 초안과 결과를 나란히 두고
   빠진 숫자, 초안에 없던 낱말, 뜻이 달라 보이는 곳을 표시한다. 표시는 저장을 막지 않는다.
   한 줄이 한 항목이다. AI는 문장만 쓰고 번호, 날짜 표기, 주어→일시 순서는 코드가 맞춘다.
   앞쪽은 화면 없이 시험할 수 있는 함수(scripts/test_polish.mjs), 뒤쪽은 화면이다. 화면은 app.js 의 함수($, api, state …)를 쓴다. */

// kind: form 칸 이름이 정해진 줄, lines 한 줄에 하나(둘 다 AI 없이 코드가 옮긴다), claim 신고인의 주장, said 한 사람의 진술, fact 조사관이 적은 사실, view 조사관의 판단, plan 앞으로 할 조치
const POLISH_PARTS = [
  { slot: 'overview', title: 'Ⅰ. 사건 개요', kind: 'form', hint: '아는 칸만 채우세요. 빈칸은 [확인 필요]로 들어가요.' },
  { slot: 'progress', title: 'Ⅱ. 조사 주요 경과', kind: 'lines', hint: '한 줄에 하나씩. 예: 2026/3/5 신고 접수' },
  { slot: 'purpose', title: 'Ⅲ. 신고취지', kind: 'claim', hint: '한 줄에 하나씩 적으면 가. 나. 다.가 붙어요. 예: 팀장이 3/5 회의때 나한테 소리지름 ⏎ 그뒤로 업무연락 안옴 ⏎ 징계 원함' },
  { slot: 'basic', title: 'Ⅳ-1. 기초사실', kind: 'fact', hint: '다툼 없는 배경을 한 줄에 하나씩. 예: 신고인 2023.3 입사 기획팀 ⏎ 피신고인은 기획팀장' },
  { slot: 'statements', title: 'Ⅳ-2. 진술요지', kind: 'said', hint: '사람을 적고 그 아래 한 줄에 하나씩. 예: 신고인 (김지은) ⏎ 회의때 큰소리 들음 ⏎ 욕은 없었음' },
  { slot: 'facts', title: 'Ⅳ-3. 확인된 사실', kind: 'fact', hint: '쟁점을 적고 그 아래 한 줄에 하나씩. 예: 폭언 관련 ⏎ 2/18 회의때 소리지름 본인도 인정 ⏎ 참고인 1명은 못들었다함' },
  { slot: 'conclusion', title: 'Ⅴ-1. 결론', kind: 'view', hint: '한 줄에 하나씩. 예: 폭언은 인정됨 본인도 인정 ⏎ TF건은 애매 증거부족' },
  { slot: 'measures', title: 'Ⅴ-2. 조치사항', kind: 'plan', hint: '한 줄에 하나씩. 예: 징계요구 해야함 ⏎ TF건은 기각' },
  { slot: 'review', title: 'Ⅵ. 검토 의견', kind: 'view', hint: '비워 두면 양식의 빈칸이 그대로 들어가요.' }
];
const POLISH_FORM = ['사건번호', '신고일', '사건명', '신고인', '피신고인', '피해자', '참고인'];
const POLISH_TERMS = '단톡방=단체 대화방\n단톡=단체 대화방\n카톡=카카오톡\n싸인=서명\n캡쳐=캡처\ncctv=CCTV';

// 보고서 낱말. 뜻과 세기가 같은 짝만 둔다. "속임 → 기망", "빼돌림 → 횡령", "일부러 → 고의로"처럼 판단이 들어가는 말은 넣지 않는다.
// 앞뒤 말에 따라 뜻이 갈리는 것(돈을 냄, 서류를 냄)은 그 말까지 함께 보고 고른다. 사람이 적은 목록(POLISH_TERMS)이 먼저다
const POLISH_MONEY = '(?:돈|비용|수당|월급|급여|대금|상금|\\d\\s*원|[만천백억]\\s?원)[^\\n]{0,8}?', POLISH_PAPER = '(?:서류|보고서|사직서|신청서|신고서|영수증|증빙|자료|진단서|의견서|확인서|경위서|견적서|명단|장부|기록|공지|일지|규정)[^\\n]{0,14}?';
const POLISH_WORDS = [  // [앞말, 바꿀 말(초안에 적힌 꼴), 보고서에 쓸 말]
  ['', '빌려\\s?(?:[줌준줬]|주[는었려며])', '대여'], [POLISH_MONEY, '빌[림린렸](?!\\s?[주줌준줬])', '차용'],
  ['(?:통장|계좌)[^\\n]{0,24}?', '나[가갔간감]', '출금되다'], ['(?:통장|계좌)[^\\n]{0,24}?', '들어[오와왔온옴가갔간감]', '입금되다'], ['장부[^\\n]{0,24}?', '나[가갔간감]', '지출되다'],
  ['', '돌려\\s?달라', '반환을 요구'], ['', '(?<!돌려\\s?)달라고\\s?(?:함|했|하[니는자여])', '요구'], ['', '돌려\\s?[줌준줬주]', '반환'], ['', '돌려\\s?받', '반환받다'],
  [POLISH_MONEY, '(?<!안내\\s)(?<=\\s|안|못)[줌줬]', '지급'], [POLISH_MONEY, '깎', '감액'],
  [POLISH_PAPER, '(?<!(?:소리|화|짜증|신경질|욕심|시간|돈)[를을]?\\s)(?<=\\s|안|못)(?:[냄냈낸](?![비새])|내(?=지|고|라고|야))', '제출'], [POLISH_PAPER, '고[침쳤친쳐]', '수정'], [POLISH_PAPER, '빠(?:[짐졌진져]|뜨|뜨림)', '누락'],
  ['(?:서류|자료|물품|용품|유니폼)[^\\n]{0,6}?', '나눠\\s?[줌준줬주]', '배부'],
  ['(?:날짜|일정|시간|장소|결과|회의|변경)[^\\n]{0,8}?', '알려\\s?[줌준줬주]', '통지'], ['회의(?!실)[^\\n]{0,6}?', '(?<=\\s|안)(?:열[림렸린었]|[엶연](?=\\s|$))', '개최'],
  ['(?:회의|일정|제출|지급|날짜)[^\\n]{0,6}?', '미[룸뤘룬뤄]', '연기'], ['계약[^\\n]{0,4}?', '맺', '체결'],
  ['', '(?<![가-힣])일\\s?(?:함|했|하[는던고])', '근무'],
  ['(?<![가-힣])(?:일|업무|심부름|야근|청소|운전|출근|작성|못하겠)[^\\n]{0,14}?', '(?<=\\s|안)시[킴켰킨켜]', '지시'], ['', '혼[냄냈]', '질책'],
  ['(?:직원|사람|강사|코치)[^\\n]{0,5}?', '뽑', '채용'], ['', '(?<!냐고\\s?)물어[봄봤본보봐]', '문의'], ['', '(?<![가-힣])대답', '답변'],
  ['', '아는\\s?(?:사람|분)', '지인'], ['', '윗사람|윗분', '상급자'], ['', '아랫사람', '하급자'], ['', '왕따', '따돌림'], ['', '문자(?=\\s?(?:보[냄냈낸]|[옴왔온]|받))', '문자메시지']
].map(([near, word, to]) => [new RegExp(`${near}((?:${word})[가-힣]*)`), to]);
// 초안에 나온 말만 골라 "빌려줌 → 대여"로 알려 준다. 따옴표 속 말과 자료 이름은 보지 않는다
function polishWords(text, terms = []) {
  const bare = String(text || '').replace(/"[^"]*"|\[[^\]]*\]/g, ' ');
  return POLISH_WORDS.flatMap(([re, to]) => { const m = bare.match(re); return m && !terms.some(([a]) => m[1].toLowerCase().includes(a.toLowerCase())) ? [[m[1], to]] : []; });
}

const POLISH_RULES = `너는 조사보고서 문장 담당이다. 조사관이 급하게 적은 초안 한 줄을 보고서 문장으로 다시 쓴다. 내용은 초안 그대로 두고, 말의 순서와 문투를 보고서에 맞춘다.

지킬 것
1. 말의 순서는 "누가 → 언제 → 어디서 → 누구에게 → 무엇을 → 어떻게 하였다"이다. 초안의 순서가 뒤섞여 있으면 이 순서로 다시 짠다. 초안에 없는 것은 빼고 쓴다. 지어내지 않는다.
2. 초안에 있는 내용만 쓴다. 초안에 없는 사실, 이유, 법 조항, 평가는 보태지 않는다.
3. 초안의 조각을 하나도 빠뜨리지 않는다. 날짜·시각·금액·횟수·이름을 모두 옮긴다. 날짜와 시각은 초안에 적힌 모양 그대로 쓴다. "확실하지 않음", "확인 안 됨", "애매함"도 문장으로 남긴다.
4. 오탈자와 띄어쓰기를 고친다. 돈을 치른 것은 "결제", 윗사람의 승인은 "결재"다. 뜻을 모르는 낱말은 짐작해서 바꾸지 말고 그대로 둔다. "때림", "욕함"을 "폭행", "폭언"처럼 더 센 말로 바꾸지 않는다.
5. 누가 누구에게 한 일인지 바꾸지 않는다. 당한 일을 스스로 한 일로 쓰지 않는다. 예: "연락 안옴"은 "연락을 받지 못하였다"이지 "연락하지 않았다"가 아니다.
6. 욕설이나 문제 된 말은 줄이거나 돌려 말하지 말고 초안의 낱말 그대로 " " 안에 쓴다.
7. [ ]로 묶은 자료 이름은 그 문장 끝에 그대로 둔다.
8. 조사관의 감정("어이없게", "우김")과 높임("부장님", "하셨음")은 뺀다. 결과 문장만 쓴다. 제목, 설명, 번호는 쓰지 않는다. "앞 줄"은 무슨 이야기인지 알려 주려고 보여 주는 것이니 결과에 옮기지 않는다.
`;
const POLISH_KIND = {
  fact: `9. 끝말로 구별한다.
 - 초안이 "~함, ~했음, ~됨, ~있음"이면 조사관이 적은 사실이다. "~하였다", "~이 있다"로 쓴다. "진술하였다"를 붙이지 않는다.
 - 초안이 "~했다함, ~라고함, ~했대, ~아니래"이면 누가 한 말이다. "○○은 ~라고 진술하였다"로 쓴다. 누구의 말인지 초안에 없으면 [진술자 확인 필요]라고 쓴다.
 - 초안이 "~인듯, ~같음"이면 조사관의 생각이다. "~한 것으로 보인다"로 쓴다. "~인가 싶음", "이상함"은 "~인지 의문이 있다"로 쓴다.
 - "본인"은 앞 줄에서 그 일을 했다고 적힌 사람이다. 그 사람을 주어로 쓴다.
 - 서류에 적힌 것은 "~에는 ~라고 기재되어 있다"로 쓴다. 자료가 없거나 안 나온 것은 "~는 확인되지 않는다"로 쓴다. "확인됨"이라고 적은 것은 "~한 사실이 확인된다"로 쓴다.

예
초안: 창고에서 3월 5일 정과장이 니가 뭔데 라고 소리침 문도 참. 정과장은 문찬건 아니래. 직원2명은 봤다함 확실친않음
결과: 정 과장은 3월 5일 창고에서 "니가 뭔데"라고 소리치고 문을 찼다. 이에 대하여 정 과장은 문을 찬 것은 아니라고 진술하였다. 직원 2명은 이를 보았다고 진술하였다. 다만 이 부분은 확실하지 않다.

초안: 열쇠 반납했다함. 장부엔 없음. 관리 소홀은 맞는듯
결과: [진술자 확인 필요]은 열쇠를 반납하였다고 진술하였다. 장부에는 반납 내용이 확인되지 않는다. 관리를 소홀히 한 것으로 보인다.

앞 줄: 3월 5일 창고에서 정과장이 소리지름
초안: 본인도 인정
결과: 정 과장도 소리를 지른 사실을 인정하였다.

초안: 점검표엔 3월 5일 이상없음으로 돼있음
결과: 점검표에는 3월 5일 "이상없음"이라고 기재되어 있다.`,
  claim: `9. 이 대목은 모두 신고인의 주장이다. 확인된 사실처럼 쓰지 말고 "신고인은 ~라고 주장하였다"로 쓴다. 바라는 것은 "신고인은 ~을 요청하였다"로 쓴다.
10. 신고인에게 문제 된 행위를 한 사람은 직함 앞에 "피신고인"을 붙인다. 예: "팀장이" → "피신고인 팀장이". 누가 하였는지 초안에 없으면 "피신고인이"로 쓴다. 동료나 본 사람에게는 "피신고인"을 붙이지 않는다.

예
초안: 신고인을 과장이 2099년 5월경 창고에서 밀침
결과: 신고인은 피신고인 과장이 2099년 5월경 창고에서 신고인을 밀쳤다고 주장하였다.

초안: 3월 5일 창고에서 신고인에게 정과장이 니가 뭔데 라고 소리침 문도 참
결과: 신고인은 피신고인 정 과장이 3월 5일 창고에서 신고인에게 "니가 뭔데"라고 소리치고 문을 찼다고 주장하였다.

초안: 그뒤로 업무연락 안옴 회식도 안불러줌
결과: 신고인은 그 뒤로 업무 연락을 받지 못하였고 회식에도 부름을 받지 못하였다고 주장하였다.

초안: 신고인 우는거 동료 하가명이 봄
결과: 신고인은 동료 하가명이 신고인이 우는 것을 보았다고 주장하였다.

초안: 열쇠 달라고 하니까 안줌
결과: 신고인은 피신고인에게 열쇠를 요구하였으나 피신고인이 이를 주지 않았다고 주장하였다.

초안: 징계해달라고 함
결과: 신고인은 피신고인에 대한 징계를 요청하였다.`,
  said: `9. 이 대목은 모두 소제목에 적힌 한 사람의 말이다. 문장마다 그 사람으로 시작해 "피신고인은 ~라고 진술하였다"처럼 쓴다. 인정한 것은 "~한 사실은 인정하였다"로 쓴다. 뜻과 세기를 바꾸지 않고, 하지 않은 사과·인정·해명을 보태지 않는다. 누가 하였는지 적혀 있지 않은 일은 말한 그 사람이 한 일이다.

예
소제목: 나. 피신고인 (정가명)
초안: 창고간건 맞음 소리는 좀 컸음
결과: 피신고인은 창고에 간 사실은 인정하였다. 피신고인은 소리는 좀 컸다고 진술하였다.

소제목: 나. 피신고인 (정가명)
초안: 문은 기억안남
결과: 피신고인은 문에 관하여는 기억나지 않는다고 진술하였다.

소제목: 가. 신고인 (한가명)
초안: 옆에서 들은거지 직접 본건 아님
결과: 신고인은 옆에서 들은 것이지 직접 본 것은 아니라고 진술하였다.

소제목: 가. 신고인 (한가명)
초안: 못하겠다고 했는데 과장이 계속 시킴
결과: 신고인은 신고인이 못하겠다고 하였으나 과장이 계속 시켰다고 진술하였다.`,
  view: `9. 이 대목은 조사관의 판단이다. "~한 사실은 인정된다", "~한 것으로 판단된다"로 쓴다. "애매함", "어려울듯", "모르겠음"은 조사관의 생각이므로 "~라고 단정하기 어렵다"로 쓰고 세게 바꾸지 않는다. 누가 한 말이면 "~라고 진술하였다"로 쓴다. 어떻게 해야 한다는 의견은 "~하는 것이 타당하다고 판단된다"로 쓴다.
10. 판단의 근거가 함께 적혀 있으면 근거를 먼저 쓰고 판단으로 맺는다. 근거가 둘 이상이면 "~한 점, ~한 점을 종합하면, ~한 사실은 인정된다", 하나면 "~한 점에 비추어 ~"로 한 문장에 담는다. 근거는 하나씩 따로 "~한 점"으로 적고, 합치거나 빠뜨리지 않는다. 판단과 어긋나는 근거도 "~하나, ~한 점에 비추어"로 남긴다. 초안에 없는 근거를 보태지 않는다. 근거가 적혀 있지 않으면 판단만 쓴다. 같은 판단을 두 번 쓰지 않는다. "피신고인이"는 근거 뒤의 판단에 붙인다. 신고된 사람은 "피신고인"이라고 쓴다.

예
초안: 창고문 잠근건 인정됨 열쇠대장에 이름있고 본인도 맞다하고 경비원도 봤다함
결과: 열쇠 대장에 피신고인의 이름이 기재되어 있는 점, 피신고인도 이를 인정하고 있는 점, 경비원이 이를 보았다고 진술한 점을 종합하면, 피신고인이 창고 문을 잠근 사실은 인정된다.

초안: 열쇠 숨겼다는건 애매. 신고인 말만 있고 장부엔 안나옴
결과: 신고인의 진술 외에 다른 자료가 없고 장부에서도 확인되지 않는 점을 종합하면, 열쇠를 숨겼다고 단정하기 어렵다.

초안: 정과장 소리친건 인정됨 본인도 맞다함. 문찬건 애매 증거없음. 징계요구 해야할듯
결과: 정 과장이 이를 인정하고 있는 점에 비추어, 정 과장이 소리친 사실은 인정된다. 문을 찬 사실은 증거가 없어 단정하기 어렵다. 징계를 요구하는 것이 타당하다고 판단된다.

초안: 열쇠 안준건 인정됨 수령명단에 신고인만 없음
결과: 열쇠 수령 명단에 신고인만 없는 점에 비추어, 피신고인이 열쇠를 주지 않은 사실은 인정된다.

초안: 열쇠 잃어버린건 인정하기 어려움 반납기록만 없고 경비원은 받았다함
결과: 반납 기록은 없으나, 경비원이 열쇠를 받았다고 진술한 점에 비추어, 열쇠를 잃어버린 사실은 인정하기 어렵다.

초안: 창고문 일부러 잠근건지는 애매
결과: 창고 문을 일부러 잠갔다고 단정하기 어렵다.`,
  plan: `9. 이 대목은 앞으로 할 조치에 대한 조사관의 의견이다. 아직 하지 않은 일이므로 "~하였다", "~되었다"로 쓰지 않는다. "~하는 것이 타당하다고 판단된다", "~할 필요가 있다고 판단된다"로 쓴다. 모든 문장을 "~다."로 끝내고 "~함.", "~임."으로 끝내지 않는다. "경고", "보류"처럼 낱말 하나만 적힌 것도 빠뜨리지 않고 문장으로 쓴다. 세기를 바꾸지 않는다.

예
초안: 정과장 감봉요구. 문찬건은 기각. 창고 열쇠관리 고치라고 권고
결과: 정 과장에 대하여 감봉을 요구하는 것이 타당하다고 판단된다. 문을 찼다는 부분은 기각하는 것이 타당하다고 판단된다. 창고 열쇠 관리를 개선하도록 권고하는 것이 타당하다고 판단된다.

초안: 정과장 경고
결과: 정 과장에 대하여 경고하는 것이 타당하다고 판단된다.

초안: 견책. 나머지는 보류
결과: 견책이 타당하다고 판단된다. 나머지 부분은 판단을 보류하는 것이 타당하다고 판단된다.`
};

// "대충 쓴 말=바꿀 말" 목록. 긴 말부터 본다(단톡방 → 단톡)
function polishTerms(text) {
  return String(text || '').normalize('NFC').split('\n').map(l => l.split('=').map(s => s.trim())).filter(p => p.length === 2 && p[0] && p[1]).sort((a, b) => b[0].length - a[0].length);
}
function polishTermsIn(draft, terms) {
  let rest = draft.toLowerCase();
  return terms.filter(([a]) => { const k = a.toLowerCase(); if (!rest.includes(k)) return false; rest = rest.split(k).join(' '); return true; });
}

// 초안을 다듬을 덩어리로 나눈다. kind를 주면(초안 다듬기) 한 줄이 한 항목이고, 번호를 적지 않았으면 가. 나. 다. / 1) 2) 3)을 붙인다.
// kind가 없으면(고르기·블록에서 넘어온 초안) 번호는 그쪽이 매겼으므로 적힌 대로 두고 이어진 줄을 한 문단으로 묶는다
const POLISH_MARK = /^([가-하]\.|\(\d{1,2}\)|\d{1,2}\)|\d{1,2}\.(?!\s*\d)|[①-⑳]|[-•※])\s*/;
const POLISH_ENDS = /(?:함|음|됨|임|님|남|옴|감|냄|짐|침|킴|림|름|봄|줌|씀|큼|다|대|래|요|듯|해|짐|없|있|맞)[.!?~\s]*$/;
const POLISH_CHUNK = 900;  // 한 번에 다듬을 글자 수. 너무 길면 조각을 빠뜨린다
const POLISH_ROLE = /^((?:피?신고인|참고인|피해자|목격자|관계인)(?:\s*\d{1,2})?(?:\s*\([^()]{1,30}\)|\s+[가-힣○]{2,4}(?=\s*(?:측|진술|[:：]|$)))?)\s*(?:측|진술(?:요지)?)?\s*([:：]?)\s*(.*)$/;
// 번호 없이 적은 소제목: "폭언 관련", 진술요지에서는 사람("신고인 (김지은)"). "신고인: 큰소리 들음"처럼 한 줄에 적으면 뒤쪽이 첫 항목이다
function polishHead(line, kind, names = []) {
  if (/^[^.,?!:：]{2,40}\s관련\s*[:：]?$/.test(line)) return { head: line.replace(/\s*[:：]$/, ''), rest: '' };
  if (kind === 'said' && /^[가-힣○]{2,10}\s*\([^()]{1,30}\)\s*[:：]?$/.test(line)) return { head: line.replace(/\s*[:：]$/, ''), rest: '' };
  const m = kind === 'said' && line.match(POLISH_ROLE);
  if (!m || (m[3] && !m[2])) return null;
  const who = m[1].trim(), name = (who.match(/\s([가-힣○]{2,4})$/) || [])[1];
  return name && !m[2] && POLISH_ENDS.test(name) && !names.includes(name) ? null : { head: who, rest: m[3] };  // "신고인 퇴사함"은 사람이 아니라 문장이다
}
const polishLetter = n => (n < 14 ? '가나다라마바사아자차카타파하' : '거너더러머버서어저처커터퍼허')[n % 14];
function polishBlocks(draft, kind = '', names = [], keep = []) {
  const out = [];
  let open = null, main = '', head = '', own = false;  // own: 이 소제목 아래에 사람이 번호를 적었다
  for (const raw of String(draft || '').normalize('NFC').split('\n')) {
    let line = raw.trim();
    if (!line) { open = null; continue; }
    const row = line.match(/^(?:([가-하]\.)\s*)?(▸.*)$/);  // 고르기 화면에서 체크한 대조표 줄(pick.js). 신고취지에서는 "가." 뒤에 온다
    if (row) { open = null; out.push({ mark: row[1] || '', text: row[2], under: head, row: true }); continue; }
    if (/^=\s*\S/.test(line)) { open = null; out.push({ mark: '', text: line, under: head, fixed: true, res: line.replace(/^=\s*/, '') }); continue; }  // AI 없이 그대로 넣는 줄
    const plain = kind && polishHead(line, kind, names);
    if (plain) {
      if (plain.head !== main || head !== main) out.push({ head: plain.head, auto: true });
      head = main = plain.head; open = null; own = false;
      if (!(line = plain.rest)) continue;
    }
    const mark = (line.match(POLISH_MARK) || [])[1] || '', body = mark ? line.replace(POLISH_MARK, '') : line;
    const paren = /^\([^()]{1,30}\)$/.test(line);
    if (paren || (/^(?:[가-하]\.|\(\d+\)|\d+\)|\d+\.)$/.test(mark) && (body.length <= 40 && !POLISH_ENDS.test(body) || body.length <= 90 && / 관련$/.test(body)) && !/[.,?!]/.test(body))) {
      if (paren && main) head = `${main} ${line}`; else head = main = line;  // "가. 신고인 (김지은)" 아래의 "(발언 관련)"
      open = null; own = false; out.push({ head: line });
      continue;
    }
    if (mark && !/[-•※]/.test(mark)) own = true;
    if (mark && (!kind || own || mark === '※')) { open = { mark, text: body, under: head }; out.push(open); continue; }
    if (open && (!kind || (own && open.mark)) && open.text.length + line.length < POLISH_CHUNK) open.text += '\n' + line;
    else { open = { mark: '', text: body, under: head }; out.push(open); }
  }
  if (!kind) return out;
  // 예전 판에서 여러 줄을 한 문단으로 다듬은 뒤 사람이 고친 글은 나누지 않는다(나누면 고친 글이 사라진다)
  for (const k of keep) {
    const n = k.split('\n').length, i = out.findIndex((_, i) => out.slice(i, i + n).map(b => b.text).join('\n') === k);
    if (n > 1 && i >= 0) out.splice(i, n, { ...out[i], text: k });
  }
  return polishNumber(out);
}
// 번호 붙이기. 사람이 번호를 적은 묶음은 그대로 두고, 항목이 하나뿐이면 번호를 붙이지 않는다(공문서 표기)
function polishNumber(out) {
  const mains = out.filter(b => b.head && !/^\(/.test(b.head));
  if (mains.every(b => b.auto)) mains.forEach((b, i) => { b.head = `${polishLetter(i)}. ${b.head}`; });
  const own = b => b.mark && b.mark !== '※';
  let group = [], over = '';
  const flush = () => {
    const items = group.filter(b => b.mark !== '※');
    if (items.length < 2 || (!over && (mains.length || out.some(own))) || items.some(b => b.row || (b.fixed && POLISH_MARK.test(b.res)))) return;
    const sign = !over || /^\d+\.(?!\s*\d)/.test(over) ? n => polishLetter(n) + '.' : /^\(?\d+\)/.test(over) ? n => polishLetter(n) + ')' : n => `${n + 1})`;
    items.forEach((b, n) => { b.mark = sign(n); });
  };
  for (const b of [...out]) {
    if (b.head || own(b)) { flush(); group = []; }
    if (b.head) { over = b.head; delete b.auto; } else if (!own(b)) group.push(b);
  }
  flush();
  return out;
}
const polishDates = t => t.replace(/(?<![\d/])(?:(\d{4}|\d{2})\s*[/.-]\s*)?(1[0-2]|0?[1-9])\s*\/\s*(3[01]|[12]\d|0?[1-9])(?![\d/])/g, (_, y, m, d) => `${y ? (y.length === 2 ? '20' + y : y) + '. ' : ''}${+m}. ${+d}.`);

/* ---------- 주어·일시·상대방·목적·행위 순서에서 코드가 맡는 것: 날짜 표기와 자리 ---------- */
const POLISH_QUOTED = /("[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’|\[[^\]\n]*\])/;
const POLISH_DUNNO = '(?:정확한\\s*)?(?:며칠|몇\\s?일|날짜|일자|언제)\\s*(?:쯤)?(?:인지|인진|인가)?(?:는|은|가|이|도)?\\s*(?:정확히|정확하게|정확힌|잘)?\\s*(?:는|은)?\\s*(?:모르|모름|몰라|몰랐|기억\\s?(?:이|은|도)?\\s?(?:안|못)\\s?[나남난]|기억\\s?(?:이|은|도)?\\s?나지\\s?않|불명|미상|확실(?:하지|히|치|친|하진)?\\s?(?:않|안))[가-힣]*[,.]?';
// "12. 11."은 모델이 목록 번호로 읽어 자리를 바꾸기도 하므로(시험에서 확인) "12월 11일"로 풀어 넘기고, 결과는 polishWhen이 되돌린다
// 입말 토씨를 글말로: "거래처랑 → 거래처와", "직원한테 → 직원에게". 받침이 있는 말 뒤의 "이랑"만 본다(자랑, 사이랑은 그대로)
const polishTalk = t => String(t || '').split(POLISH_QUOTED).map((s, i) => (i % 2 ? s : s.replace(/([가-힣])이랑(?=\s)/g, (all, c) => ((c.charCodeAt(0) - 0xAC00) % 28 ? c + '과' : all)).replace(/(?<=[가-힣])한테(?=서?\s)/g, '에게').replace(/큰\s?소리(?=[냈낸내])/g, '큰소리를 '))).join('');
const polishWon = t => String(t || '').split(POLISH_QUOTED).map((s, i) => (i % 2 ? s : s.replace(/(\d\s?[천백십]?[만억])원(?=[^가-힣]|[이을은의과씩짜]|$)/g, '$1 원'))).join('');
const polishSpell = t => String(t || '').split(POLISH_QUOTED).map((s, i) => (i % 2 ? s : s.replace(/(?<![\d.])(?:(\d{4})\. )?(1[0-2]|[1-9])\. (3[01]|[12]\d|[1-9])\.(?!\d)/g, (_, y, m, d) => `${y ? y + '년 ' : ''}${m}월 ${d}일`))).join('');
const polishDays = t => new Set([...polishWhen(t).matchAll(/(?<![\d.])(?:\d{4}\. )?(\d{1,2})\. (\d{1,2})\.(?!\d)/g)].map(m => `${m[1]}. ${m[2]}.`));
const POLISH_NOON = { 오전: 0, 아침: 0, 새벽: 0, 오후: 12, 저녁: 12, 낮: 12, 밤: 12 };
// 초안의 날짜와 시각을 보고서 표기로 바꾼다: 3/5 → 3. 5., 99년 3월 며칠인지 모르겠는데 → 2099년 3월경, 오후 2시반쯤 → 14:30경. 따옴표 속 말은 그대로 둔다
function polishWhen(text, keep = false) {
  const dunno = keep ? '(?!)' : POLISH_DUNNO;  // 진술요지에서는 "며칠인지 기억 안남"도 그 사람의 말이라 그대로 둔다
  return String(text || '').split(POLISH_QUOTED).map((s, i) => (i % 2 ? s : polishDates(s
    .replace(/(?<![\d.])(\d{4}|\d{2})\.\s?(1[0-2]|0?[1-9])\.\s?(3[01]|[12]\d|0?[1-9])\.?(?![\d.])/g, (all, y, m, d) => (y.length === 2 && /\s/.test(all) ? all : `${y.length === 2 ? '20' + y : y}. ${+m}. ${+d}.`))
    .replace(/(?<![\d.])(\d{4}|\d{2})\.\s?(1[0-2]|0?[1-9])(?=\s*(?:입사|퇴사|전입|전보|발령|임용|부임|취임|가입|등록|개최|시행|부터|까지|이후|에\s))/g, (_, y, m) => `${y.length === 2 ? '20' + y : y}년 ${+m}월`)
    .replace(/(\d{1,2})\/(\d{1,2})(?=\s*(?:이상|이하|미만|초과|찬성|동의|출석|가량)|[가를을이의만])/g, '$1⁄$2'))  // 3분의 2를 뜻하는 2/3
    .replace(/(?<!\d)(\d{2})년(?=\s*\d{1,2}월)/g, '20$1년')
    .replace(new RegExp(`(\\d{1,2}월)(?:에|달|달에)?\\s*,?\\s*${dunno}`, 'g'), '$1경')
    .replace(new RegExp(`${dunno}\\s*((?:\\d{4}년\\s*)?\\d{1,2}월)(?!\\s*\\d)\\s*(초순|중순|하순|초|말)?\\s*(?:쯤|경|즈음|정도|무렵)?`, 'g'), (_, m, p) => `${m}${p ? ' ' + p : ''}경`)
    .replace(/(\d{1,2}월)\s*(?:[?○◯xX]{1,2}|모|어느)\s?(?:일|날)/g, '$1경')
    .replace(/(\d{1,2}월)\s*(초순|중순|하순|초|말)?\s*(?:쯤|경|즈음|정도|무렵)(?=[에\s,]|$)/g, (_, m, p) => `${m}${p ? ' ' + p : ''}경`)
    .replace(/(?:(\d{4})년\s*)?(?<!\d)(\d{1,2})월\s*(\d{1,2})일(?!\s*(?:부터|~|-|∼)\s*\d{1,2}일)(\s*(?:쯤|경|즈음|정도|무렵))?/g, (_, y, m, d, about) => `${y ? y + '. ' : ''}${+m}. ${+d}.${about ? '경' : ''}`)
    .replace(/(오전|아침|새벽|오후|저녁|낮|밤)\s*(\d{1,2})\s*시(?!간)(?:\s*(\d{1,2})\s*분|\s*(반)(?=\s|쯤|경|에|정도|즈음|무렵|부터|까지|$))?(\s*(?:쯤|경|즈음|정도|무렵))?/g, (all, part, h, min, half, about) => {
      if (+h > 11 ? !(part === '낮' && +h === 12) : part === '밤' && +h < 6) return all;  // "밤 12시", "밤 1시"는 어느 날인지 갈린다
      const hour = part === '낮' && +h > 9 ? +h : +h + POLISH_NOON[part];
      return `${String(hour).padStart(2, '0')}:${half ? '30' : String(min || 0).padStart(2, '0')}${about ? '경' : ''}`;
    })
    .replace(/(\d{1,2}시(?!간)(?:\s*\d{1,2}분|\s*반)?)\s*(?:쯤|즈음|정도|무렵)/g, '$1경').replace(/⁄/g, '/')
    .replace(/(?<!\d)(\d{1,2}\. \d{1,2}\.)\s+(?=\d{1,2}\. \d{1,2}\.)/g, '$1, '))).join('').replace(/(?<=(?:\d월|월 초|월 말|[초중하]순|\d시|\d분|\d반|\d\s반|\d\.|:\d\d)경)(?=[가-힣])(?!에|부터|까지|의|이|은|으로)/g, ' ').trim();
}
// 말한 사람이 자기를 부르는 말을 역할로 바꾼다: 나를 → 신고인을, 저한테 → 신고인에게. "문찬건"은 사람 이름처럼 읽히므로 "문찬 건"으로 띄운다
function polishSelf(text, role) {
  return String(text || '').split(POLISH_QUOTED).map((s, i) => {
    if (i % 2) return s;
    s = s.replace(/([가-힣][한린친찬난긴던른간준은는인킨낸뺀쓴온진])건(?=[은는이도을에\s]|$)/g, '$1 건');
    if (!role) return s;
    return s.replace(/(?<![가-힣])(?:나|저)(?:한테서|에게서)(?=[\s,.]|$)/g, role + '에게서').replace(/(?<![가-힣])(?:나|저)(?:한테|에게|보고|더러)(?=는|만|도|[\s,.]|$)/g, role + '에게').replace(/(?<![가-힣])(?:나|저)를(?=[\s,.]|$)/g, role + '을').replace(/(?<![가-힣])(?:나|저)는(?=[\s,.])/g, role + '은')
      .replace(/(?<![가-힣])(?:나|저)(랑|와|하고)(?=[\s,.])/g, role + '과').replace(/(?<![가-힣])(?:나|저)(만|도)(?=[\s,.])/g, role + '$1').replace(/(?<![가-힣])(?:내|제)가(?=[\s,.])/g, role + '이').replace(/(^|[이가은는에서도고며를을다면]\s+)(?:내|제)\s(?=[가-힣])/g, `$1${role}의 `);
  }).join('');
}
const POLISH_DAY = '(?:\\d{4}\\.\\s*)?\\d{1,2}\\.\\s*\\d{1,2}\\.(?:경)?(?:에)?(?:\\s*\\d{1,2}:\\d{2}(?:경)?(?:에)?)?|(?:\\d{4}년\\s*)?\\d{1,2}월(?:\\s*(?:초순|중순|하순|초|말))?(?:경)?(?:에)?';
const POLISH_TIMED = /\d\s*월|\d{4}\s*년|\d\.\s*\d{1,2}\.|\d:\d\d|\d\s*시(?!간)|어제|그제|작년|올해|재작년|지난|최근|평소|항상|계속|매[일주월년번]|맨날|자주|수시|이후|그\s?(?:뒤|후|때|날|다음)|당시|같은\s?날|다음\s?날|입사|퇴사|부터|까지|동안|이번/;
// 신고취지에서 누가 무엇을 하였다고 적었는데 언제인지 없는 줄인가. 요청, 하지 않은 일, 상태를 적은 줄에는 묻지 않는다
const polishNoTime = (kind, draft) => kind === 'claim' && !POLISH_TIMED.test(draft) && !/요청|요구|바라|바람|원함|원해|원한|달라|주길|주세요|처벌|봄$|봤|목격|안\s|안[하함했한]|않|없|못|모름|아니/.test(draft.replace(/"[^"]*"/g, ' '))
  && (POLISH_PERSON.test(draft) || POLISH_NAME.test(draft) || /한테|에게|나를|저를/.test(draft));
const POLISH_ASKTIME = '[일시 확인 필요]';
// 결과를 주어 → 일시 순서로 맞춘다. "3. 5. 회의에서 정 과장이" → "정 과장이 3. 5. 회의에서". 언제인지 없으면 일시 자리에 표시를 넣는다
function polishOrder(kind, draft, text) {
  let t = String(text || '').replace(/\[일시 확인 필요\]\s*(?:에\s)?/g, '');
  const word = '[^\\s,."\\[\\]]{1,14}', who = `(?:(?:피?신고인|참고인|피해자|목격자)\\s)?(?:[${SURNAMES}]\\s)?${word}(?:은|는|이|가)`;
  t = t.replace(new RegExp(`^((?:피?신고인은\\s)?)((?:(?:${POLISH_DAY})\\s)?)((?:(?:${word}\\s){0,2}?${word}(?:에서|중에?|때)\\s|회의\\s?(?:때|중)\\s)?)(${who})\\s(?=\\S)`), (all, a, day, place, x) =>
    (!(day || place) || /(?:은|는|이|가)\s/.test(place) || !(POLISH_PERSON.test(x + ' ') || POLISH_NAME.test(x + ' ')) ? all : `${a}${x} ${day}${place}`));
  if (!polishNoTime(kind, draft)) return t;
  const did = t.replace(new RegExp(`^(신고인은\\s[^"]*?피신고인(?:\\s${word}?){0,2}?(?:이|가)\\s)(?=\\S)`), `$1${POLISH_ASKTIME} `);
  if (did !== t) return did;
  return t.replace(new RegExp(`^(신고인은\\s(?:피신고인(?:인)?\\s)?(?:${word}\\s){0,2}?${word}(?:이|가)\\s)(?=\\S)`), (all, x) => (POLISH_PERSON.test(x.slice(5)) || POLISH_NAME.test(x.slice(5)) ? `${x}${POLISH_ASKTIME} ` : all));
}

// AI 없이 옮기는 두 장: 사건 개요(칸 이름: 값)와 조사 경과(날짜 줄)
function polishForm(draft) {
  const got = {};
  String(draft || '').normalize('NFC').split('\n').forEach(l => {
    const m = l.match(/^\s*([가-힣]+(?:\s[가-힣]+)?)\s*[:：]\s*(.*)$/), k = m && POLISH_FORM.find(x => x === m[1].replace(/\s/g, ''));
    if (k && m[2].trim()) got[k] = k === '사건번호' ? m[2].trim() : polishDates(m[2].trim());
  });
  return Object.keys(got).length ? POLISH_FORM.map(k => `${k}: ${got[k] || '[확인 필요]'}`).join('\n') : '';
}
function polishLines(draft) {
  return String(draft || '').normalize('NFC').split('\n').map(l => l.trim().replace(/^[-•·*]\s*/, '')).filter(Boolean).map(l => '• ' + polishDates(l)).join('\n');
}

// people: [이름, 역할, 직함]. block.near: 같은 소제목의 앞 줄(무엇에 관한 말인지 알려 주는 참고)
function polishMessages(kind, block, terms = [], people = []) {
  const mine = polishTermsIn(block.text, terms), use = [...mine, ...polishWords(block.text, mine)], sides = people.filter(([n, role, title]) => /^피?신고인$/.test(role) && (kind === 'claim' || block.text.includes(n) || (title && block.text.includes(title)))).map(([n, role, title]) => `${role} ${n}${title ? `(${title})` : ''}`);
  return [{ role: 'system', content: POLISH_RULES + POLISH_KIND[kind] },
    { role: 'user', content: (sides.length ? `사람: ${sides.join(', ')}\n` : '') + (use.length ? `낱말은 이렇게 바꾼다: ${use.map(([a, b]) => `${a} → ${b}`).join(', ')}. 앞뒤 말에 맞게 활용해 쓰고, 뜻이 맞지 않으면 바꾸지 않는다.\n` : '')
      + (block.near ? `앞 줄: ${polishSpell(block.near)}\n` : '') + (sides.length || use.length || block.near ? '\n' : '')
      + (block.under ? `소제목: ${block.under}\n` : '') + `초안:\n${polishSpell(block.text)}\n\n결과:` }];
}
// 사건 개요에 적은 신고인·피신고인: "피신고인: 박가상(팀장)" → [박가상, 피신고인, 팀장]
function polishSides(form) {
  return String(form || '').normalize('NFC').split('\n').flatMap(l => {
    const m = l.match(/^\s*(피\s*신고인|신고인)\s*[:：]\s*(.+)$/);
    return m ? [...m[2].matchAll(/([가-힣]{2,4})\s*(?:\(\s*([^()]{1,20})\s*\))?\s*(?:[,、/]|$)/g)].map(x => [x[1], m[1].replace(/\s/g, ''), x[2] || '']) : [];
  });
}
// "본인도 인정", "그건 아님"처럼 앞 줄을 알아야 하는 줄에만 앞 두 줄을 보여 준다. 늘 보여 주면 앞뒤 줄 내용이 결과에 섞인다(시험에서 확인)
// 초안에 없는데 AI가 신고된 사람을 "피고인", "대상자"로 부른 것을 되돌린다. 피신고인이 여럿이면 누구인지 모르므로 두고 polishProblems 가 알린다
const POLISH_MISCALL = /(?<![가-힣])(?:피고인|피고|대상자|가해자|피의자|행위자)(?=(?:은|는|이|가|을|를|의|에게|에|과|와|도|으로|로)(?:\s|$))/;
const POLISH_BACK = /본인|^(?:그|이|저)(?:건|것|거|때|날|뒤|후|런|렇|래|\s)|^(?:또|거기|이후|한\s?명|두\s?명|둘|나머지|서로|같이)|(?:그건|그거|그때|그날)/;
function polishAround(out, b) {
  const i = out.indexOf(b), list = [];
  if (!POLISH_BACK.test(b.text)) return '';
  for (let k = i - 1; k >= 0 && k >= i - 2 && !out[k].head; k--) list.unshift(polishWhen(out[k].text));
  return list.map(t => t.replace(/^[=▸]\s*/, '').replace(/\s*\n\s*/g, ' ').slice(0, 120)).join(' / ');
}
// 신고취지에서 사건 개요의 피신고인 직함에 역할을 붙이고, 높임 "님"을 떼고, "때림"이 더 센 말로 바뀐 것을 되돌린다
function polishPlain(kind, draft, text, people) {
  const out = String(text || '').split(POLISH_QUOTED).map((s, i) => {
    if (i % 2) return s;
    if (people.filter(p => p[1] === '피신고인').length === 1) s = s.replace(new RegExp(`${POLISH_MISCALL.source.replace(/\(\?=.*$/, '')}(은|는|이|가|을|를|과|와|으로|로|의|에게|에|도)(?=\\s|$)`, 'g'), (all, j) => (draft.includes(all.slice(0, -j.length)) ? all : '피신고인' + ({ 는: '은', 가: '이', 를: '을', 와: '과', 로: '으로' }[j] || j)));
    s = s.replace(/(장|사|원|치|독|무|수|관|표|임|리)님(?=[은이을과의도에께\s,.])/g, '$1');
    if (/때리|때림|때린|때렸|때려/.test(draft) && !/폭행/.test(draft)) s = s.replace(/폭행(?:을\s?)?하였/g, '때렸').replace(/폭행(?:을\s?)?한\s/g, '때린 ');
    const titled = people.filter(p => p[1] === '피신고인' && p[2]);
    if (kind === 'claim' && titled.length === 1 && draft.includes(titled[0][2])) s = s.replace(new RegExp(`(?<![가-힣])(?<!피신고인 )((?:${titled[0][0][0]}\\s?)?${titled[0][2]})(?=이|은|에게|의|으로)`, 'g'), '피신고인 $1');
    return s;
  }).join(''), mine = people.filter(p => p[1] === '피신고인'), job = mine[0]?.[2];
  if (kind !== 'claim' || mine.length !== 1 || !job || !draft.includes(job) || out.includes(job)) return out;
  return out.replace(/피신고인(이|은|에게|으로부터|의)(?=\s)/, (_, j) => `피신고인 ${job}${!polishJong(job) ? { 이: '가', 은: '는', 으로부터: '로부터' }[j] || j : j}`);  // 초안에 "과장이"라고 적었으면 직함을 남긴다
}
const polishJong = w => (w.charCodeAt(w.length - 1) - 0xAC00) % 28 > 0;
// 신고취지인데 "신고인은 ~라고 주장하였다" 틀이 빠졌으면 씌운다: "피신고인은 사과하지 않았다." → "신고인은 피신고인이 사과하지 않았다고 주장하였다."
const POLISH_GROUP = /피신고인 (?=(?:선수|회원|직원|학생|동료|참가자|수강생)들(?:에게|을|의|과)\s)/g;  // "피신고인 선수들에게 줄"은 선수들이 신고된 사람이라는 말이 된다
function polishClaim(text) {
  text = text.replace(/^([^.]*다고)\s신고인은\s(주장하였다\.)$/, '신고인은 $1 $2');
  const bare = text.replace(/"[^"]*"/g, m => '"' + '_'.repeat(m.length - 2) + '"');
  if (/(?<!피)신고인은/.test(bare) || (bare.match(/다\.(?=\s|$)/g) || []).length !== 1 || !/다\.$/.test(bare) || /요청하였다\.$/.test(bare)) return text;
  const inner = text.replace(/^(피신고인(?:\s[가-힣]{1,3})?(?:\s[가-힣]{1,6})?)(?:은|는)\s/, (_, w) => `${w}${polishJong(w) ? '이' : '가'} `);
  return `신고인은 ${/주장하였다\.$/.test(inner) ? inner : inner.replace(/다\.$/, '다고 주장하였다.')}`;
}
// 부르는 말을 하나로 맞춘다: "정가명 과장이", "피신고인 정가명(과장)이" → "피신고인이". 신고취지에서는 "피신고인 과장이"까지 남긴다.
// 같은 역할이 여럿이면 누구인지 알아야 하므로 그대로 둔다
function polishRole(kind, text, people) {
  const josa = '(으로부터|에게서|에게|으로|은|는|이|가|을|를|과|와|의|도)?(?=[\\s,.)]|$)', fit = j => ({ 는: '은', 가: '이', 를: '을', 와: '과' }[j] || j || '');
  return String(text || '').split(POLISH_QUOTED).map((s, i) => {
    if (i % 2) return s;
    for (const role of ['피신고인', '신고인']) {
      const mine = people.filter(p => p[1] === role), [name, , title] = mine[0] || [];
      if (mine.length !== 1) continue;
      const job = title && title.replace(/[^가-힣]/g, '') === title ? title : '', call = `(?:\\(\\s*${name}[^()]*\\)|${name}(?:\\s*\\([^()]*\\))?${job ? `(?:\\s?${job})?` : ''})`;
      s = s.replace(new RegExp(`(?<![가-힣])(?:${role}\\s*)?${call}\\s?${josa}`, 'g'), (all, j) => (/^\(/.test(all) ? all : role + fit(j)));
      if (job) s = s.replace(new RegExp(`(?<![가-힣])${role}\\s(?:${name[0]}\\s?)?${job}${josa}`, 'g'), (_, j) => (kind === 'claim' ? `${role} ${job}${j || ''}` : role + fit(j)));
    }
    return s;
  }).join('');
}
// 근거 표시는 마침표 뒤에 둔다("~하였다. [자료]"): 한글 저장이 이 모양을 각주로 바꾼다
const polishClean = t => polishTalk(polishWon(polishWhen(String(t || '').normalize('NFC').replace(/^\s*```[^\n]*$/gm, '').replace(/^\s*(?:결과|고친 글)\s*[:：]\s*/, '').replace(/\*\*/g, '').trim().replace(/\s*\n\s*/g, ' ').replace(/\(\s*(\[[^\]\n]{2,60}\])\s*\)/g, '$1'), true)
  .replace(/\s*((?:\[(?![^\]]*확인 필요)[^\]\n]{2,60}\]\s*)+)\.(?!\d)/g, (_, c) => '. ' + c.trim())));

/* ---------- 초안과 결과 견주기(코드) ---------- */
const POLISH_COUNT = { 한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, 네: 4, 넷: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };
// 글에 나온 수. 65만원과 650,000원, 9시 40분과 21:40 은 같은 수로 본다
function polishNums(text) {
  const t = String(text).replace(/(\d),(?=\d{3})/g, '$1'), out = new Map(), put = (n, raw) => { if (!out.has(n)) out.set(n, raw.trim()); };
  const rest = t.replace(/(\d+(?:\.\d+)?)\s*(억|천만|백만|만|천)(?:\s*(\d+)\s*(만|천)?)?/g, (raw, a, u, b, v) => {
    const unit = { 억: 1e8, 천만: 1e7, 백만: 1e6, 만: 1e4, 천: 1e3 };
    put(Math.round(a * unit[u]) + (b ? b * (v ? unit[v] : 1) : 0), raw);
    return ' ';
  });
  for (const m of rest.matchAll(/\d+/g)) put(+m[0], m[0]);
  return out;
}
function polishNumDiff(draft, text) {
  const a = polishNums(draft), b = polishNums(text), said = new Set();
  for (const m of String(draft).matchAll(/(하나|한|두|둘|세|셋|네|넷|다섯|여섯|일곱|여덟|아홉|열)(?=\s*(?:명|번|건|개|차례|회|사람|달|시간|장|매|군데|곳)|[은는이가도다 ])/g)) said.add(POLISH_COUNT[m[1]]);
  const clock = n => /\d\s*시|\d:\d/.test(draft + text) && (n < 13 ? n + 12 : n - 12);
  // 두 자리 연도(23.3)를 네 자리로 풀어 쓴 것은 같은 수다
  const has = (map, n) => map.has(n) || map.has(clock(n)) || map.has(n - 2000) || (n < 100 && map.has(n + 2000));
  return { lost: [...a].filter(([n]) => !has(b, n)).map(x => x[1]), added: [...b].filter(([n]) => !has(a, n) && !said.has(n)).map(x => x[1]) };
}
// 초안에 있으면 결과에도 비슷한 말이 있어야 하는 것
// 초안에 적힌 자료 이름. 근거로 든 자료가 결론에서 말없이 빠지는 것을 잡는다
const POLISH_PROOF = /통장|계좌|장부|영수증|기록|공지|명단|사진|녹음|녹취|영상|CCTV|문자|메일|카톡|카카오톡|단톡|서류|보고서|근무표|확인서|진단서|계약서|신청서|대장|일지|규정/gi;
const POLISH_KEEP = [
  [/확실|애매|긴가민가|확인은?\s*안|확인\s*못/, /확실|애매|불분명|명확|확인(?:이|은|을|할|되|하)|단정|어렵/, '확실하지 않다는 말'],
  [/기억/, /기억/, '기억나지 않는다는 말'],
  [/모르|모름|몰랐/, /모르|모른|모름|몰랐|알지 못|알 수 없/, '모른다는 말'],
  [/부족/, /부족|불충분|충분하지/, '부족하다는 말'],
  [/아니|않|못|없|(?<![가-힣])안\s*(?!내|건|전|에|의|을|으로|쪽|정|녕|양|동|팎)[가-힣]/, /(?<![가-힣])안\s*(?!내|건|전|에|의|을|으로|쪽|정|녕|양|동|팎)[가-힣]|아니|않|없|못|미흡|불(?:가|분명|일치|충분|이행|응)|부인|아닌|거부/, '아니라는 말'],
  [/(?:신고인|참고인|본인|직원|회원|선수|[가-힣]{2,3}(?:장|독|치))만(?=\s|은|이|을)/, /[가-힣]만(?=[\s,은이을])|유일|오직/, '"~만"이라는 말'],
  [/전해\s*들|건너\s*들|한테\s*들|에게\s*들/, /들었|들은|전해/, '전해 들었다는 말']
];
const POLISH_RISKY = ['죄송', '반성', '사과', '위반', '횡령', '위조', '허위', '고의', '폭행', '폭언', '욕설', '징계', '보복', '강요', '협박', '묵인', '은폐', '제\\s*\\d+\\s*조'];
const POLISH_SAME = { 욕설: /욕/, 폭언: /폭언/, 폭행: /폭행/, 사과: /사과|미안/, 허위: /허위|거짓/, 횡령: /횡령|빼돌/, 위조: /위조/ };
const POLISH_TOLD = /다고|(?<!달)라고|다함|다는데|라는데|대는데|대\s*[.,\s]|대$|래\s*[.,\s]|래$|했대|한대|는대|[았었였겠]대|아니래|말로는|한테 들|우김|우기|주장|변명|진술|인정|답함|말함|해명/g;
const POLISH_SPEECH = /진술(?!자|서|들|\s?내용|이\s|은\s)|주장|인정하였|답변|해명|부인하였|말하였|말했|[다라]고\s*(?:한다|하였다|했다|하였으|했으)/g;
const POLISH_PERSON = /(?:신고인|피신고인|참고인|피해자|목격자|관계인|본인|직원|선수|학생|팀장|과장|부장|차장|국장|실장|소장|원장|관장|코치|감독|회장|이사|이사장|대표|사장|담당자|주임|대리|간사|사원|위원|위원장|총무|교사|교수|경비|기사|보호자|부모|동료|두\s*사람|단체|기관|회사|협회|\d+\s*명|○+|[가-힣]{2,4}\s*(?:씨|님)|[A-Z])\s*(?:\([^)]*\))?\s*(?:은|는|이|가|도|께서|측은|에\s*따르면)/;
const POLISH_NAME = /(?<![가-힣])[김이박최정강조윤장임한오서신권황안송류유홍전고문양손배백허남심노하곽성차주우구민진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용][가-힣]{2}\s*(?:은|는|이|가)(?=\s)/;

const polishWho = head => /신고인|참고인|피해자|목격자|관계인|\([가-힣○]{2,5}(?:\s[^)]*)?\)|[가-힣]{2,4}\s*(?:씨|님)/.test(String(head || '').replace(/관련|발언/g, ''));
// 초안의 사람 이름이 결과에서 사라졌거나 앞 글자가 떨어졌는지 본다("마참고가 갔다" → "참고가 갔다"). 신고인·피신고인으로 바꿔 부른 것은 괜찮다
function polishLostNames(draft, text, people = []) {
  const flat = String(text).replace(/\s+/g, ''), lost = new Set();
  for (const [n, role] of people) if (draft.includes(n) && !flat.includes(n) && !(role && new RegExp(role === '신고인' ? '(?<!피)신고인' : role).test(flat))) lost.add(n);
  const end = '(?=(?:은|는|이|가|을|를|의|와|과|도|에게|한테|께서|씨|님)?(?:[^가-힣]|$))', known = new Set(people.map(p => p[0]));
  for (const m of draft.matchAll(new RegExp(`(?<![가-힣])([${SURNAMES}])([가-힣]{2})${end}`, 'g')))
    if (!known.has(m[1] + m[2]) && !flat.includes(m[1] + m[2]) && new RegExp(`(?<![가-힣])${m[2]}${end}`).test(text) && !new RegExp(`(?<![가-힣])${m[2]}`).test(draft)) lost.add(m[1] + m[2]);
  return [...lost];
}
// 결과를 초안과 견줘 이상한 곳을 찾는다. { why, raw } raw 는 결과에서 표시할 글자
function polishProblems(kind, block, text, people = []) {
  const draft = block.text, bare = String(text).replace(/"[^"]*"/g, ' '), out = [], add = (why, raw) => out.push({ why, ...(raw ? { raw } : {}) });
  if (!text) return [{ why: '결과가 비어 있어요' }];
  const n = polishNumDiff(draft, text);
  if (n.lost.length) add(`초안의 숫자가 빠졌어요: ${n.lost.join(', ')}`);
  n.added.forEach(x => add(`초안에 없는 숫자예요: ${x}`, x));
  const days = polishDays(draft);
  if (!n.lost.length && !n.added.length && days.size) polishDays(text).forEach(d => { if (!days.has(d)) add(`초안에 없는 날짜예요: ${d}`, d); });  // 12. 11.이 11. 12.로 뒤집히면 숫자만으로는 모른다
  polishLostNames(draft, text, people).forEach(x => add(`초안의 이름이 빠졌거나 달라졌어요: ${x}`));
  // "안 옴"은 불참이지만 "안 부름"은 불참이 아니다: 부르지 않은 일이 스스로 빠진 일로 뒤집히는 것을 여기서 잡는다
  const away = /불참/.test(text) && /안\s*(?:옴|왔|온|나옴|나왔|나온|감|갔|간)|못\s*(?:옴|왔|온|감|갔|간)|불참|참석|출석/.test(draft);
  POLISH_KEEP.forEach(([a, b, what]) => { if (a.test(draft) && !b.test(text) && !(away && what === '아니라는 말') && !(kind === 'view' && what === '모른다는 말' && /단정하기 어렵/.test(text))) add(`${what}이 빠졌어요`); });
  const skip = /안\s*(?:불[러렀름]|부[르름])/.test(draft) && !/안\s*(?:옴|왔|감|갔)|불참|참석|참여/.test(draft) && bare.match(/불참|(?:참석|참여)하지/);
  if (skip) add('부르지 않은 일이 스스로 빠진 일로 바뀌었어요', skip[0]);
  // "안 알려준 적 없음"은 알려 주었다는 말이다. 아니라는 말이 둘인데 하나만 남으면 뜻이 거꾸로 된다
  if (/(?:(?<![가-힣])(?:안|못)\s*[가-힣]+|지\s*않[은았])\s*(?:적|일|사실)[은이도]?\s*(?:없|아니)/.test(draft) && !/(?:않|못|아니)[^.]{0,12}(?:없|아니)/.test(bare)) add('아니라는 말이 둘("안 ~한 적 없음")인데 하나만 남아 뜻이 거꾸로 됐어요. "~하지 않은 적이 없다"로 써야 해요');
  const flat = text.replace(/\s/g, '').toLowerCase(), gone = [...new Set(draft.replace(/"[^"]*"|\[[^\]]*\]/g, ' ').match(POLISH_PROOF) || [])].filter(w => !flat.includes({ 카톡: '카카오톡', 단톡: '단체대화방' }[w] || w.toLowerCase()) && !flat.includes(w.toLowerCase()));
  if (gone.length) add(`초안에 적은 자료가 빠졌어요: ${gone.join(', ')}`);
  if (kind === 'view' && /모르겠|확실치|확실하지|애매/.test(draft) && /(?:모르겠|확실하지\s?않|알 수 없)다고\s?(?:진술|주장)/.test(bare)) add('조사관의 판단이 누가 한 말로 바뀌었어요. "~라고 단정하기 어렵다"로 써야 해요');
  if (new RegExp(`(?:${POLISH_PROOF.source})[^\\s]{0,2}\\s?없`, 'i').test(draft) && !/제출|[안못]\s*[냄냈내낸]|내지\s?않/.test(draft) && /제출하지\s?(?:않|못)/.test(bare)) add('자료가 없다는 말이 누가 제출하지 않았다는 말로 바뀌었어요. "~가 없는 점"으로 써야 해요');
  // "출입기록만 없고"가 "출입 기록만 존재하고"로 뒤집히는 것. 가벼운 모델에서 나온다
  for (const m of draft.matchAll(new RegExp(`(${POLISH_PROOF.source})(?:만|도|은|는|이|가|조차)?\\s?없`, 'gi'))) {
    const near = [...bare.matchAll(new RegExp(`${m[1]}[^.,]{0,40}`, 'gi'))].map(x => x[0].split(/(?<=[가-힣](?:고|며|나|는데))\s/)[0]);  // 그 자료를 말한 마디까지만 본다
    if (near.length && !near.some(x => /없|않|못|아니/.test(x))) add(`${m[1]}이(가) 없다는 말이 뒤집혔을 수 있어요`);
  }
  if (kind === 'view' && /본인도|본인\s?(?:인정|이\s?인정)/.test(draft) && new RegExp(`(?:${POLISH_PROOF.source})[^,.]{0,40}사실을 인정하고 있는 점`, 'i').test(bare)) add('자료에 나온 것과 본인이 인정한 것이 근거 하나로 합쳐졌어요. "~한 점, 본인도 이를 인정하고 있는 점"으로 나눠 써야 해요');
  const talk = bare.match(/[가-힣]+(?:니까|길래|거든|이랑|한테|한테서)(?=[\s,.])/);
  if (talk) add(`말하듯 쓴 말이 남았어요: ${talk[0]}`, talk[0]);
  const call = bare.match(POLISH_MISCALL);
  if (call && !draft.includes(call[0])) add(`초안에 없는 부르는 말이에요: ${call[0]}`, call[0]);
  POLISH_RISKY.forEach(w => { const m = text.match(new RegExp(w)); if (m && !(POLISH_SAME[w] || new RegExp(w)).test(draft + (block.under || '')) && !polishNear(draft, m[0])) add(`초안에 없는 말이에요: ${m[0]}`, m[0]); });
  for (const c of draft.match(/\[[^\]\n]{2,60}\]/g) || []) if (!text.replace(/\s/g, '').includes(c.replace(/\s/g, ''))) add(`근거 표시가 빠졌어요: ${c}`);
  if (kind === 'fact') {
    const said = (text.match(POLISH_SPEECH) || []).length, told = (draft.replace(/[다라]고\s*(?:되어|돼|적혀|적힌|써|쓰여|나와|나옴|기재)/g, ' ').match(POLISH_TOLD) || []).length;  // 문서에 적힌 것은 누가 한 말이 아니다
    if (!said && told) add('누가 한 말인데 확인된 사실처럼 쓰였을 수 있어요');
    if (/본인/.test(draft) && !/신고인/.test(draft) && /(?<!피)신고인(?:은|도|이)/.test(bare)) add('"본인"이 신고인으로 바뀌었어요. 앞 줄에서 그 일을 한 사람인지 봐 주세요', (bare.match(/(?<!피)신고인(?:은|도|이)/) || [])[0]);
    if (said > told) add(told ? '조사관이 적은 사실까지 누가 한 말로 바뀌었을 수 있어요' : '초안에는 누가 한 말이 없는데 "진술하였다"가 들어갔어요');
  }
  if (kind === 'claim') {
    for (const m of draft.matchAll(/(?:동료|목격자|참고인|선배|후배|친구|가족)\s*([가-힣]{2,4}?)(?=[이가은는]\s|\s|$)/g)) if (new RegExp(`(?:피신고인|피신고인 동료)\\s?${m[1]}`).test(bare)) add(`${m[1]}은(는) 피신고인이 아닌데 피신고인으로 쓰였어요`, m[1]);
    if (!/(?<!피)신고인은/.test(bare)) add('신고인의 주장인데 "신고인은 ~라고 주장하였다"로 쓰이지 않았어요');
    const titled = people.filter(p => p[1] === '피신고인' && p[2]), m = titled.length && bare.match(/피신고인\s+([가-힣]{1,6}(?:장|사|원|임|리|무|수|관|치|독))(?=[은는이가을를의에과와\s])/);
    if (m && !titled.some(p => m[1].endsWith(p[2]) || p[2].endsWith(m[1]))) add(`사건 개요의 피신고인은 ${titled.map(p => `${p[0]}(${p[2]})`).join(', ')}인데 다른 사람에게 붙었어요`, m[0]);
  }
  if (kind === 'claim' || kind === 'said') { const m = bare.match(/(?<![가-힣])(?:나를|나는|나에게|나한테|내가|저를|저는|저에게|저한테|제가)(?=\s)/); if (m) add(`"${m[0]}"을(를) 신고인, 피신고인처럼 바꿔 써야 해요`, m[0]); }
  if (/(?:함|임|됨|음)\.(?=\s|$)/.test(text.replace(/"[^"]*"/g, ' '))) add('문장이 "~다"로 끝나지 않았어요');
  if (kind === 'plan') ['경고', '견책', '감봉', '정직', '강등', '해임', '파면', '주의', '기각', '각하', '보류', '권고', '교육', '징계'].forEach(w => { if (draft.includes(w) && !text.includes(w)) add(`"${w}"이(가) 빠졌어요`); });
  if (kind === 'plan') { const m = text.replace(/"[^"]*"/g, ' ').match(/[가-힣]*(?:하였|되었|했|됐)다(?=\.|$)/); if (m) add('앞으로 할 조치인데 이미 한 일처럼 쓰였어요', m[0]); }
  if (kind === 'fact' || kind === 'view') {
    const at = text.search(/진술(?!자|서|들|\s?내용|이\s|은\s|\s?외)|주장하|인정하였/), front = at < 0 ? '' : text.slice(0, at);
    if (at >= 0 && !POLISH_PERSON.test(front) && !POLISH_NAME.test(front)) add('누가 한 말인지 적혀 있지 않아요', (text.slice(at).match(/^[가-힣]+/) || [])[0]);
  }
  return out;
}
// 자모 하나만 다른 글자가 초안에 있으면 오타를 바로잡은 것으로 본다(징게 → 징계, 결재 → 결제)
const polishJamo = c => { const n = c.charCodeAt(0) - 0xAC00; return n < 0 || n > 11171 ? [c, '', ''] : [Math.floor(n / 588), Math.floor(n / 28) % 21, n % 28]; };
function polishNear(draft, word) {
  const flat = String(draft).replace(/\s+/g, ''), w = [...word].map(polishJamo);
  for (let i = 0; i + w.length <= flat.length; i++) {
    let diff = 0;
    for (let j = 0; j < w.length && diff < 2; j++) polishJamo(flat[i + j]).forEach((x, k) => { if (x !== w[j][k]) diff++; });
    if (diff < 2) return true;
  }
  return false;
}
// 초안에 없던 낱말. 틀렸다는 뜻이 아니라, 뜻이 바뀐 곳이 대개 여기라서 눈에 띄게만 한다(예: "안 부름" → "불참").
// 조사와 어미를 떼고 한 글자만 남는 말(들었다, 받지, 건이)은 초안의 말을 활용한 것이 대부분이라 뺀다
const POLISH_PLAIN = new Set('종합 비추 진술 사실 확인 대하 관하 관련 해당 이에 이를 이는 그는 다만 또한 그러 한편 따라 있으 있다 있었 있는 없으 없다 없었 없는 하였 하지 하고 하며 하는 하여 않았 않은 않으 않는 않다 아니 것으 것은 것이 것을 것인 보인 보이 판단 단정 어렵 인정 주장 기재 기록 되었 되어 된다 되지 으로 에서 에게 라고 이라 부분 내용 위해 통해 당시 이후 그리 그런 그와 같은 같이 말하 말을 말은 발언 경우 때문 못하 못한 본인 이나 으나 였다 이다 이며 이고 모두 각각 총액 합계 합하 사람 자료 신고 피신 참고 날인 구매 요청'.split(' '));
const POLISH_TAIL = /(?:(?:하|되|시키)?(?:였|었|았|했|됐|졌|렸|렀|랐|겼|났|냈|갔|왔|썼|봤|줬)?(?:다고만|다고|으며|으나|습니다|다|던|음을|음이|고만|고|며|지|는데|는지는|는지|는|은|을|기|여|어|아)|에서는|에서도|에서|에게|으로|부터|까지|이나|이며|에는|은|는|이|가|을|를|의|에|도|로|와|과|만)$/;
function polishNew(draft, text, terms = []) {
  const flat = String(draft).replace(/\s+/g, ''), known = terms.map(t => t[1]).join(' '), seen = new Set();
  for (const m of String(text).replace(/\[[^\]]*\]/g, ' ').matchAll(/(\d\s*)?([가-힣]{2,})/g)) {
    const w = m[2], k = w.slice(0, 2);
    if (m[1] || w.replace(POLISH_TAIL, '').length < 2 || POLISH_PLAIN.has(k) || flat.includes(k) || known.includes(k) || polishNear(flat, k)) continue;
    seen.add(w);
  }
  return [...seen];
}

/* ---------- 한 덩어리 다듬기 ---------- */
const polishAgain = probs => `초안과 견주니 문제가 있다.\n- ${probs.map(p => p.why).join('\n- ')}\n이 부분만 초안에 맞게 고쳐 결과 전체를 다시 쓴다. 결과 문장만 쓴다.`;
const polishAskSame = (block, text) => [{ role: 'system', content: '너는 고친 글이 원래 글과 뜻이 같은지 보는 검토자다.' },
  { role: 'user', content: `${block.near ? `앞 줄(참고): ${block.near}\n\n` : ''}원래 글(급하게 적은 메모):\n${block.under ? block.under + '\n' : ''}${block.text}\n\n고친 글:\n${text}\n\n고친 글에 원래 글과 뜻이 달라진 곳이 있는가? 다음 중 하나라도 있으면 달라진 것이다.\n- 한 사람과 당한 사람이 바뀜\n- 했다와 안 했다, 맞다와 아니다가 바뀜\n- 의심이나 물음이 단정으로 바뀜\n- 누가 한 말인지 바뀜\n말투, 높임, 낱말을 다듬은 것은 달라진 것이 아니다.\nA = 뜻이 달라진 곳이 있다\nB = 뜻이 같다\n글자 하나로만 답하라.` }];
// 뜻은 알맹이끼리 견준다. "신고인은 ~라고 주장하였다" 틀과 직함 앞에 붙인 "피신고인"까지 견주면 멀쩡한 글을 달라졌다고 하고,
// 그 틀은 봐주라고 이르면 정말 뒤집힌 글도 놓친다(시험: 뒤집은 글 14개와 멀쩡한 글 24개)
function polishBare(kind, block, text, people) {
  let memo = polishReady(kind, block, []).block.text, t = text.replace(POLISH_ASKTIME + ' ', '');
  for (const role of ['피신고인', '신고인']) {
    const mine = people.filter(p => p[1] === role && p[2]);
    if (mine.length !== 1) continue;
    const job = mine[0][2];
    memo = memo.replace(new RegExp(`(?<![가-힣])(?:${mine[0][0][0]}\\s?)?${job}(?=[은는이가을를한에의도과와]|\\s|$)`, 'g'), role);
    t = t.replace(new RegExp(`${role} ${job}(?=[은는이가을를에의도과와]|\\s|$)`, 'g'), role);
  }
  // 누가 하였는지 적지 않은 줄은 "피신고인이"로 쓰라고 시켰으므로, 그것을 보탰다고 하지 않게 초안에도 넣고 견준다
  const others = memo.replace(/(?<!피)신고인[가-힣]*/g, ' ');
  if (kind === 'claim' && /피신고인/.test(t) && !/피신고인/.test(memo) && !POLISH_PERSON.test(others) && !POLISH_NAME.test(others) && !/요청하였다\.$/.test(t)) memo = '피신고인이 ' + memo;
  t = t.replace(/피신고인 (?=[가-힣]{1,5}(?:장|사|원|독|치|무|수|관|표|임|리)[은는이가을를에의과와]\s)/g, '');
  if (kind === 'claim' || kind === 'said') {
    const core = t.replace(/다고 (?:주장|진술)하였다\./g, '다.').replace(/아니라고 (?:주장|진술)하였다\./g, '아니다.').replace(/이라고 (?:주장|진술)하였다\./g, '이다.');
    if (core !== t) t = core.replace(/^(?:피?신고인|참고인|피해자|목격자|관계인)은\s/, '');
  }
  return [{ ...block, text: memo }, t];
}
// 진술요지는 문장이 말한 사람으로 시작한다. 빠졌으면 소제목에서 가져와 붙인다
function polishSpeaker(under, text) {
  const who = (String(under || '').match(/피?신고인|참고인\s*\d*|피해자|목격자|관계인/) || [])[0]?.trim() || String(under || '').replace(/^\s*\S{1,3}[.)]\s*/, '').replace(/\s*\(\s*([가-힣○]{2,4})[^)]*\).*$/, ' $1').trim();
  if (!who || new RegExp(`^${who}[은이의도]?(?:\\s|\\()`).test(text) || !/^[^."]*(?:"[^"]*"[^."]*)*(?:진술|인정|부인|답변|설명)하였다\./.test(text) || POLISH_PERSON.test(text.slice(0, 14))) return text;
  return `${who}${polishJong(who) ? '은' : '는'} ${text}`;
}
// 초안을 AI에게 넘기기 전에 코드가 맞춘다: 날짜 표기, 자기를 부르는 말, 소제목의 사람
function polishReady(kind, block, people) {
  const who = (String(block.under || '').match(/(피?신고인)\s*\(?\s*([가-힣]{2,4})?/) || []), role = kind === 'claim' ? '신고인' : kind === 'said' ? who[1] || '' : '';
  let text = polishSelf(polishWhen(block.text, kind === 'said'), role);
  if (kind === 'claim') text = text.replace(new RegExp(POLISH_DUNNO, 'g'), ' ').replace(/ {2,}/g, ' ').trim() || text;  // 언제인지 모른다는 말은 [일시 확인 필요]가 맡는다
  return { block: { ...block, text }, people: who[2] && !people.some(p => p[0] === who[2]) ? [...people, [who[2], who[1]]] : people };
}
// write(messages) → 글, judge(messages) → 엔진 답(한 글자 확률). 문제가 보이면 한 번만 다시 쓰게 하고, 나아졌을 때만 바꾼다
// 판단의 세기를 초안대로 되돌린다: "인정 안됨"은 "인정하기 어렵다"보다 세고, "모르겠음"은 "단정하기 어렵다"로 쓴다
function polishWeigh(draft, text) {
  if (/인정\s*안\s?[됨되된돼]|인정되지\s?않|인정\s?못\s?[함해]/.test(draft) && !/인정하기\s?(?:어렵|어려|힘)/.test(draft)) text = text.replace(/인정하기 어렵다(?=\.)/g, '인정되지 않는다').replace(/다고 단정하기 어렵다(?=\.)/g, m => (/애매|확실|모르/.test(draft) ? m : '다는 사실은 인정되지 않는다'));
  text = text.replace(new RegExp(`(^|[.,] )피신고인이 (?=(?:[가-힣]+ )?[가-힣]*(?:${POLISH_PROOF.source})[이가] )`, 'gi'), '$1');  // "피신고인이 출장 보고서가 없는 점"
  return text.replace(/모르겠다고 단정하기 어렵다(?=\.)/g, '단정하기 어렵다').replace(/((?:인|는|은|을|를|할|볼)지)(는)? 모르겠다(?=\.)/g, '$1$2 단정하기 어렵다');
}
// "~은 인정된다. …을 종합하면, ~은 인정된다."처럼 뒤에서 되풀이되는 판단은 앞엣것을 뺀다
function polishOnce(text) {
  const list = text.split(/(?<=다\.)\s+/), left = list.filter((s, i) => !list.slice(i + 1).some(x => x !== s && x.endsWith(s)));
  return left.length < list.length ? left.join(' ') : text;
}
async function polishBlock(write, judge, kind, block, terms = [], people = []) {
  if (kind === 'said' && !polishWho(block.under)) kind = 'fact';  // 누구의 진술인지 소제목이 없으면 말끝을 보고 가린다
  ({ block, people } = polishReady(kind, block, people));
  const messages = polishMessages(kind, block, terms, people);
  const tidy = t => {
    t = polishClean(t);
    if (block.under && t.startsWith(block.under + ' ')) t = t.slice(block.under.length).trim();  // 소제목까지 옮겨 적은 것
    const x = polishPlain(kind, block.text, polishRole(kind, tidyWords(t, people.map(p => p[0])), people), people);
    if (kind === 'view') return polishOnce(polishWeigh(block.text, polishOrder(kind, block.text, x)));
    return kind === 'said' ? polishSpeaker(block.under, polishOrder(kind, block.text, x)) : polishOrder(kind, block.text, kind === 'claim' ? polishClaim(x).replace(POLISH_GROUP, '피신고인이 ') : x);
  };
  let text = tidy(await write(messages)), probs = polishProblems(kind, block, text, people);
  if (probs.length) {
    const next = tidy(await write([...messages, { role: 'assistant', content: text }, { role: 'user', content: polishAgain(probs) }]));
    const left = polishProblems(kind, block, next, people);
    if (next && left.length < probs.length) { text = next; probs = left; }
  }
  const old = text.replace(/"[^"]*"/g, ' ').match(/(?<![가-힣])(?:작년|재작년|올해|지난해|지난달|지난주|어제|그제)(?![가-힣]{2})/);
  if (old) probs.push({ why: `"${old[0]}"은(는) 언제인지 날짜로 적어 주세요`, raw: old[0] });
  const p = judge ? await polishSame(judge, kind, block, text, people) : null;
  if (p !== null && p >= .5) probs.push(POLISH_TURNED);
  return { text: polishJoin(text), probs, odds: p };  // 점검은 잇기 전 글로 한다. 이은 글은 끝말만 다르다
}
const POLISH_TURNED = { why: '뜻이 초안과 달라졌을 수 있어요. 나란히 읽어 봐 주세요' };
async function polishSame(judge, kind, block, text, people = []) {
  if (!text) return null;
  try { return roomOdds(await judge(polishAskSame(...polishBare(kind, block, text, people)))); }
  catch (e) { if (e.name === 'AbortError') throw e; return null; }  // 뜻 확인은 덤이라 실패해도 다듬은 글은 남긴다
}

/* ---------- 문장 잇기: AI에게 시키지 않고 코드가 끝말만 바꾼다. 그래야 내용이 섞이거나 빠지지 않는다 ---------- */
const POLISH_LONG = 160;  // 이은 문장의 최대 글자 수. 최근 판결 문장은 가운데 값이 110~125자이고 160자가 넘는 것은 넷에 하나다
const POLISH_FLIP = /아니|않|없|못|부인|기억나지/;
// "~하였다" → "~하였고"/"~하였으나". 바꾸는 법이 확실하지 않은 끝말(만든다 → 만들고)이면 null
function polishTurn(clause, but = false) {
  const w = clause.replace(/다$/, ''), end = w.slice(-1), jong = (end.charCodeAt(0) - 0xAC00) % 28;
  if (w === clause || !w) return null;
  if (jong === 20 || /[있없]$/.test(w)) return w + (but ? '으나' : '고');       // 하였다, 있다, 없다
  if (/[^\s]는$/.test(w) && (w.charCodeAt(w.length - 2) - 0xAC00) % 28 > 0) return w.slice(0, -1) + (but ? '으나' : '고');  // 않는다, 받는다
  if (/[한된인른준온간난진킨린긴]$/.test(w)) return w.slice(0, -1) + String.fromCharCode(end.charCodeAt(0) - 4) + (but ? '나' : '고');  // 인정된다 → 인정되고
  if (/(?:이|하|렵|않|크|많|적|같|다르|맞|옳|높|낮|늦|좋|싫|길|짧)$/.test(w)) return but ? null : w + '고';
  return null;
}
// 문장이 누구의 말이나 일로 시작하는가. 관형어("돈을 받은")를 사람으로 읽지 않게 역할과 직함만 본다
const POLISH_LEAD = new RegExp(`^((?:(?:피?신고인|참고인|피해자|목격자|관계인)(?:\\s?\\d{1,2})?(?:\\s?[가-힣]{1,6}(?:장|사|원|독|치|무|수|관|표|임|리))?(?:\\s?\\([^()]{1,20}\\))?|(?:[${typeof SURNAMES === 'string' ? SURNAMES : ''}]\\s)?(?:팀장|과장|부장|차장|국장|사무국장|실장|소장|원장|관장|회장|이사장|대표|사장|감독|코치)|(?:[가-힣]+\\s)?(?:직원|동료|선수|학생)\\s\\d+명)(?:은|는))\\s`);
const POLISH_ABOUT = /^(?:\S+\s){0,2}\S*(?:에는|에서는|에도)\s|^[^,.]{2,40}(?:사실|부분|주장|점|내용|경위)(?:은|는)\s/;
const POLISH_SAID = /^([^]*[^라])다고 (진술|주장)하였다\.$|^([^]*(?:이|아니))라고 (진술|주장)하였다\.$/;
// 문장 a와 b를 한 문장으로. 이으면 누구의 일인지 흐려지는 것은 잇지 않고 null을 돌려준다. wide: 말한 사람이 달라도 잇는다
function polishPair(a, b, wide) {
  const la = (a.match(POLISH_LEAD) || [])[1], lb = (b.match(POLISH_LEAD) || [])[1], same = la && la === lb;
  if (!same && !(wide && (lb || POLISH_ABOUT.test(b)) && (la || POLISH_ABOUT.test(a)))) {
    // "~은 인정된다. ~은 단정하기 어렵다."는 말한 사람이 없어도 맞세워 잇는다
    if (!(/인정된다\.$/.test(a) && /어렵다\.$/.test(b) && POLISH_ABOUT.test(b))) return null;
  }
  const rest = same ? b.slice(lb.length).trimStart() : b;
  const x = same && a.match(POLISH_SAID), y = x && b.match(POLISH_SAID);
  if (y && (x[2] || x[4]) === (y[2] || y[4])) {
    // "신고인은 과장이 소리쳤고, 연락을 받지 못하였다고"로 이으면 연락을 못 받은 사람이 과장처럼 읽힌다. 앞 문장 속에 다른 주어가 있으면 바깥에서 잇는다
    const inner = (x[1] || x[3]).slice(la.length), other = /[가-힣](?:이|가|께서)\s/.test(inner) || /\s\S+(?:은|는|도)\s/.test(inner);
    const t = other ? null : polishTurn((x[1] || x[3]) + '다');
    if (t) return `${t}, ${rest}`;
  }
  // "진술하였고, … 진술하였고"처럼 같은 끝말이 되풀이되거나 "~고, ~고, ~고"로 늘어지면 거기서 끊는다
  const turns = `${a} ${b}`.match(/[가-힣](?:고|며|으나|나), /g)?.length || 0;
  if (turns > 1 || (!same && turns)) return null;
  const flip = same ? /인정하였다\.$/.test(a) && POLISH_FLIP.test(rest) : /인정된다\.$/.test(a) && /어렵다\.$/.test(b);
  const t = polishTurn(a.replace(/\.$/, ''), flip);
  return t && !a.includes(` ${t.split(' ').at(-1)}, `) ? `${t}, ${rest}` : null;
}
// 글 안의 문장을 앞에서부터 이어 간다. 한 문장에 셋까지, POLISH_LONG 자까지. 근거 표시([자료])가 붙은 문장은 각주가 엉뚱한 말에 달리므로 잇지 않는다
function polishJoin(text, wide = false) {
  const kept = [], hide = String(text || '').replace(new RegExp(POLISH_QUOTED.source, 'g'), m => (kept.push(m), String.fromCharCode(0xE000 + kept.length - 1)));
  if (/\n/.test(hide) || kept.length > 200) return text;
  const loose = hide.split(/(?<=다\.)\s+/).map(s => { const who = (s.match(POLISH_LEAD) || [])[1]; return who ? s.replace(/([다라]고) (진술|주장)하였(?:으며|고), (?=[^]*[다라]고 \2하였다\.$)/g, `$1 $2하였다. ${who} `) : s; }).join(' ');
  const list = loose.split(/(?<=다\.)\s+/), cite = s => /^[\uE000-\uE0FF]/.test(s) && kept[s.charCodeAt(0) - 0xE000][0] === '[';
  const show = s => s.replace(/[\uE000-\uE0FF]/g, c => kept[c.charCodeAt(0) - 0xE000]), out = [];
  let n = 1;
  list.forEach((s, i) => {
    const last = out.length - 1, next = i && n < 3 && !cite(s) && !cite(list[i + 1] || '') && polishPair(out[last], s, wide);
    if (next && show(next).length <= POLISH_LONG) { out[last] = next; n++; } else { out.push(s); n = 1; }
  });
  return show(out.join(' '));
}
// 같은 소제목 아래 이어진 항목들. 고르기·블록에서 온 줄과 신고취지·조치사항은 항목마다 따로 읽혀야 하므로 묶지 않는다
function polishGroups(kind, out) {
  const all = [];
  let g = [];
  const flush = () => { if (g.length > 1 && g.every(b => b.res && !b.fail && !b.row && !b.fixed && !b.base)) all.push(g); g = []; };
  if (!['fact', 'said', 'view'].includes(kind)) return all;
  for (const b of out) if (b.head) flush(); else g.push(b);
  flush();
  return all;
}
const polishSrc = g => g.map(b => b.res).join('\n');
const polishJoined = (kind, out) => polishGroups(kind, out).filter(g => g[0].join?.src === polishSrc(g));
// 한 문단으로 이은 묶음은 첫 항목의 join 에 담는다. 항목이 바뀌면 src 가 달라져 저절로 풀린다
function polishShown(kind, out) {
  const first = new Map(polishJoined(kind, out).map(g => [g[0], g])), skip = new Set([...first.values()].flatMap(g => g.slice(1)));
  return out.filter(b => !skip.has(b)).map(b => (first.has(b) ? b.join : b));
}
function polishMerge(g) {
  const all = k => g.flatMap(b => b[k] || []);
  return { joined: true, src: polishSrc(g), text: g.map(b => b.text).join('\n'), res: polishJoin(g.map(b => b.res).join(' '), true), probs: all('probs'), news: [...new Set(all('news'))], nums: all('nums') };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { POLISH_PARTS, POLISH_TERMS, polishTerms, polishTermsIn, polishBlocks, polishDates, polishForm, polishLines, polishWhen, polishSelf, polishRole, polishOrder, polishSides, polishAround, polishMessages, polishClean, polishNumDiff, polishProblems, polishNear, polishNew, polishWho, polishAskSame, polishSame, polishBlock, polishWords, polishTalk, polishWon, polishOnce, polishWeigh, polishTurn, polishJoin, polishGroups, polishJoined, polishShown, polishMerge };
}

/* ---------- 화면 ---------- */
let polish = null;  // 열려 있는 초안 { c, kept, ctrl, sources, rows: Map(slot → 칸), queue, running, fail }
const polishByCode = part => part.kind === 'form' || part.kind === 'lines';
const polishItem = (me, slot) => (me.c.polish.items[slot] ??= { draft: '', out: [] });
const polishKey = (kind, b) => [kind, b.under || '', b.text].join('\n');
const polishModel = () => $('polishModel').value || $('model').value;
const polishLight = () => { const have = [...$('model').options].map(o => o.value); return have.includes(state.settings.polishModel) ? state.settings.polishModel : have.find(m => /e4b/i.test(m)) || $('model').value; };
const polishTermList = () => polishTerms(state.settings.polishTerms ?? POLISH_TERMS);
// 고칠 것이 남은 장인가(초안이 바뀌었거나 아직 답을 받지 못한 문단이 있음)
const polishLeft = it => Boolean(it?.draft.trim()) && (it.draft !== it.done || it.out.some(b => !b.head && (!b.res || b.wait)));

function polishText(part, it) {
  if (!it) return '';
  if (part.kind === 'form') return polishForm(it.draft);
  if (part.kind === 'lines') return polishLines(it.draft);
  return polishShown(part.kind, it.out).filter(b => b.head || b.res).map((b, i) => (b.head ? (i ? '\n' : '') + b.head : (b.mark ? b.mark + ' ' : '') + b.res)).join('\n');
}
const polishDoubts = c => POLISH_PARTS.reduce((n, p) => n + polishShown(p.kind, c.polish.items[p.slot]?.out || []).filter(b => b.probs?.length || b.nums?.length).length, 0);
// 대화에 남는 보고서 글을 지금 다듬은 것으로 맞춘다. 장 이름표(slot)가 있어 한글 저장이 그대로 받는다
function polishWrite(me) {
  const c = me.c, m = c.messages.find(x => x.polish), items = c.polish.items;
  const parts = POLISH_PARTS.map(p => ({ title: p.title, slot: p.slot, text: polishText(p, items[p.slot]) })).filter(p => p.text);
  if (parts.length && me.sources.length) parts.push({ title: '조사기록목록', slot: 'records', text: buildRecordList(me.sources) });
  const body = parts.length ? parts.map(p => `■ ${p.title}\n\n${p.text}`).join('\n\n') : '아직 다듬은 글이 없어요.';
  if (m.content !== body && m.files?.length) m.filesOld = true;  // 저장한 한글 파일과 달라졌다
  m.content = body; m.parts = parts;
  const left = POLISH_PARTS.filter(p => !polishByCode(p) && polishLeft(items[p.slot])).map(p => p.title), n = polishDoubts(c);
  m.meta = [n ? `초안과 나란히 볼 곳 ${n}곳` : '', left.length ? `아직 다듬지 않은 초안: ${left.join(', ')}` : ''].filter(Boolean).join(' · ');
  const name = (items.overview?.draft.match(/사건명[ \t]*[:：][ \t]*(\S.*)/) || [])[1];
  if (/^보고서 초안(?: · |$)/.test(c.title)) c.title = '보고서 초안' + (name ? ` · ${name.trim()}` : '');
}
// 처음 글자를 적을 때 대화 목록에 넣는다(열어 보기만 한 빈 초안은 남기지 않는다)
function polishKeep(me) {
  if (!me.kept) { state.chats.unshift(me.c); currentId = me.c.id; me.kept = true; polishWrite(me); renderList(); }
  save();
}

function polishOpen() {
  if (controller) { alert('지금 작성 중인 답변이 끝난 뒤에 열어 주세요.'); return; }
  const from = current();
  if (from?.polish) { polishEnter(from, true); return; }
  // 보고 있던 대화의 자료를 가져온다. 다듬는 데는 쓰지 않고, 금액·날짜를 맞춰 보고 각주와 기록목록을 만드는 데 쓴다
  const files = (from?.messages || []).flatMap(m => [...(m.attachments || []), ...(m.asSource ? [m.asSource] : [])]).filter(a => a.text)
    .map(a => ({ name: a.name, text: a.text, role: a.role || inferSourceRole(a, []) }));
  const c = {
    id: uid(), title: '보고서 초안', renamed: true, projectId: projectSel || null, task: 'report', polish: { items: {} },
    messages: [{ role: 'user', content: '직접 적은 초안을 보고서 문장으로 다듬기', attachments: files }, { role: 'assistant', task: 'report', polish: true, content: '', parts: [] }]
  };
  const ci = caseHolder(c)?.caseInfo || {}, known = { 사건번호: ci.caseNo, 사건명: ci.caseName };
  c.polish.items.overview = { draft: POLISH_FORM.map(k => `${k}: ${known[k] || ''}`).join('\n'), out: [] };
  polishEnter(c, false);
}
async function polishEnter(c, kept = true) {
  if (controller) { alert('지금 작성 중인 답변이 끝난 뒤에 열어 주세요.'); return; }
  const me = polish = { c, kept, ctrl: new AbortController(), sources: [], rows: new Map(), queue: [], running: false };
  $('polishTitleText').textContent = c.title;
  $('polishHint').textContent = 'Ctrl+Enter 이 장 다듬기 · 적는 대로 저장돼요' + (c.pick || c.blocks ? ' · =는 그대로 들어가는 줄, ▸는 대조표에서 온 줄' : '');
  $('polishTerms').value = state.settings.polishTerms ?? POLISH_TERMS;
  // 다듬기는 가벼운 모델로도 되므로 업무용 모델과 따로 고르고 기억한다. 고른 적이 없으면 시험에서 충분했던 e4b를 먼저 쓴다
  const have = [...$('model').options].map(o => o.value);
  $('polishModel').innerHTML = have.map(m => `<option>${esc(m)}</option>`).join('');
  $('polishModel').value = polishLight();
  $('polishRows').innerHTML = '';
  POLISH_PARTS.forEach(p => polishAddRow(me, p));
  polishSummary(me);
  $('polishDlg').showModal();
  me.rows.forEach(r => growArea(r.draft));
  me.rows.get('overview').draft.focus({ preventScroll: true });
  const ctx = project(c.projectId) ? await loadProjectCtx(false).catch(() => ({ files: [] })) : { files: [] };
  if (polish !== me) return;
  me.sources = taskSources(c, ctx).filter(s => s.role !== '규정' && s.text);
  $('polishRecord').textContent = me.sources.length ? `이 대화의 기록 ${me.sources.length}건과 금액·날짜를 맞춰 보고, 조사기록목록도 만들어요.` : '기록이 든 대화에서 열면 금액·날짜를 기록과도 맞춰 봐요.';
}

/* 한 장: 왼쪽 초안, 오른쪽 다듬은 글. 적는 중인 칸은 다시 그리지 않는다(한글 조합이 끊긴다) */
function polishAddRow(me, part) {
  const it = polishItem(me, part.slot), row = document.createElement('section');
  row.className = 'po-row';
  row.innerHTML = '<div class="po-top"><h3></h3><span class="spacer"></span><button type="button" class="po-go">다듬기</button></div>'
    + '<div class="po-cols"><textarea class="po-draft" spellcheck="false"></textarea><div class="po-res" aria-live="polite"></div></div>';
  const draft = row.querySelector('.po-draft'), go = row.querySelector('.po-go');
  row.querySelector('h3').textContent = part.title;
  draft.rows = part.kind === 'form' ? 7 : 3;
  draft.placeholder = part.hint; draft.value = it.draft;
  draft.setAttribute('aria-label', `${part.title} 초안`);
  go.hidden = polishByCode(part);
  const run = () => { polishTake(me, part.slot); };
  draft.oninput = () => { it.draft = draft.value; growArea(draft); polishKeep(me); if (polishByCode(part)) polishPaint(me, part); else { polishFresh(me, part); polishSummary(me); } };
  draft.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); run(); } };
  go.onclick = run;
  $('polishRows').appendChild(row);
  me.rows.set(part.slot, { row, draft, go, res: row.querySelector('.po-res') });
  polishPaint(me, part);
}
// 초안이 바뀌면 단추와 알림만 바꾼다
function polishFresh(me, part) {
  const it = polishItem(me, part.slot), r = me.rows.get(part.slot);
  const busy = me.queue.includes(part.slot) || me.now === part.slot;
  r.go.disabled = busy || !polishLeft(it);
  r.go.textContent = busy ? '다듬는 중' : it.draft.trim() && !polishLeft(it) ? '다듬음' : '다듬기';
  r.res.classList.toggle('old', it.out.length > 0 && it.draft !== it.done);
}
function polishPaint(me, part) {
  const it = polishItem(me, part.slot), r = me.rows.get(part.slot), now = document.activeElement;
  if (now?.tagName === 'TEXTAREA' && r.res.contains(now)) now.blur();  // 고치던 글을 먼저 거둔다
  r.res.innerHTML = '';
  if (polishByCode(part)) {
    const text = polishText(part, it);
    if (text) polishAdd(r.res, 'po-text plain', text); else polishAdd(r.res, 'po-quiet', 'AI 없이 양식에 맞춰 옮겨요');
    return;
  }
  if (!it.out.length) polishAdd(r.res, 'po-quiet', '다듬은 글이 여기에 나와요');
  const groups = me.c.pick || me.c.blocks || it.draft !== it.done || me.now === part.slot ? [] : polishGroups(part.kind, it.out);
  for (const b of polishShown(part.kind, it.out)) {
    r.res.appendChild(polishBlockEl(me, part, b));
    const g = groups.find(g => g.at(-1) === b);
    if (!g) continue;
    const join = document.createElement('button');
    join.type = 'button'; join.className = 'room-mini po-join'; join.textContent = '한 문단으로 잇기';
    join.title = '번호를 떼고 "~하였고, ~하였으나"로 이어요. AI 없이 끝말만 바꾸고, 언제든 다시 나눌 수 있어요';
    join.onclick = () => { g[0].join = polishMerge(g); polishPaint(me, part); polishWrite(me); polishSummary(me); save(); };
    r.res.appendChild(join);
  }
  polishFresh(me, part);
}
function polishAdd(box, cls, text) { const el = document.createElement('div'); el.className = cls; el.textContent = text; box.appendChild(el); return el; }
// 초안에 없던 낱말과 문제가 보이는 글자에 표시를 단다
function polishMarkup(b) {
  const bad = new Set((b.probs || []).map(p => p.raw).filter(Boolean)), all = [...bad, ...(b.nums || []).map(n => n.raw), ...(b.news || [])];
  (b.nums || []).forEach(n => bad.add(n.raw));
  const keys = [...new Set(all)].sort((x, y) => y.length - x.length).map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!keys.length) return esc(b.res);
  return b.res.split(new RegExp(`(${keys.join('|')})`)).map((t, i) => (i % 2 ? `<mark class="${bad.has(t) ? 'po-bad' : 'po-new'}"${bad.has(t) ? '' : ' title="초안에 없던 낱말"'}>${esc(t)}</mark>` : esc(t))).join('');
}
function polishBlockEl(me, part, b) {
  const el = document.createElement('div');
  if (b.head) { el.className = 'po-head'; el.textContent = b.head; return el; }
  el.className = 'po-block' + (b.probs?.length || b.nums?.length ? ' doubt' : '');
  const swap = () => { const next = polishBlockEl(me, part, b); el.replaceWith(next); polishSummary(me); return next; };
  if (b.fail) {
    polishAdd(el, 'po-quiet', `다듬지 못했어요 (${b.fail})`);
    return el;
  }
  if (!b.res) { polishAdd(el, 'po-quiet', me.now === part.slot || me.queue.includes(part.slot) ? '다듬는 중…' : '아직 다듬지 않았어요'); return el; }
  const text = polishAdd(el, 'po-text', '');
  text.innerHTML = (b.mark ? esc(b.mark) + ' ' : '') + polishMarkup(b);
  text.tabIndex = 0; text.setAttribute('role', 'button'); text.title = '눌러서 바로 고치기';
  const edit = () => {
    const a = document.createElement('textarea');
    a.value = b.res; a.className = 'po-edit'; a.setAttribute('aria-label', '다듬은 글 고치기');
    let done = false;
    const finish = keep => {
      if (done) return;
      done = true;
      const v = (b.res.includes('\n') ? a.value.replace(/[ \t]*\n\s*/g, '\n') : a.value.replace(/\s*\n\s*/g, ' ')).trim();
      if (keep && v && v !== b.res) { b.res = v; b.edited = true; b.plain = false; b.probs = []; b.news = []; b.nums = polishRecordNums(me, v); polishWrite(me); save(); }  // 사람이 고친 글에는 말투 표시를 달지 않는다
      swap();
    };
    a.onblur = () => finish(true);
    a.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); a.blur(); } };
    text.replaceWith(a); growArea(a); a.focus();
  };
  text.onclick = () => { if (!String(window.getSelection?.() || '')) edit(); };  // 글을 긁어 복사할 때는 열지 않는다
  text.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); edit(); } };
  (b.probs || []).forEach(p => polishAdd(el, 'po-prob', '⚠ ' + p.why));
  (b.nums || []).forEach(n => polishAdd(el, 'po-prob', `⚠ 기록에 없는 ${n.kind}: ${n.raw}`));
  // 고르기에서 넘어온 보고서는 기록에서 온 글과 사람이 적은 글을 구분해 보여 준다
  const from = (me.c.pick || me.c.blocks) && !b.row && !b.fixed && !b.base ? '직접 적음' : b.plain ? '원문 인용으로 씀' : '';
  const foot = polishAdd(el, 'po-foot', [from, b.edited ? '직접 고침' : ''].filter(Boolean).join(' · '));
  if (b.fixed) return el;
  if (b.joined) {
    const split = document.createElement('button');
    split.type = 'button'; split.className = 'room-mini'; split.textContent = '다시 나누기';
    split.onclick = () => {
      if (b.edited && !confirm('이은 문단에서 직접 고친 글을 지우고 항목으로 되돌릴까요?')) return;
      delete polishItem(me, part.slot).out.find(x => x.join === b)?.join;
      polishPaint(me, part); polishWrite(me); polishSummary(me); save();
    };
    foot.appendChild(split);
    return el;
  }
  const again = document.createElement('button');
  again.type = 'button'; again.className = 'room-mini'; again.textContent = '이 문단 다시';
  again.title = '이 문단만 AI가 다시 다듬어요';
  again.onclick = () => {
    if (b.edited && !confirm('직접 고친 글을 지우고 AI가 다시 다듬을까요?')) return;
    b.tries = (b.tries || 0) + 1;
    ['res', 'edited', 'probs', 'news', 'nums', 'plain', 'wait'].forEach(k => delete b[k]);
    polishTake(me, part.slot);
  };
  foot.appendChild(again);
  return el;
}
// 사건 개요에 적은 사람을 먼저 보고, 기록에서 찾은 사람을 더한다
function polishPeople(me) {
  const mine = polishSides(me.c.polish.items.overview?.draft);
  return [...mine, ...knownPeople(me.sources).filter(p => !mine.some(x => x[0] === p[0]))];
}
function polishRecordNums(me, text) {
  if (!me.sources.length) return [];
  try { return roomNumbers('', text, me.sources); }
  catch { return []; }  // 숫자 대조는 덤이라 실패해도 다듬은 글은 보인다
}

/* 다듬기: 한 번에 한 문단씩. 바뀐 문단만 새로 고치고 나머지는 그대로 둔다 */
function polishTake(me, slot) {
  const it = polishItem(me, slot);
  if (!polishLeft(it) || me.queue.includes(slot)) return;
  // 이은 문단은 항목이 바뀌면 풀린다. 사람이 고친 글이 말없이 사라지지 않게 먼저 묻는다
  if (it.draft !== it.done && polishJoined(POLISH_PARTS.find(p => p.slot === slot).kind, it.out).some(g => g[0].join.edited) && !confirm('이은 문단에서 직접 고친 글이 있어요. 초안을 바꿔 다시 다듬으면 그 글이 지워지고 항목으로 나뉠 수 있어요. 계속할까요?')) return;
  delete me.fail;
  me.queue.push(slot);
  polishFresh(me, POLISH_PARTS.find(p => p.slot === slot));
  polishRun(me);
}
async function polishRun(me) {
  if (me.running) return;
  me.running = true; me.t0 = Date.now(); me.count = 0;
  const tick = setInterval(() => polishSummary(me), 1000);
  try {
    while (polish === me && me.queue.length) {
      const slot = me.now = me.queue.shift(), part = POLISH_PARTS.find(p => p.slot === slot);
      await polishRunPart(me, part);
      me.now = null;
      if (polish === me) polishPaint(me, part);
    }
  } catch (e) {
    if (e.name !== 'AbortError') me.fail = e.message || '알 수 없는 오류';
  } finally {
    clearInterval(tick);
    me.running = false; me.now = null; me.queue = [];
    if (polish === me) { POLISH_PARTS.forEach(p => { if (!polishByCode(p)) polishFresh(me, p); }); polishSummary(me); }
  }
}
async function polishRunPart(me, part) {
  const it = polishItem(me, part.slot), draft = it.draft, terms = polishTermList();
  const old = new Map(it.out.filter(b => b.text).map(b => [polishKey(part.kind, b), b]));
  // 고르기·블록에서 넘어온 초안은 그쪽이 번호를 매겼으므로 적힌 대로 둔다
  const own = !me.c.pick && !me.c.blocks, people = polishPeople(me), keep = [...old.values()].filter(b => b.edited && b.text.includes('\n')).map(b => b.text);
  it.out = (own ? polishBlocks(draft, part.kind, people.map(p => p[0]), keep) : polishBlocks(draft)).map(b => { const same = !b.head && old.get(polishKey(part.kind, b)); return same ? Object.assign(same, { mark: b.mark, fail: undefined }) : b; });
  it.done = draft;
  polishPaint(me, part);
  const judge = messages => roomCall(messages, 1, me.ctrl.signal, polishModel());
  for (const b of it.out) {
    if (b.head || b.res) continue;
    try {
      const near = own ? polishAround(it.out, b) : '';
      const write = messages => polishCall(me, messages, b);
      const r = b.row ? await (part.slot === 'purpose' ? pickClaim : pickBlock)(write, judge, b.text, me.sources) : await polishBlock(write, null, part.kind, near ? { ...b, near } : b, terms, people);
      if (!r.text) throw new Error('빈 답이 왔어요');
      Object.assign(b, { res: r.text, probs: r.probs || [], wait: !b.row || undefined, plain: r.plain, news: r.plain ? [] : polishNew(b.text + (b.under || '') + near + people.flat().join(' ') + (b.row ? '자료에 따르면 뒷받침 일치 주장' : ''), r.text, [...terms, ...polishWords(b.text, terms)]), nums: polishRecordNums(me, r.text) });
    } catch (e) {
      if (e.name !== 'AbortError') { b.fail = e.message; if (polish === me) polishPaint(me, part); }
      throw e;
    }
    if (polish !== me) return;
    me.count++;
    polishPaint(me, part); polishWrite(me); save(); polishSummary(me);
  }
  // 뜻이 달라졌는지는 한 장을 다 쓴 뒤에 묻는다. 줄마다 번갈아 물으면 엔진이 긴 지시문을 매번 새로 읽어 느려진다
  for (const b of it.out.filter(b => b.wait)) {
    const near = own ? polishAround(it.out, b) : '', kind = part.kind === 'said' && !polishWho(b.under) ? 'fact' : part.kind, was = b.res;
    const p = b.edited ? null : await polishSame(judge, kind, near ? { ...b, near } : b, was, people);
    if (polish !== me) return;
    delete b.wait;
    if (p !== null && p >= .5 && b.res === was) { b.probs.push(POLISH_TURNED); polishPaint(me, part); polishWrite(me); polishSummary(me); }
    save();
  }
}
async function polishCall(me, messages, b, { model = polishModel(), temperature = .2, max = Math.min(3000, 300 + tokens(b.text.length) * 3) } = {}) {
  const body = {
    model, stream: false, think: false, messages, max_tokens: max, temperature, seed: 1 + (b.tries || 0), chat_template_kwargs: { enable_thinking: false },  // 뒤쪽은 llama-server 용
    options: { ...(CTX_KNOWN ? { num_ctx: CTX } : {}), ...(THREADS > 0 ? { num_thread: THREADS } : {}), temperature, seed: 1 + (b.tries || 0), num_predict: max }
  };
  const r = await fetch(OLLAMA + '/api/chat', { method: 'POST', signal: me.ctrl.signal, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.text()) || r.statusText);
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return roomReply(j).text;
}
function polishSummary(me) {
  if (polish !== me) return;
  const el = $('polishState'), n = polishDoubts(me.c);
  el.classList.toggle('busy', me.running);
  el.textContent = me.running ? `다듬는 중 · ${Math.floor((Date.now() - me.t0) / 1000)}초` : me.fail ? 'AI 엔진이 답하지 않았어요 · 초안은 저장돼요' : n ? `초안과 나란히 볼 곳 ${n}곳` : '준비됨';
  $('polishAll').disabled = me.running || !POLISH_PARTS.some(p => !polishByCode(p) && polishLeft(me.c.polish.items[p.slot]));
}
function polishLeave() {
  const me = polish;
  if (!me) return;
  if (document.activeElement?.classList?.contains('po-edit')) document.activeElement.blur();
  polish = null;
  me.ctrl.abort();
  if (!me.kept) return;
  polishWrite(me); save();
  currentId = me.c.id; renderList(); renderMsgs();
}

if (typeof document !== 'undefined' && document.getElementById('polishDlg')) {
  $('openPolish').onclick = polishOpen;
  $('polishDone').onclick = () => $('polishDlg').close();
  $('polishAll').onclick = () => POLISH_PARTS.forEach(p => { if (!polishByCode(p)) polishTake(polish, p.slot); });
  $('polishTerms').onchange = () => { state.settings.polishTerms = $('polishTerms').value; save(); };
  $('polishModel').onchange = () => { state.settings.polishModel = $('polishModel').value; save(); };
  $('polishDlg').addEventListener('close', polishLeave);
}
