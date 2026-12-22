// 결과물 자동 검사: 원문 대조(지어낸 값 찾기), 문답조서 줄 정리, 이유문 주문 대조
// 화면과 무관한 순수 함수라 node 에서도 시험할 수 있다.

// 외장 SSD(exFAT)·맥 파일 이름과 일부 추출 글은 한글이 자모로 풀린 NFD 로 온다. 비교 열쇠를 만들 때 NFC 로 모아야
// 같은 글자가 다른 글자로 비교되어 원문에 있는 말을 '지어낸 값'으로 잘못 짚지 않는다.
const squash = s => s.normalize('NFC').replace(/[\s"'“”‘’`.,·:;!?()\[\]「」『』<>-]/g, '');

const SURNAMES = '김이박최정강조윤장임한오서신권황안송류전홍고문양손배백허유남심노하곽성차주우구민진나지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용예봉경사부';
const NOT_NAMES = new Set(['주장', '조사', '진술', '확인', '요청', '사실', '본인', '모두', '측', '자료', '진술서', '확인서', '신고', '답변', '선수', '지도', '당시', '이후', '이전', '인정', '부인', '변명', '해명', '사건', '기관', '문제', '원인', '문서', '임원', '주민', '대상', '사이', '관계', '등', '양측', '전원', '일부', '진술요지', '권리고지']);

// ---- 금액·조항·이름 추출 보조 ----
// 금액 한 덩어리(예: '3억 5,000만 원', '1억2천만', '3.5억', '120,000,000원')를 원 단위 정수로 바꾼다.
const WON_NUM = '\\d[\\d,]*(?:\\.\\d+)?';
const WON_UNIT = '(?:천|백)?(?:조|억|만)|천|백';
const WON_RE = new RegExp(`((?:${WON_NUM}\\s*(?:${WON_UNIT})\\s*)*${WON_NUM}\\s*(?:${WON_UNIT})?)(\\s*원)?`, 'g');
const WON_TOKEN_RE = new RegExp(`(${WON_NUM})\\s*(${WON_UNIT})?`, 'g');
// '원' 바로 뒤에 조사·어미가 와도 금액이고(12억 원이다, 5,000만원을), '3원칙'처럼 낱말이 이어지면 금액이 아니다.
const WON_AFTER_OK = /^(?![가-힣])|^(?:이|을|를|은|는|에|의|으로|도|씩|과|와|까지|부터|짜리|상당|정도|가량|어치|쯤|임|인데)/;
const WON_COUNTER = /^\s*(?:명|건|개|회|배|세|년|일|시간|차례|장|주|%|퍼센트|km|kg)/;
function wonValue(run) {
  let total = 0, cur = 0;
  for (const m of run.matchAll(WON_TOKEN_RE)) {
    const n = parseFloat(m[1].replace(/,/g, ''));
    if (!isFinite(n)) return null;
    const u = m[2] || '';
    const small = u.startsWith('천') ? 1000 : u.startsWith('백') ? 100 : 1;
    const big = /조$/.test(u) ? 1e12 : /억$/.test(u) ? 1e8 : /만$/.test(u) ? 1e4 : 0;
    cur += n * small;
    if (big) { total += cur * big; cur = 0; }
  }
  return Math.round(total + cur);
}
function parseAmounts(t) {
  const out = [];
  for (const m of String(t).matchAll(WON_RE)) {
    const run = m[1];
    const after = t.slice(m.index + m[0].length);
    const won = !!m[2] && WON_AFTER_OK.test(after);
    const units = run.replace(/[\d,.\s]/g, '');
    // 「제23조」의 조는 조(兆) 단위가 아니다. 조는 '원'이 붙을 때만, 억·만은 단위 낱말(명·건…)이 뒤따르지 않을 때 금액으로 본다.
    const big = /[억만]/.test(units) || (/조/.test(units) && won && !/제\s*$/.test(t.slice(0, m.index)));
    if (!won && !(big && !WON_COUNTER.test(after))) continue;
    if (/조/.test(units) && /제\s*$/.test(t.slice(0, m.index))) continue;
    const value = wonValue(run);
    if (value === null || value <= 0) continue;
    out.push({ raw: won ? m[0] : m[1], value });
  }
  // 한글로 쓴 금액: "삼천만 원", "일억 이천만 원"("수천만 원"은 값이 아니다)
  for (const m of String(t).matchAll(/(?<![가-힣]|\d\s?)([일이삼사오육칠팔구십백천만억][일이삼사오육칠팔구십백천만억\s]*[십백천만억])\s*원/g)) {
    if (WON_AFTER_OK.test(t.slice(m.index + m[0].length))) out.push({ raw: m[0], value: sinoValue(m[1]) });
  }
  return out;
}
// ---- 조항 ----
// 조항 사슬: 제N조(의N)(제목) 제N항 제N호 (제)가목. '제5조의 3가지'처럼 수량 표현의 숫자가 '의N'(가지조항)으로 오탐되지 않도록 단위 명사 앞을 배제한다.
const ART_RE = /제\s*(\d+)\s*조(?:\s*의\s*(\d+)(?!\s*(?:가지|개|건|명|회|차|항|호|목|일|월|년|원|배|번)))?(?:\s*\(([^()\n]{1,40})\))?(?:\s*제\s*(\d+)\s*항)?(?:\s*제\s*(\d+)\s*호)?(?:\s*(?:제\s*)?([가나다라마바사아자차카타파하])\s*목(?![가-힣]))?/g;
const LAW_WORD = '법률|법|시행령|시행규칙|규정|규칙|정관|회칙|규약|내규|지침|세칙|요강|강령|기준|조례|훈령|예규';
const LAW_ONLY = new RegExp(`^(?:${LAW_WORD})$`);
const LAW_TOKEN = new RegExp(`([가-힣A-Za-z0-9·ㆍ_]*(?:${LAW_WORD}))\\s*$`);
const LAW_SAME = new RegExp(`(?:^|[^가-힣])(?:같은|동|위|이|그|본|해당|당해|상기)\\s*(?:${LAW_WORD})\\s*$`);
const LAW_NOT = /^(?:방법|불법|위법|적법|편법|수법|해법|문법)$/;
// "관련 규정 제5조"의 '관련'처럼 이름이 아닌 꾸밈말
const LAW_VAGUE = /^(?:관련|관계|상위|내부|현행|적용|근거|등록|기관|소속|아래|다음|각|모든|및|또는|등)$|[은는이가을를의에한된할인와과로]$/;
const CITE_JOIN = /^(?:\s*(?:,|·|\/|~|∼|～|-|및|와|과|또는|내지|부터|까지)\s*)+$/;
const CITE_RANGE_RE = /[~∼～\-]|내지|부터/;
// 규정명 뒤에 붙는 조사·관형절("「규정」상", "「규정」에 규정된", "복무규정의")을 벗겨 규정 귀속을 유지한다.
const LAW_MOD_TAIL = new RegExp(`(?<=」|(?:${LAW_WORD}))(?:\\s*(?:에\\s*(?:규정된|따른|따라|의한|의하여|정한|관한)|에서\\s*(?:정한|규정한)|상|의|중|내의?))+\\s*$`);
const lawWords = s => String(s || '').normalize('NFC').replace(/\.[A-Za-z0-9]{2,5}$/, '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[「」『』·ㆍ・"'“”‘’]/g, '').split(/[\s_,-]+/).filter(w => w && !/^\d+$/.test(w));
// 이름이 같은 규정인지: 낱말 단위 뒤쪽 묶음으로 본다("조사감사규정" = "가상 조사감사규정"). 글자 단위로 자르면 '윤리위원회 규정'이 '위원회 규정'과 맞아 버린다.
function sameLaw(a, b) {
  const x = lawWords(a), y = lawWords(b);
  if (!x.length || !y.length) return false;
  const tail = (p, q) => p.some((_, j) => { const t = p.slice(j).join(''); return t === q.join('') && (j === 0 || (t.length >= 3 && !LAW_ONLY.test(t))); });
  return tail(x, y) || tail(y, x);
}
// 조항 번호 바로 앞 글에서 규정 이름을 읽는다 → { name, at } | { same: true } | null(이름 없음)
function lawBefore(before) {
  const b = before.replace(/(?:\s*\([^()]*\))+\s*$/, '').replace(LAW_MOD_TAIL, '');  // 「규정」 (2026-01-01 시행) 제24조, 「규정」상 제2조
  let m = b.match(/「([^」]{2,60})」\s*$/);
  if (m) return { name: m[1], at: m.index };
  if (LAW_SAME.test(b)) return { same: true };
  m = b.match(LAW_TOKEN);
  if (!m || LAW_NOT.test(m[1])) return null;
  if (!LAW_ONLY.test(m[1])) return { name: m[1], at: m.index };
  const p = b.slice(0, m.index).match(/([가-힣A-Za-z0-9·ㆍ_]+)\s+$/);  // "체육회 정관": 앞 낱말까지가 이름이다
  return p && !LAW_VAGUE.test(p[1]) ? { name: p[1] + ' ' + m[1], at: p.index } : null;
}
// 조문 본문에 실제로 있는 항·호·목. 규정 원문은 항을 ①②③, 호를 "1.", 목을 "가."로 적는다.
function articleItems(body) {
  const items = [], cont = /^[^\n]*\(이어서\)/.test(body);
  let h = cont ? '*' : '', o = '', hasH = false;
  for (const m of body.matchAll(/([①-⑳])|(^|\n|\|)?[^\S\n]*(?<!\d\.?[^\S\n]?)(\d{1,2})[.)](?=\s)|(?:^|\n|\|)\s*([가나다라마바사아자차카타파하])[.)](?=\s)/g)) {
    const dead = /^\s*[.)]?\s*(?:[\[(（<〈]\s*)?삭제\s*(?:[\])）>〉]|[<(〈\[]|\d|\.|\n|$)/.test(body.slice(m.index + m[0].length));
    if (m[1]) { h = String(m[1].charCodeAt(0) - 0x245F); o = ''; hasH = true; if (!dead) items.push({ h, o: '', m: '' }); }
    else if (m[3]) {
      const line = m[2] !== undefined || m.index === 0;
      if (!line && +m[3] !== (+o || 0) + 1) continue;  // 한 줄로 이어 붙은 호는 차례가 맞을 때만 호로 본다
      o = String(+m[3]); if (!dead) items.push({ h, o, m: '' });
    } else if (m[4] && !dead) items.push({ h, o, m: m[4] });
  }
  return { items, hasH };
}
function hasItem(art, c) {
  if (c.h && !c.o && !c.m) return art.items.some(x => x.h === c.h) || (!art.hasH && c.h === '1');  // 항 표시가 없는 조문은 전체가 제1항이다
  return art.items.some(x => (!c.h || x.h === c.h || x.h === '*' || (!art.hasH && c.h === '1')) && (!c.o || x.o === c.o) && (!c.m || x.m === c.m));
}
// 글에서 조항을 모두 찾는다. src(자료 쪽): { laws: 이 글이 어느 규정인지(이름 목록), heads: 조문 머리로 읽을지 }
function parseArticles(t, src) {
  t = String(t);
  const all = [...t.matchAll(ART_RE)], out = [];
  const isHead = m => {
    const from = t.lastIndexOf('\n', m.index) + 1, after = t.slice(m.index + m[0].length);
    return /^[\s|*#]*(?:「[^」\n]*」\s*)?(?:\([^()\n]*\)\s*)?$/.test(t.slice(from, m.index)) && !m[4] && !m[5] && (!!m[3] || /^\s*(?:[①-⑳]|삭제)|^\s+\S|^[^\n]{0,60}\(이어서\)/.test(after));
  };
  const heads = new Set(src ? all.filter(isHead) : []);
  let last = null, prev = null;
  // 「가상 조사감사규정」(이하 "조사규정"이라 한다) → 뒤의 "조사규정 제5조"는 앞 규정이다
  const alias = new Map([...t.matchAll(/「([^」\n]{2,60})」\s*\(\s*이하\s*["“'‘「]?([^"”'’」()\n]{2,30}?)["”'’」]?\s*(?:이?라|\))/g)].map(m => [lawWords(m[2]).join(''), m[1]]));
  for (const [i, m] of all.entries()) {
    const c = { raw: m[0], a: m[1], e: m[2] || '', t: m[3] || '', h: m[4] || '', o: m[5] || '', m: m[6] || '', law: null };
    const line = t.slice(Math.max(t.lastIndexOf('\n', m.index) + 1, m.index - 90), m.index);
    const law = lawBefore(line);
    const gap = prev ? t.slice(prev.end, m.index) : '';
    if (law?.name) law.name = alias.get(lawWords(law.name).join('')) || law.name;
    if (law?.name) { c.law = law.name; c.raw = t.slice(m.index - line.length + law.at, m.index + m[0].length); }
    else if (law?.same) c.law = last;
    else if (prev && CITE_JOIN.test(gap)) c.law = prev.law;
    if (law?.name) last = law.name;
    // 결과물 쪽 범위 인용("제1조~제4조", "제1조부터 제4조까지", "제1조 내지 제4조")의 중간 조문(제2조, 제3조)을 같은 규정 귀속으로 전개한다.
    if (!src && prev && CITE_JOIN.test(gap) && CITE_RANGE_RE.test(gap) && !prev.e && !c.e && c.law && prev.law && sameLaw(c.law, prev.law)) {
      const n1 = +prev.a, n2 = +c.a;
      if (n2 - n1 > 1 && n2 - n1 <= 30) {
        for (let k = n1 + 1; k < n2; k++) {
          out.push({ raw: `「${c.law}」 제${k}조`, a: String(k), e: '', t: '', h: '', o: '', m: '', law: c.law });
        }
      }
    }
    prev = { law: c.law, end: m.index + m[0].length, a: c.a, e: c.e };
    if (heads.has(m)) {
      const nextHead = all.slice(i + 1).find(x => heads.has(x));
      let body = t.slice(m.index + m[0].length, nextHead ? t.lastIndexOf('\n', nextHead.index) + 1 || nextHead.index : t.length);
      const stop = body.search(/\n\s*(?:제\s*\d+\s*[장절관편]\s|부\s*칙|\[?\s*별\s*[표지]\s*\d)/);
      if (stop >= 0) body = body.slice(0, stop);
      if (/^\s*(?:[\[(（<〈]\s*)?삭제\s*(?:[\])）>〉]|[<(〈\[]|\d|\.|\n|$)/.test(body) || /^\s*삭제\s*$/.test(c.t)) c.dead = true;
      c.art = articleItems(body);
      c.laws = law?.name ? [law.name] : src.laws || [];
    } else if (src) {
      // 본문 속 인용은 '제2항, 제3항'처럼 뒤에 나열된 항·호도 같은 조의 것으로 본다
      c.hs = new Set(c.h ? [c.h] : []); c.os = new Set(c.o ? [c.o] : []); c.ms = new Set(c.m ? [c.m] : []);
      const nxt = all[i + 1] ? all[i + 1].index : t.length;
      let tail = t.slice(prev.end, Math.min(nxt, prev.end + 60));
      const stop = tail.search(/[.!?。]\s|\n/);
      if (stop >= 0) tail = tail.slice(0, stop);
      for (const x of tail.matchAll(/제\s*(\d+)\s*(항|호)/g)) (x[2] === '항' ? c.hs : c.os).add(x[1]);
    }
    out.push(c);
  }
  return out;
}
// 자료가 규정 원문이면 그 규정의 이름(파일 이름과 첫머리 제목)
function lawsOf(name, text) {
  const top = String(text).split('\n').map(l => l.trim()).filter(Boolean).slice(0, 5);
  const heads = top.flatMap(l => [l.replace(/「[^」]*」/g, ' '), ...[...l.matchAll(/「([^」]+)」/g)].map(m => m[1])]).map(l => lawWords(l).join(' '));
  return [lawWords(name).join(' '), ...heads].filter(x => x.length <= 50 && new RegExp(`(?:${LAW_WORD})$`).test(x) && !LAW_ONLY.test(x));
}
const ART_NOT_TITLE = /\d|이하|시행|개정|신설|삭제|참조|전문|본문|단서|생략/;
function articleFound(c, chains, flat, loose) {
  return chains.some(s => {
    if (s.a !== c.a || s.e !== c.e) return false;
    if (s.art) {
      if (s.dead || (c.law && s.laws.length && !s.laws.some(n => sameLaw(n, c.law)))) return false;
      if (c.t && s.t && !ART_NOT_TITLE.test(c.t) && !sharesPair(c.t, s.t)) return false;  // 제24조(인권침해)인데 실제 제목은 (회계부정)
      return (!c.h && !c.o && !c.m) || hasItem(s.art, c);
    }
    if (c.law && (s.law ? !sameLaw(s.law, c.law) : !loose && !flat.includes(lawWords(c.law).join('')))) return false;
    return (!c.h || s.hs.has(c.h)) && (!c.o || s.os.has(c.o)) && (!c.m || s.ms.has(c.m));
  });
}
const sharesPair = (a, b) => { const x = squash(a), y = squash(b); for (let i = 0; i < x.length - 1; i++) if (y.includes(x.slice(i, i + 2))) return true; return x.length < 2; };

// ---- 이름 ----
// 성씨 + 두 글자(복성은 + 한두 글자)이고, 뒤 글자가 이름에 실제로 쓰이는 글자일 때만 이름으로 본다(노트북·조합원·사정들은 여기서 걸러진다).
// 그래도 남는 일반 낱말(변호사·지도자 …)은 목록으로 뺀다. 한 글자 이름과 드문 글자를 쓴 이름은 놓칠 수 있다.
const NAME_CHARS = new Set('가간강개건겸경계고곤관광교구국권규균근금기길나낙난남내녀년노누늘다단달담대덕도동두득라락란람랑래량려련렬령례로록룡루류률리린림마만말매맹명모목몽무묵문미민바박반방배백범별병보복봄봉비빈빛사산삼상새샘샛서석선설섭성세소손솔송솜수숙순술슬승시식신실아안애양언업여연열엽영예오옥온완요용우욱운울웅원월위유윤율은을음의이익인일임잎자장재전정제조종주준중즈지진집찬참창채천철청초총춘충치칠태택판평표풍필하학한해향허헌혁현협형혜호홍화환황회효후훈휘휴흥희힘');
const COMPOUND = '남궁|황보|제갈|선우|독고|사공';
const NAME_END_NOT = /[관장회실록처청과팀측항부소문직에로도와게히까씩만국]$/;
const NAME_COMMON = new Set(('이야기 이메일 이력서 이사회 이용자 공무원 사용자 사업자 사무실 사무소 구체적 기본적 전반적 일반적 정기적 주기적 조직도 소속원 정규직 한국어 모든 전체 전혀 정말 ' +
  '변호사 노무사 조사원 감사원 사무원 지도자 지원자 지도사 주무사 기술사 기술자 기록자 신고자 신청자 신청인 신고서 신청서 진정서 진정인 고소인 고발인 고발자 고소서 변호인 사유서 주문서 조정서 기안서 지시서 경위서 성명서 추천서 추천인 전문서 공문서 지원서 ' +
  '연구자 연구원 구성원 제보자 주최자 안내원 안전원 전문가 전문의 이해자 임차인 임대인 주관자 진행자 유권자 한국인 현장인 조사자 지난해 전년도 구매자 소유자 소유주 성희롱 ' +
  '배우자 보호자 장애인 정치인 경영인 경영자 경기인 연예인 연장자 선임자 심사자 심사원 심의원 조력자 권리자 의무자 공여자 유족인 신임자 전임자 전달자 지정인 지정자 나머지 조사서 서명서 조치서 이유서 고지서 안내서 예산서 정산서 정산인 정산자 허가서 이행자 이행서 유의사 주의사 전화기 기념일 한마디 임직원 기록명 기관명 사건명 문서명 유형명 소명서 신고일 진술자 소제목 소주제 이미지 문자열 기준선 선택자 최소량 최상위 하여서 여기서 권한임').split(' '));
// '진술이'·'인정한'처럼 두 글자 낱말에 조사·어미가 붙은 꼴은 이름이 아니다
const isName = n => !(NOT_NAMES.has(n.slice(0, 2)) && /[의은는이가을를에과와도한할된됨함임]$/.test(n)) && (n.length === 3 || (n.length === 4 && new RegExp(`^(?:${COMPOUND})`).test(n))) && SURNAMES.includes(n[0]) &&
  [...n.slice(new RegExp(`^(?:${COMPOUND})`).test(n) ? 2 : 1)].every(ch => NAME_CHARS.has(ch)) && !NAME_END_NOT.test(n) && !NAME_COMMON.has(n) && !NOT_NAMES.has(n) && !GENERIC.has(n);
const PERSON_WORD = '신고인|피신고인|참고인|피해자|관계인|진술인|목격자|증인|가해자|피진정인|진정인|작성자|담당자|참석자';
const PERSON_TITLE = '선수|코치|감독|회장|사무처장|사무국장|위원장|팀장|과장|부장|차장|국장|실장|센터장|이사|주무관|사원|주임|대리|간사|교수|씨';
function findNames(t) {
  const out = [], add = n => { if (n.length === 4 && /[은는이가을를의]$/.test(n)) n = n.slice(0, 3); if (isName(n)) out.push(n); };
  // '사라지는·강요하는'처럼 동사가 '는'과 만난 꼴은 빼고 본다(그 이름이 다른 조사나 직함과 함께 나오면 거기서 잡힌다)
  for (const m of t.matchAll(/(?<![가-힣])([가-힣]{3,4})(이|가|은|는|을|를|에게|의|께서)(?![가-힣])/g)) if (m[2] !== '는' || !/[하지리되키치기려]$/.test(m[1])) add(m[1]);
  for (const m of t.matchAll(new RegExp(`(?<![가-힣])([가-힣]{3,4})\\s*(?=(?:${PERSON_TITLE})(?:[은는이가을를의에도와과께]|[^가-힣]|$))`, 'g'))) add(m[1]);
  for (const m of t.matchAll(new RegExp(`(?:${PERSON_WORD})\\s*[:：]?\\s*([가-힣]{3,4}(?:\\s*[,·]\\s*[가-힣]{3,4})*)(?=[\\s(,.)]|$)`, 'g'))) m[1].split(/\s*[,·]\s*/).forEach(add);
  return out;
}

// ---- 날짜·시각·수량 ----
const SINO = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9, 십: 10, 백: 100, 천: 1000 };
function sinoValue(s) {  // '삼천오백만' → 35000000
  let total = 0, sec = 0, d = 0;
  for (const ch of s.replace(/\s/g, '')) {
    if (ch === '만' || ch === '억') { total += (sec + d || 1) * (ch === '만' ? 1e4 : 1e8); sec = d = 0; }
    else if (SINO[ch] >= 10) { sec += (d || 1) * SINO[ch]; d = 0; }
    else d = SINO[ch];
  }
  return total + sec + d;
}
const NATIVE = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9 };
for (const [w, v] of Object.entries({ 열: 10, 스물: 20, 서른: 30 })) { for (const [a, b] of Object.entries(NATIVE).slice(0, 9)) NATIVE[w + a] = v + b; NATIVE[w] = v; }
NATIVE['스무'] = 20;
// 단위가 달라도 같은 값: 3차례 = 3회, 두 달 = 2개월, 세 사람 = 3명
const UNIT = { 살: '세', 사람: '명', 인: '명', 차례: '회', 번: '회', 달: '개월', 퍼센트: '%', 프로: '%' };
const UNITS = '개월|사람|차례|시간|퍼센트|프로|%|세|살|명|인|회|번|주|달|년|일|분|건|장|배';
// 단위 뒤에 조사·어미만 이어질 때 수량이다(2회의 폭언 ○, 2회의실 ×)
const COUNT_TAIL = /^(?:간|여|가량|정도|이상|이하|미만|초과|동안|쯤|경|씩|만|당|마다|짜리|뒤|후|전|내|중|자|도)*(?:이|가|은|는|을|를|의|에|에서|로|으로|과|와|도|부터|까지|만에|만|이나|이다|이며|이고|이었다|였다|이었고|였고|이었으며|였으며|임|인|인데|이라고|라고|이라는|이라|라는|에는|에도|보다|뿐|뿐이다|에서는|에게)?$/;
const COUNT_RE = new RegExp(`(?<![\\d.,:/A-Za-z-]|제\\s?)(?:(\\d[\\d,]*)\\s*[~∼～]\\s*)?(\\d[\\d,]*(?:\\.\\d+)?)\\s*([만천백])?\\s*(${UNITS})([가-힣]*)`, 'g');
const NATIVE_RE = new RegExp(`(?<![가-힣])(${Object.keys(NATIVE).sort((a, b) => b.length - a.length).join('|')})\\s*(개월|사람|차례|시간|명|회|번|주|달|건|장|살|배)([가-힣]*)`, 'g');
const TIME_RE = /(?:(오전|오후|밤|저녁|새벽|아침|낮)\s*)?(?<![\d:.])(\d{1,2})(?::(\d{2})(?!\d)|\s*시(?:\s*(\d{1,2})\s*분|\s*(반)(?=에|부터|까지|쯤|경|이|[^가-힣]|$))?(?=(?:경|쯤|께|무렵|정각|부터|까지|에|이|가|로|의(?!원|회)|은|는|를|와|과|였|임)|[^가-힣]|$))(\s*(?:경|쯤|무렵|께))?/g;
function clock(ampm, h, m) {
  h = +h; m = +(m || 0);
  if (h > 24 || m > 59) return null;
  const sure = !!ampm || h > 12 || h === 0;
  if (/오후|저녁|낮/.test(ampm || '') && h < 12) h += 12;
  if (ampm === '밤') h = h === 12 ? 0 : h >= 6 && h < 12 ? h + 12 : h;
  if (/오전|새벽/.test(ampm || '') && h === 12) h = 0;
  return { min: (h % 24) * 60 + m, sure };
}

// 문서에서 검사할 값(날짜·시각·금액·수량·조항·규정명·인용·이름·기관)을 뽑는다.
// src=true 는 자료 쪽: 대조에 쓸 값이라 관용 표현("한 번")과 단위 없는 표 칸 숫자까지 넓게 모은다. 결과물 쪽은 값이 분명한 것만 본다.
// 작은따옴표·겹낫표로 따온 말. 강조나 이름에도 쓰는 기호라, 말을 옮기는 토씨와 동사(…'라고 말하였다)가 뒤따르는 것만 본다
const SINGLE_QUOTE = /(?<![A-Za-z0-9])(?:'([^'"“”‘’\n]{3,})'|‘([^'"“”‘’\n]{3,})’|『([^『』\n]{3,})』)\s?(?:이?라고|이?라며|이?라는|하고|고|며|는)(?=\s)([^.!?\n]{0,24})/g;
const SPEECH_VERB = /말|발언|진술|소리|외[쳤치]|욕|폭언|답|지시|요구|통보|기재|적[혔었힌]|언급|주장|고함|물었|했|하였|하며|하면서|들[었은]|협박|신고/;
const NAMING_VERB = /^\s*(?:한다|하고|부르|칭|정의|규정|분류|판단|보[았인]|평가|이름)/;
function singleQuotes(text) {
  const line = text.replace(/["“][^"”\n]*["”]/g, m => ' '.repeat(m.length));  // 큰따옴표 안의 작은따옴표는 원문의 것이다
  return [...line.matchAll(SINGLE_QUOTE)].filter(m => squash(m[1] || m[2] || m[3]).length >= 4 && SPEECH_VERB.test(m[4]) && !NAMING_VERB.test(m[4]) && !/이하\s*$/.test(line.slice(Math.max(0, m.index - 5), m.index)))
    .map(m => ({ quote: m[1] || m[2] || m[3], raw: m[0].match(/^(?:'[^']*'|‘[^’]*’|『[^』]*』)/)[0] }));
}
// 말을 옮긴 작은따옴표는 큰따옴표로 바꿔, 원문 대조·복원을 큰따옴표와 똑같이 받게 한다
function spokenToDouble(text) {
  return String(text || '').split('\n').map(l => singleQuotes(l).reduce((s, q) => s.replace(q.raw, () => `"${q.quote}"`), l)).join('\n');
}
function extractFacts(text, src = false) {
  const facts = [];
  const add = (kind, raw, key, extra) => facts.push({ kind, raw: raw.trim(), key, ...extra });
  let t = text.normalize('NFC').replace(/\[[^\]]*확인[^\]]*\]/g, ' ');  // 한글 범위 정규식이 NFD 글을 놓치지 않게  // [확인 필요] 같은 표시는 제외
  const whole = t;
  const cut = (re, f) => { t = t.replace(re, (...a) => (f(...a) === false ? a[0] : ' ')); };
  // 2026. 3. 4. = 2026-03-04 = 2026.03.04 = 2026/3/4 = 2026년 3월 4일. 시각보다 먼저 떼어야 "2026-01-01 시행"을 01시로 읽지 않는다
  cut(/(?<!\d)(\d{4})\s*[.년/-]\s*(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?!\d|명|건|개|원)\s*[.일]?(?:\s*(?:부터|[~∼～-])\s*(\d{1,2})(?:\s*일|\.(?!\s*\d)))?/g, (m, y, mo, d, d2) => {
    if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return false;
    add('날짜', m, `d:${+y}-${+mo}-${+d}`);
    if (d2) add('날짜', m, `d:${+y}-${+mo}-${+d2}`);  // "11월 3일부터 5일까지"
  });
  cut(/(\d{1,2})\s*월\s*(\d{1,2})\s*일(?:\s*(?:부터|~|∼|-|,|및)\s*(\d{1,2})\s*일)?/g, (m, mo, d, d2) => { add('날짜', d2 ? `${mo}월 ${d}일` : m, `md:${+mo}-${+d}`); if (d2) add('날짜', m, `md:${+mo}-${+d2}`); });
  for (const m of t.matchAll(/(^|[^\d.])(\d{1,2})\.\s?(\d{1,2})\.(?!\s*\d)/g)) if (+m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31 && (src || /\.\s/.test(m[0]))) add('날짜', `${m[2]}. ${m[3]}.`, `md:${+m[2]}-${+m[3]}`);
  cut(/(?<!\d)(\d{4})\s*년\s*(\d{1,2})\s*월/g, (m, y, mo) => add('날짜', m, `ym:${+y}-${+mo}`));
  cut(/(?<!\d)(\d{4})\s*년(?:도)?/g, (m, y) => add('날짜', m, `y:${+y}`));
  cut(/(?<![\d.])(\d{1,2})월(?!\s*\d)/g, (m, mo) => (+mo >= 1 && +mo <= 12 ? add('날짜', m, `mo:${+mo}`) : false));
  cut(TIME_RE, (m, ap, h, mm, mi, half, about) => { const c = clock(ap, h, mm || mi || (half ? 30 : 0)); if (!c) return false; add('시각', m, 't:' + c.min + (c.sure ? '' : '?'), { clock: c, about: !!about }); });
  // 금액은 표기가 아니라 원 단위 정수 값으로 비교한다(1억 2,000만 원 = 120,000,000원 = 1.2억 = 일억 이천만 원).
  for (const a of parseAmounts(t)) add('금액', a.raw, 'w:' + a.value);
  for (const m of t.matchAll(COUNT_RE)) {
    const unit = UNIT[m[4]] || m[4], num = parseFloat(m[2].replace(/,/g, '')) * ({ 만: 1e4, 천: 1e3, 백: 100 }[m[3]] || 1);
    if (!COUNT_TAIL.test(m[5]) || (m[4] === '분' && /^의/.test(m[5]))) continue;
    if (!src && /^(?:인|번|장)$/.test(m[4])) continue;  // "5번 항목", "2장"은 결과물에서는 수량인지 알기 어렵다
    if (m[1]) add('수치', m[1] + m[4], `n:${parseFloat(m[1].replace(/,/g, ''))}${unit}`);
    add('수치', m[0].slice(0, m[0].length - m[5].length), `n:${num}${unit}`, { tail: m[5] + t.slice(m.index + m[0].length, m.index + m[0].length + 6) });
  }
  for (const m of t.matchAll(NATIVE_RE)) {
    if (!COUNT_TAIL.test(m[3])) continue;
    // 결과물의 "두 사람은", "한 번 더", "한 명도"는 세어 보고 쓴 값이 아니라 관용 표현이다
    if (!src && (m[2] === '사람' || (m[1] === '한' && !/차례|회/.test(m[2])) || /^도/.test(m[3]))) continue;
    add('수치', m[0].slice(0, m[0].length - m[3].length), `n:${NATIVE[m[1]]}${UNIT[m[2]] || m[2]}`, { tail: m[3] });
  }
  // 자료의 표 칸·항목 값에는 단위가 따로 적힌다("인원 | 5", "금액: 650,000")
  if (src) for (const m of t.matchAll(/(?:^|[|:：\t]|\n)[^\S\n]*(\d[\d,]*(?:\.\d+)?)(?=[^\S\n]*(?:[|\t\n]|$))|(?<![\d.,])(\d{1,3}(?:,\d{3})+)(?![\d,]|\s*[가-힣])/g)) add('숫자', m[0], 'b:' + parseFloat((m[1] || m[2]).replace(/,/g, '')));
  // 조·항·호·목은 사슬 전체를 비교한다(제3조 제2항 제1호). 사슬 일부만 맞는 인용은 지어낸 값이다.
  if (!src) for (const c of parseArticles(whole)) add('조항', c.raw, 'r:' + squash((c.law || '') + `제${c.a}조의${c.e}/${c.t}/${c.h}/${c.o}/${c.m}`), { chain: c });
  if (!src) for (const n of findNames(whole)) add('이름', n, 's:' + n);
  for (const m of whole.matchAll(/「([^」]+)」/g)) add('규정명', m[0], 's:' + squash(m[1]));
  for (const m of whole.matchAll(/["“]([^"”\n]{4,})["”]/g)) {
    // 따옴표 짝이 엇갈려 잡힌 '인용 사이 조각'(예: "고 했으나, 박가명 선수는")은 건너뛴다
    if (/이하\s*$/.test(whole.slice(Math.max(0, m.index - 5), m.index))) continue;  // (이하 "이 사건 회의"라 한다)는 줄임말을 정한 것이다
    if (/\|/.test(m[1])) continue;  // 표 칸을 가로질러 잡힌 조각은 발언이 아니다
    if (/^\s*(?:고|라고|이라고|며|면서|와|과)\s/.test(m[1]) || /\s\S*(?:는|은|이|가|를|을|에서|에게)\s*$/.test(m[1]) && /,/.test(m[1])) continue;
    add('인용', m[0], 's:' + squash(m[1]));
  }
  if (!src) for (const q of singleQuotes(whole)) add('인용', q.raw, 's:' + squash(q.quote));
  for (const m of whole.matchAll(/(?:주식회사\s*)?[가-힣A-Za-z0-9]{2,}(?:연맹|협회|체육회|센터|위원회|재단|공사|구청|시청|학교|주식회사)(?![가-힣])/g)) add('기관', m[0], 's:' + squash(m[0]));
  return facts;
}

const GENERIC = new Set(['신고인', '피신고인', '참고인', '피해자', '관계인', '진술인', '귀하', '동료', '해당', '같은', '당시', '심의위원회']);

// 결과물(output)의 값이 자료(sources: 글 또는 { name, text, law }) 안에 있는지 확인한다.
// opts: { articles: 규정 보관함에서 찾은 조문 [{ reg, text }](조항 확인에만 쓴다), names: 등록된 규정 이름, looseLaw: 자료에 규정 이름이 없어도 조 번호가 같으면 인정 }
function verifyFacts(output, sources, fixedText = '', opts = {}) {
  const docs = [...sources, ...(Array.isArray(fixedText) ? fixedText : [fixedText])].map(s => (typeof s === 'string' ? { name: '', text: s } : s)).filter(s => s && s.text);
  const src = docs.map(d => d.text).join('\n');
  const flat = squash([src, ...docs.map(d => d.law || ''), ...(opts.names || []), ...(opts.articles || []).map(a => a.reg)].join('\n'));
  const all = extractFacts(src, true), keys = new Set(all.map(f => f.key));
  const dates = [...keys].filter(k => /^d:/.test(k)).map(k => k.slice(2).split('-').map(Number));
  const mds = dates.map(([, m, d]) => [m, d]).concat([...keys].filter(k => /^md:/.test(k)).map(k => k.slice(3).split('-').map(Number)));
  const months = new Set([...mds.map(([m]) => m), ...[...keys].filter(k => /^(?:ym|mo):/.test(k)).map(k => +k.match(/\d+$/)[0])]);
  const clocks = all.filter(f => f.clock).map(f => f.clock);
  // 두 날짜·시각의 차이를 계산해 쓴 값("3시간 뒤", "5일 만에")은 자료의 날짜·시각으로 다시 계산해 본다
  const gap = (list, f) => list.some((a, i) => list.some((b, j) => j > i && f(Math.abs(a - b))));
  const days = () => [...new Set(dates.map(([y, m, d]) => Date.UTC(y, m - 1, d) / 864e5))].slice(0, 60);
  // "14시경"은 14:20도 맞지만 "14:30경"은 14:00과 다르다
  const near = (c, o) => { const day = c.sure && o.sure ? 1440 : 720, d = (((c.min - o.min) % day) + day) % day; return o.min % 60 ? Math.min(d, day - d) <= 10 : d < 60; };
  const testers = {
    d: v => { const [y, m, d] = v.split('-').map(Number); return (keys.has(`md:${m}-${d}`) && (dates.some(x => x[0] === y) || keys.has('y:' + y))); },  // 자료에 연도 없이 "5. 15."로만 적힌 날짜
    md: v => dates.some(([, m, d]) => `${m}-${d}` === v),
    ym: v => { const [y, m] = v.split('-').map(Number); return dates.some(x => x[0] === y && x[1] === m) || (dates.some(x => x[0] === y) && months.has(m)); },
    y: v => dates.some(x => x[0] === +v) || [...keys].some(k => k.startsWith(`ym:${v}-`)) || flat.includes(v),
    mo: v => months.has(+v),
    t: (_, f) => clocks.some(c => (c.min === f.clock.min) || ((!c.sure || !f.clock.sure) && c.min % 720 === f.clock.min % 720) || (f.about && near(c, f.clock))),
    w: v => keys.has('b:' + v),
    n: (v, f) => {
      const n = parseFloat(v), unit = v.replace(/^[\d.]+/, ''), tail = f.tail || '';
      if (keys.has('b:' + n) && !/^(?:일|년|개월|시간|분|주)$/.test(unit) && (unit !== '회' || /횟수|회수/.test(flat))) return true;
      if (unit === '일' && !/^(?:간|동안)/.test(tail) && mds.some(([, d]) => d === n)) return true;  // "5일부터 7일까지"의 7일
      if (unit === '일') return /^\s*(?:간|동안|뒤|후|전|만에|지나|경과)/.test(tail) && gap(days(), x => x === n || (/^\s*(?:간|동안)/.test(tail) && x + 1 === n));
      if (unit === '시간') return /^\s*(?:간|가량|정도|동안|뒤|후|전|만에|지나|경과)/.test(tail) && gap(clocks.map(c => c.min).slice(0, 80), x => Math.abs(x - n * 60) <= 20);
      return false;
    },
  };
  let chains = null;
  const seen = new Set(), ok = [], missing = [];
  for (const f of extractFacts(output)) {
    if (seen.has(f.kind + f.key) || GENERIC.has(f.raw)) continue;
    seen.add(f.kind + f.key);
    const [, type, v] = f.key.match(/^(\w+):([^]*)$/);
    let found;
    if (type === 'r') {
      if (!chains) chains = docs.flatMap(d => parseArticles(d.text.normalize('NFC'), { laws: d.law ? [d.law] : lawsOf(d.name, d.text) }))
        .concat((opts.articles || []).flatMap(a => parseArticles(a.text.normalize('NFC'), { laws: [a.reg] })));
      found = articleFound(f.chain, chains, flat, opts.looseLaw);
    } else if (type === 's') found = flat.includes(v);
    else found = keys.has(f.key) || testers[type](v, f);
    (found ? ok : missing).push(f);
  }
  return { checked: ok.length + missing.length, missing };
}

// "문1." "문 2)" "Q3:" 처럼 붙은 질문 번호만 뗀다. "문 5. 14. 훈련…"처럼 번호 뒤에 「숫자.」가 하나만 이어지면 날짜(월. 일.)로 보고 그대로 둔다.
// 스킬 형식 번호를 붙인 뒤의 날짜(「문 3. 5. 14.」 「문 3. 2026. 5. 14.」)는 「숫자.」가 둘 이상 이어지므로 번호만 뗀다(되풀이해도 같은 결과).
const stripNo = rest => {
  // 「3.5억」「10:30」처럼 숫자에 바로 붙은 소수점·시각 구분 기호는 번호가 아니라 값의 일부이므로 떼지 않는다.
  const m = rest.match(/^\s*\d{1,3}\s*([.:)])(?!\d)\s*/);
  if (m) {
    const after = rest.slice(m[0].length);
    const groups = ((after.match(/^(?:\d{1,4}\s*\.\s*)+/) || [''])[0].match(/\d{1,4}\s*\./g) || []).length;
    if (m[1] !== '.' || groups !== 1) rest = after;
  }
  return rest.replace(/^\s*[.:]\s*/, '').trim();
};

// 문답조서 줄 규칙 정리: [소주제] / 문 … / 답, 빈 줄은 소주제 사이에만
function formatQA(text) {
  const fix = body => {
    const out = [];
    const lines = body.split('\n').map(l => l.replace(/\s+$/, ''));
    for (let i = 0; i < lines.length; i++) {
      let l = lines[i].trim();
      if (!l) continue;
      l = l.replace(/^\*\*(.+)\*\*$/, '$1');
      // 소형 모델이 "문"을 빠뜨린 질문 줄(앞 줄이 "답"이고 질문 어미로 끝남)은 질문으로 본다
      if (/^답/.test(out[out.length - 1] || '') && !/^(문|답|Q|A|\[)/.test(l) && /(나요|가요|까|세요|십시오|바랍니다|인가|있나|했나|였나|어떤가)[.?]?$/.test(l)) l = '문 ' + l;
      let m;
      if ((m = l.match(/^\[(.+)\]$/)) || (m = l.match(/^#{1,6}\s*(?:\[I\d+\]\s*)?(.+)$/))) {
        if (out.length) out.push('');
        out.push(`[${m[1].trim()}]`);
      } else if ((m = l.match(/^(?:\d+[.)]\s*)?(?:문|Q)(?=$|[\s\d.:)])(.*)$/))) {
        out.push('문 ' + stripNo(m[1]));
        const next = lines.slice(i + 1).map(x => x.trim()).find(x => x);
        if (!next || !/^(?:답|A)(?=$|[\s.:)\d])/.test(next)) out.push('답');
      } else if ((m = l.match(/^(?:답|A)(?=$|[\s\d.:)])(.*)$/))) {
        const rest = stripNo(m[1]);
        out.push(rest ? '답 ' + rest : '답');
      } else {
        out.push(l);
      }
    }
    return out.join('\n');
  };
  if (/```/.test(text)) return text.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, body) => '```text\n' + fix(body) + '\n```');
  return '```text\n' + fix(text) + '\n```';
}

// 문답조서 조립: 고정 앞부분 + AI가 쓴 사건별 부분 + 고정 뒷부분
// AI가 고정 부분(조사 개시·인적사항·마무리)을 또 썼으면 그 소주제는 버린다
function assembleQA(head, body, tail) {
  const blocks = [...body.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map(m => m[1]);  // 쟁점별로 나뉜 코드블록을 모두 모은다
  const inner = blocks.length ? blocks.join('\n\n') : body;
  const kept = [];
  let skip = false;
  for (const line of inner.split('\n')) {
    const h = line.trim().match(/^\[(.+)\]$/) || line.trim().match(/^#{1,6}\s*(?:\[I\d+\]\s*)?(.+)$/);  // 스킬 형식 제목도 소주제
    if (h) skip = /조사\s*개시|권리|인적\s*사항|마무리/.test(h[1]);
    if (!skip) kept.push(line);
  }
  return formatQA('```text\n' + [head, kept.join('\n'), tail].filter(s => s && s.trim()).join('\n\n') + '\n```');
}

// 문답조서를 동봉 스킬(kr-investigator-skills statement-qa-designer) 형식으로 바꾼다. formatQA 결과를 받는다.
// [소주제] → #### 소주제, [쟁점 1: …]·[신고 요지 1: …] → #### [I1] 쟁점 1: …, 문 … → 문 1. …(문서 전체 연번), 답 → 답 :
// 기관 양식(.hwpx)으로 내보낼 때는 서버(hwpx.qa_for_form)가 번호·「:」·[I1]을 떼어 원래 서식으로 되돌린다.
function toSkillQA(text) {
  let n = 0;
  const conv = body => body.split('\n').map(line => {
    const l = line.trim();
    let m;
    if ((m = l.match(/^\[(.+)\]$/))) {
      const t = m[1].trim();
      const id = t.match(/^(?:신고\s*요지|쟁점)\s*(\d+)(?=\s|[:：.)]|$)/);
      return '#### ' + (id ? `[I${id[1]}] ` : '') + t;
    }
    if ((m = l.match(/^문\s+(.+)$/))) return `문 ${++n}. ${m[1]}`;
    if (l === '답') return '답 :';
    if ((m = l.match(/^답\s+(.+)$/))) return '답 : ' + m[1];
    return line;
  }).join('\n');
  if (/```/.test(text)) return text.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, body) => '```text\n' + conv(body) + '```');
  return conv(text);
}

// 이유문 "신고취지"·"확인된 사실"·"결정 이유" 각 절의 가·나·다 항목 번호를 차례대로 다시 매긴다
// (표준 결정 이유서 양식을 지원하며, 번호 빠진 "종합 판단"도 고침)
function fixReasonLabels(text) {
  const LETTERS = '가나다라마바사아자차카타파하';
  return text.split(/\n(?=■ )/).map(part => {
    let inSection = false, n = 0;
    return part.split('\n').map(line => {
      if (/^\s*(?:1\.\s*신고취지|2\.\s*확인된\s*사실|(?:3\.\s*)?결정\s*이유)\s*$/.test(line)) { inSection = true; n = 0; return line; }
      if (/^\s*(?:Ⅳ\.\s*결정일|Ⅴ\.)/.test(line)) inSection = false;
      if (!inSection) return line;
      const m = line.match(/^\s*(?:[가-하]|\([^)]{1,12}\))\s*\.\s*(.*)$/);
      if (m) return `${LETTERS[n++] || '하'}. ${m[1]}`;
      if (/^\s*종합\s*판단\s*$/.test(line)) return `${LETTERS[n++] || '하'}. 종합 판단`;
      return line;
    }).join('\n');
  }).join('\n');
}

// 결정문의 주문(또는 조사결과보고서의 조치사항 요청 문장)을 꺼낸다
function extractOrder(text) {
  const norm = String(text || '').normalize('NFC');
  const m = norm.match(/(?:^|\n)\s*(?:[ⅡⅢ]\.\s*)?(?:결정\s*\(\s*주문\s*\)|주\s*문)\s*\n([\s\S]*?)(?=\n\s*(?:[ⅢⅣ]\.|이\s*유\s*\n|이유\s*$|1\.\s*신고취지|신고취지))/m);
  if (m) return m[1].trim();
  // 조사결과보고서 원문일 때: '2. 조치사항' 또는 '=== 조치사항 ==='에서 최종 조치 요청 문장(들)을 꺼낸다
  const mr = norm.match(/(?:^|\n)\s*(?:2\.\s*조치사항|===+\s*조치사항\s*===+)\s*\n([\s\S]*?)(?=\n\s*(?:Ⅵ\.|===+\s*검토\s*의견|※\s*징계\s*수위\s*의견)|$)/m);
  if (!mr) return null;
  const block = mr[1].trim();
  const req = [...block.matchAll(/따라서[^\n]*(?:요청함|요구함|기각함|각하함)[^\n]*/g)].map(x => x[0].trim());
  return (req.length ? req.join('\n') : block).trim() || null;
}

// 글자 두 개 묶음 기준 유사도(0~1)
function similarity(a, b) {
  const grams = s => { const g = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); g.set(k, (g.get(k) || 0) + 1); } return g; };
  const A = grams(squash(a)), B = grams(squash(b));
  let inter = 0, total = 0;
  for (const [k, n] of A) { inter += Math.min(n, B.get(k) || 0); total += n; }
  for (const n of B.values()) total += n;
  return total ? 2 * inter / total : 0;
}

// 이유문 각 부분의 주문이 결정문 주문과 같은지(수신자 표현 차이는 허용)
function checkOrder(output, sources) {
  const original = sources.map(extractOrder).find(Boolean);
  if (!original) return null;
  const results = [];
  for (const part of output.split(/\n(?=■ )/)) {
    const got = extractOrder(part);
    if (!got) continue;
    const label = (part.match(/^■\s*(.+)/) || [])[1] || '이유문';
    // "귀하"와 "피신고인 ○○○"는 같은 대상으로 보고 비교
    const norm = s => s.replace(/피신고인\s*[가-힣]{2,4}/g, '귀하').replace(/피신고인/g, '귀하');
    results.push({ label, score: similarity(norm(original), norm(got)), got });
  }
  return { original, results };
}

// 내보내기는 아래에서 한 번에 모아 화면과 node의 함수 구성을 같게 유지한다.

// 설계 메모를 "#### 제목" 단위로 자른다. 코드블록 표시는 지우고, merge(정규식)에 걸리는 제목의 부분은
// 바로 앞 부분 뒤에 붙인다(소형 모델이 상담·진료를 별도 쟁점으로 만드는 경우가 많아서).
// 소형 모델이 "####" 대신 "###", "**신고 요지 1**", "[신고 요지 1]", "1. 신고 경위" 처럼 쓰는 제목도 "#### "로 바꿔 읽는다.
const MEMO_HEAD = /^\s*(?:#{1,6}\s*|\*\*\s*|\[\s*|\d{1,2}\s*[.)]\s*|[가-하]\s*[.)]\s*|[ⅠⅡⅢⅣⅤⅥⅦ]\s*[.)]?\s*)*((?:신고\s*경위|신고\s*요지|신고\s*취지|쟁점|제출\s*자료|신고\s*동기|지위|사건과의\s*관계|관련\s*자료|추가\s*관계인|피신고인\s*(?:해명|입장))[^\n]{0,60}?)(?:\s*\*\*|\s*\])?\s*[:：]?\s*$/;
function normalizeHeads(memo) {
  return memo.split('\n').map(l => {
    if (/^\s*-/.test(l)) return l;
    const m = l.match(MEMO_HEAD);
    return m && l.trim().length <= 70 ? '#### ' + m[1].replace(/\*\*/g, '').trim() : l;
  }).join('\n');
}
function splitIssues(memo, merge, { tableOnly = false } = {}) {
  const clean = normalizeHeads((memo || '').replace(/^\s*```[^\n]*$/gm, ''));
  const out = [];
  // 배열의 순회·기존 호출을 유지하면서 표 없는 번호 쟁점을 화면에 알린다.
  if (tableOnly) out.dropped = [];
  clean.split(/\n(?=#### )/).filter(s => /^#### /.test(s.trim())).forEach(s => {
    const title = s.trim().split('\n')[0];
    if (tableOnly) {
      if (!/^####\s*(?:신고\s*(?:취지|요지)|쟁점)\s*\d+(?=\s|[:：.)]|$)/.test(title)) return;
      if (!s.split('\n').slice(1).some(isRow)) { out.dropped.push({ title, reason: '표 행 없음' }); return; }
    }
    if (merge && merge.test(title) && out.length) out[out.length - 1] += '\n- 관련 피해(별도 소주제로 만들지 않는다):\n' + s.trim().split('\n').slice(1).join('\n');
    else out.push(s.trim());
  });
  return out;
}

// ---------- 문답조서: 메모 한 줄 = 질문 하나 ----------
// 설계 메모의 쟁점 하나에서 "물을 것"(소형 모델의 "묻을 것" 오타 포함), "다른 부분", "제시할 자료"를 꺼낸다.
// 소형 모델이 질문을 지어내며 개수를 늘리지 않도록, 모델은 항목마다 질문 한 줄만 쓰고 나머지는 프로그램이 짠다.
const MEMO_LABEL = /^[-•*]?\s*(신고\s*요지\s*문장|[물묻]을\s*것|확인할\s*것|제시할\s*(?:핵심\s*)?자료|이미\s*적힌|묻지\s*말|다른\s*부분|유리|신고\s*내용\s*요지|확보\s*자료|아는\s*경로|비어\s*있는)[^:：]{0,15}[:：]\s*(.*)$/;
// "자료명: \"원문\"", "[자료: 이름] \"원문\"", "[역할] 파일명: \"원문\"" 등 다양한 제시 자료 줄 모양을 모두 파싱한다.
function parseShowLines(raw) {
  let t = String(raw || '').trim().replace(/^[-•*]\s*/, '').replace(/^\d{1,2}\s*[.)]\s*/, '').trim();
  if (!t || /^(없음|해당\s*없음|-)$/.test(t)) return [];
  let src = '', rest = '';
  // 1) "[자료: 박가명 확인서] \"...\"" 또는 "[첨부1: ...] \"...\""
  let m = t.match(/^\[([^\]]{1,60})\]\s*[:：]?\s*(["“][\s\S]+["”])[^"”]*$/);
  if (m) { src = m[1].trim(); rest = m[2].trim(); }
  // 2) "[역할] 파일명: \"...\"" 또는 "자료명: \"...\""
  if (!m) {
    m = t.match(/^((?:\[[^\]]{1,20}\]\s*)?[^:："“]{1,60})[:：]\s*(["“][\s\S]+["”])[^"”]*$/);
    if (m) { src = m[1].trim(); rest = m[2].trim(); }
  }
  if (!src || !rest) return [];
  // 바깥 중첩 따옴표('""원문""')를 한 겹으로 정리한 뒤, 나란히 붙은 따옴표 덩어리('"A" "B"' · '"A", "B"')를 각각 나눈다.
  const unwrapped = rest.replace(/^["“]{2,}/, '"').replace(/["”]{2,}$/, '"');
  const chunks = [];
  // "…던졌고, "나가라"라고 말하는 것을 들었습니다"처럼 따옴표가 안에 든 줄은 나누지 않는다
  const parts = unwrapped.slice(1, -1).split(/["”]\s*[,，·]?\s*["“]/);
  if (parts.some(p => /(?:^|[\s,(])["“]\S/.test(p) && p.search(/["“”]/) === p.search(/(?<=^|[\s,(])["“]\S/))) {
    return parts.map(p => ({ src, quote: p.replace(/["“”]/g, "'").trim() })).filter(p => p.quote);
  }
  const re = /["“]([^"“”]{2,})["”]/g;
  let hit;
  while ((hit = re.exec(unwrapped)) !== null) {
    const q = hit[1].replace(/^["“]+/, '').replace(/["”]+$/, '').trim();
    if (q) chunks.push({ src, quote: q });
  }
  if (chunks.length) return chunks;
  const fallback = rest.replace(/^["“]+/, '').replace(/["”]+$/, '').trim();
  return fallback ? [{ src, quote: fallback }] : [];
}
function parseShowLine(raw) { return parseShowLines(raw)[0] || null; }
function dedupShowItems(items) {
  // 같은 쟁점 안에서 같은 인용을 지우고, 한쪽이 다른 쪽을 포함하면 긴 쪽만 남긴다.
  const out = [];
  for (const it of items) {
    const sq = squash(it.quote);
    if (!sq) continue;
    let skip = false;
    for (let i = out.length - 1; i >= 0; i--) {
      const osq = squash(out[i].quote);
      if (osq === sq || osq.includes(sq)) { skip = true; break; }
      if (sq.includes(osq)) out.splice(i, 1);
    }
    if (!skip) out.push(it);
  }
  return out;
}
function memoItems(issue) {
  const lines = issue.split('\n');
  const title = lines[0].replace(/^#+\s*/, '').trim();
  const ask = [], diff = [], show = [];
  let sec = '', claim = '';
  // [신고 경위 및 사건 개요]·[관련 자료 및 목격자]는 모델이 "- 물을 것:" 라벨 없이 바로 "1. ..."을 쓰는 일이 많아 기본을 ask로 둔다.
  const bareAskOk = /신고\s*경위|사건\s*개요|자료|목격/.test(title);
  const push = t => {
    t = t.replace(/^\(|\)$/g, '').trim();
    if (!t || /^(없음|해당\s*없음|-)$/.test(t)) return;
    if (sec === 'ask') ask.push(t);
    else if (sec === 'diff') diff.push(t);
    else if (sec === 'show') {
      // 한 줄에 "[자료1]: \"...\", [자료2]: \"...\""처럼 둘 이상을 쉼표로 이어 쓴 경우 나눠서 파싱한다.
      const parts = t.split(/,\s*(?=\[[^\]]+\]\s*[:：]?\s*["“])/);
      for (const part of parts) { for (const parsed of parseShowLines(part)) show.push(parsed); }
    }
  };
  for (const raw of lines.slice(1)) {
    const l = raw.trim().replace(/\*\*/g, '').replace(/^#{1,6}\s*/, '');  // "- **물을 것**:" 같은 굵은 글씨
    const h = l.match(MEMO_LABEL);
    if (h && /신고\s*요지\s*문장/.test(h[1])) { claim = h[2].replace(/^\(|\)$/g, '').trim(); sec = ''; continue; }
    if (h) {
      sec = /[물묻]을|확인할/.test(h[1]) ? 'ask' : /제시/.test(h[1]) ? 'show' : /다른\s*부분/.test(h[1]) ? 'diff' : '';
      if (h[2]) push(h[2]);
      continue;
    }
    const it = l.match(/^(?:\d{1,2}\s*[.)]|[-•·*])\s*(.+)$/);
    if (it && (sec || bareAskOk)) { if (!sec) sec = 'ask'; push(it[1]); }
    else if (sec === 'show' && /["“]/.test(l)) push(l);  // "1_신고서.txt: "…"" 처럼 기호 없이 쓴 줄
  }
  return { title, name: title.replace(/^[^:：]*[:：]\s*/, '').trim() || title, ask, ...(diff.length ? { diff } : {}), show: dedupShowItems(show), claim: /○○|~|\(/.test(claim) ? '' : claim };
}

// 모델이 쓴 질문 줄에서 "문 …"만 꺼낸다(번호·따옴표·답 줄은 뗀다)
function questionsOf(text) {
  return text.replace(/```[^\n]*/g, '').split('\n').map(l => l.trim())
    .map(l => l.replace(/\*\*/g, '').replace(/^[-•*]\s*/, '').replace(/^\d{1,2}\s*[.)](?!\s*\d{1,2}\s*\.)\s*/, ''))
    .filter(l => /^(문|Q)(?=$|[\s\d.:)])/.test(l) || (/(나요|가요|까|세요|십시오|바랍니다)[.?]?$/.test(l) && !/^(답|\[|#)/.test(l)))
    .map(l => l.replace(/^(?:문|Q)\s*(?:\d{1,2}\s*[.:)](?!\s*\d{1,2}\s*\.))?\s*/, '').trim()).filter(Boolean);  // "문 2098. 2. 20." 의 날짜는 남긴다
}

// 중략("...")이 들어간 인용의 앞·뒤 조각이 같은 원문 한 문장/줄(maxLen 이내) 안에 순서대로 있으면 중략 없는 원문 구간을 돌려준다.
function findEllipsisSpan(srcList, parts, maxLen = 220) {
  const headSq = squash(parts[0] || ''), tailSq = squash(parts[parts.length - 1] || '');
  if (headSq.length < 3 || tailSq.length < 3) return '';
  const midSqs = parts.slice(1, -1).map(squash).filter(s => s.length >= 2);
  for (const s of srcList) {
    const norm = s.normalize('NFC');
    for (const rawLine of norm.split(/\r?\n/)) {
      const line = rawLine.replace(/^\[(?:왼쪽|오른쪽|가운데)\]\s*/, '').replace(/^(?:문|답|Q|A)\s*(?:\d{1,3}\s*[.:)](?!\s*\d))?\s*/, '').trim();
      if (line.length < 6) continue;
      const units = line.length > maxLen ? (line.match(/[^.!?。]+(?:[.!?。]+|$)/g) || [line]) : [line];
      for (const u of units) {
        const unit = u.trim();
        const map = [];
        let flat = '';
        for (let i = 0; i < unit.length; i++) {
          const ch = unit[i];
          if (!/[\s"'“”‘’`.,·:;!?()\[\]「」『』<>-]/.test(ch)) {
            map.push(i);
            flat += ch;
          }
        }
        const hi = flat.indexOf(headSq);
        if (hi < 0) continue;
        const ti = flat.indexOf(tailSq, hi + headSq.length);
        if (ti < 0) continue;
        let cursor = hi + headSq.length, okMid = true;
        for (const ms of midSqs) {
          const mi = flat.indexOf(ms, cursor);
          if (mi < 0 || mi >= ti) { okMid = false; break; }
          cursor = mi + ms.length;
        }
        if (!okMid) continue;
        const span = unit.slice(map[hi], map[ti + tailSq.length - 1] + 1).trim();
        if (span.length >= 4 && span.length <= maxLen) return span;
      }
    }
  }
  return '';
}

// 문답조서·이유문의 따옴표 인용이 원문과 1~2글자 다르거나 중략("...")으로 줄였으면 가장 가까운 원문 문구로 조용히 복원한다.
// 보고서용 repairQuotes와 달리 못 찾았을 때 [원문 확인 필요] 꼬리표를 달지 않는다(질문지·통지문 오염 방지).
// opts: { sentIdx: 문장 인덱스(먼저 [S001] 복원), stripUnmatchedQuotes: true이면 복원 후에도 원문에 없는 큰따옴표를 벗겨 간접 인용으로 전환 }
// 다만 낱말까지 자료에 없는 말을 "…라고 말하였습니까"로 물으면 하지 않은 말을 들이대는 질문이 된다. 벗기면 지어낸 흔적이 사라지므로 따옴표를 둔 채 [원문 확인 필요]를 붙인다
const QUOTED_SPEECH = /^\s?(?:이?라고|이?라는|이?라며|이?란|하고|고|며|는|[와과] 같은|등의?)(?=\s)([^.!?\n]{0,24})/;
function fixExactQuotes(text, sources = [], opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  let work = spokenToDouble(String(text || ''));
  if (options.sentIdx) {
    work = resolveSentenceIds(work, options.sentIdx, { citeBrackets: false }).text;
  }
  const srcList = (sources || []).map(s => typeof s === 'string' ? s : (s?.text || '')).filter(Boolean);
  if (!srcList.length) return work;
  const srcSquashed = srcList.map(s => squash(s));
  // 원문에서 따옴표 구절과 짧은 줄·문장 후보를 미리 뽑아 둔다
  const pool = [];
  for (const s of srcList) {
    const norm = s.normalize('NFC');
    for (const m of norm.matchAll(/["“'‘]([^"”'’\n]{3,140})["”'’]/g)) pool.push(m[1].trim());
    for (const line of norm.split(/\r?\n/)) {
      const t = line.replace(/^\[(?:왼쪽|오른쪽|가운데)\]\s*/, '').trim();
      if (t.length >= 4 && t.length <= 180) pool.push(t);
    }
  }
  const uniqPool = [...new Set(pool)], words = wordPool(srcList);
  return work.replace(/["“]([^"”\n]{4,220})["”]/g, (whole, inner, offset, str) => {
    const cleanInner = inner.replace(/^["“]+|["”]+$/g, '').trim();
    const sq = squash(cleanInner);
    if (!sq) return whole[0] + cleanInner + whole[whole.length - 1];
    if (srcSquashed.some(s => s.includes(sq))) return whole[0] + cleanInner + whole[whole.length - 1];
    // 1) 중략("...", "…") 복원: 앞·뒤 조각(각 3글자 이상)이 같은 원문 문장/줄(220자 이내)에 순서대로 있으면 원문 그대로 복원한다.
    if (/\.{2,}|…/.test(cleanInner)) {
      const parts = cleanInner.split(/\s*(?:\.{2,}|…+)\s*/).map(p => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        const span = findEllipsisSpan(srcList, parts, 220);
        if (span) return whole[0] + span + whole[whole.length - 1];
      }
    }
    // 2) 오탈자·조사 변형 1~2글자 차이 유사도 복원
    let best = 0, to = '';
    const len = sq.length;
    for (const cand of uniqPool) {
      const clen = squash(cand).length;
      if (clen < len * 0.6 || clen > len * 1.6) continue;
      const sc = similarity(cleanInner, cand);
      if (sc > best) { best = sc; to = cand; }
    }
    if (best >= 0.75 && to) return whole[0] + to + whole[whole.length - 1];
    // 3) 문답조서 등 엄격 모드: 원문에 글자 그대로 없는 요약·간접화법 변형은 따옴표를 벗겨 오인용(F4)을 막는다.
    if (options.stripUnmatchedQuotes) {
      const after = str.slice(offset + whole.length);
      if (after.startsWith('[원문 확인 필요]')) return whole;
      const said = after.match(QUOTED_SPEECH), seen = lostWords(cleanInner, words);
      if (said && SPEECH_VERB.test(said[1]) && seen.lost.length * 2 > seen.words.length) return whole + '[원문 확인 필요]';
      return cleanInner;
    }
    return whole[0] + cleanInner + whole[whole.length - 1];
  });
}

// 자료 제시 문항: 신고인 쪽 자료(신고서·진정서·신고인 문답조서·[신고인] 태그)는 출처를 밝히지 않는다.
// 역할 태그([기타] 등)·[자료: …]·앞쪽 파일번호(09_)·확장자를 깨끗이 떼어 공식 조서 문체로 만든다.
function showQuestion(it, sources = []) {
  const rawSrc = String(it.src || '').trim();
  const isReporter = /신고서|진정서|(?<!피)신고인/.test(rawSrc);
  const cleanSrc = rawSrc
    .replace(/^\[(?:신고인|피신고인|참고인|기관\s*회신|규정|기타)\]\s*/g, '')
    .replace(/^(?:자료|첨부\s*\d*)\s*[:：]\s*/g, '')
    .replace(/^\[|\]$/g, '')
    .replace(/\.(txt|hwpx?|pdf|docx?|jpe?g|png)$/i, '')
    .replace(/^\d{1,2}\s*[_.-]\s*/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const where = isReporter || !cleanSrc ? '접수된 신고 내용에는' : `제출된 ${cleanSrc}에는`;
  let quote = String(it.quote || '').replace(/^["“]+|["”]+$/g, '').replace(/^(?:[-•*·]|\d{1,2}[.)](?!\s*\d))\s+/, '').replace(/[.。]\s*$/, '').trim();
  if (sources && sources.length) {
    const fixed = fixExactQuotes(`"${quote}"`, sources);
    quote = fixed.replace(/^["“]+|["”]+$/g, '').replace(/[.。]\s*$/, '').trim();
  }
  // 스캔 PDF·이미지의 문자 인식(OCR) 글은 글자가 틀리거나 문장이 끊겨 있을 수 있다. 그 자료에서 따온 말은
  // 원문 그대로라고 내세우는 따옴표 인용 대신 "~라는 취지로" 간접 인용한다(2026-12-21 실사용 결함).
  const key = cleanSrc.replace(/\s+/g, '');
  const src = key ? (sources || []).find(s => typeof s === 'object' && s?.name && String(s.name).normalize('NFC').replace(/\.[a-z0-9]+$/i, '').replace(/^\d{1,2}\s*[_.-]\s*/, '').replace(/[_\s]+/g, '') === key.normalize('NFC')) : null;
  if (src && /\[(?:스캔 PDF — 문자 인식|이미지 속 글자 — 문자 인식)/.test(String(src.text || '').slice(0, 4000))) {
    return `${where} ${quote.replace(/["“”]/g, '')}라는 취지의 내용이 있습니다. 이에 대해 설명해 주십시오.`;
  }
  return `${where} "${quote}"라고 기재되어 있습니다. 이에 대해 설명해 주십시오.`;
}

// 쟁점 하나의 문답 블록. lead: 프로그램이 앞에 넣는 질문, asked: 모델이 쓴 질문, tail: 뒤에 넣는 질문
function issueBlock(title, lead, asked, tail) {
  const qs = [...lead, ...asked, ...tail];
  return '```text\n[' + title + ']\n' + qs.map(q => '문 ' + q + '\n답').join('\n') + '\n```';
}

// 모델이 쓴 문답에서 v5 규칙 위반으로 보이는 문항을 찾는다(고치지 않고 알려만 준다)
// 인용문 제거 뒤 검사할 금지 패턴과, 원문 따옴표까지 포함해 검사할 패턴을 분리한다.
const QA_BANNED = [
  [/누가\s*(?:언제\s*)?(?:만들|작성|제정|배포)|어느\s*조항|어떤\s*경로로\s*(?:받|전달)|어디에\s*규정/, '규정·문서의 출처(자료 요청으로 확인)'],
  [/어떻게\s*생각하(?:십니까|세요|시나요)/, '평가를 묻는 질문'],
  [/거짓말|계속\s*부인|잘못을\s*인정|부당하(?:게|다고)|인정하(?:시죠|시는\s*거죠|는\s*셈)/, '결론을 전제한 질문'],
  [/(?:어떤\s*(?:기분|심정|느낌)|얼마나\s*(?:힘들|고통|무섭|불안|모욕|수치|당황)|정신적\s*충격이\s*어느\s*정도)/, '주관적 감정·묘사를 강요하는 질문'],
  [/함께\s*적어|첨부해\s*주|도\s*적어\s*주/, '덧붙인 요청'],
  // 2026-12-21 실사용: "실격된 상황임에도", "경기 강행", "규정 위반에 대해"처럼 위반·결론을 깔고 묻는 표현(neutralizeQuestion 이 못 고친 것)
  [/위반(?:한|했|하였|된|사실|행위)|(?:했|하였|됐|되었)음에도|임에도|인데도|강행|어긴|잘못(?:된|한)\s/, '위반·결론을 전제한 표현'],
  [/(?:있|없|했|하였|였|었|하)는지[.?]?$|인지[.?]?$/, '메모체 어미(대면조사에서 읽을 수 있는 의문문으로)'],
];
const QA_ADMIT_ONLY_RE = /인정(?:합니까|하십니까|하나요)/;
// "인정하십니까, 부인하십니까?" 같은 중립 양자택일 확인은 결론 전제·겹질문 오탐에서 제외한다.
const QA_NEUTRAL_ADMIT_DENY_RE = /인정(?:합니까|하십니까|하세요|하시나요|하나요)\s*[,，·/]?\s*(?:아니면|또는|혹은)?\s*부인(?:합니까|하십니까|하세요|하시나요|하나요)/;
const QA_QUOTE_PRESUPPOSE_RE = /["“'‘][^"”'’]{2,}["”'’][^.?？]{0,25}(?:하게\s*된|한|했던)\s*(?:특별한\s*)?(?:이유|경위|까닭)/;
function lintQA(text, maxPerSection = 7) {
  const warn = [];
  let sec = '', n = 0;
  const flush = () => { if (n > maxPerSection) warn.push(`[${sec}] 문항이 ${n}개로 많아요`); };
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    const h = l.match(/^\[(.+)\]$/);
    if (h) { flush(); sec = h[1]; n = 0; continue; }
    const m = l.match(/^문\s+(.+)$/);
    if (!m) continue;
    n++;
    const q = m[1];
    // 따옴표 안의 원문 인용 속에 금지어·쉼표·어미("거짓말", "그만두고, 나가세요")가 있어도 오판하지 않게 빼고 본다.
    const qNoQuotes = q.replace(/["“][^"”\n]*["”]|['‘][^'’\n]*['’]/g, ' 인용문 ');
    const qNeutral = qNoQuotes.replace(QA_NEUTRAL_ADMIT_DENY_RE, '확인하십니까');
    for (const [re, why] of QA_BANNED) if (re.test(qNeutral)) warn.push(`"${q.slice(0, 40)}…" — ${why}`);
    if (QA_ADMIT_ONLY_RE.test(qNeutral)) warn.push(`"${q.slice(0, 40)}…" — 결론을 전제한 질문`);
    if (QA_QUOTE_PRESUPPOSE_RE.test(q)) warn.push(`"${q.slice(0, 40)}…" — 그 말·행동을 했다고 전제한 질문`);
    const ends = (qNeutral.match(/(?:나요|가요|습니까|입니까|세요|십시오)[.?？,]?(?=\s|$)|[?？]/g) || []).length;  // "나요?"는 하나로 센다
    if (ends >= 2 || /[가-힣](?:이며|고|며),\s*[^,]*(?:나요|습니까|세요)/.test(qNeutral)) warn.push(`"${q.slice(0, 40)}…" — 한 문항에 질문이 둘 이상`);
  }
  flush();
  return [...new Set(warn)];
}

// 한 줄에 질문이 둘 이상 들어간 겹질문을 단일 질문 배열로 나눈다(따옴표 안의 인용문은 건드리지 않는다).
function splitCompoundQuestion(q) {
  const raw = String(q || '').normalize('NFC').replace(/^\s*(?:문|Q)\s+/, '').trim();
  if (!raw) return [];
  const quotes = [];
  const masked = raw.replace(/["“][^"”\n]*["”]|['‘][^'’\n]*['’]/g, m => {
    quotes.push(m);
    return `\uE000${quotes.length - 1}\uE001`;
  });
  const restore = s => s.replace(/\uE000(\d+)\uE001/g, (_, i) => quotes[+i] || '').trim();
  const isQEnd = s => /(?:나요|가요|습니까|입니까|세요|십시오|바랍니다)[.?]?$|\?$/.test(s.trim());
  const stripLeadConn = s => s.replace(/^(?:그리고|또|또한|아울러|더불어|혹시|그밖에|그\s*외에)\s+/, '').trim();

  // 1) 문장 끝 물음표·질문 어미가 둘 이상인 경우 문장 경계로 분리한다.
  const sentParts = [];
  const reEnd = /((?:나요|가요|습니까|입니까|세요|십시오)[.?]?|\?)(?=\s+\S)/g;
  let last = 0, m;
  while ((m = reEnd.exec(masked))) {
    const cut = m.index + m[0].length;
    const head = masked.slice(last, cut).trim();
    const rest = masked.slice(cut).trim();
    if (head.length >= 4 && rest.length >= 4 && isQEnd(rest)) {
      sentParts.push(head);
      last = cut;
    }
  }
  if (sentParts.length) {
    const tail = masked.slice(last).trim();
    if (tail) sentParts.push(tail);
    const out = sentParts.map((p, idx) => restore(idx > 0 ? stripLeadConn(p) : p)).filter(p => p.length >= 4);
    if (out.length >= 2) return out;
  }

  // 2) 한 문장 안의 "~이며/~고/~며, ...나요/습니까/세요" 겹질문 분리
  const cm = masked.match(/^([\s\S]+?[가-힣])(이며|으며|고|며),\s*([^,]*(?:나요|가요|습니까|입니까|세요|십시오)[.?]?)$/);
  if (cm) {
    const leftBase = cm[1], conj = cm[2], rightRaw = cm[3].trim();
    const formal = /(?:습니까|입니까|십시오)[.?]?$/.test(rightRaw);
    const right = restore(stripLeadConn(rightRaw));
    let left = '';
    if (conj === '이며') {
      left = leftBase + (formal ? '입니까?' : '인가요?');
    } else if (/주시$/.test(leftBase) && conj === '고') {
      left = leftBase.slice(0, -1) + (formal ? '십시오.' : '세요.');
    } else if (/[았었였했]$/.test(leftBase)) {
      left = leftBase + (formal ? '습니까?' : '나요?');
    } else if (/이$/.test(leftBase) && (conj === '며' || conj === '고')) {
      left = leftBase.slice(0, -1) + (formal ? '입니까?' : '인가요?');
    } else if (/(?:있|없)$/.test(leftBase)) {
      left = leftBase + (formal ? '습니까?' : '나요?');
    } else if (/하$/.test(leftBase)) {
      left = leftBase + (formal ? '십니까?' : '나요?');
    } else {
      left = leftBase + (formal ? '는지 말씀해 주십시오.' : '는지 말씀해 주세요.');
    }
    left = restore(left);
    if (left.length >= 4 && right.length >= 4) return [left, right];
    if (left.length >= 4) return [left];
  }
  return [raw];
}

// 쟁점 간 교차 중복 문항을 제거하고 채택된 문항을 seen(Array 또는 Set)에 누적한다.
// 두 문항이 모두 자료 제시 상투어("접수된 신고 내용에는 "..."라고 기재되어 있습니다...") 꼴이면
// 바깥 상투어를 뺀 안쪽 인용문 유사도로 비교해 서로 다른 증거 제시 문항이 잘못 탈락하지 않게 한다.
const SHOW_Q_RE = /^(?:접수된\s*신고\s*내용에는|제출된\s+.+?에는)\s*["“]([\s\S]+?)["”](?:이?라고|고)\s*기재되어\s*있습니다/;
function dedupQuestions(qs, seen = [], threshold = 0.70) {
  const existing = seen instanceof Set ? [...seen] : (Array.isArray(seen) ? [...seen] : []);
  const addSeen = q => {
    existing.push(q);
    if (seen instanceof Set) seen.add(q);
    else if (Array.isArray(seen)) seen.push(q);
  };
  const isDup = (a, b) => {
    const sa = squash(a), sb = squash(b);
    if (!sa || !sb) return false;
    if (sa === sb) return true;
    const ma = a.match(SHOW_Q_RE), mb = b.match(SHOW_Q_RE);
    if (ma && mb) return similarity(ma[1], mb[1]) >= threshold;
    return similarity(a, b) >= threshold;
  };
  const out = [];
  for (const raw of (qs || [])) {
    const q = String(raw || '').normalize('NFC').trim();
    if (!q) continue;
    if (existing.some(prev => isDup(q, prev))) continue;
    out.push(q);
    addSeen(q);
  }
  return out;
}

// ---------- 근거 [자료명] 검사 ----------
// 보고서 문장 끝의 [자료명]이 실제 첨부 자료와 맞는지 본다(한글 저장 시 같은 규칙으로 각주가 된다).
// 근거 칸에 쓰여도 자료 이름이 아닌 말: 확인 표시, 서식·별표 참조, '자료 없음'·'없음'·'해당 없음'(대조표 칸 말을 옮겨 쓴 것).
// 이런 말에 '근거 확인 필요'를 붙이면 조사관이 볼 표시만 늘어 그대로 둔다. 단, 첨부 이름과 맞으면 이름으로 본다(citeMatch 먼저).
const CITE_SKIP = /확인\s*필요|지시문\s*의심|별표|별지|서식|해당\s*목|적용\s*(?:규정|조항)|^\s*\d+\s*$|^\s*I\d+\s*$|^\s*(?:자료\s*)?없음\s*$|해당\s*(?:사항\s*)?없음|^\s*-\s*$/;
// 자료 이름 비교 열쇠. 모델은 첨부 이름 '2_신고인_문답조서_완료본.txt'를 '[신고인 문답조서]'처럼 줄여 쓰는 일이 많다.
// 밑줄·하이픈은 띄어쓰기와 같게 보고(파일 이름에서 띄어쓰기 대신 쓰므로), 끝의 '완료본·작성본·최종·사본' 같은 판본 꼬리말과
// 화면이 붙이는 '(줄인 자료)' 표시는 뺀다. 앞 번호·확장자도 뺀다. 그 밖의 낱말은 그대로 비교한다('문답조서'만으로는 맞지 않음).
// 기관 파일 이름은 앞에 '[별지 제10호 서식] 10. 20980301_신고인 문답조서.hwp'처럼 서식 표시·목록 번호·날짜가 붙고,
// 모델은 이를 '[신고인 문답조서]'로 줄여 쓴다. 그래서 앞의 서식 표시와 번호 덩어리를 떼고 비교한다.
// 날짜는 '2098. 3. 1.'과 '20980301'처럼 꼴만 다를 수 있어 이름 열쇠에서는 빼되, 날짜 값은 따로 대조한다.
// 인용에 날짜가 있으면 같은 날짜의 첨부만 후보로 삼고, 후보가 여럿이면 맞추지 않는다.
const FILE_EXT = /\.(txt|md|hwpx?|hwx|pdf|docx?|xlsx?|jpe?g|png|gif|heic|mp3|m4a|wav|mp4)$/i;
const FORM_HEAD = /^\s*[\[(（]?\s*(?:별지|별표)\s*(?:제\s*)?\d+(?:\s*의\s*\d+)?\s*호?\s*(?:서식)?\s*[\])）]?\s*/;
// 밑줄은 citeBase 에서 띄어쓰기로 바꾼 뒤라 \b 로 숫자 덩어리 경계를 잡는다(lookbehind 는 오래된 브라우저에서 안 돌아 쓰지 않는다).
const DATE_CHUNK = /['‘’]?\b(?:\d{4}|\d{2})\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일|['‘’]?\b(?:\d{4}|\d{2})\s*[.\-]\s*\d{1,2}\s*[.\-]\s*\d{1,2}\b\.?|\b\d{6,8}\b/g;
// 모델은 사건 자료의 머리말 '[자료: 파일명.txt (신고인)]'을 그대로 근거로 옮겨 적기도 한다. 앞의 '자료:'와 확장자 뒤의 역할 표시는 이름이 아니므로 뗀다.
const CITE_LABEL = /^\s*(?:근거|자료|출처)\s*[:：]\s*/;
const stripCiteLabel = n => String(n).normalize('NFC').replace(CITE_LABEL, '').replace(/\s*\(줄인\s*자료\)/g, '')
  .replace(/(\.[A-Za-z0-9]{2,4})\s*\((?:신고인|피신고인|참고인|기관\s*회신|규정|기타|모름)\)\s*$/, '$1').trim();
const citeBase = n => {
  let t = stripCiteLabel(n).replace(FILE_EXT, '').replace(/_/g, ' ').trim();
  for (let i = 0; i < 3; i++) {
    t = t.replace(FORM_HEAD, '');
    // 짧은 연도도 날짜의 일부이므로 목록 번호로 떼어 내지 않는다.
    if (!/^['‘’]?\d{2}\s*[.\-]\s*\d{1,2}\s*[.\-]\s*\d{1,2}\b/.test(t)) t = t.replace(/^\s*\d{1,3}\s*[._\-)\s]\s*/, '');
  }
  return t;
};
const tidyKey = t => t.replace(/[\s_\-\[\]]/g, '').replace(/(?:\(?(?:완료본|작성본|최종본|최종|수정본|사본)\)?)+$/, '');
const citeKey = n => tidyKey(citeBase(n).replace(DATE_CHUNK, ' '));
function parseDateChunk(chunk) {
  let parts = chunk.match(/\d+/g);
  if (parts.length === 1) {
    const digits = parts[0];
    if (digits.length !== 6 && digits.length !== 8) return '';
    parts = [digits.slice(0, -4), digits.slice(-4, -2), digits.slice(-2)];
  }
  // 두 자리 연도는 20xx년으로만 해석한다. 다른 세기를 추측해서 근거를 옮기지 않으려고 한다.
  const year = +parts[0] + (parts[0].length === 2 ? 2000 : 0), month = +parts[1], day = +parts[2];
  const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  // 구분자가 있는 명시적 날짜의 오류는 null 로 돌려 모든 후보를 보류하고, 구분자 없는 무효 6~8자리 숫자·사건번호는 날짜가 아닌 숫자 덩어리로 남긴다.
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] ? `${year}-${month}-${day}` : /[년월일.\-]/.test(chunk) ? null : '';
}
function citeDateAndNums(n) {
  const dates = [];
  let invalid = false;
  // 유효한 날짜로 확인된 조각만 빼고, 남은 숫자 덩어리(무효 6~8자리 날짜·사건번호 등)는 첨부 이름에 같은 숫자가 있는지 따로 대조한다.
  const rest = citeBase(n).replace(DATE_CHUNK, chunk => {
    const parsed = parseDateChunk(chunk);
    if (parsed === null) { invalid = true; return ' '; }
    if (parsed) { dates.push(parsed); return ' '; }
    return chunk;
  });
  return { dates: invalid ? null : [...new Set(dates)].sort(), nums: [...new Set(rest.match(/\d+/g) || [])] };
}
function citeDateCandidates(part, sources) {
  const { dates, nums } = citeDateAndNums(part);
  if (dates === null) return [];
  return sources.filter(s => {
    const info = citeDateAndNums(s.name);
    if (dates.length && JSON.stringify(info.dates) !== JSON.stringify(dates)) return false;
    if (nums.length) {
      const have = new Set(info.nums);
      if (nums.some(d => !have.has(d))) return false;
    }
    return true;
  });
}
// 첨부 파일이 아닌 근거 이름 허용. 결론의 '규정의 적용'에서 모델이 [관련 법령]처럼 법령을 근거로 다는데,
// 법령은 첨부로 내지 않으므로 첨부 이름과 대조하면 맞는 근거를 '첨부에 없는 자료'로 잘못 짚는다.
// - 법령 이름 꼴('~법', '~법률', '~법 시행령', '~시행령', '~시행규칙'으로 끝남, 뒤의 '제○조 제○항 제○호'는 허용)은 기본으로 허용한다(opts.laws === false 면 끈다).
//   '방법·불법·위법' 같은 일반 낱말과, 협회·연맹·체육회 등 단체 이름이나 회칙·정관·내규가 든 이름은 법령으로 보지 않는다.
//   단체 회칙·정관은 첨부로 낸 것만 근거가 되므로 지금처럼 첨부 이름과 대조한다.
// - opts.allowNames: 화면이 넘기는 규정 보관함 등록 규정 이름 목록. 띄어쓰기·「」·밑줄 차이와 뒤의 조항 번호는 무시하고 같은 이름이면 허용한다.
const ARTICLE_TAIL = /\s*제\s*\d+\s*조(?:\s*의\s*\d+)?(?:\s*제\s*\d+\s*항)?(?:\s*제\s*\d+\s*호)?(?:\s*[가나다라마바사아자차카타파하]\s*목(?![가-힣]))?\s*$/;
// '~에 관한 법률'도 법령 이름 꼴이다(정식 명칭이 '법률'로 끝나는 법이 많다).
const LAW_END = /(?:법(?:률)?(?:\s*시행령|\s*시행규칙)?|시행령|시행규칙)$/;
const NOT_LAW = /(?:방법|불법|위법|적법|편법|수법|기법|문법|용법|요법|어법|합법|입법|사법|해법)$|협회|연맹|체육회|클럽|구단|재단|위원회|회칙|정관|내규/;
const citeName = part => String(part).normalize('NFC').replace(/^\s*근거\s*[:：]\s*/, '').replace(/[「」『』]/g, '').replace(ARTICLE_TAIL, '').trim();
const nameKey = n => citeName(n).replace(/[\s_\-·ㆍ]/g, '');
function allowedCite(part, opts = {}) {
  const name = citeName(part);
  if (name.length < 2) return false;
  if (opts.laws !== false && name.replace(/\s/g, '').length >= 2 && LAW_END.test(name) && !NOT_LAW.test(name.replace(/\s*(?:시행령|시행규칙)$/, ''))) return true;
  const key = nameKey(name);
  return (opts.allowNames || []).some(n => n && nameKey(n) === key);
}
function citeMatches(part, sources) {
  const k = citeKey(part);
  if (k.length < 2) return [];
  // 여러 사건을 함께 올리면 앞 번호만 다른 '결정문'이 여럿이다. 이름을 정확히 적었으면 번호를 떼고 비교하기 전에 그 자료로 정한다
  const exact = n => stripCiteLabel(n).replace(FILE_EXT, '').trim(), same = sources.filter(s => exact(s.name) === exact(part));
  if (same.length === 1) return same;
  return citeDateCandidates(part, sources).filter(s => k === citeKey(s.name));
}
function citeMatch(part, sources) {
  const hits = citeMatches(part, sources);
  return hits.length === 1 ? hits[0] : null;
}
// 붙여 쓴 기관 이름도 같은 기준으로 비교한다. 일지의 세부 종류는 유지해야 훈련·출입 자료가 섞이지 않는다.
// 종류 외의 이름도 첨부 이름에 있어야 하며, 이 조건은 유사도 경로에도 적용한다.
const DOC_TYPES = ['문답조서', '신고서', '진정서', '고소장', '탄원서', '확인서', '진술서', '답변서', '의견서', '결정문', '회신', '공문', '정관', '회칙', '규약', '배정표', '훈련일지', '출입일지', '일지', '녹취록', '진단서', '내역', '사진', '캡처', '영상', '요청서', '통지서', '계약서', '영수증'];
const TYPE_TAIL = /(?:\(?제?\d+(?:차|호|회|부|건|쪽)?\)?|#\d+)+$/;
function citeTypeInfo(name) {
  const key = citeKey(name);
  // 첨부 이름 끝의 순번·차수(예: '회신 1', '회신(2차)') 때문에 종류를 놓치지 않게 꼬리 숫자만 떼고 종류를 본다.
  const stem = key.replace(TYPE_TAIL, '');
  const type = DOC_TYPES.filter(t => stem.endsWith(t)).sort((a, b) => b.length - a.length)[0];
  return { type, rest: type ? stem.slice(0, -type.length) : key };
}
function citeTypeCompatible(part, name) {
  const info = citeTypeInfo(part);
  return !info.type || (info.type === citeTypeInfo(name).type && citeKey(name).includes(info.rest));
}
function citeTypeMatches(part, sources, candidates = sources) {
  const k = citeKey(part);
  const { type } = citeTypeInfo(part);
  if (!type || /\d/.test(k)) return [];
  return candidates.filter(s => citeTypeCompatible(part, s.name) && citeRoleCompatible(part, s, sources));
}
// 첨부와 맞았어도 근거에 쓴 숫자 덩어리(날짜·번호)가 첨부 이름에 없으면 꼴만 바꾼 이름이다. 없는 파일 이름이 보고서에 남지 않게 첨부 이름으로 바꾼다.
const digitsOf = t => (citeBase(t).match(/\d{2,}/g) || []);
const wrongDigits = (part, name) => { const have = new Set(digitsOf(name)); return digitsOf(part).some(d => !have.has(d)); };
// 반환: { cited: 근거가 붙은 문장 수, bare: 근거 없는 문장 수, unknown: [첨부에 없는 자료명], quotes: [근거 자료에서 찾지 못한 따온 말] }
// 질문(문)에 나온 표현을 "~라는 말을 한 사실에 대해서는 기억나지 않는다고 진술"처럼 언급만 하는 문장은 답을 지어낸 인용이 아니다.
// 그 표현이 자료의 질문 줄에만 있고(답에는 없음) 따옴표 바로 뒤가 '~라는 말/질문/표현', '~라고 묻' 꼴일 때만 예외로 둔다.
// '~라고 말하였다/진술하였다'처럼 그 사람이 말했다고 옮기는 꼴은 예외가 아니다(질문을 답으로 옮긴 오인용).
const MENTION_AFTER = /^\s*(?:이?라는|이?란)\s*(?:(?:정확한|구체적인|해당|그런|그러한|위|같은)\s+){0,2}(?:말|표현|발언|질문|물음|단어|문구|취지|내용)|^\s*(?:이?라고|하고)\s*(?:묻|물|질문)/;
function mentionOnly(quote, after, pool) {
  if (!MENTION_AFTER.test(after || '')) return false;
  const hits = findQuote(quote, pool);
  return hits.length > 0 && hits.every(h => h.ask);
}
// 따온 말 바로 앞 글에서 말한 사람(신고인/피신고인)을 찾는다. 주어 표지(은·는·이·가·측)가 붙은 가장 가까운 호칭만 보며,
// '신고인에게'처럼 상대방을 가리키는 호칭은 말한 사람이 아니므로 건너뛴다.
// "…"라고 말하였다고 진술하였다 / 말한 것으로 신고되었다: 따온 말을 한 사람과 그 말을 전한 사람이 다르다
const RETOLD = /^["”'’]?[^.!?。,"“\n]{0,20}?(?:말|발언|욕설|폭언|소리|고함|지시|요구|이야기|얘기|언급|표현|협박|하였|했|들었)[^.!?。,"“\n]{0,15}?(?:다고|다는|것으로)\s*[^.!?。,"“\n]{0,12}?(진술|주장|신고|기재|제보|확인|답|적)/;
const CITE_REF_RE = /\[([^\[\]\n]{2,160})\]|\(근거\s*[:：]([^()\n]+)\)/g;
const TOPIC_JOSA_RE = /^(?:께서는|께서도|에서는|에서도|[은는도])$/;
const TELLER_JOSA_RE = /^(?:께서는|께서도|에서는|에서도|에서|[은는도])$/;
const ROLE_WORD_RE = /^(?:피?신고인|참고인|피해자|관계인|목격자|진술인|진정인|피진정인|고소인|피고소인|작성자|담당자|조사관|위원회|기관|소속|성명|이름)$/;
const NON_PERSON_NOUN_RE = /^(?:조서|확인서|진술서|신고서|보고서|답변서|소명서|의견서|탄원서|내용|발언|행위|행동|언행|혐의|취지|입장|태도|소명|소속|직위|직책|직급|관계|경위|부분|사항|여부|자료|측|주장|답변|진술|문답|서면|기록|사건|조사|감사|결정|조치|처분|징계|이유|요지|원문|첨부|제출|회신|공문|규정|법령|조항|증거|정황|사정|사실|경과|개요|기초|결론|검토|목록|당사자|상대방|대리인|변호인|근무지|부서|팀장|과장|부장|차장|대리|주임|사원|대표|직원|본인|자신|전부|일부|양측|모두|당시|이후|이전|폭언|욕설|지시|피해|사과|변명|해명|면담|통화|협박|폭행|강요|모욕|요구|보복|차별|괴롭힘|따돌림|성희롱|갑질|성추행|폭력|배제|투척|고함|막말|비하|강압|회유|은폐|조작|횡령|배임|유용|금품|뇌물|청탁|접대|향응|분쟁|갈등|다툼|언쟁|충돌|접촉|반박|부인|인정|시인|반성|합의|민원|고소|고발|진정|신고|결재|보고|회의|업무|근무|훈련|출장|계약|정산|예산|전력|경력|비위|태만|유기|남용|월권|반출|유출|누설|파기|폐기|삭제|인멸|변조|훼손|착복|편취|기망|위력|위계|특혜|알선|묵인|방조|결석|출석|불응|불참|지각|결근|조퇴|외출|이탈|견책|감봉|정직|해임|파면|주의|경고|훈계|시정|권고|수사|기소)$/;
// 생산적 한자어 비인명 형태(추상·문서·서식·관점·상태·비위 복합어)를 구조적으로 배제하되 실제 한국어 성명(김민성·강민서·김하율·박겨울 등)은 보존한다.
const NON_PERSON_COMPOUND_RE = /^(?:[가-힣]{1,3}(?:감|력|적|률|증|죄|료|물|품|법|책|급)|(?:서명|성명|날인|확인|진술|기재|비고|참조|답변|소명|의견|신고|접수|내용|사유|결재|검토|조치|처분|날짜|일자|연락|주소|소속|직위|직급|관계|첨부|기타|특이|작성|제출|조사|감사|평가|심사|판정|결론|주문|이유|요지|증거|참고)(?:란|칸)|(?:신분|정황|경위|업무|직무|직위|직책|절차|형식|사실|법률|규정|제도|운영|관리|인사|징계|재산|금전|신체|정신|건강|안전|계약|회계|예산|관행|관례|통상|외관|구조|성격|특성|실무|현장|기록|서류|문서|직접|간접|명목|실질|외형|법적|도덕|윤리|행정|민사|형사)상|(?:대조|비교|일람|집계|평가|심사|배정|시간|일정|양정|징계|기준|근태|출근|명단|내역|통계|성적|점수)표|(?:근무|소재|거주|출장|발생|현장|배치|안내|통지|발송|수신|작성|기재|진술|신고|조사|회신)지|(?:조치|처분|징계|개선|시정|대응|해결|계획|수정|검토|의결|처리|합의|조정|권고)안|(?:진술|신고|조사|감사|징계|처분|소명|답변|제출|접수|결재|보고|출석|통보|열람|복사|반론|거부|조력|청구|신청|이의|재심)권|(?:문답|정황|진단|경위|소견|감정|진술|확인|신고|답변|소명|의견|탄원|보고|결재|통지|통보|요청|회신|품의|지출|처분|징계|의결|결정|판결|고소|고발|진정|반성|시말|경고|사직|복직|휴직|퇴직|출장|휴가|근태|평가|심사|검토|감사|조사|합의|계약|협약|위임|동의|서약|청구|신청|접수|명세|내역|사유|설명|계획|결과|요약|개요|제보|각)서|(?:고의|과실|신빙|일관|객관|주관|공정|부당|위법|불법|적법|정당|타당|상당|가능|개연|필요|중대|긴급|시급|반복|상습|지속|보복|차별|편파|의도|계획|악의|적극|소극|우발|강제|위력|위계|합리|적절|유효|실효|진정|진실|사실|허위|부정|관련|연관|유사|책임|확실|명확)성|(?:전임|후임|행위|가해|피해|제보|당사|관련|책임|결재|담당|신청|응답|불응|결석|출석|참석|제출|작성|피조|조사|대상|관계|이해)자|(?:미|불|비|무단|직무|직권|권한)[가-힣]{1,3}|[가-힣]{1,2}(?:비위|출석|참석|제출|응답|이행|협조|반출|이탈|결근|태만|유기|남용|누설|유출|파기|폐기|은폐|변조|위조|조작|훼손|청탁|특혜|알선|보복|강요|강압|회유|추행|희롱|폭행|폭언|욕설|모욕|비하|협박|위협|차별|배제|유용|횡령|배임|수수|향응|접대|위반|혐의|처분|징계))$/;
function extractCitedFiles(line, sources) {
  return [...String(line || '').matchAll(CITE_REF_RE)]
    .map(m => m[1] || m[2])
    .flatMap(b => b.split(/\s*[,，;]\s*/))
    .map(p => citeMatch(p, sources))
    .filter(Boolean);
}
function partyRoleNames(sources = []) {
  const seen = new Map();
  const compoundRe = new RegExp(`^(?:${COMPOUND})`);
  const add = (name, role, strictSurname = false) => {
    const n = String(name || '').normalize('NFC').trim();
    if (!/^[가-힣]{2,4}$/.test(n) || NOT_NAMES.has(n) || GENERIC.has(n) || ROLE_WORD_RE.test(n) || NAME_COMMON.has(n) || NON_PERSON_NOUN_RE.test(n) || NON_PERSON_COMPOUND_RE.test(n) || NAME_END_NOT.test(n)) return;
    // 호칭·직급·괄호·구분자 없이 역할어 뒤 공백으로만 결합된 낱말은 비인명 일반 명사·상태어 오염을 막고 한국어 성씨 구조(3자 성씨 또는 4자 복성)만 허용한다.
    if (strictSurname && !((n.length === 3 && SURNAMES.includes(n[0])) || (n.length === 4 && compoundRe.test(n)))) return;
    if (!seen.has(n)) seen.set(n, new Set());
    seen.get(n).add(role);
  };
  const roleSpecs = [
    ['신고인', '(?:신고인|진정인|고소인)'],
    ['피신고인', '(?:피신고인|피진정인|피고소인)'],
    ['참고인', '(?:참고인|목격자|관계인)'],
  ];
  const docNoun = '(?:문답조서|진술조서|진술서|확인서|신고서|답변서|소명서|의견서|탄원서)';
  const nameJosa = '(?:께서는|께서도|께서|은|는|이|가|을|를|에게|의|과|와|도)';
  const rolePats = roleSpecs.flatMap(([role, rPat]) => [
    [role, new RegExp(`(?:^|[\\n|,\\s])${rPat}\\s*(?:성명)?\\s*[:：|]\\s*([가-힣]{2,4})(?=[\\s()（）/,|]|$)`, 'gm'), false],
    [role, new RegExp(`(?<![가-힣])${rPat}\\s*[(（]\\s*([가-힣]{2,4}?)(?=(?:씨|님|\\s+(?:${PERSON_TITLE})|\\s*[)）,·/]))`, 'g'), false],
    [role, new RegExp(`(?:^|[\\n|,])\\s*${rPat}\\s+([가-힣]{2,4})(?=\\s*(?:[()（）/,|\\n]|$))`, 'gm'), true],
    [role, new RegExp(`(?<![가-힣])${rPat}\\s+([가-힣]{2,4})(?=(?:\\s+(?:${PERSON_TITLE}|씨|님|${docNoun})|의\\s+${docNoun}|(?:씨|님)(?=[\\s,.)가-힣]|$)|\\s*[()（）]))`, 'gm'), false],
    [role, new RegExp(`(?<![가-힣])${rPat}\\s+([가-힣]{2,4})(?=${nameJosa}(?=[\\s,.)]|$))`, 'gm'), true],
  ]);
  for (const s of sources || []) {
    const t = String(s?.text || '').normalize('NFC');
    if (!t) continue;
    for (const [role, re, strictSurname] of rolePats) {
      for (const m of t.matchAll(re)) add(m[1], role, strictSurname);
    }
    const docRole = inferSourceRole(s, sources);
    if (/^(?:피?신고인|참고인)$/.test(docRole)) {
      for (const m of t.matchAll(/(?:^|\n|\|)\s*(?:진술인|작성자|성\s*명|응답자|피조사자)\s*(?:성명)?\s*[:：|]\s*([가-힣]{2,4})(?=[\s()（）/,|]|$)/gm)) {
        add(m[1], docRole, false);
      }
    }
  }
  const out = new Map();
  for (const [name, roles] of seen) if (roles.size === 1) out.set(name, [...roles][0]);
  return out;
}
// 기록에 이름표와 함께 적힌 사람들. [이름, 신고인·피신고인이면 그 역할]
function knownPeople(sources = []) {
  const role = new Map(partyRoleNames(sources)), names = new Map([...role].map(([n, r]) => [n, /^피?신고인$/.test(r) ? r : '']));
  for (const s of sources) for (const m of String(s.text || '').normalize('NFC').matchAll(/(?:진술인|작성자|확인자|참고인|목격자|성\s*명)\s*[:：]\s*([가-힣]{2,4})(?=[\s(（/,]|$)/g)) if (!names.has(m[1]) && !NOT_NAMES.has(m[1])) names.set(m[1], '');
  return [...names];
}
// 이름 뒤 조사(나신고은 → 나신고는)와 날짜(2099년 6월 11일 → 2099. 6. 11.)를 보고서 표기로 맞춘다. 따옴표 속 말과 [자료 이름]은 원문이라 그대로 둔다
const JOSA_PAIR = { 은: '는', 는: '은', 이: '가', 가: '이', 을: '를', 를: '을', 과: '와', 와: '과' };
function tidyWords(text, names = [], changes = []) {
  const who = [...new Set(names)].filter(n => /^[가-힣]{2,4}$/.test(n)).sort((a, b) => b.length - a.length), all = new Set(who);
  const re = who.length && new RegExp(`(?<![가-힣])((?:${who.join('|')})(?:\\s?(?:${PERSON_TITLE}))?)([은는이가을를과와])(?=[\\s,.)]|$)`, 'g');
  const note = (from, to, reason) => { if (from !== to && !changes.some(c => c.from === from)) changes.push({ from, to, reason }); return to; };
  return String(text || '').split(/("[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’|\[[^\]\n]*\])/).map((s, i) => {
    if (i % 2) return s;
    if (re) s = s.replace(re, (m, w, j) => all.has(m) ? m : _hasJong(w) === '은이을과'.includes(j) ? m : note(m, w + JOSA_PAIR[j], '이름 뒤 조사 맞춤'));
    return s.replace(/(?<!\d)(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일(?!\s*(?:부터|~|-|∼)\s*\d{1,2}일)(?:\.(?!\d))?/g, (m, y, mo, d) => note(m, `${y}. ${+mo}. ${+d}.`, '날짜 표기 맞춤'));
  }).join('');
}
function quoteSpeaker(before, after = '', opts = {}) {
  const recip = /^(?:신고인|피신고인)$/.test(opts?.recipientRole || '') ? opts.recipientRole : '';
  const roleMap = opts?.partyNames instanceof Map ? opts.partyNames : partyRoleNames(opts?.sources || []);
  const norm = w => roleMap.get(w) || ((w === '목격자' || w === '관계인') ? '참고인' : (w === '귀하' && recip) ? recip : w);
  const alt = ['피신고인', '신고인', '참고인', '목격자', '관계인', ...(recip ? ['귀하'] : []), ...[...roleMap.keys()].sort((a, b) => b.length - a.length)].join('|');
  const nameMod = `(?:\\s*\\(?[가-힣○]{2,4}\\)?)?(?:\\s*(?:${PERSON_TITLE}|씨|님))?`;
  const whoPat = new RegExp(`(?<![가-힣])(${alt})(?:${nameMod}\\s*측${nameMod}\\s*(에서는|에서도|에서|께서는|께서도|께서|은|는|도|이|가)|${nameMod}\\s*(께서는|께서도|께서|은|는|도|이|가))(?![가-힣])`, 'g');
  const who = [...before.slice(-100).replace(/^[^]*[.!?。]\s/, '').matchAll(whoPat)];
  const last = norm(who.at(-1)?.[1] || '');
  const told = after.match(RETOLD);
  if (!told) return last;
  const teller = who.filter(m => TELLER_JOSA_RE.test(m[2] || m[3])).map(m => norm(m[1])).find(w => w !== last);  // "신고인은 피신고인이 …"의 신고인
  return teller || (/신고|제보/.test(told[1]) ? '신고인' : '');  // 누가 전했는지 글에 없으면 판단하지 않는다
}
// 따온 말이 '조사에서 한 진술'이 아니라 '사건 당시 한 말'로 쓰인 경우: 피신고인이 "…"라고 말한 사실이 확인된다 / 소리친 사실이 인정된다 / 말하는 것을 들었다.
// 이 말은 신고인·참고인 자료에 '피신고인이 한 말'로 적혀 있는 것이 정상이라 진술 주체 대조를 하지 않는다.
// "…라고 말한 사실을 인정하였다"(본인 인정 주장)와 "…라고 진술하였다"는 그대로 대조한다.
const EVENT_UTTER_RE = /^\s*(?:이?라|하)?고\s*(?:말|발언|소리|외치|외쳤|욕설|폭언|고함)[가-힣]*\s*(?:사실|것|점|장면)[은는이가을를도]?\s*(?:모두\s*|직접\s*)?(?:확인|인정된|인정됨|들었|들은|목격|보았|본\s|기재)/;
// "…"와 같은 표현을 사용하였는지(여부): 따온 말을 다툼의 대상으로 든 것이지 누군가의 진술로 인용한 것이 아니다
const QUOTE_TOPIC_RE = /^\s*(?:와|과|이?라는|이?란)\s*(?:같은\s*)?(?:[가-힣]+\s*){0,2}?(?:표현|말|발언|욕설|폭언|단어|문구)[을를이가은는도]?\s*[^.!?。"“\n]{0,20}?[는은]지/;
const notStatementQuote = after => EVENT_UTTER_RE.test(after) || QUOTE_TOPIC_RE.test(after);
// opts: { allowNames: [규정 이름…], laws: false(법령 이름 허용 끄기), recipientRole: '신고인'|'피신고인' }. 허용한 이름은 근거로 세되 첨부가 아니므로 따온 말 대조에는 쓰지 않는다.
function citeCheck(text, sources, opts = {}) {
  const out = { cited: 0, bare: 0, unknown: [], quotes: [] };
  const PARTY = /^(?:피?신고인|참고인)$/;
  const partyNames = partyRoleNames(sources);
  const qOpts = { ...opts, partyNames };
  for (const raw of text.normalize('NFC').split('\n')) {
    const l = raw.trim();
    const hasQuote = /["“'‘『]/.test(l);
    if ((!hasQuote && l.length < 25) || /^[가-하]\.\s*\S{0,30}(관련)?$|^\(\d\)|^※|^\[|^=+/.test(l)) continue;  // 소제목·틀 줄은 건너뛴다
    const brackets = [...l.matchAll(CITE_REF_RE)].map(m => m[1] || m[2]);
    const files = [];
    let allowed = 0;
    for (const b of brackets) {
      for (const part of b.split(/\s*[,，;]\s*/)) {
        const hit = citeMatch(part, sources);
        // 확인 표시·서식 참조·'자료 없음'은 근거로 세지 않는다(첨부 이름에 '별지 …서식'이 들어 있으면 먼저 맞춘다)
        if (hit) files.push(hit); else if (CITE_SKIP.test(part)) continue; else if (allowedCite(part, opts)) allowed++; else if (part.trim()) out.unknown.push(part.trim());
      }
    }
    const lineQuotes = doubleQuotesOf(l).concat(singleQuotes(l).map(x => x.quote));
    if (files.length || allowed) out.cited++;
    if (files.length) {
      for (const q of lineQuotes) {
        const at = l.indexOf(q), after = at < 0 ? '' : l.slice(at + q.length).replace(/^["”'’』]/, '');
        if (!files.some(f => findQuote(q, [f]).some(h => !h.ask))) { if (!mentionOnly(q, after, files)) out.quotes.push(q); continue; }
        // 따온 말은 있으나 말한 사람이 뒤바뀐 경우(신고인·피신고인·참고인 역할 불일치)
        const speaker = quoteSpeaker(l.slice(0, Math.max(at, 0)), after, qOpts);
        const hits = files.flatMap(f => findQuote(q, [f]).map(h => ({ ...h, detailRole: inferSourceRole(f, sources) }))).filter(h => !h.ask);
        if (PARTY.test(speaker) && !notStatementQuote(after) && hits.length && hits.every(h => PARTY.test(h.detailRole) && h.detailRole !== speaker)) {
          out.quotes.push(q);
          (out.roleMismatch = out.roleMismatch || []).push({ quote: q, speaker, actual: hits[0].detailRole });
        }
      }
    } else {
      if (l.length >= 25 && !allowed && /[다요]\.\s*(\[[^\]]*\]\s*)*$/.test(l)) out.bare++;
      if (sources.length) {
        // [파일명] 표기 없이 인용한 경우에도 (1) 조사관 질문(문:)에만 있는 표현을 당사자 발화로 옮긴 오인용과
        // (2) 원문 화자와 본문 화자의 역할 불일치를 검출한다
        for (const q of lineQuotes) {
          const at = l.indexOf(q), after = at < 0 ? '' : l.slice(at + q.length).replace(/^["”'’』]/, '');
          const allHits = sources.flatMap(f => findQuote(q, [f]).map(h => ({ ...h, detailRole: inferSourceRole(f, sources) })));
          const hits = allHits.filter(h => !h.ask);
          if (allHits.length && !hits.length) {
            if (!mentionOnly(q, after, sources)) out.quotes.push(q);
            continue;
          }
          const speaker = quoteSpeaker(l.slice(0, Math.max(at, 0)), after, qOpts);
          if (PARTY.test(speaker) && !notStatementQuote(after) && hits.length && hits.every(h => PARTY.test(h.detailRole) && h.detailRole !== speaker)) {
            out.quotes.push(q);
            (out.roleMismatch = out.roleMismatch || []).push({ quote: q, speaker, actual: hits[0].detailRole });
          }
        }
      }
    }
  }
  out.unknown = [...new Set(out.unknown)];
  out.quotes = [...new Set(out.quotes)];
  return out;
}

// ---------- 쟁점별 진술·증거 대조표 검사 ----------
// 표의 각 칸에 따온 말("…")이 정말 그 사람의 자료에 있는지 코드로 확인하고,
// 줄마다 새 대화(검토 AI)에 다시 확인시킨 뒤, 여전히 문제가 있는 줄에 ⚠를 붙인다.
const TABLE_COLS = ['세부사실', '신고인 측 진술', '피신고인 진술', '관계인·자료', '판정'];
const cellsOf = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(s => s.trim());
const isRow = line => /^\s*\|/.test(line) && !/^\s*\|\s*:?-{2,}/.test(line) && !/세부사실\s*\|/.test(line);

// 자료 등록부 역할 6종. 화면에서 자동 추정하고 사람이 고치며, 인용 검사·근거 보정이 이 역할을 따른다.
const SOURCE_ROLES = ['신고인', '피신고인', '참고인', '기관 회신', '규정', '기타'];
function sourceRolesList() { return [...SOURCE_ROLES]; }
function normalizeSourceRole(role) { return SOURCE_ROLES.includes(role) ? role : ''; }
// 이름을 확인할 수 없는 일반 자료를 신고인 발언으로 오인하지 않도록 인적사항 칸끼리만 대조한다.
function _complaintPartyNames(sources = []) {
  const rep = new Set(), res = new Set();
  const repRe = /(?:^|\n|\|)\s*(?:진정인|신고인)\s*(?:성명)?\s*[:：|]\s*([가-힣]{2,5})(?=[\s(（/,|]|$)/g;
  const resRe = /(?:^|\n|\|)\s*(?:피신고인|피진정인|피고소인)\s*(?:성명)?\s*[:：|]\s*([가-힣]{2,5})(?=[\s(（/,|]|$)/g;
  for (const s of (sources || [])) {
    const nm = String(s?.name || '').normalize('NFC');
    if (!/신고서|진정서|민원|고소장|탄원서/.test(nm)) continue;
    const tx = String(s?.text || '').normalize('NFC');
    for (const m of tx.matchAll(repRe)) rep.add(m[1]);
    for (const m of tx.matchAll(resRe)) res.add(m[1]);
  }
  return { rep, res };
}
function _deponentName(text = '') {
  const tx = String(text || '').normalize('NFC');
  const m = tx.match(/(?:^|\n|\|)\s*(?:진술인|진정인|신고인|피신고인|성명|응답자|피조사자)\s*(?:성명)?\s*[:：|]\s*([가-힣]{2,5})(?=[\s(（/,|]|$)/);
  return m ? m[1] : '';
}
function reporterIdentity(source, sources) {
  const field = text => (String(text || '').normalize('NFC').match(/(?:^|\n|\|)\s*(?:진정인|신고인)\s*(?:성명)?\s*[:：|]\s*([가-힣]{2,5})(?=[\s(（/,|]|$)/) || [])[1];
  const name = field(source?.text || '');
  if (!name) return false;
  return (sources || []).some(s => /신고서|진정서|민원서|고소장|탄원서/.test(String(s.name || '').normalize('NFC')) && field(s.text || '') === name);
}
function inferSourceRole(source, sources = []) {
  const s = typeof source === 'string' ? { name: source, text: '' } : (source || {});
  const explicit = normalizeSourceRole(s.role);
  if (explicit) return explicit;
  // 화면은 올린 파일 이름(File.name)을 그대로 넘기는데 맥·exFAT 에서는 NFD 라 역할 낱말이 안 걸린다.
  const name = String(s.name || '').normalize('NFC'), text = String(s.text || '').normalize('NFC');
  if (/피신고인|피진정인|피고소인/.test(name)) return '피신고인';
  if (/신고서|신고인|진정|민원|고소|탄원|피해자/.test(name)) return '신고인';
  // '[피신고인과의 관계]'·'[피신고인 관련]' 같은 소제목이 피신고인 자료로 오판되지 않게 좁힌다.
  if (/^\s*\[피신고인(?:\s*(?:진술|문답|조서|답변|소명|성명|본인))?\s*\]/m.test(text)) return '피신고인';
  if (reporterIdentity(s, sources)) return '신고인';
  // 파일 이름에 '문답|진술|조서'가 있으면 본문 진술인·성명 칸을 신고서의 신고인·피신고인과 대조한다.
  // 대조할 수 없으면 '기타'에 묻히지 않게 '모름'으로 돌려 보내기 전에 사람이 확인하게 한다.
  if (/문답|진술|조서/.test(name) && !/참고인|목격자|동료/.test(name)) {
    const dep = _deponentName(text);
    if (dep) {
      const { rep, res } = _complaintPartyNames(sources);
      if (rep.has(dep) && !res.has(dep)) return '신고인';
      if (res.has(dep) && !rep.has(dep)) return '피신고인';
    }
    if (text.trim()) return '모름';
    if (!/진술서/.test(name)) return '모름';
  }
  if (/회신|협조|공문|사실조회|자료\s*제출|제출\s*요청|요청\s*자료/.test(name)) return '기관 회신';
  if (/(?:규정|정관|회칙|규약|내규|지침|세칙|시행령|시행규칙|법률)/.test(name)) return '규정';
  if (/참고인|목격자|동료|확인서|진술서/.test(name)) return '참고인';
  return '기타';
}
function dedupSources(sources = []) {
  const unique = [], duplicates = [];
  const seen = new Map();
  for (const s of (sources || [])) {
    const name = String(s?.name || '').normalize('NFC');
    const text = String(s?.text || '').normalize('NFC');
    const sq = squash(text);
    if (sq.length >= 20 && seen.has(sq)) {
      duplicates.push({ name, duplicateOf: seen.get(sq) });
      continue;
    }
    if (sq.length >= 20) seen.set(sq, name);
    unique.push({ ...s, name, text });
  }
  return { unique, duplicates };
}
function buildSourceRegistry(sources = []) {
  const list = (sources || []).map(s => ({
    ...s,
    name: String(s?.name || '').normalize('NFC'),
    text: String(s?.text || '').normalize('NFC'),
  }));
  return list.map(s => ({ ...s, role: normalizeSourceRole(s.role) || inferSourceRole(s, list) }));
}
function sourceRegistryBlock(sources = []) {
  const reg = buildSourceRegistry(sources);
  if (!reg.length) return '';
  return '## 자료 등록부 (역할별 첨부 목록 — 근거 [자료명]은 아래 파일 이름 그대로 쓴다)\n' +
    reg.map(s => `- [${s.role}] ${s.name}`).join('\n') + '\n\n';
}
// 인용 검사(신고인/피신고인/자료)용 역할. 등록부에 role 이 있으면 그 값을 우선 따른다.
function sourceRole(source, sources = []) {
  const role = inferSourceRole(source, sources);
  return role === '신고인' || role === '피신고인' ? role : '자료';
}
// 근거 보정 시 역할 호환 검사: 신고인·피신고인·자료 간 교차 금지 + 구체 세부 역할(참고인·기관 회신·규정) 간 교차 금지.
function citeRoleCompatible(part, target, sources = []) {
  if (sourceRole(part, sources) !== sourceRole(target, sources)) return false;
  const pr = inferSourceRole(part, sources), tr = inferSourceRole(target, sources);
  const specific = r => r === '참고인' || r === '기관 회신' || r === '규정';
  if (specific(pr) && specific(tr) && pr !== tr) return false;
  return true;
}

// 문·답 표지는 상태를 바꾸며 다음 표지까지 이어진다. 답을 합치면 서로 다른 답을 잇는 오인용을 놓친다.
// 스캔 문답조서 OCR 보정(2026-12-21 실사용): 문자 인식이 "문" 표시를 놓치거나 한 줄에 붙이면 질문 글이 답 인용에 섞인다.
// ① "문 …했나요? 답 네, …"처럼 한 줄에 붙은 문·답을 나눈다. ② 답 덩어리 다음에 문 없이 또 답이 오면,
// 앞 답 끝의 질문 어미 줄(앞에 번호 줄이 있으면 거기부터)을 잃어버린 질문으로 떼어 낸다.
const _QB_Q_END = /(?:나요|가요|까요|니까|습니까|입니까|세요|십시오|는지|인지)\s*[?？.]?$/;
function _qbLines(text) {
  const out = [];
  for (const raw of text.normalize('NFC').split('\n')) {
    const m = raw.match(/^(\s*(?:문|Q)(?=$|[\s\d.:)]).*?(?:나요|가요|까요|니까|습니까|입니까|세요|십시오)\s*[?？.]?)\s+((?:답|A)\s*[:：.]?\s+\S.*)$/);
    if (m) out.push(m[1], m[2]); else out.push(raw);
  }
  return out;
}
function quoteBlocks(text) {
  const blocks = [];
  let current = null, question = '';
  for (const raw of _qbLines(text)) {
    const m = raw.trim().match(/^(문|답|Q|A)(?=$|[\s\d.:)])(.*)$/);
    if (m && /답|A/.test(m[1]) && current && current.qa && !current.ask) {
      const ls = current.text.split('\n');
      if (ls.length >= 2 && _QB_Q_END.test(ls[ls.length - 1])) {
        let start = ls.length - 1;
        for (let j = ls.length - 1; j >= Math.max(1, ls.length - 4); j--) if (/^\d{1,3}\s*[.)]\s/.test(ls[j])) { start = j; break; }
        current.text = ls.slice(0, start).join('\n');
        const lost = { text: stripNo(ls.slice(start).join('\n')), ask: true, qa: true, question: '' };
        blocks.push(lost);
        question = lost.text;
      }
    }
    if (m) {
      const ask = /문|Q/.test(m[1]);
      current = { text: stripNo(m[2]), ask, qa: true, question: ask ? '' : question };
      blocks.push(current);
    } else if (/^\s*(?:\[.+\]|※|```)/.test(raw)) {
      if (current && current.ask) continue;
      current = null; question = '';
    } else {
      if (!current) { current = { text: '', ask: false, qa: false, question: '' }; blocks.push(current); }
      current.text += (current.text ? '\n' : '') + raw.trim();
    }
    if (current && current.ask) question = current.text;
  }
  return blocks.filter(b => b.text.trim());
}

// 순서·부정어를 보존한 연속 일치만 인정한다. PDF 줄바꿈은 같은 문/답 덩어리 안에서 제거한다.
// 숫자로 시작하는 인용은 원문에서 숫자 한가운데(「3.5억」의 「5억」, 「1,200만」의 「200만」)에서 시작하는 일치를 인정하지 않는다.
// 공백·문장부호를 지운 키로 찾되, 일치 위치의 원문 바로 앞 글자가 숫자(또는 숫자 뒤 「.」「,」)이면 건너뛴다.
function squashIndexed(text) {
  const raw = text.normalize('NFC'), chars = [], at = [];
  for (let i = 0; i < raw.length; i++) { const c = squash(raw[i]); if (c) { chars.push(c); at.push(i); } }
  return { raw, flat: chars.join(''), at };
}
function containsQuoteKey(text, key) {
  const { raw, flat, at } = squashIndexed(text);
  const numStart = /\d/.test(key[0]), numEnd = /\d/.test(key[key.length - 1]);
  for (let p = flat.indexOf(key); p >= 0; p = flat.indexOf(key, p + 1)) {
    if (numStart) {
      const r = at[p], a = raw[r - 1] || '', b = raw[r - 2] || '';
      if (/\d/.test(a) || (/[.,]/.test(a) && /\d/.test(b))) continue;
    }
    if (numEnd) {
      const r = at[p + key.length - 1], a = raw[r + 1] || '', b = raw[r + 2] || '';
      if (/\d/.test(a) || (/[.,]/.test(a) && /\d/.test(b))) continue;
    }
    return true;
  }
  return false;
}
function findQuote(q, sources) {
  const key = squash(q.normalize('NFC'));
  const hits = [];
  if (key.length < 2) return hits;
  for (const s of sources) {
    for (const b of quoteBlocks(s.text)) {
      const lines = b.text.split('\n').filter(l => containsQuoteKey(l, key));
      if (!lines.length && !containsQuoteKey(b.text, key)) continue;
      for (let i = 0; i < (lines.length || 1); i++) hits.push({ role: sourceRole(s, sources), detailRole: inferSourceRole(s, sources), name: s.name, ask: b.ask });
    }
  }
  return hits;
}

function quoteProblem(q, sources) {
  const key = squash(q);
  const blocks = sources.flatMap(s => quoteBlocks(s.text));
  const pieces = q.split(/[.!?。]+/).map(squash).filter(k => k.length >= 2);
  if (pieces.length > 1) {
    const matched = pieces.map(k => blocks.filter(b => squash(b.text).includes(k)));
    if (matched.every(a => a.length)) {
      if (matched.some(a => a.some(b => b.ask)) && matched.some(a => a.some(b => b.qa && !b.ask))) return '질문 글과 답 글이 섞인 인용';
      if (matched.every(a => a.some(b => b.qa && !b.ask)) && !blocks.some(b => pieces.every(k => squash(b.text).includes(k)))) return '서로 다른 두 답을 이어 붙인 인용';
    }
  }
  // 문장부호까지 생략한 이어붙임도 두 원문 구간의 경계로 진단한다.
  for (let i = 4; i <= key.length - 4; i++) {
    const left = blocks.filter(b => squash(b.text).includes(key.slice(0, i)));
    const right = blocks.filter(b => squash(b.text).includes(key.slice(i)));
    if (left.some(b => b.ask) && right.some(b => b.qa && !b.ask) || right.some(b => b.ask) && left.some(b => b.qa && !b.ask)) return '질문 글과 답 글이 섞인 인용';
    if (left.some(b => b.qa && !b.ask) && right.some(b => b.qa && !b.ask) && !left.some(b => right.includes(b))) return '서로 다른 두 답을 이어 붙인 인용';
  }
  if (blocks.some(b => similarity(key, b.text) >= 0.6)) return '문장 순서·부정어·표현이 원문과 다름';
  return '자료에서 그대로 찾지 못함';
}

// 본문 줄에서 실제 큰따옴표("…"/“…” )로 감싼 4글자 이상 인용구만 추출한다(줄 전체 폴백 없음).
function doubleQuotesOf(text) {
  const cleaned = String(text || '').replace(/\[[^\[\]\n]{2,160}\]/g, ' ');
  return [...cleaned.matchAll(/["“]([^"”\n]{2,})["”]/g)].map(m => m[1]).filter(q => squash(q).length >= 4);
}
// 대조표 칸에서 따온 말을 꺼낸다. 따옴표가 없거나 겹쳐 있으면 (자료명)·(전해 들음) 같은 괄호를 뺀 칸 글 전체를 따온 말로 본다
function quotesOf(c) {
  c = c.replace(/\[[^\[\]\n]{2,160}\]/g, ' ');  // 칸 끝의 [자료명] 근거 표시는 따온 말이 아니다
  const qs = doubleQuotesOf(c);
  return qs.length ? qs : [c.replace(/\([^)]*\)/g, ' ').replace(/["“”]/g, '').trim()];
}

// ---------- 피신고인 답에서 인정으로 볼 만한 말 찾기 ----------
// 소형 모델이 "정확한 표현은 기억나지 않지만 ~한 건 맞다"를 부인으로 읽는 일이 많아 코드로 찾아 준다.
// 찾은 말은 '인정 여부를 확인할 답'일 뿐이다. 부인·남 얘기가 섞이면 부인한 사람이 인정한 것으로 읽히므로, 애매하면 고르지 않는다
// (답 전체는 사건 자료에 그대로 들어가 모델과 조사관이 따로 본다).
// 행위를 부정하는 말이 아닌 부정 표현: "적절하지 않은 말", "결재 없이", "고의가 아닌 실수로", "해서는 안 될 말"
const SOFT_NEG = /(?:적절|정당|온당|합당|타당|바람직|신중|공정|올바르|옳|좋|곱)(?:하)?지(?:는|도|가)?\s*(?:않|못)\S*|없이|수(?:가|는|도)?\s*없어서?(?=\s)|지\s*(?:않|말)(?:아야|았어야)\s*(?:할|했을|하는)|(?:서는|면)\s*안\s*[되될됐]\S*|(?:고의|의도|일부러|악의|진심|본의)\S*\s*(?:아닌|없는|없던|아니게)|모르게/g;
const DENY_WORD = /않|없|아니|아닙|아녜|(?<!잘)못(?=\s|[하했합])|(?<![가-힣])안\s*(?:했|하|한|그|때|밀|던)|몰랐|모릅|무근|(?:부인|반박)(?:합|하|했|해)|부정(?:합|했|해|한다|하(?:고|며|나|되|면서|였|지|는|겠))/;
// 기억·의도를 부정하는 말은 행위를 부인한 것이 아니다
const NOT_ACT = /기억|생각나|떠오르|의도|고의|악의|뜻은|모르|모릅|몰랐/;
const SELF_SUBJ = /(?:^|\s)(?:제가|저는|저도|저희가|저희는|본인이|본인은|본인도|내가|나는|제\s)/;
const OTHER_SUBJ = /(?:신고인|피해자|상대방?|누군가|누가|그쪽|그\s*(?:사람|분|직원|친구)|다른\s*(?:사람|직원|분)|참고인|목격자|동료|직원|사람들|담당자|[가-힣]{2,4}\s*(?:씨|님|사원|주임|대리|과장|팀장|부장|코치|감독|선수|위원|주무관))(?:들)?(?:이|가|께서|은|는|도)(?=\s)|(?:쪽|측|업체|거래처|회사|부서)에서(?:는|도)?(?=\s)/;
const THEIR_WORDS = /(?:말|진술|주장|내용|이야기|얘기|신고서|기재)(?:이|은|는|가|도)?\s*(?:전부|모두|다|대체로|일부는?)?\s*(?:맞|사실)/;  // "신고인이 말한 내용이 맞습니다"
const BLAME = /오해|착각|모함|음해|과장|지어|꾸[며민]|거짓|앙심|혼동|잘못\s*(?:들|알|본|보|기억|된\s*(?:것|거|건))/;
const REPORTED = /^.*(?:다|라|냐)고\s*(?:하는|하던|하지|하나|합니다|주장|들었|전해)\S*\s*/;
const ADMIT_CLEAR = /(?<![불미])인정(?:합니다|해요|하고|하며|하겠|한다|했습니다|합)|시인(?:합|하|했)|맞(?:습니다|아요|는\s*것\s*같|긴\s*(?:합|하)|기는|지만|다고\s*(?:생각|봅|보))|사실(?:입니다|이에요|이긴|이고|이지만|이며)|(?:것|거|건|점)(?:은|는|이)?\s*(?:맞|사실(?!\s*무근|과|이\s*아))|기는?\s*(?:했|하였)/;
const PAST = '[' + Array.from({ length: 399 }, (_, i) => String.fromCharCode(0xAC00 + i * 28 + 20)).filter(c => !'있겠'.includes(c)).join('') + ']';  // 지난 일을 말하는 글자(했·렀·쳤 …): 받침 ㅆ 가운데 있·겠만 뺀다
const ADMIT_GUESS = new RegExp(`(?<!인\\s{0,2})(?:것|거|건)\\s*같|${PAST}을\\s*(?:수도|지도|것|거|겁)|(?:적|사실|바)(?:이|은|도)?\\s*있`);
const PAST_END = new RegExp(`${PAST}(?:습니다만?|어요|지요|죠|지만|는데|으나)[,.!]?$`);
const ADVERSE = /욕|폭언|고함|막말|반말|비속어|모욕|비하|협박|위협|소리(?:를|도)?\s*(?:질|지르|쳤)|때[리렸린]|폭행|밀[었쳤친치]|던[졌진지]|꼬집|만[졌진지]|성희롱|추행|성폭력|성비위|폭력|괴롭힘|갑질|차별|배제|제외했|따돌|뺐|누락|빠뜨|허위|조작|위조|변조|위변조|파기|폐기|삭제|은폐|인멸|훼손|횡령|유용|착복|배임|기망|사적으로|사적(?:인)?\s*(?:심부름|부탁|용무)|개인(?:적|적인)?\s*(?:용도|용무|카드|계좌|으로|택배|심부름)|외부\s*(?:강의|출강|강연)|겸직|(?:결재|승인|허락|동의)\s*없이|금품|뇌물|접대|향응|강요|강압|회유|보복|불이익|편파|청탁|알선|특혜|부정\s*(?:채용|청탁|선발|집행|수급|청구|입학|행위)|직권\s*남용|권한\s*남용|월권|비밀\s*누설|정보\s*유출|누설|유출|무단(?:으로)?\s*(?:반출|이탈|결근|열람|사용|지출|결재|자리)|방조|묵인|직무\s*(?:유기|태만)|고의로|임의로|부당하|위법|불법|실수로|새끼|병신|미친|꺼져|닥[쳐치]|XX|××/;
const YES = /^(?:네|예|넵|그렇습니다|그랬습니다|맞습니다|사실입니다)(?=$|[\s,.])/;
const ASK_ACT = new RegExp(`(?:한|된|은|던|친|린|준|쓴|간|낸|본|킨|긴|빈|신|진|민|핀|틴|닌|딘|운|온)\\s*(?:사실|적|것|일)|${PAST}(?:습니까|나요|어요|지요|죠)`);  // "~한 사실이 있습니까", "~하였습니까"
const ASK_OPEN = /어떤|어떻게|어떠[하했한]|어땠|무엇|무슨|왜|언제|누가|누구|어디|몇|얼마|이유|경위|설명|말씀/;
const ASK_FORMAL = /거부권|변호인|조력|신뢰관계인|열람|날인|조서/;  // 조사 절차를 묻는 말
const MITIGATE = /죄송|미안|사과|반성|후회|잘못(?:했|하였|한|을|이|입|은)/;

// 답을 뜻이 바뀌는 자리(문장 끝, ~지만, ~는데, 부정어 뒤 ~고/여/서)에서 나눈다: "욕은 했지만 | 때리지는 않았습니다", "화를 참지 못하고 | 욕을 한 사실은 맞습니다"
const answerClauses = text => String(text || '').normalize('NFC').replace(/\s*\n\s*/g, ' ')
  .split(/(?<=[.!?。])\s+|(?<=지만|다만|[는은한인던]데|[했았었였겠]으나)[,\s]+|(?<=(?:않|없|아니|못하|않았|없었|아니었|못했)(?:고|으며|며|여서|여|아서|어서))[,\s]+|(?<=(?:부인|부정|반박)(?:하(?:고|며|나|되|면서)|(?:했|하였)(?:고|으며|으나)))[,\s]+/)
  .map(c => c.trim()).filter(Boolean);
const deniesAct = c => { const t = c.replace(SOFT_NEG, ' '); return DENY_WORD.test(t) && !NOT_ACT.test(t); };
const aboutOther = c => OTHER_SUBJ.test(c) && !SELF_SUBJ.test(c) && !THEIR_WORDS.test(c);
// 두 글이 같은 일을 말하는지: 흔한 말을 뺀 낱말 안의 두 글자 조각이 하나라도 겹치는지 본다("욕"은 한 글자라 따로 본다)
const EMPTY_WORD = /^(?:(?:하였|했|한|하|있|없|않|그런|그렇|그랬|맞|피?신고인|참고인|진술|사실|인정|저|제|본인|전혀|절대).*|네|예)$/;
function wordPieces(t) {
  const out = new Set();
  for (const w of t.normalize('NFC').split(/[^가-힣]+/)) {
    const k = w.replace(EMPTY_WORD, '').replace(/(?:하였|했|하지|한|하는)?(?:습니[까다]만?|지만|는데)?$/, '');
    if (/욕|쌍시옷|비속어/.test(k)) out.add('욕');
    for (let i = 0; i < k.length - 1; i++) out.add(k.slice(i, i + 2));
  }
  return out;
}
const sharesWord = (a, b) => { const y = wordPieces(b); return [...wordPieces(a)].some(x => y.has(x)); };
// 인정 여부 대조용 행위 토큰: 장소·시점·직책·일반 배경 명사를 제외하고 한국어 용언 활용(밀친↔밀쳤, 던진↔던졌, 잡은↔잡았)을 공통 어간으로 정규화한다.
const CONTEXT_WORD_RE = /^(?:회의실|사무실|휴게실|상담실|대기실|강의실|훈련장|복도|창고|식당|현장|장소|자리|당시|당일|그날|이날|다음|오전|오후|저녁|밤|아침|새벽|사건|조사|관련|부분|경위|내용|상황|일정|회의|직원|팀장|과장|부장|차장|대리|주임|사원|대표|선생|선수|코치|감독|가한|대한|관한|취지|표현|정확한|기억|사실|진술|인정|시인|본인|자신|상대방|피해자)$/;
function normalizeVerbStem(w) {
  if (w.length < 2) return '';
  const last = w.charCodeAt(w.length - 1) - 0xAC00;
  if (last < 0 || last > 11171) return '';
  const cho = Math.floor(last / 588), jung = Math.floor((last % 588) / 28), jong = last % 28;
  if (jong === 4 || jong === 8 || jong === 20) {
    const baseJung = jong === 20 ? (jung === 6 ? 20 : jung === 14 ? 13 : jung === 9 ? 8 : jung) : jung;
    return w.slice(0, -1) + String.fromCharCode(0xAC00 + cho * 588 + baseJung * 28);
  }
  return '';
}
function actPieces(t) {
  const out = new Set();
  for (const raw of String(t || '').normalize('NFC').split(/[^가-힣]+/)) {
    if (!raw) continue;
    const base = raw
      .replace(EMPTY_WORD, '')
      .replace(/(?:하였|했|하지|한|하는)?(?:습니[까다]만?|지만|는데|어요|아요|여요|지요|죠)?$/, '');
    if (!base) continue;
    const vMatch = base.match(/^([가-힣])(?:았|었|였|은|을|지)$/);  // 잡았/잡은/잡지, 받았/받은/받지 등 1음절 어간 용언
    const w = base.replace(/(?:에서(?:는|도)?|에게(?:는|도)?|으로(?:는|도)?|부터|까지|께서(?:는|도)?|[은는이가을를의에로과와도만])$/, '');
    if (!w || EMPTY_WORD.test(w) || CONTEXT_WORD_RE.test(w)) continue;
    if (vMatch) out.add('v:' + vMatch[1]);
    if (/욕|쌍시옷|비속어/.test(w)) out.add('욕');
    if (/고성|언성|소리|고함|목소리/.test(w)) out.add('고성');
    if (/때[리렸린]|폭행|구타/.test(w)) out.add('폭행');
    const norm = normalizeVerbStem(w);
    if (norm && norm.length >= 2) out.add(norm);
    for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2));
  }
  return out;
}
const sharesAct = (a, b) => { const y = actPieces(b); return [...actPieces(a)].some(x => y.has(x)); };
// 한국어 SOV 주절 극성 판정: 인정 동사 직전 명사화 표지(사실을·점을·사실임을 등)와 선행 부정·양보 부사절(~지 않고·~없는데도·~않은 채·~없이 등)을 분리해 핵심 서술절만 남긴다.
const CLAIM_NOM_TAIL_RE = /(?:^|\s)(?:사실|점|것|바|경위|부분|행위|혐의|내용|여부|태도|행동|언행|말|발언|잘못|책임)(?:에\s*(?:대해(?:서)?|대한|관해(?:서)?|관한)|을\s*(?:모두|전부|일부)|임을|임은|임이|임|이라는|이라고|이라|은|는|이|가|을|를|에|도|만|의)?\s*$/;
const CLAIM_ADV_SPLIT_RE = /(?:(?:지(?:는|도|만)?\s*(?:않|아니하|못)(?:고|으며|며|면서|면서도|은\s*채|은\s*상태에서|은데도|았는데도|었는데도|았음에도|었음에도|았으나|었으나|으나|지만|았지만|었지만|는데|게))|(?:(?:않|아니하|못|없|아니)(?:고|으며|며|면서|면서도|은\s*채|는\s*채|은\s*상태에서|는\s*상태에서|는데도|은데도|았는데도|었는데도|었음에도|았음에도|음에도|았으나|었으나|으나|지만|았지만|었지만|였지만|는데|게))|(?:(?:부인|부정|반박|다투|거부)(?:하)?(?:고|며|으며|면서|면서도|으나|았으나|었으나|했지만|하였으나|지만|는데|는\s*한편|는\s*반면))|(?:(?:[가-힣]|도)\s*없이)|(?:(?:지만|으나|는데|는데도|은데도|더라도|지라도|음에도|에도\s*불구하고|는\s*한편|는\s*반면)[,，]))[,，]?\s+/;
const HEAD_NEG_END_RE = /(?:지(?:는|도|만)?\s*(?:않|아니하|못)(?:은|는|던|았|었|았었|었었|다|다고|다는|음|음을|음은|음이|았음|었음|았음을|었음을|았다는|었다는|았다고|었다고)?|(?:않|아니하|못|없|아니)(?:은|는|던|았|었|였|다|다고|다는|음|음을|음은|음이|았음|었음|았음을|었음을|았다는|었다는|았다고|었다고|함|했|한)|못한|못했|못하였|없는|없던|없었|없음|없음을|없다는|없다고|아닌|아니었|아님|아니라는)$/;
const CLAIM_COMMA_FACT_RE = /(?:사실|점|것|바|행위|혐의|발언|언행|말)(?:[은는이가을를도]|\s*등)?$|(?:하며|하면서|하고|하였고|했고|되었고|됐고|[았었였]고|[가-힣](?:으)?며|[가-힣]면서)$/;
const CLAIM_COMMA_CONTRAST_RE = /(?:부인|부정|반박|거부|아니라고|없다고|않았다고|않는다고|못했다고|기억나지|모른다고)/;
function isSubstantiveClaimSeg(seg) {
  const s = String(seg || '').normalize('NFC').trim();
  if (!s || CLAIM_COMMA_CONTRAST_RE.test(s)) return false;
  return ADVERSE.test(s) || conceptTags(s).size > 0 || CLAIM_COMMA_FACT_RE.test(s);
}
const CLAIM_COMMA_MOD_RE = /^(?:즉|특히|예컨대|가령|예를\s*들어|구체적으로)(?![가-힣])|(?:에서|에게|으로|까지|부터|동안|당시|직후|직전|과정에서|자리에서|중|중에|가운데)$/;
function isTrailingClaimSeg(seg, hadNomTail = false) {
  const s = String(seg || '').normalize('NFC').trim();
  if (!s || CLAIM_COMMA_CONTRAST_RE.test(s) || CLAIM_COMMA_MOD_RE.test(s)) return false;
  const last = s.charCodeAt(s.length - 1) - 0xAC00;
  if ((last >= 0 && last <= 11171 && last % 28 === 4) || /[은는던]$/.test(s)) return true;
  return hadNomTail && actPieces(s).size > 0;
}
function headPredicateClause(claim) {
  let s = String(claim || '').normalize('NFC').replace(/[,，·\s]+$/, '');
  for (let i = 0; i < 2; i++) {
    const next = s.replace(CLAIM_NOM_TAIL_RE, '').replace(/[,，·\s]+$/, '');
    if (next === s || !next) break;
    s = next;
  }
  const parts = s.split(CLAIM_ADV_SPLIT_RE).map(p => p.trim()).filter(Boolean);
  let head = parts.at(-1) || s;
  if (/[,，]/.test(head)) {
    const segs = head.split(/\s*[,，]\s*/).map(p => p.trim()).filter(Boolean);
    while (segs.length > 1 && !isSubstantiveClaimSeg(segs[0])) segs.shift();
    head = segs.join(', ');
  }
  return head;
}
function isHeadOmissionClaim(claim) {
  const head = headPredicateClause(claim);
  return !!head && HEAD_NEG_END_RE.test(head.replace(SOFT_NEG, ' ').trim()) && !NOT_ACT.test(head);
}
// 중립 진술(stated)만으로 인정을 허용할 때는 비위 표지 부재뿐 아니라 주절 핵심 행위 술어(마지막 실질 토큰) 일치와 과반 토큰 일치를 함께 요구해 목록 밖 비위 우회를 구조적으로 막는다.
const LIGHT_PRED_RE = /^(?:한|된|하는|되는|했던|됐던|하였던|가한|가했|행한|행했|이루어진|발생한|있었|있던|있는|관련된|해당하는|따른|대한|관한|위한|통한)$/;
function statedSupportsClaim(claim, c, claimAdverse) {
  if (claimAdverse && !ADVERSE.test(c)) return false;
  const head = headPredicateClause(claim);
  const rawTokens = head.split(/[^가-힣]+/).filter(Boolean);
  const tokens = [];
  for (const raw of rawTokens) {
    if (LIGHT_PRED_RE.test(raw)) continue;
    const pcs = actPieces(raw);
    if (pcs.size) tokens.push(pcs);
  }
  if (!tokens.length) return false;
  const target = actPieces(c);
  const hit = pcs => [...pcs].some(x => target.has(x));
  // 핵심 술어(문장 끝 행위 어절)가 중립 진술에 없으면 목적어 명사 1개 일치만으로 통과시키지 않는다.
  if (!hit(tokens.at(-1))) return false;
  const matched = tokens.filter(hit).length;
  return matched >= Math.ceil(tokens.length * 0.6);
}
// 실제 인정(admitted)에만 적용하는 조사·감사 도메인 분리 개념 동치군(반말↔욕설, 폭언↔폭행, 금품↔향응, 물품 사적 이용↔공금 횡령처럼 쟁점이 다른 행위는 엄격 분리).
const ACT_CONCEPTS = [
  ['@VERBAL_ABUSE', /욕설|(?<![가-힣])욕(?=[을를은는이가도하했한\s,.]|$)|쌍시옷|비속어|막말|폭언|모욕|비하|거친\s*(?:말|표현|언행)|심한\s*(?:말|욕|표현)/],
  ['@BRIBE', /금품|현금|돈(?:을|이|은)?\s*(?:받|수수|건네|챙)|봉투|상품권|뇌물|선물(?:을|이|은)?\s*(?:받|수수)|사례금|뒷돈|리베이트|금전(?:을|적)?\s*(?:수수|수령|받)/],
  ['@ASSAULT', /폭행|구타|때[리렸린]|(?:어깨|얼굴|머리|등|팔|다리|몸|뺨|가슴|손)[를을의]?\s*(?:세게\s*)?(?:친|쳤|치|때|밀|잡아당|가격)|밀[었쳤친]|가격(?:하|했|한)|신체(?:적)?\s*(?:접촉|폭력|가해|유형력)|유형력/],
  ['@FORGERY', /허위(?:로)?\s*(?:작성|기재|보고|청구|입력|서류|공문|문서)|거짓(?:으로)?\s*(?:작성|기재|보고|청구|입력|적)|사실과\s*다르게\s*(?:작성|기재|보고|적)|위조|변조|조작|꾸며\s*(?:적|쓰|작성|만들)/],
  ['@ENTERTAIN', /향응|술접대|식사\s*접대|골프\s*접대|유흥\s*접대|접대(?:를|도)?\s*(?:받|수수|응)|술자리(?:를|에서)?\s*(?:제공받|접대|얻어먹)/],
  ['@AWOL', /무단\s*(?:이탈|결근|외출|조퇴)|무단(?:으로)?\s*(?:자리|근무지|사무실|직장)[를을]?\s*(?:비우|비웠|비운|이탈|떠나|떠났|떠난)|(?:자리|근무지|사무실|직장)[를을]?\s*무단(?:으로)?\s*(?:비우|비웠|비운|이탈|떠나|떠났|떠난)|(?:승인|허락|보고|결재)\s*없이\s*(?:자리|근무지|사무실|직장)[를을]?\s*(?:비우|비웠|비운|이탈|떠나|떠났|떠난)|근무\s*시간(?:에|중)\s*(?:자리|근무지)[를을]?\s*(?:비우|비웠|비운|이탈)/],
  ['@ASSET_MISUSE', /(?:공용|관용|기관|회사|부서|업무용)\s*(?:차량|자동차|승합차|노트북|컴퓨터|장비|비품|물품|시설|기기).{0,22}(?:개인|사적|목적\s*외|임의)|(?:차량|노트북|컴퓨터|장비|비품|물품|시설|기기)[를을]?\s*(?:개인\s*(?:용무|용도|목적)|사적(?:으로)?)\s*(?:이용|사용|쓰|썼|쓴|몰|몬|반출|대여)/],
  ['@EMBEZZLE', /(?:공금|예산|자금|사업비|보조금|회비|법인\s*카드|기관\s*계좌|기금|지원금).{0,22}(?:개인|사적|목적\s*(?:외|과\s*다르)|임의|다른\s*데|돌려|유용|횡령|착복|배임)|횡령|착복|배임|(?:공금|예산|자금|사업비|보조금|회비|기금)\s*유용/],
  ['@OUTSIDE_LECTURE', /외부\s*(?:강의|출강|강연|자문|기고|활동)|겸직(?:\s*(?:허가|승인|위반|활동))?/],
  ['@PERSONAL_ERRAND', /사적(?:인|으로)?\s*(?:심부름|부탁|용무\s*(?:지시|부탁|수행))|개인(?:적|적인)?\s*(?:택배|심부름|업무|용무|물건|일)[를을]?\s*(?:수령|부탁|지시|시키|시켰|시킨|처리|배달|심부름)|(?:택배\s*수령|아이\s*하원|등하원|차량\s*운전|사적\s*업무)[를을]?\s*(?:부탁|지시|시키|시켰|시킨)/],
  ['@LEAK', /(?:비밀|정보|자료|문서|시험\s*문제|입찰\s*정보)[를을]?\s*(?:외부|제3자|업체|타인|학생)?(?:에|에게)?\s*(?:무단\s*)?(?:유출|누설|반출|알려\s*주|건네|넘기|보여\s*주|귀띔)/],
];
function conceptTags(t) {
  const s = String(t || '').normalize('NFC');
  const out = new Set();
  for (const [tag, re] of ACT_CONCEPTS) if (re.test(s)) out.add(tag);
  return out;
}
const sharesConcept = (a, b) => { const y = conceptTags(b); return [...conceptTags(a)].some(x => y.has(x)); };
// 주절 부작위("안전조치를 이행하지 않은 사실을 인정하였다") 대조: 소홀·누락·거부·이중부정의 부인은 부작위 인정이 아니라 부작위 부인이다.
const OMISSION_FAULT_RE = /소홀|누락|빠뜨|빠트|빼먹|건너뛰|생략|태만|유기|방치|방임|해태|박탈|거부|불응|불이행|미(?:이행|실시|보고|작성|통보|제출|부여|준수|조치|확인|점검|기재|신고|결재|승인|지급|반환|첨부|구비|비치|교육|안내|고지|등록|청구|납부|흡)|불충분|게을리|외면|묵살|묵인|방관|위반|어[기겼긴]|회피|기피|배제|차단|방해|불참|결석|결근/;
const OMISSION_ADMIT_RE = /누락|빠뜨|빠트|빼먹|건너뛰|생략|소홀|태만|유기|방치|방임|해태|미(?:이행|실시|보고|작성|통보|제출|부여|준수|조치|확인|점검|기재|신고|결재|승인|지급|반환|첨부|구비|비치|교육|안내|고지|등록|청구|납부|흡)|불이행|불충분|없이|못\s*(?:한|했|하)|하지\s*않|안\s*(?:한|했)/;
const DOUBLE_NEG_OMISSION_RE = /(?:지(?:는|도|만)?\s*(?:않|아니하|못)(?:은|았|었|다|다는|다고)?|안\s*(?:한|했)|못\s*(?:한|했))[^.!?。,]{0,24}(?:없|아니|아닙|부인|무근)/;
const OMISSION_LIGHT_VERB_RE = /^(?:이행|실시|수행|진행|부여|제공|마련|취|조치|처리|이루)$/;
const BARE_DENIAL_RE = /^(?:아니(?:요|오|야|에요|예요|다|니다)?|아닙니다|안\s*(?:했|하였|하)(?:습니다|어요|아요|다)?|못\s*(?:했|하였|하)(?:습니다|어요|아요|다)?|(?:전혀|절대|일절)?\s*없(?:습니다|어요|다)?|그런\s*(?:적|사실)[이가은는도]?\s*(?:(?:전혀|절대|일절)\s*)?없(?:습니다|어요|다)?)[.!?,~\s]*$/;
const isBareDenial = r => bareAnswer(r) || BARE_DENIAL_RE.test(String(r || '').normalize('NFC').trim());
function isDoubleNegOmission(raw, q = '') {
  const r = String(raw || '').normalize('NFC');
  const rSoft = r.replace(SOFT_NEG, ' ');
  if (DOUBLE_NEG_OMISSION_RE.test(rSoft)) return true;
  if (OMISSION_FAULT_RE.test(r) && DENY_WORD.test(rSoft) && !NOT_ACT.test(r)) return true;
  const qSoft = String(q || '').normalize('NFC').replace(SOFT_NEG, ' ');
  if (isBareDenial(r) && (OMISSION_FAULT_RE.test(q) || DENY_WORD.test(qSoft))) return true;
  return false;
}
function omissionActionPhrase(head) {
  let s = String(head || '').normalize('NFC').replace(SOFT_NEG, ' ').trim();
  s = s.replace(/((?:^|\s)[가-힣])지(?:는|도|만)?\s*(?:않|아니하|못)(?:은|는|던|았|었|았었|었었|다|다고|다는|음|음을|음은|음이|았음|었음|았음을|었음을|았다는|었다는|았다고|었다고)?$/, '$1지');
  s = s.replace(HEAD_NEG_END_RE, '').trim();
  s = s.replace(/([가-힣]{2,})하$/, '$1').replace(/(?:^|\s)하$/, '').trim();
  return s;
}
function omissionSupportsClaim(head, entry, isAdmitted) {
  const posHead = omissionActionPhrase(head);
  const rawWords = posHead.split(/[^가-힣]+/).filter(Boolean);
  const tokens = [];
  let lastRaw = '';
  for (const w of rawWords) {
    if (LIGHT_PRED_RE.test(w)) continue;
    const pcs = actPieces(w);
    if (pcs.size) { tokens.push(pcs); lastRaw = w; }
  }
  if (!tokens.length) return false;
  const raw = String(entry.raw || '').normalize('NFC');
  const q = String(entry.q || '').normalize('NFC');
  const bare = isAdmitted ? bareAnswer(raw) : isBareDenial(raw);
  const qSoft = q.replace(SOFT_NEG, ' ');
  if (!isAdmitted) {
    if (isDoubleNegOmission(raw, q)) return false;
    const qSafe = !!q && !OMISSION_FAULT_RE.test(q) && !DENY_WORD.test(qSoft);
    const ctx = bare ? (raw + ' ' + q) : (qSafe ? (raw + ' ' + q) : raw);
    const target = actPieces(ctx);
    const rawTarget = actPieces(raw);
    const hit = pcs => [...pcs].some(x => target.has(x));
    const rawHit = pcs => [...pcs].some(x => rawTarget.has(x));
    if (!bare && !tokens.some(rawHit)) return false;
    const matched = tokens.filter(hit).length;
    if (hit(tokens.at(-1)) && matched >= Math.ceil(tokens.length * 0.6)) return true;
    if (tokens.length >= 2 && OMISSION_LIGHT_VERB_RE.test(lastRaw) && tokens.slice(0, -1).every(hit)) return true;
    return false;
  }
  const admitsOmission = OMISSION_ADMIT_RE.test(raw) || (bare && OMISSION_ADMIT_RE.test(q));
  if (!admitsOmission) return false;
  const ctx = raw + (q ? ' ' + q : '');
  const target = actPieces(ctx);
  const rawTarget = actPieces(raw);
  const hit = pcs => [...pcs].some(x => target.has(x));
  const rawHit = pcs => [...pcs].some(x => rawTarget.has(x));
  if (!bare && !tokens.some(rawHit)) return false;
  const matched = tokens.filter(hit).length;
  if (matched >= Math.ceil(tokens.length * 0.6)) return true;
  if (tokens.length >= 2 && tokens.slice(0, -1).every(hit)) return true;
  return false;
}
// 접속 결합된 복수 행위("반말을 하며 폭행한", "지각을 하고 근무일지를 허위로 조작한")를 행위 단위별로 분해해 모든 단위가 개별 입증될 때만 통과시킨다.
const CLAIM_CONJ_SPLIT_RE = /(?<=(?:하며|하면서|하고|하였고|했고|되었고|됐고|[았었였]고|[가-힣](?:으)?며|[가-힣]면서|뿐만\s*아니라|뿐\s*아니라|은\s*물론|는\s*물론))[,，]?\s+|\s+(?:및|뿐만\s*아니라|뿐\s*아니라)\s+|(?<=[을를에]\s+[가-힣]{1,3}(?<![다라냐자신보경참사공권비창재])고)[,，]?\s+/;
const GENERIC_EVAL_ACT_RE = /^(?:부적절|부당|잘못|문제|과도|경솔|불미스럽|부적합)(?:하|한|된|스러운|스런)?\s*(?:언행|말|발언|행동|행위|태도|처신)(?:을|를|이|가)?\s*(?:하|한|했|하였)?$/;
function splitClaimUnits(head, hadNomTail = false) {
  const base = String(head || '').normalize('NFC').trim();
  if (!base) return [];
  const isClaimSeg = s => ADVERSE.test(s) || conceptTags(s).size > 0;
  // 1차: 접속 표현 분리 후, 쉼표(,)로 대등한 두 행위·사실이 나열된 경우("서류를 위조한 사실, 거친 표현을 사용한 점")도 단위별로 분리한다.
  // 앞쪽 조각이 시간·장소·상황 부사구("당시 회의 중, 거친 표현을 사용한 점")면 뒤쪽 행위와 합쳐 오탐을 막는다.
  const stage1 = [];
  for (const part of base.split(CLAIM_CONJ_SPLIT_RE).map(p => p.trim()).filter(Boolean)) {
    if (/[,，]/.test(part)) {
      const rawSubs = part.split(/\s*[,，]\s*/).map(s => s.trim()).filter(Boolean);
      if (rawSubs.length >= 2) {
        const merged = [];
        let leadMod = '';
        rawSubs.forEach((seg, idx) => {
          const substantive = isSubstantiveClaimSeg(seg) || (idx === rawSubs.length - 1 && merged.length >= 1 && isTrailingClaimSeg(seg, hadNomTail));
          if (!substantive) {
            if (!merged.length) leadMod = leadMod ? `${leadMod}, ${seg}` : seg;
            else merged[merged.length - 1] = `${merged[merged.length - 1]}, ${seg}`;
          } else {
            merged.push(leadMod ? `${leadMod}, ${seg}` : seg);
            leadMod = '';
          }
        });
        if (leadMod && merged.length) merged[merged.length - 1] = `${merged[merged.length - 1]}, ${leadMod}`;
        if (merged.length >= 2) {
          stage1.push(...merged);
          continue;
        }
      }
    }
    stage1.push(part);
  }
  const out = [];
  for (const p of stage1) {
    if (p.includes('·')) {
      const sub = p.split(/\s*·\s*/).map(s => s.trim()).filter(Boolean);
      if (sub.length >= 2 && sub.some(isClaimSeg)) {
        const leadObj = sub[0].match(/^(.+?)\s+\S+$/)?.[1] || '';
        sub.forEach((s, idx) => out.push(idx > 0 && leadObj && !/\s/.test(s) ? `${leadObj} ${s}` : s));
        continue;
      }
    }
    const gw = p.match(/^(.+?)(?:과|와)\s+(.+)$/);
    if (gw && isClaimSeg(gw[1]) && isClaimSeg(gw[2])) {
      out.push(gw[1].trim(), gw[2].trim());
      continue;
    }
    out.push(p);
  }
  return out.length ? out : [base];
}
function admittedSupportsUnit(unit, c, unitAdverse, unitExplicitDeny) {
  const uConcepts = conceptTags(unit);
  if (uConcepts.size > 0) {
    if (sharesConcept(unit, c) && (!unitExplicitDeny || sharesAct(unit, c))) return true;
    return statedSupportsClaim(unit, c, false) && (!unitExplicitDeny || sharesConcept(unit, c));
  }
  if (sharesAct(unit, c)) {
    if (unitExplicitDeny && !statedSupportsClaim(unit, c, false)) return false;
    if (!unitAdverse || ADVERSE.test(c) || conceptTags(c).size > 0 || statedSupportsClaim(unit, c, false)) return true;
  }
  return false;
}
function admittedSupportsClaim(claim, head, c, claimAdverse, explicitDeny) {
  return splitClaimUnits(head).every(u => admittedSupportsUnit(u, c, claimAdverse || ADVERSE.test(u) || conceptTags(u).size > 0, explicitDeny));
}
const bareAnswer = c => !wordPieces(c).size;  // "네, 맞습니다", "제가 했습니다"처럼 질문을 봐야 무슨 일인지 정해지는 답
const withAsk = (c, question) => (bareAnswer(c) ? c + ' ' + question : c);

// 답 하나에서 인정으로 볼 만한 마디를 고른다. question 은 바로 앞 질문(없으면 '')
function admittedClauses(answer, question = '') {
  const parts = answerClauses(answer), denied = parts.filter(deniesAct);
  const q = String(question || '').normalize('NFC');
  const yesNo = !!q && ASK_ACT.test(q) && !ASK_OPEN.test(q) && !DENY_WORD.test(q) && !(ASK_FORMAL.test(q) && !ADVERSE.test(q));
  return parts.filter(raw => {
    const c = raw.replace(REPORTED, '').replace(SOFT_NEG, ' ').trim();
    if (!c || DENY_WORD.test(c) || aboutOther(raw)) return false;
    if (bareAnswer(raw) && !/인정|시인/.test(c) && (YES.test(raw) || ADMIT_CLEAR.test(c))) return (q ? yesNo : parts.length > 1) && !denied.some(d => !q || bareAnswer(d) || sharesWord(d, q));
    const word = (c.match(ADVERSE) || [])[0];
    if (ADMIT_CLEAR.test(c)) {
      // 물은 일은 부인하면서 다른 일만 맞다고 한 답은 고르지 않는다: "술을 따라 준 것은 맞지만 손을 잡지는 않았습니다", "아니오. 사전에 받은 견적서가 맞습니다"
      const refused = /^아니|^아닙/.test(parts[0]) || (!!q && denied.some(d => sharesWord(d, q)));
      return !refused || /인정|시인/.test(c) || (!!word && !denied.some(d => d.includes(word))) || (!!q && sharesWord(c, q) && !/^아니|^아닙/.test(parts[0]));
    }
    if (BLAME.test(c)) return false;
    // 여기부터는 말투만으로는 무엇을 인정했는지 알 수 없는 답이다: 같은 답에서 부인하고 있으면 고르지 않는다
    if (denied.length && !(word && !denied.some(d => d.includes(word)))) return false;
    if (ADMIT_GUESS.test(c)) return !!word || yesNo;
    if (PAST_END.test(c)) return !!word || (yesNo && (YES.test(raw) || bareAnswer(raw) || sharesWord(c, q)));
    return false;
  });
}
function respondentAnswers(sources) {
  const out = [];
  for (const s of sources) if (sourceRole(s, sources) === '피신고인') for (const b of quoteBlocks(s.text)) if (!b.ask) out.push({ ...b, name: s.name });
  return out;
}
// 질문 맥락을 함께 주어 짧은 답의 인정 범위를 화면에서 확인할 수 있게 한다. 너무 많으면 불리한 낱말이 든 답을 먼저 남긴다.
function statementMatches(sources, match, max) {
  if (max <= 0) return [];
  let hits = respondentAnswers(sources).filter(match);
  if (hits.length > max) {
    const keep = new Set([...hits].sort((a, b) => ADVERSE.test(b.text + b.question) - ADVERSE.test(a.text + a.question)).slice(0, max));
    hits = hits.filter(b => keep.has(b));
  }
  return hits.map(b => ({ name: b.name, line: (b.qa ? '답 ' : '') + b.text, question: b.question ? '문 ' + b.question : '' }));
}
function admissionsOf(sources, max = 15) { return statementMatches(sources, b => admittedClauses(b.text, b.question).length > 0, max); }
function mitigationsOf(sources, max = 15) {
  return statementMatches(sources, b => answerClauses(b.text).some(c => MITIGATE.test(c) && !BLAME.test(c) && !DENY_WORD.test(c.replace(SOFT_NEG, ' ')) && !aboutOther(c)), max);
}

// 문장으로 나눈다. "2026. 4. 1. 회의에서"나 "나. 피신고인"의 마침표에서는 끊지 않고, 문장 뒤에 붙은 [자료명]은 그 문장에 남긴다
const sentencesOf = text => String(text || '').normalize('NFC').split('\n')
  .flatMap(l => l.replace(/([^\s.][^\d\s.][.!?。])((?:\s*\[[^\[\]\n]*\])*)\s+(?=[^\s\[])/g, '$1$2\u0001').split('\u0001')).map(s => s.trim()).filter(Boolean);
const PARTY = '피신고인|신고인|참고인|피해자|관계인|목격자|기관';
const respondentNames = sources => [...new Set(sources.filter(s => sourceRole(s, sources) === '피신고인').flatMap(s => [...s.text.matchAll(/(?:진술인|피신고인|성\s*명)\s*[:：]?\s*([가-힣]{2,4})(?=[\s(,]|$)/gm)].map(m => m[1])))];
// 문장마다 누구의 말로 적혔는지 함께 준다. 문장에 주어가 없으면 "나. 피신고인 (정다온)" 같은 바로 위 소제목의 사람으로 본다
function attributed(text, sources, opts = {}) {
  const roleMap = new Map(partyRoleNames(sources));
  for (const n of respondentNames(sources)) if (!roleMap.has(n)) roleMap.set(n, '피신고인');
  const recip = /^(?:신고인|피신고인)$/.test(opts?.recipientRole || '') ? opts.recipientRole : '';
  const whoList = [PARTY, ...(recip ? ['귀하'] : []), ...[...roleMap.keys()].sort((a, b) => b.length - a.length)];
  const nameMod = `(?:\\s*\\(?[가-힣○]{2,4}\\)?)?(?:\\s*(?:${PERSON_TITLE}|씨|님))?`;
  const who = new RegExp(`(?<![가-힣])(${whoList.join('|')})(?:${nameMod}\\s*측${nameMod}\\s*(에서는|에서도|에서|께서는|께서도|께서|은|는|도|이|가)|${nameMod}(께서는|께서도|께서|은|는|도|이|가))(?=[\\s,])`, 'g');
  const head = new RegExp(`^(?:[가-하]|\\d{1,2}|[①-⑮])\\s*[.)]?\\s*(${PARTY})\\s*(?:\\(|[가-힣]{2,4}\\)?\\s*$|$)`);
  let under = '';
  return sentencesOf(text).map(raw => {
    if (/^(?:[가-하]\.|\(\d+\)|#|■|=|[ⅠⅡⅢⅣⅤⅥ])/.test(raw)) under = (raw.match(head) || [])[1] || '';
    const above = under;  // speaker 는 글을 다 나눈 뒤에 불리므로 이 문장의 소제목을 잡아 둔다
    const line = raw.replace(/\[[^\[\]\n]*\]/g, '').replace(/\(근거\s*[:：][^()\n]+\)/g, '').replace(/["“]([^"”\n]*)["”]/g, '$1').trim();
    const speaker = at => {
      const subj = [...line.slice(0, at).matchAll(who)];
      const josaOf = x => x[2] || x[3];
      const topics = subj.filter(x => TOPIC_JOSA_RE.test(josaOf(x)));
      const hon = subj.filter(x => josaOf(x) === '께서' || josaOf(x) === '에서');
      const main = topics.at(-1) || hon.at(-1) || (above ? null : subj.at(-1));  // "참고인은 피신고인이 …"에서 말한 사람은 참고인이다
      const mainJosa = main ? josaOf(main) : '';
      const sure = main
        ? (TOPIC_JOSA_RE.test(mainJosa) || mainJosa === '께서' || mainJosa === '에서' || (subj.length === 1 && !/(?:^|[.!?。,]\s*)[가-힣]{2,8}(?:께서는|께서도|에서는|에서도|[은는])\s/.test(line.slice(0, main.index))))
        : true;
      const rawWho = main ? main[1] : '';
      const normWho = roleMap.get(rawWho) || ((rawWho === '귀하' && recip) ? recip : (rawWho === '목격자' || rawWho === '관계인' ? '참고인' : rawWho));
      return main ? { who: normWho, from: main.index + main[0].length, sure } : { who: above, from: 0, sure: true };  // sure: '이/가'는 말 속의 주어일 수 있다
    };
    return { raw, line, speaker };
  });
}

// 조건·가정·의문·직접 부정·판단 유보("인정하였다고 보기 어렵다", "인정한 바 없다", "인정하였다면", "인정하였는지 여부")처럼
// 단정적 진술·인정이 아닌 구절은 허위 인정·반대 주장 오탐에서 제외한다.
const CONCESSIVE_CLOSE_RE = new RegExp(`^[^]*(?:(?:하?더라도|지라도|지언정|에도\\s*불구하고|[가-힣]*[음함됨임]에도|으나|지만|는데|${PAST}[아어여]도|(?:[아어여해돼봐줘와]|있어|없어|하여|되어)도)(?:[,，]\\s*|\\s+))`);
function isNonAssertiveClause(line, start, end) {
  const before = line.slice(0, start).replace(/^[^]*[.!?。]\s*/, '');
  // "설령 … 했더라도/높아졌어도/있음에도/있었을지언정, 피신고인은 … 인정하였다"처럼 양보절이 이미 닫힌 뒤의 주절 단정은 가정으로 보지 않는다.
  const clauseBefore = before.replace(CONCESSIVE_CLOSE_RE, '');
  if (/(?:^|[\s,])(?:만약|만일|가령|설령)\s/.test(clauseBefore)) return true;
  const rawTail = line.slice(end, end + 80);
  const cut = rawTail.search(/[.!?。]|(?:으나|지만|는데|하고|하였고|했고|하며|하였으며|으며|,\s)/);
  const tail = (cut >= 0 ? rawTail.slice(0, cut) : rawTail).trim();
  if (!tail) return false;
  const adv = '(?:(?:전혀|절대|결코|일절|도무지|전면|그다지|별로|딱히|쉽게|섣불리|단순히|곧바로|충분히|명확히|분명히|아직|도저히)\\s+)*';
  const frame = '(?:(?:으?로|의)\\s*(?:진술|답변?|말|주장|표현|태도|내용|해명)(?:[가을를은는도]|\\s*(?:하였|했|한|하|보였|보이))?\\s*)?';
  if (new RegExp('^' + frame + adv + '(?:하?지|지)\\s*(?:않|아니하|못)').test(tail)) return true;
  if (new RegExp('^(?:[은는이가도]|의\\s*(?:진술|말|답변?|내용|자료|근거)[은는이가도]?)?\\s*' + adv + '(?:확인되지\\s*않|인정되지\\s*않|찾을\\s*수\\s*없|없(?:[다으고지는을었습어]|$)|아니(?:[다며고지는었습]|$)|어렵|힘들|곤란|불분명|불확실)').test(tail)) return true;
  if (new RegExp('^' + frame + '(?:하였|했|한|하는|할|하|였|었|았)?(?:을\\s*리|리)(?:가|는|도)?\\s*없').test(tail)) return true;
  if (new RegExp('^' + frame + '(?:하였|했|한|하는|할|하|였|었|았)?(?:[다라냐]고[는도만]?|다는|라는)?\\s*(?:(?:진술|답변?|말|주장)[은는이가도]?\\s*)?' + adv + '(?:보기(?:는|가|도|에는)?\\s*(?:어렵|힘들|곤란)|하기(?:는|가|도|에는)?\\s*(?:어렵|힘들|곤란)|할\\s*수(?:가|는|도)?\\s*없|볼\\s*(?:수(?:가|는|도)?\\s*없|여지(?:가|는|도)?\\s*(?:없|부족|희박|드물|확인되지\\s*않)|(?:만한\\s*)?(?:자료|근거|정황|사정|증거|기록|진술)[이가은는도]?\\s*(?:없|부족|확인되지\\s*않|인정되지\\s*않|찾을\\s*수\\s*없))|(?:단정|판단|인정|추단|해석|평가)(?:하기(?:는|가|도)?|할\\s*수(?:가|는|도)?)\\s*(?:어렵|힘들|곤란|없)|(?:가정|전제)(?:하|할|해)|확인되지\\s*않|인정되지\\s*않|(?:증거|자료|근거|정황|기록|진술|사정)[이가은는도]?\\s*(?:없|부족|확인되지\\s*않|인정되지\\s*않|찾을\\s*수\\s*없))').test(tail)) return true;
  if (new RegExp('^(?:하였|했|한|하는|할|하|였|었|았)?(?:(?:을지|ㄹ지|는지|인지|은지|ㄴ지|을는지|을까|ㄹ까)(?:[은는도]|의)?\\s*' + adv + '(?:여부|의문|불분명|불확실|모호|알\\s*수\\s*없|확인되지\\s*않|확실하지\\s*않|명확하지\\s*않|분명하지\\s*않|미지수|단정|판단|검토|확인|가늠))').test(tail)) return true;
  if (/^(?:하였|했|한|하는|할|하|였|었|았)?(?:[다라냐]고[는도만]?\s*)?(?:하?더라도|다면|라면|으면|을\s*경우|할\s*경우|한\s*경우|(?:을지|ㄹ지|는지|인지|은지|ㄴ지)\s*여부|여부(?:[가을를은는에]|\s|$))/.test(tail)) return true;
  return false;
}

// 결과물이 "피신고인은 …을 인정하였다"(또는 "맞다고 진술하였다")라고 썼는데 피신고인 답에서 그런 말을 찾지 못한 문장을 고른다.
// 부인한 사람을 인정한 사람으로 적는 것이 가장 무거운 오류라, 하나라도 있으면 사람이 원문을 확인할 때까지 저장을 막는다(부르는 쪽).
function unsupportedAdmissions(text, sources, opts = {}) {
  const answers = respondentAnswers(sources);
  if (!answers.length) return [];
  const pick = f => answers.flatMap(b => f(b).map(raw => ({ raw, q: b.question || '', text: withAsk(raw, b.question) })));
  const admitted = pick(b => admittedClauses(b.text, b.question));
  const denied = pick(b => answerClauses(b.text).filter(deniesAct));
  const stated = pick(b => answerClauses(b.text).filter(c => !deniesAct(c) && !aboutOther(c)));  // 다툼 없는 설명("업무 지시 발언은 했습니다")
  const out = [];
  const ADMIT_RE = /(?<![불미])(?:인정|시인|자인|자백|수긍|실토)(?:하였|했|하고|하며|하면서|하나|하지만|한다|합니다|해요|한\s*(?:바|점|사실)|하는\s*(?:취지|진술|답)|함)|(?:맞다|사실이라|사실이\s*있다)고\s*(?:진술|답변?|인정|밝혔|밝히|말|설명|확인|언급|응답)|사실임을\s*(?:인정|시인|확인|밝혔|밝히|수긍)|(?:부인|부정|반박)(?:하지(?:[는도만]|조차)?|치)\s*(?:않|아니하|못)|다투(?:지(?:[는도만]|조차)?|치)\s*(?:않|아니하|못)|이의(?:를|도)?\s*제기(?:하지(?:[는도만]|조차)?|치)\s*(?:않|아니하|못)|(?:인정|시인)(?:하지\s*않을\s*수\s*없|할\s*수(?:가|는|도)?\s*밖에\s*없)|잘못을\s*(?:빌|시인|인정)|책임을\s*통감|(?:언행|잘못|행위|발언|사실|주장)[^.!?。\n,]{0,24}(?:받아들였|받아들이|받아들인|수용하였|수용했|수용한|수용함|수용합니)/g;
  for (const { line, speaker } of attributed(text, sources, opts)) {
    for (const m of line.matchAll(ADMIT_RE)) {
      if (isNonAssertiveClause(line, m.index, m.index + m[0].length)) continue;
      const s = speaker(m.index);
      if (s.who !== '피신고인') continue;
      const claim = line.slice(s.from, m.index);
      const head = headPredicateClause(claim);
      const negative = isHeadOmissionClaim(claim);  // 주절 자체가 부작위("알리지 않은 사실을 인정하였다")일 때만 참
      let ok = false;
      if (negative) {
        ok = denied.some(d => omissionSupportsClaim(head, d, false)) || admitted.some(a => omissionSupportsClaim(head, a, true));
      } else {
        const units = splitClaimUnits(head, CLAIM_NOM_TAIL_RE.test(claim.replace(/[,，·\s]+$/, '')));
        ok = units.length > 0 && units.every(unit => {
          const uConcepts = conceptTags(unit);
          const unitAdverse = ADVERSE.test(unit) || uConcepts.size > 0 || (units.length === 1 && ADVERSE.test(claim));
          const unitExplicitDeny = denied.some(d => !isDoubleNegOmission(d.raw, d.q) && (sharesAct(unit, d.text) || (uConcepts.size > 0 && sharesConcept(unit, d.text))));
          if (GENERIC_EVAL_ACT_RE.test(unit) && !unitExplicitDeny) {
            return admitted.some(a => ADVERSE.test(a.text) || conceptTags(a.text).size > 0 || MITIGATE.test(a.text));
          }
          return admitted.some(a => admittedSupportsUnit(unit, a.text, unitAdverse, unitExplicitDeny))
            || (!unitExplicitDeny && !denied.some(d => !isDoubleNegOmission(d.raw, d.q) && sharesWord(unit, d.text)) && stated.some(st => statedSupportsClaim(unit, st.text, unitAdverse)));
        });
      }
      if (!ok) { out.push(line.slice(0, 120)); break; }
    }
  }
  return [...new Set(out)];
}

// 따옴표 없이 옮긴 말("…겠다고 말하였다", "…다고 진술하였다")의 낱말이 자료에 거의 없으면 지어낸 말로 보고 알린다.
// 말끝과 조사는 옮기면서 바뀌므로 글자 그대로가 아니라 낱말 앞 두 글자로 본다. 셋 중 둘 이상이 없을 때만 알린다.
// 뜻은 같고 낱말만 바꾼 문장("부끄러웠다" → "수치심을 느꼈다")도 걸리므로, 저장을 막지 않고 원문을 보라고 알리기만 한다.
const TOLD = /(?:다|자|라|냐)고\s*(?:[가-힣]{1,6}에게\s*|[가-힣]{1,4}\s)?(진술|주장|답|설명|해명|확인|신고|말|발언|협박|소리|통보|지시|언급|위협|폭언)/g;
const TOLD_IN_PROBE = /진술|주장|답|설명|해명|확인/;  // 조사에서 한 말: 그 사람의 자료에서만 찾는다. 나머지(말·협박 …)는 남이 전할 수 있어 자료 전체에서 찾는다
const THIN_WORD = /^(?:이렇|그렇|저렇|사실|관련|당시|대하|대해|관하|관한|이에|이를|그리|다만|또한|위와|경우|때문|정도|이후|이전|이하|이라|것은|것이|맞다|맞는|있었|있다|있는|있습|없었|없다|없는|없습|하였|했다|했습|하지|합니|입니|않았|않는|않은|않습|되었|된다|됩니|아니|신고인|피신고|참고인|자신|본인|해당|여부|사항|내용|따라|통해|같은|같다|말한|말을|말하|의해|위해|모두|함께|직접|전혀|과정|차례|당하|당한|당했|받았|받은|받지|받고|부당|대우|피해|행위|행동|발언|혐의|전부|일부|부인|인정|시인|목격|장면|사용|공정|정당)/;
const BENT = new RegExp(`${PAST}|[아어여려은는을지고며게겠]`);  // 밀었·닿은·깎겠: 둘째 글자가 어미라 첫 글자만 남는 낱말
const wordPool = texts => { const t = texts.join('\n').normalize('NFC'); return { text: squash(t), heads: new Set(t.match(/(?<![가-힣])[가-힣]/g) || []) }; };
// 글의 뜻이 담긴 낱말(앞 두 글자)과 그중 자료에 없는 것
const keyWords = text => [...new Set((text.normalize('NFC').match(/[가-힣]{2,}/g) || []).filter(w => !THIN_WORD.test(w) && !/^[가-힣](?:을|를|은|는|이|가|에|도|로|의|과|와)$/.test(w)).map(w => w.slice(0, 2)))];
function lostWords(clause, pool) {
  const words = keyWords(clause);
  return { words, lost: words.filter(w => !pool.text.includes(w) && !(BENT.test(w[1]) && pool.heads.has(w[0]))) };
}
function unsupportedSpeech(text, sources, opts = {}) {
  const flat = list => wordPool(list.map(s => s.text));
  const all = flat(sources), byRole = {};
  const out = [];
  if (!all.text) return out;
  for (const { line, speaker } of attributed(text, sources, opts)) {
    let from = 0;
    for (const m of line.matchAll(TOLD)) {
      const s = speaker(m.index), own = TOLD_IN_PROBE.test(m[1]) && s.sure && /^피?신고인$/.test(s.who) ? (byRole[s.who] ??= flat(sources.filter(x => sourceRole(x, sources) === s.who))) : null;
      const clause = line.slice(Math.max(from, s.from), m.index + 1).replace(/^\([^)]*\)\s*/, '');
      from = m.index + m[0].length;
      const { words, lost } = lostWords(clause, own?.text ? own : all);
      if (lost.length >= 2 && lost.length * 3 >= words.length * 2) { out.push(line.slice(0, 120)); break; }
    }
  }
  return [...new Set(out)];
}

// 근거로 단 문장과 했다/안 했다가 반대인 주장인지: "시인하였다 [S004]"인데 S004 는 "한 적이 없습니다"인 경우.
// 조사관의 판단("확인되지 않는다")은 보지 않고, 누가 어떻게 말했는지 옮긴 마디만 본다
const TOLD_CLAUSE = /(?:다|라)고\s*(?:진술|주장|답변?|확인|설명|해명|말|밝혔|밝히|언급|응답)|(?:부인|인정|시인)(?:하(?!지|기)|합니|해요|한|했|함)/;
// 두 마디의 했다·안 했다를 견줄 때 쓴다. deniesAct 와 달리 "의도는 없었다"도 부정으로 본다(같은 일을 두고 견주므로). 기억에 관한 말은 견주지 않는다
const UNSURE_WORD = /기억|생각나|떠오르|모르|모릅|몰랐/;
// "면담 없이"·"정당한 사유 없는"처럼 애매한 부정이 든 마디는 반대로 치지 않는다
const firmNo = c => DENY_WORD.test(c.replace(SOFT_NEG, ' ')), noNo = c => !DENY_WORD.test(c);
const opposed = (a, b) => !UNSURE_WORD.test(a) && !UNSURE_WORD.test(b) && ((firmNo(a) && noNo(b)) || (firmNo(b) && noNo(a)));
function saysOpposite(claim, citedTexts) {
  const said = citedTexts.flatMap(answerClauses).filter(c => !bareAnswer(c));
  return answerClauses(claim).some(c => {
    if (!TOLD_CLAUSE.test(c)) return false;
    const near = said.filter(x => sharesWord(c, x));
    return near.length > 0 && near.every(x => opposed(x, c));
  });
}

// 근거를 파일 이름으로 단 문장("보복 의도가 있었다고 진술하였다. [피신고인_문답조서.txt]")도 같은 것을 본다. 실제 모델은 대부분 이렇게 쓴다.
// 파일 하나에는 여러 이야기가 있으므로, 그 사람의 답 가운데 낱말이 가장 많이 겹치는 마디들이 모두 반대일 때만 잡는다
function oppositeClaims(text, sources, opts = {}) {
  const said = new Map(), out = [];
  const splitClause = c => c.split(/(?<=[가-힣](?:했고|였고|았고|었고|하며|이며|으며|면서|으나|하나|지만|는데|기에|므로)|것이고|것이지|뿐|아니라)[,\s]+/);
  const clausesOf = s => {
    if (!said.has(s)) {
      const blocks = quoteBlocks(s.text).filter(b => !b.ask);
      said.set(s, blocks.flatMap(b => {
        const qWords = keyWords(b.question || '');
        return b.text.split(/\n+/).flatMap(answerClauses).flatMap(splitClause).map(c => ({ c, words: keyWords(c), qWords }));
      }));
    }
    return said.get(s);
  };
  for (const { raw, line, speaker } of attributed(text, sources, opts)) {
    const told = line.match(TOLD_CLAUSE), who = told && speaker(told.index);
    if (!told || !who.sure || !/^피?신고인$|^참고인$/.test(who.who)) continue;
    const files = extractCitedFiles(raw, sources);
    const pool = files.length ? files : sources;
    const own = pool.filter(f => (f.role || sourceRole(f, sources)) === who.who);
    for (const whole of own.length ? answerClauses(line.slice(who.from)).filter(c => TOLD_CLAUSE.test(c)) : []) {
      const parts = whole.replace(/^\([^)]*\)\s*/, '').split(/(?<=[가-힣](?:하며|이며|으며|면서|하고|으나|하나|지만)|것이지|뿐|아니라)[,\s]+/).filter(Boolean);
      let matched = false;
      for (const c of parts.reverse()) {
        const ci = line.indexOf(c);
        const tm = c.match(TOLD_CLAUSE);
        if (ci >= 0 && isNonAssertiveClause(line, ci, ci + (tm ? tm.index + tm[0].length : c.length))) continue;
        const body = c.replace(/(?:다|라)고\s*(?:진술|주장|답변?|확인|설명|해명|말|밝혔|밝히|언급|응답)[가-힣]*|(?:부인|인정|시인)(?:하(?!지|기)|합니|해요|한|했|함)[가-힣]*/g, ' ');
        const want = keyWords(body);
        const fullWords = (body.normalize('NFC').match(/[가-힣]{2,}/g) || []).filter(w => !THIN_WORD.test(w));
        const near = own.flatMap(clausesOf).map(x => {
          const direct = want.filter(w => x.words.includes(w));
          const qHit = direct.length ? want.filter(w => !x.words.includes(w) && x.qWords.includes(w)) : [];
          return { ...x, n: direct.length + qHit.length, direct: direct.length };
        });
        const best = Math.max(0, ...near.map(x => x.n));
        const top = near.filter(x => x.n > 0 && x.n * 2 > best);
        const hasAdverseHit = x => fullWords.some(fw => ADVERSE.test(fw) && x.words.includes(fw.slice(0, 2)));
        const enough = (want.length === 1 && best >= 1) || (best >= 2 && best * 3 >= want.length) || (best >= 1 && top.length > 0 && top.every(hasAdverseHit));
        if (enough && top.length > 0 && top.every(x => opposed(x.c, c))) { out.push({ claim: line.slice(0, 120), cited: top[0].c }); matched = true; break; }
      }
      if (matched) break;
    }
  }
  return out;
}

const VERDICTS = ['확인(양측 일치)', '확인(독립 자료)', '확인(본인 인정)', '진술 충돌', '한쪽 진술뿐', '자료 없음'];

// 말에 나온 시각·횟수·금액·사람 수. 단위마다 모은다. 저녁 6시와 18:00은 같은 시각으로 보고, 분은 "조금 넘어" 같은 말이 많아 보지 않는다
const COUNT_WORD = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };
function saidAmounts(text) {
  const out = new Map(), put = (u, n) => out.set(u, (out.get(u) || new Set()).add(n)), t = String(text || '').replace(/(\d),(?=\d{3})/g, '$1');
  for (const m of t.matchAll(/(?<![\d.])(\d{1,2})\s*시(?!\s*간)|(?<![\d.:])(\d{1,2}):\d{2}/g)) put('시각', +(m[1] || m[2]) % 12);
  for (const m of t.matchAll(/(\d+)\s*(만|천)?\s*원/g)) put('금액', m[1] * ({ 만: 1e4, 천: 1e3 }[m[2]] || 1));
  for (const m of t.matchAll(/(\d+|(?<![가-힣])(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열))\s*(번|차례|회|명)(?![가-힣]*째)/g)) put(m[2] === '명' ? '사람 수' : '횟수', COUNT_WORD[m[1]] || +m[1]);
  return out;
}
const GUESS_TOLD = new RegExp(`짐작|추측|${PAST}을\\s*(?:것|거)(?:으로|라고|이라고)?\\s*(?:생각|봅|보고|보았|봤|예상)|${PAST}을\\s*(?:것|거)\\s*같`);

// 표 한 줄의 문제를 찾는다(코드로 확실히 판단할 수 있는 것만)
function checkRow(cells, sources) {
  const problems = [];
  const [, rep, resp, other, verdict = ''] = cells;
  const empty = c => !c || /^["“'‘]?\s*(없음|해당\s*없음|언급\s*없음|자료\s*없음|-)/.test(c.trim());
  [[rep, '신고인'], [resp, '피신고인'], [other, '자료']].forEach(([c, who]) => {
    if (empty(c)) return;
    for (const q of quotesOf(c)) {
      const hits = findQuote(q, sources);
      if (!hits.length) problems.push(`${who} 칸 "${q}"는 ${quoteProblem(q, sources)}`);
      else if (hits.every(h => h.ask)) problems.push(`"${q}"는 조사관 질문이며 답한 말이 아님`);
      else if (who === '신고인' && !hits.some(h => h.role === '신고인' && !h.ask)) problems.push(`"${q}"는 신고인 측이 한 말이 아님`);
      else if (who === '피신고인' && !hits.some(h => h.role === '피신고인' && !h.ask)) problems.push(`"${q}"는 피신고인이 답한 말이 아님${hits.some(h => h.ask) ? '(조사관 질문)' : ''}`);
    }
  });
  const kinds = VERDICTS.filter(x => squash(verdict).includes(squash(x)));
  if (!kinds.length) problems.push('판정이 정해진 말이 아님');
  if (kinds.includes('확인(양측 일치)') && (empty(rep) || empty(resp))) problems.push('양측 일치인데 한쪽 칸이 비어 있음');
  if (kinds.includes('확인(양측 일치)') && /전해\s*들/.test(rep) && !/직접(?!\s*(?:본|보|들은|듣|목격|확인|겪)[^"]{0,12}(?:아니|않|못))/.test(rep)) problems.push('신고인 측이 전해 들은 말이라 양측 일치로 보기 어려움');
  if (kinds.includes('확인(양측 일치)') && !empty(rep) && !empty(resp)) {
    if (quotesOf(rep).every(q => GUESS_TOLD.test(q))) problems.push('신고인 측 말은 짐작이라 양측 일치로 보기 어려움');
    const a = saidAmounts(quotesOf(rep).join(' ')), b = saidAmounts(quotesOf(resp).join(' '));
    for (const [u, x] of a) if (b.has(u) && ![...x].some(n => b.get(u).has(n))) problems.push(`양측 일치인데 양측이 말한 ${u}${/수$/.test(u) ? '가' : '이'} 다름`);
  }
  if (kinds.includes('확인(본인 인정)') && empty(resp)) problems.push('본인 인정인데 피신고인 칸이 비어 있음');
  if (kinds.includes('확인(독립 자료)') && empty(other)) problems.push('독립 자료인데 관계인·자료 칸이 비어 있음');
  if (!empty(resp)) {
    const answers = respondentAnswers(sources);
    // 따온 말이 든 답 전체를 질문과 함께 보고 판단하되, 따온 부분에 걸친 마디만 센다
    const said = quotesOf(resp).map(q => {
      const b = answers.find(x => containsQuoteKey(x.text, squash(q))), k = squash(q);
      const touch = c => { const x = squash(c); return k.includes(x) || x.includes(k); };
      return { admit: (b ? admittedClauses(b.text, b.question) : admittedClauses(q)).some(touch), deny: answerClauses(b ? b.text : q).some(c => deniesAct(c) && touch(c)) };
    });
    const admits = said.some(x => x.admit);
    if (kinds.length && !kinds.some(k => k.startsWith('확인')) && admits && !/정확|표현|구체|문구|단어/.test(cells[0]))
      problems.push('피신고인 칸에 인정으로 볼 수 있는 말이 있음 — 무엇을 인정했는지 원문 확인 필요');
    if (kinds.includes('확인(본인 인정)') && !admits && said.some(x => x.deny) && !DENY_WORD.test(cells[0]))
      problems.push('본인 인정인데 피신고인 칸의 말은 부인하는 말임');
    // 신고인은 했다고 하고 피신고인은 안 했다고 하는데 '양측 일치'로 적는 일이 있다("임의로 조작한 것이 분명합니다" ↔ "손댄 적도 없습니다").
    // 둘 다 안 했다는 말이면(알리지 않은 일 등) 일치가 맞고, 부인하는 낱말이 따온 말 안에 없으면("매트 구석") 보지 않는다. "못 나오게 했다"는 부인이 아니라 행위다
    const forced = c => /지\s*(?:않|못|말)\S*\s*(?:게|도록|라고)/.test(c);
    if (kinds.includes('확인(양측 일치)') && !empty(rep) && !DENY_WORD.test(cells[0]) && said.every(x => !x.admit)
      && quotesOf(resp).every(q => answerClauses(q).some(deniesAct) && !forced(q)) && quotesOf(rep).flatMap(answerClauses).every(noNo))
      problems.push('양측 일치인데 피신고인 칸의 말은 부인하는 말임 — 진술 충돌인지 원문 확인 필요');
    // 양쪽 다 안 했다고 하는데 세부사실은 "~한 사실"이라 적으면, 했다는 데 일치한 것으로 읽힌다
    if (kinds.includes('확인(양측 일치)') && !empty(rep) && /[은던]\s*사실$|[한된준친린쓴킨낸본간진]\s*사실$/.test(cells[0].trim()) && !DENY_WORD.test(cells[0])
      && [rep, resp].every(c => quotesOf(c).every(q => answerClauses(q).every(deniesAct) && !forced(q))))
      problems.push('세부사실은 했다는 말인데 양측은 모두 하지 않았다고 함 — 세부사실 표현 확인 필요');
  }
  return problems;
}

// 대조표 전체 검토. ask(지시문) → 검토 AI의 답(문자열), null 이면 검토 AI 없이 프로그램 검사만. progress(k, n)로 진행 상황을 알린다.
// 검토 AI에게는 판정을 가린 줄을 주고 따로 판정하게 한다(원래 판정에 끌려가지 않도록). 표는 고치지 않고,
// 코드 검사에 걸리거나 두 판정이 다른 줄에만 ⚠를 붙인다.
// 반환: { text: ⚠를 붙인 표, rows: [{fact, problems, second}] }
async function reviewTable(table, sources, ask, reviewPrompt, progress = () => {}) {
  const lines = table.split('\n');
  const idx = lines.map((l, i) => isRow(l) ? i : -1).filter(i => i >= 0);
  const rows = [];
  let issue = '';
  for (const [k, i] of idx.entries()) {
    progress(k + 1, idx.length);
    for (let j = i; j >= 0; j--) if (/^\s*#{2,}\s/.test(lines[j])) { issue = lines[j].replace(/^\s*#+\s*/, ''); break; }
    const cells = cellsOf(lines[i]);
    while (cells.length < 5) cells.push('');
    const problems = checkRow(cells, sources);
    const blind = '| ' + TABLE_COLS.slice(0, 4).join(' | ') + ' |\n| ' + cells.slice(0, 4).join(' | ') + ' |';
    const reply = ask ? await ask(reviewPrompt.replace('{쟁점}', issue).replace('{줄}', blind)) : '';  // ask 가 없으면 프로그램 검사만
    const second = (reply.match(/판정\s*[:：]\s*(.+)/) || [])[1] || '';
    const why = ((reply.match(/이유\s*[:：]\s*(.+)/) || [])[1] || '').trim();
    const mine = VERDICTS.filter(x => squash(cells[4]).includes(squash(x)));
    const theirs = VERDICTS.find(x => squash(second).includes(squash(x)));
    if (theirs && mine.length && !mine.includes(theirs)) problems.push(`검토 AI는 "${theirs}"로 봄: ${why}`);
    if (problems.length) cells[4] = cells[4] + ' ⚠ ' + problems.join('; ');
    lines[i] = '| ' + cells.join(' | ') + ' |';
    rows.push({ fact: cells[0], problems, second: theirs || '' });
  }
  return { text: lines.join('\n'), rows };
}

// 한 단계 결과에서 다음 장 제목(later: 장 제목 낱말 목록)이 시작되는 위치. 없으면 -1.
// 제목 줄로 보는 것: 짧은 줄(40자 이하)이 번호(Ⅲ. / 3. / Ⅳ-2.)·#·=== 뒤에 그 낱말로 시작하는 경우. 첫 줄은 이 단계 자신의 제목일 수 있어 보지 않는다.
function cutLater(text, later) {
  if (!later || !later.length) return -1;
  const head = new RegExp('^[\\s#*=\\[]*(?:[ⅠⅡⅢⅣⅤⅥⅦ](?:\\s*-\\s*\\d)?\\s*[.)]?|\\d{1,2}\\s*[.)]|[IVX]{1,4}\\s*\\.)?\\s*(?:' + later.join('|') + ')');
  let pos = 0, first = true;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t) {
      if (!first && t.length <= 40 && head.test(t)) return pos;
      first = false;
    }
    pos += line.length + 1;
  }
  return -1;
}

// 근거가 붙은 줄은 해당 자료 안에서만 고쳐, 비슷한 다른 사람의 발언으로 옮겨 가지 않게 한다.
// opts 는 citeCheck 와 같다. 허용한 법령·규정 이름은 첨부가 아니므로 인용을 찾을 자료 후보에서 뺀다.
function repairQuotes(text, sources, opts = {}) {
  const changes = [], blocks = new Map();
  // 긴 자료·여러 인용에서도 한 번의 수선 작업량을 예측할 수 있게 호출 전체에 상한을 둔다.
  let candidates = 512, comparisons = 256, spans = 4096, comparedChars = 65536, quotes = 64;
  text = spokenToDouble(text);
  const repaired = text.replace(/["“]([^"”]{2,})["”]/g, (whole, quote, offset) => {
    if (/\|/.test(quote) || text.slice(offset + whole.length).startsWith('[원문 확인 필요]')) return whole;
    const flag = reason => {
      if (opts.markMissing === false) return whole;
      const replacement = whole + '[원문 확인 필요]';
      changes.push({ from: whole, to: replacement, reason });
      return replacement;
    };
    if (--quotes < 0 || squash(quote).length > 2000) return flag('작업량 상한: 원문 확인 필요');
    const start = text.lastIndexOf('\n', offset) + 1, end = text.indexOf('\n', offset + whole.length);
    const line = text.slice(start, end < 0 ? text.length : end);
    // 이름을 못 찾은 근거는 후보가 없다는 뜻이다. CITE_SKIP 으로 거른 뒤 전체 첨부로 넓히면 출처가 바뀐다.
    if (/\[[^\]\n]*근거\s*확인\s*필요[^\]\n]*\]/.test(line)) return flag('미해결 근거가 있어 인용 수선 보류');
    const citations = [...line.matchAll(/\[([^\[\]\n]+)\]|\(근거\s*[:：]([^()\n]+)\)/g)]
      .flatMap(m => (m[1] || m[2]).split(/[,，;]/)).filter(n => citeMatch(n, sources) || !CITE_SKIP.test(n));
    // 법령·등록 규정만 근거로 단 따온 말은 첨부에서 대조할 수 없다. 첨부 전체로 넓히면 출처가 바뀌므로 찾지 못하면 확인 표시만 한다.
    const files = citations.filter(n => citeMatch(n, sources) || !allowedCite(n, opts));
    if (citations.length && !files.length) return findQuote(quote, sources).some(h => !h.ask) ? whole : flag('법령·규정 근거의 인용: 원문 확인 필요');
    const cited = files.map(n => citeMatch(n, sources));
    if (cited.some(s => !s)) return flag('근거 자료를 찾지 못해 인용 수선 보류');
    let pool = files.length ? cited : sources;
    if (/^\s*\|/.test(line)) {
      const col = line.slice(0, offset - start).split('|').length - 2;
      const role = col === 1 ? '신고인' : col === 2 ? '피신고인' : '';
      if (role) pool = pool.filter(s => sourceRole(s, sources) === role);
    }
    if (findQuote(quote, pool).some(h => !h.ask)) return whole;
    if (mentionOnly(quote, text.slice(offset + whole.length), pool)) return whole;
    const answers = pool.flatMap(s => {
      if (!blocks.has(s)) blocks.set(s, quoteBlocks(s.text).filter(b => !b.ask && (b.qa || !/^(?:문|Q)(?=$|\s)/m.test(s.text.normalize('NFC')))).map(b => b.text));
      return blocks.get(s);
    });
    const tail = quote.replace(/^[\s\S]*?(?:[?？]|(?:나요|습니까|가요|세요|인가요)[.])\s*/, '');
    let to = tail !== quote && tail && answers.some(a => squash(a).includes(squash(tail))) ? tail : '';
    let reason = '질문 부분 제거';
    if (!to) {
      let best = 0;
      const length = squash(quote).length, min = Math.ceil(length * 0.5), max = length * 2;
      search: for (const answer of answers) {
        const sentences = [...answer.matchAll(/[^.!?。]+(?:[.!?。]+|$)/g)];
        const sizes = sentences.map(m => squash(m[0]).length), sums = [0];
        for (const n of sizes) sums.push(sums[sums.length - 1] + n);
        // 완결된 문장만 쓰고 길이 상한 뒤는 더 잇지 않아 끝의 부정어가 잘리지 않게 한다.
        for (let i = 0; i < sentences.length; i++) for (let j = i; j < sentences.length; j++) {
          if (--spans < 0) break search;
          const n = sums[j + 1] - sums[i];
          if (n > max) break;
          if (n < min) continue;
          if (--candidates < 0 || --comparisons < 0 || (comparedChars -= n + length) < 0) break search;
          const candidate = answer.slice(sentences[i].index, sentences[j].index + sentences[j][0].length).trim();
          const score = similarity(quote, candidate);
          if (score > best) { best = score; to = candidate; }
        }
      }
      if (best < 0.72) to = '';
      reason = to ? '한 답 안의 가장 가까운 원문 구간으로 복원' : '유사도 기준 미달 또는 작업량 상한: 원문 확인 필요';
    }
    if (!to) return flag(reason);
    const replacement = whole[0] + to + whole[whole.length - 1];
    changes.push({ from: whole, to: replacement, reason });
    return replacement;
  });
  return { text: repaired, changes };
}

// 대괄호 근거 안에 첨부 이름의 대괄호가 겹치면 citeCheck·각주 변환이 못 읽으므로 안쪽 대괄호를 뺀다.
const safeBracketCite = s => s.replace(/[\[\]]/g, '').replace(/\s{2,}/g, ' ').trim();
// opts 는 citeCheck 와 같다. 허용한 법령·규정 이름은 첨부 이름으로 바꾸지 않고 그대로 둔다.
function repairCites(text, sources, opts = {}) {
  const changes = [];
  const repaired = text.replace(/\[([^\[\]\n]{2,160})\]|\(근거\s*[:：]([^()\n]+)\)/g, (whole, bracket, paren) => {
    const missing = [];
    const parts = (bracket || paren).trim().split(/\s*[,，;]\s*/).map(raw => {
      const part = raw.trim().replace(CITE_LABEL, '');
      if (!part) return '';
      const shownName = name => (bracket || /[()]/.test(name)) ? safeBracketCite(name) : name;
      const hits = citeMatches(part, sources), hit = hits.length === 1 ? hits[0] : null;
      if (hit && wrongDigits(part, hit.name)) { changes.push({ from: part, to: shownName(hit.name), reason: '날짜·번호 표기가 다른 이름을 첨부 이름으로 맞춤' }); return hit.name; }
      if (hit || CITE_SKIP.test(part) || allowedCite(part, opts)) return part;
      // 이름 일치 후보가 여럿이면 뒤의 종류·유사도 경로도 고르지 않는다. 날짜 조건도 모든 경로에서 지킨다.
      let candidates = hits.length > 1 ? [] : citeDateCandidates(part, sources).filter(s => citeTypeCompatible(part, s.name));
      const typeHits = citeTypeMatches(part, sources, candidates), byType = typeHits.length === 1 ? typeHits[0] : null;
      if (byType) { changes.push({ from: part, to: shownName(byType.name), reason: '같은 종류의 첨부가 하나뿐이라 그 첨부로 맞춤' }); return byType.name; }
      // 종류 후보가 여럿이면 유사도가 높은 하나를 다시 골라도 근거를 확정할 수 없다.
      if (typeHits.length > 1) candidates = [];
      const key = citeKey(part);
      const similar = [];
      for (const s of candidates) {
        // 비슷한 이름이어도 자료 역할이 다르면 진술 주체와 근거가 뒤바뀐다.
        if (!citeRoleCompatible(part, s, sources)) continue;
        if (similarity(key, citeKey(s.name)) >= 0.6) similar.push(s);
      }
      const to = similar.length === 1 ? similar[0].name : '';
      // 못 찾은 이름도 지우지 않고 남긴다. 조사관이 어떤 자료를 가리킨 것인지 보고 직접 고칠 수 있게 하려고.
      // 확인 표시와 같은 괄호 안에 두어 다음 검사(citeCheck·repairQuotes)가 근거 이름으로 쓰지 않게 한다(CITE_SKIP).
      const safeMissing = safeBracketCite(part);
      if (!to) missing.push(safeMissing);
      changes.push({ from: part, to: to ? shownName(to) : `[${safeMissing} · 근거 확인 필요]`, reason: to ? '조건에 맞는 유사한 첨부가 하나뿐이라 복원' : '날짜·종류 불일치, 후보 중복 또는 유사도 미달: 근거 확인 필요' });
      return to;
    }).filter(Boolean);
    const flagged = missing.filter(Boolean).map(n => `[${n} · 근거 확인 필요]`).join(' ') || (missing.length ? '[근거 확인 필요]' : '');
    if (!parts.length) return flagged || '[근거 확인 필요]';
    // 괄호 근거에 괄호가 든 첨부 이름이 들어가면 괄호가 겹쳐 citeCheck 가 못 읽으므로 대괄호 근거로 바꿔 넣는다.
    const useBracket = Boolean(bracket) || parts.some(p => /[()]/.test(p));
    const shown = useBracket ? parts.map(safeBracketCite) : parts;
    return (useBracket ? '[' + shown.join(', ') + ']' : '(근거: ' + shown.join(', ') + ')') + (flagged ? ' ' + flagged : '');
  });
  return { text: repaired, changes };
}

// 기본 호출은 화면과 같은 문자열, details 옵션은 삭제 내역까지 돌려준다.
function filterProcedure(text, { details = false } = {}) {
  const changes = [];
  const lines = text.split('\n').filter(line => {
    // 사건 설명 낱말이 섞여도 조사·요청 등 절차 행위가 있으면 보존한다.
    const keep = /접수|배당|착수|조사|요청|회신|출석|통보|이첩|보완|제출|송부|면담/.test(line)
      && !/^\s*(?:#+|=+|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+[.])/.test(line);
    if (!keep && line.trim()) changes.push({ from: line, to: '', reason: '조사 절차가 아닌 줄 제외' });
    return keep;
  });
  // 절차를 하나도 찾지 못한 때는 기존처럼 원문을 보존하고 삭제했다고 보고하지 않는다.
  const result = lines.length ? { text: lines.join('\n'), changes } : { text, changes: [] };
  return details ? result : result.text;
}

function renumberItems(text) {
  const letters = '가나다라마바사아자차카타파하', counters = new Map(), stack = [];
  return text.split('\n').map(line => {
    if (/^\s*(?:#{1,6}\s|===|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+[.])/.test(line)) { counters.clear(); stack.length = 0; return line; }
    const m = line.match(/^(\s*)(\(?)([가나다라마바사아자차카타파하]|\d{1,3})([.)])\s+(.*)$/);
    if (!m || (/^\d+$/.test(m[3]) && m[4] === '.' && /^\d{1,2}[.](?!\d)/.test(m[5]))) return line;
    const depth = m[1].replace(/\t/g, '    ').length, type = /\d/.test(m[3]) ? 'n' : 'k';
    const key = depth + ':' + type + ':' + m[2] + m[4];
    // 들여쓰기가 없는 (1) 하위 목록도 부모 항목이 돌아오면 새로 시작해야 한다.
    while (stack.length && +stack[stack.length - 1].split(':')[0] > depth) counters.delete(stack.pop());
    const parent = stack.indexOf(key);
    if (parent >= 0) while (stack.length > parent + 1) counters.delete(stack.pop());
    else stack.push(key);
    const n = (counters.get(key) || 0) + 1; counters.set(key, n);
    return m[1] + m[2] + (type === 'n' ? n : letters[n - 1] || m[3]) + m[4] + ' ' + m[5];
  }).join('\n');
}

// 유효한 연·월·일 덩어리를 "YYYY. M. D."와 정렬 키(UTC ms)로 파싱한다.
function parseValidRecordDate(text) {
  const m = String(text || '').match(/(\d{4})[.년_\-\s]*(\d{1,2})[.월_\-\s]*(\d{1,2})(?:[.일]|(?!\d))/);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const date = new Date(Date.UTC(y, mo - 1, d));
  const valid = date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
  return valid ? { key: date.getTime(), date: `${y}. ${mo}. ${d}.` } : null;
}

// 문서 객체 본문에서 확실히 읽히는 작성일(신고일·조사일·의결일 등)과 작성자(신고인·진술인·위원회·기관명)를 추출한다.
function extractDocRecordMeta(doc) {
  const name = String(doc?.name || '').normalize('NFC');
  const text = String(doc?.text || '').normalize('NFC').replace(/\r\n/g, '\n');
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const top = lines.slice(0, 12).join('\n');
  const bottom = lines.slice(-8).join('\n');

  // 1) 날짜: 파일명 → 머리말 라벨(신고일/조사일/의결일/결정일/작성일/회신일) → 머리말 괄호 날짜 → 하단 단독 날짜
  let dInfo = parseValidRecordDate(name);
  if (!dInfo) {
    const lm = top.match(/(?:신고일|작성일|제출일|조사일|의결일|결정일|회신일|시행일|발급일)\s*[:：]\s*([^\n]{6,25})/)
      || bottom.match(/(?:신고일|작성일|제출일|조사일|의결일|결정일|회신일|시행일|발급일)\s*[:：]\s*([^\n]{6,25})/);
    if (lm) dInfo = parseValidRecordDate(lm[1]);
  }
  if (!dInfo) {
    for (const l of lines.slice(0, 5)) {
      const pm = l.match(/\(\s*([^)]{6,25})\s*\)/);
      if (pm) { const p = parseValidRecordDate(pm[1]); if (p) { dInfo = p; break; } }
    }
  }
  if (!dInfo) {
    for (const l of lines.slice(-5).reverse()) {
      if (/^\d{4}\s*[.년\-]\s*\d{1,2}\s*[.월\-]\s*\d{1,2}\s*[.일]?$/.test(l)) {
        const p = parseValidRecordDate(l);
        if (p) { dInfo = p; break; }
      }
    }
  }

  // 2) 작성자: 문서 종류별 확실한 머리말/꼬리말 칸만 읽는다(추측 금지)
  let author = '';
  const cleanPerson = s => {
    const p = String(s || '').trim().replace(/\s*\([^)]*\).*$/, '').trim();
    return /^[가-힣]{2,5}$/.test(p) && !NOT_NAMES.has(p) ? p : '';
  };
  if (/결정문/.test(name) || /^\s*.*심의위원회\s*결정문/m.test(top)) {
    const cm = (top + '\n' + bottom).match(/([가-힣A-Za-z0-9\s]{2,25}위원회)/);
    if (cm) author = cm[1].replace(/\s+/g, ' ').trim();
  } else if (/문답조서|문답/.test(name) || /문답조서/.test(top)) {
    const jm = top.match(/진술인\s*(?:성명)?\s*[:：]\s*([가-힣]{2,5})(?=[\s(（/,]|$)/);
    if (jm) author = cleanPerson(jm[1]);
  } else if (/신고서|진정서|고소장|탄원서/.test(name) || /^\s*\[?(?:신고서|진정서)\]?$/m.test(top)) {
    const sm = top.match(/(?:신고인|진정인)\s*(?:성명)?\s*[:：]\s*([가-힣]{2,5})(?=[\s(（/,]|$)/);
    if (sm) author = cleanPerson(sm[1]);
  }
  if (!author) {
    const wm = (top + '\n' + bottom).match(/(?:작성자|발신|회신\s*기관|기관명)\s*[:：]\s*([^\n,/]{2,25})/);
    if (wm) {
      const val = wm[1].replace(/\s*\([^)]*\)\s*$/, '').trim();
      if (val && val.length <= 25 && !/^\[?확인/.test(val)) author = val;
    }
  }
  if (!author && /회신|공문/.test(name)) {
    const om = name.replace(FILE_EXT, '').replace(/_/g, ' ').match(/([가-힣A-Za-z0-9]{2,}(?:연맹|협회|체육회|센터|위원회|재단|공사|구청|시청|학교))/);
    if (om) author = om[1];
  }
  return { dInfo, author };
}

// 본문 안의 첨부자료 목록 줄("- 첨부1: ...", "붙임 1. ...", "※ 조사 후 제출자료: ...")에서 하위 첨부 기록을 추출한다.
function extractEmbeddedAttachments(doc) {
  const text = String(doc?.text || '').normalize('NFC').replace(/\r\n/g, '\n');
  const items = [];
  const lineRe = /^\s*(?:(?:[-•*·]\s*)?(?:첨부|붙임|별첨|증거\s*자료?)\s*\d*\s*[:：.)]|(?:※\s*)?(?:조사\s*후\s*)?제출\s*자료\s*[:：])\s*(.+)$/;
  for (const line of text.split('\n')) {
    const m = line.match(lineRe);
    if (!m) continue;
    const raw = m[1].trim();
    if (!raw || /^(?:없음|해당\s*없음|-)$/.test(raw)) continue;
    const dInfo = parseValidRecordDate(raw);
    let author = '';
    const awm = raw.match(/작성자\s*[:：]?\s*([가-힣]{2,5})(?=[\s),.]|$)/);
    if (awm && !NOT_NAMES.has(awm[1])) author = awm[1];
    // 뒤쪽 인용 설명("— ...", "-- ...")·중첩 괄호 설명·따옴표·수량("1장", "1부")을 떼어 깔끔한 기록명만 남긴다.
    let title = raw
      .replace(/\s*[—–]\s*[\s\S]*$/, '')
      .replace(/\s+--\s+[\s\S]*$/, '');
    while (/\([^()]*\)/.test(title)) title = title.replace(/\s*\([^()]*\)/g, '');
    title = title
      .replace(/\s*\([^)]*$/, '')
      .replace(/\s*["“][^"”]*["”]/g, '')
      .replace(/\s+\d+\s*(?:장|부|매|건|개|통|쪽|회|편)\s*$/, '')
      .replace(/[,.:;·\-]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!title || title.length < 2 || /^(?:없음|해당\s*없음)$/.test(title)) continue;
    if (!author) {
      const pm = title.match(/(?:^|\s)([가-힣]{2,4})의\s+(?:자필\s*)?(?:확인서|진술서)/)
        || title.match(/(?:^|\s)([가-힣]{2,4})\s+(?:자필\s*)?(?:확인서|진술서)/);
      if (pm && SURNAMES.includes(pm[1][0]) && !NOT_NAMES.has(pm[1])) author = pm[1];
    }
    if (!author) {
      const om = title.match(/([가-힣A-Za-z0-9]{2,}(?:센터|병원|의원|협회|연맹|체육회|위원회|학교))\s*(?:상담|진단|소견|확인|회신)/);
      if (om) author = om[1];
    }
    items.push({ name: title.replace(/\|/g, '／'), dInfo, author });
  }
  return items;
}

// { blank: true } 이면 모르는 작성자·작성일 칸을 '[확인 필요]' 대신 빈칸으로 둔다(모델에게 채울 빈칸으로 줄 때).
// 미리 '[확인 필요]'를 넣어 주면 소형 모델이 이미 채워진 칸으로 보고 손대지 않는다(화면에서 가상사건으로 확인).
// 문자열 배열(['1_신고서.txt', ...])은 기존과 글자 하나 틀리지 않게 동작하고,
// 객체 배열([{ name, text, role }, ...])을 넘기면 본문의 작성자·작성일과 하위 첨부 목록까지 자동 포함해 K26 누락을 막는다.
function buildRecordList(sourcesOrNames, { blank = false } = {}) {
  const unknown = blank ? '' : '[확인 필요]';
  const list = Array.isArray(sourcesOrNames) ? sourcesOrNames : [];
  const isObjList = list.some(x => x && typeof x === 'object');
  if (!isObjList) {
    const records = list.map((raw, index) => {
      const name = raw.normalize('NFC').replace(/\s*\(줄인\s*자료\)/g, '').replace(/\.[A-Za-z0-9]+$/, '').replace(/^\s*\d{1,3}[._)\-\s]\s*/, '').trim();
      const m = name.match(/(\d{4})[.년_\-\s]*(\d{1,2})[.월_\-\s]*(\d{1,2})(?:[.일]|(?!\d))/);
      const y = m && +m[1], mo = m && +m[2], d = m && +m[3];
      const date = m && new Date(Date.UTC(y, mo - 1, d));
      const valid = date && date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
      return { name: name.replace(/\|/g, '／'), index, key: valid ? date.getTime() : Infinity, date: valid ? `${y}. ${mo}. ${d}.` : unknown };
    }).sort((a, b) => a.key - b.key || a.index - b.index);
    return '| 번호 | 기록명 | 작성자(제출자) | 작성일(제출일) | 쪽수 |\n| --- | --- | --- | --- | --- |' + records.map((r, i) => `\n| ${i + 1} | ${r.name} | ${unknown} | ${r.date} | |`).join('');
  }

  const records = [];
  const seenKeys = new Set();
  let seq = 0;
  for (const item of list) {
    const doc = typeof item === 'string' ? { name: item, text: '' } : (item || {});
    const rawName = String(doc.name || '').normalize('NFC');
    const name = rawName.replace(/\s*\(줄인\s*자료\)/g, '').replace(/\.[A-Za-z0-9]+$/, '').replace(/^\s*\d{1,3}[._)\-\s]\s*/, '').trim();
    if (!name) continue;
    const ck = citeKey(rawName);
    if (ck.length >= 2) seenKeys.add(ck);
    const { dInfo, author } = extractDocRecordMeta(doc);
    records.push({
      name: name.replace(/\|/g, '／'),
      index: seq++,
      key: dInfo ? dInfo.key : Infinity,
      author: author || unknown,
      date: dInfo ? dInfo.date : unknown,
    });
  }
  for (const item of list) {
    if (!item || typeof item !== 'object' || !item.text) continue;
    for (const sub of extractEmbeddedAttachments(item)) {
      const ck = citeKey(sub.name);
      if (ck.length < 2 || seenKeys.has(ck)) continue;
      seenKeys.add(ck);
      records.push({
        name: sub.name,
        index: seq++,
        key: sub.dInfo ? sub.dInfo.key : Infinity,
        author: sub.author || unknown,
        date: sub.dInfo ? sub.dInfo.date : unknown,
      });
    }
  }
  records.sort((a, b) => a.key - b.key || a.index - b.index);
  return '| 번호 | 기록명 | 작성자(제출자) | 작성일(제출일) | 쪽수 |\n| --- | --- | --- | --- | --- |' +
    records.map((r, i) => `\n| ${i + 1} | ${r.name} | ${r.author} | ${r.date} | |`).join('');
}

function stripLeadingHeading(text) {
  const lines = text.split('\n'), i = lines.findIndex(l => l.trim());
  if (i < 0) return text;
  const title = lines[i].trim().replace(/^[#=\s*]+|[=\s*]+$/g, '').replace(/^(?:[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+(?:-\d+)?|[IVX]+|\d+)[.)]\s*/, '');
  if (/^(?:사건\s*개요|조사\s*(?:주요|진행)\s*경과|신고취지|조사\s*내용|기초사실|당사자\s*및\s*관계인\s*진술요지|확인된\s*사실|조사\s*결과|결론(?:\s*및\s*조치사항)?|조치사항|검토\s*의견|조사기록목록)$/.test(title)) lines.splice(i, 1);
  return lines.join('\n');
}

// ---------- 보고서 단계 공통 처리(화면 web/index.html 과 하네스 samples/harness/run.mjs 가 함께 쓴다) ----------
// 화면에 있던 함수를 옮겨 왔다. 하네스가 화면과 같은 입력·후처리로 돌아야 채점 결과를 화면 결과와 비교할 수 있어서다.
// 화면에도 같은 이름의 function 이 남아 있으면 뒤에 읽히는 화면 쪽이 쓰인다(동작 변화 없음). 화면 쪽을 지우면 이것이 쓰인다.
// 피신고인 답 가운데 인정으로 볼 만한 것은 질문과 함께 준다(짧은 답 "네, 맞습니다"만 주면 무엇을 인정했는지 모델이 지어 붙인다).
// 프로그램이 고른 것일 뿐이므로 "인정한 답"이라고 부르거나 "그런 사실이 없다고 쓰지 말라"고 시키지 않는다.
// 사과·반성 발언은 '감경 사정 후보'로 따로 준다. 사과했다고 그 행위가 있었다고 단정하게 하지 않으려고 "확인된다" 지시를 붙이지 않는다.
function admitBlock(admits, mitigations) {
  const qa = a => {
    const q = String(a.question || '').replace(/^\s*문\s*/, '').trim(), ans = String(a.line || '').replace(/^\s*답\s*/, '').trim();
    return `- ${q ? `문: "${q}" / ` : ''}답: "${ans}" (${a.name})`;
  };
  let out = '';
  if (admits.length) out += '\n\n## 인정 여부를 확인할 답 (프로그램이 피신고인 답에서 말투만 보고 뽑음. 인정으로 확정된 것이 아님)\n' + admits.map(qa).join('\n') +
    '\n무엇을 인정했는지, 인정한 것이 맞는지는 "문"과 답 전체를 보고 판단한다. 인정한 범위만 인정으로 쓰고, 인정하지 않은 부분까지 넓히지 않는다. 정확한 표현은 기억나지 않는다면서 그런 말이나 행동을 한 것 자체는 인정했으면, 그 행위는 확인(본인 인정)이고 확인되지 않는 것은 정확한 표현뿐이다. 여기 없는 답에서 부인한 것은 부인한 대로 쓴다.';
  const seen = new Set(admits.map(a => a.name + '\n' + a.line));
  const mit = mitigations.filter(a => !seen.has(a.name + '\n' + a.line));
  if (mit.length) out += '\n\n## 감경 사정 후보 (피신고인의 사과·반성 발언, 프로그램이 원본에서 그대로 뽑음)\n' + mit.map(qa).join('\n') +
    '\n결론의 감경 사유를 쓸 때 참고한다.';
  return out;
}
// 참고인 확인서·기관 회신(및 문서 본문의 제3자 첨부 요약)을 짧은 카드로 뽑아 판단 단계(대조표·확인된 사실·결론)에 따로 넣는다.
// 신고인·피신고인 문답조서가 길면 참고인 확인서와 기관 회신이 묻혀 '확인(독립 자료)' 판정과 근거 표시를 놓치기 때문이다.
function thirdPartyCards(sources = [], { maxPerDoc = 900, maxTotal = 3200 } = {}) {
  const reg = buildSourceRegistry(sources);
  const cards = [];
  let used = 0;
  const pushCard = (role, name, body) => {
    const clean = String(body || '').normalize('NFC').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!clean || used >= maxTotal) return;
    const room = Math.min(maxPerDoc, maxTotal - used);
    if (room < 40) return;
    const text = clean.length > room ? clean.slice(0, room - 1).trimEnd() + '…' : clean;
    cards.push({ role, name, text });
    used += text.length;
  };
  for (const s of reg) {
    if (s.role !== '참고인' && s.role !== '기관 회신') continue;
    pushCard(s.role, s.name, s.text);
  }
  const embedRe = /^\s*(?:[-•*]|\d+[.)])\s*(?:첨부\s*\d*\s*[:：]?\s*)?(?=.*(?:확인서|진술서|회신|공문|캡처|진단서|녹취록|목격)).{10,}/;
  for (const s of reg) {
    if (s.role === '참고인' || s.role === '기관 회신') continue;
    const lines = String(s.text || '').normalize('NFC').split('\n').map(l => l.trim()).filter(l => embedRe.test(l));
    if (lines.length) pushCard('문서 내 제3자·객관 첨부', s.name, lines.join('\n'));
  }
  return cards;
}
function thirdPartyBlock(sources = [], opts = {}) {
  const cards = thirdPartyCards(sources, opts);
  if (!cards.length) return '';
  return '\n\n## 제3자 증거 카드 (참고인 확인서·기관 회신·객관 첨부 — 프로그램이 원본에서 뽑음)\n' +
    '아래 제3자·객관 자료는 신고인·피신고인 진술에 묻히지 않게 대조표·확인된 사실·결론에 반드시 반영한다. 근거 표시 [자료명]은 카드에 적힌 실제 파일 이름 그대로 쓴다.\n' +
    cards.map(c => `- [${c.role}] 출처 파일: ${c.name}\n${c.text.split('\n').map(l => '  ' + l).join('\n')}`).join('\n');
}
// 규정 자료는 LLM condense 로 요약하면 조문 번호·단서가 뭉개지므로 조문('제○조'·'별표') 단위로 쪼개
// 사건 검색어와 관련 높은 조문 원문만 예산 안에서 그대로 고른다.
function splitRegArticles(text) {
  const norm = String(text || '').normalize('NFC').replace(/\r\n/g, '\n');
  const articles = [];
  let cur = null;
  const headRe = /^\s*(?:제\s*\d+\s*조(?:\s*의\s*\d+)?(?:\s*\([^)\n]{1,40}\))?|\[?\s*별표\s*\d+(?:\s*의\s*\d+)?\s*\]?)/;
  for (const line of norm.split('\n')) {
    if (headRe.test(line)) {
      if (cur && cur.text.trim()) articles.push(cur);
      cur = { idx: articles.length, text: line };
    } else if (cur) {
      cur.text += '\n' + line;
    } else if (line.trim()) {
      cur = { idx: articles.length, text: line, preamble: true };
    }
  }
  if (cur && cur.text.trim()) articles.push(cur);
  return articles;
}
function extractRegArticles(text, query = '', maxChars = 3000) {
  const norm = String(text || '').normalize('NFC').trim();
  if (!norm || norm.length <= maxChars) return { text: norm, picked: 0, total: 0, trimmed: false };
  const articles = splitRegArticles(norm).filter(a => !a.preamble);
  if (!articles.length) {
    return {
      text: `※ 규정 원문이 길어 요약하지 않고 앞 ${maxChars.toLocaleString()}자 원문만 넣었다.\n` + norm.slice(0, Math.max(40, maxChars - 1)).trimEnd() + '…',
      picked: 0, total: 0, trimmed: true
    };
  }
  const bigrams = s => {
    const clean = String(s || '').normalize('NFC').replace(/[^0-9A-Za-z가-힣]/g, '');
    const set = new Set();
    for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
    return set;
  };
  const qSet = bigrams(query);
  const citedNos = new Set((String(query || '').normalize('NFC').match(/제\s*\d+\s*조(?:\s*의\s*\d+)?|별표\s*\d+(?:\s*의\s*\d+)?/g) || []).map(x => x.replace(/\s+/g, '')));
  const scored = articles.map(a => {
    const head = (a.text.split('\n')[0] || '').replace(/\s+/g, '');
    let score = 0;
    for (const no of citedNos) if (head.includes(no)) score += 100;
    for (const bg of bigrams(a.text)) if (qSet.has(bg)) score += 1;
    return { ...a, score };
  }).sort((a, b) => b.score - a.score || a.idx - b.idx);
  const chosen = [];
  let used = 0;
  for (const a of scored) {
    const body = a.text.trim();
    if (used + body.length + 2 <= maxChars) {
      chosen.push({ idx: a.idx, text: body });
      used += body.length + 2;
    } else if (!chosen.length) {
      chosen.push({ idx: a.idx, text: body.slice(0, Math.max(40, maxChars - 1)).trimEnd() + '…' });
      used = maxChars;
      break;
    }
  }
  chosen.sort((a, b) => a.idx - b.idx);
  const header = `※ 규정 원문(총 ${articles.length}개 조문)을 요약하지 않고 관련 조문 ${chosen.length}개만 원문 그대로 발췌했다.\n`;
  return { text: header + chosen.map(c => c.text).join('\n\n'), picked: chosen.length, total: articles.length, trimmed: true };
}

// 긴 한국어 줄을 문장 종결 부호에서만 안전하게 쪼갠다.
// 날짜("2099. 4. 10.", "2026. 5. 30.")·목록 번호("1. ", "가. ")·열린 괄호·따옴표 안에서는 절대 나누지 않는다.
function splitSentencesSafe(line) {
  const s = String(line || '').trim();
  if (!s) return [];
  const segs = [];
  let start = 0;
  let paren = 0, bracket = 0, inDouble = false, inSingle = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === '“' || ch === '”') {
      if (ch === '“') inDouble = true;
      else if (ch === '”') inDouble = false;
      else inDouble = !inDouble;
      continue;
    }
    if (ch === '‘') { inSingle = true; continue; }
    if (ch === '’') { inSingle = false; continue; }
    if (ch === "'") {
      if (!inSingle) {
        if (i === 0 || /[\s(\[「『—–,:"“]/.test(s[i - 1])) inSingle = true;
      } else {
        if (i + 1 >= s.length || /[\s)\]」』.,!?;:가-힣"”]/.test(s[i + 1])) inSingle = false;
      }
      continue;
    }
    if (!inDouble && !inSingle) {
      if (ch === '(' || ch === '（') { paren++; continue; }
      if (ch === ')' || ch === '）') { if (paren > 0) paren--; continue; }
      if (ch === '[' || ch === '「' || ch === '『') { bracket++; continue; }
      if (ch === ']' || ch === '」' || ch === '』') { if (bracket > 0) bracket--; continue; }
    }
    if (paren > 0 || bracket > 0 || inDouble || inSingle) continue;
    if (!/[.!?。]/.test(ch)) continue;
    // 문장 끝 부호 뒤에 공백과 이어지는 글이 있어야 분할 후보로 본다.
    const rest = s.slice(i + 1);
    const sp = rest.match(/^\s+/);
    if (!sp) continue;
    const nextIdx = i + 1 + sp[0].length;
    if (nextIdx >= s.length) continue;
    if (ch === '.') {
      const prev = i > 0 ? s[i - 1] : '';
      // 숫자 뒤 마침표(2099. 4. 10., 1. ), 줄임표(...), 로마숫자(Ⅰ.), 단일 목록 문자(가. )는 분할 금지
      if (/[0-9.ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]/.test(prev)) continue;
      if (!/[가-힣)\]”"’'」』]/.test(prev)) continue;
      const before = s.slice(start, i + 1).trim();
      if (/^(?:[가-하]|[A-Za-z])\.$/.test(before)) continue;
    }
    // 바로 뒤에 붙은 근거 대괄호([1_신고서.txt])는 앞 문장에 함께 붙여 둔다.
    let cut = i + 1;
    const citeTail = s.slice(nextIdx).match(/^\[[^\[\]\n]{2,120}\](?=\s|$)/);
    if (citeTail) {
      cut = nextIdx + citeTail[0].length;
      i = cut - 1;
      const afterCite = s.slice(cut).match(/^\s+/);
      if (!afterCite || cut + afterCite[0].length >= s.length) continue;
    }
    const piece = s.slice(start, cut).trim();
    if (piece) segs.push(piece);
    start = cut;
    while (start < s.length && /\s/.test(s[start])) start++;
    if (start > i) i = start - 1;
  }
  const tail = s.slice(start).trim();
  if (tail) segs.push(tail);
  // 혹시 1글자 이하 파편이 생겨도 절대 버리지 않고 앞 조각에 합쳐 날짜·표현 손실을 막는다.
  const merged = [];
  for (const seg of segs) {
    if (squash(seg).length < 2 && merged.length) merged[merged.length - 1] += ' ' + seg;
    else merged.push(seg);
  }
  return merged;
}

// LLM 호출 없이 5ms 이내에 긴 일반 문서에서 사건 핵심 문장만 원문 순서([N쪽] 표지 유지)대로 발췌한다.
// query 2-gram 겹침 + 날짜·금액·인명·따옴표·인정/감경 표현 가중치를 합산해 예산(maxChars) 안에서 고른다.
function extractiveCondense(doc, query = '', maxChars = 6000) {
  const raw = typeof doc === 'string' ? doc : String(doc?.full || doc?.text || '');
  const norm = raw.normalize('NFC').replace(/\r\n/g, '\n').trim();
  if (!norm || norm.length <= maxChars) return { text: norm, picked: 0, total: 0, trimmed: false };

  const units = [];
  let curPage = '';
  const pageRe = /^\s*\[\s*\d+\s*쪽\s*\]\s*$/;
  for (const rawLine of norm.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (pageRe.test(line)) { curPage = line; continue; }
    const segs = line.length > 260 ? splitSentencesSafe(line) : [line];
    for (const seg of segs) units.push({ idx: units.length, page: curPage, text: seg });
  }
  if (!units.length) return { text: norm.slice(0, maxChars), picked: 0, total: 0, trimmed: true };

  const bigramsOf = s => {
    const clean = String(s || '').normalize('NFC').replace(/[^0-9A-Za-z가-힣]/g, '');
    const set = new Set();
    for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
    return set;
  };
  const qSet = bigramsOf(query);
  const DATE_RE = /\d{4}\s*[.년\-]\s*\d{1,2}\s*[.월\-]\s*\d{1,2}|\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}:\d{2}/;
  const MONEY_RE = /\d[\d,]*\s*(?:만\s*|억\s*)?원/;
  const PERSON_RE = /[가-힣]{2,4}\s*(?:선수|코치|감독|회장|사무처장|사무국장|위원장|팀장|과장|부장|이사|주무관)|(?:신고인|피신고인|참고인|피해자|진술인)\s*[:：]?\s*[가-힣]{2,4}/;
  const QUOTE_RE = /["“][^"”\n]{3,}["”]/;
  // 인정하는 말만 점수를 주면 긴 자료를 줄일 때 부인한 답이 먼저 빠진다. 둘을 똑같이 남긴다
  const STANCE_RE = new RegExp([ADMIT_CLEAR, ADMIT_GUESS, /인정|부인|않았습니다|적(?:이|은|도)?\s*없|사실이?\s*없|사실이\s*아니|아닙니다/].map(r => r.source).join('|'));

  const scored = units.map(u => {
    let score = 0;
    if (qSet.size) {
      let hits = 0;
      for (const bg of bigramsOf(u.text)) if (qSet.has(bg)) hits++;
      score += Math.min(hits * 2, 40);
    }
    if (DATE_RE.test(u.text)) score += 4;
    if (MONEY_RE.test(u.text)) score += 5;
    if (PERSON_RE.test(u.text)) score += 3;
    if (QUOTE_RE.test(u.text)) score += 5;
    if (STANCE_RE.test(u.text)) score += 8;
    if (MITIGATE.test(u.text)) score += 4;
    if (u.idx < 5) score += 6;
    return { ...u, score };
  }).sort((a, b) => b.score - a.score || a.idx - b.idx);

  const headerReserve = 70;
  const budget = Math.max(80, maxChars - headerReserve);
  const chosen = [];
  const chosenIdx = new Set();
  const usedPages = new Set();
  let used = 0;
  const ANS_LINE = /^\s*(?:답|답변|A)\s*[:：.)]?\s*/;
  const ASK_LINE = /^\s*(?:문|질문|Q)\s*[:：.)]?\s*/;
  for (const u of scored) {
    if (chosenIdx.has(u.idx)) continue;
    // 발췌된 '답' 줄은 바로 앞 '문' 줄과 짝을 맞춰 함께 남겨 문답 맥락이 끊기지 않게 한다.
    const pairQ = (ANS_LINE.test(u.text) && u.idx > 0 && ASK_LINE.test(units[u.idx - 1].text) && !chosenIdx.has(units[u.idx - 1].idx))
      ? units[u.idx - 1] : null;
    const pageCost = (u.page && !usedPages.has(u.page) ? u.page.length + 1 : 0) +
      (pairQ && pairQ.page && pairQ.page !== u.page && !usedPages.has(pairQ.page) ? pairQ.page.length + 1 : 0);
    const qCost = pairQ ? pairQ.text.length + 1 : 0;
    const cost = u.text.length + 1 + qCost + pageCost;
    if (used + cost <= budget) {
      if (pairQ) { chosen.push(pairQ); chosenIdx.add(pairQ.idx); if (pairQ.page) usedPages.add(pairQ.page); }
      chosen.push(u); chosenIdx.add(u.idx);
      used += cost;
      if (u.page) usedPages.add(u.page);
    } else if (pairQ && used + u.text.length + 1 + (u.page && !usedPages.has(u.page) ? u.page.length + 1 : 0) <= budget) {
      chosen.push(u); chosenIdx.add(u.idx);
      used += u.text.length + 1 + (u.page && !usedPages.has(u.page) ? u.page.length + 1 : 0);
      if (u.page) usedPages.add(u.page);
    } else if (!chosen.length) {
      chosen.push({ ...u, text: u.text.slice(0, Math.max(40, budget - pageCost - 1)).trimEnd() + '…' });
      chosenIdx.add(u.idx);
      break;
    }
  }
  chosen.sort((a, b) => a.idx - b.idx);

  const outLines = [];
  let emittedPage = '';
  for (const u of chosen) {
    if (u.page && u.page !== emittedPage) { outLines.push(u.page); emittedPage = u.page; }
    outLines.push(u.text);
  }
  const header = `※ 긴 자료(총 ${units.length}문장)에서 핵심 ${chosen.length}문장을 원문 순서대로 발췌했다.\n`;
  return { text: header + outLines.join('\n'), picked: chosen.length, total: units.length, trimmed: true };
}

// 발췌 검색어 넓히기: 신고서 앞부분 + 신고인 역할 문답·진술 자료의 '답' 줄(앞·뒤 + 핵심 진술) + 사용자 추가 요청.
function buildExtractQuery(sources = [], extraText = '', baseQuery = '') {
  const reg = buildSourceRegistry(sources);
  const ansLines = [];
  for (const s of reg) {
    if (s.role !== '신고인' || !/문답|진술|조서/.test(s.name)) continue;
    for (const b of quoteBlocks(s.text)) {
      if (b.qa && !b.ask && b.text) {
        for (const ln of b.text.split('\n').map(x => x.trim()).filter(Boolean)) ansLines.push(ln);
      }
    }
  }
  let ansSnippet = ansLines.join('\n');
  if (ansSnippet.length > 3000) {
    // 긴 문답조서에서 긴 일반 답변 한 줄이 검색어를 다 차지하지 않도록 핵심 신호 줄(날짜·금액·정정·인정)을 먼저 담고 줄당 길이를 제한한다.
    const SIG_RE = /\d[\d,]*\s*(?:만\s*|억\s*)?원|\d{4}\s*[.년\-]\s*\d{1,2}|정정|철회|직접|아닙|아니며|맞습|인정|보관|없습/;
    const picked = [];
    const seen = new Set();
    const add = ln => {
      const cut = ln.length > 220 ? ln.slice(0, 220) : ln;
      if (!seen.has(cut)) { seen.add(cut); picked.push(cut); }
    };
    ansLines.filter(ln => SIG_RE.test(ln)).forEach(add);
    ansLines.slice(0, 6).forEach(add);
    ansLines.slice(-8).forEach(add);
    ansSnippet = picked.join('\n').slice(0, 3000);
  }
  return [baseQuery, ansSnippet, extraText].filter(Boolean).join('\n');
}

// 표 줄을 칸 배열로(머리줄·구분줄 제외). 화면의 tableRows 와 이름이 겹치지 않게 따로 둔다(같은 이름 const 가 있으면 화면 스크립트가 멈춘다).
const recordRows = text => String(text || '').split('\n').filter(l => /^\s*\|/.test(l) && !/^\s*\|\s*:?-{2,}/.test(l))
  .map(l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(x => x.trim())).filter(c => !/^번호$/.test(c[0]));
// 모델이 번호·기록명을 바꾸거나 줄을 더하고 빼도 코드 표의 줄과 값으로 되돌린다. 반환: { text, changes }
function fillRecordList(codeTable, modelText) {
  const code = recordRows(codeTable), got = recordRows(modelText), changes = [];
  // 기록명 비교: '(줄인 자료)' 표시·확장자·앞 번호·띄어쓰기·밑줄 차이는 같은 기록으로 본다(buildRecordList 와 같은 규칙)
  const key = s => String(s || '').normalize('NFC').replace(/\s*\(줄인\s*자료\)/g, '').replace(/\.[A-Za-z0-9]+$/, '').replace(/^\s*\d{1,3}[._)\-\s]\s*/, '').replace(/[\s_]/g, '');
  const used = new Set();
  const dateOk = s => { const m = String(s || '').match(/^(\d{4})\s*\.\s*(\d{1,2})\s*\.\s*(\d{1,2})\s*\.?$/); return m ? `${+m[1]}. ${+m[2]}. ${+m[3]}.` : ''; };
  // 이름이 맞는 모든 줄의 배정을 먼저 끝내고, 순번만 맞는 행의 값은 가져오지 않는다.
  const assigned = code.map(r => {
    const j = got.findIndex((g, k) => !used.has(k) && key(g[1]) === key(r[1]));
    if (j >= 0) used.add(j);
    return j;
  });
  const isEmptyMark = v => !v || /^\[?확인\s*필요\]?$|^(?:-|미상|없음)$/.test(String(v).trim());
  const rows = code.map((r, i) => {
    const j = assigned[i], g = j >= 0 ? got[j] : null;
    if (g && (g[0] !== r[0] || key(g[1]) !== key(r[1]))) changes.push({ from: `${g[0]} ${g[1]}`, to: `${r[0]} ${r[1]}`, reason: '번호·기록명은 코드 표대로' });
    const codeAuthor = !isEmptyMark(r[2]) ? r[2] : '';
    const modelAuthor = g && !isEmptyMark(g[2]) && g[2].length <= 40 ? g[2] : '';
    const author = codeAuthor || modelAuthor || '[확인 필요]';
    const codeDate = !isEmptyMark(r[3]) ? r[3] : '';
    const date = codeDate || (g && dateOk(g[3])) || '[확인 필요]';
    return `| ${r[0]} | ${r[1]} | ${author} | ${date} | |`;
  });
  if (got.length > code.length) changes.push({ from: `모델이 쓴 ${got.length}줄`, to: `${code.length}줄`, reason: '첨부에 없는 줄은 뺌' });
  return { text: '| 번호 | 기록명 | 작성자(제출자) | 작성일(제출일) | 쪽수 |\n| --- | --- | --- | --- | --- |\n' + rows.join('\n'), changes };
}

// ---------- 3단계 3-1: ID 인용([S001] 문장 인덱스 + 코드 원문 치환) ----------
// PDF 추출이 문장 중간에서 줄을 바꾼 경우 온전한 문장 단위로 이어 붙인 뒤 번호를 매긴다.
// 표 줄(|), 문·답 머리, 번호·글머리 목록, 제목, 짧은 라벨-값 줄은 잇지 않는다.
function _mergePdfWrappedLines(rawLines) {
  const NO_JOIN_LINE = /^\s*(?:\||#{1,6}\s|(?:문|답|질문|답변|Q|A)(?:\s*[:：.)]|\s+|$)|\d{1,2}\s*[.)]\s|[①-⑮]|[가-하]\s*[.)]\s|[-•·*□○■▶※]\s|\[[^\]]{1,40}\]\s*$)/;
  const KV_LINE = /^\s*[가-힣A-Za-z0-9()\s]{1,12}[:：]\s*\S/;
  const SENT_END = /(?:[.?!…]|[)）]|(?:다|요|음|함|됨|임|까|나|지|네|군|라)\.)["”’'」』\]]*$/;
  const merged = [];
  for (const line of rawLines) {
    if (!merged.length) { merged.push(line); continue; }
    const prev = merged[merged.length - 1];
    const prevEnds = SENT_END.test(prev) || /[:：]\s*$/.test(prev);
    const skip = NO_JOIN_LINE.test(prev) || NO_JOIN_LINE.test(line) || (KV_LINE.test(prev) && prev.length <= 45) || (KV_LINE.test(line) && line.length <= 45);
    if (!prevEnds && !skip) {
      merged[merged.length - 1] = prev + ' ' + line;
    } else {
      merged.push(line);
    }
  }
  return merged;
}
// 자료 문장마다 [S001] id 를 붙여 모델에게 주고, 모델이 쓴 [S001] 을 코드가 원문과 실제 파일 이름으로 복원한다.
function buildSentenceIndex(sources = []) {
  const reg = buildSourceRegistry(sources);
  const list = [], byId = new Map(), bySource = new Map();
  let seq = 0;
  for (const s of reg) {
    const entries = [];
    const broad = sourceRole(s, reg);
    for (const b of quoteBlocks(s.text)) {
      const rawLines = _mergePdfWrappedLines(b.text.split('\n').map(l => l.trim()).filter(Boolean));
      let carry = '';
      for (const line of rawLines) {
        // 긴 한 줄은 날짜·목록번호·괄호·따옴표를 깨지 않는 안전 문장 경계에서만 나눠 날짜 손실을 막는다.
        const segs = line.length > 140 ? splitSentencesSafe(line) : [line];
        for (let seg of segs) {
          if (carry) { seg = carry + ' ' + seg; carry = ''; }
          // 두 글자 미만 조각('않', '신', '는' 등)은 앞 문장이 아니라 이어지는 문장에 붙인다.
          if (squash(seg).length < 2) { carry = seg; continue; }
          seq++;
          const id = 'S' + String(seq).padStart(3, '0');
          const entry = { id, source: s.name, role: s.role, broadRole: broad, ask: !!b.ask, qa: !!b.qa, text: seg };
          list.push(entry);
          entries.push(entry);
          byId.set(id, entry);
        }
      }
      if (carry && entries.length) entries[entries.length - 1].text += ' ' + carry;
    }
    bySource.set(s.name, entries);
  }
  return { list, byId, bySource };
}
function formatIndexedDoc(doc, sentIdx) {
  const label = `[자료: ${doc.name}${doc.card ? ' (줄인 자료)' : ''}]`;
  if (!sentIdx || !sentIdx.bySource || doc.card || doc.regTrimmed || doc.role === '규정') {
    return `${label}\n${doc.text}`;
  }
  const entries = sentIdx.bySource.get(doc.name);
  if (!entries || !entries.length) return `${label}\n${doc.text}`;
  return `${label}\n` + entries.map(e => `[${e.id}${e.ask ? '·질문' : ''}] ${e.text}`).join('\n');
}
// 주장 문장(직전 대괄호·문장 끝까지)의 금액·날짜·조항이 인용한 문장들에 하나라도 없으면 true.
// 숫자 없이 풀어 쓴 주장은 대조할 값이 없으므로 false(정상 통과).
function claimBefore(before) {
  // 근거는 문장 끝 마침표 뒤에 붙는 일이 많으므로(「…횡령하였다. [S003]」) 끝의 마침표·공백을 먼저 뗀다.
  const claim = before.replace(/[\s.!?。]+$/, '');
  const cut = Math.max(claim.lastIndexOf(']'), ...[...claim.matchAll(/(?<!\d)[.!?。]\s/g)].map(m => m.index + 1));  // "2026. 3. 4."의 마침표는 문장 끝이 아니다
  return claim.slice(cut + 1);
}
function claimUnsupported(before, citedTexts) {
  const claim = claimBefore(before.replace(/["“][^"”\n]*["”]/g, ' '));
  if (!/\d/.test(claim)) return false;
  const { missing } = verifyFacts(claim, citedTexts, '', { looseLaw: true });
  return missing.some(f => f.kind === '금액' || f.kind === '날짜' || f.kind === '조항');
}
// 원문 문장을 따옴표로 감쌀 때, 문장 안에 든 따옴표는 작은따옴표로 바꾼다. 그대로 두면 바깥 따옴표가 거기서 끊겨 인용이 토막 난다
const asQuote = s => `"${String(s).replace(/["“”]/g, "'")}"`;
function resolveSentenceIds(text, sentIdx, { tableMode = false, citeBrackets = true } = {}) {
  const changes = [], invalid = [], askRefs = [], opposite = [];  // opposite: 근거로 단 문장과 반대로 쓴 주장
  let resolved = 0;
  if (!sentIdx || !sentIdx.byId || !sentIdx.byId.size) return { text, changes, resolved, invalid, askRefs, opposite };
  const byId = sentIdx.byId;
  const lookup = id => {
    const entry = byId.get(id);
    if (!entry) { invalid.push(id); return null; }
    if (entry.ask) askRefs.push(id);
    resolved++;
    return entry;
  };
  // 여러 문장 ID([S003] [S004], [S003, S004], 중복 [S003] [S003])를 중복 제거 후 공백 하나로 이어 한 겹 따옴표로 복원한다.
  const resolveIdGroup = rawGroup => {
    const ids = [...new Set((String(rawGroup || '').match(/S\d{1,5}/g) || []))];
    if (!ids.length) return null;
    const entries = [];
    for (const id of ids) { const e = lookup(id); if (e) entries.push(e); }
    if (!entries.length) return null;
    // 질문 줄과 답을 함께 달았으면 답만 쓴다. 원문에서 이어진 문장만 한 따옴표로 묶는다(떨어진 문장을 묶으면 원문에 없는 글이 된다)
    const said = entries.some(e => !e.ask) ? entries.filter(e => !e.ask) : entries;
    const runs = [];
    said.forEach((e, i) => {
      const p = said[i - 1];
      if (p && p.source === e.source && +e.id.slice(1) === +p.id.slice(1) + 1) runs.at(-1).push(e.text); else runs.push([e.text]);
    });
    return { entries, joined: runs.map(r => asQuote(r.join(' '))).join(', '), source: said[0].source };
  };
  if (tableMode) {
    const out = String(text || '').normalize('NFC').split('\n').map(line => {
      if (!isRow(line)) return line;
      return line.replace(/["“]?\s*\[(S\d{1,5})(?:·질문)?\]\s*["”]?/g, (whole, id) => {
        const entry = lookup(id);
        if (!entry) return `[${id} · 근거 확인 필요]`;
        const clean = entry.text.replace(/"/g, "'");
        const to = `"${clean}"(${entry.source}${entry.ask ? ' · 조사관 질문' : ''})`;
        changes.push({ from: whole, to, reason: 'ID 인용을 원문 그대로 복원' });
        return to;
      });
    }).join('\n');
    return { text: out, changes, resolved, invalid: [...new Set(invalid)], askRefs: [...new Set(askRefs)] };
  }
  text = String(text || '').replace(/\\(["“”])/g, '$1');  // 모델이 안쪽 따옴표를 \"로 쓰는 일이 있다
  const ID_TOKEN = '\\[S\\d{1,5}(?:·질문)?(?:\\s*[,，;]\\s*S\\d{1,5}(?:·질문)?)*\\]';
  const QUOTED_IDS_RE = new RegExp(`["“]\\s*(${ID_TOKEN}(?:\\s*[,，;]?\\s*${ID_TOKEN})*)\\s*["”]`, 'g');
  const ADJ_IDS_RE = new RegExp(`(${ID_TOKEN}(?:\\s*[,，;]?\\s*${ID_TOKEN})+)`, 'g');
  const SOLO_IDS_RE = new RegExp(`^(\\s*(?:(?:[-•*·]\\s*)?(?:제시할\\s*(?:핵심\\s*)?자료[^:：]{0,15}[:：]\\s*)?|(?:[-•*·]|\\d{1,2}\\s*[.)])\\s*))["“]?\\s*(${ID_TOKEN}(?:\\s*[,，;]?\\s*${ID_TOKEN})*)\\s*["”]?\\s*$`);
  const SHOWN_ID_RE = /^(\s*(?:[-•*·]\s*)?[^:："“\n]{1,60}[:：]\s*)["“]\s*\[(S\d{1,5})(?:·질문)?\]\s*([^\n]*\S)\s*["”]\s*$/;
  const out = String(text || '').normalize('NFC').split('\n').map(line => {
    const inlineSources = [];
    // citeBrackets: false (문답조서·설계메모·이유문 용도):
    // 보고서식 줄 끝 [파일명] 각주를 붙이지 않고, 단독 제시자료 줄 "[S005]"는 `${source}: "${text}"`로,
    // 한 따옴표 안에 번호가 여럿('"[S003] [S004]"'·'"[S003, S004]"')이어도 따옴표 한 겹으로 깔끔히 복원한다.
    if (!citeBrackets) {
      // 자료명: "[S035] 원문을 다시 옮겨 쓴 글" → 번호가 가리키는 원문 하나만 남긴다
      const again = line.match(SHOWN_ID_RE);
      if (again && byId.has(again[2]) && !/\[S\d{1,5}/.test(again[3])) {
        const e = byId.get(again[2]), copy = squash(again[3]), orig = squash(e.text);
        const to = again[1] + asQuote(orig.includes(copy) || (copy.includes(orig) && orig.length * 2 >= copy.length) || similarity(again[3], e.text) >= 0.6 ? lookup(again[2]).text : again[3].trim());
        changes.push({ from: line, to, reason: 'ID 인용을 원문 그대로 복원' });
        return to;
      }
      const solo = line.match(SOLO_IDS_RE);
      if (solo) {
        const g = resolveIdGroup(solo[2]);
        if (!g) return line;
        const to = `${solo[1]}${g.source}: ${g.joined}`;
        changes.push({ from: line, to, reason: '단독 ID 제시자료를 출처와 원문으로 복원' });
        return to;
      }
      let cur = line.replace(QUOTED_IDS_RE, (whole, group) => {
        const g = resolveIdGroup(group);
        if (!g) return whole;
        const to = g.joined;
        changes.push({ from: whole, to, reason: 'ID 인용을 원문 그대로 복원' });
        return to;
      });
      cur = cur.replace(ADJ_IDS_RE, (whole, group) => {
        const g = resolveIdGroup(group);
        if (!g) return whole;
        const to = g.joined;
        changes.push({ from: whole, to, reason: '연속 ID 인용을 원문 그대로 복원' });
        return to;
      });
      cur = cur.replace(/\[([^\[\]\n]{2,160})\]/g, (whole, inner) => {
        if (!/\bS\d{1,5}\b/.test(inner)) return whole;
        const parts = inner.split(/\s*[,，;]\s*/).map(p => p.trim()).filter(Boolean);
        const allIds = parts.every(p => /^S\d{1,5}(?:·질문)?$/.test(p));
        if (allIds) {
          const g = resolveIdGroup(whole);
          if (!g) return whole;
          const to = g.joined;
          changes.push({ from: whole, to, reason: 'ID 인용을 원문 그대로 복원' });
          return to;
        }
        const mapped = [];
        let changed = false;
        for (const p of parts) {
          const m = p.match(/^(S\d{1,5})(?:·질문)?$/);
          if (!m) { mapped.push(p); continue; }
          const entry = lookup(m[1]);
          if (!entry) { mapped.push(`[${m[1]}]`); continue; }
          mapped.push(asQuote(entry.text));
          changed = true;
        }
        if (!changed) return whole;
        const to = mapped.join(', ');
        changes.push({ from: whole, to, reason: 'ID 인용을 원문 그대로 복원' });
        return to;
      });
      return cur;
    }

    // 1) 따옴표로 감싼 ID: "[S005]" → "원문 그대로"
    let cur = line.replace(/["“]\s*\[(S\d{1,5})(?:·질문)?\]\s*["”]/g, (whole, id) => {
      const entry = lookup(id);
      if (!entry) return whole;
      inlineSources.push(entry.source);
      const to = asQuote(entry.text);
      changes.push({ from: whole, to, reason: 'ID 인용을 원문 그대로 복원' });
      return to;
    });
    // 2) 인용 조사 바로 앞의 ID: [S005]라고 진술 → "원문 그대로"라고 진술
    cur = cur.replace(/\[(S\d{1,5})(?:·질문)?\](?=(?:이?라고|이?라며|이?라는|고\s*(?:말|진술|소리|답|기재)))/g, (whole, id) => {
      const entry = lookup(id);
      if (!entry) return `[${id} · 근거 확인 필요]`;
      inlineSources.push(entry.source);
      const to = asQuote(entry.text);
      changes.push({ from: whole, to, reason: 'ID 인용을 원문 그대로 복원' });
      return to;
    });
    // 3) 대괄호 근거 안의 ID 목록: [S001, S002] → [1_신고서.txt, 3_피신고인_문답조서_완료본.txt]
    cur = cur.replace(/\[([^\[\]\n]{2,160})\]/g, (whole, inner, offset, str) => {
      if (!/\bS\d{1,5}\b/.test(inner)) return whole;
      const parts = inner.split(/\s*[,，;]\s*/).map(p => p.trim()).filter(Boolean);
      const kept = [], miss = [];
      // 실재하는 ID라도 그 앞 주장의 금액·날짜·조항이 인용한 문장에 없으면 무관한 근거이므로 무효로 둔다.
      const cited = parts.map(p => (p.match(/^(S\d{1,5})(?:·질문)?$/) || [])[1]).filter(Boolean).map(id => byId.get(id)).filter(Boolean);
      const unrelated = cited.length && claimUnsupported(str.slice(0, offset), cited.map(e => e.text));
      const claim = claimBefore(str.slice(0, offset)), answers = cited.filter(e => !e.ask).map(e => e.text);
      if (answers.length && saysOpposite(claim.replace(/["“”]/g, ''), answers)) opposite.push({ claim: claim.trim(), cited: answers.join(' ') });
      for (const p of parts) {
        const m = p.match(/^(S\d{1,5})(?:·질문)?$/);
        if (!m) { kept.push(p); continue; }
        if (unrelated && byId.has(m[1])) { invalid.push(m[1]); miss.push(m[1]); continue; }
        const entry = lookup(m[1]);
        if (!entry) miss.push(m[1]);
        else if (!kept.includes(entry.source)) kept.push(entry.source);
      }
      const good = kept.length ? `[${kept.join(', ')}]` : '';
      const bad = miss.map(id => `[${id} · 근거 확인 필요]`).join(' ');
      const to = [good, bad].filter(Boolean).join(' ');
      if (to && to !== whole) changes.push({ from: whole, to, reason: '문장 ID 근거를 실제 첨부 이름으로 변환' });
      return to || whole;
    });
    // 인용 ID로 원문은 넣었는데 줄에 출처 대괄호가 없으면 끝에 출처 파일 이름을 붙여 준다.
    if (inlineSources.length && !/\[[^\[\]\n]+\]\s*$/.test(cur.trim())) {
      const uniq = [...new Set(inlineSources)];
      cur = cur.trimEnd() + ` [${uniq.join(', ')}]`;
    }
    return cur;
  }).join('\n');
  return { text: out, changes, resolved, invalid: [...new Set(invalid)], askRefs: [...new Set(askRefs)], opposite };
}
// ---------- 3단계 3-2: 단계별 입력 고르기(쟁점 id·역할 등록부 기준) ----------
// 보고서 단계마다 꼭 필요한 자료만 골라 넣어 12B CPU 입력 토큰을 줄이고 단계 집중도를 높인다.
function selectStepDocs(st, docs = [], { issue = '' } = {}) {
  const reg = buildSourceRegistry(docs);
  if (!reg.length) return [];
  const slot = st?.slot || '';
  const slots = (st?.slots || []).map(([k]) => k);
  const has = k => slot === k || slots.includes(k);
  const pick = pred => {
    const sub = reg.filter(pred);
    return sub.length ? sub : reg;
  };
  // 1) 조치사항·검토 의견: 앞의 결론만 보고 쓰므로 사건 자료 본문은 넣지 않는다(등록부 헤더만 유지).
  if (has('measures') && !has('facts') && !has('conclusion')) return [];
  // 2) 조사기록목록: 작성자·작성일은 각 자료 앞·끝 부분에 있으므로 앞 800자·끝 250자만 발췌한다.
  if (slot === 'records') {
    return reg.map(d => {
      const t = d.text || '';
      if (t.length <= 1100) return d;
      return { ...d, text: t.slice(0, 800).trimEnd() + '\n…(중략)…\n' + t.slice(-250).trimStart(), card: true };
    });
  }
  // 3) 신고취지: 신고인 역할 자료만 넣어 피신고인 변명이 섞이는 실수를 막는다.
  if (slot === 'purpose') return pick(d => d.role === '신고인');
  // 4) 개요·경과·진술요지·대조표: 긴 첨부 규정 파일은 빼서 진술·증거에 집중한다.
  if (has('overview') || has('progress') || slot === 'statements' || st?.review) {
    return pick(d => d.role !== '규정');
  }
  // 5) 결론(쟁점별): 핵심 역할 자료 + 해당 쟁점과 이름이 겹치거나 쟁점 문맥에 언급된 자료만 고른다.
  if (slot === 'conclusion' && issue) {
    const issueFlat = squash(issue);
    const titleWords = (issueTitle(issue).match(/[가-힣A-Za-z0-9]{2,}/g) || []);
    return pick(d => {
      if (d.role === '신고인' || d.role === '피신고인' || d.role === '참고인' || d.role === '기관 회신') return true;
      const key = citeKey(d.name);
      if (key.length >= 2 && issueFlat.includes(key)) return true;
      return titleWords.some(w => d.name.includes(w) || (d.role !== '규정' && (d.text || '').includes(w)));
    });
  }
  return reg;
}
function buildStepMaterial(task, st, docs = [], sentIdx = null, { issue = '' } = {}) {
  const regHeader = sourceRegistryBlock(docs);
  if (!docs.length) return '(첨부 자료 없음 — 사용자 메시지를 자료로 사용)';
  const chosen = task?.id === 'report' ? selectStepDocs(st, docs, { issue }) : docs;
  if (!chosen.length) return regHeader + '(이 단계는 앞의 결론과 자료 등록부를 기준으로 작성한다)';
  const body = chosen.map(d => sentIdx ? formatIndexedDoc(d, sentIdx) : `[자료: ${d.name}${d.card ? ' (줄인 자료)' : ''}]\n${d.text}`).join('\n\n');
  return regHeader + body;
}

// Frozen Prefix KV 캐시 정렬: 한 업무의 모든 단계에서 바이트 단위로 100% 동일한 앞부분(등록부+자료+공통 카드)을 돌려준다.
// 매 단계 앞부분 자료 구성을 바꾸면 Ollama 단일 슬롯 KV 프리픽스 캐시가 매번 무효화되어 CPU 프리필 시간이 급증하기 때문이다.
function buildFrozenPrefix(task, sources = [], sentIdx = null) {
  const reg = buildSourceRegistry(sources || []);
  if (!reg.length) return '(첨부 자료 없음 — 사용자 메시지를 자료로 사용)';
  const head = sourceRegistryBlock(reg);
  const tid = task?.id || '';
  if (tid === 'qa_respondent') {
    const omittedRegs = [];
    const kept = [];
    for (const d of reg) {
      if (d.role === '규정') { omittedRegs.push(d.name); continue; }
      kept.push(d);
    }
    const isRepStatement = d => d.role === '신고인' && /문답|진술|조서/.test(d.name);
    kept.sort((a, b) => {
      const score = d => (isRepStatement(d) ? 0 : d.role === '신고인' ? 1 : d.role === '참고인' ? 2 : d.role === '기관 회신' ? 3 : 4);
      return score(a) - score(b);
    });
    const body = kept.map(d => {
      const tag = isRepStatement(d)
        ? ' (신고인 대면조사 완료본 — 최신·구체적 진술 및 조사 대상 확정 우선 반영)'
        : '';
      if (sentIdx) {
        const formatted = formatIndexedDoc(d, sentIdx);
        return tag
          ? formatted.replace(/^\[자료: [^\]]+\]/, `[자료: ${d.name}${d.card ? ' (줄인 자료)' : ''}${tag}]`)
          : formatted;
      }
      return `[자료: ${d.name}${d.card ? ' (줄인 자료)' : ''}${tag}]\n${d.text}`;
    }).join('\n\n');
    const regNote = omittedRegs.length
      ? `\n\n[생략된 규정 자료: ${omittedRegs.join(', ')} — 규정 원문은 피신고인 문답에서 직접 묻지 않으므로 생략함]`
      : '';
    return head + body + regNote + thirdPartyBlock(reg);
  }
  // report에서는 규정 첨부를 핵심 진술·증거 뒤에 고정 배치해 진술 파악을 방해하지 않으면서도 전 단계 동일 프리픽스를 유지한다.
  const ordered = tid === 'report'
    ? [...reg.filter(d => d.role !== '규정'), ...reg.filter(d => d.role === '규정')]
    : reg;
  const body = ordered.map(d => sentIdx
    ? formatIndexedDoc(d, sentIdx)
    : `[자료: ${d.name}${d.card ? ' (줄인 자료)' : ''}]\n${d.text}`).join('\n\n');
  const tp = (tid === 'report' || tid === 'qa_reporter') ? thirdPartyBlock(reg) : '';
  const admit = tid === 'report' ? admitBlock(admissionsOf(reg), mitigationsOf(reg)) : '';
  return head + body + tp + admit;
}

// 프리픽스를 건드리지 않고 메시지 맨 뒤("## 지금 할 일" 직전)에 붙일 단계별 집중 범위 안내 문자열을 돌려준다.
function stepFocusBlock(task, st, sources = [], { issue = '' } = {}) {
  if (task?.id !== 'report' || !st) return '';
  const reg = buildSourceRegistry(sources || []);
  const slot = st?.slot || '';
  const slots = (st?.slots || []).map(([k]) => k);
  const has = k => slot === k || slots.includes(k);
  const lines = [];
  if (slot === 'purpose') {
    const chosen = selectStepDocs(st, reg, { issue });
    const names = chosen.map(d => d.name).join(', ') || '신고인 자료';
    lines.push(`- 이번 단계(신고취지)는 위 자료 중 [신고인] 역할 자료(${names})만 근거로 쓰고, 피신고인의 해명은 넣지 않는다.`);
  } else if (has('measures') && !has('facts') && !has('conclusion')) {
    lines.push('- 이번 단계(조치사항·검토 의견)는 이미 작성한 사건 개요와 결론만 기준으로 작성하며, 본문 자료에서 새로운 사실·쟁점을 추가하지 않는다.');
  } else if (slot === 'records') {
    lines.push('- 이번 단계(조사기록목록)는 아래 표의 기록별 작성자(제출자)와 작성일(제출일) 빈칸만 자료에서 찾아 채운다.');
  } else if (slot === 'conclusion' && issue) {
    const chosen = selectStepDocs(st, reg, { issue });
    const core = chosen.filter(d => d.role !== '규정');
    const names = (core.length ? core : chosen).map(d => d.name).join(', ') || '사건 자료';
    lines.push(`- 이번 단계(결론)는 위 자료 중 핵심 관련 자료(${names})에 집중하여 판단한다.`);
    lines.push('- [규정] 역할로 첨부된 피조사 단체 정관·회칙은 참고 배경일 뿐 상위 징계·처분 근거 규정으로 혼동하지 않는다.');
  } else if (has('overview') || has('progress') || slot === 'statements' || st?.review) {
    const regNames = reg.filter(d => d.role === '규정').map(d => d.name);
    if (regNames.length) {
      lines.push(`- 첨부된 [규정] 자료(${regNames.join(', ')})는 이번 단계에서 건너뛰고 진술·증거 자료에 집중한다.`);
    }
  }
  return lines.length ? '\n\n## 이번 단계 집중 범위\n' + lines.join('\n') : '';
}

// 결론 본문에서 긍정 인정된 비위 유형명을 추출해 조치사항의 미치환 "정한 ○○" 빈칸을 메우는 데 쓴다.
function extractAdmittedViolationName(conclusionText) {
  const norm = String(conclusionText || '').normalize('NFC');
  if (!norm) return '';
  const NEG = /(?:해당하지\s*(?:않|아니)|인정하기\s*어렵|단정하기\s*어렵|보기\s*어렵|위반하지\s*(?:않|아니)|해당\s*없음)/;
  const VIOL_RE = /(폭력\([^)\n]{2,20}\)|언어폭력|신체폭력|성폭력|성희롱|부당한\s*훈련\s*배제|훈련\s*배제|괴롭힘|금품·회계\s*부정|회계\s*부정|금품\s*수수|횡령|배임|승부\s*조작|편파\s*판정|권한\s*남용)/g;
  const found = [];
  const add = v => {
    const clean = v.trim();
    if (!clean) return;
    if (found.some(x => x === clean || x.includes(clean))) return;
    // '언어폭력'이 먼저 잡혔는데 뒤에 '폭력(언어폭력)'이 나오면 구체적인 쪽으로 교체한다.
    const idx = found.findIndex(x => clean.includes(x));
    if (idx >= 0) found[idx] = clean;
    else found.push(clean);
  };
  for (const sent of norm.split(/(?<=[.!?。])\s+|\n+/)) {
    const s = sent.trim();
    if (!s || NEG.test(s)) continue;
    if (!/(?:에\s*해당|규정\s*위반|정한\s*|규정한\s*)/.test(s)) continue;
    for (const m of s.matchAll(VIOL_RE)) add(m[1]);
  }
  return found.slice(0, 3).join(' 및 ');
}

// 단계 출력을 저장하기 직전에 코드로 다듬는다(보고서류만). 반환: { text, changes: [{from, to, reason}] }
// - 모든 장: 모델이 다시 쓴 장 제목 한 줄을 뗀다(제목은 서식·코드가 붙인다)
// - 조사 경과: 센터 절차가 아닌 줄(사건 발생 등)을 뺀다 / 진술요지·확인된 사실·검토 의견: 가.나.다. 번호를 빈칸 없이 다시 매긴다
// - 근거 표기가 있는 장: [S001] ID 인용을 원문·파일 이름으로 먼저 풀고, 첨부에 없는 [자료명]과 원문 불일치 따온 말을 되돌린다
// - 날짜 혼합 오타("5월 15.") 정규화 및 조치사항의 날것 서식 빈칸("정한 ○○") 치환
// 장 두 개를 한 단계에 쓰는 경우("=== 사건 개요 ===" 따위)는 장마다 따로 다듬는다. 통째로 다듬으면 첫 "===" 제목이 떨어져 저장(서식 채우기)이 깨진다.
// opts 는 repairCites·repairQuotes·resolveSentenceIds 로 그대로 넘긴다(화면: { allowNames, sentenceIndex, conclusionText }).
const _SENT_ID_TOKEN = '\\[S\\d{1,5}(?:·질문)?(?:[ \\t]*[,，;~\\-–][ \\t]*S?\\d{1,5}(?:·질문)?)*(?:[ \\t]*·[ \\t]*근거[ \\t]*확인[ \\t]*필요)?\\]';
// 줄바꿈(\n)을 먹지 않고 수평 공백만 지워 다단 문단·들여쓰기 구조를 보존한다.
const _SENT_ID_HEAD_RE = new RegExp(`^([ \\t]*)${_SENT_ID_TOKEN}[ \\t]?`, 'gm');
const _SENT_ID_STRIP_RE = new RegExp(`[ \\t]*${_SENT_ID_TOKEN}`, 'g');
function stripSentenceIds(t) {
  return String(t || '')
    .replace(_SENT_ID_HEAD_RE, '$1')
    .replace(_SENT_ID_STRIP_RE, '')
    .replace(/([^\s]) {2,}/g, '$1 ')
    .replace(/ +([.,。)])/g, '$1');
}

function postStep(task, st, text, sources, opts = {}) {
  const changes = [], opposite = [];
  if (!/^(report|precheck)$/.test(task.id) || st.review || st.qa) return { text, changes, opposite };
  const fix = (key, body) => {
    let t = stripLeadingHeading(body);
    // "5월 15.부터"처럼 '월'과 마침표가 섞인 소형 모델 날짜 오타를 표준 점 표기("5. 15.부터")로 맞춘다.
    t = t.replace(/(\d{1,2})\s*월\s*(\d{1,2})\.(?!\s*\d)/g, (m, mo, d) => {
      const to = `${mo}. ${d}.`;
      changes.push({ from: m, to, reason: '혼합 날짜 표기 정규화' });
      return to;
    });
    // "가. 피신고인은 ~하였다고 주장하였다"(이름·직함으로 쓴 것도)는 피신고인이 주장한 것으로 읽힌다. 신고취지는 신고인의 주장이라 주어를 바로잡는다
    if (key === 'purpose') {
      const names = [...partyRoleNames(sources)].filter(([, role]) => role === '피신고인').map(([n]) => n);
      const re = new RegExp(`^(\\s*\\**(?:[가-하]\\.\\**\\s+)?)((?:피신고인${names.map(n => '|' + n).join('')})(?:\\s*\\([^)\\n]*\\))?(?:\\s*(?:[가-힣]{0,6}(?:${PERSON_TITLE})|대표))?)([은는이가])(?=\\s(?:(?!(?<!피)신고인[은이]\\s|다\\.\\s).)*[다라]고\\s*주장(?:하였|했|한)다)`, 'gm');
      t = t.replace(re, (m, head, who, j) => {
        const bare = who.replace(/\s*\([^)]*\)$/, ''), to = `신고인은 ${who}${(bare.charCodeAt(bare.length - 1) - 0xAC00) % 28 ? '이' : '가'}`;
        changes.push({ from: who + j, to, reason: '신고취지는 신고인의 주장이라 주어를 바로잡음' });
        return head + to;
      });
    }
    if (key === 'progress') { const fp = filterProcedure(t, { details: true }); t = fp.text; changes.push(...fp.changes); }
    // 확인된 사실도 소제목(가. ~ 관련)을 쓰다 "피신고인에게 유리한 사실"에서 번호를 건너뛰는 일이 있어 함께 맞춘다
    if (key === 'statements' || key === 'review' || key === 'facts') t = renumberItems(t);
    // 진술 문장에 "인정하였다"를 코드가 써 넣지 않는다. 누가 한 말인지·부정문인지는 글자 모양으로 가릴 수 없어 부인이 인정으로 바뀐다.
    if (key === 'measures') {
      const violName = extractAdmittedViolationName(opts?.conclusionText || '');
      t = t.replace(/(정한|규정한)\s*[○◯△]{2,}/g, (m, verb) => {
        const to = `${verb} ${violName || '[비위 유형 확인 필요]'}`;
        changes.push({ from: m, to, reason: '조치사항 미치환 빈칸(○○) 치환' });
        return to;
      });
    }
    if (task.id === 'report' && /^(purpose|basic|statements|facts|conclusion|measures)$/.test(key)) {
      if (opts.sentenceIndex) {
        const rs = resolveSentenceIds(t, opts.sentenceIndex); t = rs.text; changes.push(...rs.changes); opposite.push(...rs.opposite);
      } else {
        const stripped = stripSentenceIds(t);
        if (stripped !== t) { changes.push({ from: '[S###]', to: '', reason: '문장 색인 번호 제거' }); t = stripped; }
      }
      const rc = repairCites(t, sources, opts); t = rc.text; changes.push(...rc.changes);
      const rq = repairQuotes(t, sources, { ...opts, markMissing: false }); t = rq.text; changes.push(...rq.changes);
    } else {
      const stripped = stripSentenceIds(t);
      if (stripped !== t) { changes.push({ from: '[S###]', to: '', reason: '문장 색인 번호 제거' }); t = stripped; }
    }
    return tidyWords(t, knownPeople(sources).map(p => p[0]), changes);
  };
  if (!st.slots) return { text: fix(st.slot || '', text).trim(), changes, opposite };
  const chunks = text.split(/^\s*(=+\s*.+?\s*=+)\s*$/m);  // [앞, 제목줄1, 내용1, …]
  let out = chunks[0].trim() ? chunks[0].trimEnd() + '\n' : '';
  for (let i = 1; i < chunks.length; i += 2) {
    const label = chunks[i].replace(/=/g, '').trim();
    const hit = st.slots.find(([, l]) => label.replace(/\s/g, '').includes(l.replace(/\s/g, '')));
    out += chunks[i].trim() + '\n' + fix(hit ? hit[0] : '', chunks[i + 1] || '').trim() + '\n\n';
  }
  return { text: out.trim(), changes, opposite };
}

// ---------- 결론 분기·서식 조립(화면 web/index.html·지시문 web/tasks.js·하네스 samples/harness/run.mjs 공통) ----------
const CONCL_LETTERS = '가나다라마바사아자차카타파하';
// 부수 쟁점 판별: 제목에 피해·상담·사후 경위·부수 표지가 있고 본안 비위 행위 낱말이 없을 때만 부수형으로 본다.
const INCIDENTAL_HEAD = /(?:\(|\[|【|\s|^)(?:부수|참고|기타)(?:\s*쟁점|\s*사항|\s*주장)?(?:\)|\]|】|\s|$)|상담|진료|치료|병원|진단서|피해\s*(?:현황|정도|증상|회복)|심리적?\s*(?:고통|피해|불안)|사후\s*(?:사과|대응|조치|경위)|사과\s*여부|반성\s*여부/;
const CORE_ACT_WORDS = /폭언|욕설|폭행|구타|체벌|물병|투척|던지|때리|훈련\s*배제|업무\s*배제|배제|제외|차별|따돌림|괴롭힘|갑질|성희롱|성폭력|성추행|횡령|배임|회계|금품|뇌물|조작|편파|부정|권한\s*남용|직권\s*남용|강요|협박|모욕|비하|비방|명예\s*훼손|인권\s*침해|직무\s*비리|부당\s*지시|부당\s*징계|선발\s*비리|입시\s*비리|채용\s*비리|불법\s*도박/;
// 코드가 결론에 붙이는 고정 문구(verifyFacts 가 지어낸 값으로 잡지 않도록 conclusionFixedTexts 로도 넘긴다).
const CONCL_INCIDENTAL_TAIL = '이 부분은 주된 조사 대상 행위에 수반된 부수 사항으로, 별도로 판단하지 않는다.';
const CONCL_LEVEL_LINE = '※ 징계 수위: [보강 확인 필요] (관련 법령·징계양정기준)';
const CONCL_AGGR_LINE = '※ 가중 사유: 확인되지 않음';
const CONCL_MITI_LINE = '※ 감경 사유: 확인되지 않음';
function conclusionFixedTexts() {
  return [CONCL_INCIDENTAL_TAIL, CONCL_LEVEL_LINE, '관련 법령·징계양정기준'];
}
function extractIssueId(issue) {
  const head = String(issue || '').normalize('NFC').split('\n')[0];
  const m = head.match(/\[(I\d+)\]/);
  return m ? m[1] : '';
}
function issueTitle(issue) {
  const head = String(issue || '').normalize('NFC').split('\n')[0].replace(/^#+\s*/, '').trim();
  const raw = ((head.match(/[:：]\s*(.+)$/) || [])[1] || head).trim();
  return raw.replace(/\s*\[I\d+\]\s*/g, ' ').replace(/\s*\(부수\)\s*/g, ' ').replace(/\.+$/, '').replace(/\s*관련$/, '').trim();
}
// 대조표의 각 쟁점 머리줄에 [I1], [I2] … id 를 붙인다(이미 있으면 유지).
function assignIssueIds(tableText) {
  const clean = normalizeHeads(String(tableText || '').normalize('NFC').replace(/^\s*```[^\n]*$/gm, ''));
  let seq = 0;
  return clean.split('\n').map(line => {
    const m = line.match(/^(####\s*(?:신고\s*(?:취지|요지)|쟁점)\s*\d+)(.*)$/);
    if (!m) return line;
    seq++;
    if (/\[I\d+\]/.test(line)) return line;
    const id = 'I' + seq;
    const rest = m[2].replace(/^\s*[:：]\s*/, '').trim();
    return `${m[1]}: [${id}]${rest ? ' ' + rest : ''}`;  // 스킬 형식 「#### 쟁점 1: [I1] 제목」
  }).join('\n');
}
// 신고취지의 가. 나. 다. 가운데 대조표에 없는 것을 찾는다. 모델이 신고 내용 하나를 통째로 빼면 그 결론도 말없이 빠지기 때문이다.
// 모델은 제목 번호를 틀리게 달기도 하고 두 내용을 한 쟁점으로 묶기도 하므로, 번호나 개수가 아니라 그 항목에만 나오는 낱말이 표에 있는지로 본다.
// 실제 모델 표에서 다룬 항목은 0.44 이상, 빠진 항목은 대개 0.28 이하였다(2026-12-22). 가를 만한 낱말이 3개보다 적으면 알 수 없으므로 빠졌다고 하지 않는다.
const CLAIM_SEEN = 0.3;
const CLAIM_SCOPE = /주된\s*조사|문답조사에서|문답조서에서|피해로|상담을\s*받/;  // 조사 범위·피해를 적은 항목은 쟁점이 아니다
const CLAIM_THIN = /^(?:신고인|피신고인|피해자|피해|선수|코치|위원장|주장|하였|이로|인해|이에|사건|당시|당일|경우|대한|대하|관하|관련|사실|여부|행위|이라|라고)/;
const CLAIM_DOC = /\[[^\]\n]*\]|(?:\d+_)?(?:피?신고인|참고인|피해자)?[_ ]?(?:[가-힣]{2,4}[_ ])?(?:문답조서|신고서|진술서|서면답변서|기관\s*회신)[^\s,()|]*/g;  // 근거로 단 자료 이름은 신고 내용이 아니다
const CLAIM_TAIL = /(?:하였으며|하였다고|하였고|하였으나|하였다|하지|하여|하고|했다고|했다|으로|에서|에게|에는|까지|부터|이라는|라는|을|를|은|는|이|가|에|의|도|로|과|와)$/;
function claimPieces(text) {
  const out = new Set();
  for (const w of String(text || '').normalize('NFC').replace(CLAIM_DOC, ' ').match(/[가-힣]{2,}/g) || []) {
    if (CLAIM_THIN.test(w)) continue;
    const k = w.replace(CLAIM_TAIL, '');
    for (let i = 0; i < k.length - 1; i++) out.add(k.slice(i, i + 2));
  }
  return out;
}
const claimItems = purpose => [...String(purpose || '').normalize('NFC').matchAll(/^\s*\**([가-하])\.\**\s+(.+)$/gm)].map(m => m[2].trim()).filter(x => !CLAIM_SCOPE.test(x));
const tableSections = table => normalizeHeads(String(table || '')).split(/\n(?=#### )/).filter(x => /^\s*####\s/.test(x) && x.split('\n').some(isRow));
function missingClaims(purpose, table) {
  const items = claimItems(purpose), pieces = items.map(claimPieces);
  const sections = tableSections(table);
  if (items.length < 2 || !sections.length) return [];  // 쟁점을 하나도 못 찾은 표는 결론 단계가 멈춰 알린다
  const seen = claimPieces(sections.join('\n'));
  return items.filter((_, i) => {
    const own = [...pieces[i]].filter(p => !pieces.some((q, j) => j !== i && q.has(p)));
    return own.length >= 3 && own.filter(p => seen.has(p)).length < own.length * CLAIM_SEEN;
  });
}
// 빠진 신고 내용만 따로 쓰게 한 답(more)에서, 실제로 그 내용을 다룬 쟁점만 골라 이어 붙인다. 이미 쓴 쟁점을 또 쓴 것은 버린다
function addClaimTables(purpose, table, more) {
  let out = String(table || '').trimEnd();
  for (const sec of tableSections(more)) {
    const before = missingClaims(purpose, out).length;
    if (!before) break;
    const n = (out.match(/^####\s*(?:신고\s*(?:취지|요지)|쟁점)\s*\d+/gm) || []).length + 1;
    const next = out + '\n\n' + sec.trim().replace(/^####\s*(?:(?:신고\s*(?:취지|요지)|쟁점)\s*\d*\s*[:：.)]?\s*)?(?:\[I\d+\]\s*)?/, `#### 신고취지 ${n}: `);
    if (missingClaims(purpose, next).length < before) out = next;
  }
  return out;
}
// 대조표에서 확정용 쟁점 목록([{ id, title, kind, mode, actRows, confirmedActs }])을 뽑는다.
function extractIssuesMeta(tableText) {
  const tagged = assignIssueIds(tableText);
  const issues = splitIssues(tagged, null, { tableOnly: true });
  return issues.map((chunk, i) => {
    const info = classifyIssue(chunk);
    const id = extractIssueId(chunk) || ('I' + (i + 1));
    return {
      id,
      title: info.name,
      kind: info.kind,
      mode: info.kind === 'incidental' ? 'incidental' : 'main',
      actRows: info.actRows,
      confirmedActs: info.confirmedActs,
    };
  });
}
// 사용자가 화면에서 확인·수정한 쟁점 계획([{ id, title, mode: 'main'|'incidental'|'drop' }])을 대조표에 반영한다.
function applyIssuePlan(tableText, plan = []) {
  const tagged = assignIssueIds(tableText);
  const byId = new Map((plan || []).map(p => [p.id, p]));
  const blocks = tagged.split(/\n(?=#### )/);
  const out = [];
  let num = 0;
  for (const rawBlock of blocks) {
    const block = rawBlock.trim();
    if (!block) continue;
    const lines = block.split('\n');
    const head = lines[0];
    if (!/^####\s*(?:신고\s*(?:취지|요지)|쟁점)\s*\d+/.test(head) || !lines.slice(1).some(isRow)) {
      out.push(block);
      continue;
    }
    const id = extractIssueId(block) || ('I' + (num + 1));
    const item = byId.get(id);
    if (item && item.mode === 'drop') continue;
    num++;
    const title = (item && String(item.title || '').trim()) || issueTitle(block);
    const mode = item ? item.mode : (classifyIssue(block).kind === 'incidental' ? 'incidental' : 'main');
    const tag = mode === 'incidental' ? `[${id}] (부수)` : `[${id}]`;
    lines[0] = `#### 신고취지 ${num}: ${tag} ${title}`;  // 스킬 형식 「#### 쟁점 1: [I1] 제목」과 같은 순서
    out.push(lines.join('\n'));
  }
  return out.join('\n\n');
}
var INVESTIGATOR_SAFEGUARD = '조사관이 지정한 결론 방향에 맞춰 논리를 구성하되, 사실 정확성과 근거 검증 원칙이 최우선이다. 기록에 없는 사실·진술·자료는 절대 지어내지 말고, 뒷받침이 부족한 부분은 [보강 확인 필요]로, 지정 방향과 기록·증거가 상충하는 부분은 억지로 끼워 맞추지 말고 [보강 확인 필요: 지정 방향과 자료 불일치]로 표시해 조사관의 최종 확인을 요청한다.';
function verdictLabel(v) {
  return {
    auto: 'AI 자동 판단',
    admit: '인정(징계요구)',
    partial: '일부 인정',
    reject: '불인정(기각)',
    hold: '결론 보류',
    incidental: '부수 사항(별도 판단 안 함)',
    drop: '제외',
  }[v] || 'AI 자동 판단';
}
function measureLabel(m) {
  return {
    auto: '쟁점 결론에 맞춤',
    discipline: '징계요구(수위 심의위 일임)',
    discipline_heavy: '징계요구(중징계)',
    discipline_light: '징계요구(경징계)',
    dismiss: '기각',
    mixed: '일부 인정·일부 기각',
    hold: '결론 보류',
  }[m] || '쟁점 결론에 맞춤';
}
function buildIssueGuidanceBlock(guideItem) {
  if (!guideItem) return '';
  const v = guideItem.verdict || 'auto';
  const note = String(guideItem.note || '').trim();
  if (v === 'auto' && !note) return '';
  const lines = ['\n## 조사관 지정 결론 방향 (최우선 반영)'];
  if (v !== 'auto') lines.push(`- 지정 결론: ${verdictLabel(v)} (이 쟁점의 최종 결론은 반드시 이 방향에 맞춰 작성한다)`);
  if (note) lines.push(`- 조사관 판단 메모: ${note}`);
  lines.push(`- 필수 준수: ${INVESTIGATOR_SAFEGUARD}`);
  return lines.join('\n') + '\n';
}
function buildMeasureGuidanceBlock(guidance) {
  if (!guidance) return '';
  const om = guidance.overallMeasure || 'auto';
  const ri = Boolean(guidance.recommendImprove);
  if (om === 'auto' && !ri) return '';
  const map = {
    discipline: '전체 조치 방향은 징계요구(징계 수위는 심의위원회에 일임)로 작성한다.',
    discipline_heavy: '전체 조치 방향은 징계요구로 작성하고, ※ 징계 수위 의견에 중징계 의견을 명시한다(최종 결정은 심의위원회 권한임을 병기).',
    discipline_light: '전체 조치 방향은 징계요구로 작성하고, ※ 징계 수위 의견에 경징계 의견을 명시한다(최종 결정은 심의위원회 권한임을 병기).',
    dismiss: '전체 조치 방향은 기각으로 작성한다.',
    mixed: '전체 조치 방향은 일부 인정(징계요구)·일부 기각으로 나누어 작성한다.',
    hold: '전체 조치 방향은 결론 보류(추가 확인·유권해석 요청 후 별도 처리)로 작성한다.',
  };
  const lines = ['\n\n## 조사관 지정 전체 조치 방향 (최우선 반영)'];
  if (om !== 'auto' && map[om]) lines.push(`- ${map[om]}`);
  if (ri) lines.push('- 제도개선 권고 항목을 조치사항에 함께 포함한다.');
  lines.push(`- 필수 준수: ${INVESTIGATOR_SAFEGUARD}`);
  return lines.join('\n');
}
function buildPrecheckGuideBlock(guide, slot = '') {
  if (!guide) return '';
  const ct = guide.closeType || 'auto';
  const rationale = String(guide.rationale || '').trim();
  if (ct === 'auto' && !rationale) return '';
  const clauseMap = {
    '1': '조사대상에 해당하지 않는 경우 (적용 조항은 규정 보관함·사건 자료 기준으로 기재)',
    '2': '신고기간 도과 (적용 조항은 규정 보관함·사건 자료 기준으로 기재)',
    '3': '익명·허위 신고 등 (적용 조항은 규정 보관함·사건 자료 기준으로 기재)',
    '4': '타 기관 절차 진행 또는 종결 (적용 조항은 규정 보관함·사건 자료 기준으로 기재)',
    '5': '구체성 결여 또는 보완 불응 (적용 조항은 규정 보관함·사건 자료 기준으로 기재)',
  };
  const lines = ['\n\n## 조사관 지정 사전조사 결론 방향 (최우선 반영)'];
  if (ct === 'dismiss') {
    lines.push('- 지정 종결 구분: 각하');
    const cl = guide.dismissClause === 'custom'
      ? String(guide.dismissCustom || '').trim()
      : (clauseMap[guide.dismissClause] || '');
    if (cl) lines.push(`- 지정 각하 사유: ${cl}`);
  } else if (ct === 'withdraw') {
    lines.push('- 지정 종결 구분: 신고취하에 따른 종결 (적용 조항은 규정 보관함·사건 자료에 있을 때만 기재)');
  }
  if (rationale) lines.push(`- 핵심 판단 요지: ${rationale}`);
  if (slot === 'result') lines.push('- 이번 단계(조사결과)에서는 위 결론 방향의 판단 근거가 되는 사실과 자료를 빠짐없이 정리한다.');
  else if (slot === 'judgment') lines.push('- 이번 단계(판단·검토 의견)에서는 위 지정 종결 구분과 사유 조항에 맞춰 판단 문단과 검토 의견을 작성한다.');
  lines.push(`- 필수 준수: ${INVESTIGATOR_SAFEGUARD}`);
  return lines.join('\n');
}
// 뒤 단계(확인된 사실·결론·조치사항)에 넘기는 확정 쟁점 목록 블록.
function issuePlanBlock(tableText, guidance = null) {
  const items = extractIssuesMeta(tableText);
  if (!items.length) return '';
  const byId = new Map((guidance?.items || []).map(p => [p.id, p]));
  let hasGuidance = false;
  const lines = items.map(x => {
    const g = byId.get(x.id);
    const base = x.mode === 'incidental' ? '부수 사항 · 별도 판단 안 함' : '본안 판단';
    if (!g || x.mode === 'incidental') return `- [${x.id}] ${x.title} (${base})`;
    const v = g.verdict && g.verdict !== 'auto' ? ` · 조사관 지정 결론: ${verdictLabel(g.verdict)}` : '';
    const note = String(g.note || '').trim() ? ` · 메모: ${String(g.note).trim()}` : '';
    if (v || note) hasGuidance = true;
    return `- [${x.id}] ${x.title} (${base}${v}${note})`;
  });
  const tail = [];
  if (guidance?.overallMeasure && guidance.overallMeasure !== 'auto') {
    hasGuidance = true;
    tail.push(`- 전체 조치 방향: ${measureLabel(guidance.overallMeasure)}`);
  }
  if (guidance?.recommendImprove) {
    hasGuidance = true;
    tail.push('- 제도개선 권고 병행');
  }
  if (hasGuidance) tail.push(`※ 결론 방향 반영 원칙: ${INVESTIGATOR_SAFEGUARD}`);
  return '\n\n## 확정 쟁점 목록 (이 id 와 제목대로만 다룬다 — 목록에 없는 새 쟁점을 만들지 않는다)\n' +
    lines.join('\n') + (tail.length ? '\n' + tail.join('\n') : '');
}
// 대조표의 세부사실이 피신고인의 행위에 대한 판단 줄인지 가른다(배경·동석자·사후 조치·피해 상담 줄은 제외).
function isActRow(fact) {
  const f = String(fact || '').normalize('NFC').trim();
  if (!f) return false;
  if (/동석자|목격자|현장\s*상황|당시\s*(?:현장|상황|분위기)|발생(?:한)?\s*(?:상황|경위|일시|장소|배경)|사건\s*(?:일시|장소|배경|경위)|사후\s*(?:조치|대응|경위)|이후\s*(?:조치|대응|상황|경위)|사과|반성|합의|전력/.test(f)) return false;
  if (/상담|진료|치료|병원|진단서|피해\s*(?:현황|정도|증상)|부상\s*(?:사실|여부|정도|유무)|심리|정신적|불안|(?:^|\s)(?:지위|소속|관계)(?:\s|$|여부)/.test(f)) {
    return /배제|제외|지시|프로그램|통보|고지|알렸|알리지|폭언|욕설|폭행|투척|강요|협박|차별|성희롱|괴롭힘|횡령|배임|금품|편파|조작|권한\s*남용/.test(f);
  }
  return true;
}
// 대조표 쟁점 하나를 세 결론 서식 중 하나로 분류한다:
// - incidental(부수형): 피해·상담·사후 경위·부수 표지 등 독립 징계 대상이 아닌 쟁점("별도로 판단하지 않음")
// - dismiss(기각형): 행위 줄이 1개 이상 있고, 확인된 행위도 ⚠ 보류 확인 행위도 0개이며, 행위 줄 전체가 불입증일 때만
// - review(본안형): 사실 인정과 위반 판단을 나누어 판단한다(확인된 행위가 있거나, 경고 보류 등으로 기각을 단정할 수 없을 때)
function classifyIssue(issue) {
  const text = String(issue || '').normalize('NFC');
  const head = text.split('\n')[0].replace(/^#+\s*/, '').trim();
  const name = issueTitle(text);
  const explicitIncidental = /(?:\(|\[|【|\s|^)부수(?:\s*쟁점|\s*사항|\s*주장)?(?:\)|\]|】|\s|:|$)/.test(head);
  if (explicitIncidental || (INCIDENTAL_HEAD.test(name) && !CORE_ACT_WORDS.test(name))) {
    return { kind: 'incidental', name, actRows: 0, confirmedActs: 0, warnedActs: 0 };
  }
  const rows = text.split('\n').filter(isRow).map(cellsOf);
  const actRows = rows.filter(c => isActRow(c[0]));
  // 프로그램이 붙인 "인정으로 볼 수 있는 말" 표시는 확인된 행위로 세지 않는다. 다만 사람이 봐야 하므로 기각형으로 단정하지도 않는다
  const maybeAdmit = v => /인정(?:하는|으로 볼 수 있는) 말이 있음/.test(v);
  const isConfirmed = v => /확인\s*\(/.test(v) && !/⚠/.test(v);
  const isWarnedConfirm = v => (/확인\s*\(/.test(v) && /⚠/.test(v)) || maybeAdmit(v);
  const isUnproven = v => /진술\s*충돌|한쪽\s*진술뿐|자료\s*없음/.test(v) && !maybeAdmit(v);
  const confirmedActs = actRows.filter(c => isConfirmed(c[c.length - 1] || '')).length;
  const warnedActs = actRows.filter(c => isWarnedConfirm(c[c.length - 1] || '')).length;
  const allUnproven = actRows.length > 0 && actRows.every(c => isUnproven(c[c.length - 1] || ''));
  const kind = confirmedActs === 0 && warnedActs === 0 && allUnproven ? 'dismiss' : 'review';
  return { kind, name, actRows: actRows.length, confirmedActs, warnedActs };
}
// 12B 소형 모델이 고정 문구를 빠뜨리거나 변형하지 않게 제목·부수형 종결·기각형 종결·징계 수위 줄을 코드에서 붙인다.
function formatConclusionIssue(issue, k, raw, guideItem = null) {
  const info = classifyIssue(issue);
  const L = CONCL_LETTERS[k] || String(k + 1);
  const heading = `${L}. ${info.name} 관련`;
  const gv = guideItem?.verdict || 'auto';
  let body = stripLeadingHeading(String(raw || '').normalize('NFC').trim());
  const lines = body.split('\n');
  if (lines.length) {
    const first = lines[0].trim();
    if (/^(?:[가-하]\.\s+.+|#{2,6}\s+.+)$/.test(first) && !/^\(\d\)/.test(first) && first.length <= 60 && !/[다요]\.\s*(\[[^\]]*\]\s*)*$/.test(first)) {
      lines.shift();
    }
  }
  body = lines.join('\n').trim();
  if (info.kind === 'incidental') {
    const tail = /별도로\s*판단하지\s*않/.test(body) ? '' : CONCL_INCIDENTAL_TAIL;
    return [heading, body, tail].filter(Boolean).join('\n\n');
  }
  if (info.kind === 'dismiss' && (gv === 'auto' || gv === 'reject')) {
    const tail = /인정하기\s*어렵다고\s*판단된다/.test(body)
      ? ''
      : `이러한 사정들을 종합하여 볼 때, 제출자료와 양측 진술만으로는 피신고인의 ${info.name} 관련 행위가 확인되었다고 인정하기 어렵다고 판단된다.`;
    return [heading, body, tail].filter(Boolean).join('\n\n');
  }
  // 본안형: 조사관이 불인정·보류로 지정했거나 긍정 위반 판단이 없으면 징계 수위·가중·감경 줄을 붙이지 않는다.
  const hasPositiveViolation = body.split(/[.!?。\n]+/).some(s =>
    /(?:해당한다|해당한다고\s*판단된다|위반에\s*해당|위반하였다)/.test(s)
    && !/(?:해당하지\s*(?:않|아니)|인정하기\s*어렵|보기\s*어렵|단정하기\s*어렵|단정할\s*수\s*없|위반하지\s*(?:않|아니))/.test(s)
  );
  const noViolation = gv === 'reject' || gv === 'hold' || (gv !== 'admit' && gv !== 'partial' && !hasPositiveViolation && /(?:해당하지\s*(?:않|아니)|인정하기\s*어렵|보기\s*어렵|해당\s*없음)/.test(body));
  if (!noViolation) {
    // 모델이 징계 수위 줄을 쓰되 구체적 수위 없이 '[확인 필요]'·'없음'만 적었으면 표준 빈칸 표시로 통일한다.
    body = body.replace(/^(\s*(?:※\s*)?징계\s*수위\s*[:：]\s*)(?:(?:\[?(?:확인\s*필요|적용\s*(?:규정|조항)\s*확인\s*필요|징계\s*수위\s*확인\s*필요|보강\s*확인\s*필요)\]?|확인되지\s*않음|없음|해당\s*없음|미상)\s*)$/gm, CONCL_LEVEL_LINE);
    const hasCriteria = /^\s*\(3\)\s*징계\s*기준/m.test(body);
    const hasLevel = /^\s*(?:※\s*)?징계\s*수위\s*[:：]/m.test(body);
    const hasAggr = /^\s*(?:※\s*)?가중\s*사유\s*[:：]/m.test(body);
    const hasMiti = /^\s*(?:※\s*)?감경\s*사유\s*[:：]/m.test(body);
    const extras = [];
    if (!hasCriteria) extras.push('(3) 징계 기준 및 징계 수위');
    if (!hasLevel) extras.push(CONCL_LEVEL_LINE);
    if (!hasAggr) extras.push(CONCL_AGGR_LINE);
    if (!hasMiti) extras.push(CONCL_MITI_LINE);
    if (extras.length) {
      const idx = body.search(/\n[^\n]*이상을\s*종합하면/);
      if (idx >= 0) body = body.slice(0, idx) + '\n' + extras.join('\n') + body.slice(idx);
      else body = (body ? body + '\n' : '') + extras.join('\n');
    }
  }
  return [heading, body].filter(Boolean).join('\n\n');
}
// ---------- 3단계 3-3 & 3-4: 요건 분해(IRAC) 고정 표 + 구조화 출력(JSON 스키마) + 코드 판정 계산 ----------
// 조사·감사 비위 유형별 고정 요건 표.
const IRAC_RULES = [
  {
    type: '언어폭력',
    basis: '인권침해(폭력 — 언어폭력)',
    re: /폭언|욕설|모욕|비속어|쌍시옷|소리쳤|그만둬라|그만두라|언어폭력/,
    elements: [
      { key: '신분·관계 요건', desc: '피신고인이 조사 대상 기관·단체의 임직원·관계자 등 조사 대상 신분이고 피해자와 업무·지휘·소속 관계가 있는지' },
      { key: '언어폭력 행위', desc: '상대방에게 욕설·폭언·모욕적 발언을 한 사실이 확인되는지(욕설·비하 발언 자체가 인정되면 정확한 단어가 불명확해도 충족; 단순 주의·지적만 있으면 미충족)' },
    ],
  },
  {
    type: '신체폭력',
    basis: '인권침해(폭력 — 신체폭력)',
    re: /폭행|구타|체벌|때리|때렸|물병|투척|던졌|던지|신체폭력/,
    elements: [
      { key: '신분·관계 요건', desc: '피신고인이 조사 대상 기관·단체의 임직원·관계자 등 조사 대상 신분인지' },
      { key: '유형력 행사(고의성)', desc: '피해자를 향해 고의로 신체 접촉·물건 투척 등 유형력을 행사한 사실이 객관적으로 확인되는지(진술 충돌·객관 자료 부재 시 미충족)' },
    ],
  },
  {
    type: '부당한 배제·불이익',
    basis: '인권침해(괴롭힘·부당한 배제)',
    re: /훈련\s*배제|업무\s*배제|배제|개인훈련|출전\s*배제|차별|따돌림|괴롭힘|갑질/,
    elements: [
      { key: '배제·불이익 행위', desc: '피해자를 업무·훈련·활동 등에서 제외하거나 불이익을 준 사실이 확인되는지' },
      { key: '정당한 사유 부재', desc: '진단서·사전 고지·별도 프로그램 제공 등 합리적 사유가 뒷받침되지 않는지(피신고인 본인 작성 일지만으로는 독립 입증 한계)' },
      { key: '권익 침해', desc: '해당 조치로 피해자의 권익·인격권이 침해되었는지' },
    ],
  },
  {
    type: '성폭력·성희롱',
    basis: '인권침해(성폭력·성희롱)',
    re: /성폭력|성희롱|성추행|강제추행|신체\s*접촉/,
    elements: [
      { key: '지위·관계 요건', desc: '조직 내 지휘·관리 또는 동료 관계가 인정되는지' },
      { key: '성적 언동·접촉', desc: '상대방의 의사에 반하는 성적 언동 또는 신체 접촉이 확인되는지' },
      { key: '성적 굴욕감·혐오감', desc: '일반인의 관점에서 성적 굴욕감·혐오감을 유발하는 정도인지' },
    ],
  },
  {
    type: '금품·회계 부정',
    basis: '직무비리(회계부정·금품수수)',
    re: /횡령|배임|회계|금품|뇌물|회비|보조금|예산|결산|정산|유용/,
    elements: [
      { key: '직무·관리 권한', desc: '피신고인이 기관·단체 자금·회계·계약 업무를 담당하였는지' },
      { key: '위법·부당 집행·수수', desc: '정당한 근거·절차 없이 자금을 유용·횡령하거나 금품을 수수한 사실이 객관 자료로 확인되는지' },
      { key: '기관·공익 손해', desc: '기관·단체 재산 또는 공정성에 실질적 손해를 끼쳤는지' },
    ],
  },
  {
    type: '선발·평가·판정 부정',
    basis: '공정성 침해(선발·평가·판정 부정)',
    re: /승부\s*조작|편파|판정|선발\s*비리|채용\s*비리|입시\s*비리|심사|심판|배정\s*조작/,
    elements: [
      { key: '권한·지위', desc: '피신고인이 선발·채용·평가·심사·판정·배정 권한을 가진 자인지' },
      { key: '부정·불공정 행위', desc: '규정·기준에 반해 고의로 결과를 왜곡하거나 부당한 유불리를 준 사실이 확인되는지' },
      { key: '고의성·독립 입증', desc: '단순 재량 범위가 아니라 부정한 의도가 객관 자료로 뒷받침되는지' },
    ],
  },
  {
    type: '권한남용·절차 위반',
    basis: '직무비리(조직·인사·징계 절차 위반)',
    re: /권한\s*남용|직권\s*남용|부당\s*징계|선임\s*절차|선거|이사회|총회|의결/,
    elements: [
      { key: '직무 권한', desc: '해당 인사·징계·의결 절차에 관여할 권한이 있었는지' },
      { key: '절차·규정 위반', desc: '상위 법령·정관·규정의 필수 절차나 기준을 위반한 사실이 확인되는지' },
      { key: '부당성·결과', desc: '그 위반이 단순 경미한 하자를 넘어 부당한 처분·권익 침해로 이어졌는지' },
    ],
  },
];
const IRAC_FALLBACK = {
  type: '규정 위반 행위',
  basis: '일반 비위·인권침해',
  elements: [
    { key: '행위 사실 확인', desc: '신고된 피신고인의 구체적 행위가 객관 자료 또는 본인 인정으로 확인되는지' },
    { key: '규정 위반 여부', desc: '확인된 행위가 근거 규정의 징계 대상 행위에 해당하는지' },
    { key: '정당한 사유 부재', desc: '피신고인의 행위를 정당화할 객관적 사유가 없는지' },
  ],
};
function iracElementsFor(issue) {
  const norm = String(issue || '').normalize('NFC');
  const head = norm.split('\n')[0] || '';
  // 제목에서 먼저 찾고, 제목이 짧아 못 찾으면 대조표 전체에서 찾는다(최대 2개 유형).
  let hits = IRAC_RULES.filter(r => r.re.test(head));
  if (!hits.length) hits = IRAC_RULES.filter(r => r.re.test(norm));
  if (!hits.length) return [IRAC_FALLBACK];
  return hits.slice(0, 2);
}
function iracPromptBlock(issue) {
  const rules = iracElementsFor(issue);
  return '## 비위 유형별 요건 분해(IRAC — 아래 요건마다 충족/미충족/판단 보류를 따로 판단한다)\n' +
    rules.map(r => `- [${r.type}] (${r.basis})\n` + r.elements.map((e, i) => `  ${i + 1}) ${e.key}: ${e.desc}`).join('\n')).join('\n');
}
// Ollama format(JSON Schema)용 결론 스키마. 판정 칸(status)은 닫힌 enum 으로 제한한다.
// Ollama Go 백엔드가 properties 키를 map[string]any 알파벳순으로 재정렬하므로,
// 기본값(legacy=false)은 s1_..s9_ / e1_..e4_ 접두사로 알파벳순 = IRAC 인과순서를 강제한다.
function conclusionJsonSchema({ legacy = false } = {}) {
  if (legacy) {
    return {
      type: 'object',
      properties: {
        facts_confirmed: { type: 'string' },
        facts_unconfirmed: { type: 'string' },
        elements: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              act: { type: 'string' },
              element: { type: 'string' },
              fact_and_cite: { type: 'string' },
              status: { type: 'string', enum: ['충족', '미충족', '판단 보류'] },
            },
            required: ['act', 'element', 'fact_and_cite', 'status'],
          },
        },
        rule_applied: { type: 'string' },
        rule_notes: { type: 'string' },
        discipline_basis: { type: 'string' },
        discipline_level: { type: 'string' },
        aggravating: { type: 'string' },
        mitigating: { type: 'string' },
      },
      required: ['facts_confirmed', 'facts_unconfirmed', 'elements', 'rule_applied', 'rule_notes', 'discipline_basis', 'discipline_level', 'aggravating', 'mitigating'],
    };
  }
  return {
    type: 'object',
    properties: {
      s1_facts_confirmed: { type: 'string' },
      s2_facts_unconfirmed: { type: 'string' },
      s3_elements: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            e1_act: { type: 'string' },
            e2_element: { type: 'string' },
            e3_fact_and_cite: { type: 'string' },
            e4_status: { type: 'string', enum: ['충족', '미충족', '판단 보류'] },
          },
          required: ['e1_act', 'e2_element', 'e3_fact_and_cite', 'e4_status'],
        },
      },
      s4_rule_applied: { type: 'string' },
      s5_rule_notes: { type: 'string' },
      s6_discipline_basis: { type: 'string' },
      s7_discipline_level: { type: 'string' },
      s8_aggravating: { type: 'string' },
      s9_mitigating: { type: 'string' },
    },
    required: ['s1_facts_confirmed', 's2_facts_unconfirmed', 's3_elements', 's4_rule_applied', 's5_rule_notes', 's6_discipline_basis', 's7_discipline_level', 's8_aggravating', 's9_mitigating'],
  };
}
// 번호 키(s1_..s9_, e1_..e4_)와 기존 무접두사 키(facts_confirmed..mitigating, act..status)를 모두 표준 구조로 정규화한다.
function normalizeStructuredConclusion(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const pick = (a, b) => (obj[a] !== undefined && obj[a] !== null ? obj[a] : (obj[b] !== undefined && obj[b] !== null ? obj[b] : ''));
  const rawEls = Array.isArray(obj.s3_elements) ? obj.s3_elements : (Array.isArray(obj.elements) ? obj.elements : []);
  const elements = rawEls.filter(el => el && typeof el === 'object').map(el => ({
    act: String(el.e1_act ?? el.act ?? '').trim(),
    element: String(el.e2_element ?? el.element ?? '').trim(),
    fact_and_cite: String(el.e3_fact_and_cite ?? el.fact_and_cite ?? '').trim(),
    status: String(el.e4_status ?? el.status ?? '').trim(),
  }));
  return {
    facts_confirmed: String(pick('s1_facts_confirmed', 'facts_confirmed')),
    facts_unconfirmed: String(pick('s2_facts_unconfirmed', 'facts_unconfirmed')),
    elements,
    rule_applied: String(pick('s4_rule_applied', 'rule_applied')),
    rule_notes: String(pick('s5_rule_notes', 'rule_notes')),
    discipline_basis: String(pick('s6_discipline_basis', 'discipline_basis')),
    discipline_level: String(pick('s7_discipline_level', 'discipline_level')),
    aggravating: String(pick('s8_aggravating', 'aggravating')),
    mitigating: String(pick('s9_mitigating', 'mitigating')),
  };
}
// 요건별 닫힌 enum('충족'|'미충족'|'판단 보류')을 보고 행위별·전체 최종 판정(인정/일부 인정/불인정/보류)을 코드가 결정적으로 계산한다.
function computeIssueVerdict(elements = []) {
  const list = Array.isArray(elements)
    ? elements
    : (Array.isArray(elements?.s3_elements) ? elements.s3_elements : (Array.isArray(elements?.elements) ? elements.elements : []));
  const groups = new Map();
  for (const el of list) {
    const act = String(el?.e1_act ?? el?.act ?? '').trim() || '해당 행위';
    const rawStatus = String(el?.e4_status ?? el?.status ?? '').trim();
    const status = ['충족', '미충족', '판단 보류'].includes(rawStatus) ? rawStatus : '판단 보류';
    if (!groups.has(act)) groups.set(act, []);
    groups.get(act).push({
      element: String(el?.e2_element ?? el?.element ?? '').trim(),
      fact_and_cite: String(el?.e3_fact_and_cite ?? el?.fact_and_cite ?? '').trim(),
      status,
    });
  }
  const byAct = [];
  for (const [act, items] of groups.entries()) {
    let verdict = '보류';
    if (items.length && items.every(x => x.status === '충족')) verdict = '인정';
    else if (items.some(x => x.status === '미충족')) verdict = '불인정';
    byAct.push({ act, verdict, items });
  }
  const admitted = byAct.filter(x => x.verdict === '인정').map(x => x.act);
  const rejected = byAct.filter(x => x.verdict === '불인정').map(x => x.act);
  const pending = byAct.filter(x => x.verdict === '보류').map(x => x.act);
  let overall = '보류';
  if (byAct.length) {
    if (admitted.length === byAct.length) overall = '인정';
    else if (rejected.length === byAct.length) overall = '불인정';
    else if (admitted.length > 0) overall = '일부 인정';
    else overall = '보류';
  }
  return { overall, byAct, admitted, rejected, pending };
}
function parseStructuredConclusion(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let s = raw.trim();
  if (s.startsWith('```')) s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {
    const obj = JSON.parse(s);
    const norm = normalizeStructuredConclusion(obj);
    if (!norm || !norm.elements.length) return null;
    return norm;
  } catch { return null; }
}
// 구조화 JSON + 코드 판정 계산 결과를 실제 조사결과보고서 문체로 조립한다.
function renderStructuredConclusion(issue, k, data, guideItem = null) {
  const norm = normalizeStructuredConclusion(data) || {
    facts_confirmed: '', facts_unconfirmed: '', elements: [],
    rule_applied: '', rule_notes: '', discipline_basis: '', discipline_level: '', aggravating: '', mitigating: '',
  };
  const info = classifyIssue(issue);
  const L = CONCL_LETTERS[k] || String(k + 1);
  const heading = `${L}. ${info.name} 관련`;
  const verdict = computeIssueVerdict(norm.elements);
  const lockedOverall = { admit: '인정', partial: '일부 인정', reject: '불인정', hold: '보류' }[guideItem?.verdict] || '';
  const effectiveOverall = lockedOverall || verdict.overall;
  const cleanStr = v => String(v || '').normalize('NFC').trim();
  const polishExactUncertainty = s => {
    if (!s) return s;
    let out = s.replace(/정확히\s*그\s*(단어|표현)/g, '정확한 $1');
    out = out.split(/(?<=[.!?。])(?:\s+|$)/).map(seg => {
      if (!/정확한\s*(?:표현|단어)/.test(seg) || /(?:확인되지|기억|확인하기\s*어렵)/.test(seg)) return seg;
      if (/확인할\s*수\s*있는\s*자료가\s*없(?:다|음)/.test(seg)) {
        return seg.replace(/확인할\s*수\s*있는\s*자료가\s*없(?:다|음)/, '확인할 수 있는 자료가 없어 확인되지 않는다');
      }
      if (/확인할\s*수\s*없(?:다|음)/.test(seg)) {
        return seg.replace(/확인할\s*수\s*없(?:다|음)/, '확인할 수 없어 확인되지 않는다');
      }
      if (/알\s*수\s*없(?:다|음)/.test(seg)) {
        return seg.replace(/알\s*수\s*없(?:다|음)/, '알 수 없어 확인되지 않는다');
      }
      if (/특정되지\s*않(?:는다|음)/.test(seg)) {
        return seg.replace(/특정되지\s*않(?:는다|음)/, '특정되지 않아 확인되지 않는다');
      }
      if (/불명확하(?:다|ㅁ)/.test(seg)) {
        return seg.replace(/불명확하(?:다|ㅁ)/, '불명확하여 확인되지 않는다');
      }
      if (/(부족하|없)다(\.?(?:\s*\[[^\]]+\])*)$/.test(seg)) {
        return seg.replace(/(부족하|없)다(\.?(?:\s*\[[^\]]+\])*)$/, (_, v, tail) => (v === '없' ? '없어' : '부족하여') + ' 확인되지 않는다' + tail);
      }
      return seg.replace(/(\.?(?:\s*\[[^\]]+\])*)$/, ' (확인되지 않는다)$1');
    }).join(' ').replace(/\s{2,}/g, ' ').trim();
    return out;
  };
  const fc = polishExactUncertainty(cleanStr(norm.facts_confirmed));
  const fu = polishExactUncertainty(cleanStr(norm.facts_unconfirmed));
  const lead = fc && !/^위\s*3\.\s*확인된\s*사실/.test(fc) ? `위 3. 확인된 사실에서 확인된 바와 같이, ${fc}` : fc;
  const tailUnconf = fu && !/^(?:없음|해당\s*없음|-)$/.test(fu) ? (/^다만/.test(fu) ? fu : `다만 ${fu}`) : '';
  // 사실 인정 문장은 모델 초안이나 조사관만 쓴다. 비어 있으면 코드가 지어 채우지 않고 빈칸 표시를 남긴다.
  const sec1 = '(1) 사실의 인정\n' + ([lead, tailUnconf].filter(Boolean).join(' ') || '[인정한 사실 확인 필요]');

  const ruleApplied = cleanStr(norm.rule_applied);
  const ruleNotes = cleanStr(norm.rule_notes);
  const actLines = verdict.byAct.map(a => {
    const details = a.items.map(x => `${x.element}(${x.status}${x.fact_and_cite ? ': ' + x.fact_and_cite : ''})`).join(', ');
    if (a.verdict === '인정') return `${a.act} 관련 요건 검토 결과[${details}], 피신고인의 행위는 ${a.act}에 해당한다.`;
    if (a.verdict === '불인정') return `${a.act} 관련 요건 검토 결과[${details}], 제출자료와 진술만으로는 ${a.act}에 해당한다고 단정하기 어렵다.`;
    return `${a.act} 관련 요건 검토 결과[${details}], 해당 여부는 추가 확인이 필요하다.`;
  });
  // 요건 요약의 대괄호는 근거 표시로 오인되지 않게 괄호로 풀어 쓴다.
  const safeActLines = actLines.map(l => l.replace(/결과\[/g, '결과(').replace(/\], /g, '), '));
  const sec2Parts = [];
  if (effectiveOverall === '인정' || effectiveOverall === '일부 인정') {
    if (ruleApplied && !/^(?:없음|해당\s*없음|-)$/.test(ruleApplied)) sec2Parts.push(ruleApplied);
  }
  sec2Parts.push(...safeActLines);
  if (ruleNotes && !/^(?:없음|해당\s*없음|-)$/.test(ruleNotes)) sec2Parts.push(ruleNotes);
  const sec2 = '(2) 위반 여부 판단 및 규정의 적용\n' + sec2Parts.join('\n');

  let sec3 = '(3) 징계 기준 및 징계 수위\n';
  if (effectiveOverall === '인정' || effectiveOverall === '일부 인정') {
    const basis = cleanStr(norm.discipline_basis);
    const levelRaw = cleanStr(norm.discipline_level);
    const vagueLevel = !levelRaw || /^(?:\[?(?:확인\s*필요|적용\s*(?:규정|조항)\s*확인\s*필요|징계\s*수위\s*확인\s*필요|보강\s*확인\s*필요)\]?|확인되지\s*않음|없음|해당\s*없음|미상)$/.test(levelRaw);
    const levelLine = vagueLevel ? CONCL_LEVEL_LINE : `※ 징계 수위: ${levelRaw}`;
    const aggr = cleanStr(norm.aggravating) || '확인되지 않음';
    const miti = cleanStr(norm.mitigating) || '확인되지 않음';
    sec3 += [basis || '[적용 조항 확인 필요]', levelLine, `※ 가중 사유: ${aggr}`, `※ 감경 사유: ${miti}`].join('\n');
  } else {
    sec3 += '해당 없음';
  }

  let summary = '';
  if (effectiveOverall === '인정') {
    const target = verdict.admitted.length ? verdict.admitted.join(' 및 ') : (info.name || '규정 위반');
    summary = `이상을 종합하면, 피신고인의 위 행위는 ${target}에 해당한다고 판단된다.`;
  } else if (effectiveOverall === '일부 인정') {
    if (verdict.admitted.length) {
      const neg = [...verdict.rejected, ...verdict.pending];
      summary = `이상을 종합하면, 피신고인의 행위 중 ${verdict.admitted.join(' 및 ')} 부분은 해당 규정 위반(${verdict.admitted.join('·')})에 해당한다고 판단된다.` +
        (neg.length ? ` 다만 ${neg.join(' 및 ')} 부분은 제출자료와 진술만으로는 위반에 해당한다고 단정하기 어렵다고 판단된다.` : '');
    } else {
      summary = `이상을 종합하면, 피신고인의 ${info.name} 관련 행위 중 일부는 해당 규정 위반에 해당한다고 판단되며, 나머지 부분은 제출자료와 진술만으로는 위반에 해당한다고 단정하기 어렵다고 판단된다.`;
    }
  } else if (effectiveOverall === '불인정') {
    summary = '이상을 종합하면, 피신고인의 위 행위는 규정 위반에 해당하지 않는다고 판단된다.';
  } else {
    summary = '이상을 종합하면, 피신고인의 위 행위는 추가 확인 후 판단함이 상당하다.';
  }

  return [heading, sec1, sec2, sec3, summary].filter(Boolean).join('\n\n');
}

// ---------- 표적 수선 고리(자동 검사에 걸린 단계만 최대 1회 짧게 다시 쓰기) ----------
function stepProblems(st, text, sources, opts = {}) {
  const slot = st?.slot || '';
  const slots = (st?.slots || []).map(([k]) => k);
  const hasMeasures = slot === 'measures' || slots.includes('measures');
  const checkCiteSlot = /^(basic|statements|facts|conclusion)$/.test(slot);
  if (!checkCiteSlot && !hasMeasures) return [];
  const norm = String(text || '').normalize('NFC');
  const probs = [];
  if (hasMeasures && /[○◯△]{2,}/.test(norm)) {
    probs.push('서식 빈칸 기호(○○·△△)가 그대로 남아 있다 → 사건의 실제 이름·인정된 비위 유형으로 채우거나 확인할 수 없으면 [비위 유형 확인 필요]·[확인 필요]로 바꾼다.');
  }
  if (!checkCiteSlot) return probs;
  const cc = citeCheck(norm, sources, opts);
  const unresolvedCites = [...new Set([...norm.matchAll(/\[([^\]\n]*?)\s*·\s*근거\s*확인\s*필요\]/g)].map(m => m[1].trim()).filter(Boolean))];
  const badCites = [...new Set([...cc.unknown, ...unresolvedCites])];
  if (badCites.length) probs.push(`첨부에 없는 근거 이름(${badCites.slice(0, 6).join(', ')}) → 반드시 아래 실제 첨부 파일 이름으로 바꾸고, 해당 자료가 없으면 [자료 없음]으로 쓴다.`);
  const badQuotes = [...new Set([...cc.quotes, ...[...norm.matchAll(/["“]([^"”\n]{2,80})["”]\[원문\s*확인\s*필요\]/g)].map(m => m[1])])];
  if (badQuotes.length) probs.push(`원문과 다른 따온 말(${badQuotes.slice(0, 4).map(q => '"' + q.slice(0, 35) + '"').join(', ')}) → 원문 글자 그대로 고치거나 간접 화법으로 풀고 [원문 확인 필요] 표시를 없앤다.`);
  if (slot === 'facts' && !/자료로\s*확인할\s*수\s*없는\s*것/.test(norm)) probs.push('"※ 자료로 확인할 수 없는 것:" 줄이 빠졌다 → 각 쟁점 끝에 자료의 한계를 한 줄로 넣는다.');
  if (slot === 'facts' && cc.bare >= 2) probs.push(`근거 [자료명]이 없는 문장이 ${cc.bare}개 있다 → 모든 사실 문장 끝에 실제 첨부 파일 이름 [자료명] 또는 [자료 없음]을 붙인다.`);
  return probs;
}
function stepRepairPrompt(st, text, sources, opts = {}) {
  const probs = stepProblems(st, text, sources, opts);
  if (!probs.length) return '';
  const names = buildSourceRegistry(sources).map(s => `[${s.role}] ${s.name}`).join(', ');
  return `아래 "${st.title}" 초안에서 자동 검사에 걸린 문제만 고쳐 전체를 다시 쓴다. 문제 없는 문장과 소제목·번호·고정 문구는 그대로 유지한다.
## 고칠 문제
${probs.map((p, i) => `${i + 1}. ${p}`).join('\n')}
## 실제 첨부 파일 이름 (근거 [자료명]은 이 이름만 쓴다)
${names || '(첨부 없음)'}
## 초안
${text}`;
}
function repairErrorScore(st, text, sources, opts = {}) {
  const norm = String(text || '').normalize('NFC');
  const slot = st?.slot || '';
  const slots = (st?.slots || []).map(([k]) => k);
  const hasMeasures = slot === 'measures' || slots.includes('measures');
  const blankMarks = hasMeasures ? (norm.match(/[○◯△]{2,}/g) || []).length * 3 : 0;
  if (!/^(basic|statements|facts|conclusion)$/.test(slot)) return blankMarks;
  const cc = citeCheck(norm, sources, opts);
  const unresolvedCites = (norm.match(/근거\s*확인\s*필요/g) || []).length;
  const unresolvedQuotes = (norm.match(/원문\s*확인\s*필요/g) || []).length;
  const missingLimit = slot === 'facts' && !/자료로\s*확인할\s*수\s*없는\s*것/.test(norm) ? 2 : 0;
  return blankMarks + (cc.unknown.length + unresolvedCites) * 3 + (cc.quotes.length + unresolvedQuotes) * 3 + missingLimit + (slot === 'facts' ? cc.bare : 0);
}
// 수선 결과가 실제로 오류를 줄였고 길이가 비정상적으로 줄지 않았을 때만 채택한다(소형 모델 회귀 방지).
function pickBetterRepair(st, before, after, sources, opts = {}) {
  const a = String(after || '').trim(), b = String(before || '').trim();
  const bs = repairErrorScore(st, b, sources, opts);
  if (!a || a.length < b.length * 0.5) return { text: b, adopted: false, beforeScore: bs, afterScore: Infinity };
  const as = repairErrorScore(st, a, sources, opts);
  return { text: as < bs ? a : b, adopted: as < bs, beforeScore: bs, afterScore: as };
}

// ---------- 문답조서 입력 선별(피신고인 문답에서 긴 규정 원문 제외 + 신고인 완료 조서 최우선 배치) ----------
// 피신고인 문답조서는 규정 원문을 묻지 않으므로 긴 정관·회칙 원문을 통째로 넣으면 신고인 대면조사 완료본의 핵심 진술이 묻힌다.
function selectQAMaterial(task, sources) {
  const reg = buildSourceRegistry(sources || []);
  if (!reg.length) return '(첨부 자료 없음 — 사용자 메시지를 자료로 사용)';
  const head = sourceRegistryBlock(reg);
  if (task?.id === 'qa_respondent') {
    const omittedRegs = [];
    const kept = [];
    for (const d of reg) {
      if (d.role === '규정') { omittedRegs.push(d.name); continue; }
      kept.push(d);
    }
    // 신고인 문답조서 완료본을 맨 앞에 두어 최초 신고서·진정서보다 구체화된 진술과 조사 대상 한정을 놓치지 않게 한다.
    kept.sort((a, b) => {
      const score = d => (d.role === '신고인' && /문답/.test(d.name) ? 0 : d.role === '신고인' ? 1 : d.role === '참고인' ? 2 : d.role === '기관 회신' ? 3 : 4);
      return score(a) - score(b);
    });
    const body = kept.map(d => {
      const tag = d.role === '신고인' && /문답/.test(d.name) ? ' (신고인 대면조사 완료본 — 최신·구체적 진술 및 조사 대상 확정 우선 반영)' : '';
      return `[자료: ${d.name}${tag}]\n${d.text}`;
    }).join('\n\n');
    const regNote = omittedRegs.length ? `\n\n[생략된 규정 자료: ${omittedRegs.join(', ')} — 규정 원문은 피신고인 문답에서 직접 묻지 않으므로 생략함]` : '';
    return head + body + regNote;
  }
  return head + reg.map(d => `[자료: ${d.name}${d.card ? ' (줄인 자료)' : ''}]\n${d.text}`).join('\n\n');
}

// ---------- 이유문 자동 점검 및 표적 1회 수선 ----------
const ORDER_KEY_TOKENS = ['관할 기관', '관련 단체', '중징계', '경징계', '징계', '기각', '각하', '수사 의뢰', '수사의뢰', '제도 개선', '제도개선', '시정 요구', '시정요구'];
function reasonProblems(stepTitle, text, sources) {
  const norm = String(text || '').normalize('NFC');
  const isRes = /피신고인용/.test(String(stepTitle || ''));
  const isRep = !isRes && /신고인용/.test(String(stepTitle || ''));
  const srcList = (sources || []).map(s => typeof s === 'string' ? s : (s?.text || '')).filter(Boolean);
  const probs = [];
  // 0) 결정 이유서 필수 항목 점검(Ⅰ. 피신고인 ~ Ⅴ. 결정일, 1. 신고취지 / 2. 확인된 사실 / 3. 결정 이유)
  const reqHeads = [
    [/^\s*Ⅰ\.\s*피신고인/m, 'Ⅰ. 피신고인'],
    [/^\s*Ⅱ\.\s*사건명/m, 'Ⅱ. 사건명'],
    [/^\s*Ⅲ\.\s*결정\s*\(\s*주문\s*\)/m, 'Ⅲ. 결정(주문)'],
    [/^\s*Ⅳ\.\s*신고취지\s*및\s*결정\s*이유/m, 'Ⅳ. 신고취지 및 결정 이유'],
    [/^\s*1\.\s*신고취지/m, '1. 신고취지'],
    [/^\s*2\.\s*확인된\s*사실/m, '2. 확인된 사실'],
    [/^\s*3\.\s*결정\s*이유/m, '3. 결정 이유'],
    [/^\s*Ⅴ\.\s*(?:[가-힣\s]*심의위원회\s*)?결정일/m, 'Ⅴ. 심의위원회 결정일'],
  ];
  const missHeads = reqHeads.filter(([re]) => !re.test(norm)).map(([, label]) => label);
  if (missHeads.length) probs.push(`결정 이유서 필수 항목(${missHeads.join(', ')})이 빠졌다 → 양식의 모든 제목을 빠짐없이 넣는다.`);
  // 1) 주문 핵심 전달 구조·처분 종류 보존 검사
  const refOrder = srcList.map(extractOrder).find(Boolean) || '';
  const gotOrder = extractOrder(norm) || '';
  if (!gotOrder) {
    probs.push('Ⅲ. 결정(주문)이 비어 있거나 형식이 맞지 않다 → 원문의 주문(또는 조치사항 요청 문장)을 빠짐없이 옮긴다.');
  } else if (refOrder) {
    const missing = ORDER_KEY_TOKENS.filter(tok => refOrder.includes(tok) && !gotOrder.includes(tok));
    if (missing.length) probs.push(`Ⅲ. 결정(주문)에서 원문의 핵심 표현(${missing.join(', ')})이 빠졌다 → 원문 주문·조치사항의 전달 구조와 처분 종류를 줄이거나 빠뜨리지 말고 그대로 유지한다.`);
    if (/귀하가\s*신고한\s*피신고인|피신고인[^\n]{0,40}피신고인/.test(gotOrder)) probs.push('Ⅲ. 결정(주문)에 같은 대상이 중복 기재되었다 → 앞의 "귀하가 신고한 피신고인 ○○○에 대하여" 같은 중복 머릿말을 지우고, 원문 주문·조치사항 문장만 간결하게 쓴다.');
  }
  // 2) 호칭 일관성 검사(신고인용은 끝까지 '귀하', 피신고인용은 피신고인 본인만 '귀하', 자기지칭 '귀하가 귀하에게' 금지)
  if (/귀하[가은는이]?\s*귀하|귀하[와과]\s*귀하/.test(norm)) {
    probs.push('문장에 "귀하가 귀하에게" 또는 "귀하와 귀하"처럼 신고인과 피신고인이 둘 다 "귀하"로 섞여 있다 → 수신자 본인만 "귀하"로 쓰고 상대방은 "신고인" 또는 "피신고인"으로 정확히 구분한다.');
  }
  if (isRep) {
    const body = norm.split(/^\s*(?:1\.\s*신고취지|신고취지)\s*$/m)[1] || norm;
    const slips = [...new Set(body.match(/(?<![피])신고인(?:은|이|에게|의|을|과|와)/g) || [])];
    if (slips.length) probs.push(`신고인용 이유문 본문에 "${slips.join(', ')}"이 남아 있다 → 신고인을 가리키는 말은 끝까지 "귀하"로 바꾼다.`);
  }
  if (isRes) {
    const body = norm.split(/^\s*(?:1\.\s*신고취지|신고취지)\s*$/m)[1] || norm;
    const slips = [...new Set(body.match(/피신고인(?:은|이|에게|의|을|과|와)/g) || [])];
    if (slips.length) probs.push(`피신고인용 이유문 본문에 "${slips.join(', ')}"이 남아 있다 → 피신고인 본인을 가리키는 말은 "귀하"로 바꾼다(단, 단체·위원회 등 제3자는 원래 이름 유지).`);
    if (/귀하를\s*피신고인으로\s*함께\s*기재/.test(body)) probs.push('피신고인용 이유문에서 단체·위원회를 "귀하"로 잘못 바꾸었다 → 원래 단체·위원회 이름으로 되돌린다.');
  }
  // 3) 인용 따옴표 원문 불일치 검사
  if (srcList.length) {
    const srcSq = srcList.map(squash);
    const badQ = [];
    for (const m of norm.matchAll(/["“]([^"”\n]{4,120})["”]/g)) {
      const q = m[1].trim();
      if (!srcSq.some(s => s.includes(squash(q)))) badQ.push(q);
    }
    if (badQ.length) probs.push(`원문과 다른 따옴표 인용(${[...new Set(badQ)].slice(0, 3).map(q => '"' + q.slice(0, 35) + '"').join(', ')}) → 원문 표현 그대로 고치거나 간접 화법으로 푼다.`);
  }
  return probs;
}
function reasonErrorScore(stepTitle, text, sources) {
  const norm = String(text || '').normalize('NFC');
  const isRes = /피신고인용/.test(String(stepTitle || ''));
  const isRep = !isRes && /신고인용/.test(String(stepTitle || ''));
  const srcList = (sources || []).map(s => typeof s === 'string' ? s : (s?.text || '')).filter(Boolean);
  let score = 0;
  for (const re of [/^\s*Ⅰ\.\s*피신고인/m, /^\s*Ⅱ\.\s*사건명/m, /^\s*Ⅲ\.\s*결정\s*\(\s*주문\s*\)/m, /^\s*Ⅳ\.\s*신고취지/m, /^\s*1\.\s*신고취지/m, /^\s*2\.\s*확인된\s*사실/m, /^\s*3\.\s*결정\s*이유/m, /^\s*Ⅴ\./m]) {
    if (!re.test(norm)) score += 2;
  }
  const refOrder = srcList.map(extractOrder).find(Boolean) || '';
  const gotOrder = extractOrder(norm) || '';
  if (!gotOrder) score += 6;
  else if (refOrder) {
    for (const tok of ORDER_KEY_TOKENS) if (refOrder.includes(tok) && !gotOrder.includes(tok)) score += 3;
    if (/귀하가\s*신고한\s*피신고인|피신고인[^\n]{0,40}피신고인/.test(gotOrder)) score += 3;
  }
  if (isRep) {
    const body = norm.split(/^\s*(?:1\.\s*신고취지|신고취지)\s*$/m)[1] || norm;
    score += (body.match(/(?<![피])신고인(?:은|이|에게|의|을|과|와)/g) || []).length * 2;
  }
  if (isRes) {
    const body = norm.split(/^\s*(?:1\.\s*신고취지|신고취지)\s*$/m)[1] || norm;
    score += (body.match(/피신고인(?:은|이|에게|의|을|과|와)/g) || []).length * 2;
    if (/귀하를\s*피신고인으로\s*함께\s*기재/.test(body)) score += 4;
  }
  score += (norm.match(/귀하[가은는이]?\s*귀하|귀하[와과]\s*귀하/g) || []).length * 10;
  if (srcList.length) {
    const srcSq = srcList.map(squash);
    for (const m of norm.matchAll(/["“]([^"”\n]{4,120})["”]/g)) {
      if (!srcSq.some(s => s.includes(squash(m[1].trim())))) score += 2;
    }
  }
  return score;
}
function reasonRepairPrompt(stepTitle, text, sources) {
  const probs = reasonProblems(stepTitle, text, sources);
  if (!probs.length) return '';
  const srcList = (sources || []).map(s => typeof s === 'string' ? s : (s?.text || '')).filter(Boolean);
  const refOrder = srcList.map(extractOrder).find(Boolean) || '';
  return `아래 "${stepTitle}" 초안에서 자동 검사에 걸린 문제만 고쳐 전체를 다시 쓴다. 문제 없는 문장과 결정 이유서 양식(Ⅰ~Ⅴ, 1. 신고취지 / 2. 확인된 사실 / 3. 결정 이유)은 그대로 유지한다.
## 고칠 문제
${probs.map((p, i) => `${i + 1}. ${p}`).join('\n')}${refOrder ? `\n## 원문 주문·조치사항 (전달 구조와 처분 종류를 그대로 유지)\n${refOrder}` : ''}
## 초안
${text}`;
}
function pickBetterReasonRepair(stepTitle, before, after, sources) {
  const a = String(after || '').trim(), b = String(before || '').trim();
  const bs = reasonErrorScore(stepTitle, b, sources);
  if (!a || a.length < b.length * 0.5) return { text: b, adopted: false, beforeScore: bs, afterScore: Infinity };
  const as = reasonErrorScore(stepTitle, a, sources);
  return { text: as < bs ? a : b, adopted: as < bs, beforeScore: bs, afterScore: as };
}

// ---------- W4: 자료별 처리 결과 안내 목록 생성 ----------
// 업무 결과 아래에 첨부마다 원문 그대로 / 발췌(남은 비율) / 카드 / 조문 발췌 / 이 단계에 안 넣음 / 중복 제외를 모두 밝힌다.
function buildSourceProcessReport(allSources = [], fit = {}, taskId = '', duplicates = []) {
  const fitDocs = fit?.docs || [];
  const byName = new Map(fitDocs.map(d => [String(d.name || '').normalize('NFC'), d]));
  const omitReg = taskId === 'qa_respondent';
  const items = [];
  for (const s of (allSources || [])) {
    const name = String(s?.name || '').normalize('NFC');
    const role = s?.role || '기타';
    const fullLen = String(s?.text || '').length;
    if (omitReg && role === '규정') {
      items.push({ name, role, mode: 'omitted', label: '이 단계에 안 넣음 (규정 자료)' });
      continue;
    }
    const d = byName.get(name);
    if (!d) {
      items.push({ name, role, mode: 'omitted', label: '이 단계에 안 넣음' });
      continue;
    }
    const baseLen = (d.full ? d.full.length : fullLen) || 1;
    const pct = Math.min(100, Math.max(1, Math.round((String(d.text || '').length / baseLen) * 100)));
    if (d.card) items.push({ name, role, mode: 'card', pct, label: `정밀 카드 (원문 대비 ${pct}%)` });
    else if (d.regTrimmed) items.push({ name, role, mode: 'reg', pct, label: `조문 발췌 (${pct}%)` });
    else if (d.exTrimmed) items.push({ name, role, mode: 'extract', pct, label: `핵심 발췌 (${pct}%)` });
    else items.push({ name, role, mode: 'full', pct: 100, label: '원문 그대로' });
  }
  for (const dup of (duplicates || [])) {
    items.push({ name: dup.name, role: '중복', mode: 'duplicate', label: `중복 제외 (${dup.duplicateOf}와 같은 내용)` });
  }
  const counts = { full: 0, extract: 0, card: 0, reg: 0, omitted: 0, duplicate: 0 };
  items.forEach(x => { if (counts[x.mode] !== undefined) counts[x.mode]++; });
  const summaryParts = [];
  if (counts.full) summaryParts.push(`원문 ${counts.full}`);
  if (counts.extract) summaryParts.push(`발췌 ${counts.extract}`);
  if (counts.card) summaryParts.push(`카드 ${counts.card}`);
  if (counts.reg) summaryParts.push(`조문발췌 ${counts.reg}`);
  if (counts.omitted) summaryParts.push(`미투입 ${counts.omitted}`);
  if (counts.duplicate) summaryParts.push(`중복제외 ${counts.duplicate}`);
  const head = `📋 첨부 자료 처리 내역 (총 ${items.length}건 · ${summaryParts.join(', ') || '없음'})`;
  const lines = items.map(x => `· [${x.role}] ${x.name} — ${x.label}`);
  return { items, counts, text: items.length ? [head, ...lines].join('\n') : '' };
}

// ---------- 기록 찾기: 질문(또는 결과물의 한 문장)과 가장 가까운 원문 대목 ----------
// 두 글자 조각(바이그램) BM25. 규정 검색(server/regs.py)과 같은 방식이라 조사·어미가 달라도 찾는다. 모델은 쓰지 않는다.
const _gramsOf = t => {
  const s = String(t || '').normalize('NFC').toLowerCase().replace(/[^0-9a-z가-힣]/g, ''), out = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
};
const _QLINE = /^\s*(?:문\s*(?:\d{1,3}\s*[.)])?|질문|조사관)\s*[:：.]?\s/, _ALINE = /^\s*(?:답변?|진술인)\s*[:：.]?\s/;
// 자료를 대목으로 나눈다: 짧게 끊긴 줄(PDF)은 160자까지 잇고, 줄바꿈 없이 긴 글은 문장으로 끊는다. 문·답은 섞지 않는다.
function sourcePassages(text) {
  const units = [];
  let cur = '';
  const flush = () => { if (cur.trim()) units.push(cur.trim()); cur = ''; };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    if (_QLINE.test(line + ' ') || _ALINE.test(line + ' ') || cur.length + line.length > 160) flush();
    if (line.length <= 400) { cur += (cur ? '\n' : '') + line; continue; }
    flush();
    for (const s of splitSentencesSafe(line)) {
      if (cur.length + s.length > 300) flush();
      cur += (cur ? ' ' : '') + s;
      while (cur.length > 600) { units.push(cur.slice(0, 600)); cur = cur.slice(600); }  // 마침표도 없는 긴 글
    }
    flush();
  }
  flush();
  return units;
}
// queries: [[글, 가중치], …]. prefer: 먼저 볼 자료 이름(문장에 [자료명]이 달린 경우).
// 반환: { hits: [{ name, role, text, score }] 점수순, docs: 자료 순서대로 maxChars 안에서 이어 붙인 것, count }
function findPassages(queries, sources, { maxChars = 12000, k = 60, prefer = [] } = {}) {
  const units = [], bySrc = (sources || []).map(s => {
    const from = units.length;
    sourcePassages(s.text).forEach(t => units.push({ s, t }));
    return [from, units.length];
  });
  const want = new Map();
  for (const [q, w] of queries) for (const g of new Set(_gramsOf(q))) want.set(g, Math.max(want.get(g) || 0, w));
  if (!units.length || !want.size) return { hits: [], docs: [], count: 0 };
  const df = new Map(), tfs = [], lens = [];
  for (const u of units) {
    const grams = _gramsOf(u.s.name.replace(/\.[^.]+$/, '') + ' ' + u.t), tf = new Map();
    for (const g of grams) if (want.has(g)) tf.set(g, (tf.get(g) || 0) + 1);
    tf.forEach((_, g) => df.set(g, (df.get(g) || 0) + 1));
    tfs.push(tf); lens.push(grams.length);
  }
  const avg = lens.reduce((a, b) => a + b, 0) / units.length || 1, liked = new Set(prefer.map(n => String(n).normalize('NFC')));
  const score = tfs.map((tf, i) => {
    let v = 0;
    tf.forEach((n, g) => { v += want.get(g) * Math.log(1 + (units.length - df.get(g) + .5) / (df.get(g) + .5)) * n * 2.2 / (n + 1.2 * (.25 + .75 * lens[i] / avg)); });
    return liked.has(String(units[i].s.name).normalize('NFC')) ? v * 1.5 : v;
  });
  const order = score.map((v, i) => [v, i]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, k);
  const srcOf = i => bySrc.findIndex(([a, b]) => i >= a && i < b);
  const picked = new Set();
  let used = 0;
  const hits = [];
  for (const [v, i] of order) {
    const [a, b] = bySrc[srcOf(i)];
    // 앞뒤 한 대목을 함께 넣고, 질문을 찾았으면 다음 질문이 나올 때까지의 답을, 답을 찾았으면 그 질문을 함께 넣는다
    let from = Math.max(a, i - 1), to = Math.min(b - 1, i + 1);
    if (_ALINE.test(units[i].t + ' ')) while (from > a && !_QLINE.test(units[from].t + ' ') && i - from < 4) from--;
    if (_QLINE.test(units[i].t + ' ')) while (to + 1 < b && !_QLINE.test(units[to + 1].t + ' ') && to - i < 4) to++;
    const add = [];
    for (let j = from; j <= to; j++) if (!picked.has(j)) add.push(j);
    const size = add.reduce((n, j) => n + units[j].t.length + 2, 0);
    if (used + size > maxChars) { if (!hits.length) { picked.add(i); hits.push({ name: units[i].s.name, role: units[i].s.role, text: units[i].t.slice(0, maxChars), score: v }); } break; }
    const seen = picked.has(i);  // 앞서 찾은 대목에 이미 들어 있으면 따로 세지 않는다
    add.forEach(j => picked.add(j)); used += size;
    if (!seen) hits.push({ name: units[i].s.name, role: units[i].s.role, text: units.slice(from, to + 1).map(u => u.t).join('\n'), score: v });
  }
  const docs = [];
  bySrc.forEach(([a, b], si) => {
    let text = '', last = -1;
    for (let j = a; j < b; j++) if (picked.has(j)) { text += (last < 0 ? '' : j === last + 1 ? '\n' : '\n…\n') + units[j].t; last = j; }
    if (text) docs.push({ name: sources[si].name, role: sources[si].role, text: text.slice(0, maxChars) });
  });
  return { hits, docs, count: hits.length };
}

// ---------- W6: 업무 후속 대화 메시지 빌더 ----------
// 이어서 묻는 질문에 자료를 넣는 순서(sources = 원문 전체가 있을 때):
//   full    원문 전체가 들어가면 그대로 넣는다(질문이 바뀌어도 앞부분이 같아 다시 읽지 않는다)
//   search  넘치면 질문마다 원문 전체에서 가까운 대목을 다시 찾아 마지막 질문에 붙인다. 자리가 남으면 처음에 쓴 줄인 자료도 함께 둔다
// 대화가 길어 찾은 대목을 넣을 자리가 없으면 오래된 질문·답부터 뺀다(마지막 업무 결과와 직전 문답은 남긴다).
// 그래도 자리가 없으면 결과물만 보내며(droppedDocs: true), 결과만으로도 넘치면 overLimit: true 를 돌려준다.
const PASS_MIN = 6000, PASS_MAX = 12000;
function buildFollowupMessages({ system = '', messages = [], savedDocs = [], sourceReportText = '', ctx = 32768, reserve = 4500, charsPerToken = 1.4, sources = [], newDocs = [], fence = x => x } = {}) {
  const estTok = chars => Math.ceil(chars / charsPerToken);
  const guide = seen =>
    '\n\n## 후속 대화 안내\n' +
    '- 아래는 이미 작성한 업무 결과에 대한 후속 질문이다. ' + ({
      full: '첨부 자료 원문을 함께 보낸다.',
      search: '자료가 많아 원문 전체 대신, 이번 질문과 가까운 원문 대목을 찾아 마지막 질문에 붙였다. 답은 그 대목을 먼저 근거로 삼는다.\n- 붙인 대목은 기록의 일부다. 거기에 없으면 "찾은 대목에서는 확인되지 않는다"고 쓰고, 기록 전체에 없다고 단정하지 않는다.',
    }[seen] || '첨부 원문 전체는 다시 보내지 않고, 결과물과 줄인 자료 요약만 참고한다.') + '\n' +
    '- 받은 자료 목록과 처리 방식은 아래 안내를 그대로 따른다. 읽지 않은 자료를 읽었다고 하거나 "잠시만 기다려 달라 / 즉시 다시 작성하겠다"고 약속만 하지 않는다.\n' +
    '- 문서 전체를 다시 작성해야 하는 요청이면, 화면의 [같은 자료로 다시 작성] 단추를 눌러 다시 작성하도록 안내한다.' +
    (sourceReportText ? '\n\n' + sourceReportText : '');
  // 이전 user 메시지에서 대용량 첨부 원문은 떼고, 첨부 파일 이름 목록만 짧게 남긴다.
  let turns = (messages || []).map(m => {
    if (m.role !== 'user' || !m.attachments?.length) return { role: m.role, content: String(m.content || ''), keep: Boolean(m.parts) };
    const names = m.attachments.map(a => a.name).join(', ');
    return { role: 'user', content: `[이전 첨부 자료 ${m.attachments.length}건: ${names}]\n\n${String(m.content || '')}` };
  });
  const block = (title, docs) => docs.length
    ? `\n\n## ${title}\n` + fence(docs.map(d => `[자료: ${d.name}${d.role ? ` (${d.role})` : ''}${d.card ? ' · 정밀 카드' : d.exTrimmed ? ' · 핵심 발췌' : ''}]\n${d.text}`).join('\n\n'))
    : '';
  const chars = list => list.reduce((n, m) => n + m.content.length, 0);
  const pack = (sys, list, extra = {}) => {
    const estTokens = estTok(sys.length + chars(list)) + reserve;
    return { messages: [{ role: 'system', content: sys }, ...list.map(({ role, content }) => ({ role, content }))], droppedDocs: false, overLimit: estTokens > ctx, estTokens, mode: '', passages: 0, files: [], droppedTurns: 0, ...extra };
  };
  const saved = block('업무에서 사용한 자료 (줄인 자료·발췌본)', savedDocs || []);
  const all = sources || [];
  if (all.length) {
    const full = pack(String(system || '') + guide('full') + block('첨부 자료 원문', all), turns, { mode: 'full' });
    if (!full.overLimit) return full;
    const sys = String(system || '') + guide('search');
    const room = () => Math.floor((ctx - reserve) * charsPerToken) - sys.length - chars(turns) - 300;
    const lastKeep = turns.reduce((n, m, i) => (m.keep ? i : n), -1);
    turns.forEach((m, i) => { m.keep = i === lastKeep || i >= turns.length - 3; });
    let droppedTurns = 0;
    while (room() < PASS_MIN) {
      const i = turns.findIndex(m => !m.keep);
      if (i < 0) break;
      turns.splice(i, 1); droppedTurns++;
    }
    const withSaved = saved && room() - saved.length >= PASS_MIN;
    const budget = Math.min(PASS_MAX, room() - (withSaved ? saved.length : 0));
    const last = turns[turns.length - 1];
    if (budget >= 1500 && last?.role === 'user') {
      const asks = (messages || []).filter(m => m.role === 'user').map(m => String(m.content || ''));
      const newer = (newDocs || []).filter(d => d.text), newSize = newer.reduce((n, d) => n + d.text.length, 0);
      const whole = newer.length && newSize <= budget * 0.7 ? newer : [];  // 방금 붙인 자료는 되도록 통째로
      const names = new Set(whole.map(d => d.name));
      const found = findPassages([[asks.at(-1) || '', 1], [asks.at(-2) || '', 0.3]], all.filter(d => !names.has(d.name)), { maxChars: budget - (whole.length ? newSize : 0) });
      const docs = whole.concat(found.docs);
      if (docs.length) {
        const list = [...turns.slice(0, -1), { role: 'user', content: block('이번 질문과 가까운 원문 대목', docs).trim() + '\n\n## 질문\n' + last.content }];
        const out = pack(sys + (withSaved ? saved : ''), list, { mode: 'search', passages: found.count, files: docs.map(d => d.name), droppedTurns });
        if (!out.overLimit) return out;
      }
    }
  }
  const sysBase = String(system || '') + guide('');
  if (saved) {
    const out = pack(sysBase + saved, turns);
    if (!out.overLimit) return out;
  }
  const droppedDocs = Boolean(saved || all.length);
  return pack(sysBase + (droppedDocs ? '\n\n(기억 한도 때문에 이번 질문에는 자료 원문·발췌본을 뺐다. 이미 작성한 결과물 기준으로만 답한다.)' : ''), turns, { droppedDocs });
}

// ---------- 화면에서 고친 글 ----------
// 결과물은 화면 글(content)과 양식 칸별 글(parts) 두 벌이다. 한글 파일은 parts 로 만들므로 둘을 함께 바꾼다.
// texts: parts 순서대로(없으면 [content]) 고친 글
function applyEdit(m, texts) {
  if (!m.parts?.length) return { content: String(texts[0] ?? ''), parts: m.parts };
  let content = String(m.content || ''), from = 0;
  const parts = m.parts.map((p, i) => ({ ...p, text: String(texts[i] ?? p.text ?? '') }));
  const labelled = m.parts.every(p => content.includes(`■ ${p.title}\n`));
  for (const [i, p] of m.parts.entries()) {
    const at = p.text ? content.indexOf(p.text, from) : -1;
    if (at < 0) {  // 자리를 못 찾으면 칸별 글로 화면 글을 다시 짠다
      content = parts.map(x => (labelled ? `■ ${x.title}\n\n${x.text}` : x.text)).join('\n\n');
      break;
    }
    content = content.slice(0, at) + parts[i].text + content.slice(at + p.text.length);
    from = at + parts[i].text.length;
  }
  return { content, parts };
}
// 밑줄 친 곳(raw)이 든 줄을 찾는다. nth: 화면에서 같은 말 가운데 몇 번째인지(0부터). 반환: { part, line } 또는 null
function locateRaw(texts, raw, nth = 0) {
  let seen = 0, last = null;
  for (const [part, text] of texts.entries()) {
    for (const [line, s] of String(text || '').split('\n').entries()) {
      for (let at = s.indexOf(raw); at >= 0; at = s.indexOf(raw, at + raw.length)) {
        last = { part, line };
        if (seen++ === nth) return last;
      }
    }
  }
  return last;
}
// 대조표를 고친 뒤: 바뀐 줄만 프로그램 검사를 다시 하고, 그대로인 줄은 앞서 한 판정(검토 AI 포함)을 둔다
function recheckTable(text, before, oldRows, sources) {
  const same = new Set(String(before || '').split('\n').filter(isRow));
  const rows = [];
  const out = String(text || '').split('\n').map(line => {
    if (!isRow(line)) return line;
    const cells = cellsOf(line);
    const old = same.has(line) && (oldRows || []).find(r => r.fact === cells[0]);
    if (old) { rows.push(old); return line; }
    while (cells.length < 5) cells.push('');
    cells[4] = cells[4].replace(/\s*⚠.*$/, '');
    const problems = checkRow(cells, sources);
    rows.push({ fact: cells[0], problems, second: '' });
    if (problems.length) cells[4] += ' ⚠ ' + problems.join('; ');
    return '| ' + cells.join(' | ') + ' |';
  });
  return { text: out.join('\n'), rows };
}

// /api/skills/verify-regs 의 [WARN] 줄을 (규정명, 조·항·호/별표) 항목 단위로 분해해 check.missing 과 완전 일치하는 항목만 중복 제거한다.
function mergeSkillRegWarns(missingItems = [], warns = []) {
  const normReg = name => String(name || '').normalize('NFC').replace(/[「」『』《》〈〉"'`\[\]()（）\s·ㆍ]/g, '');
  const normCite = raw => String(raw || '').normalize('NFC').replace(/\s+/g, '')
    .replace(/^별표제?(\d+)(?:호)?$/, '별표$1')
    .replace(/^\[별표제?(\d+)(?:호)?\]$/, '별표$1');
  const scopedKeys = new Set();
  const unscopedKeys = new Set();
  for (const f of missingItems || []) {
    const rawStr = String(f?.raw || '').normalize('NFC').trim();
    const mRaw = rawStr.match(/^「([^」]+)」\s*(.+)$/);
    const regs = Array.isArray(f?.regs) && f.regs.length
      ? f.regs
      : (f?.reg ? [f.reg] : (mRaw ? [mRaw[1]] : []));
    const citePart = mRaw ? mRaw[2] : rawStr;
    const cites = new Set();
    if (f?.no) cites.add(normCite(f.no));
    if (citePart) cites.add(normCite(citePart));
    if (regs.length) {
      for (const r of regs) {
        const nr = normReg(r);
        if (!nr) continue;
        for (const ck of cites) if (ck) scopedKeys.add(`${nr}|${ck}`);
      }
    } else {
      for (const ck of cites) if (ck) unscopedKeys.add(ck);
    }
  }
  const out = [];
  const seen = new Set();
  for (const rawW of warns || []) {
    const w = String(rawW || '').normalize('NFC').trim();
    if (!w) continue;
    const kind = w.includes('별표') ? '등록 규정에 없는 별표'
      : (w.includes('삭제') ? '삭제된 조문'
        : (w.includes('항·호') ? '등록 규정에 없는 항·호' : '규정 조문 불일치'));
    const m = w.match(/^(?:「([^」]+)」\s*)?\[WARN\]\s*([^:：]+)[:：]\s*(.+)$/);
    if (!m) {
      if (!seen.has(w)) { seen.add(w); out.push({ gate: 'G4', kind, raw: w.slice(0, 240) }); }
      continue;
    }
    const regLabel = (m[1] || '').trim();
    const nr = normReg(regLabel);
    const label = m[2].trim();
    const items = m[3].split(/\s*[,，]\s*/).map(x => x.trim()).filter(Boolean);
    const remaining = [];
    for (const it of items) {
      const ck = normCite(it);
      if (!ck) continue;
      const isDup = (nr && scopedKeys.has(`${nr}|${ck}`)) || unscopedKeys.has(ck);
      if (!isDup) {
        const key = `${nr}|${ck}`;
        if (!seen.has(key)) { seen.add(key); remaining.push(it); }
      }
    }
    if (remaining.length) {
      const prefix = regLabel ? `「${regLabel}」 ` : '';
      out.push({ gate: 'G4', kind, raw: `${prefix}[WARN] ${label}: ${remaining.join(', ')}`.slice(0, 240) });
    }
  }
  return out;
}

// ---------- 피신고인 문답조서 보강(2026-12-21 실사용 검수 결함) ----------
// 실사용에서 나온 결함: 단체 피신고인에게 제3자 개인의 행위를 "본인이 했는지" 물음, 신고인 실명 노출,
// 다른 날짜의 일을 한 소주제에 섞음, 메모체 질문("~있는지."), 위반을 전제한 표현, [마무리 확인]·[마무리] 중복,
// 스캔 문답조서 OCR 에서 질문 글이 답 인용에 섞임. 모두 모델 출력 뒤 프로그램이 한 번 더 걸러 낸다(12B 가 지시를 놓쳐도 결과는 같게).

// 받침 유무(조사 고르기). 한글 음절이 아니면 받침 없음으로 본다.
const _hasJong = w => { const c = String(w || '').trim().slice(-1).charCodeAt(0); return c >= 0xAC00 && c <= 0xD7A3 && (c - 0xAC00) % 28 > 0; };
const _QA_LABEL_RE = /^(?:성\s*명|이\s*름|명\s*칭|기관명|단체명|법인명|상\s*호|소\s*속|직\s*위|직\s*책|직\s*급|연락처|전화(?:번호)?|휴대(?:전화|폰)|핸드폰|생년월일|주\s*소|구\s*분|개\s*인|법인\s*[·ㆍ,\/]?\s*단체|단\s*체|성별|나이|이메일|전자우편|비\s*고)$/;
// 이름 칸 값이 이렇게 끝나면 단체·법인으로 본다(개인 이름이 이렇게 끝나는 일은 없다)
const ORG_NAME_RE = /(?:협회|연맹|연합회|체육회|위원회|재단|법인|조합|공단|공사|회사|센터|학교|대학교?|구단|클럽|단체|협의회|사무국|사무처|본부|연구원|연구소|시청|군청|구청|도청|기관|㈜|\(주\)|주식회사|유한회사)$/;
const _NAME_LABEL_RE = /^(?:성\s*명|이\s*름|명\s*칭|기관명|단체명|법인명|상\s*호)$/;

// 신고서류(신고인 쪽 자료) 안에서 역할 칸(신고인/피신고인) 덩어리를 잘라 칸 이름→값 쌍으로 읽는다.
// 표("| 피신고인 | 성명 | 홍길동 | 소속 | … |")와 줄("피신고인 성명: 홍길동")을 모두 받는다.
function _partySegments(sources, which) {
  const out = [];
  const startRe = which === '피신고인' ? /피신고인|피진정인|피고소인/g : /(?<!피)(?:신고인|진정인|고소인)/g;
  const stopRe = which === '피신고인'
    ? /(?:^|\n|\|)\s*(?:(?<!피)신고인|(?<!피)진정인|신고\s*내용|신고\s*취지|사건\s*개요|피해\s*내용|신고\s*사항|내\s*용)\s*(?:\||\n|[:：])/
    : /(?:^|\n|\|)\s*(?:피신고인|피진정인|피고소인|신고\s*내용|신고\s*취지|사건\s*개요|피해\s*내용|신고\s*사항|내\s*용)\s*(?:\||\n|[:：])/;
  for (const s of sources || []) {
    const nm = String(s?.name || '').normalize('NFC');
    if (!/신고서|진정서|민원|고소장/.test(nm) && !(s?.role === '신고인' && /신고|진정/.test(nm))) continue;
    const tx = String(s?.text || '').normalize('NFC');
    for (const m of tx.matchAll(startRe)) {
      const rest = tx.slice(m.index + m[0].length, m.index + m[0].length + 500);
      const stop = rest.search(stopRe);
      const seg = stop >= 0 ? rest.slice(0, stop) : rest;
      // 본문 문장 속 "피신고인은 …"이 아니라 칸이어야 한다: 바로 뒤가 칸 구분자·이름표·줄바꿈
      if (!/^\s*(?:\||[:：]|\n|(?:성\s*명|이\s*름|명\s*칭|소\s*속|구\s*분|개\s*인|법인|단체))/.test(rest)) continue;
      const toks = seg.split(/[|\n:：]+/).map(t => t.replace(/[*_]+/g, '').trim()).filter(Boolean);
      const pairs = [];
      for (let i = 0; i < toks.length; i++) {
        if (_QA_LABEL_RE.test(toks[i])) {
          const v = toks[i + 1] && !_QA_LABEL_RE.test(toks[i + 1]) ? toks[i + 1] : '';
          pairs.push([toks[i].replace(/\s+/g, ''), v]);
          if (v) i++;
        } else if (i === 0) pairs.push(['', toks[i]]);
      }
      out.push(pairs);
      if (out.length >= 4) break;
    }
  }
  return out;
}

// 1) 피신고인 유형: 'organization'(협회·단체·법인 등) 또는 'individual'. 사용자가 요청에 적으면 그것을 따른다.
function respondentProfile(sources = [], userText = '') {
  const u = String(userText || '').normalize('NFC');
  if (/피신고인(?:은|이)?\s*(?:개인|사람)(?:이|입니다|임|$)/.test(u)) return { type: 'individual', name: '', why: '요청 글' };
  const said = u.match(/피신고인(?:은|이)?\s*(?:[^\s,.]{2,30}?)?\s*(?:단체|협회|법인|기관)(?=이|입니다|임|$)/);
  if (said) return { type: 'organization', name: said[0].replace(/^피신고인(?:은|이)?\s*/, '').trim(), why: '요청 글' };
  for (const pairs of _partySegments(sources, '피신고인')) {
    for (const [label, v] of pairs) {
      const val = String(v || '').replace(/\s+/g, ' ').trim();
      if (!val || /^(?:○+|-+|없음|해당\s*없음|\(?\s*\)?)$/.test(val)) continue;
      if (/^(?:법인[·ㆍ,\/]?단체|단체|기관명|단체명|법인명|상호)$/.test(label)) return { type: 'organization', name: val, why: `신고서 피신고인란 ${label}` };
      if ((!label || _NAME_LABEL_RE.test(label)) && ORG_NAME_RE.test(val.replace(/\s*\(.*\)$/, ''))) return { type: 'organization', name: val, why: '신고서 피신고인 이름 칸' };
    }
  }
  return { type: 'individual', name: '', why: '' };
}

// 2) 신고인 식별정보: 이름·소속·연락처·생년월일. 피신고인 문답조서에 나오면 안 된다.
function reporterIdentifiers(sources = []) {
  const names = new Set(), affiliations = new Set(), phones = new Set(), births = new Set();
  const okName = n => /^[가-힣]{2,4}$/.test(n) && !ROLE_WORD_RE.test(n) && !/^(?:피신고인|신고인|본인|없음|미상|익명)$/.test(n);
  try { for (const [n, role] of partyRoleNames(sources)) if (role === '신고인' && okName(n)) names.add(n); } catch (e) { /* 이름 추정 실패는 칸 읽기로 보완 */ }
  try { for (const n of _complaintPartyNames(sources).rep) if (okName(n)) names.add(n); } catch (e) { /* 위와 같음 */ }
  // 피신고인 칸의 이름·소속은 신고인 것으로 잘못 잡혀도 가리지 않는다(같은 팀이면 소속이 같다)
  const resAff = new Set(), resNames = new Set();
  for (const pairs of _partySegments(sources, '피신고인')) for (const [label, v] of pairs) {
    if (/^소속$/.test(label) && v) resAff.add(v.replace(/\s+/g, ''));
    if ((!label || _NAME_LABEL_RE.test(label)) && v) resNames.add(v.trim());
  }
  for (const n of resNames) names.delete(n);
  for (const pairs of _partySegments(sources, '신고인')) {
    for (const [label, v] of pairs) {
      const val = String(v || '').trim();
      if (!val || /^(?:○+|-+|없음|해당\s*없음)$/.test(val)) continue;
      if ((!label || _NAME_LABEL_RE.test(label)) && okName(val)) { if (!resNames.has(val)) names.add(val); }
      else if (/^소속$/.test(label) && val.length >= 2 && !resAff.has(val.replace(/\s+/g, '')) && ![...resAff].some(a => a && (a.includes(val.replace(/\s+/g, '')) || val.replace(/\s+/g, '').includes(a)))) affiliations.add(val);
      else if (/^(?:연락처|전화(?:번호)?|휴대(?:전화|폰)|핸드폰)$/.test(label) && /\d{3,4}\D?\d{4}/.test(val)) phones.add(val);
      else if (/^생년월일$/.test(label) && /\d/.test(val)) births.add(val);
    }
  }
  return { names: [...names], affiliations: [...affiliations], phones: [...phones], births: [...births] };
}

const _NAME_JOSA = '(?:에게서|에게|께서는|께서|한테|으로|이랑|랑|이는|이가|은|는|이|가|을|를|의|와|과|도|만|로|께|에)';
// "신고인"(받침 있음) 뒤에 맞는 조사로 바꾼다
const _JOSA_AFTER_JONG = { '가': '이', '는': '은', '를': '을', '와': '과', '로': '으로', '랑': '이랑', '이가': '이', '이는': '은' };
const _escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const _PHONE_RE = /(?<!\d)(?:0\d{1,2})[-.\s]?\d{3,4}[-.\s]?\d{4}(?!\d)/g;
const _RRN_RE = /(?<!\d)\d{6}\s?-\s?[1-4]\d{6}(?!\d)/g;

// 신고인 이름 → "신고인"(조사 맞춤), 소속·연락처·생년월일·주민등록번호 → "(… 생략)". 바꾼 횟수를 함께 돌려준다.
function maskReporterIdentity(text, ids = {}) {
  let out = String(text || ''), changes = 0;
  const names = [...(ids.names || [])].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const n of names) {
    const re = new RegExp(`(?<![가-힣])${_escRe(n)}(?:\\s*(?:${PERSON_TITLE}|님))?(${_NAME_JOSA})?(?![가-힣])`, 'g');
    out = out.replace(re, (whole, josa) => { changes++; return '신고인' + (josa ? (_JOSA_AFTER_JONG[josa] || josa) : ''); });
  }
  for (const a of [...(ids.affiliations || [])].sort((x, y) => y.length - x.length)) {
    const re = new RegExp(_escRe(a).replace(/\\?\s+/g, '\\s*'), 'g');
    out = out.replace(re, () => { changes++; return '(소속 생략)'; });
  }
  const digits = s => String(s).replace(/\D/g, '');
  const birthDigits = (ids.births || []).map(digits).filter(d => d.length >= 6);
  out = out.replace(_RRN_RE, () => { changes++; return '(주민등록번호 생략)'; });
  out = out.replace(_PHONE_RE, m => { changes++; return '(연락처 생략)'; });
  if (birthDigits.length) {
    out = out.replace(/(?<!\d)(?:19|20)?\d{2}\s*[.\-/년]\s*\d{1,2}\s*[.\-/월]\s*\d{1,2}\s*[.일]?/g, m => {
      const d = digits(m);
      if (d.length >= 6 && birthDigits.some(b => b === d || b.endsWith(d) || d.endsWith(b))) { changes++; return '(생년월일 생략)'; }
      return m;
    });
  }
  return { text: out, changes };
}

// 가린 뒤에도 남은 신고인 식별정보(확인할 곳으로 올린다)
function reporterLeaks(text, ids = {}) {
  const t = String(text || ''), leaks = [];
  for (const n of ids.names || []) {
    const bounded = new RegExp(`(?<![가-힣])${_escRe(n)}`).test(t);
    if (bounded || (n.length >= 3 && t.includes(n))) leaks.push({ kind: '신고인 이름', value: n });
  }
  for (const a of ids.affiliations || []) if (a && t.replace(/\s+/g, '').includes(a.replace(/\s+/g, ''))) leaks.push({ kind: '신고인 소속', value: a });
  if ((t.match(_PHONE_RE) || []).length) leaks.push({ kind: '연락처', value: t.match(_PHONE_RE)[0] });
  if ((t.match(_RRN_RE) || []).length) leaks.push({ kind: '주민등록번호', value: '(가림)' });
  return leaks;
}

// 6) 메모체 질문("~있는지.", "~경위가 무엇인지.")을 대면조사에서 바로 읽을 수 있는 의문문으로 바꾼다.
const SPOKEN_END_RE = /(?:나요|가요|까요|니까|습니까|입니까|세요|십시오|주세요|바랍니다|해요|인가요|던가요)$/;
function toSpokenQuestion(q) {
  const raw = String(q || '').trim();
  if (!raw) return raw;
  const quotes = [];
  let s = raw.replace(/["“][^"”\n]*["”]|['‘][^'’\n]*['’]/g, m => { quotes.push(m); return `\uE000${quotes.length - 1}\uE001`; });
  const restore = x => x.replace(/\uE000(\d+)\uE001/g, (_, i) => quotes[+i] || '');
  const endPunct = (s.match(/[.?？。!]+$/) || [''])[0];
  let body = s.slice(0, s.length - endPunct.length).trim();
  if (SPOKEN_END_RE.test(body)) return raw;
  body = body.replace(/\s*(?:여부\s*)?(?:확인|확인\s*필요)$/, '').trim();
  let out = '';
  if (/(?:이유|경위|과정|사유|내용|근거|방법|시점|상황|목적|배경|기준|절차)(?:가|이)\s*무엇인지(?:\s*여부)?$/.test(body)) {
    out = body.replace(/(이유|경위|과정|사유|내용|근거|방법|시점|상황|목적|배경|기준|절차)(?:가|이)\s*무엇인지(?:\s*여부)?$/, (_, w) => w + (_hasJong(w) ? '은' : '는') + ' 무엇인가요');
  } else if (/어떤지(?:\s*여부)?$/.test(body)) out = body.replace(/어떤지(?:\s*여부)?$/, '어떤가요');
  else if (/인지(?:\s*여부)?$/.test(body)) out = body.replace(/인지(?:\s*여부)?$/, '인가요');
  else if (/[가-힣]는지(?:\s*여부)?$/.test(body)) out = body.replace(/는지(?:\s*여부)?$/, '나요');
  else if (/[가-힣]한지(?:\s*여부)?$/.test(body)) out = body.replace(/한지(?:\s*여부)?$/, '한가요');
  else if (/[가-힣]던지(?:\s*여부)?$/.test(body)) out = body.replace(/던지(?:\s*여부)?$/, '던가요');
  else if (/\s여부$/.test(body)) out = body.replace(/\s*여부$/, ' 여부를 말씀해 주세요');
  else if (/(?:이유|경위|과정|사유|내용|근거|방법|시점|상황|목적|배경|기준|절차|사실|조치|역할|관계|입장|의견|계획)$/.test(body)) out = body + (_hasJong(body) ? '을' : '를') + ' 말씀해 주세요';
  if (!out) return raw;
  const end = /[?？]/.test(endPunct) ? '?' : endPunct ? '.' : (/주세요$/.test(out) ? '.' : '?');
  return restore(out) + end;
}

// 6) 위반·결론을 전제한 표현을 중립 표현으로 바꾼다(따옴표 안 원문 인용은 건드리지 않는다). 바꾸지 못한 것은 lintQA 가 알린다.
const QA_NEUTRAL_REWRITES = [
  [/강행(하|했|한|할|된|되|해|을)/g, '진행$1'],
  [/(상황|상태|시점|때|중)(?:임에도|이었음에도|였음에도|인데도|이었는데도|였는데도)(?:\s*불구하고)?/g, '$1에서'],
  [/(?:해당\s*)?(규정|기준|지침|요강|규칙)\s*위반(?:\s*(?:사실|행위|여부))?\s*(?:에\s*대(?:해서|해|하여)|과\s*관련하여|와\s*관련하여)/g, '해당 $1 적용에 대해'],
];
function neutralizeQuestion(q) {
  const quotes = [];
  let s = String(q || '').replace(/["“][^"”\n]*["”]|['‘][^'’\n]*['’]/g, m => { quotes.push(m); return `\uE000${quotes.length - 1}\uE001`; });
  const before = s;
  for (const [re, to] of QA_NEUTRAL_REWRITES) s = s.replace(re, to);
  s = s.replace(/\s{2,}/g, ' ').trim();
  return { text: s.replace(/\uE000(\d+)\uE001/g, (_, i) => quotes[+i] || ''), changed: s !== before };
}

// 6) 이어지는 소주제 이름이 겹치면([마무리 확인] 다음 [마무리]) 하나로 합친다. 짧은 이름을 남긴다.
function mergeDupSections(text) {
  const conv = body => {
    const secs = [];
    let cur = { head: null, lines: [] };
    for (const line of body.split('\n')) {
      const h = line.trim().match(/^\[(.+)\]$/);
      if (h) { secs.push(cur); cur = { head: h[1].trim(), lines: [] }; } else cur.lines.push(line);
    }
    secs.push(cur);
    const key = h => String(h || '').replace(/\s+/g, '').replace(/(?:확인|사항|및|관련|기타|부분|등)/g, '');
    const out = [];
    for (const s of secs) {
      const prev = out[out.length - 1];
      if (prev && prev.head && s.head && key(prev.head) && key(prev.head) === key(s.head)) {
        prev.head = prev.head.length <= s.head.length ? prev.head : s.head;
        prev.lines = prev.lines.filter(l => l.trim()).concat(s.lines);
        continue;
      }
      out.push(s);
    }
    return out.map(s => (s.head ? [`[${s.head}]`] : []).concat(s.lines).join('\n')).join('\n').replace(/\n{3,}/g, '\n\n');
  };
  const t = String(text || '');
  if (/```/.test(t)) return t.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, body) => '```text\n' + conv(body) + '```');
  return conv(t);
}

// 3) 한 소주제 안에 서로 다른 날짜가 섞였는지(다른 날 일을 같은 날 일처럼 묻는 것 방지). 알리기만 한다.
function mixedDateSections(text) {
  const warn = [];
  let sec = '', dates = new Set();
  const flush = () => { if (sec && dates.size >= 2) warn.push(`[${sec}] 서로 다른 날짜(${[...dates].join(', ')})가 한 소주제에 함께 나와요 — 다른 날 일이면 소주제를 나눠 주세요`); };
  const md = l => {
    const out = [];
    for (const m of l.matchAll(/(?:(\d{4})\s*[.년]\s*)?(\d{1,2})\s*(?:\.|월)\s*(\d{1,2})\s*(?:\.|일)/g)) {
      const mo = +m[2], d = +m[3];
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) out.push(`${mo}. ${d}.`);
    }
    return out;
  };
  for (const raw of String(text || '').replace(/```[^\n]*/g, '').split('\n')) {
    const l = raw.trim();
    const h = l.match(/^\[(.+)\]$/) || l.match(/^#{1,6}\s*(?:\[I\d+\]\s*)?(.+)$/);
    if (h) { flush(); sec = /쟁점|신고\s*요지/.test(h[1]) ? h[1].trim() : ''; dates = new Set(sec ? md(sec) : []); continue; }
    if (sec && /^문\s/.test(l)) md(l.replace(/["“][^"”\n]*["”]/g, ' ')).forEach(x => dates.add(x));
  }
  flush();
  return warn;
}

// 1) 단체 피신고인인데 출석자 본인의 행위를 묻는 질문을 찾는다(알리기만 한다).
function orgSubjectLint(text) {
  const warn = [];
  for (const raw of String(text || '').replace(/```[^\n]*/g, '').split('\n')) {
    const m = raw.trim().match(/^문\s+(?:\d{1,3}\.\s+)?(.+)$/);
    if (!m) continue;
    const q = m[1].replace(/["“][^"”\n]*["”]/g, ' 인용문 ');
    if (/(?:^|\s)(?:본인|진술인)(?:이|께서)\s*(?:직접\s*)?[^?？]{0,40}(?:했|하였|말했|말하였|지시|발언|진행)/.test(q) && !/직위|담당\s*업무|소속|출석|관계/.test(q)) warn.push(`"${m[1].slice(0, 40)}…" — 피신고인이 단체인데 출석자 본인의 행위로 물어요(단체·사무국 관점으로 바꿔 주세요)`);
  }
  return warn;
}

// 문답조서 최종 정리: 질문 어미·전제 표현·소주제 중복·신고인 신원. app.js 와 시험이 같은 함수를 쓴다.
function finishQA(text, { ids = null } = {}) {
  let spoken = 0, neutral = 0;
  const fixLine = line => {
    const m = line.match(/^(\s*문\s+(?:\d{1,3}\.\s+)?)(.+)$/);
    if (!m) return line;
    let q = m[2];
    const n = neutralizeQuestion(q); if (n.changed) { neutral++; q = n.text; }
    const sp = toSpokenQuestion(q); if (sp !== q) { spoken++; q = sp; }
    return m[1] + q;
  };
  let out = mergeDupSections(String(text || '').split('\n').map(fixLine).join('\n'));
  let masked = 0;
  if (ids) { const r = maskReporterIdentity(out, ids); out = r.text; masked = r.changes; }
  return { text: out, spoken, neutral, masked, leaks: ids ? reporterLeaks(out, ids) : [] };
}

if (typeof module !== 'undefined') module.exports = { SURNAMES, NOT_NAMES, knownPeople, tidyWords, missingClaims, addClaimTables, sourcePassages, findPassages, applyEdit, locateRaw, recheckTable, respondentProfile, reporterIdentifiers, maskReporterIdentity, reporterLeaks, toSpokenQuestion, neutralizeQuestion, mergeDupSections, mixedDateSections, orgSubjectLint, finishQA, quoteBlocks, partyRoleNames, extractFacts, verifyFacts, formatQA, assembleQA, toSkillQA, fixReasonLabels, extractOrder, checkOrder, similarity, checkRow, admittedClauses, unsupportedAdmissions, unsupportedSpeech, oppositeClaims, spokenToDouble, saysOpposite, singleQuotes, reviewTable, cutLater, admissionsOf, mitigationsOf, parseShowLine, parseShowLines, dedupShowItems, memoItems, questionsOf, fixExactQuotes, showQuestion, issueBlock, lintQA, splitCompoundQuestion, dedupQuestions, citeCheck, splitIssues, sourceRole, sourceRolesList, inferSourceRole, dedupSources, buildSourceRegistry, sourceRegistryBlock, citeRoleCompatible, reporterIdentity, findQuote, citeMatch, repairQuotes, repairCites, filterProcedure, renumberItems, buildRecordList, stripLeadingHeading, stripSentenceIds, admitBlock, thirdPartyCards, thirdPartyBlock, splitRegArticles, extractRegArticles, extractiveCondense, buildExtractQuery, buildSentenceIndex, formatIndexedDoc, resolveSentenceIds, selectStepDocs, buildStepMaterial, buildFrozenPrefix, stepFocusBlock, selectQAMaterial, fillRecordList, postStep, isActRow, classifyIssue, formatConclusionIssue, conclusionFixedTexts, extractIssueId, assignIssueIds, extractIssuesMeta, applyIssuePlan, INVESTIGATOR_SAFEGUARD, verdictLabel, measureLabel, buildIssueGuidanceBlock, buildMeasureGuidanceBlock, buildPrecheckGuideBlock, issuePlanBlock, iracElementsFor, iracPromptBlock, conclusionJsonSchema, normalizeStructuredConclusion, computeIssueVerdict, parseStructuredConclusion, renderStructuredConclusion, stepProblems, stepRepairPrompt, repairErrorScore, pickBetterRepair, reasonProblems, reasonErrorScore, reasonRepairPrompt, pickBetterReasonRepair, buildSourceProcessReport, buildFollowupMessages, mergeSkillRegWarns };
