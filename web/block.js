/* 블록으로 보고서 만들기: 사건기록 분석에서 나온 사실과 문장을 하나씩 블록으로 보여 주고, 보고서의 칸(신고취지·조사 경과·확인된 사실 …)에 끌어다 놓게 한다.
   한 블록을 여러 칸에 넣을 수 있고, 칸마다 문장이 달라진다(신고취지는 "주장하였다", 확인된 사실은 판정에 맞게). 넣은 것만 보고서에 들어간다.
   분석이 이미 쓴 문장은 AI를 다시 거치지 않고 그대로 옮긴다. 대조표의 사실과 직접 적은 것만 AI가 쓴다. 느린 PC에서 오래 기다리지 않게 하려는 것이다.
   앞쪽은 화면 없이 시험할 수 있는 함수(scripts/test_block.mjs), 뒤쪽은 화면이다. 대조표를 읽고 문장으로 옮기는 일(pickBlock·pickClaim)은 pick.js, 마무리는 초안 다듬기 화면(polish.js)이 맡는다. */

const BLOCK_SLOTS = ['progress', 'purpose', 'basic', 'statements', 'facts', 'conclusion', 'measures'];
const BLOCK_NUM = /^[가-하]\.\s+/;
const blockRows = text => String(text || '').normalize('NFC').split('\n').map(l => l.trim()).filter(Boolean);
const blockLetter = n => '가나다라마바사아자차카타파하'[n] || '하';
const blockHead = (n, title) => `${blockLetter(n)}. ${(title || '직접 적은 쟁점').replace(/[.,?!]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)} 관련`;

