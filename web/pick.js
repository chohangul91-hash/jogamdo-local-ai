/* 골라서 쓰기: 사건기록 분석(대조표)이 끝난 자리에서 보고서에 넣을 줄을 체크하고, 없는 내용은 대충 적으면 그 둘만으로 보고서를 마무리한다.
   무엇을 넣을지와 결론 방향은 사람이 정한다. 체크한 줄은 AI가 문장으로 옮기되, 줄과 어긋나 보이면 원문 인용으로 만든 틀 문장으로 바꾼다.
   앞쪽은 화면 없이 시험할 수 있는 함수(scripts/test_pick.mjs), 뒤쪽은 화면이다. 마무리는 초안 다듬기 화면(polish.js)이 이어받는다. */

const PICK_WHO = ['신고인', '피신고인', '자료'];
const PICK_NONE = /^(?:없음|해당\s*없음|자료\s*없음|확인\s*안\s*됨|[-–—])?[.\s]*$/;
// 대조표 한 칸 → [{ text, src, heard }]. 칸은 "따온 말"(자료 이름) 모양이고 여러 개일 수 있다
function pickCell(cell) {
  const t = String(cell || '').normalize('NFC').replace(/<br\s*\/?>/gi, ' ').replace(/[“”]/g, '"').trim();
  if (PICK_NONE.test(t)) return [];
  const heard = /전해\s*들음/.test(t), out = [];
  for (const m of t.matchAll(/"([^"]+)"\s*(?:[(\[]((?:[^()[\]]|\([^()]*\))+)[)\]])?/g)) out.push({ text: m[1].trim(), src: /전해\s*들음/.test(m[2] || '') ? '' : (m[2] || '').trim(), ...(heard ? { heard } : {}) });
  if (!heard) for (let i = out.length - 2; i >= 0; i--) out[i].src ||= out[i + 1].src;  // "가", "나"(자료)처럼 이름을 끝에 한 번만 적은 칸
  if (out.length) return out;
  const m = t.match(/^(.*?)\s*[(\[]([^()[\]]+)[)\]]\s*$/);
  return [m && m[1] ? { text: m[1].trim(), src: m[2].trim() } : { text: t, src: '' }];
}
// 대조표 → [{ id, title, rows: [{ fact, said: [[신고인], [피신고인], [자료]], verdict, warn, on }] }]
function pickIssues(table, sources = []) {
  const out = [];
  let now = null;
  for (const line of assignIssueIds(table).split('\n')) {
    if (/^\s*#{3,4}\s/.test(line)) { now = { id: extractIssueId(line) || 'I' + (out.length + 1), title: issueTitle(line), rows: [] }; out.push(now); continue; }
    if (!isRow(line)) continue;
    const c = cellsOf(line);
    if (!now || c.length < 5 || !c[0]) continue;
    const [verdict, ...warn] = c.slice(4).join(' | ').split('⚠').map(s => s.trim());
    const r = { fact: c[0].replace(/\*\*/g, ''), said: c.slice(1, 4).map(pickCell), verdict, warn: warn.join(' ') }, kind = pickSay(pickTag(r, sources));
    now.rows.push({ ...r, kind, on: /^확인\s*\(/.test(verdict) && !warn.length && kind !== '진술 충돌' });
  }
  return out.filter(x => x.rows.length);
}

/* ---------- 체크한 줄 ↔ 초안 한 줄 ----------
   초안 칸에는 "▸ 세부사실 │ 신고인 "말"(자료) │ … │ 판정" 한 줄로 들어간다. 사람이 지우거나 고쳐도 다시 읽힌다 */
const pickLine = r => ['▸ ' + r.fact, ...r.said.flatMap((c, i) => c.map(q => `${PICK_WHO[i]} "${q.text}"${q.src ? `(${q.src})` : ''}${q.heard ? '(전해 들음)' : ''}`)), r.verdict + (r.warn ? ' ⚠' : '')].join(' │ ');
function pickParse(line) {
  const [fact, ...rest] = String(line).replace(/^\s*▸\s*/, '').split(/\s*│\s*/), said = [[], [], []];
  let verdict = '';
  for (const p of rest) {
    const i = PICK_WHO.findIndex(w => p.startsWith(w + ' '));
    if (i < 0) verdict = p.trim();
    else said[i].push(...pickCell(p.slice(PICK_WHO[i].length)));
  }
  return { fact: fact.trim(), said, verdict: verdict.replace(/\s*⚠\s*$/, ''), warn: /⚠/.test(verdict) };
}
const pickCites = r => [...new Set(r.said.flat().flatMap(q => q.src.split(/\s*[,，;]\s*/)).filter(Boolean))];
const pickKey = n => String(n).normalize('NFC').replace(/\.[a-z]{2,5}$/i, '').replace(/^\d+[_.\s-]+/, '').replace(/[\s_()[\]·-]/g, '');
// 대조표가 줄여 적은 자료 이름(신고인 문답조서)을 첨부 이름(2_신고인_문답조서_완료본.txt)으로. 후보가 하나일 때만 바꾼다. 그래야 한글 저장에서 각주가 된다
function pickFile(name, sources) {
  const k = pickKey(name), hit = f => sources.filter(s => f(pickKey(s.name)));
  if (k.length < 2) return name;
  for (const f of [x => x === k, x => x.startsWith(k), x => x.includes(k) && !x.includes('피' + k)]) { const got = hit(f); if (got.length) return got.length === 1 ? got[0].name : name; }
  return name;
}
// 관계인·자료 칸의 말이 참고인의 진술이면 누구의 말인지 붙인다. "자료"로만 넘기면 AI가 "제가 찍었습니다"를 피신고인이 찍은 것으로 쓴다(2026-12-22 실제 모델, 4번 중 4번)
const PICK_NOTED = /(?:[\d)%]|원|명|건|회|시|분|일|매|km)[.\s]*$/i;  // 확인서에 붙은 전표처럼 말이 아니라 적어 둔 항목
const PICK_TITLE = new RegExp(`(${PERSON_TITLE.replace(/\|씨$/, '')}|대표)\\s*$`);
function pickPeople(sources) {
  const names = partyRoleNames(sources), title = new Map();
  for (const s of sources) for (const m of String(s.text || '').normalize('NFC').matchAll(/(?:신고인|진정인|참고인|진술인|작성자|성\s*명)\s*[:：]\s*([가-힣]{2,4})\s*[(（]([^)）\n]*)[)）]/g)) {
    const t = (m[2].split(',')[0].match(PICK_TITLE) || [])[1];
    if (t) title.set(t, (title.get(t) || new Set()).add(m[1]));
  }
  const party = [...names].filter(([, role]) => /^피?신고인$/.test(role)), one = [...title].filter(([, who]) => who.size === 1).map(([t, who]) => [t, names.get([...who][0])]);
  return { party, title: one.filter(([, role]) => /^피?신고인$/.test(role)) };  // 같은 직함이 둘이면 누구인지 알 수 없어 뺀다
}
// 따온 말 속의 신고인·피신고인 이름과 직함을 역할로 바꾼다("박피신 팀장과" → "피신고인과"). AI에게 짝을 맞추게 하면 작은 모델이 엉뚱한 사람에게 붙인다
const PICK_JOSA = { 가: '이', 는: '은', 를: '을', 와: '과', 로: '으로', 께서: '이', 께서는: '은', 께: '에게' };
function pickRole(text, { party, title }) {
  const T = `(?:${PERSON_TITLE.replace(/\|씨$/, '')}|대표|씨)`, put = (t, re, role) => t.replace(re, (_, j = '') => role + (PICK_JOSA[j] || j));
  const J = '(께서는|께서|께|가|는|를|와|로(?=부터|\\s)|)?(?![가-힣]*(?:실|대우|협의회))';
  let t = String(text);
  party.forEach(([n, role]) => { t = put(t, new RegExp(`(?<![가-힣])${n}(?:\\s*[가-힣]{0,6}${T}님?)?${J}`, 'g'), role); });
  title.forEach(([w, role]) => { t = put(t, new RegExp(`(?<![가-힣]|(?<![가-힣])[${SURNAMES}][가-힣]{1,2}\\s|다른\\s*[가-힣]{1,3}\\s*)${w}님?${J}(?=[은이을과의도에으\\s.,]|$|[이은](?=\\s))`, 'g'), role); });
  return t;
}
function pickTag(r, sources = []) {
  const ref = r.said[2].map(q => {
    const s = sources.find(x => x.name === pickFile(q.src.split(/\s*[,，;]\s*/)[0], sources));
    const role = inferSourceRole(s || q.src, sources);
    if (PICK_NOTED.test(q.text)) return q;
    if (role !== '참고인') return /^(?:피?신고인|모름)$/.test(role) ? { ...q, loose: true } : q;  // 신고서에 옮겨 적힌 남의 말. 누가 한 말인지 알 수 없다
    const name = (String(s?.text || '').normalize('NFC').match(/(?:^|\n)\s*(?:진술인|작성자|확인자|참고인|목격자|성\s*명)\s*(?:성명)?\s*[:：]\s*([가-힣]{2,4})(?=[\s(（/,]|$)/) || [])[1];
    return { ...q, by: name ? `참고인 ${name}` : '참고인' };
  });
  const who = pickPeople(sources);
  const own = role => q => pickUttered(q, role, r, sources);
  return { ...r, said: [r.said[0].map(own('신고인')), r.said[1].map(own('피신고인')), ref.map(q => (q.by ? own('참고인')(q) : q))], party: who.party, view: t => pickRole(t, who) };
}
// 칸에 그때 오간 말만 적힌 것("머리는 장식이냐"). 그대로 옮기면 신고인이 그 말을 한 것처럼, 피신고인이 부인한 말이면 인정한 것처럼 읽힌다.
// 그 사람의 조서에서 그 말이 든 대목을 그대로 가져온다("과장님이 '머리는 장식이냐'라고 하셨고" · "'너 같은 건'이라는 말은 하지 않았습니다.")
function pickUttered(q, role, r, sources) {
  const want = squash(q.text), span = /["“]([^"“”\n]{2,200})["”]|(?<![가-힣\w])['‘]([^'‘’\n]{2,200})['’]/g;
  if (want.length < 3 || /["“”‘’]/.test(q.text)) return q;
  const at = q.src && pickFile(q.src, sources), own = sources.filter(s => s.role === role || inferSourceRole(s, sources) === role);
  if (role !== '참고인') own.sort((a, b) => (b.name === at) - (a.name === at) || /조서|진술서/.test(b.name) - /조서|진술서/.test(a.name));
  for (const s of role === '참고인' ? own.filter(x => x.name === at) : own) for (const raw of String(s.text || '').normalize('NFC').split('\n')) {
    if (/^\s*문\s*[:：\s\d]/.test(raw)) continue;  // 조사관이 물은 말은 그 사람의 말이 아니다
    const line = raw.replace(/^\s*답\s*[:：]?\s*|^\s*\d{1,2}\.\s+(?=[가-힣])/, '');
    for (const m of line.matchAll(span)) {
      if (!squash(m[1] || m[2]).includes(want)) continue;
      const head = line.slice(0, m.index), from = Math.max(...[...head.matchAll(/(?<!\d)[.?!]\s+|(?<=[가-힣]),\s*/g)].map(x => x.index + x[0].length), 0);
      const rest = line.slice(m.index + m[0].length), cut = rest.search(/(?<!\d)[.?!]|,/), end = cut < 0 ? line.length : m.index + m[0].length + cut + (rest[cut] === ',' ? 0 : 1);
      return { ...q, text: line.slice(from, end).trim().replace(/^(?:하지만|그런데|그리고|그래서|그러나|이에|다만)\s+/, '').replace(/["“]([^"“”]*)["”]/g, "'$1'"), src: q.src || s.name };
    }
  }
  const all = [r.fact, ...sources.map(s => String(s.text || '').normalize('NFC'))].join('\n');
  return [...all.matchAll(span)].some(m => squash(m[1] || m[2]) === want) ? { ...q, uttered: true } : q;
}
const pickKind = v => ['본인 인정', '양측 일치', '독립 자료', '진술 충돌', '한쪽 진술', '자료 없음'].find(k => String(v).includes(k)) || '';
// 실제로 쓸 판정. 자료 칸에 참고인의 말뿐이면 "자료로 확인"이 아니다. 피신고인이 부인하면 서로 말이 다른 것이다
function pickSay(r) {
  const kind = pickKind(r.verdict);
  if (kind !== '독립 자료' || !r.said[2].length || !r.said[2].every(q => q.by)) return kind;
  return r.said[1].some(q => answerClauses(q.text).some(deniesAct)) ? '진술 충돌' : '참고인 진술';
}
const pickEun = w => w + ((w.charCodeAt(w.length - 1) - 0xAC00) % 28 ? '은' : '는');
const pickDoc = n => String(n).replace(/\.[a-z]{2,5}$/i, '').replace(/^\d+[_.\s-]+/, '').replace(/_+/g, ' ').trim();  // 글 속에 쓰는 자료 이름

// 따온 말 뒤의 "라고/이라고". 받침으로 끝나는 말(…5명)에는 "이라고"
const pickSaid = t => { const c = String(t).replace(/[^가-힣\d]+$/, '').slice(-1), n = c.charCodeAt(0) - 0xAC00; return `"${t}"${(n >= 0 && n < 11172 ? n % 28 > 0 : /[013678]/.test(c)) ? '이라고' : '라고'}`; };
// AI 없이 원문 인용만으로 만든 문장. AI가 옮긴 글이 줄과 어긋날 때 이것을 쓴다
function pickPlain(r) {
  const told = q => (q.uttered ? `${pickSaid(q.text).replace(/고$/, '는')} 말에 관하여` : pickSaid(q.text));
  const say = (who, list) => list.length ? `${pickEun(who)} ${[...list.slice(0, -1).map(q => (q.uttered ? told(q) : `"${q.text}"`)), told(list.at(-1))].join(', ')} ${list.some(q => q.heard) ? '전해 들었다고 ' : ''}진술하` : '';
  const [a, b, c] = r.said, out = [], one = say('신고인', a), two = say('피신고인', b);
  if (one && two) out.push(`${one}${pickSay(r) === '진술 충돌' && !c.some(q => q.by) ? '였으나' : '였고'}, ${two}였다.`);
  else if (one || two) out.push(`${one || two}였다.`);
  [...new Set(c.map(q => q.by).filter(Boolean))].forEach(who => out.push(`${say(who, c.filter(q => q.by === who))}였다.`));
  c.filter(q => !q.by).forEach(q => out.push(q.src ? `${pickDoc(q.src)}에는 ${pickSaid(q.text)} 기재되어 있다.` : `${pickSaid(q.text).replace(/고$/, '는')} 자료가 있다.`));
  if (!out.length || pickKind(r.verdict) === '자료 없음') out.push(`${r.fact}에 관한 자료는 확인되지 않는다.`);
  return out.join(' ');
}

const PICK_RULES = `너는 조사보고서의 "확인된 사실"을 쓴다. 대조표 한 줄을 받아 보고서 문장 한두 개로 옮긴다.

지킬 것
1. 그 줄에 있는 내용만 쓴다. 이유, 평가, 법 조항, 다른 사실을 보태지 않는다.
2. 누가 한 말인지 칸 이름 그대로 쓴다. 신고인의 말을 피신고인의 말로, 피신고인의 말을 신고인의 말로 바꾸지 않는다. 그 일을 한 사람도 빠뜨리지 않는다. "신고인은 문을 찼다고 진술하였다"가 아니라 "신고인은 피신고인이 문을 찼다고 진술하였다"이다. 참고인의 말은 자료가 아니라 진술이다. "참고인 ○○○은 ~라고 진술하였다"로 쓰고, 말 속의 "제가"는 그 말을 한 사람이다.
3. 세부사실이 "~여부"이면 했는지 안 했는지를 따온 말을 읽고 정한다. 따온 말이 "안 했다"이면 "하지 않은 사실"로 쓴다.
4. 판정에 맞는 끝말을 쓴다.
 - 확인(본인 인정): 피신고인은 ~한 사실을 인정하였다.
 - 확인(양측 일치): ~한 사실에 관하여 신고인과 피신고인의 진술이 일치한다.
 - 확인(독립 자료): 자료에 따르면 ~한 사실이 확인된다.
 - 참고인 진술: 참고인 ○○○은 ~라고 진술하였다. "확인된다"로 쓰지 않는다.
 - 진술 충돌: 말이 다른 두 사람을 "○○은 ~라고 진술한 반면, ○○은 ~라고 진술하였다"로 잇는다. "확인된다"로 쓰지 않는다.
 - 한쪽 진술뿐: ○○은 ~라고 진술하였다. 이를 뒷받침하는 자료는 확인되지 않는다.
 - 자료 없음: ~에 관한 자료는 확인되지 않는다.
5. 욕설이나 문제 된 말은 돌려 말하지 말고 따온 말 그대로 " " 안에 쓴다. 숫자와 날짜는 그대로 옮긴다.
6. 신고인이 전해 들은 말이면 "전해 들었다고 진술하였다"로 쓴다.
7. 자료 이름과 [ ] 표시는 쓰지 않는다. 프로그램이 붙인다. 결과 문장만 쓴다.

예
세부사실: 창고 문을 찼는지 여부
신고인: "정 과장이 창고 문을 발로 찼습니다"
피신고인: "문은 차지 않았습니다"
판정: 진술 충돌
결과: 신고인은 피신고인이 창고 문을 발로 찼다고 진술한 반면, 피신고인은 문을 차지 않았다고 진술하였다.

세부사실: 사전 통보 여부
신고인: "미리 들은 적이 없습니다"
피신고인: "따로 알리지는 않았습니다"
판정: 확인(본인 인정)
결과: 피신고인은 신고인에게 사전에 알리지 않은 사실을 인정하였다.

세부사실: 출입 시각
신고인: "9시 넘어서 왔습니다"
자료: "출입 09:12"
판정: 확인(독립 자료)
결과: 자료에 따르면 출입 시각은 09:12로 확인된다.

세부사실: 장부를 대신 적은 사실
피신고인: "시킨 적이 없습니다"
참고인 한가상: "피신고인이 시켜서 제가 적었습니다"
판정: 진술 충돌
결과: 피신고인은 장부를 대신 적으라고 시킨 적이 없다고 진술한 반면, 참고인 한가상은 피신고인이 시켜서 자신이 적었다고 진술하였다.`;
const pickGiven = (r, view = r.view || (t => t)) => {
  const who = new Map(), say = pickSay(r);
  r.said.forEach((c, i) => c.forEach(q => { const k = q.by || PICK_WHO[i]; who.set(k, [...(who.get(k) || []), `"${view(q.text)}"${q.heard ? ' (전해 들음)' : ''}${q.uttered ? ' (그때 오간 말)' : ''}`]); }));
  return [`세부사실: ${view(r.fact)}`, ...[...who].map(([k, list]) => `${k}: ${list.join(', ')}`), `판정: ${say === pickKind(r.verdict) ? r.verdict : say}`].join('\n');
};
const pickMessages = r => [{ role: 'system', content: PICK_RULES }, { role: 'user', content: pickGiven(r) + '\n결과:' }];

// 옮긴 글을 대조표 줄과 견준다. 하나라도 있으면 틀 문장으로 바꾼다
function pickProblems(r, text) {
  const given = pickGiven(r) + '\n' + pickGiven(r, t => t), kind = pickSay(r), told = r.said[2].filter(q => q.by), docs = r.said[2].length > told.length, open = ['진술 충돌', '한쪽 진술', '참고인 진술'].includes(kind), out = [], flat = s => String(s).replace(/[\s"'.,!?…]/g, '');
  if (!text) return ['결과가 비어 있음'];
  polishNumDiff(given, text).added.forEach(x => out.push(`줄에 없는 숫자: ${x}`));
  for (const m of text.replace(/[“”]/g, '"').matchAll(/"([^"]+)"/g)) if (!flat(given).includes(flat(m[1]))) out.push(`줄에 없는 인용: ${m[1]}`);
  const bare = r.said[2].reduce((t, q) => (q.by ? t.split(q.by).join('참고인') : t), text);  // "조참고의"의 "고의"
  POLISH_RISKY.forEach(w => { const m = bare.match(new RegExp(w)); if (m && !(POLISH_SAME[w] || new RegExp(w)).test(given)) out.push(`줄에 없는 말: ${m[0]}`); });
  const own = text.replace(/"[^"]*"/g, ' '), sure = text.split(/(?<=다\.)\s*/).some(s => !(docs && !/참고인/.test(s) && /자료에 따르면|기록에 따르면|기재되어/.test(s)) && /사실이\s*확인된다|(?:로|이|가)\s*확인된다|일치한다|인정하였다|인정된다/.test(s));
  if (/일치/.test(own) && !/사실|다고|라고|라는|다는|"/.test(text)) out.push('무엇이 일치하는지 없음');
  if (/(?<![가-힣])(?:오늘|내일|어제|저는|제가|저희)/.test(own)) out.push('말한 사람의 말투가 그대로 남음');
  if (open && sure) out.push('확인되지 않은 일을 확인된 것처럼 씀');
  if (open && !/진술|주장|답변/.test(text)) out.push('누가 한 말인지 없음');
  if (told.length && !docs && !/참고인/.test(text) && !/일치|인정하였다/.test(own)) out.push('참고인의 말인지 없음');
  // "경기 태도가 불량하다며": 누구를 두고 한 말인지 따온 말에 없는데 피신고인을 붙인 글
  if (r.said[0].some(q => /(?:다|라)(?:며|면서)[\s.,]*$/.test(q.text) && !/신고인/.test((r.view || String)(q.text))) && /피신고인이/.test(own)) out.push('누구를 두고 한 말인지 알 수 없음');
  if (told.length && !docs && /자료에 따르면|기록에 따르면/.test(own)) out.push('참고인의 말을 자료로 적음');
  // "제가 찍었습니다"라고 한 참고인의 일을 다른 사람이 한 일로 옮긴 글
  const third = (own.match(/참고인[^.]*?[은는]\s+([^.]*)/) || [])[1] || '';
  if (/신고인[이은]\s/.test(third) && told.length && told.every(q => SELF_SUBJ.test(q.text) && !/신고인/.test((r.view || String)(q.text)))) out.push('참고인이 한 일을 다른 사람이 한 일로 씀');
  // 양쪽이 말한 줄인데 말은 빼고 결론만 적으면, 다툼이 있어도 없는 것처럼 읽힌다
  if (r.said[0].length && r.said[1].length && (kind === '양측 일치' || kind === '진술 충돌') && !/일치|진술|주장|답변/.test(own)) out.push('양쪽 말을 빼고 결론만 씀');
  // "피신고인은 박피신 팀장과 식사하였다": 한 사람을 둘로 적은 글
  (r.party || []).forEach(([n, role]) => { if (new RegExp(`${role === '신고인' ? '(?<!피)' : ''}${role}[은이]\\s[^.]*${n}`).test(own)) out.push(`${role}과 ${n}을 다른 사람처럼 씀`); });
  if (/인정하였다/.test(text) && kind !== '본인 인정' && !/인정|맞습니다|맞다/.test(given.replace(/판정:.*/, ''))) out.push('인정했다는 말이 줄에 없음');
  // "신고인은 아들의 정강이를 찼다고 진술"은 신고인이 찬 것으로 읽힌다. 누가 했는지 없으면 원문을 그대로 옮긴다
  const act = (own.match(/(?<!피)신고인은\s+([^.]*?)다고\s*(?:전해\s*들었다고\s*)?(?:진술|주장)/) || [])[1];
  if (act && !/[가-힣](?:이|가|께서|은|는)\s|본인|자신|없|않|받|당하|들었|들은|맞았|모르/.test(act)) out.push('누가 한 일인지 없음');
  // 피신고인이 부인한 일을 "일치한다/인정하였다"로 쓰면 뜻이 정반대가 된다. 대조표 판정이 틀렸을 때도 여기서 막는다
  if (r.said[1].length && r.said[1].every(q => DENY_WORD.test(q.text) && !/맞|인정/.test(q.text)) && /일치한다|인정하였다|일치하|인정한/.test(own) && !DENY_WORD.test(own)) out.push('부인한 일을 인정한 것처럼 씀');
  if (/피신고인/.test(text) && !r.said[1].length && (/피신고인[은도]\s/.test(text) || !/피신고인/.test(given))) out.push('피신고인의 말이 줄에 없음');
  if (/(?<!피)신고인(?:은|이|과|의)/.test(text) && !r.said[0].length) out.push('신고인의 말이 줄에 없음');
  return out;
}
const pickAskSame = (r, text) => [{ role: 'system', content: '너는 보고서 문장이 대조표 한 줄과 뜻이 같은지 보는 검토자다.' },
  { role: 'user', content: `대조표 한 줄:\n${pickGiven(r)}\n\n보고서 문장:\n${text}\n\n보고서 문장에 따온 말과 뜻이 달라진 곳이 있는가? 다음 중 하나라도 있으면 달라진 것이다.\n- 했다와 안 했다, 맞다와 아니다가 바뀜\n- 말한 사람이나 한 사람이 바뀜\n- 따온 말에 없는 내용이 들어감\n말투를 다듬거나 일부만 옮긴 것은 달라진 것이 아니다.\n\nA. 달라진 곳이 있다\nB. 달라진 곳이 없다\n\nA 또는 B 한 글자로만 답한다.` }];
// 따온 말 밖의 높임 호칭은 뺀다(코치님이 → 코치가)
const pickManner = t => t.split(/("[^"]*")/).map((s, i) => i % 2 ? s : s.replace(/(코치|감독|팀장|과장|부장|차장|국장|실장|원장|관장|회장|이사|대표|위원장|주임|대리|교수)님(이|은|을|과)?(?![가-힣])/g, (_, w, j) => {
  const open = (w.charCodeAt(w.length - 1) - 0xAC00) % 28 === 0;
  return w + (j ? (open ? { 이: '가', 은: '는', 을: '를', 과: '와' }[j] : j) : '');
})).join('');
// "참고인 최업체은" → "는", "피신고인은 ~한 사실에 관하여 양측의 진술이 일치한다" → "피신고인이"
const pickJosa = (r, t) => [...new Set(r.said[2].map(q => q.by).filter(Boolean))].reduce((x, w) => x.replace(new RegExp(`${w}[은는](?=[\\s,])`, 'g'), pickEun(w)), t)
  .replace(/(^|\.\s+)(피?신고인)은(?=\s(?:(?!다\.|진술)[^])*사실에\s*관하여\s*신고인과\s*피신고인의\s*진술이\s*일치)/g, '$1$2이');
// 한 줄 옮기기. 검사나 뜻 확인에 걸리면 원문 인용 문장으로 바꾼다. 자료 이름은 코드가 붙인다
async function pickBlock(write, judge, line, sources = []) {
  const r = pickTag(pickParse(line), sources);
  // 문장에 나온 사람의 자료만 붙인다. 자료만 옮긴 문장에 문답조서까지 붙지 않게
  const tail = (t = '') => {
    const used = r.said.map((c, i) => t && ((i === 0 && !/(?<!피)신고인(?:[은도과]|의\s*(?:진술|말))/.test(t)) || (i === 1 && !/피신고인(?:[은도과]|의\s*(?:진술|말))/.test(t))) ? [] : i === 2 && t && !/참고인/.test(t) && c.some(q => !q.by) ? c.filter(q => !q.by) : c), cites = pickCites({ said: used }).concat(used.flat().length ? [] : pickCites(r));
    return cites.length ? ` [${[...new Set(cites.map(n => pickFile(n, sources)))].join(', ')}]` : '';
  };
  if (r.warn) return { text: pickPlain(r) + tail(), plain: true, why: ['판정에 ⚠가 있는 줄'], odds: null, tried: '' };  // 판정을 믿기 어려우니 원문만 옮긴다
  if (r.said[2].some(q => q.loose) && pickSay(r) === '독립 자료') return { text: pickPlain(r) + tail(), plain: true, why: ['누가 한 말인지 알 수 없는 자료'], odds: null, tried: '' };
  let text = pickJosa(r, tidyWords(pickManner(polishClean(await write(pickMessages(r))).replace(/\s*\[[^\]]*\]/g, '')), knownPeople(sources).map(p => p[0]))), why = pickProblems(r, text), odds = null;
  if (!why.length && judge) {
    try { odds = roomOdds(await judge(pickAskSame(r, text))); }
    catch (e) { if (e.name === 'AbortError') throw e; }
    if (odds !== null && odds >= .5) why = ['뜻이 달라 보임'];
  }
  const plain = why.length > 0;
  return { text: plain ? pickPlain(r) + tail() : text + tail(text), plain, why, odds, tried: text };
}

/* ---------- 신고취지에 넣은 대조표 줄 → "신고인은 ~라고 주장하였다"(블록 화면 block.js 에서 쓴다) ---------- */
const PICK_CLAIM = `너는 조사보고서의 "신고취지"를 쓴다. 신고인이 문제 삼은 일 하나를 받아 보고서 문장 하나로 옮긴다.

지킬 것
1. 신고인의 주장일 뿐 확인된 사실이 아니다. "신고인은 ~라고 주장하였다"로 쓴다.
2. "문제 삼은 일"이 문장에 드러나야 한다. 시킨 일이면 피신고인이 시켰다고 쓰고, 횟수·날짜·금액이면 그 숫자를 쓴다. 이유, 평가, 법 조항, 다른 사실은 보태지 않는다.
3. 누가 누구에게 한 일인지 빠뜨리지 않는다. "신고인은 문을 찼다고 주장하였다"가 아니라 "신고인은 피신고인이 문을 찼다고 주장하였다"이다. 신고인의 말 속의 "제가", "저를"은 신고인이므로 "자신"으로 쓴다.
4. 욕설이나 문제 된 말은 돌려 말하지 말고 " " 안에 그대로 쓴다. 숫자와 날짜는 그대로 옮긴다.
5. 자료 이름과 [ ] 표시는 쓰지 않는다. 결과 문장만 쓴다.

예
문제 삼은 일: 창고 문을 찼는지 여부
신고인: "피신고인이 창고 문을 발로 찼습니다"
결과: 신고인은 피신고인이 창고 문을 발로 찼다고 주장하였다.

문제 삼은 일: 사전 통보 여부
신고인: "저는 미리 들은 적이 없습니다"
결과: 신고인은 자신이 미리 들은 적이 없다고 주장하였다.

문제 삼은 일: 토요일 이삿짐 운반 지시
신고인: "금요일과 토요일에 부장님 댁 짐을 날랐고"
결과: 신고인은 피신고인의 지시로 토요일에 피신고인 집의 짐을 날랐다고 주장하였다.

문제 삼은 일: 벌금을 걷은 횟수
신고인: "세 번 걷었습니다"
결과: 신고인은 피신고인이 벌금을 세 번 걷었다고 주장하였다.`;
const pickGivenClaim = r => pickGiven(r).replace(/^세부사실/, '문제 삼은 일').replace(/\n판정:.*$/, '');
// "~ 지시"처럼 문제 삼은 일에만 있는 내용도 신고 내용이다. 대조표용 질문(pickAskSame)은 이것을 없는 내용으로 본다
const pickAskClaim = (r, text) => [{ role: 'system', content: '너는 보고서 문장이 신고 내용과 뜻이 같은지 보는 검토자다.' },
  { role: 'user', content: `신고인이 피신고인을 신고한 내용:\n${pickGivenClaim(r)}\n\n보고서 문장:\n${text}\n\n보고서 문장에 신고 내용과 뜻이 달라진 곳이 있는가? 다음 중 하나라도 있으면 달라진 것이다.\n- 그 일을 한 사람과 당한 사람이 바뀜\n- 했다와 안 했다가 바뀜\n- 문제 삼은 일에도 신고인의 말에도 없는 내용이 들어감\n문제 삼은 일을 한 사람을 피신고인으로 적은 것, 말투를 다듬은 것, 일부만 옮긴 것은 달라진 것이 아니다.${/지시|강요|부탁|요구/.test(r.fact) ? ' 문제 삼은 일의 "지시"는 피신고인이 신고인에게 시켰다는 뜻이고, 신고인의 말은 신고인이 시킨 대로 한 일이다.' : ''}\n\nA. 달라진 곳이 있다\nB. 달라진 곳이 없다\n\nA 또는 B 한 글자로만 답한다.` }];
// 신고취지에서 빠지면 안 되는 수: 문제 삼은 일에 날짜·금액이 있으면 그것, 없으면 신고인의 말에 나온 수("네 차례")
function pickLostNum(r, text) {
  const src = /\d/.test(r.fact) ? r.fact : r.said[0].map(q => q.text).join(' '), nums = polishNums(text);
  const count = [...src.matchAll(/(?<![가-힣])(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*(?:번|차례|명|건|개|장|사람)(?![가-힣]*째)/g)].filter(m => !text.replace(/\s/g, '').includes(m[0].replace(/\s/g, '')) && !nums.has(POLISH_COUNT[m[1]]) && !new RegExp(`(?<![가-힣])${m[1]}\\s*(?:번|차례|명|건|개|장|사람)`).test(text));
  return [...polishNumDiff(src, text).lost, ...count.map(m => m[0])];
}
const pickWith = (w, a = '과', b = '와') => { const n = w.replace(/["')\]\s]+$/, '').slice(-1).charCodeAt(0) - 0xAC00; return w + (n >= 0 && n < 11172 && n % 28 ? a : b); };
async function pickClaim(write, judge, line, sources = []) {
  const p = pickParse(line), r = pickTag({ ...p, said: [p.said[0], [], []], verdict: '한쪽 진술뿐', warn: '' }, sources), files = [...new Set(pickCites({ said: [p.said[0]] }).map(n => pickFile(n, sources)))], cite = files.length ? ` [${files.join(', ')}]` : '';
  if (!r.said[0].length) {
    return { text: `신고인은 ${pickWith(r.fact, '을', '를')} 주장하였다.`, plain: true, probs: [{ why: '기록에서 신고인의 말을 찾지 못했어요. 신고한 내용이 맞는지 봐 주세요' }], why: ['신고인의 말이 없음'], odds: null, tried: '' };
  }
  const ask = [{ role: 'system', content: PICK_CLAIM }, { role: 'user', content: pickGivenClaim(r) + '\n결과:' }];
  let text = tidyWords(pickManner(polishClean(await write(ask)).replace(/\s*\[[^\]]*\]/g, '')), knownPeople(sources).map(x => x[0])).split(/("[^"]*")/).map((t, i) => (i % 2 ? t : t.replace(/드렸다/g, '주었다'))).join('');
  // "피신고인이 자신의 자녀를": 자신이 신고인인지 피신고인인지 헷갈린다
  for (const m of pickGivenClaim(r).matchAll(/피신고인의?\s+([가-힣]{2})/g)) text = text.replace(new RegExp(`자신의 (?=${m[1]})`, 'g'), '피신고인의 ');
  const why = pickProblems(r, text).filter(w => (w !== '피신고인의 말이 줄에 없음' || /피신고인[은도]\s/.test(text)) && (w !== '누가 한 일인지 없음' || !/피신고인의\s*(?:지시|부탁|요구|요청)/.test(text)));  // 신고한 일을 한 사람은 피신고인이라 이름이 나와도 된다
  const said = r.said[0].map(q => q.text).join(' ');
  // "옷을 찾아다 드렸습니다"는 신고인이 한 일이고, "평정을 하시는 분이라"는 피신고인을 두고 한 말이다. 작은 모델이 자주 뒤집는다
  if ((/드렸|드리/.test(said) && /피신고인[이은]\s[^.]*(?:드[렸리]|주었)/.test(text) && !/시[켰키킨]|지시|하게\s|도록/.test(text)) || (/(?:시는|신)\s*분/.test(said) && /자신[이은]\s[^.,]*(?:분|사람)이/.test(text))) why.push('한 사람이 바뀜');
  else if (/지시|강요|부탁|요구/.test(r.fact) && /피신고인이\s/.test(text) && !/지시|시[켰키킨]|하게\s|도록|부탁|요구|요청|강요|라고\s*(?:말|했|하)/.test(text)) why.push('시킨 일인데 피신고인이 한 일로 씀');
  if (!/주장/.test(text) || /뒷받침|확인되지\s*않/.test(text)) why.push('신고인의 주장으로 쓰지 않음');
  // "팔에 맞았습니다"를 "때렸다"로 쓰는 것처럼 신고인의 말보다 세게 쓴 글
  for (const m of text.replace(/"[^"]*"/g, ' ').matchAll(/때[렸리]|폭행|구타|협박|강요|일부러|고의로|보복|괴롭/g)) if (!pickGivenClaim(r).includes(m[0].slice(0, m[0][0] === '때' ? 1 : 2))) why.push(`신고 내용에 없는 말: ${m[0]}`);
  pickLostNum(r, text).forEach(x => why.push(`빠진 수: ${x}`));
  let odds = null;
  if (!why.length && judge) {
    try { odds = roomOdds(await judge(pickAskClaim(r, text))); }
    catch (e) { if (e.name === 'AbortError') throw e; }
    if (odds !== null && odds >= .5) why.push('뜻이 달라 보임');
  }
  const plain = why.length > 0;
  return { text: (plain ? pickPlain(r).replace(/^신고인은 /, `신고인은 ${pickWith(r.fact)} 관련하여 `).replace(/말에 관하여 진술하였다\.$/, '말을 문제 삼았다.').replace(/진술하였다\.$/, '주장하였다.') : text) + cite, plain, why, odds, tried: text };
}

/* ---------- 고른 것 → 장별 초안 ---------- */
const PICK_DIR = {
  admit: ['인정', '이 부분 신고 내용은 사실로 인정된다.'], partial: ['일부 인정', '이 부분 신고 내용은 일부만 사실로 인정된다.'],
  reject: ['불인정', '이 부분 신고 내용은 사실로 인정하기 어렵다.'], hold: ['보류', '현재 자료만으로는 판단하기 어려워 이 부분에 대한 결론을 보류한다.'],
  aside: ['따로 판단 안 함', '이 부분은 별도로 판단하지 않는다.']
};
const pickHas = x => x.rows.some(r => r.on) || Boolean(x.memo?.trim());  // 확인된 사실에 들어갈 것이 있는 쟁점
const pickNote = t => String(t || '').split('\n').map(l => l.trim().replace(/^[▸=]\s*/, '')).filter(Boolean).join('\n');
// "=" 로 시작하는 줄은 AI를 거치지 않고 그대로 들어간다. 결론 방향은 사람이 고른 것이라 AI가 바꾸지 못하게 이렇게 넣는다
function pickDrafts(pk) {
  const use = pk.issues.filter(x => pickHas(x) || x.dir || x.why?.trim()), facts = [], ends = [];
  const head = (list, x) => `${'가나다라마바사아자차카타파하'[list.length] || '하'}. ${(x.title || '직접 적은 쟁점').replace(/[.,?!]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)} 관련`;
  use.forEach(x => {
    if (pickHas(x)) facts.push([head(facts, x), ...x.rows.filter(r => r.on).map(pickLine), pickNote(x.memo)].filter(Boolean).join('\n'));
    const why = pickNote(x.why), dir = PICK_DIR[x.dir];
    ends.push([head(ends, x), why, dir ? `= ${why && x.dir !== 'aside' ? '따라서 ' : ''}${dir[1]}` : '= [결론 확인 필요]'].filter(Boolean).join('\n'));
  });
  return { facts: facts.join('\n\n'), conclusion: ends.join('\n\n'), measures: pickNote(pk.measures) };
}
// 분석 글 어디에도 근거로 쓰이지 않은 자료. 모델은 "4_기관회신_가상연맹.txt"를 "기관회신"이라고만 적기도 하므로 이름의 일부여도 쓰인 것으로 본다
function pickUnused(texts, issues, sources) {
  const names = [...texts.flatMap(t => [...String(t).matchAll(/\[([^\]\n]{2,160})\]/g)].flatMap(m => m[1].split(/\s*[,，;]\s*/))), ...issues.flatMap(x => x.rows.flatMap(pickCites))];
  const used = [...new Set(names.map(pickKey))].filter(k => k.length > 1);
  return sources.filter(s => s.text && s.role !== '규정' && !used.some(k => pickKey(s.name).includes(k) || k.includes(pickKey(s.name)))).map(s => s.name);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PICK_DIR, pickDrafts, pickUnused, pickCell, pickIssues, pickLine, pickParse, pickCites, pickFile, pickPlain, pickMessages, pickProblems, pickBlock, pickClaim };
}

/* ---------- 화면 ---------- */
let pick = null;  // 열려 있는 고르기 { c, pk }
// 멈춘 자리의 대조표로 목록을 만든다. 대조표가 그대로면 전에 고른 것을 쓰고, 다시 썼으면 적어 둔 글만 옮긴다
function pickMake(c, plan = []) {
  const at = c.progress?.issuePause?.stepIndex, table = c.progress?.steps?.[at]?.sp?.text, old = c.pick;
  if (!table || old?.table === table) return old || null;
  const base = exportPayload({ parts: c.progress.steps.slice(0, at).filter(Boolean).map(x => x.sp) }, { export: 'report' }).slots, issues = pickIssues(table, taskSources(c, { files: [] }));
  issues.forEach(x => {
    const p = plan.find(y => y.id === x.id), was = old?.issues.find(y => !y.own && y.title === x.title);
    x.dir = was?.dir || (p?.mode === 'incidental' ? 'aside' : PICK_DIR[p?.verdict] ? p.verdict : '');
    x.memo = was?.memo || ''; x.why = was?.why || p?.note || '';
    if (p?.title) x.title = p.title;
    if (p?.mode === 'drop') x.rows.forEach(r => { r.on = false; });
  });
  (old?.issues || []).filter(y => (y.own || !issues.some(x => x.title === y.title)) && (y.memo?.trim() || y.why?.trim())).forEach(y => issues.push({ ...y, id: 'M' + issues.length, own: true, rows: [] }));
  return { table, base, issues, lost: missingClaims(base.purpose || '', table), measures: old?.measures || '' };
}
async function pickOpen(c, plan) {
  if (controller) { alert('지금 작성 중인 답변이 끝난 뒤에 열어 주세요.'); return; }
  const pk = pickMake(c, plan);
  if (!pk?.issues.length) { alert('고를 대조표가 없어요. 조사결과보고서를 대조표까지 먼저 작성해 주세요.'); return; }
  c.pick = pk; save();
  const me = pick = { c, pk };
  $('pickIssues').innerHTML = '';
  pk.issues.forEach(x => pickIssueEl(me, x));
  $('pickMeasures').value = pk.measures;
  $('pickLost').innerHTML = ''; $('pickMiss').hidden = true;
  (pk.lost || []).forEach(t => {
    const row = document.createElement('div'), b = document.createElement('button');
    row.className = 'pk-lost'; polishAdd(row, '', `신고서의 ${claimLabel(t)}이(가) 위 목록에 없어요`);
    b.type = 'button'; b.textContent = '직접 적기';
    b.onclick = () => { b.disabled = true; pickAdd(me, String(t).replace(/\s*\[[^\]\n]*\]/g, '').slice(0, 40)); };
    row.appendChild(b); $('pickLost').appendChild(row); $('pickMiss').hidden = false;
  });
  pickSum(me);
  $('pickDlg').showModal();
  $('pickIssues').querySelectorAll('textarea').forEach(growArea);
  const ctx = project(c.projectId) ? await loadProjectCtx(false).catch(() => ({ files: [] })) : { files: [] };
  if (pick !== me) return;
  const idle = pickUnused(Object.values(pk.base), pk.issues, taskSources(c, ctx));
  if (idle.length) { polishAdd($('pickLost'), 'pk-idle', `한 번도 근거로 쓰이지 않은 자료: ${idle.join(', ')}`); $('pickMiss').hidden = false; }
}
function pickAdd(me, title = '') {
  const x = { id: 'M' + (me.pk.issues.length + 1), title, own: true, rows: [], dir: '', memo: '', why: '' };
  me.pk.issues.push(x); save(); pickSum(me);
  const el = pickIssueEl(me, x);
  (title ? el.querySelector('textarea') : el.querySelector('.pk-title')).focus();
}
function pickIssueEl(me, x) {
  const sources = taskSources(me.c, { files: [] });
  const el = document.createElement('section'), top = document.createElement('div'), name = document.createElement('input'), dir = document.createElement('select');
  const keep = () => { save(); pickSum(me); };
  el.className = 'pk-issue'; top.className = 'pk-top';
  name.type = 'text'; name.className = 'pk-title'; name.value = x.title; name.placeholder = '쟁점 이름'; name.setAttribute('aria-label', '쟁점 이름');
  name.oninput = () => { x.title = name.value; keep(); };
  dir.setAttribute('aria-label', `${x.title || '쟁점'} 결론 방향`);
  [['', '결론 방향 고르기'], ...Object.entries(PICK_DIR).map(([k, v]) => [k, v[0]])].forEach(([v, label]) => { const o = document.createElement('option'); o.value = v; o.textContent = label; dir.appendChild(o); });
  dir.value = x.dir || '';
  dir.onchange = () => { x.dir = dir.value; keep(); };
  top.append(name, dir); el.appendChild(top);
  x.rows.forEach(r => {
    const row = document.createElement('label'), box = document.createElement('input'), mid = document.createElement('span'), tag = document.createElement('span'), kind = r.kind || pickKind(r.verdict);
    row.className = 'pk-row'; mid.className = 'pk-mid';
    box.type = 'checkbox'; box.checked = Boolean(r.on);
    box.onchange = () => { r.on = box.checked; keep(); };
    polishAdd(mid, 'pk-fact', r.fact);
    pickTag(r, sources).said.forEach((list, i) => list.forEach(q => polishAdd(mid, 'pk-said', `${q.by || PICK_WHO[i]} "${q.text}"${q.heard ? ' (전해 들음)' : ''}${q.src ? ` · ${q.src}` : ''}`)));
    if (r.warn) polishAdd(mid, 'po-prob', `⚠ ${r.warn} (넣으면 원문 인용으로만 써요)`);
    tag.className = 'pk-tag' + (kind === '진술 충돌' || r.warn ? ' split' : /^확인/.test(r.verdict) && kind !== '참고인 진술' ? ' sure' : '');
    tag.textContent = { '본인 인정': '본인 인정', '양측 일치': '양측 일치', '독립 자료': '자료로 확인', '참고인 진술': '참고인 진술', '진술 충돌': '서로 말이 다름', '한쪽 진술': '한쪽 말뿐', '자료 없음': '자료 없음' }[kind] || r.verdict;
    row.append(box, mid, tag); el.appendChild(row);
  });
  [['memo', x.own ? '넣을 내용' : '목록에 없는 내용', '대충 적어도 돼요. 예: 회의실 녹음은 없다고 총무팀이 말해줌'], ['why', '결론 이유', '왜 그렇게 보는지 대충. 예: 본인도 인정. 근데 욕은 없었음']].forEach(([k, label, hint]) => {
    const f = document.createElement('label'), a = document.createElement('textarea');
    f.className = 'field'; f.textContent = label;
    a.rows = 1; a.value = x[k] || ''; a.placeholder = hint; a.spellcheck = false;
    a.oninput = () => { x[k] = a.value; growArea(a); keep(); };
    f.appendChild(a); el.appendChild(f);
  });
  $('pickIssues').appendChild(el);
  return el;
}
function pickSum(me) {
  const rows = me.pk.issues.flatMap(x => x.rows), off = rows.filter(r => !r.on), split = off.filter(r => (r.kind || pickKind(r.verdict)) === '진술 충돌').length;
  const notes = me.pk.issues.flatMap(x => [x.memo, x.why]).concat(me.pk.measures).filter(t => t?.trim()).length, open = me.pk.issues.filter(x => pickHas(x) && !x.dir).length;
  $('pickSum').textContent = [`넣음 ${rows.length - off.length}`, `직접 적음 ${notes}`, `안 넣음 ${off.length}${split ? ` (서로 말이 다른 것 ${split})` : ''}`, open ? `결론 방향을 안 고른 쟁점 ${open}` : ''].filter(Boolean).join(' · ');
}
// 고른 것을 초안 화면으로 넘기고 바로 다듬는다. 분석이 이미 문장으로 쓴 장은 그대로 옮긴다
async function pickDone() {
  const { c, pk } = pick, d = pickDrafts(pk);
  if (!d.facts && !d.conclusion) { alert('보고서에 넣을 내용을 하나 이상 체크하거나 적어 주세요.'); return; }
  await pickFinish(c, pk.base, d, $('pickDlg'), 'facts');
}
// 고른 초안(d: 장 → 글)을 초안 다듬기 화면으로 넘겨 마무리한다. d에 없는 장은 분석이 쓴 글(base)을 그대로 둔다. first: 처음 보여 줄 장
async function pickFinish(c, base, d, dlg, first) {
  const items = c.polish?.items || {}, mine = Object.keys(d).filter(k => items[k] && items[k].draft !== (items[k].from ?? '') && items[k].draft !== d[k]);
  if (mine.length && !confirm('초안 화면에서 직접 고친 초안이 있어요. 지금 고른 내용으로 바꿀까요?')) return;
  c.polish = { items };
  for (const [slot, text] of Object.entries(base)) {
    if (!text?.trim() || slot in d || items[slot]?.draft?.trim() || !POLISH_PARTS.some(p => p.slot === slot)) continue;
    items[slot] = { draft: text, done: text, from: text, out: polishBlocks(text).map(b => (b.head ? b : { ...b, res: b.text, base: true })) };
  }
  for (const [slot, text] of Object.entries(d)) items[slot] = { ...(items[slot] || { out: [] }), draft: text, from: text };
  if (!c.messages.some(m => m.polish)) c.messages.push({ role: 'assistant', task: 'report', polish: true, content: '', parts: [] });
  dlg.close();
  await polishEnter(c, true);
  if (polish?.c !== c) return;
  polishWrite(polish); save();
  Object.keys(d).filter(slot => !polishByCode(POLISH_PARTS.find(p => p.slot === slot))).forEach(slot => polishTake(polish, slot));  // 조사 경과는 AI 없이 옮긴다
  polish.rows.get(first).row.scrollIntoView?.({ block: 'start' });
}

if (typeof document !== 'undefined' && document.getElementById('pickDlg')) {
  $('pickGo').onclick = pickDone;
  $('pickClose').onclick = () => $('pickDlg').close();
  $('pickMore').onclick = () => pickAdd(pick);
  $('pickMeasures').oninput = () => { pick.pk.measures = $('pickMeasures').value; growArea($('pickMeasures')); save(); pickSum(pick); };
  $('pickDlg').addEventListener('close', () => { pick = null; });
}
