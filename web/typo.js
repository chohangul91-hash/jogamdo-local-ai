// 오탈자 검수: 다 쓴 보고서에서 틀리게 적힌 글자만 찾는다. 문장을 다시 쓰지 않고, 사람이 고른 것만 고친다.
// 뻔한 것(됀 → 된, 하엿다 → 하였다)은 코드가 바로 찾는다. 나머지는 AI에게 문단을 고쳐 옮겨 쓰게 하고 코드가 원래 글과 견준다.
// 틀린 곳만 적으라고 하면 빠르지만 e4b가 24개 중 13개만 찾았고, 옮겨 쓰게 하면 22개를 찾았다(2026-12-22)

const TYPO_ASK = `너는 조사보고서의 오탈자만 고치는 교정자다. 받은 글을 그대로 옮겨 쓰되 틀리게 적힌 글자만 고친다.
고칠 것: 잘못 친 글자, 맞춤법, 틀린 조사(은/는, 이/가, 을/를), 띄어쓰기, 같은 말이 두 번 적힌 곳.
고치지 않을 것: 말투, 표현, 낱말 순서, 숫자, 날짜, 사람 이름, 자료 이름. 줄 수도 그대로 둔다.
고친 글만 쓴다.`;
const TYPO_PIECE = 600;  // 한 번에 옮겨 쓰게 할 글자 수. 길면 작은 모델이 문장을 빠뜨린다