// 분석이 이미 쓴 장 → 한 줄에 한 블록. 앞의 "가."는 떼고 나중에 순서대로 다시 붙인다
function blockPieces(base = {}) {
  const items = [], who = [], count = {};
  const add = (slot, text, more = {}) => items.push({ id: `${slot}:${count[slot] = (count[slot] ?? -1) + 1}`, type: 'piece', slot, text, ...more });
  blockRows(base.progress).forEach(l => add('progress', l.replace(/^[-•·*]\s*/, '')));
  for (const slot of ['purpose', 'basic']) {
    const list = blockRows(base[slot]), asIs = list.some(l => polishBlocks(l)[0]?.head);  // 소제목이 섞인 글은 번호를 건드리지 않는다
    list.forEach(l => add(slot, asIs ? l : l.replace(BLOCK_NUM, ''), asIs || !BLOCK_NUM.test(l) ? { lead: true } : {}));
  }
  let sub = '';
  blockRows(base.statements).forEach(l => {
    const head = polishBlocks(l)[0]?.head;
    if (head && /^\(/.test(head)) { sub = head; return; }
    if (head) { who.push(head.replace(BLOCK_NUM, '')); sub = ''; return; }
    if (!who.length) who.push('');
    add('statements', (sub ? sub + ' ' : '') + l, { who: who.length - 1 });
  });
  return { items, who: who.length ? who : ['신고인', '피신고인'] };
}

// 날짜로 시작하는 글 → { key: 순서, text: 날짜 표기를 맞춘 글 }. 날짜가 없으면 key는 null. 해가 빠졌으면 이 사건의 해(하나뿐일 때)를 채운다
function blockDate(raw, year = '') {
  const text = polishDates(String(raw).trim()), m = text.match(/^(?:(\d{4})\s*[.년]\s*)?(\d{1,2})\s*[.월]\s*(?:(\d{1,2})\s*[.일]?(?!\d))?\s*/);
  if (!m || +m[2] < 1 || +m[2] > 12 || +(m[3] || 1) > 31 || !(m[1] || m[3])) return { key: null, text };
  const y = m[1] || year, rest = text.slice(m[0].length);
  const key = (y ? +y : 9999) * 10000 + +m[2] * 100 + +(m[3] || 0);
  return { key, text: m[3] && rest && !/^(?:부터|까지|[~∼-])/.test(rest) ? `${y ? y + '. ' : ''}${+m[2]}. ${+m[3]}. ${rest}` : text };
}
function blockYear(base = {}) {
  const ys = [...new Set([...`${base.progress || ''}\n${base.overview || ''}`.matchAll(/(?<!\d)((?:19|20)\d{2})\s*[.년]/g)].map(m => m[1]))];
  return ys.length === 1 ? ys[0] : '';
}

// 모든 블록을 이름표(id)로 찾게 모은다. 대조표 줄은 누구의 말인지까지 읽어 둔다
function blockIndex(bk, sources = []) {
  const map = new Map(), { items, who } = blockPieces(bk.base);
  bk.issues.forEach(x => x.rows.forEach((r, i) => map.set(`${x.id}:${i}`, { id: `${x.id}:${i}`, type: 'row', issue: x.id, text: r.fact, row: r, tag: pickTag(r, sources), kind: r.kind || pickKind(r.verdict) })));
  items.forEach(b => map.set(b.id, b));
  bk.own.forEach(b => map.set(b.id, { ...b, type: 'own' }));
  return { map, who: who.map(h => blockWho(h, sources)), year: blockYear(bk.base) };
}
// 진술요지의 소제목이 누구인지: i는 대조표의 칸(0 신고인, 1 피신고인, 2 관계인)
function blockWho(head, sources = []) {
  const h = String(head), name = [...partyRoleNames(sources)].find(([n]) => h.includes(n)), role = (h.match(/피신고인|신고인|참고인|피해자/) || [])[0] || name?.[1] || '';
  return { head: h, role, i: role === '신고인' ? 0 : role === '피신고인' ? 1 : 2 };
}
// 대조표 한 줄에서 그 사람의 말만 남긴다. 없으면 null
function blockSpoken(b, who) {
  const said = [[], [], []];
  // 참고인은 이름으로 가린다. 이름을 모르는 말은 자료 이름에 그 사람이 있을 때만 넣는다(남의 말이 들어가지 않게)
  const name = (who.head.replace(/[()]/g, ' ').match(/(?:참고인|목격자|피해자)\s+([가-힣]{2,4})/) || [])[1] || '';
  said[who.i] = b.tag.said[who.i].filter(q => who.i < 2 || (q.by && (q.by !== '참고인' ? who.head.includes(q.by.slice(4)) : name && q.src.includes(name))));
  return said[who.i].length ? { ...b.tag, said, verdict: '', warn: '' } : null;
}
const blockCites = (r, sources) => { const c = pickCites(r).map(n => pickFile(n, sources)); return c.length ? ` [${[...new Set(c)].join(', ')}]` : ''; };

/* ---------- 놓을 자리 ---------- */
function blockZones(bk, ix, slot) {
  if (slot === 'statements') return ix.who.map((w, i) => ({ key: `statements:${i}`, slot, who: w, label: w.head || '진술' }));
  if (slot === 'facts' || slot === 'conclusion') return bk.issues.map(x => ({ key: `${slot}:${x.id}`, slot, issue: x, label: x.title }));
  return [{ key: slot, slot, label: '' }];
}
const blockEvery = (bk, ix) => BLOCK_SLOTS.flatMap(s => blockZones(bk, ix, s));
// 장 위에 놓았을 때 들어갈 자리. 정할 수 없으면 빈 목록(사람이 고르게 한다)
function blockHome(bk, ix, slot, b) {
  const zones = blockZones(bk, ix, slot);
  if (slot === 'statements') return b.type === 'row' ? zones.filter(z => blockSpoken(b, z.who)) : b.slot === 'statements' ? [zones[b.who]] : zones.length === 1 ? zones : [];
  if (b.type === 'row' && zones.some(z => z.issue)) return zones.filter(z => z.issue.id === b.issue);
  return zones.length === 1 ? zones : [];
}
// 처음 배치: 분석이 쓴 문장은 제자리에, 대조표에서 확인된 줄은 확인된 사실에. 사람이 적은 것은 있던 자리에 둔다
function blockReset(bk, { empty = false } = {}) {
  const own = new Set(bk.own.map(b => b.id)), put = {};
  if (!empty) {
    blockPieces(bk.base).items.forEach(b => (put[b.slot === 'statements' ? `statements:${b.who}` : b.slot] ??= []).push(b.id));
    bk.issues.forEach(x => x.rows.forEach((r, i) => { if (r.on) (put[`facts:${x.id}`] ??= []).push(`${x.id}:${i}`); }));
    for (const [key, ids] of Object.entries(bk.put || {})) ids.filter(id => own.has(id)).forEach(id => (put[key] ??= []).push(id));
  }
  bk.put = put;
  return bk;
}
// 이 칸에 넣으면 어떻게 쓰이는지 한마디. ⚠로 시작하면 살펴볼 것이다
function blockNote(b, zone, year = '') {
  if (zone.slot === 'progress') return blockDate(b.text, year).key === null ? '⚠ 날짜가 없어 맨 뒤에 넣어요' : '';
  if (b.type === 'own') return 'AI가 문장으로 다듬어요';
  if (b.type === 'piece') return b.slot === zone.slot ? '' : b.slot === 'progress' ? 'AI가 문장으로 다듬어요' : '분석이 쓴 문장 그대로 넣어요';
  if (zone.slot === 'purpose') return b.row.said[0].length ? '신고인의 주장으로 써요' : '⚠ 기록에서 신고인의 말을 찾지 못했어요';
  if (zone.slot === 'statements') return '조서의 말을 그대로 옮겨요';
  if (b.row.warn) return `⚠ ${b.row.warn} (원문 인용으로만 써요)`;
  return { '본인 인정': '본인이 인정한 사실로 써요', '양측 일치': '양쪽 말이 같다고 써요', '독립 자료': '자료로 확인된 사실로 써요', '참고인 진술': '참고인의 말로 써요', '진술 충돌': '⚠ 서로 말이 달라 확인된 사실로 쓰지 않고 양쪽 말을 나란히 써요', '한쪽 진술': '⚠ 한쪽 말뿐이라 확인된 사실로 쓰지 않고 진술로 써요', '자료 없음': '자료가 없다고 써요' }[b.kind] || '';
}

/* ---------- 놓은 것 → 장별 초안 ----------
   초안 한 줄은 셋 중 하나다. "▸ …"는 AI가 대조표 줄을 문장으로 옮기고, "= …"는 그대로 들어가고, 나머지는 AI가 다듬는다(polish.js의 polishBlocks) */
const blockMemo = t => { const s = pickNote(t).replace(/\s*\n\s*/g, ' '); return s && !/[.?!]$/.test(s) ? s + '.' : s; };  // 마침표가 없으면 짧은 메모가 소제목으로 읽힌다
function blockLine(b, zone, sources) {
  if (b.type === 'own') return blockMemo(b.text);
  if (b.type === 'row') {
    if (zone.slot === 'purpose') return pickLine({ fact: b.row.fact, said: [b.row.said[0], [], []], verdict: '신고 내용' });
    if (zone.slot !== 'statements') return pickLine(b.row);
    const r = blockSpoken(b, zone.who);
    return r ? `= ${zone.topic ? `(${zone.topic} 관련) ` : ''}${pickPlain(r)}${blockCites(r, sources)}` : '';
  }
  if (b.slot === zone.slot) return '= ' + b.text;
  if (b.slot === 'progress') return blockMemo(b.text);
  if (b.slot !== 'statements') return '= ' + b.text;
  // 진술요지의 문장은 소제목에 사람이 있어 주어가 없다. 다른 칸으로 옮기면 누구의 말인지 붙인다
  const text = b.text.replace(/^\([^()]{1,30}\)\s*/, ''), w = b.speaker;
  const name = w?.role === '참고인' ? `참고인${(w.head.replace(/[()]/g, ' ').match(/참고인\s+([가-힣]{2,4})/) || [])[1] ? ' ' + w.head.replace(/[()]/g, ' ').match(/참고인\s+([가-힣]{2,4})/)[1] : ''}` : w?.role || '';
  return '= ' + (name && !/^(?:피?신고인|참고인|피해자)/.test(text) ? `${pickEun(name)} ` : '') + text;
}
function blockDrafts(bk, sources = [], ix = blockIndex(bk, sources)) {
  const got = zone => (bk.put[zone.key] || []).map(id => ix.map.get(id)).filter(Boolean);
  const lines = zone => got(zone).map(b => ({ b, line: blockLine(b.type === 'piece' && b.slot === 'statements' ? { ...b, speaker: ix.who[b.who] } : b, b.type === 'row' ? { ...zone, topic: bk.issues.find(x => x.id === b.issue)?.title } : zone, sources) })).filter(x => x.line);
  // 이어진 메모는 빈 줄로 떼어 둔다. 붙여 두면 한 문단으로 묶여, 하나만 고쳐도 모두 다시 쓴다
  const join = list => list.map((l, i) => (i && !/^(?:[가-하]\.\s*)?[▸=]/.test(l) && !/^(?:[가-하]\.\s*)?[▸=]/.test(list[i - 1]) ? '\n' : '') + l).join('\n');
  const numbered = slot => {
    let n = 0;
    return join(lines({ key: slot, slot }).map(({ b, line }) => {
      if (b.lead && b.slot === slot) return line;
      const mark = blockLetter(n++) + '. ';
      return /^= /.test(line) ? `= ${mark}${line.slice(2)}` : mark + line;
    }));
  };
  const out = { progress: '', purpose: numbered('purpose'), basic: numbered('basic') };
  out.progress = got({ key: 'progress' }).map((b, i) => ({ ...blockDate(b.type === 'piece' && b.slot === 'statements' ? blockLine({ ...b, speaker: ix.who[b.who] }, { slot: 'progress' }, sources).slice(2) : pickNote(b.text), ix.year), i }))
    .sort((x, y) => (x.key ?? Infinity) - (y.key ?? Infinity) || x.i - y.i).map(x => x.text).join('\n');
  const said = [], facts = [], ends = [];
  blockZones(bk, ix, 'statements').forEach(z => { const l = lines(z); if (l.length) said.push([z.who.head ? `${blockLetter(said.length)}. ${z.who.head}` : '', join(l.map(x => x.line))].filter(Boolean).join('\n')); });
  bk.issues.forEach(x => {
    const f = lines({ key: `facts:${x.id}`, slot: 'facts' }), e = lines({ key: `conclusion:${x.id}`, slot: 'conclusion' }), dir = PICK_DIR[x.dir];
    if (f.length) facts.push([blockHead(facts.length, x.title), join(f.map(y => y.line))].join('\n'));
    if (f.length || e.length || dir) ends.push([blockHead(ends.length, x.title), join(e.map(y => y.line)), dir ? `= ${e.length && x.dir !== 'aside' ? '따라서 ' : ''}${dir[1]}` : '= [결론 확인 필요]'].filter(Boolean).join('\n'));
  });
  return { ...out, statements: said.join('\n\n'), facts: facts.join('\n\n'), conclusion: ends.join('\n\n'), measures: join(lines({ key: 'measures', slot: 'measures' }).map(x => x.line)) };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { BLOCK_SLOTS, blockPieces, blockDate, blockIndex, blockZones, blockHome, blockReset, blockNote, blockDrafts };
}

/* ---------- 화면 ---------- */
let block = null;  // 열려 있는 블록 화면 { c, bk, sources, ix, sel: 고른 블록, drag: { id, from }, typing: 직접 적는 자리, say }
// 이 대화에서 분석 결과를 찾는다: 대조표에서 멈춰 있으면 그 자리, 다 쓴 보고서가 있으면 그 보고서의 대조표까지
function blockFrom(c) {
  const at = c?.progress?.issuePause?.stepIndex, n = taskById('report').steps.findIndex(x => x.review);
  const live = c?.progress?.steps?.[at]?.sp?.text ? c.progress.steps.slice(0, at + 1).filter(Boolean).map(x => x.sp) : null;
  const parts = live || [...(c?.messages || [])].reverse().find(m => m.task === 'report' && !m.polish && m.parts?.[n] && pickIssues(m.parts[n].text).length)?.parts.slice(0, n + 1);
  return parts ? { table: parts.at(-1).text, base: exportPayload({ parts: parts.slice(0, -1) }, { export: 'report' }).slots } : null;
}
function blockMake(c, plan = []) {
  const from = blockFrom(c), old = c.blocks;
  if (!from || (old && old.table === from.table && JSON.stringify(old.base) === JSON.stringify(from.base))) return old || null;
  const bk = { ...from, issues: pickIssues(from.table, taskSources(c, { files: [] })), own: old?.own || [], n: old?.n || 0, put: {} };
  bk.issues.forEach(x => {
    const p = plan.find(y => y.id === x.id), was = (old || c.pick)?.issues.find(y => y.title === x.title);
    x.dir = was?.dir || (p?.mode === 'incidental' ? 'aside' : PICK_DIR[p?.verdict] ? p.verdict : '');
    if (p?.title) x.title = p.title;
    if (p?.mode === 'drop') x.rows.forEach(r => { r.on = false; });
  });
  (old?.issues || []).filter(x => x.own).forEach(x => bk.issues.push(x));
  // 분석을 다시 했으면 사람이 적은 블록만 제자리로 옮긴다. 쟁점은 이름으로 찾고, 자리가 없어졌으면 왼쪽 목록에만 남는다
  const own = new Set(bk.own.map(b => b.id));
  for (const [key, ids] of Object.entries(old?.put || {})) {
    const [slot, id] = key.split(/:(.*)/), was = /^(?:facts|conclusion)$/.test(slot) && old.issues.find(x => x.id === id), now = was && bk.issues.find(x => x.title === was.title), to = was ? now && `${slot}:${now.id}` : key, mine = ids.filter(x => own.has(x));
    if (to && mine.length) bk.put[to] = mine;
  }
  return blockReset(bk);
}
const blockShort = slot => POLISH_PARTS.find(p => p.slot === slot).title.replace(/^[ⅠⅡⅢⅣⅤⅥ\-\d.\s]+/, '');

// 왼쪽 메뉴에서 열면 보고 있는 대화로, 그 대화에 분석이 없으면 분석이 있는 대화를 고르게 한다
function blockStart() {
  if (controller) { alert('지금 작성 중인 답변이 끝난 뒤에 열어 주세요.'); return; }
  const c = current();
  if (c && (blockFrom(c) || c.blocks)) { blockOpen(c); return; }
  const can = state.chats.filter(x => blockFrom(x)).slice(0, 12);
  if (!can.length) { alert('먼저 사건기록을 넣고 조사결과보고서를 작성해 주세요. 대조표까지 나오면 사실이 블록으로 만들어져요.'); return; }
  $('blockCases').replaceChildren();
  polishAdd($('blockCases'), 'rd-note', '지금 보는 대화에는 분석한 사건이 없어요. 블록으로 만들 사건을 골라 주세요.');
  can.forEach(x => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = (String(blockFrom(x).base.overview || '').match(/사건명[ \t]*[:：][ \t]*(\S.*)/) || [])[1]?.trim() || x.title || '조사결과보고서';
    b.onclick = () => { $('blockDlg').close(); currentId = x.id; renderList(); renderMsgs(); blockOpen(x); };
    $('blockCases').appendChild(b);
  });
  blockFace(false);
  $('blockDlg').showModal();
}
const blockFace = work => { $('blockCases').hidden = work; ['blockWork', 'blockNote', 'blockEmpty', 'blockAuto', 'blockGo'].forEach(id => { $(id).hidden = !work; }); if (!work) $('blockSum').textContent = ''; };
async function blockOpen(c, plan) {
  if (controller) { alert('지금 작성 중인 답변이 끝난 뒤에 열어 주세요.'); return; }
  const bk = blockMake(c, plan);
  if (!bk?.issues.length) { alert('블록으로 만들 대조표가 없어요. 조사결과보고서를 대조표까지 먼저 작성해 주세요.'); return; }
  c.blocks = bk; save();
  const me = block = { c, bk, sources: taskSources(c, { files: [] }), sel: null, idle: [] };
  me.ix = blockIndex(bk, me.sources); me.lost = missingClaims(bk.base.purpose || '', bk.table);
  $('blockText').value = ''; $('blockShow').value = 'all';
  blockFace(true); blockPaint(me);
  $('blockDlg').showModal();
  const ctx = project(c.projectId) ? await loadProjectCtx(false).catch(() => ({ files: [] })) : { files: [] };
  if (block !== me) return;
  me.sources = taskSources(c, ctx); me.ix = blockIndex(bk, me.sources);
  me.idle = pickUnused(Object.values(bk.base), bk.issues, me.sources);
  blockPaint(me);
}