/* ---------- 코드가 바로 찾는 것 ---------- */
// [찾을 모양, 바꿀 말, 종류]. 모양은 틀렸다고 말할 수 있는 것만 둔다
const TYPO_RULES = [
  [/됬/g, '됐', '맞춤법'], [/됀/g, '된', '맞춤법'], [/몇일/g, '며칠', '맞춤법'], [/되요(?![가-힣])/g, '돼요', '맞춤법'],
  [/돼(?=지(?:\s*(?:않|못|도)|만)|고(?![가-힣])|며|는(?![가-힣]))/g, '되', '맞춤법'],
  [/(?<!빼|무|비)([앗엇엿왓웟햇])(?=(?:다|으며|으나|으면|으므로|고|지만|지|던|습니다|는데|는지|음)(?![가-힣])|다고|다는|다며|습니)/g, m => ({ 앗: '았', 엇: '었', 엿: '였', 왓: '왔', 웟: '웠', 햇: '했' }[m]), '맞춤법'],
  [/(?<=[가-힣]지\s)안(?=(?:았|으며|으나|으면|는다|는\s|고\s|습니|아\s|아서|기로))/g, '않', '맞춤법'],
  [/([할될알볼갈올줄쓸릴낼킬질])수(?=\s?(?:있|없|밖에))/g, m => m[0] + ' 수', '띄어쓰기'],
  [/을를|를을/g, (m, before) => (_hasJong(before) ? '을' : '를'), '조사'], [/은는(?=\s)|는은(?=\s)/g, (m, before) => (_hasJong(before) ? '은' : '는'), '조사'],
  [/(?<=[인자장원])의의(?=\s)/g, '의', '중복'], [/(?<=[가-힣])다다(?=고(?![가-힣])|고\s|\.|는\s|며\s)/g, '다', '중복'],
  [/(?<![.\d])\.\.(?!\.)/g, '.', '문장부호'], [/,,/g, ',', '문장부호']
];
const TYPO_TWICE = new Set(['하나', '조금', '차츰', '여러', '각각', '구석', '가지', '마디', '군데', '서로', '매우', '정말', '아주', '점점', '따로', '때때로', '오래', '거듭']);  // 겹쳐 써도 되는 말
function typoRules(text, names = []) {
  const out = [];
  for (const [re, to, kind] of TYPO_RULES) for (const m of text.matchAll(re)) out.push({ i: m.index, a: m[0], b: typeof to === 'function' ? to(m[0], text[m.index - 1] || '') : to, kind });
  for (const m of text.matchAll(/(?<![가-힣])([가-힣]{2,})[ \t]+(?=\1[가-힣]{0,3}(?![가-힣]))/g)) if (!TYPO_TWICE.has(m[1])) {
    const next = text.slice(m.index + m[0].length).match(/^[가-힣]+/)[0];
    out.push({ i: m.index, a: m[0] + next, b: next, kind: '중복' });
  }
  const known = new Set(names);
  if (names.length) for (const m of text.matchAll(new RegExp(`(?<![가-힣])((?:${[...names].sort((a, b) => b.length - a.length).join('|')})(?:\\s?(?:${PERSON_TITLE}))?)([은는이가을를과와])(?![가-힣])`, 'g')))
    if (!known.has(m[0]) && _hasJong(m[1]) !== '은이을과'.includes(m[2])) out.push({ i: m.index, a: m[0], b: m[1] + JOSA_PAIR[m[2]], kind: '조사' });
  // 역할 뒤에 적힌 이름이 아는 이름과 한 글자만 다르면 잘못 친 이름이다(마참거 → 마참고)
  for (const m of text.matchAll(/(?:신고인|참고인|피해자|목격자)\s+([가-힣]{2,4}?)(?=(?:은|는|이|가|을|를|의|과|와|도|에게|께서)?(?![가-힣]))/g)) {
    const w = m[1], near = known.has(w) ? [] : names.filter(n => n.length === w.length && [...n].filter((c, k) => c !== w[k]).length === 1 && typoGap(n, w) <= 2);
    if (near.length === 1) out.push({ i: m.index + m[0].length - w.length, a: w, b: near[0], kind: '이름' });
  }
  return typoWhole(text, typoMerge(out));
}
// 낱말 가운데만 잡은 것을 낱말 전체로 넓힌다(됀 → 확인됀다). 한 낱말에 둘이면 하나로 합친다
function typoWhole(text, list) {
  const out = [], word = /[가-힣A-Za-z\d]/;
  for (const f of list) {
    let from = f.i, to = f.i + f.a.length;
    while (from > 0 && word.test(text[from - 1])) from--;
    while (to < text.length && word.test(text[to])) to++;
    const last = out.at(-1);
    if (last && from < last.to) { last.fixes.push(f); last.to = Math.max(last.to, to); } else out.push({ from, to, fixes: [f] });
  }
  return out.map(g => { const a = text.slice(g.from, g.to); return { i: g.from, a, b: typoApply(a, g.fixes.map(f => ({ ...f, i: f.i - g.from }))), kind: g.fixes[0].kind }; });
}
// 글에 나온 사람 이름. 자료가 있으면 자료의 이름을, 없으면 보고서의 "신고인: ○○○" 줄과 두 번 넘게 나온 이름을 쓴다
function typoNames(text, sources = []) {
  const seen = new Map();
  for (const m of String(text).matchAll(/(?:신고인|참고인|피해자|목격자)\s*:?\s+([가-힣]{2,4}?)(?=(?:은|는|이|가|을|를|의|과|와|도|에게|께서)?(?![가-힣]))/g)) seen.set(m[1], (seen.get(m[1]) || 0) + 1);
  const many = [...seen].filter(([n, k]) => k > 1 && n.length === 3 && SURNAMES.includes(n[0]) && !NOT_NAMES.has(n)).map(([n]) => n);
  const all = [...new Set([...knownPeople(sources.length ? sources : [{ name: '보고서', text }]).map(p => p[0]), ...(sources.length ? [] : many)])];
  if (sources.length) return all;
  // 한 번 나온 이름이 여러 번 나온 이름과 한 글자만 다르면 잘못 친 것일 수 있어 아는 이름으로 치지 않는다
  const count = n => String(text).split(n).length - 1;
  return all.filter(n => !all.some(o => o !== n && o.length === n.length && [...o].filter((c, k) => c !== n[k]).length === 1 && typoGap(o, n) <= 2 && count(o) >= 3 * count(n)));
}