/* 넣기·빼기 */
function blockPut(me, id, zone, { at = -1, from = '' } = {}) {
  const b = me.ix.map.get(id), list = me.bk.put[zone.key] ??= [];
  if (!b) return false;
  if (zone.slot === 'statements' && b.type === 'row' && !blockSpoken(b, zone.who)) { me.say = `이 사실에는 ${zone.label}의 말이 없어 넣지 않았어요`; blockPaint(me); return false; }
  if (from && from !== zone.key) me.bk.put[from] = (me.bk.put[from] || []).filter(x => x !== id);
  const was = list.indexOf(id);
  if (was >= 0) { list.splice(was, 1); if (at > was) at--; }
  list.splice(at < 0 ? list.length : at, 0, id);
  me.say = ''; me.sel = null; save(); blockPaint(me);
  return true;
}
// 장 위에 놓은 것: 들어갈 자리가 뻔하면 넣고, 아니면 고르게 한다
function blockPutPart(me, id, slot, from = '') {
  const b = me.ix.map.get(id), zones = b ? blockHome(me.bk, me.ix, slot, b) : [];
  if (!zones.length) { me.say = slot === 'statements' ? (b?.type === 'row' ? '이 사실에는 진술요지에 넣을 말이 없어요' : '누구의 말인지 골라 "여기에 넣기"를 눌러 주세요') : '어느 쟁점인지 골라 "여기에 넣기"를 눌러 주세요'; me.sel = id; blockPaint(me); blockGoTo(slot); return; }
  zones.forEach((z, i) => blockPut(me, id, z, { from: i ? '' : from }));
}
const blockGoTo = slot => $('blockParts').children[BLOCK_SLOTS.indexOf(slot)]?.scrollIntoView?.({ block: 'start' });
function blockOut(me, id, key) { me.bk.put[key] = (me.bk.put[key] || []).filter(x => x !== id); me.say = ''; save(); blockPaint(me); }
function blockNew(me, text) {
  const b = { id: `own:${++me.bk.n}`, text: text.trim() };
  me.bk.own.push(b); me.ix = blockIndex(me.bk, me.sources);
  return b.id;
}
function blockDrag(me, el, id, from) {
  el.draggable = true;
  el.ondragstart = e => { me.drag = { id, from }; e.stopPropagation?.(); if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'copyMove'; e.dataTransfer.setData('text/plain', me.ix.map.get(id)?.text || ''); } };
  el.ondragend = () => { me.drag = null; $('blockWork').querySelectorAll('.bl-part.on, .bl-zone.on, .bl-item.on, #blockJump .on').forEach(x => x.classList.remove('on')); };
}
// 밖에서 끌고 온 글이나 파일은 받지 않는다(me.drag가 없다)
function blockDrop(me, el, fn) {
  el.ondragover = e => { if (!me.drag) return; e.preventDefault(); e.stopPropagation(); el.classList.add('on'); };
  el.ondragleave = () => el.classList.remove('on');
  el.ondrop = e => { const d = me.drag; if (!d) return; e.preventDefault(); e.stopPropagation(); me.drag = null; fn(d, e); };
}