/* ---------- AI가 옮겨 쓴 글과 견주기 ---------- */
// AI에게 보낼 조각. 자료 이름표만 있는 줄이나 숫자뿐인 줄은 보내지 않는다
function typoCut(text, max = TYPO_PIECE) {
  const out = []; let at = 0;
  for (const line of String(text).split('\n')) {
    const i = at; at += line.length + 1;
    if ((line.match(/[가-힣]/g) || []).length < 4) continue;
    for (let s = 0; s < line.length;) {  // 한 줄이 너무 길면 문장 끝에서 나눈다
      let e = line.length;
      if (e - s > max) { const cut = line.slice(s, s + max).search(/[.?!](?=\s)(?![^]*[.?!]\s)/); e = s + (cut > max / 3 ? cut + 1 : max); }
      const last = out.at(-1);
      if (last && !s && last.end === i - 1 && last.text.length + (e - s) < max) { last.text += '\n' + line.slice(s, e); last.end = i + e; } else out.push({ i: i + s, end: i + e, text: line.slice(s, e) });
      s = e;
    }
  }
  return out;
}
const TYPO_CITE = /\[[^\]\n]*\]|(?<![가-힣A-Za-z\d_])\d{1,3}_[^\s,\]]+/g;  // [자료 이름]이나 각주로 풀린 자료 이름은 고칠 글이 아니다
const typoWords = text => [...text.replace(TYPO_CITE, m => ' '.repeat(m.length)).matchAll(/\S+/g)].map(m => ({ w: m[0], i: m.index }));
const typoJamo = s => [...String(s).normalize('NFD')];
// 자모로 센 다른 글자 수
function typoGap(a, b) {
  const x = typoJamo(a), y = typoJamo(b); let row = y.map((_, j) => j + 1); row.unshift(0);
  for (let i = 1; i <= x.length; i++) { const next = [i]; for (let j = 1; j <= y.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); row = next; }
  return row[y.length];
}
// 옮겨 쓴 글에서 바뀐 낱말. { i, a, b }, i 는 조각 안의 자리. kept 는 그대로 옮겨진 낱말의 비율
function typoDiff(piece, reply) {
  const x = typoWords(piece), y = typoWords(reply).map(t => t.w), n = x.length, m = y.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1)), out = [];
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i].w === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const put = (i0, i1, j0, j1) => {
    if (i1 === i0) return;  // AI가 보탠 말
    if (i1 - i0 === j1 - j0 && i1 - i0 > 1) { for (let k = 0; k < i1 - i0; k++) put(i0 + k, i0 + k + 1, j0 + k, j0 + k + 1); return; }
    if (j1 === j0 && i1 < n) { i1++; j1++; }  // 지운 말은 다음 낱말까지 보아야 겹쳐 적은 것인지 안다
    const from = x[i0].i, to = x[i1 - 1].i + x[i1 - 1].w.length;
    out.push({ i: from, a: piece.slice(from, to), b: y.slice(j0, j1).join(' ') });
  };
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i].w === y[j]) { i++; j++; continue; }
    const i0 = i, j0 = j;
    while ((i < n || j < m) && !(i < n && j < m && x[i].w === y[j])) { if (j >= m || (i < n && L[i + 1][j] >= L[i][j + 1])) i++; else j++; }
    put(i0, i, j0, j);
  }
  return { edits: out, kept: n ? L[0][0] / n : 1 };
}
// AI가 바꾼 것 가운데 오탈자로 볼 만한 것만 남긴다. 말투를 바꾼 것, 숫자·이름을 바꾼 것은 버린다. 돌려주는 것은 종류("" 이면 버림)
// "대면조사"와 "대면 조사"처럼 명사끼리는 붙여도 띄어도 된다. 조사·어미 뒤나 의존명사 앞처럼 꼭 띄거나 붙여야 하는 자리만 남긴다
function typoCompound(a, b) {
  const split = b.split(/\s+/).length > a.split(/\s+/).length, w = (split ? b : a).split(/\s+/), word = s => s.replace(/^[^가-힣A-Za-z\d]+|[^가-힣A-Za-z\d]+$/g, '');
  return w.slice(1).every((r, i) => {
    const l = word(w[i]), n = word(r);
    if (l.length < 2 || n.length < 2) return false;
    if (!split && /^(?:하|한|할|함|합|해|했|되|된|될|됨|됩|돼|됐|시키|시켰)/.test(n)) return false;  // "확인 된다" → "확인된다"
    if (split && /^(?:것|때문|때[는에도]|적[이은을도]|바[와는가]|수[가는도]|줄[은을]|뿐[이만])/.test(n)) return false;  // "다녀온것은" → "다녀온 것은"
    return !/(?:[은는을를에]|에서|에게|으로|부터|까지|[한된할될던]|하였으나|했으나|였다|했다|된다|한다)$/.test(l)
      && !(/지$/.test(l) && /^[않못]/.test(n)) && !(/고$/.test(l) && /^[있싶]/.test(n));  // "적혀있다"처럼 -아/어 뒤의 보조 용언은 붙여도 된다
  });
}
function typoKind(a, b, names = []) {
  const flat = s => s.replace(/\s+/g, ''), bare = s => s.replace(/[^가-힣A-Za-z\d]/g, ''), x = flat(a), y = flat(b);
  if (!b || a === b || /\n/.test(a) || a.length > 40 || !/[가-힣]/.test(a)) return '';
  if ((a.match(/\d+/g) || []).join() !== (b.match(/\d+/g) || []).join()) return '';
  if (names.some(n => a.includes(n) !== b.includes(n))) return '';
  if (/(?:^|\s)\S\s\S\s\S(?:\s|$)/.test(a)) return '';  // "조 사 결 과"처럼 일부러 띄어 쓴 제목
  const close = s => s.replace(/\s*([^가-힣A-Za-z\d\s])\s*/g, '$1');
  if (x === y) return close(a) === close(b) || typoCompound(a, b) ? '' : '띄어쓰기';  // 문장부호 앞뒤만 띄운 것은 버린다
  if (bare(x) === bare(y)) return '';  // 문장부호만 다른 것은 제목 끝에 마침표를 붙이는 일이 많아 버린다
  const p = bare(x), q = bare(y), gap = typoGap(p, q), head = p.slice(0, -1);
  if (p.length === q.length && head === q.slice(0, -1) && JOSA_PAIR[p.slice(-1)] === q.slice(-1)) return '조사';
  for (let k = p.length - q.length, i = 0; k > 0 && i + 2 * k <= p.length; i++) if (p.slice(i, i + k) === p.slice(i + k, i + 2 * k) && p.slice(0, i) + p.slice(i + k) === q) return '중복';
  const long1 = s => s.replace(/하였/g, '했').replace(/되었/g, '됐');
  if (long1(p) === long1(q)) return '';  // "하였다"와 "했다"는 둘 다 맞다
  if (p.startsWith(q) || (q.startsWith(p) && !/^(?:다|니다|고|며)$/.test(q.slice(p.length)))) return '';  // 끝의 조사를 떼거나 붙인 것은 말투를 바꾼 것이다("본인의" → "본인")
  const u = a.split(/\s+/), v = b.split(/\s+/), [long, short] = u.length > v.length ? [u, v] : [v, u]; let hit = 0;
  for (const w of long) if (w === short[hit]) hit++;
  if (long.length > short.length && hit === short.length) return '';  // 낱말을 통째로 빼거나 넣은 것은 오탈자가 아니라 글을 바꾼 것이다
  return gap <= 2 || (gap === 3 && Math.abs(p.length - q.length) === 1 && p.length > 3) ? '오타' : '';
}
// 겹치는 자리는 먼저 찾은 것(코드 규칙)을 남긴다
function typoMerge(list) {
  const out = [];
  for (const f of list) if (!out.some(g => f.i < g.i + g.a.length && g.i < f.i + f.a.length)) out.push(f);
  return out.sort((a, b) => a.i - b.i);
}
// 고른 것만 고친다. 뒤에서부터 바꿔야 앞의 자리가 밀리지 않는다
const typoApply = (text, list) => [...list].sort((a, b) => b.i - a.i).reduce((t, f) => (t.slice(f.i, f.i + f.a.length) === f.a ? t.slice(0, f.i) + f.b + t.slice(f.i + f.a.length) : t), text);
// 따옴표 속 말은 기록을 그대로 옮긴 것이라, 기록에도 그렇게 적혀 있으면 고치면 안 된다
function typoQuoted(text, f) {
  const from = text.lastIndexOf('\n', f.i - 1) + 1, end = text.indexOf('\n', f.i), line = text.slice(from, end < 0 ? text.length : end), at = f.i - from;
  return [...line.matchAll(/"[^"]*"|“[^”]*”|‘[^’]*’/g)].some(m => m.index <= at && at < m.index + m[0].length);
}
// 글 하나를 검수한다. write(messages, 글자 수) → 글, show(찾은 것 전부, 끝낸 조각, 전체 조각)
async function typoCheck(text, sources, write, show = () => {}) {
  const names = typoNames(text, sources), pieces = typoCut(text), rules = typoRules(text, names), memo = new Map(); let ai = [], left = 0;
  const all = () => typoMerge([...rules, ...ai]).map(f => ({ ...f, quoted: typoQuoted(text, f) }));
  show(all(), 0, pieces.length);
  const ask = async t => memo.get(t) || (memo.set(t, String(await write([{ role: 'system', content: TYPO_ASK }, { role: 'user', content: t }], t.length)).normalize('NFC')), memo.get(t));
  for (const [k, p] of pieces.entries()) {
    const read = async (t, base, deep) => {
      const { edits, kept } = typoDiff(t, await ask(t));
      if (kept < .6 && deep && t.length > 120) {  // 문장을 빠뜨리고 옮겼으면 반으로 나눠 다시 읽힌다
        const half = typoCut(t, Math.ceil(t.length / 2) + 1); if (half.length > 1) { for (const h of half) await read(h.text, base + h.i, false); return; }
      }
      if (kept < .6) left++;
      for (const e of edits) {
        const kind = typoKind(e.a, e.b, names), tail = (e.a.match(/(?:["”’][^\s]*|[^가-힣A-Za-z\d]+)$/) || [''])[0], cut = tail && e.b.endsWith(tail) ? tail.length : 0;
        const lead = (e.a.match(/^[^가-힣A-Za-z\d]+/) || [''])[0], skip = lead && e.b.startsWith(lead) ? lead.length : 0;  // 앞뒤 따옴표와 마침표는 떼고 낱말만 보여 준다
        if (kind) ai.push({ i: base + e.i + skip, a: e.a.slice(skip, e.a.length - cut), b: e.b.slice(skip, e.b.length - cut), kind });
      }
    };
    await read(p.text, p.i, true);
    show(all(), k + 1, pieces.length);
  }
  return { list: all(), left };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { typoRules, typoNames, typoCut, typoDiff, typoGap, typoKind, typoMerge, typoApply, typoQuoted, typoCheck };
}

/* ---------- 화면 ---------- */
let typo = null;  // { m, c, parts: [{ part, text, list }], sources, ctrl, off: 고르지 않은 것, done, total, left, t0, busy }
const typoTarget = c => c?.messages.filter(m => m.role === 'assistant' && !m.room && (m.parts?.length || (m.task && m.content))).at(-1);

function typoOpen(m) {
  if (controller) { alert('지금 작성 중인 답변이 끝난 뒤에 열어 주세요.'); return; }
  typo = null;
  const has = !m && typoTarget(current());
  $('typoSetup').hidden = Boolean(m); $('typoHere').hidden = !has;
  if (has) $('typoHere').textContent = `지금 대화의 ${(taskById(has.task)?.label || '글').replace(/^\S+\s/, '')} 검수`;
  $('typoText').value = ''; $('typoRows').innerHTML = ''; $('typoFile').textContent = '';
  typoSummary();
  if (!$('typoDlg').open) $('typoDlg').showModal();
  if (m) typoFromMessage(m);
}
async function typoFromMessage(m) {
  const c = current(), steps = taskById(m.task)?.steps || [];
  $('typoSetup').hidden = true;
  const ctx = project(c.projectId) ? await loadProjectCtx(false).catch(() => ({ files: [] })) : { files: [] };
  // 대조표와 조사기록목록은 기록을 그대로 옮긴 것이라 보지 않는다
  const parts = (m.parts?.length ? m.parts : [{ text: m.content }]).map((p, part) => ({ part, text: String(p.text || ''), skip: p.slot === 'records' || steps.find(st => st.title === p.title)?.review }));
  typoRun({ m, c, parts: parts.filter(p => !p.skip && p.text.trim()), sources: taskSources(c, ctx).filter(s => s.role !== '규정' && s.text) });
}
async function typoFromFile(files) {
  const f = files[0]; if (!f) return;
  $('typoFile').textContent = `${f.name} 읽는 중…`;
  try {
    const r = await api('/api/extract?name=' + encodeURIComponent(f.name), { method: 'POST', body: f });
    if (r.error) throw new Error(r.error);
    if (!precheckGate(f.name, r.precheck)) { $('typoFile').textContent = (r.precheck?.block || []).join(' '); return; }
    const text = String(r.text || '').normalize('NFC');
    if (!text.trim()) throw new Error('읽을 글자가 없어요');
    $('typoFile').textContent = f.name.normalize('NFC');
    typoRun({ parts: [{ part: 0, text }], sources: [] });
  } catch (e) { $('typoFile').textContent = `파일을 읽지 못했어요: ${e.message}`; }
}
async function typoRun(job) {
  typo?.ctrl.abort();
  const me = typo = { ...job, ctrl: new AbortController(), off: new Set(), seen: new Set(), done: 0, left: 0, t0: Date.now(), busy: true };
  me.parts.forEach(p => { p.list = []; p.total = typoCut(p.text).length; });
  me.total = me.parts.reduce((n, p) => n + p.total, 0);
  const model = polishLight(), tick = setInterval(() => { if (typo === me) typoSummary(); }, 1000);
  const write = (messages, size) => polishCall(me, messages, {}, { model, temperature: 0, max: 200 + Math.ceil(tokens(size) * 1.6) });
  // 뻔한 것은 AI를 기다리지 않고 모든 장에서 먼저 보여 준다
  me.parts.forEach(p => { p.list = typoRules(p.text, typoNames(p.text, me.sources)).map(f => ({ ...f, quoted: typoQuoted(p.text, f) })); });
  typoPaint();
  try {
    for (const p of me.parts) {
      const base = me.done;
      const r = await typoCheck(p.text, me.sources, write, (list, k) => { if (typo !== me || !k) return; p.list = list; me.done = base + k; typoPaint(); });
      me.left += r.left;
    }
  } catch (e) { if (e.name !== 'AbortError') me.fail = e.message || '알 수 없는 오류'; }
  clearInterval(tick); me.busy = false;
  if (typo === me) typoPaint();
}
// 같은 오탈자는 한 줄로 묶는다
function typoGroups(me) {
  const by = new Map();
  for (const p of me.parts) for (const f of p.list) {
    const key = `${f.a} → ${f.b}${f.quoted ? ' (따온 말)' : ''}`, g = by.get(key) || { key, ...f, spots: [] };
    g.spots.push({ p, f }); by.set(key, g);
  }
  for (const g of by.values()) if (!me.seen.has(g.key)) { me.seen.add(g.key); if (g.quoted) me.off.add(g.key); }  // 따온 말은 원문이 그럴 수 있어 고르지 않은 채로 둔다
  return [...by.values()];
}
function typoPaint() {
  const me = typo, box = $('typoRows'), had = document.activeElement?.dataset?.key;
  box.innerHTML = '';
  for (const g of typoGroups(me)) {
    const row = document.createElement('label'), tick = document.createElement('input'), mid = document.createElement('span'), fix = polishAdd(mid, 'ty-fix', ''), tag = document.createElement('span'), { p, f } = g.spots[0];
    row.className = 'ty-row'; mid.className = 'ty-mid'; tag.className = 'pk-tag' + (g.quoted ? ' split' : ''); tag.textContent = g.kind;
    tick.type = 'checkbox'; tick.checked = !me.off.has(g.key); tick.dataset.key = g.key;
    tick.onchange = () => { me.off[tick.checked ? 'delete' : 'add'](g.key); typoSummary(); };
    const s = document.createElement('s'), b = document.createElement('b'); s.textContent = g.a; b.textContent = g.b; fix.append(s, ' → ', b);
    const ctx = polishAdd(mid, 'ty-ctx', ''), mark = document.createElement('mark'), from = Math.max(p.text.lastIndexOf('\n', f.i - 1) + 1, f.i - 34), stop = p.text.indexOf('\n', f.i), to = Math.min(stop < 0 ? p.text.length : stop, f.i + f.a.length + 34);
    mark.textContent = f.a; ctx.append((from > 0 && p.text[from - 1] !== '\n' ? '…' : '') + p.text.slice(from, f.i), mark, p.text.slice(f.i + f.a.length, to) + (to < p.text.length && p.text[to] !== '\n' ? '…' : ''));
    if (g.spots.length > 1) ctx.append(` 외 ${g.spots.length - 1}곳`);
    if (g.quoted) polishAdd(mid, 'ty-note', me.sources.some(x => x.text.normalize('NFC').includes(g.a)) ? '기록에도 이렇게 적혀 있어요. 따온 말이면 그대로 두세요' : '따온 말 속이에요. 원문을 보고 고르세요');
    row.append(tick, mid, tag); box.appendChild(row);
    if (had === g.key) tick.focus({ preventScroll: true });
  }
  typoSummary();
}
const typoPicked = me => typoGroups(me).filter(g => !me.off.has(g.key));
function typoSummary() {
  const me = typo, el = $('typoState'), n = me ? me.parts.reduce((k, p) => k + p.list.length, 0) : 0, on = me ? typoPicked(me).reduce((k, g) => k + g.spots.length, 0) : 0;
  el.classList.toggle('busy', Boolean(me?.busy));
  el.textContent = !me ? '준비됨' : me.busy ? `검수 중 ${me.done}/${me.total} · ${Math.floor((Date.now() - me.t0) / 1000)}초` : n ? `${n}곳 찾음` : me.fail ? 'AI 엔진이 답하지 않았어요' : '찾은 오탈자가 없어요';
  $('typoSum').textContent = !me || me.busy ? '' : [me.fail ? 'AI가 다 보지 못했어요. 지금 보이는 것은 그 전까지 찾은 것이에요' : '', me.left ? `${me.left}문단은 AI가 제대로 읽지 못했어요. 직접 봐 주세요` : '', '놓치는 것이 있을 수 있어요'].filter(Boolean).join(' · ');
  $('typoList').hidden = !n; $('typoDone').hidden = !me;
  $('typoDone').disabled = !on || me.busy;
  $('typoDone').textContent = me?.m ? `고른 ${on}곳 고치기` : `${on}곳 고친 글 복사`;
}
// 초안 화면에서 쓴 보고서는 그 화면의 글도 함께 고쳐야 다시 열었을 때 되돌아가지 않는다
function typoIntoPolish(c, m, fixes) {
  for (const [i, list] of fixes) {
    const p = m.parts[i], part = POLISH_PARTS.find(x => x.slot === p.slot), it = c.polish.items[p.slot];
    const joined = part && it && !polishByCode(part) ? polishJoined(part.kind, it.out) : [];  // 한 문단으로 이은 묶음
    if (part && it && !polishByCode(part)) {
      let at = 0;
      polishShown(part.kind, it.out).filter(b => b.head || b.res).forEach((b, k) => {
        const key = b.head ? 'head' : 'res', from = at + (b.head ? (k ? 1 : 0) : b.mark ? b.mark.length + 1 : 0), size = b[key].length;
        b[key] = typoApply(b[key], list.filter(f => f.i >= from && f.i + f.a.length <= from + size).map(f => ({ ...f, i: f.i - from })));
        at = from + size + 1;
      });
    }
    if (it) for (const f of list) {
      const sub = t => (t ? t.split(f.a).join(f.b) : t);
      it.draft = sub(it.draft); it.done = sub(it.done); it.from = sub(it.from);
      it.out.forEach(b => { b.text = sub(b.text); b.under = sub(b.under); });
      joined.forEach(g => { g.forEach(b => { b.res = sub(b.res); }); g[0].join.text = sub(g[0].join.text); });  // 다시 나누어도 고친 글이 나온다
    }
    joined.forEach(g => { g[0].join.src = polishSrc(g); });
    p.text = typoApply(p.text, list);
  }
  m.content = m.parts.map(p => `■ ${p.title}\n\n${p.text}`).join('\n\n');
  if (m.files?.length) m.filesOld = true;
}
async function typoFinish() {
  const me = typo, fixes = new Map();
  for (const g of typoPicked(me)) for (const { p, f } of g.spots) fixes.set(p.part, [...(fixes.get(p.part) || []), f]);
  if (!me.m) { await copyText(typoApply(me.parts[0].text, fixes.get(0) || []), $('typoDone')); return; }
  $('typoDone').disabled = true;
  try {
    if (me.m.polish && me.c.polish) typoIntoPolish(me.c, me.m, fixes);
    else await saveEdit(me.c, me.m, (me.m.parts?.length ? me.m.parts.map(p => String(p.text || '')) : [String(me.m.content || '')]).map((t, i) => typoApply(t, fixes.get(i) || [])));
    save(); $('typoDlg').close(); renderMsgs();
  } catch (e) { alert('고친 내용을 저장하지 못했어요: ' + e.message); $('typoDone').disabled = false; }
}

if (typeof document !== 'undefined' && document.getElementById('typoDlg')) {
  $('openTypo').onclick = () => typoOpen();
  $('typoHere').onclick = () => typoFromMessage(typoTarget(current()));
  $('typoPick').onclick = () => $('typoInput').click();
  $('typoInput').onchange = e => { typoFromFile([...e.target.files]); e.target.value = ''; };
  wireDrop($('typoDrop'), typoFromFile);
  $('typoStart').onclick = () => { const text = $('typoText').value.normalize('NFC'); if (text.trim()) { $('typoFile').textContent = ''; typoRun({ parts: [{ part: 0, text }], sources: [] }); } else $('typoText').focus(); };
  $('typoList').onclick = () => copyText(typoGroups(typo).map(g => g.key + (g.spots.length > 1 ? ` ${g.spots.length}곳` : '')).join('\n'), $('typoList'));
  $('typoDone').onclick = typoFinish;
  $('typoClose').onclick = () => $('typoDlg').close();
  $('typoDlg').addEventListener('close', () => { typo?.ctrl.abort(); typo = null; });
}