/* 그리기. 통째로 다시 그리되, 긴 두 칸의 스크롤은 그대로 둔다 */
function blockPaint(me) {
  if (block !== me) return;
  const keep = ['blockList', 'blockParts'].map(id => [$(id), $(id).scrollTop]);
  blockPaintList(me); blockPaintParts(me); blockSum(me);
  keep.forEach(([el, top]) => { el.scrollTop = top; });
  if (me.typing) $('blockParts').querySelector('.bl-type')?.focus({ preventScroll: true });
}
const blockMini = (label, fn, name) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'room-mini'; b.textContent = label; if (name) b.setAttribute('aria-label', name); b.onclick = e => { e?.stopPropagation?.(); fn(); }; return b; };
function blockWhere(me) {
  const at = new Map();
  blockEvery(me.bk, me.ix).forEach(z => (me.bk.put[z.key] || []).forEach(id => at.set(id, new Set([...(at.get(id) || []), blockShort(z.slot)]))));
  return at;
}
function blockPaintList(me) {
  const box = $('blockList'), show = $('blockShow').value || 'all', at = blockWhere(me), all = [...me.ix.map.values()];
  box.replaceChildren();
  const groups = [
    ...me.bk.issues.filter(x => x.rows.length).map(x => [x.title, 'fact', b => b.type === 'row' && b.issue === x.id]),
    ['직접 적은 것', 'own', b => b.type === 'own'],
    ...['progress', 'purpose', 'basic', 'statements'].map(s => [blockShort(s), s, b => b.type === 'piece' && b.slot === s])
  ];
  let n = 0;
  groups.forEach(([title, kind, mine]) => {
    const list = all.filter(b => mine(b) && (show === 'all' || (show === 'left' ? !at.has(b.id) : show === kind)));
    if (!list.length) return;
    n += list.length;
    polishAdd(box, 'bl-group', title);
    list.forEach(b => box.appendChild(blockCard(me, b, at.get(b.id))));
  });
  if (!n) polishAdd(box, 'po-quiet', show === 'left' ? '모두 넣었어요' : '여기에 보일 블록이 없어요');
  if (show === 'all' && (me.lost.length || me.idle.length)) {
    polishAdd(box, 'bl-group', '빠졌을 수 있는 것');
    me.lost.forEach(t => {
      const row = polishAdd(box, 'pk-lost', '');
      polishAdd(row, '', `신고서의 ${claimLabel(t)}이(가) 대조표에 없어요`);
      row.appendChild(blockMini('직접 적기', () => { $('blockText').value = String(t).replace(/\s*\[[^\]\n]*\]/g, '').replace(BLOCK_NUM, ''); $('blockText').focus(); }));
    });
    if (me.idle.length) polishAdd(box, 'pk-idle', `한 번도 근거로 쓰이지 않은 자료: ${me.idle.join(', ')}`);
  }
}
const BLOCK_TAG = { '본인 인정': '본인 인정', '양측 일치': '양측 일치', '독립 자료': '자료로 확인', '참고인 진술': '참고인 진술', '진술 충돌': '서로 말이 다름', '한쪽 진술': '한쪽 말뿐', '자료 없음': '자료 없음' };
function blockCard(me, b, where) {
  const el = document.createElement('div'), pick = document.createElement('button'), on = me.sel === b.id;
  el.className = 'bl-card' + (on ? ' sel' : '') + (where ? ' used' : '');
  pick.type = 'button'; pick.className = 'bl-pick'; pick.setAttribute('aria-pressed', String(on));
  pick.onclick = () => { me.sel = on ? null : b.id; me.say = ''; blockPaint(me); };
  polishAdd(pick, 'bl-text', b.text);
  if (b.type === 'row') {
    const line = polishAdd(pick, 'bl-meta', ''), tag = document.createElement('span');
    tag.className = 'pk-tag' + (b.kind === '진술 충돌' || b.row.warn ? ' split' : /^확인/.test(b.row.verdict) && b.kind !== '참고인 진술' ? ' sure' : '');
    tag.textContent = BLOCK_TAG[b.kind] || b.row.verdict; line.appendChild(tag);
    b.tag.said.forEach((list, i) => list.forEach(q => polishAdd(pick, 'pk-said' + (on ? '' : ' bl-one'), `${q.by || PICK_WHO[i]} "${q.text}"${q.heard ? ' (전해 들음)' : ''}${q.src ? ` · ${q.src}` : ''}`)));
    if (b.row.warn && on) polishAdd(pick, 'po-prob', `⚠ ${b.row.warn}`);
  }
  if (where) polishAdd(pick, 'bl-where', `넣은 곳: ${[...where].join(', ')}`);
  el.appendChild(pick);
  if (b.type === 'own') {
    const foot = polishAdd(el, 'bl-foot', '');
    foot.append(blockMini('고치기', () => { me.fix = b.id; $('blockText').value = b.text; $('blockAdd').textContent = '고친 대로 바꾸기'; $('blockText').focus(); }, `${b.text} 고치기`),
      blockMini('지우기', () => {
        me.bk.own = me.bk.own.filter(x => x.id !== b.id);
        for (const k of Object.keys(me.bk.put)) me.bk.put[k] = me.bk.put[k].filter(x => x !== b.id);
        if (me.fix === b.id) blockFixEnd(me);
        me.ix = blockIndex(me.bk, me.sources); save(); blockPaint(me);
      }, `${b.text} 지우기`));
  }
  blockDrag(me, el, b.id, '');
  return el;
}
function blockFixEnd(me) { me.fix = null; $('blockText').value = ''; $('blockAdd').textContent = '블록 더하기'; }
function blockPaintParts(me) {
  const box = $('blockParts'), jump = $('blockJump');
  box.replaceChildren(); jump.replaceChildren();
  box.classList.toggle('picking', Boolean(me.sel));
  BLOCK_SLOTS.forEach(slot => {
    const part = document.createElement('section'), top = polishAdd(part, 'bl-top', ''), h = document.createElement('h3'), zones = blockZones(me.bk, me.ix, slot);
    part.className = 'bl-part'; h.textContent = POLISH_PARTS.find(p => p.slot === slot).title; top.appendChild(h);
    const count = zones.reduce((n, z) => n + (me.bk.put[z.key] || []).filter(id => me.ix.map.has(id)).length, 0), go = document.createElement('button');
    polishAdd(top, 'bl-count', String(count));
    // 위쪽 이름표: 누르면 그 칸으로 가고, 멀리 끌고 가지 않아도 여기에 놓으면 들어간다
    go.type = 'button'; go.textContent = `${blockShort(slot)} ${count}`; go.title = '누르면 이 칸으로 가요. 블록을 여기에 놓아도 돼요';
    go.onclick = () => blockGoTo(slot);
    blockDrop(me, go, d => blockPutPart(me, d.id, slot, d.from)); jump.appendChild(go);
    blockDrop(me, part, d => blockPutPart(me, d.id, slot, d.from));
    zones.forEach(z => part.appendChild(blockZoneEl(me, z)));
    if (slot === 'facts') {
      const foot = polishAdd(part, 'bl-foot', '');
      foot.appendChild(blockMini('쟁점 더하기', () => {
        const x = { id: `M${++me.bk.n}`, title: '', own: true, rows: [], dir: '' };
        me.bk.issues.push(x); save(); blockPaint(me);
        [...$('blockParts').querySelectorAll('.pk-title')].find(i => !i.value)?.focus();
      }));
    }
    box.appendChild(part);
  });
}
function blockZoneEl(me, z) {
  const el = document.createElement('div'), x = z.issue;
  el.className = 'bl-zone';
  if (z.label || x) {
    const top = polishAdd(el, 'pk-top', '');
    if (x && z.slot === 'facts') {
      const name = document.createElement('input');
      name.type = 'text'; name.className = 'pk-title'; name.value = x.title; name.placeholder = '쟁점 이름'; name.setAttribute('aria-label', '쟁점 이름');
      name.oninput = () => { x.title = name.value; save(); };
      name.onchange = () => blockPaint(me);
      top.appendChild(name);
      if (x.own) top.appendChild(blockMini('쟁점 지우기', () => {
        me.bk.issues = me.bk.issues.filter(y => y !== x); delete me.bk.put[`facts:${x.id}`]; delete me.bk.put[`conclusion:${x.id}`]; save(); blockPaint(me);
      }));
    } else polishAdd(top, 'bl-label', z.label || '직접 적은 쟁점');
    if (x && z.slot === 'conclusion') {
      const dir = document.createElement('select');
      dir.setAttribute('aria-label', `${x.title || '쟁점'} 결론 방향`);
      [['', '결론 방향 고르기'], ...Object.entries(PICK_DIR).map(([k, v]) => [k, v[0]])].forEach(([v, label]) => { const o = document.createElement('option'); o.value = v; o.textContent = label; dir.appendChild(o); });
      dir.value = x.dir || '';
      dir.onchange = () => { x.dir = dir.value; save(); blockSum(me); };
      top.appendChild(dir);
    }
  }
  let ids = (me.bk.put[z.key] || []).filter(id => me.ix.map.has(id));
  const day = id => blockDate(me.ix.map.get(id).text, me.ix.year).key ?? Infinity;
  if (z.slot === 'progress') ids = [...ids].sort((a, b) => day(a) - day(b) || ids.indexOf(a) - ids.indexOf(b));  // 보고서에도 날짜 순으로 들어간다
  ids.forEach(id => el.appendChild(blockItem(me, z, id)));
  if (!ids.length) polishAdd(el, 'bl-hole', '여기에 놓기');
  const foot = polishAdd(el, 'bl-foot', '');
  if (me.typing === z.key) foot.appendChild(blockType(me, z));
  else {
    if (me.sel) { const b = blockMini('여기에 넣기', () => blockPut(me, me.sel, z)); b.classList.add('bl-here'); foot.appendChild(b); }
    foot.appendChild(blockMini('직접 적기', () => { me.typing = z.key; blockPaint(me); }, `${z.label || blockShort(z.slot)}에 직접 적기`));
  }
  blockDrop(me, el, d => blockPut(me, d.id, z, { from: d.from }));
  return el;
}
function blockItem(me, z, id) {
  const b = me.ix.map.get(id), el = document.createElement('div'), mid = document.createElement('div'), note = blockNote(b, z, me.ix.year);
  el.className = 'bl-item'; mid.className = 'bl-mid';
  polishAdd(mid, 'bl-text', b.text);
  if (note) polishAdd(mid, /^⚠/.test(note) ? 'po-prob' : 'bl-where', note);
  el.append(mid, blockMini('빼기', () => blockOut(me, id, z.key), `${b.text} 빼기`));
  blockDrag(me, el, id, z.key);
  // 놓인 블록의 위쪽 절반에 놓으면 그 앞에, 아래쪽 절반이면 그 뒤에
  blockDrop(me, el, (d, e) => {
    const r = el.getBoundingClientRect(), list = me.bk.put[z.key] || [];
    blockPut(me, d.id, z, { from: d.from, at: list.indexOf(id) + (e.clientY > r.top + r.height / 2 ? 1 : 0) });
  });
  return el;
}
// 그 자리에서 바로 적기. Enter로 넣고 이어서 적는다
function blockType(me, z) {
  const a = document.createElement('input');
  let done = false;
  a.type = 'text'; a.className = 'bl-type'; a.placeholder = '대충 적고 Enter'; a.setAttribute('aria-label', '직접 적기');
  const put = stay => {
    if (done) return;
    done = true; me.typing = stay ? z.key : null;
    if (!a.value.trim() || !blockPut(me, blockNew(me, a.value), z)) { me.typing = null; blockPaint(me); }
  };
  a.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); put(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done = true; me.typing = null; blockPaint(me); } };
  a.onblur = () => put(false);
  return a;
}
function blockSum(me) {
  const at = blockWhere(me), all = [...me.ix.map.values()], left = all.filter(b => !at.has(b.id)), split = left.filter(b => b.kind === '진술 충돌').length;
  const open = me.bk.issues.filter(x => !x.dir && ((me.bk.put[`facts:${x.id}`] || []).length || (me.bk.put[`conclusion:${x.id}`] || []).length)).length;
  $('blockSum').textContent = me.say || [`넣음 ${all.length - left.length}`, `안 넣음 ${left.length}${split ? ` (서로 말이 다른 것 ${split})` : ''}`, open ? `결론 방향을 안 고른 쟁점 ${open}` : ''].filter(Boolean).join(' · ');
}
function blockAddText() {
  const me = block, t = $('blockText').value.trim();
  if (!me || !t) { $('blockText').focus(); return; }
  const was = me.fix && me.bk.own.find(b => b.id === me.fix);
  if (was) { was.text = t; me.ix = blockIndex(me.bk, me.sources); } else me.sel = blockNew(me, t);  // 바로 칸을 고를 수 있게 골라 둔다
  blockFixEnd(me); me.say = was ? '' : '넣을 칸의 "여기에 넣기"를 누르거나 끌어다 놓으세요';
  save(); blockPaint(me);
}
async function blockDone() {
  const { c, bk, sources, ix } = block, d = blockDrafts(bk, sources, ix);
  if (!BLOCK_SLOTS.some(s => (d[s] || '').trim())) { alert('보고서에 넣을 블록을 하나 이상 놓아 주세요.'); return; }
  await pickFinish(c, bk.base, d, $('blockDlg'), BLOCK_SLOTS.find(s => /^(?:[가-하]\.\s*)?▸/m.test(d[s])) || 'purpose');
}

if (typeof document !== 'undefined' && document.getElementById('blockDlg')) {
  $('openBlock').onclick = blockStart;
  $('blockGo').onclick = blockDone;
  $('blockClose').onclick = () => $('blockDlg').close();
  $('blockAdd').onclick = blockAddText;
  $('blockText').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); blockAddText(); } };
  $('blockShow').onchange = () => { if (block) blockPaint(block); };
  $('blockEmpty').onclick = () => { if (!block || !confirm('넣어 둔 블록을 모두 뺄까요? 왼쪽 목록에는 그대로 남아요.')) return; blockReset(block.bk, { empty: true }); save(); blockPaint(block); };
  $('blockAuto').onclick = () => { if (!block || !confirm('처음 배치로 되돌릴까요? 직접 적은 블록은 있던 자리에 남아요.')) return; blockReset(block.bk); save(); blockPaint(block); };
  $('blockDlg').addEventListener('close', () => { block = null; $('blockAdd').textContent = '블록 더하기'; });
}
