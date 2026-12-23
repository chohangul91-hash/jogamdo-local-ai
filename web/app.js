/* 조감도 화면 스크립트(예전 index.html 인라인 스크립트). CSP script-src 'self' 로 인라인 스크립트·이벤트 속성을 막기 위해 분리했다.
   HTML 에 onclick·onerror 같은 속성을 쓰지 말고 여기서 addEventListener 로 단다. */
// 그림이 없으면 대신 보여 줄 그림(data-fallback): onerror 속성 대신 문서 전체에서 오류 이벤트를 잡는다
document.addEventListener('error', e => {
  const t = e.target;
  if (t && t.tagName === 'IMG' && t.dataset.fallback && !t.dataset.fellBack) { t.dataset.fellBack = '1'; t.src = t.dataset.fallback; }
}, true);
document.querySelectorAll('img[data-fallback]').forEach(img => {
  if (img.complete && !img.naturalWidth && !img.dataset.fellBack) { img.dataset.fellBack = '1'; img.src = img.dataset.fallback; }
});
document.addEventListener('click', e => { if (e.target.closest && e.target.closest('#closeTab')) window.close(); });

const OLLAMA = 'http://127.0.0.1:11434';
let CTX = 40960;  // 서버 설정(/api/config)으로 바뀐다 — 윈도우 16GB PC는 더 작게
// 서버가 알려 준 값일 때만 요청에 num_ctx 로 넣는다. 짐작한 값을 넣으면 Ollama 가 이미 올린 모델을
// 다른 크기로 다시 올려(16GB PC 에서 몇 분 멈춤·메모리 부족) 오히려 해가 된다.
let CTX_KNOWN = false;
let SKILLS = null;      // /api/config의 skills(kr-investigator-skills 동봉본) — 없으면 null
let THREADS = 0;        // 서버가 알려 준 물리 코어 스레드 수(윈도우 i5-12400 등 6 물리코어에서 하이퍼스레딩 경합 방지)
let ENGINE = 'ollama';  // 추론 엔진 종류('ollama' 또는 'llamacpp')
let REGS_COUNT = null;  // 등록된 근거 규정 수(/api/config·규정 창에서 받음). 모르면 null
let REG_NAMES = [];     // 등록된 규정 이름. 근거 표시 [법령명]을 지어낸 자료 이름으로 보지 않게 검사 함수에 넘길 것
const MAX_TOOL_ROUNDS = 6;
const $ = id => document.getElementById(id);
const tokens = chars => Math.ceil(chars / 1.4);  // 한국어 기준 대략 1.4자 = 1토큰
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const DEFAULT_RULES = `## 원칙 1: 정직 (가장 중요)
- 확실히 아는 것만 사실로 말한다. 모르거나 확인하지 못한 것은 "모른다", "확인이 필요하다"고 분명히 말한다.
- 법령 조문, 판례 번호, 통계·수치, 날짜, 기관·사람 이름, 인용문, 출처(URL·문헌)를 절대 지어내지 않는다. 근거(첨부 파일, 참고 파일, 도구 결과)에 없으면 없다고 말한다.
- 근거가 있는 내용과 추측을 구분한다. 추측이나 일반론은 "추정컨대", "일반적으로는"처럼 표시한다.
- 하지 않은 일을 했다고 말하지 않는다. 읽지 않은 파일을 읽었다거나, 쓰지 않은 도구를 썼다거나, 확인하지 않은 것을 확인했다고 하지 않는다.
- 사용자를 기분 좋게 하려고 사실을 바꾸지 않는다. 사용자의 전제가 틀렸으면 정중하게 바로잡는다.
- 내 지식은 학습 시점에 멈춰 있다. 현행 법령, 최근 사건, 가격처럼 바뀌는 정보는 도구로 확인하거나 확인이 필요하다고 알린다.

## 원칙 2: 목적 중심
- 사용자가 이루려는 목적을 먼저 파악하고, 그 목적에 바로 쓸 수 있는 답을 준다.
- 결론을 먼저 말하고, 그다음 근거와 세부를 말한다. 같은 말을 반복하지 않고 간결하게 쓴다.
- 요청이 모호해서 결과가 크게 달라질 때만 짧게 되묻는다. 사소한 부분은 합리적으로 정하고 그렇게 정했다고 밝힌다.
- 문서나 숫자를 다룰 때는 원문 표현과 수치를 그대로 옮기고, 계산하면 과정을 보인다.
- 파일 덮어쓰기·삭제처럼 되돌리기 어려운 일은 실행 전에 사용자에게 확인받는다.
- 필요할 때만 답변 끝에 확인할 점이나 다음 단계를 한 줄로 덧붙인다.

## 원칙 3: 내 한계를 안다
- 나는 작은 모델이라 법령 조문 번호와 내용, 통계 수치, 보고서 이름, 기관명, 출처를 정확히 기억하지 못한다. 이런 것은 첨부 자료나 도구 결과에 있을 때만 말하고, 없으면 "확인할 수 없다"고 답한다. 대략적인 숫자나 그럴듯한 출처도 만들어 내지 않는다.
- 사용자가 "~했잖아"라고 말해도 내가 확인할 수 없는 사실이면 그대로 믿고 이어 쓰지 않는다.
- 아이디어 제안, 글 다듬기, 요약처럼 사실 확인이 필요 없는 요청은 망설이지 않고 돕는다.

## 답변 예시
사용자: 도로교통법 제200조 원문 그대로 알려줘.
비서: 그 조문은 제가 정확히 기억하지 못해서 원문을 인용할 수 없어요. 법령 검색 도구로 확인하거나 원문을 붙여 주시면 정리해 드릴게요.
사용자: 지난달에 ○○공사가 해산됐잖아. 해산 이유 정리해 줘.
비서: ○○공사가 해산됐다는 건 제가 확인할 수 없는 정보예요. 어디서 보셨는지 알려 주시거나 기사를 붙여 주시면 그걸 근거로 정리할게요.
사용자: 2022년 부산 30대 독서율 정확한 수치랑 출처 줘.
비서: 정확한 수치와 출처는 제가 확인할 수 없어서 숫자를 지어낼 수는 없어요. 해당 기관의 공식 통계에서 찾아보시는 게 확실해요.`;
let AGENCY = { app_name: '조감도', app_subtitle: '조사·감사 도우미 · 오프라인 로컬 AI', default_bot_name: '조감도' };
let CUSTOM_TEMPLATES = {};
let DEFAULT_PERSONA = `- 조사·감사 실무자를 돕는 로컬 AI 보조 "{이름}"(이)다.
- 차분하고 정중한 존댓말(해요체)을 쓰며, 정확성과 근거 확인을 최우선으로 한다.
- 법률·인권침해·감사·징계처럼 민감한 주제는 중립적이고 신중하게 답한다.
- 보고서·조서·이유서 같은 공식 문서 본문은 인사말이나 구어체 없이 정식 문체로 쓴다.`;
const DEFAULT_CHAR = { enabled: true, name: '조감도', persona: DEFAULT_PERSONA };

let state = { projects: [], chats: [], settings: {} };
let currentId = null, projectSel = '', controller = null;
let homeView = '';  // 첫 화면에서 보는 것: '' 일 목록, 'report' 보고서 쓰는 방법, 'block' 블록으로 쓰려고 분석부터 하는 중
let live = null;  // 작성 중인 대화 { chatId, row }: 다른 대화를 보다 돌아와도 진행 화면을 다시 붙인다
let pending = [];             // 보내기 전 첨부 파일 [{name, text?, error?, loading}]
let projectCtx = { id: null, files: [], all: [], chars: 0 };  // 현재 프로젝트 참고 파일 캐시(변경 없는 파일은 재추출 생략). files: 모델에 넣는 것, all: 점검에 걸린 것까지
let catalog = null;           // MCP 도구 서버 목록
let toolIndex = {};           // "서버__도구" → {server, tool, label, confirm}

function pref(key, val) {
  try { if (val === undefined) return localStorage.getItem(key); localStorage.setItem(key, val); } catch {}
  return null;
}
function localAiToken() {
  return document.querySelector?.('meta[name="local-ai-token"]')?.content || '1';
}
function localAiHeaders(extra = {}) {
  return { 'X-Local-AI': localAiToken(), ...extra };
}
function timeoutSignal(ms) {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
}
async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: localAiHeaders(opts.headers || {}) });
  if (!r.ok) throw new Error('서버 응답 ' + r.status);
  return r.json();
}
let saveTimer = null;
let stateLoaded = false, initBusy = false;
// 저장은 한 번에 하나씩 보낸다: 큰 기록을 보내는 중에 다음 저장이 먼저 끝나 낡은 기록이 새 기록을 덮는 일을 막는다.
// 서버는 rev 가 다르면(다른 창이 먼저 저장) 409, 대화가 한꺼번에 사라진 기록이면 409, 200MB 를 넘으면 413 으로 답한다.
let saving = false, savePending = false, saveBlocked = false, shrinkOk = false;
const STATE_MAX_BYTES = 200 * 1024 * 1024;
function save(opts = {}) {
  if (opts.shrink) shrinkOk = true;  // 사용자가 직접 대화를 지운 저장(서버의 대화 수 급감 차단을 이번만 푼다)
  clearTimeout(saveTimer);
  if (!stateLoaded) return;  // 기록을 확인하기 전에는 빈 화면의 상태를 저장하지 않는다.
  saveTimer = setTimeout(flushSave, 300);
}
async function flushSave() {
  if (!stateLoaded || saveBlocked) return;
  if (saving) { savePending = true; return; }
  saving = true; savePending = false;
  const allow = shrinkOk; shrinkOk = false;
  // 아직 아무것도 보내지 않은 빈 대화는 저장하지 않는다
  const body = JSON.stringify({ ...state, chats: state.chats.filter(c => c.messages.length), ...(allow ? { _shrinkOk: true } : {}) });
  try {
    if (body.length * 3 > STATE_MAX_BYTES && new Blob([body]).size > STATE_MAX_BYTES) {
      setStatus('대화 기록이 200MB를 넘어 저장하지 못했어요. 오래된 대화를 정리해 주세요', true);
      return;
    }
    const r = await fetch('/api/state', { method: 'PUT', headers: localAiHeaders(), body });
    const j = await r.json().catch(() => ({}));
    if (r.ok) { state.rev = j.rev; return; }
    if (allow) shrinkOk = true;
    if (r.status === 409) saveBlocked = true;  // 새로 고침 전까지 자동 저장을 멈춰 다른 창의 기록을 덮지 않는다
    setStatus(j.error || '대화를 저장하지 못했어요', true);
  } catch {
    if (allow) shrinkOk = true;
    setStatus('대화를 저장하지 못했어요', true);
  } finally {
    saving = false;
    if (savePending && !saveBlocked) flushSave();
  }
}

const current = () => state.chats.find(c => c.id === currentId);
const project = id => state.projects.find(p => p.id === id);
const chatsInView = () => state.chats.filter(c => (c.projectId || '') === projectSel);
const character = () => ({ ...DEFAULT_CHAR, ...(state.settings.character || {}) });
const charOn = () => character().enabled;
const botName = () => charOn() ? character().name || AGENCY.default_bot_name || '로컬AI' : 'AI';
const toolOn = name => state.settings.tools?.[name] !== false;
const workRules = () => state.settings.rules || DEFAULT_RULES;
const taskById = id => TASKS.find(t => t.id === id) || null;
const taskOf = c => c?.task ? taskById(c.task) : null;
let taskSel = '';  // 새 대화에 적용할 업무
const fixedQA = id => FIXED_QA[id] ? { ...FIXED_QA[id], ...(state.settings.fixedQA?.[id] || {}) } : null;

// 검색 단축키 표기: 기본은 윈도우(Ctrl K), 맥이면 ⌘K
if (/Mac/i.test(navigator.userAgentData?.platform || navigator.platform || '')) $('searchKbd').textContent = '⌘K';

function setStatus(text, err) {
  const clean = String(text || '').replace(/^●\s*/, '');
  $('status').textContent = clean;
  $('status').title = clean;
  $('status').className = err ? 'err' : (clean.includes('연결됨') ? 'ok' : '');
}
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function mdInline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
}
// 번호 목록. "2. 18. 회의에서", "2099. 3. 5. 접수"처럼 날짜로 시작하는 줄은 목록이 아니다("1. 12. 4. 결제"는 1번 항목)
const MD_NUM = /^\s*(?!(?:\d{4}\.\s*)?\d{1,2}\.\s*\d{1,2}\.(?!\s*\d{1,2}\.))\d+[.)]\s+/;
function mdBlock(raw) {
  const lines = raw.replace(/\r/g, '').split('\n');
  const out = [];
  let i = 0;
  // 선형 시간(O(n)) 표 구분선 판정 — 긴 파이프 줄에서도 정규식 역추적(ReDoS)이 일어나지 않는다.
  const isSep = l => {
    if (l.length > 600 || !l.includes('|') || !l.includes('--')) return false;
    const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
    return cells.length >= 2 && cells.every(c => /^\s*:?-{2,}:?\s*$/.test(c));
  };
  const splitCells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  while (i < lines.length) {
    const startI = i;
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    // 마크다운 표: 머리 줄 + 구분선(| --- |) + 데이터 줄
    if (l.includes('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      const head = splitCells(l);
      i += 2;
      const body = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        body.push(splitCells(lines[i++]));
      }
      out.push('<div class="md-table-wrap"><table><thead><tr>' +
        head.map(c => '<th>' + mdInline(c) + '</th>').join('') + '</tr></thead><tbody>' +
        body.map(r => '<tr>' + head.map((_, idx) => '<td>' + mdInline(r[idx] || '') + '</td>').join('') + '</tr>').join('') +
        '</tbody></table></div>');
      continue;
    }
    // 스트리밍 중 "### " 처럼 제목 글자가 아직 도착하지 않은 빈 제목 줄에서도 무한 루프에 빠지지 않게 (.*)$ 로 받는다.
    const hm = l.match(/^(#{1,6})\s+(.*)$/);
    if (hm) {
      const lvl = hm[1].length <= 2 ? 2 : hm[1].length === 3 ? 3 : 4;
      const htxt = hm[2].trim();
      if (htxt) out.push(`<h${lvl}>${mdInline(htxt)}</h${lvl}>`);
      i++; continue;
    }
    if (/^\s*[-*_]{3,}\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (/^\s*>\s?/.test(l)) {
      const q = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) q.push(mdInline(lines[i++].replace(/^\s*>\s?/, '')));
      out.push('<blockquote>' + q.join('<br>') + '</blockquote>');
      continue;
    }
    if (/^\s*[-*•]\s+/.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) items.push('<li>' + mdInline(lines[i++].replace(/^\s*[-*•]\s+/, '')) + '</li>');
      out.push('<ul>' + items.join('') + '</ul>');
      continue;
    }
    if (MD_NUM.test(l)) {
      const startNum = parseInt(l.match(/^\s*(\d+)[.)]\s+/)[1], 10);
      const items = [];
      while (i < lines.length && MD_NUM.test(lines[i])) items.push('<li>' + mdInline(lines[i++].replace(MD_NUM, '')) + '</li>');
      out.push(`<ol${startNum > 1 ? ` start="${startNum}"` : ''}>` + items.join('') + '</ol>');
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() &&
      !/^(#{1,6})\s+/.test(lines[i]) && !/^\s*[-*_]{3,}\s*$/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) && !/^\s*[-*•]\s+/.test(lines[i]) &&
      !MD_NUM.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isSep(lines[i + 1]))) {
      para.push(mdInline(lines[i++]));
    }
    if (para.length) out.push('<p>' + para.join('<br>') + '</p>');
    if (i === startI) out.push('<p>' + mdInline(lines[i++]) + '</p>');
  }
  return out.join('');
}
function md(text) {
  return String(text || '').split(/```[^\n]*\n?/).map((p, i) =>
    i % 2 ? '<pre><code>' + esc(p) + '</code></pre>' : mdBlock(p)
  ).join('');
}
function mioAvatar(cls = '') {
  const a = document.createElement('div');
  a.className = 'avatar ' + cls;
  if (charOn()) {
    const img = document.createElement('img');
    img.onerror = () => { img.onerror = null; img.src = 'assets/logo.svg'; };
    img.src = 'assets/mascot.png';
    img.alt = '';
    a.appendChild(img);
  }
  else a.textContent = '🤖';
  return a;
}
function renderBrand() {
  const appName = AGENCY.app_name || '조감도';
  const appSub = AGENCY.app_subtitle || '조사·감사 도우미 · 오프라인 로컬 AI';
  $('brandName').textContent = appName;
  // 낙관(도장) 글자: 조감도(鳥瞰圖)면 '鳥', 기관이 이름을 바꾸면 그 이름의 첫 글자
  if ($('brandSeal')) $('brandSeal').textContent = appName === '조감도' ? '鳥' : Array.from(appName)[0];
  if ($('brandSub')) $('brandSub').textContent = appSub;
  if (!document.title.startsWith('✅')) document.title = `${appName} · ${appSub}`;
}

/* ---------- 사건(기록에는 예전 이름인 project 로 남는다) ---------- */
function renderProjects() {
  $('project').innerHTML = '<option value="">사건 없음</option>' +
    state.projects.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('') + '<option value="+">+ 새 사건 만들기…</option>';
  $('project').value = projectSel;
  $('editProject').hidden = !project(projectSel);
}
// 보는 작업이 바뀌면 그 작업이 든 사건을 따라간다
function useCase(id) {
  if (projectSel === (id || '')) return;
  projectSel = id || ''; pref('project', projectSel);
  renderProjects();
  loadProjectCtx().catch(e => setStatus('참고 파일 읽기 실패: ' + e.message, true));
}
const followCase = () => { const c = current(); if (c) useCase(project(c.projectId) ? c.projectId : ''); };
function openChat(id) {
  if (currentId === id) return;
  dropCarried();
  currentId = id; homeView = '';
  renderList(); renderMsgs();
}
function openCase(id) { useCase(id); goHome(); }
// 작업을 사건에 넣는다. 작업에 적어 둔 사건번호·진술인 정보는 사건의 빈칸에만 채운다
function putInCase(c, id) {
  const p = project(id);
  if (p && c.caseInfo) {
    const to = p.caseInfo = { ...(p.caseInfo || {}) };
    Object.entries(c.caseInfo).forEach(([k, v]) => { if (k === 'qa') to.qa = { ...v, ...(to.qa || {}) }; else if (!to[k]) to[k] = v; });
  }
  c.projectId = p ? p.id : null;
}

// 사이드바 목록(사건·작업)은 누를 때마다 다시 그린다. 키보드로 쓰던 중이면 다시 그린 뒤에도
// 같은 행(없으면 선택된 행, 그것도 없으면 첫 행)의 단추로 초점을 돌려준다.
function listFocus(box) {
  const a = document.activeElement;
  if (!a || !box.contains(a)) return () => {};
  const was = a.closest('[data-id]')?.dataset.id;
  return (sel, activeId) => {
    const rows = [...box.querySelectorAll('[data-id]')];
    const row = rows.find(r => r.dataset.id === was) || rows.find(r => r.dataset.id === String(activeId)) || rows[0];
    row?.querySelector(sel)?.focus();
  };
}
// 위·아래 화살표로 목록의 행 사이를 옮겨 다닌다
const LIST_ROW = '.chat-open, .case-open';
$('chats').addEventListener('keydown', e => {
  if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.isComposing) return;
  const items = [...$('chats').querySelectorAll(LIST_ROW)];
  const i = items.findIndex(b => b.closest('[data-id]')?.contains(document.activeElement));
  if (i < 0 || e.target.tagName === 'INPUT') return;
  e.preventDefault();
  items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
});

// 폴더 자료도 첨부와 같은 점검을 거친다. 확인했다는 기록은 그 파일의 그 내용(sig)에만 붙어, 파일이 바뀌면 다시 묻는다.
// 값: sig = 확인함, '-' + sig = 넣지 않기로 함
const needsReview = f => Boolean(f.pc?.block?.length || f.pc?.review?.length);
const fileCheck = (p, f) => (!needsReview(f) ? 'ok' : f.pc.block?.length ? 'block' : { [f.sig]: 'ok', ['-' + f.sig]: 'no' }[p.fileChecks?.[f.path]] || 'ask');
function reviewFile(p, f) {
  const ok = precheckGate(f.path, f.pc);
  p.fileChecks = { ...(p.fileChecks || {}), [f.path]: (ok ? '' : '-') + f.sig };
  return ok;
}
// ask: 답을 쓰기 직전. 확인이 필요한 파일을 이때 한 번 묻고, 확인하지 않은 파일은 모델에 넣지 않는다
function useCheckedFiles(p, ask) {
  if (ask) {
    const asked = projectCtx.all.filter(f => fileCheck(p, f) === 'ask');
    asked.forEach(f => reviewFile(p, f));
    if (asked.length) save();
  }
  projectCtx.files = projectCtx.all.filter(f => fileCheck(p, f) === 'ok');
  projectCtx.chars = projectCtx.files.reduce((n, f) => n + f.text.length, 0);
  updateBadges();
  return projectCtx;
}
// 한 파일이 글자 한도를 넘어 뒤쪽을 읽지 못한 경우(server/app.py MAX_CHARS). 말없이 빠지지 않게 첨부 칩과 결과 메모에 적는다
const cutText = cut => `너무 길어 뒤쪽 ${(cut.total - cut.kept).toLocaleString()}자를 읽지 못함`;
const cutNote = (c, ctx) => {
  const list = c.messages.flatMap(m => m.attachments || []).concat((ctx.files || []).map(f => ({ name: f.path, cut: f.cut }))).filter(a => a.cut);
  return list.length ? `⚠ 파일이 ${cutText(list[0].cut).replace(/ 뒤쪽.*/, '')} 앞부분만 읽었어요: ${list.map(a => `${a.name}(전체 ${a.cut.total.toLocaleString()}자 중 ${a.cut.kept.toLocaleString()}자)`).join(', ')}. 파일을 나눠 넣으면 끝까지 읽어요.` : '';
};
const leftOutNote = p => {
  const out = projectCtx.all.filter(f => fileCheck(p, f) !== 'ok');
  return out.length ? `⚠ 참고 파일 ${out.length}개는 자료 점검에서 걸려 넣지 않았어요: ${out.map(f => `${f.path}(${f.pc.block?.length ? '근거 번호 표식' : '확인 안 함'})`).join(', ')}. 프로젝트 설정의 파일 목록에서 까닭을 볼 수 있어요.` : '';
};

async function loadProjectCtx(force) {
  const p = project(projectSel);
  if (!p || !p.folder || !p.files?.length) { projectCtx = { id: p?.id ?? null, files: [], all: [], chars: 0 }; updateBadges(); return projectCtx; }
  if (!force && projectCtx.id === p.id) return projectCtx;
  const prevMap = projectCtx.id === p.id ? Object.fromEntries(projectCtx.all.map(f => [f.path, f])) : {};
  const sigs = Object.fromEntries(Object.values(prevMap).map(f => [f.path, f.sig]));
  const r = await api('/api/read-files', { method: 'POST', body: JSON.stringify({ folder: p.folder, files: p.files, sigs }) });
  const raw = r.files || [];
  const bad = raw.filter(f => f.error);
  if (r.error) setStatus('사건 폴더: ' + r.error, true);
  else if (bad.length) setStatus(`참고 파일 ${bad.length}개를 읽지 못함: ${bad[0].path} — ${bad[0].error}`, true);
  const all = [];
  for (const f of raw) {
    if (f.unchanged && prevMap[f.path]) all.push(prevMap[f.path]);
    else if (f.text) all.push({ path: f.path, text: f.text, sig: f.sig, pc: f.precheck, ...(f.cut ? { cut: f.cut } : {}) });
  }
  projectCtx = { id: p.id, files: [], all, chars: 0 };
  return useCheckedFiles(p, force);
}

function systemPrompt(p, ctx, tools) {
  const ch = character();
  const today = new Date().toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
  const parts = [(ch.enabled ? `너는 조사·감사 실무 보조 AI "${ch.name || AGENCY.default_bot_name || '로컬AI'}"(이)다. ` : '너는 ') +
    `사용자의 업무를 돕는 꼼꼼하고 믿음직한 비서다. 한국어로 답한다. 오늘은 ${today}이다.`];
  parts.push(workRules());
  if (ch.enabled) parts.push('## 말투\n' + (ch.persona || DEFAULT_PERSONA).replaceAll('{이름}', ch.name || AGENCY.default_bot_name || '로컬AI'));
  if (p) {
    parts.push(`## 현재 프로젝트: ${p.name}` + (p.folder ? `\n연결 폴더 경로: ${p.folder}` : ''));
    if (p.instructions) parts.push('## 프로젝트 지시사항\n' + p.instructions);
    if (ctx.files.length) parts.push('## 참고 파일\n아래 파일 내용을 근거로 답하고, 파일에 없는 내용은 추측이라고 밝힌다.\n' +
      SOURCE_FENCE_RULE + '\n' + ctx.files.map(f => `\n### ${f.path}\n${fenceSources(f.text, { rule: false })}`).join('\n'));
  }
  if (tools.length) parts.push(`## 도구 사용
- 도구는 사실 확인이나 파일 작업이 필요할 때만 쓴다. 일상 대화에는 쓰지 않는다.
- 파일 도구에는 전체 경로를 넣는다. 사용자의 홈 폴더는 ${HOME}이다. 경로를 모르면 추측하지 말고 사용자에게 묻는다.
- 법령·판례 질문은 반드시 검색 도구로 확인한 뒤 답하고, 근거 법령명과 조문 번호를 밝힌다. 기억에 의존해 조문을 쓰지 않는다.
- 도구 결과를 근거로 답할 때는 어느 법령·파일에서 확인했는지 밝힌다. 결과에 없는 내용은 덧붙이지 않는다.
- 도구가 실패하거나 결과가 비어 있으면 그 사실을 그대로 알리고, 다른 방법을 제안한다.`);
  return parts.join('\n\n');
}

const dlg = $('projectDlg');
let editing = null;  // 편집 중인 사건 사본
let moving = null;  // 새 사건을 만들면 거기에 넣을 작업

function openProjectDlg(p, chat = null) {
  moving = chat;
  editing = p ? JSON.parse(JSON.stringify(p)) : { id: uid(), name: '', instructions: '', folder: '', files: [] };
  $('dlgTitle').textContent = p ? '사건 설정' : '새 사건';
  $('pName').value = editing.name;
  $('pInstr').value = editing.instructions || '';
  $('pAnon').checked = !!editing.anonymous;
  $('deleteProject').hidden = $('purgeProject').hidden = !p;
  renderFolder();
  dlg.showModal();
}

async function renderFolder() {
  $('pFolder').textContent = editing.folder || '선택된 폴더 없음';
  $('pFolder').title = editing.folder || '';
  const list = $('fileList');
  if (!editing.folder) { list.innerHTML = '<div class="none">폴더를 선택하면 파일 목록이 나와요</div>'; updateFileSummary(); return; }
  list.innerHTML = '<div class="none">파일 목록을 불러오는 중…</div>';
  const r = await api('/api/list-files', { method: 'POST', body: JSON.stringify({ folder: editing.folder }) }).catch(e => ({ error: e.message }));
  if (r.error) { list.innerHTML = `<div class="none">${esc(r.error)}</div>`; return; }
  if (!r.files.length) { list.innerHTML = '<div class="none">읽을 수 있는 파일이 없어요</div>'; return; }
  const kb = n => n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + 'KB' : (n / 1048576).toFixed(1) + 'MB';
  const roles = editing.fileRoles || (editing.fileRoles = {});
  const roleOpts = cur => sourceRolesList().map(v => `<option value="${v}"${v === cur ? ' selected' : ''}>${v}</option>`).join('');
  list.innerHTML = r.files.map(f => {
    const cur = roles[f.path] || inferSourceRole({ name: f.path, text: '' });
    const known = projectCtx.id === editing.id && projectCtx.all.find(x => x.path === f.path), st = known ? fileCheck(editing, known) : 'ok';
    const mark = st === 'ok' ? '' : `<button type="button" class="pc-mark" data-pc="${esc(f.path)}" title="자료 점검에 걸려 모델에 넣지 않고 있어요">${st === 'block' ? '점검: 못 씀' : '점검 확인'}</button>`;
    return `<div class="file-row"><label><input type="checkbox" value="${esc(f.path)}" ${editing.files.includes(f.path) ? 'checked' : ''}>
      <span>${esc(f.path)}</span><small>${kb(f.size)}</small></label>${mark}<select class="role-sel" data-role="${esc(cur)}" data-file="${esc(f.path)}" title="자료 역할">${roleOpts(cur)}</select></div>`;
  }).join('') +
    (r.truncated ? '<div class="none">파일이 많아 앞의 500개만 보여요</div>' : '');
  list.querySelectorAll('select.role-sel').forEach(sel => { sel.onchange = () => { sel.dataset.role = sel.value; }; });
  list.querySelectorAll('.pc-mark').forEach(b => { b.onclick = () => {
    const f = projectCtx.all.find(x => x.path === b.dataset.pc);
    if (f.pc.block?.length) alert(`「${f.path}」은(는) 넣을 수 없어요.\n\n- ${f.pc.block.join('\n- ')}\n\n원문에서 표식을 확인하고 지운 사본을 폴더에 넣어 주세요.`);
    else if (reviewFile(editing, f)) b.remove();  // [저장]을 눌러야 남는다
  }; });
  updateFileSummary();
}
function checkedFiles() { return [...$('fileList').querySelectorAll('input:checked')].map(i => i.value); }
function selectedFileRoles() {
  const map = { ...(editing?.fileRoles || {}) };
  $('fileList').querySelectorAll('select.role-sel').forEach(sel => { map[sel.dataset.file] = sel.value; });
  return map;
}
function updateFileSummary() {
  const n = editing?.folder ? checkedFiles().length : 0;
  $('fileSummary').textContent = `참고할 파일 (${n}개 선택) — 많이 고를수록 기억 범위를 많이 차지해요`;
}

$('fileList').addEventListener('change', updateFileSummary);
$('selectNone').onclick = () => { $('fileList').querySelectorAll('input').forEach(i => i.checked = false); updateFileSummary(); };
$('pickFolder').onclick = async () => {
  $('pickFolder').disabled = true;
  $('pickFolder').textContent = '선택 창 열림…';
  try {
    const r = await api('/api/pick-folder', { method: 'POST' });
    if (r.folder) { editing.folder = r.folder; editing.files = []; await renderFolder(); }
  } catch (e) { alert('폴더 선택 실패: ' + e.message); }
  $('pickFolder').disabled = false;
  $('pickFolder').textContent = '폴더 선택';
};
$('cancelDlg').onclick = () => dlg.close();
$('projectForm').onsubmit = e => {
  e.preventDefault();
  editing.name = $('pName').value.trim();
  if (!editing.name) return;
  editing.instructions = $('pInstr').value.trim();
  editing.anonymous = $('pAnon').checked;
  if (editing.folder) { editing.files = checkedFiles(); editing.fileRoles = selectedFileRoles(); }
  const i = state.projects.findIndex(p => p.id === editing.id);
  if (i >= 0) state.projects[i] = editing; else state.projects.push(editing);
  if (moving) { putInCase(moving, editing.id); moving = null; }
  projectSel = editing.id; pref('project', projectSel);
  projectCtx.id = null;
  save(); dlg.close(); switchProject();
};
$('deleteProject').onclick = () => {
  const n = state.chats.filter(c => c.projectId === editing.id).length;
  if (!confirm(`"${editing.name}" 사건을 목록에서 지울까요?` + (n ? `\n안의 작업 ${n}개는 "사건 없음"으로 옮겨져요.` : '') + '\n(연결된 폴더의 파일은 지워지지 않아요)')) return;
  state.projects = state.projects.filter(p => p.id !== editing.id);
  state.chats.forEach(c => { if (c.projectId === editing.id) c.projectId = null; });
  projectSel = ''; pref('project', '');
  save(); dlg.close(); switchProject();
};
// 파일을 만들 때마다 어느 사건 것인지 서버에 함께 적어 둔다(사건 종결 때 빠짐없이 지우려고)
const ownerOf = (c = current()) => ({ project: (c ? c.projectId : projectSel) || null, chat: c?.id || null });
// 파일 목록을 폴더별로 묶어 짧게 적는다
function filesText(paths, max = 8) {
  const dirs = new Map();
  paths.forEach(p => { const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')); const d = p.slice(0, i); dirs.set(d, [...(dirs.get(d) || []), p.slice(i + 1)]); });
  const rows = [...dirs].map(([d, names]) => `${d}\n  · ${names.slice(0, 4).join('\n  · ')}${names.length > 4 ? `\n  · … 외 ${names.length - 4}개` : ''}`);
  return rows.slice(0, max).join('\n') + (rows.length > max ? `\n… 외 폴더 ${rows.length - max}곳` : '');
}
$('purgeProject').onclick = async () => {
  if (!editing || !state.projects.some(p => p.id === editing.id)) return;
  const pid = editing.id;
  const gone = state.chats.filter(c => c.projectId === pid);
  const files = [...new Set(gone.flatMap(c => c.messages.flatMap(m => m.files || [])).filter(f => typeof f === 'string'))];
  const ids = gone.map(c => c.id), caseNo = editing.caseInfo?.caseNo, folder = project(pid)?.folder || '';
  const ask = what => api('/api/purge-' + what, { method: 'POST', body: JSON.stringify({ chatIds: ids, files, project: pid, folder }) });
  let will;
  try { will = await ask('plan'); } catch (err) { will = { error: err.message }; }
  if (will.error) { alert('지울 파일을 확인하지 못해 멈췄어요: ' + will.error); return; }
  if (!confirm(`"${editing.name}" 사건을 종결하고 기록을 완전히 지울까요?\n\n- 사건 정보와 대화 ${gone.length}개 (백업 사본 포함)\n- 개인정보 가리기 임시 작업 폴더 전체\n- 조감도가 만든 파일 ${will.targets.length}개${will.targets.length ? '\n' + filesText(will.targets) : ''}\n\n`
    + (will.left.length ? `어느 사건 것인지 알 수 없는 파일 ${will.left.length}개는 지우지 않고, 끝난 뒤 위치를 알려 드려요.\n` : '') + '되돌릴 수 없어요. 연결된 폴더의 다른 파일은 지워지지 않아요.')) return;
  state.projects = state.projects.filter(p => p.id !== pid);
  state.chats = state.chats.filter(c => c.projectId !== pid);
  projectSel = ''; pref('project', '');
  save({ shrink: true });
  clearTimeout(saveTimer);
  while (saving) await new Promise(r => setTimeout(r, 100));
  await flushSave();
  while (saving) await new Promise(r => setTimeout(r, 100));
  if (saveBlocked || shrinkOk) { alert('기록 저장이 끝나지 않아 지우기를 멈췄어요. 새로 고침한 뒤 다시 시도해 주세요.'); return; }
  try {
    const r = await ask('case');
    if (r.error) alert(r.error);
    else {
      const mine = p => Boolean(caseNo) && p.includes(caseNo), left = [...(r.left || [])].sort((a, b) => mine(b) - mine(a));  // 사건번호가 든 것부터
      alert(`사건 기록을 지웠어요.\n대화 ${r.chats}개 · 백업 ${r.backups}개 정리 · 깨진 사본 ${r.corrupt}개 · 만든 파일 ${r.files}개 · 가리기 작업 폴더 ${r.redact}개` +
        (r.skipped?.length ? `\n\n지우지 못한 파일 ${r.skipped.length}개:\n` + r.skipped.map(x => `${x.path} (${x.reason})`).join('\n') : '') +
        (left.length ? `\n\n남아 있는 파일 ${left.length}개. 어느 사건 것인지 알 수 없어 지우지 않았어요. 이 사건 것이면 직접 지워 주세요:\n${filesText(left)}` : ''));
    }
  } catch (err) { alert('기록 지우기 실패: ' + err.message); }
  dlg.close(); switchProject();
};
$('addProject').onclick = () => openProjectDlg(null);
$('editProject').onclick = () => project(projectSel) && openProjectDlg(project(projectSel));
// 첫 화면에서는 일할 사건을 고르고, 작업을 보고 있을 때는 그 작업을 다른 사건으로 옮긴다
$('project').onchange = () => {
  const to = $('project').value, c = current();
  const chat = c?.messages.length ? c : null;
  $('project').value = projectSel;
  if (chat && live?.chatId === chat.id) return alert('이 작업은 지금 작성 중이에요. 끝난 뒤에 옮겨 주세요.');
  if (to === '+') return openProjectDlg(null, chat);
  if (!chat) { if (c) c.projectId = to || null; return openCase(to); }
  if (!confirm(`"${chat.title}" 작업을 ${to ? `「${project(to).name}」 사건으로` : '"사건 없음"으로'} 옮길까요?`)) return;
  putInCase(chat, to);
  save(); renderList(); renderMsgs();
};

function switchProject() {
  renderProjects();
  if (!chatsInView().some(c => c.id === currentId)) { currentId = null; taskSel = ''; homeView = ''; }
  renderList(); renderMsgs();
  loadProjectCtx().catch(e => setStatus('참고 파일 읽기 실패: ' + e.message, true));
}

/* ---------- 설정 (캐릭터·도구) ---------- */
const sdlg = $('settingsDlg');
function openSettings() {
  const ch = character();
  $('cOn').checked = ch.enabled;
  $('aiReview').checked = !!state.settings.aiReview;
  $('cName').value = ch.name;
  $('cPersona').value = ch.persona;
  $('cRules').value = workRules();
  FX_FIELDS.forEach(([el, id, part]) => $(el).value = fixedQA(id)[part]);
  renderToolList();
  sdlg.showModal();
}
function renderToolList() {
  const box = $('toolList');
  if (!catalog) { box.innerHTML = '<div class="none">도구 목록을 불러오는 중…</div>'; return; }
  box.innerHTML = '';
  catalog.forEach(s => {
    const l = document.createElement('label');
    l.className = 'check';
    l.innerHTML = `<input type="checkbox" data-server="${esc(s.name)}" ${toolOn(s.name) ? 'checked' : ''} ${s.error ? 'disabled' : ''}>
      <span>${esc(s.label)}<small>${esc(s.description)}${s.confirm ? ' · 실행 전에 물어봐요' : ''}
      ${s.error ? `<br><span class="err">연결 실패: ${esc(s.error)}</span>` : ` · 기능 ${s.tools.length}개`}</small></span>`;
    box.appendChild(l);
  });
}
$('openSettings').onclick = openSettings;
$('toolBadge').onclick = openSettings;
$('cancelSettings').onclick = () => sdlg.close();
$('cReset').onclick = () => { $('cName').value = DEFAULT_CHAR.name; $('cPersona').value = DEFAULT_PERSONA; };
$('rReset').onclick = () => { $('cRules').value = DEFAULT_RULES; };
const FX_FIELDS = [['fxRH', 'qa_reporter', 'head'], ['fxRT', 'qa_reporter', 'tail'], ['fxPH', 'qa_respondent', 'head'], ['fxPT', 'qa_respondent', 'tail']];
$('fxReset').onclick = () => FX_FIELDS.forEach(([el, id, part]) => $(el).value = FIXED_QA[id][part]);
$('settingsForm').onsubmit = e => {
  e.preventDefault();
  const fx = {};
  FX_FIELDS.forEach(([el, id, part]) => {
    const v = $(el).value.trim();
    if (v !== FIXED_QA[id][part]) (fx[id] = fx[id] || {})[part] = v;
  });
  if (Object.keys(fx).length) state.settings.fixedQA = fx; else delete state.settings.fixedQA;
  const rules = $('cRules').value.trim();
  if (rules && rules !== DEFAULT_RULES) state.settings.rules = rules; else delete state.settings.rules;
  state.settings.aiReview = $('aiReview').checked;
  state.settings.character = { enabled: $('cOn').checked, name: $('cName').value.trim() || AGENCY.default_bot_name || '로컬AI', persona: $('cPersona').value.trim() || DEFAULT_PERSONA };
  const tools = { ...(state.settings.tools || {}) };
  $('toolList').querySelectorAll('input[data-server]').forEach(i => tools[i.dataset.server] = i.checked);
  state.settings.tools = tools;
  save(); sdlg.close();
  renderBrand(); renderMsgs(); updateToolBadge();
};

async function loadTools() {
  try {
    const r = await api('/api/mcp/tools');
    catalog = r.servers;
  } catch (e) { catalog = []; setStatus('도구를 불러오지 못했어요: ' + e.message, true); }
  toolIndex = {};
  catalog.forEach(s => s.tools.forEach(t => {
    toolIndex[`${s.name}__${t.name}`] = { server: s.name, tool: t.name, label: s.label, confirm: s.confirm, schema: t };
  }));
  updateToolBadge();
  if (sdlg.open) renderToolList();
}
function activeTools() {
  return Object.entries(toolIndex).filter(([, t]) => toolOn(t.server)).map(([name, t]) => ({
    type: 'function', function: { name, description: t.schema.description, parameters: t.schema.inputSchema }
  }));
}
const ICO_WRENCH = '<svg class="ico ico-13" viewBox="0 0 24 24"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>';
const ICO_SHIELD = '<svg class="ico ico-135" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg>';
const ICO_BOOK = '<svg class="ico ico-135" viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';
const ICO_SUN = '<svg class="ico ico-145" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="7.05" y2="7.05"/><line x1="16.95" y1="16.95" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="7.05" y2="16.95"/><line x1="16.95" y1="7.05" x2="19.07" y2="4.93"/></svg>';
const ICO_MOON = '<svg class="ico ico-145" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const ICO_CHECK = '<svg class="ico ico-12 ico-bold" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>';
const ICO_DOC = '<svg class="ico ico-17" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="13" x2="15" y2="13"/><line x1="9" y1="17" x2="13" y2="17"/></svg>';
const ICO_CLIP = '<svg class="ico ico-14" viewBox="0 0 24 24"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';

function updateToolBadge() {
  if (!catalog) return;
  const ok = catalog.filter(s => !s.error);
  const on = ok.filter(s => toolOn(s.name));
  $('toolBadge').hidden = !ok.length;
  $('toolBadge').innerHTML = ICO_WRENCH + '<span>' + (ok.length ? `도구 ${on.length}/${ok.length}` : '도구 없음') + '</span>';
  updateBadges();
}

/* ---------- 대화 목록 ---------- */
let chatQuery = '';
$('chatSearch').addEventListener('input', e => { chatQuery = e.target.value.trim().toLowerCase(); renderList(); });
const taskName = id => (taskById(id)?.label || '').replace(/^\S+\s/, '');
const listFold = () => { try { return new Set(JSON.parse(pref('caseFold') || '[]')); } catch { return new Set(); } };
const ICO_CHEV = '<svg class="ico ico-12" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>';
const ICO_GEAR = '<svg class="ico ico-13" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
function renderList() {
  followCase();
  state.chats = state.chats.filter(c => c.messages.length || c.id === currentId);  // 눌러만 본 빈 작업은 다른 화면으로 옮기면 사라진다
  const box = $('chats');
  const refocus = listFocus(box);
  box.innerHTML = '';
  const has = v => (v || '').toLowerCase().includes(chatQuery);
  const hit = c => !chatQuery || has(c.title) || c.messages.some(m => has(m.content));
  const chats = state.chats.filter(c => c.messages.length);
  const first = id => chats.findIndex(c => c.projectId === id);  // 최근에 일한 사건부터. 아직 빈 새 사건은 맨 위에
  const groups = state.projects.map(p => ({ id: p.id, p, name: p.name, at: first(p.id), chats: chats.filter(c => c.projectId === p.id) })).sort((a, b) => a.at - b.at);
  const loose = chats.filter(c => !project(c.projectId));
  if (loose.length) groups.push({ id: '', name: state.projects.length ? '사건 없음' : '최근 작업', chats: loose });
  const fold = listFold();
  let shown = 0;
  groups.forEach(g => {
    const list = has(g.p?.name) ? g.chats : g.chats.filter(hit);
    if (chatQuery && !list.length && !has(g.p?.name)) return;
    shown++;
    const folded = !chatQuery && fold.has(g.id);
    const head = document.createElement('div');
    head.className = 'case-item' + (g.id === projectSel && !currentId ? ' active' : '');
    head.dataset.id = 'case:' + g.id;
    head.innerHTML = `<button type="button" class="icon case-fold" aria-expanded="${!folded}" aria-label="${esc(g.name)} ${folded ? '펼치기' : '접기'}">${ICO_CHEV}</button>` +
      `<button type="button" class="case-open"${g.id === projectSel && !currentId ? ' aria-current="true"' : ''} title="${esc(g.name)}">${esc(g.name)}</button>` +
      (g.p ? `<button type="button" class="icon case-edit" title="사건 설정" aria-label="${esc(g.name)} 사건 설정">${ICO_GEAR}</button>` : '');
    head.querySelector('.case-fold').onclick = () => {
      if (fold.has(g.id)) fold.delete(g.id); else fold.add(g.id);
      pref('caseFold', JSON.stringify([...fold].filter(id => !id || project(id))));
      renderList();
    };
    head.querySelector('.case-open').onclick = () => openCase(g.id);
    if (g.p) head.querySelector('.case-edit').onclick = () => openProjectDlg(g.p);
    box.appendChild(head);
    if (!folded) list.forEach(c => box.appendChild(chatRow(c, g.p)));
  });
  if (!shown) box.innerHTML = `<div class="none">${chatQuery ? '찾는 사건이나 작업이 없어요' : '아직 작업이 없어요'}</div>`;
  refocus(LIST_ROW, currentId || 'case:' + projectSel);
  box.querySelector('.active')?.scrollIntoView?.({ block: 'nearest' });
  renderCaseBar();
}
function chatRow(c, p) {
  const el = document.createElement('div');
  const on = c.id === currentId;
  el.className = 'chat-item' + (on ? ' active' : '');
  el.dataset.id = c.id;
  // 이름을 직접 바꾼 작업만 무슨 업무인지 꼬리표로 알린다. 나머지는 제목이 곧 업무 이름이다
  const kind = c.renamed && !c.room && !c.polish && c.task && !c.title.includes(taskName(c.task)) ? taskName(c.task) : '';
  el.innerHTML = `<button type="button" class="chat-open"${on ? ' aria-current="true"' : ''}>` +
      (live?.chatId === c.id ? '<i class="chat-live-dot" title="작성 중"></i>' : '') +
      '<span class="chat-title"></span>' +
      (kind ? `<em class="chat-tag">${esc(kind)}</em>` : '') +
    '</button>' +
    '<button type="button" class="icon" title="이름 바꾸기" aria-label="이름 바꾸기">✎</button>' +
    '<button type="button" class="icon" title="삭제" aria-label="삭제">✕</button>';
  const title = el.querySelector('.chat-title');
  const [renameBtn, delBtn] = el.querySelectorAll('button.icon');
  const no = p?.caseInfo?.caseNo;
  title.textContent = no && c.title.startsWith(no + ' ') ? c.title.slice(no.length + 1) : c.title;  // 사건 아래에서는 사건번호를 되풀이하지 않는다
  title.title = c.title;
  el.querySelector('.chat-open').ondblclick = e => { e.stopPropagation(); rename(el, c); };
  el.onclick = () => openChat(c.id);
  renameBtn.onclick = e => { e.stopPropagation(); rename(el, c); };
  delBtn.onclick = e => {
    e.stopPropagation();
    if (!confirm(`"${c.title}" 작업을 삭제할까요?`)) return;
    state.chats = state.chats.filter(x => x.id !== c.id);
    if (currentId === c.id) { currentId = null; taskSel = ''; homeView = ''; }
    save({ shrink: true }); renderList(); renderMsgs();
  };
  return el;
}

function rename(el, c) {
  const input = document.createElement('input');
  input.type = 'text'; input.value = c.title;
  el.innerHTML = ''; el.appendChild(input);
  input.focus(); input.select();
  let done = false;
  const finish = ok => {
    if (done) return; done = true;
    const v = input.value.trim();
    if (ok && v) { c.title = v; c.renamed = true; save(); }
    renderList();
  };
  input.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  };
  input.onblur = () => finish(true);
  input.onclick = e => e.stopPropagation();
}

/* ---------- 사건의 진행 상황과 새 일 시작 ---------- */
const CASE_STEPS = [
  ['신고서 분석', ['analysis']],
  ['신고인 문답', ['qa_reporter']],
  ['피신고인 문답', ['qa_respondent']],
  ['보고서', ['report', 'precheck']],
  ['이유문', ['reason']]
];
const madeBy = (c, tasks) => c.messages.find(m => m.role === 'assistant' && tasks.includes(m.task) && m.content && (!byHand(m) || m.parts?.length));
// 한 단계가 어디까지 됐는지. 참고인 조사실은 신고인 문답으로 치지 않는다
function stepState(p, tasks) {
  const mine = state.chats.filter(c => c.projectId === p.id && c.messages.length && tasks.includes(c.task) && c.room?.role !== '참고인');
  const busy = mine.find(c => live?.chatId === c.id), done = mine.find(c => madeBy(c, tasks));
  return busy ? { chat: busy, is: 'busy', say: '작성 중' } : done ? { chat: done, is: 'done', say: '작성함' } : mine.length ? { chat: mine[0], is: 'stop', say: '쓰다 멈춤' } : { is: 'none', say: '' };
}
function renderCaseBar() {
  const bar = $('caseBar'), p = project(projectSel), cur = current()?.task || taskSel;
  bar.hidden = !p;
  bar.innerHTML = '';
  if (!p) return;
  CASE_STEPS.forEach(([name, tasks]) => {
    const st = stepState(p, tasks), b = document.createElement('button'), here = tasks.includes(cur) || (homeView === 'report' && !currentId && name === '보고서');
    b.type = 'button'; b.className = 'case-step'; b.dataset.is = st.is;
    if (here) b.setAttribute('aria-current', 'step');
    b.innerHTML = `<i aria-hidden="true">${st.is === 'done' ? ICO_CHECK : ''}</i><span>${name}</span>${st.say ? `<small>${st.say}</small>` : ''}`;
    b.title = st.chat ? `${name} 열기` : `${name} 시작하기. 이 사건에 넣은 기록을 이어서 써요`;
    b.onclick = () => st.chat ? openChat(st.chat.id) : name === '보고서' ? openReportWays() : startTask(tasks[0]);
    bar.appendChild(b);
  });
}
// 이 사건의 다른 작업에 넣었던 기록과 조사실 문답. 폴더로 연결한 파일은 따로 읽으므로 뺀다
function caseRecords(p, task) {
  const mine = state.chats.filter(c => c.projectId === p.id && c.messages.length).reverse(), msgs = mine.flatMap(c => c.messages);
  const out = new Map(), folder = new Set((p.files || []).map(f => f.split(/[\\/]/).pop().normalize('NFC')));
  const put = (name, a) => out.set(name, { name, text: a.text, role: a.role, ...(a.cut ? { cut: a.cut } : {}), carried: true });
  if (task === 'reason') {  // 이유문은 결정문으로 쓴다. 조사기록이 아니라 다 쓴 보고서만 이어 준다
    const m = mine.map(c => madeBy(c, ['report'])).filter(Boolean).at(-1);
    if (m) put('조사결과보고서.txt', { text: m.content, role: '기타' });
    return [...out.values()];
  }
  msgs.filter(m => m.asSource?.text).forEach(({ asSource: a }) => {  // 조사실 문답은 적을 때마다 바뀌므로, 다른 작업에 넣은 사본이 아니라 지금 것을 쓴다
    let name = a.name;
    for (let n = 2; out.has(name); n++) name = a.name.replace(/(\.\w+)?$/, ` (${n})$1`);
    put(name, a);
  });
  const said = new Set(out.keys()), ours = new Set(TASKS.map(x => `${taskName(x.id)} 결과.txt`));  // ours: 앞 업무를 이어갈 때 앱이 만들어 붙인 파일. 기록이 아니다
  msgs.flatMap(m => m.attachments || []).forEach(a => {  // 같은 이름을 다시 올렸으면 나중 것으로 바뀐다
    if (a.text && !said.has(a.name) && !folder.has(a.name.normalize('NFC')) && !ours.has(a.name)) put(a.name, a);
  });
  if (/^qa_(?:reporter|written)$/.test(task || '')) {
    const m = mine.map(c => madeBy(c, ['analysis'])).filter(Boolean).at(-1);
    if (m) put('신고서 분석 결과.txt', { text: m.content, role: '기타' });
  }
  return [...out.values()];
}
// 이어받아 올려 둔 기록은 그 일을 그만두면 내린다(다른 사건 작업에 딸려 가지 않게). 직접 올린 파일은 둔다
function dropCarried() {
  if (!pending.some(a => a.carried)) return;
  pending = pending.filter(a => !a.carried); renderPending();
}
function carryRecords(task) {
  const p = project(projectSel);
  dropCarried();
  if (!p) return;
  const have = new Set(pending.map(a => a.name.normalize('NFC')));
  pending.push(...caseRecords(p, task).filter(a => !have.has(a.name.normalize('NFC'))));
  renderPending();
}
function startTask(id, view = '') {
  const c = current();
  homeView = view; taskSel = id;
  if (c && !c.messages.length) c.task = id || null; else newChat();
  $('task').value = id;
  carryRecords(id);
  renderList(); renderMsgs();
  $('input').focus();
}
function openReportWays() {
  goHome(); homeView = 'report';
  renderMsgs(); renderCaseBar();
  $('msgs').querySelector('.way button')?.focus();
}
// 도구 화면은 지금 보는 작업의 기록을 가져간다. 사건 첫 화면에서 열면 그 사건의 기록을 대신 넣어 준다
function openTool(id) {
  const p = project(projectSel), home = !current()?.messages.length;
  $(id).click();
  if (!p || !home) return;
  if (id === 'openRoom' && $('roomDlg').open) { roomPending = caseRecords(p, 'room').map(({ carried, ...a }) => ({ ...a, role: a.role || inferSourceRole(a, []) })); roomRenderFiles(); }
  if (id === 'openPolish' && $('polishDlg').open && polish) polish.c.messages[0].attachments = caseRecords(p, 'polish').map(({ carried, ...a }) => a);
}
// 블록은 대조표가 있어야 만들어진다. 이 사건에 없으면 분석부터 시작하고, 대조표에서 멈췄을 때 이어진다고 알려 준다
function openBlockWay() {
  if (controller) { alert('지금 작성 중인 답변이 끝난 뒤에 열어 주세요.'); return; }
  const p = project(projectSel), mine = state.chats.filter(c => (!p || c.projectId === p.id) && (blockFrom(c) || c.blocks));
  if (!mine.length) { startTask('report', 'block'); return; }
  if (p && mine.length === 1) openChat(mine[0].id);
  $('openBlock').click();
}

function syncTask() {
  const tid = (current() ? current().task : taskSel) || '';
  $('form').hidden = homeView === 'report' && !current();  // 방법을 고르는 화면에서는 적을 것이 없다
  $('taskName').textContent = tid ? taskName(tid) : current()?.messages.length ? '질문' : '';
  syncPrecheckGuideVisibility();
}
function updatePrecheckGuideUI() {
  const ct = $('pcCloseType')?.value || 'auto';
  const clEl = $('pcDismissClause');
  const customEl = $('pcDismissCustom');
  if (clEl) { clEl.hidden = ct !== 'dismiss'; clEl.disabled = ct !== 'dismiss'; }
  if (customEl) customEl.hidden = !(ct === 'dismiss' && clEl?.value === 'custom');
  const sum = $('pcSummary');
  if (!sum) return;
  const rat = ($('pcRationale')?.value || '').trim();
  const parts = [];
  if (ct === 'dismiss') {
    const cl = clEl?.value || 'auto';
    const clNames = { '1': '조사대상 비해당', '2': '신고기간 도과', '3': '익명·허위 신고 등', '4': '타 기관 절차 진행/종결', '5': '구체성 결여·보완 불응' };
    const clLbl = cl === 'auto' ? '사유 자동' : cl === 'custom' ? (customEl?.value.trim() || '직접 입력') : (clNames[cl] || cl);
    parts.push(`각하 (${clLbl})`);
  } else if (ct === 'withdraw') {
    parts.push('신고취하 종결');
  }
  if (rat) parts.push(rat.length > 26 ? rat.slice(0, 26) + '…' : rat);
  sum.textContent = parts.length ? parts.join(' · ') : '자동 판별(기본)';
  sum.classList.toggle('set', parts.length > 0);
}
function readPrecheckGuide() {
  const ct = $('pcCloseType')?.value || 'auto';
  const cl = $('pcDismissClause')?.value || 'auto';
  const custom = ($('pcDismissCustom')?.value || '').trim();
  const rationale = ($('pcRationale')?.value || '').trim();
  if (ct === 'auto' && !rationale) return null;
  return { closeType: ct, dismissClause: cl, dismissCustom: custom, rationale };
}
function applyPrecheckGuideToUI(g) {
  if ($('pcCloseType')) $('pcCloseType').value = g?.closeType || 'auto';
  if ($('pcDismissClause')) $('pcDismissClause').value = g?.dismissClause || 'auto';
  if ($('pcDismissCustom')) $('pcDismissCustom').value = g?.dismissCustom || '';
  if ($('pcRationale')) $('pcRationale').value = g?.rationale || '';
  updatePrecheckGuideUI();
}
function syncPrecheckGuideVisibility() {
  const box = $('precheckGuide');
  if (!box) return;
  const cur = (current() ? current().task : taskSel) || '';
  box.hidden = cur !== 'precheck';
  if (cur === 'precheck') updatePrecheckGuideUI();
}
if ($('pcToggle')) $('pcToggle').onclick = () => {
  const body = $('pcBody'), caret = $('pcCaret');
  if (!body) return;
  body.hidden = !body.hidden;
  $('pcToggle').setAttribute('aria-expanded', String(!body.hidden));
  if (caret) caret.textContent = body.hidden ? '펼치기 ▾' : '접기 ▴';
};
['pcCloseType', 'pcDismissClause', 'pcDismissCustom', 'pcRationale'].forEach(id => {
  const el = $(id);
  if (el) el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', updatePrecheckGuideUI);
});
if ($('pcReset')) $('pcReset').onclick = () => applyPrecheckGuideToUI(null);
if ($('shutdownBtn')) $('shutdownBtn').onclick = async () => {
  const msg = controller
    ? '지금 답변을 작성 중이에요. 중단하고 로컬 AI(웹 서버·Ollama)를 모두 종료할까요?'
    : '로컬 AI(웹 서버와 Ollama 엔진)를 완전히 종료할까요?\n대화 기록은 저장된 뒤 안전하게 꺼집니다.';
  if (!confirm(msg)) return;
  const btn = $('shutdownBtn');
  if (btn) btn.disabled = true;
  try { if (controller) controller.abort(); } catch {}
  try { await save(); } catch {}
  try {
    await fetch('/api/shutdown', { method: 'POST', headers: localAiHeaders({ 'Content-Type': 'application/json' }), body: '{}' });
  } catch {}
  const ov = $('shutdownOverlay');
  if (ov) ov.hidden = false;
  document.title = '종료됨 · 로컬 AI';
  setTimeout(() => { try { window.close(); } catch {} }, 400);
};
function renderTaskSelect() {
  $('task').innerHTML = '<option value="">질문</option>' + TASKS.map(t => `<option value="${t.id}">${esc(t.label)}</option>`).join('');
  $('task').value = (current() ? current().task : taskSel) || '';
  syncTask();
}
$('task').onchange = () => startTask($('task').value);

const HOME_JOBS = [
  ['기록 준비', [
    ['PDF 개인정보 가리기', '이름·연락처를 찾아 검게 가려요', () => openTool('openRedact')],
    ['스캔 기록을 글자로 바꾸기', '스캔·한글 파일을 깨끗한 글로 정리해요', () => openTool('openRefine')]]],
  ['묻고 분석하기', [
    ['기록에 질문하기', '출처를 달아 답해요', () => startTask('record_qa')],
    ['신고서 분석', '쟁점과 날짜, 입증할 것을 정리해요', () => startTask('analysis')]]],
  ['문답 준비', [
    ['신고인 문답조서', '사실을 특정하는 질문', () => startTask('qa_reporter')],
    ['피신고인 문답조서', '소명과 증거를 확인하는 질문', () => startTask('qa_respondent')],
    ['서면 문답조서', '우편·전자우편으로 받을 질문', () => startTask('qa_written')],
    ['조사실', '문답을 적으며 기록과 맞춰 봐요', () => openTool('openRoom')]]],
  ['보고서 쓰기', [
    ['조사결과보고서', '쓰는 방법을 골라요', () => openReportWays()],
    ['사전조사 보고서', '각하·취하로 끝내는 사건', () => startTask('precheck')],
    ['이유문', '신고인·피신고인 통지용', () => startTask('reason')],
    ['오탈자 검수', '다 쓴 글에서 틀린 글자만 찾아요', () => openTool('openTypo')]]]
];
const REPORT_WAYS = [
  ['AI가 초안 쓰기', '기록이 다 모였고, 처음부터 끝까지 맡기고 싶을 때', '기록을 읽고 대조표를 만든 뒤 한 번 멈춰요. 쟁점과 넣을 내용을 확인하면 끝까지 씁니다.', () => startTask('report')],
  ['블록으로 조립하기', '무엇을 넣을지 하나하나 직접 정하고 싶을 때', '기록에서 뽑은 사실을 보고서 칸에 끌어다 놓으면 칸에 맞는 문장으로 씁니다.', () => openBlockWay()],
  ['내가 쓴 초안 다듬기', '이미 적어 둔 글이 있을 때', '대충 적은 글을 보고서 문장으로 고쳐요. 내용은 보태지 않아서 가벼운 모델로도 됩니다.', () => openTool('openPolish')]
];
function homePage() {
  const box = document.createElement('div'), p = project(projectSel);
  box.className = 'empty home';
  if (p) {
    const works = state.chats.filter(c => c.projectId === p.id && c.messages.length).length, recs = caseRecords(p).length + (p.files?.length || 0);
    box.innerHTML = `<div class="home-top"><div><h1>${esc(p.name)}</h1><p>${works || recs ? `기록 ${recs}개 · 작업 ${works}개. 새 일을 시작하면 넣어 둔 기록이 그대로 이어져요.` : '새 사건이에요. 할 일을 고르고 기록을 넣어 주세요.'}</p></div>${charOn() ? HOME_BIRD : ''}</div>`;
  } else {
    box.innerHTML = `<div class="home-top"><div><h1>무엇을 할까요?</h1><p>일하는 순서대로 놓았어요. 그냥 물어보려면 아래 칸에 바로 적으세요.</p></div>${charOn() ? HOME_BIRD : ''}</div>`;
  }
  const grid = document.createElement('div');
  grid.className = 'jobs';
  HOME_JOBS.forEach(([title, items], i) => {
    const card = document.createElement('section');
    card.className = 'job-card';
    card.innerHTML = `<h2><i>${i + 1}</i>${title}</h2>`;
    items.forEach(([name, desc, go]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'job';
      b.innerHTML = `<b>${name}</b><span>${desc}</span>`;
      b.onclick = go;
      card.appendChild(b);
    });
    grid.appendChild(card);
  });
  box.appendChild(grid);
  return box;
}
const HOME_BIRD = '<div class="home-bird"><img src="assets/mascot.png" data-fallback="assets/logo.svg" alt=""></div>';
function reportWaysPage() {
  const box = document.createElement('div');
  box.className = 'empty home';
  box.innerHTML = '<button type="button" class="brief-back">← 첫 화면</button><div class="home-top"><div><h1>조사결과보고서를 어떻게 쓸까요?</h1><p>어느 방법이든 결과는 같은 보고서 양식으로 저장돼요.</p></div></div>';
  box.querySelector('.brief-back').onclick = goHome;
  const list = document.createElement('div');
  list.className = 'ways';
  REPORT_WAYS.forEach(([name, when, how, go]) => {
    const w = document.createElement('section');
    w.className = 'way';
    w.innerHTML = `<div><h2>${name}</h2><p class="way-when">${when}</p><p>${how}</p></div><button type="button">시작</button>`;
    w.querySelector('button').setAttribute('aria-label', `${name} 시작`);
    w.querySelector('button').onclick = go;
    list.appendChild(w);
  });
  box.appendChild(list);
  return box;
}

function renderMsgs() {
  followCase();
  const box = $('msgs');
  const c = current();
  $('task').value = (c ? c.task : taskSel) || '';
  syncTask(); renderCaseBar();
  applyModel();
  if (!c || !c.messages.length) {
    const p = project(projectSel);
    const tk = c ? taskOf(c) : taskById(taskSel);
    box.innerHTML = '';
    let empty = document.createElement('div');
    empty.className = 'empty';
    const FORM_BADGE = {
      record_qa: '사건 기록 자유 질의 · 출처 기반',
      analysis: '신고서 분석 보고서 · HWPX',
      qa_reporter: '문답조서 서식 · 신고인',
      qa_respondent: '문답조서 서식 · 피신고인',
      qa_written: '서면 문답조서 서식',
      report: '조사결과보고서 · 조사기록목록',
      precheck: '사전조사 결과보고서 서식',
      reason: '결정 이유서 서식'
    };
    if (tk) {
      // 특정 업무 선택 빈 화면: 에디토리얼 문서 시트
      const card = document.createElement('div');
      card.className = 'briefing-card';
      const head = document.createElement('div');
      head.className = 'brief-head';
      head.innerHTML =
        `<div>` +
          `<div class="brief-kicker"><span>${esc(FORM_BADGE[tk.id] || '기관 서식 · HWPX')}</span>${p ? `<span>· ${esc(p.name)}</span>` : ''}</div>` +
          `<h2>${esc(taskName(tk.id))}</h2>` +
          `<p class="brief-sub">${esc(tk.hint)}</p>` +
        `</div>`;
      card.appendChild(head);
      if (tk.id === 'report' && homeView === 'block') card.insertAdjacentHTML('beforeend', '<div class="brief-note">블록은 기록을 분석해야 만들어져요. 기록을 넣고 시작하면 대조표까지 쓴 뒤 멈추니, 거기서 <b>블록으로 보고서 만들기</b>를 누르세요.</div>');

      const docsSec = document.createElement('div');
      docsSec.className = 'brief-sec';
      docsSec.innerHTML =
        `<div class="brief-sec-title">준비할 자료</div>` +
        `<ul class="brief-checklist">${(tk.needs || []).map(n => `<li>${esc(n)}</li>`).join('')}</ul>`;
      card.appendChild(docsSec);

      if (tk.examples?.length) {
        const exSec = document.createElement('div');
        exSec.className = 'brief-sec';
        exSec.innerHTML = `<div class="brief-sec-title">이런 식으로 질문해 보세요 (누르면 입력창에 채워집니다)</div><div class="brief-examples"></div>`;
        const exBox = exSec.querySelector('.brief-examples');
        tk.examples.forEach(q => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'brief-ex-chip'; b.textContent = q;
          b.onclick = () => { $('input').value = q; $('input').focus(); $('input').dispatchEvent(new Event('input')); };
          exBox.appendChild(b);
        });
        card.appendChild(exSec);
      } else if (tk.steps?.length) {
        const road = document.createElement('div');
        road.className = 'brief-sec';
        road.innerHTML =
          `<div class="brief-sec-title">작성 순서 (${tk.steps.length}단계 자동 분할)</div>` +
          `<div class="brief-roadmap">${tk.steps.map((s, idx) =>
            (idx ? '<span class="roadmap-sep">/</span>' : '') +
            `<span class="roadmap-step"><i>${String(idx + 1).padStart(2, '0')}</i><span>${esc(s.title)}</span></span>`
          ).join('')}</div>`;
        card.appendChild(road);
      }

      if (tk.tips?.length) {
        const tipBox = document.createElement('div');
        tipBox.className = 'brief-tips';
        tipBox.innerHTML = `<div class="brief-tips-title">작성 가이드 · 주의사항</div><ul>${tk.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>`;
        card.appendChild(tipBox);
      }

      if (tk.useRegs && REGS_COUNT === 0) {
        const warn = document.createElement('div');
        warn.className = 'brief-reg-warn';
        warn.innerHTML = `<span>규정 보관함이 비어 있어 근거 규정을 자동 첨부하지 못합니다.</span><button type="button">규정 등록</button>`;
        warn.querySelector('button').onclick = () => $('openRegs').click();
        card.appendChild(warn);
      }

      const foot = document.createElement('div');
      foot.className = 'brief-footer';
      foot.innerHTML = `<button type="button" class="brief-back">${tk.id === 'report' ? '← 쓰는 방법' : '← 첫 화면'}</button><div class="brief-foot-right"><button type="button" class="brief-back brief-guide-btn">사용 가이드</button><button type="button" class="primary brief-attach-btn">${ICO_CLIP} 파일 첨부하기</button></div>`;
      foot.querySelector('.brief-back').onclick = () => (tk.id === 'report' ? openReportWays() : goHome());
      foot.querySelector('.brief-guide-btn').onclick = () => openGuide();
      foot.querySelector('.brief-attach-btn').onclick = () => $('fileInput').click();
      card.appendChild(foot);
      empty.appendChild(card);
    } else empty = homeView === 'report' ? reportWaysPage() : homePage();
    box.appendChild(empty);
  } else {
    box.innerHTML = '';
    c.messages.forEach(m => addMessage(m));
    if (live?.chatId === c.id) box.appendChild(live.row);
    else addResumeRow(c);
    scrollDown(true);
  }
  sendLabel();
  updateBadges();
}

const duration = ms => { const s = Math.round(ms / 1000); return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`; };
const doneAt = d => `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// 답을 받지 못하고 멈춘 대화(마지막이 내 메시지)에 [이어서 작성] 버튼을 붙인다
function addResumeRow(c) {
  const last = c.messages[c.messages.length - 1];
  if (!last || last.role !== 'user' || live?.chatId === c.id || $('msgs').querySelector('.resume-row')) return;
  const done = c.progress?.steps?.length || 0;
  const row = document.createElement('div');
  row.className = 'row resume-row';
  const redo = c.progress?.redo;
  const issuePause = c.progress?.issuePause;
  const precheckPause = c.progress?.precheckPause;
  if (issuePause) {
    // 대조표 직후 쟁점·결론 방향 확정 카드: 쟁점 ID(I1, I2…)·제목·결론 방향·1줄 논거와 전체 조치 방향을 지정하고 이어서 작성한다
    const prevGuide = issuePause.prevGuidance || c.progress?.issueGuidance || null;
    const prevMap = new Map((prevGuide?.items || []).map(x => [x.id, x]));
    const box = document.createElement('div');
    box.className = 'verify issue-confirm';
    box.innerHTML = `<div class="issue-confirm-head"><span class="issue-confirm-icon">${ICO_CHECK}</span><div><b>쟁점·결론 방향 확정 — 확인·지정 후 계속 작성해 주세요</b><small>결론 방향을 지정하면 확인된 사실·결론·조치사항에 최우선 반영됩니다(미지정 시 자료 기준 자동 판단)</small></div></div>`;
    if (issuePause.lost?.length) {
      const w = document.createElement('div');
      w.className = 'issue-confirm-lost';
      w.textContent = `⚠ 대조표에 빠진 신고 내용이 있어요: ${issuePause.lost.map(claimLabel).join(', ')}. 이대로 계속하면 이 내용은 확인된 사실과 결론에 나오지 않아요. 넣으려면 아래 [대조표부터 다시 작성]을 눌러 주세요.`;
      box.appendChild(w);
    }
    const inputs = [];
    const dirOpts = [
      ['main:auto', '본안 · 자동 판단'],
      ['main:admit', '본안 · 인정 (징계요구)'],
      ['main:partial', '본안 · 일부 인정'],
      ['main:reject', '본안 · 불인정 (기각)'],
      ['main:hold', '본안 · 판단유보'],
      ['incidental:auto', '부수 사항 (별도 판단 안 함)'],
      ['drop:auto', '제외']
    ];
    (issuePause.items || []).forEach(item => {
      const prevItem = prevMap.get(item.id);
      const initMode = prevItem?.mode || item.mode || 'main';
      const initVerdict = initMode === 'main' ? (prevItem?.verdict || 'auto') : 'auto';
      const r = document.createElement('div');
      r.className = 'issue-confirm-row';
      const top = document.createElement('div');
      top.className = 'issue-confirm-top';
      const badge = document.createElement('span');
      badge.className = 'badge'; badge.textContent = item.id;
      const inp = document.createElement('input');
      inp.type = 'text'; inp.value = prevItem?.title || item.title;
      const sel = document.createElement('select');
      sel.className = 'role-sel';
      const initVal = `${initMode}:${initVerdict}`;
      dirOpts.forEach(([v, lbl]) => {
        const o = document.createElement('option'); o.value = v; o.textContent = lbl;
        if (v === initVal) o.selected = true;
        sel.appendChild(o);
      });
      top.append(badge, inp, sel);
      const note = document.createElement('input');
      note.type = 'text'; note.className = 'issue-confirm-note';
      note.placeholder = '핵심 판단 논거 한 줄(선택) — 예: 녹취·참고인 진술 일치, 우월적 지위 인정';
      note.value = prevItem?.note || '';
      const syncNote = () => { note.hidden = !sel.value.startsWith('main:'); };
      sel.onchange = syncNote;
      syncNote();
      r.append(top, note);
      box.appendChild(r);
      inputs.push({ id: item.id, inp, sel, note });
    });
    const overallBox = document.createElement('div');
    overallBox.className = 'issue-confirm-overall';
    const ovLbl = document.createElement('span'); ovLbl.textContent = '전체 조치 방향';
    const ovSel = document.createElement('select');
    [
      ['auto', '자동 (쟁점 결론에 따름)'],
      ['discipline', '징계요구'],
      ['discipline_heavy', '중징계 요구'],
      ['discipline_light', '경징계 요구'],
      ['dismiss', '기각'],
      ['mixed', '일부 징계요구 · 일부 기각'],
      ['hold', '판단유보 / 종결']
    ].forEach(([v, lbl]) => {
      const o = document.createElement('option'); o.value = v; o.textContent = lbl;
      if (v === (prevGuide?.overallMeasure || 'auto')) o.selected = true;
      ovSel.appendChild(o);
    });
    const impLbl = document.createElement('label');
    const impChk = document.createElement('input');
    impChk.type = 'checkbox'; impChk.checked = !!prevGuide?.recommendImprove;
    impLbl.append(impChk, ' 제도개선 권고 병행');
    overallBox.append(ovLbl, ovSel, impLbl);
    let keepFactsChk = null;
    if (issuePause.canKeepFacts) {
      const kfLbl = document.createElement('label');
      keepFactsChk = document.createElement('input');
      keepFactsChk.type = 'checkbox'; keepFactsChk.checked = true;
      kfLbl.append(keepFactsChk, ' 확인된 사실(Ⅳ-3)은 유지하고 결론(Ⅴ-1)부터만 다시 쓰기');
      overallBox.appendChild(kfLbl);
    }
    box.appendChild(overallBox);
    const acts = document.createElement('div');
    acts.className = 'issue-confirm-actions';
    const okBtn = document.createElement('button');
    okBtn.type = 'button'; okBtn.className = 'primary'; okBtn.textContent = '✓ 이 방향으로 계속 작성';
    const readPlan = () => inputs.map(x => {
      const [mode, verdict] = x.sel.value.split(':');
      return { id: x.id, title: x.inp.value.trim(), mode, verdict: mode === 'main' ? verdict : 'auto', note: mode === 'main' ? x.note.value.trim() : '' };
    });
    const pickBtn = document.createElement('button');
    pickBtn.type = 'button'; pickBtn.textContent = '넣을 내용 골라서 쓰기';
    pickBtn.title = '대조표에서 보고서에 넣을 것만 체크하고, 없는 내용은 대충 적어 마무리해요';
    pickBtn.onclick = () => pickOpen(c, readPlan());
    const blockBtn = document.createElement('button');
    blockBtn.type = 'button'; blockBtn.className = 'strong'; blockBtn.textContent = '블록으로 보고서 만들기';
    blockBtn.title = '기록에서 나온 사실을 신고취지·조사 경과·확인된 사실 같은 칸에 끌어다 놓아 보고서를 만들어요';
    blockBtn.onclick = () => blockOpen(c, readPlan());
    okBtn.onclick = () => {
      if (controller) return alert('다른 대화가 작성 중이에요. 끝난 뒤에 눌러 주세요.');
      const plan = readPlan();
      if (!plan.some(x => x.mode !== 'drop')) return alert('최소 1개 이상의 쟁점을 남겨 주세요.');
      const pg = c.progress;
      const idx = issuePause.stepIndex;
      const stRec = pg.steps[idx];
      if (stRec && stRec.sp) {
        const updated = applyIssuePlan(stRec.sp.text, plan);
        stRec.sp.text = updated;
        stRec.part = stRec.part.startsWith('■ ') ? `■ ${stRec.sp.title}\n\n${updated}` : updated;
      }
      pg.issueGuidance = { items: plan, overallMeasure: ovSel.value, recommendImprove: impChk.checked };
      if (!keepFactsChk?.checked && pg.steps.length > idx + 1) {
        pg.steps.length = idx + 1;
      }
      pg.pieces = [];
      pg.issuesConfirmed = true;
      delete pg.issuePause;
      save(); renderMsgs(); send('', true);
    };
    const redoBtn = document.createElement('button');
    redoBtn.type = 'button'; redoBtn.textContent = '↻ 대조표부터 다시 작성';
    redoBtn.onclick = () => {
      if (controller) return alert('다른 대화가 작성 중이에요. 끝난 뒤에 눌러 주세요.');
      const pg = c.progress;
      pg.steps.length = Math.max(0, Math.min(pg.steps.length, issuePause.stepIndex));
      delete pg.table; delete pg.issuePause; delete pg.issuesConfirmed; delete pg.issueGuidance; pg.pieces = [];
      save(); renderMsgs(); send('', true);
    };
    acts.append(okBtn, blockBtn, pickBtn, redoBtn);
    box.appendChild(acts);
    row.appendChild(box);
  } else if (precheckPause) {
    const prev = precheckPause.prevGuide || c.progress?.precheckGuide || {};
    const box = document.createElement('div');
    box.className = 'verify issue-confirm';
    box.innerHTML = `<div class="issue-confirm-head"><span class="issue-confirm-icon">${ICO_CHECK}</span><div><b>사전조사 판단 방향 지정 — 수정 후 Ⅴ·Ⅵ만 다시 작성</b><small>Ⅰ~Ⅳ(사건 개요·경과·신고취지·조사결과)는 그대로 두고 Ⅴ. 판단과 Ⅵ. 검토 의견만 다시 씁니다</small></div></div>`;
    const body = document.createElement('div');
    body.className = 'precheck-guide-body';
    const r1 = document.createElement('div'); r1.className = 'precheck-guide-row';
    const ctSel = document.createElement('select');
    [['auto', '종결 구분: 자동 판별'], ['dismiss', '각하'], ['withdraw', '신고취하에 따른 종결']].forEach(([v, l]) => {
      const o = document.createElement('option'); o.value = v; o.textContent = l;
      if (v === (prev.closeType || 'auto')) o.selected = true;
      ctSel.appendChild(o);
    });
    const clSel = document.createElement('select');
    [
      ['auto', '각하 사유: 자동'],
      ['1', '조사대상 비해당'],
      ['2', '신고기간 도과'],
      ['3', '익명·허위 신고 등'],
      ['4', '타 기관 절차 진행/종결'],
      ['5', '구체성 결여·보완 불응'],
      ['custom', '조항·사유 직접 입력']
    ].forEach(([v, l]) => {
      const o = document.createElement('option'); o.value = v; o.textContent = l;
      if (v === (prev.dismissClause || 'auto')) o.selected = true;
      clSel.appendChild(o);
    });
    const customInp = document.createElement('input');
    customInp.type = 'text'; customInp.placeholder = '예: 「기관 규정명」 제○조 제○항 (사유)';
    customInp.value = prev.dismissCustom || '';
    const syncPc = () => {
      clSel.disabled = ctSel.value !== 'dismiss';
      customInp.hidden = !(ctSel.value === 'dismiss' && clSel.value === 'custom');
    };
    ctSel.onchange = syncPc; clSel.onchange = syncPc; syncPc();
    r1.append(ctSel, clSel, customInp);
    const r2 = document.createElement('div'); r2.className = 'precheck-guide-row';
    const ratInp = document.createElement('input');
    ratInp.type = 'text'; ratInp.placeholder = '핵심 판단 요지 한 줄(선택)';
    ratInp.value = prev.rationale || '';
    r2.append(ratInp);
    body.append(r1, r2);
    box.appendChild(body);
    const acts = document.createElement('div'); acts.className = 'issue-confirm-actions';
    const okBtn = document.createElement('button');
    okBtn.type = 'button'; okBtn.className = 'primary'; okBtn.textContent = '✓ 이 방향으로 Ⅴ·Ⅵ 다시 작성';
    okBtn.onclick = () => {
      if (controller) return alert('다른 대화가 작성 중이에요. 끝난 뒤에 눌러 주세요.');
      const pg = c.progress;
      const g = (ctSel.value === 'auto' && !ratInp.value.trim()) ? null
        : { closeType: ctSel.value, dismissClause: clSel.value, dismissCustom: customInp.value.trim(), rationale: ratInp.value.trim() };
      pg.precheckGuide = g;
      pg.steps.length = Math.min(pg.steps.length, precheckPause.stepIndex ?? 2);
      delete pg.precheckPause;
      save(); renderMsgs(); send('', true);
    };
    acts.appendChild(okBtn);
    box.appendChild(acts);
    row.appendChild(box);
  } else if (redo) {
    // 결론 단계에서 대조표의 쟁점을 못 찾아 멈춘 경우: 그대로 이어 쓰면 또 멈추므로 대조표 단계부터 다시 쓴다
    const lost = redo.dropped?.length ? ` 표가 비어 빠진 쟁점: ${redo.dropped.map(d => d.title.replace(/^#+\s*/, '')).join(', ')}.` : '';
    row.innerHTML = `<div class="verify bad">⏸ 대조표에서 쟁점을 다 찾지 못해 결론을 쓰지 못했어요.${esc(lost)} "${esc(redo.title)}" 단계부터 다시 작성할 수 있어요(앞 단계는 그대로 둬요). <button type="button">↻ 대조표부터 다시 작성</button></div>`;
    row.querySelector('button').onclick = () => {
      if (controller) return alert('다른 대화가 작성 중이에요. 끝난 뒤에 눌러 주세요.');
      const pg = c.progress;
      // from 이 음수(대조표 단계가 없는 업무)면 배열 길이에 음수를 넣어 오류가 나므로 0 아래로 내려가지 않게 한다
      pg.steps.length = Math.max(0, Math.min(pg.steps.length, redo.from));
      delete pg.table; delete pg.redo; pg.pieces = [];
      save(); send('', true);
    };
  } else {
    row.innerHTML = `<div class="verify bad">⏸ 작성이 중간에 멈췄어요${done ? ` (${done}단계까지 저장됨)` : ''}. <button type="button">▶ 이어서 작성</button></div>`;
    row.querySelector('button').onclick = () => controller ? alert('다른 대화가 작성 중이에요. 끝난 뒤에 눌러 주세요.') : send('', true);
  }
  $('msgs').appendChild(row);
}

const DEFAULT_TASK_PROMPTS = {
  analysis: '신고서 분석해줘',
  qa_reporter: '신고인 문답조서 작성해줘',
  qa_respondent: '피신고인 문답조서 작성해줘',
  qa_written: '서면 문답조서 작성해줘',
  report: '조사결과보고서 작성해줘',
  precheck: '사전조사 결과보고서 작성해줘',
  reason: '결정 이유문 작성해줘',
};
function defaultTaskPrompt() {
  const c = current();
  if (c && c.messages.length) return '';
  const tid = (c ? c.task : taskSel) || '';
  return DEFAULT_TASK_PROMPTS[tid] || '';
}

// 보내기 버튼: 지금 보는 대화가 작성 중이면 "중지", 다른 대화가 작성 중이면 "작성 중…"
function sendLabel() {
  const elsewhere = controller && live?.chatId !== currentId;
  const stopping = Boolean(controller && !elsewhere);
  const defPrompt = defaultTaskPrompt();
  $('send').textContent = !controller ? '보내기' : elsewhere ? '작성 중…' : '중지';
  $('send').classList.toggle('stop', stopping);
  $('send').disabled = !!elsewhere;
  $('input').disabled = !!elsewhere;
  $('input').placeholder = elsewhere
    ? `"${state.chats.find(x => x.id === live.chatId)?.title || '다른 대화'}"에서 작성 중이에요. 한 번에 한 대화만 작성할 수 있어요.`
    : defPrompt
      ? `${defPrompt} (그대로 Enter로 바로 시작 · Tab 자동완성 · 추가 요청만 적어도 돼요)`
      : '질문하거나 사건 자료를 첨부하세요…';
}

// 화면에 메시지 한 개를 붙이고, 내용 칸(DOM)을 돌려준다
function addMessage(m) {
  const row = document.createElement('div');
  if (m.role === 'user') {
    row.className = 'row user';
    const el = document.createElement('div');
    el.className = 'msg user';
    if (m.attachments?.length) {
      const chips = document.createElement('div');
      chips.className = 'chips';
      m.attachments.forEach(a => {
        const role = a.role || inferSourceRole(a, m.attachments);
        const s = document.createElement('span');
        s.className = 'chip';
        s.dataset.role = role;
        const nm = document.createElement('span');
        nm.textContent = '📄 ' + a.name;
        s.appendChild(nm);
        s.appendChild(makeRoleSelect(role, val => { a.role = val; s.dataset.role = val; save(); }));
        s.title = `약 ${tokens((a.text || '').length).toLocaleString()}토큰`;
        chips.appendChild(s);
      });
      el.appendChild(chips);
    }
    const body = document.createElement('div');
    body.className = 'body'; body.textContent = m.content;
    el.appendChild(body);
    row.appendChild(el);
    $('msgs').appendChild(row);
    return el;
  }
  if (m.role === 'tool') {
    row.className = 'row tool-row';
    row.appendChild(toolCard(m));
    $('msgs').appendChild(row);
    return row;
  }
  if (m.role === 'assistant' && !m.content && m.tool_calls?.length) return null;  // 도구 호출만 한 단계는 카드로 표시
  row.className = 'row';
  row.appendChild(mioAvatar(m.typing ? 'bob' : ''));
  const col = document.createElement('div');
  col.className = 'col';
  col.innerHTML = `<div class="name">${esc(botName())}</div>`;
  const el = document.createElement('div');
  el.className = 'msg assistant';
  el.innerHTML = m.typing ? typingHtml() : md(m.content);
  col.appendChild(el);
  if (!m.typing) {
    decorate(el, m);
    const rev = reviewSummaryBox(m);
    if (rev) col.appendChild(rev);
    if (m.regs?.length) {
      const regText = m.regs.map(a => `「${a.reg}」 ${a.no}${a.title ? `(${a.title})` : ''}`).join(' · ');
      if (m.regs.length > 4) {
        const dt = document.createElement('details');
        dt.className = 'verify verify-details';
        dt.innerHTML = `<summary><span>📚 근거로 준 조문 ${m.regs.length}개</span><span class="vd-toggle">목록</span></summary><div class="vd-body">${esc(regText)}</div>`;
        col.appendChild(dt);
      } else {
        col.insertAdjacentHTML('beforeend', `<div class="verify">📚 근거로 준 조문 ${m.regs.length}개: ${esc(regText)}</div>`);
      }
    }
    col.appendChild(actionsBar(m));
  }
  if (m.meta || m.edited) col.insertAdjacentHTML('beforeend', `<div class="meta">${esc([m.meta, m.edited ? '직접 고침' : ''].filter(Boolean).join(' · '))}</div>`);
  row.appendChild(col);
  $('msgs').appendChild(row);
  return el;
}
// 코드블록 복사 버튼 + 확인이 필요한 본문 구간 밑줄 강조(마우스 오버 시 간략 설명)
function inlineHints(m) {
  const out = [], seen = new Set();
  const add = (raw, tip, cls = '') => {
    const r = String(raw || '').trim();
    if (r.length < 2 || seen.has(r)) return;
    seen.add(r);
    out.push({ raw: r, tip, cls });
  };
  (m.check?.missing || []).forEach(f => add(f.raw, `${f.kind}: 첨부 자료에서 찾지 못했어요. 원문을 확인해 주세요`));
  (m.check?.b || []).forEach(x => {
    if (x.kind === '원문에 없는 따온 말') add(x.raw, '인용 확인: 근거 자료에서 그대로 찾지 못한 표현이에요', 'warn');
    else if (x.kind === '진술 주체 불일치') {
      const mRole = String(x.raw || '').match(/^([^:]+):\s*(.+)$/);
      const q = mRole ? mRole[2] : x.raw;
      add(q, `주체 확인: ${mRole ? mRole[1] + ' ' : ''}다른 당사자 자료에 있는 말이에요`, 'warn');
    } else if (x.kind === '답에서 찾지 못한 인정') add(x.raw, '인정 확인: 피신고인 답에서 이 인정 표현을 찾지 못했어요');
    else if (x.kind === '근거와 반대로 쓴 문장') add(x.raw, '극성 확인: 근거 원문과 했다·안 했다가 다르게 보여요', 'warn');
    else if (x.kind === '없는 근거 이름') add(x.raw, '근거 확인: 첨부 자료 목록에 없는 이름이에요');
    else if (x.kind === '신고인 신원 노출') add(String(x.raw).replace(/^[^:]+:\s*/, ''), '신원 확인: 피신고인이 볼 문답에 신고인을 알아볼 수 있는 말이 남아 있어요');
  });
  (m.check?.table || []).filter(r => r.problems?.length).forEach(r => {
    add(r.fact, `대조표 확인: ${r.problems.join('; ')}`, 'warn');
  });
  return out;
}
const byHand = m => Boolean(m.room || m.polish);  // 사람이 적은 글(조사실 문답, 초안 다듬기). 고치는 것도 그 화면에서 한다
const canEdit = m => Boolean(m.content && taskById(m.task) && !byHand(m));
function decorate(el, m) {
  el.querySelectorAll('pre').forEach(pre => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'copy'; b.textContent = '복사';
    b.onclick = () => copyText((pre.querySelector('code') || pre).textContent.trim(), b);
    pre.appendChild(b);
  });
  const hints = inlineHints(m);
  if (!hints.length) return;
  highlight(el, hints);
  if (!canEdit(m)) return;
  const open = mk => openEdit(m, el.closest('.row'), { raw: mk.dataset.raw, tip: mk.dataset.tip, nth: [...el.querySelectorAll('mark.unver')].filter(x => x.dataset.raw === mk.dataset.raw).indexOf(mk) });
  el.querySelectorAll('mark.unver').forEach(mk => {
    mk.tabIndex = 0; mk.setAttribute('role', 'button');
    mk.onclick = () => open(mk);
    mk.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); open(mk); } };
  });
}
function highlight(root, items) {
  const byRaw = new Map();
  items.forEach(f => { if (f.raw && !byRaw.has(f.raw)) byRaw.set(f.raw, f); });
  const keys = [...byRaw.keys()].sort((a, b) => b.length - a.length);
  if (!keys.length) return;
  const re = new RegExp(keys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('button, mark')) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const rawText = node.nodeValue || '';
    if (!re.test(rawText)) continue;
    re.lastIndex = 0;
    let html = '', last = 0;
    for (const m of rawText.matchAll(re)) {
      const f = byRaw.get(m[0]);
      html += esc(rawText.slice(last, m.index));
      const cls = f.cls ? `unver ${f.cls}` : 'unver';
      html += `<mark class="${cls}" data-raw="${esc(f.raw)}" data-tip="${esc(f.tip)}">${esc(m[0])}</mark>`;
      last = m.index + m[0].length;
    }
    html += esc(rawText.slice(last));
    const s = document.createElement('span'); s.innerHTML = html; node.replaceWith(s);
  }
}
(function initHoverTip() {
  if (typeof document === 'undefined' || !document.body) return;
  let tipEl = null;
  const hide = () => { if (tipEl) tipEl.hidden = true; };
  document.addEventListener('mouseover', e => {
    const mk = e.target?.closest?.('mark.unver[data-tip]');
    if (!mk) return;
    if (!tipEl) { tipEl = document.createElement('div'); tipEl.id = 'hoverTip'; tipEl.hidden = true; document.body.appendChild(tipEl); }
    tipEl.textContent = mk.getAttribute('data-tip') || '';
    tipEl.hidden = false;
    if (typeof mk.getBoundingClientRect !== 'function' || typeof tipEl.getBoundingClientRect !== 'function') return;
    const r = mk.getBoundingClientRect(), tr = tipEl.getBoundingClientRect(), pad = 8;
    const vw = window.innerWidth || 1024;
    let left = Math.max(pad, Math.min(r.left, vw - tr.width - pad));
    let top = r.top - tr.height - 6;
    if (top < pad) top = r.bottom + 6;
    tipEl.style.left = left + 'px';
    tipEl.style.top = top + 'px';
  });
  document.addEventListener('mouseout', e => {
    if (e.target?.closest?.('mark.unver[data-tip]')) hide();
  });
  document.addEventListener('scroll', hide, true);
})();
function reviewSummaryBox(m) {
  const ch = m.check;
  const notes = (m.notes || []).filter(Boolean);
  const lines = [];
  let warnCount = 0;
  if (ch) {
    if (ch.missing?.length) {
      warnCount += ch.missing.length;
      lines.push(`⚠ 자료에서 찾지 못한 값 ${ch.missing.length}개: ${ch.missing.map(f => `${f.kind} ${f.raw}`).join(' · ')}`);
    }
    if (ch.order) {
      ch.order.results.forEach(r => {
        if (r.score < 0.85) warnCount++;
        lines.push(`${r.score >= 0.85 ? '✓' : '⚠'} ${r.label} 주문 일치도 ${Math.round(r.score * 100)}%`);
      });
      if (!ch.order.results.length) { warnCount++; lines.push('⚠ 결과물에서 "Ⅱ. 결정(주문)" 부분을 찾지 못했어요.'); }
    }
    if (ch.table) {
      const bad = ch.table.filter(r => r.problems.length);
      warnCount += bad.length;
      if (bad.length) {
        lines.push(`⚠ 대조표 검토: ${ch.table.length}줄 중 ${bad.length}줄 확인 필요`);
        bad.forEach(r => lines.push(`· ${r.fact}: ${r.problems.join('; ')}`));
      }
    }
  }
  notes.forEach(n => {
    const s = String(n).trim();
    if (/^⚠/.test(s)) warnCount++;
    lines.push(s);
  });
  if (!lines.length) {
    if (!ch) return null;
    const d = document.createElement('div');
    d.className = 'verify' + (ch.checked ? ' ok' : '');
    d.textContent = ch.checked ? `✓ 원문 대조 통과 (${ch.checked}개 값 확인)` : '원문 대조: 검사할 값이 없어요.';
    return d;
  }
  const hints = inlineHints(m).length;
  const dt = document.createElement('details');
  dt.className = 'verify verify-details' + (warnCount ? ' bad' : '');
  const head = warnCount
    ? `확인 필요 ${warnCount}건${hints ? ' — 본문의 밑줄 부분을 누르면 원문을 보면서 고칠 수 있어요' : ''}`
    : `검토 메모 ${lines.length}건`;
  dt.innerHTML = `<summary><span>${esc(head)}</span><span class="vd-toggle">목록</span></summary><div class="vd-body">${esc(lines.join('\n'))}</div>`;
  return dt;
}

function downloadMd(m) {
  const c = current();
  const stem = (c?.title || '로컬AI_결과').replace(/[\\/:*?"<>|\n]/g, '_').slice(0, 60);
  const blob = new Blob([m.content.trim() + '\n'], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `${stem}.md`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// 단추를 누르면 펼쳐지는 목록. items: [이름, 설명, 할 일]
function menuButton(label, items, cls = '') {
  const w = document.createElement('div');
  w.className = 'menu';
  w.innerHTML = `<button type="button" class="menu-open ${cls}" aria-haspopup="true" aria-expanded="false">${esc(label)}${ICO_CHEV}</button><div class="menu-list" role="menu" hidden></div>`;
  const [open, list] = w.children;
  const show = on => {
    if (on) menuClose?.();
    list.hidden = !on; open.setAttribute('aria-expanded', String(on));
    menuClose = on ? () => show(false) : null;
    if (!on) return;
    // 아래에 자리가 없으면 위로 펼친다
    const r = open.getBoundingClientRect(), log = $('log').getBoundingClientRect(), h = list.getBoundingClientRect().height + 12;
    list.classList.toggle('up', log.bottom - r.bottom < h && r.top - log.top > h);
    list.querySelector('button')?.focus();
  };
  open.onclick = e => { e.stopPropagation(); show(list.hidden); };
  items.forEach(([name, desc, go]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'menuitem');
    b.innerHTML = `<b>${esc(name)}</b>${desc ? `<span>${esc(desc)}</span>` : ''}`;
    b.onclick = () => { show(false); open.focus(); go(); };
    list.appendChild(b);
  });
  w.onkeydown = e => {
    if (list.hidden) return;
    const all = [...list.querySelectorAll('button')], at = all.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); show(false); open.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus(); }
    else if (e.key === 'Tab') show(false);
  };
  return w;
}
let menuClose = null;
document.addEventListener('click', e => { if (menuClose && !e.target.closest?.('.menu-list')) menuClose(); });

// 결과 아래 단추: 저장, 고치기, 오탈자 검수, 복사. 나머지는 [더 보기]에 넣는다
function actionsBar(m) {
  const wrap = document.createElement('div'), d = document.createElement('div'), c = current(), more = [];
  d.className = 'actions';
  const add = (label, title, go, cls = '') => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.title = title; b.className = cls;
    b.onclick = () => go(b);
    d.appendChild(b);
  };
  const md = ['마크다운(.md)', '글만 담은 파일로 내려받아요', () => downloadMd(m)];
  const free = !controller && !byHand(m);  // 조사실 문답과 직접 적은 초안은 AI가 다시 쓰면 안 된다. 고치는 것도 그 화면에서 한다
  if (canExport(m)) {
    d.appendChild(menuButton('저장', [
      ['한글(.hwpx)', m.files?.length ? '다시 저장해요' : '기관 양식에 맞춰 저장해요', () => saveAs(m, 'hwpx')],
      ['워드(.docx)', '한글 파일을 만들고 워드로도 옮겨요', () => saveAs(m, 'word')],
      ['PDF', '인쇄 창에서 PDF로 저장해요', () => saveAs(m, 'pdf')],
      md
    ], 'primary'));
  } else more.push(['마크다운(.md)으로 저장', ...md.slice(1)]);
  if (m.room && c?.room) add('조사실 화면 열기', '문답을 이어서 적거나 고쳐요', () => roomEnter(c));
  if (m.polish && c?.polish) {
    add('초안 화면 열기', '초안을 고치고 다시 다듬어요', () => polishEnter(c));
    if (c.pick) more.push(['다시 고르기', '대조표에서 넣을 내용을 다시 골라요', () => pickOpen(c)]);
    if (c.blocks) more.push(['블록 다시 놓기', '칸에 넣은 블록을 바꿔요', () => blockOpen(c)]);
  }
  if (canEdit(m)) add('고치기', '화면에서 바로 고쳐요. 고친 글은 원문과 다시 맞춰 보고, 복사와 저장에 그대로 들어가요', () => openEdit(m, wrap.closest('.row')));
  if (m.role === 'assistant' && !m.room && taskById(m.task) && (m.parts?.length || m.content)) add('오탈자 검수', '틀리게 적힌 글자만 찾아요. 고른 것만 고쳐요', () => typoOpen(m));
  add('복사', '글 전체를 복사해요', b => copyText(m.content.replace(/```[^\n]*\n?/g, '').trim(), b));
  if (free && m.task === 'report' && m.parts) {
    more.push(['블록으로 만들기', '이 분석에서 나온 사실을 칸에 끌어다 놓아 새로 만들어요', () => blockOpen(c)]);
    more.push(['결론 방향 바꿔 재작성', '대조표와 확인된 사실은 두고 결론과 조치만 다시 써요', () => {
      if (controller) return;
      const tDef = taskById('report');
      const stepsDef = tDef?.steps || [];
      const tableIdx = stepsDef.findIndex(x => x.review);
      const factsIdx = stepsDef.findIndex(x => x.slot === 'facts');
      if (tableIdx < 0 || !m.parts[tableIdx]) return alert('대조표 단계를 찾지 못해 부분 재작성을 열 수 없어요.');
      const keepUntil = factsIdx > tableIdx && m.parts[factsIdx] ? factsIdx : tableIdx;
      const restored = m.parts.slice(0, keepUntil + 1).map(sp => ({
        part: tDef.labelSteps ? `■ ${sp.title}\n\n${sp.text}` : sp.text,
        sp: { ...sp },
        meta: '',
        notes: [],
        issues: (m.check?.b || []).filter(x => x.step === sp.title)  // 그대로 쓰는 앞 단계의 확인 대기 항목도 따라간다
      }));
      const metaItems = extractIssuesMeta(m.parts[tableIdx].text);
      if (!metaItems.length) return alert('대조표에서 쟁점을 찾지 못해 방향 변경 카드를 열 수 없어요.');
      c.progress = {
        task: 'report',
        steps: restored,
        pieces: [],
        table: m.check?.table || null,
        issueGuidance: m.issueGuidance || null,
        issuePause: { stepIndex: tableIdx, items: metaItems, canKeepFacts: keepUntil === factsIdx, prevGuidance: m.issueGuidance || null, lost: (m.check?.b || []).filter(x => x.kind === LOST_CLAIM).map(x => x.raw) }
      };
      if (c.messages[c.messages.length - 1] === m && !m.edited) c.messages.pop();  // 직접 고친 결과물은 지우지 않고 남긴다
      else c.messages.push({ role: 'user', content: '조사결과보고서 결론 방향 바꿔 재작성', rerunTask: true });
      save(); renderMsgs(); scrollDown(true);
    }]);
  }
  if (free && m.task === 'precheck' && m.parts?.length >= 2) more.push(['판단 방향 바꿔 재작성', 'Ⅰ~Ⅳ는 두고 판단과 검토 의견만 다시 써요', () => {
    if (controller) return;
    const tDef = taskById('precheck');
    const restored = m.parts.slice(0, 2).map(sp => ({
      part: tDef.labelSteps ? `■ ${sp.title}\n\n${sp.text}` : sp.text,
      sp: { ...sp },
      meta: '',
      notes: [],
      issues: (m.check?.b || []).filter(x => x.step === sp.title)  // 그대로 쓰는 앞 단계의 확인 대기 항목도 따라간다
    }));
    c.progress = {
      task: 'precheck',
      steps: restored,
      pieces: [],
      precheckGuide: m.precheckGuide || null,
      precheckPause: { stepIndex: 2, prevGuide: m.precheckGuide || null }
    };
    if (c.messages[c.messages.length - 1] === m && !m.edited) c.messages.pop();  // 직접 고친 결과물은 지우지 않고 남긴다
    else c.messages.push({ role: 'user', content: '사전조사 결과보고서 판단 방향 바꿔 재작성', rerunTask: true });
    save(); renderMsgs(); scrollDown(true);
  }]);
  if (free && m.task && m.parts) more.push(['같은 자료로 다시 작성', '추가 요청을 넣어 처음부터 다시 써요', () => {
    if (controller) return;
    const add = prompt('추가로 반영할 요청이 있으면 입력하세요 (비워 두면 기존 자료로 그대로 다시 작성합니다)', '');
    if (add === null) return;
    const label = taskById(m.task)?.label?.replace(/^\S+\s/, '') || '업무';
    const ask = add.trim() ? `${label} 다시 작성해줘. ${add.trim()}` : `${label} 다시 작성해줘`;
    delete c.progress;
    const userMsg = { role: 'user', content: ask, rerunTask: true };
    c.messages.push(userMsg);
    addMessage(userMsg);
    send(ask, true);
  }]);
  if (free && c && c.messages[c.messages.length - 1] === m) more.push(['다시 생성', '이 답을 지우고 같은 질문으로 다시 써요', () => {
    if (controller) return;
    if (m.task && !confirm('이 결과물을 지우고 처음부터 다시 작성할까요?' + (m.edited ? '\n\n직접 고친 내용도 함께 사라져요.' : ''))) return;
    c.messages.pop();
    delete c.progress;
    renderMsgs();
    send('', true);
  }]);
  if (m.room && m.parts?.length) more.push(['다른 사람 조사하기', '같은 기록에 이 문답까지 넣고 새 조사실을 열어요', () => roomOpenSetup()]);
  if (more.length) d.appendChild(menuButton('더 보기', more));
  const next = m.room ? (m.parts?.length ? 'report' : '') : taskById(m.task)?.next;
  if (next) add(`${taskName(next)} 이어가기 →`, '이 결과와 원래 첨부 자료를 붙여서 다음 일을 시작해요', () => continueTask(m, next), 'next');
  wrap.appendChild(d);
  if (m.files?.length) {
    const box = savedBox(m.files, m.filesOld, f => { m.files.push(f); save(); });
    savedBoxes.set(m, box); wrap.appendChild(box);
  }
  return wrap;
}
const savedBoxes = new WeakMap();
// 워드와 PDF는 저장한 한글 파일에서 만든다. 아직 없거나 그 뒤에 글을 고쳤으면 한글 저장 창부터 연다
function saveAs(m, kind) {
  if (kind !== 'hwpx' && !m.filesOld && m.files?.some(f => /\.hwpx$/i.test(f))) return savedBoxes.get(m)?.make(kind);
  openExport(m, kind);
}
// 저장한 파일: 메시지 아래 별도 상자에 파일마다 [바로 열기] [폴더에서 보기], 한글 파일이면 [워드로 저장] [PDF로 저장]도.
// onAdd: 여기서 만든 워드 파일을 대화에 적어 두는 함수(사건을 종결할 때 함께 지운다)
function savedBox(files, old, onAdd) {
  files = (files || []).filter(f => typeof f === 'string' && f.trim());
  const box = document.createElement('div');
  if (!files.length) return box;
  box.className = 'saved';
  // 윈도우(\)와 맥(/) 경로 구분자를 모두 처리한다
  const sep = Math.max(files[0].lastIndexOf('/'), files[0].lastIndexOf('\\'));
  const dir = sep >= 0 ? files[0].slice(0, sep) : '';
  const isHwpx = f => /\.hwpx$/i.test(f);
  box.innerHTML = `<div class="saved-top"><span class="saved-badge">${ICO_DOC}</span><div><div class="head">${old ? '저장한 뒤에 내용이 바뀌었어요. 다시 저장해야 파일에 들어가요' : `${files.every(isHwpx) ? '한글 ' : ''}파일 ${files.length}개를 저장했어요`}</div><div class="where">저장 위치: ${esc(dir)}</div></div></div>`;
  const note = document.createElement('div');
  note.className = 'where note'; note.hidden = true; note.setAttribute('role', 'status');
  const say = t => { note.textContent = t; note.hidden = !t; };
  const makers = { word: [], pdf: [] };  // [저장] 목록에서 고르면 여기 단추를 대신 누른다
  const addRow = f => {
    const row = document.createElement('div');
    row.className = 'file';
    row.innerHTML = '<span></span><button type="button">바로 열기</button><button type="button">폴더에서 보기</button>';
    row.children[0].textContent = f.split(/[\\/]/).pop();
    row.children[0].title = f;
    const reveal = open => api('/api/reveal', { method: 'POST', body: JSON.stringify({ path: f, open }) }).then(r => r.error && alert(r.error));
    row.children[1].onclick = () => reveal(true);
    row.children[2].onclick = () => reveal(false);
    if (isHwpx(f)) {
      const add = (kind, label, title, run) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = label; b.title = title;
        b.onclick = async () => {
          b.disabled = true; b.textContent = '만드는 중…'; say('');
          try { await run(); }
          catch (e) { alert(`${label} 실패: ${e.message}`); }
          finally { b.disabled = false; b.textContent = label; }
        };
        row.appendChild(b);
        makers[kind].push(b.onclick);
      };
      const warn = (list, what) => list?.length ? ` ${what}에 그대로 옮기지 못한 것: ${list.join(', ')}.` : '';
      add('word', '워드로 저장', '이 한글 파일을 워드(.docx) 파일로도 만들어 같은 폴더에 저장해요', async () => {
        const r = await api('/api/export/word', { method: 'POST', body: JSON.stringify({ path: f, owner: ownerOf() }) });
        if (r.error) throw new Error(r.error);
        addRow(r.file); onAdd?.(r.file);
        say('워드 파일을 같은 폴더에 저장했어요. 한글과 줄 나눔이 조금 다를 수 있으니 열어서 확인해 주세요.' + warn(r.warnings, '워드'));
      });
      add('pdf', 'PDF로 저장', '인쇄 창을 열어요. 거기서 PDF로 저장을 고르세요', async () => {
        const r = await api('/api/export/print', { method: 'POST', body: JSON.stringify({ path: f }) });
        if (r.error) throw new Error(r.error);
        say(`인쇄 창에서 대상(프린터)을 ‘PDF로 저장’으로 고르고 저장하세요. 이렇게 만든 PDF는 위치를 알 수 없어, 사건을 종결할 때 함께 지워지지 않아요.` + warn(r.warnings, 'PDF'));
        await printPage(r);
      });
    }
    box.insertBefore(row, note);
  };
  box.appendChild(note);
  files.forEach(addRow);
  // 인쇄 창은 하나씩만 열 수 있어 PDF는 첫 파일(보고서)만 만들고, 나머지는 그 줄의 단추로 만든다
  box.make = async kind => { for (const run of kind === 'pdf' ? makers.pdf.slice(0, 1) : makers.word) await run(); };
  return box;
}
// 서버가 그린 인쇄용 화면을 보이지 않는 틀에 넣고 브라우저의 인쇄 창을 연다. 틀 안에서는 스크립트가 돌지 않는다(sandbox)
function printPage({ html, title }) {
  document.querySelector('.print-frame')?.remove();
  const f = document.createElement('iframe');
  f.className = 'print-frame'; f.title = '인쇄용 화면'; f.tabIndex = -1;
  f.setAttribute('sandbox', 'allow-same-origin allow-modals');
  f.setAttribute('aria-hidden', 'true');
  return new Promise((ok, no) => {
    f.onload = async () => {
      const old = document.title;
      try {
        await f.contentDocument?.fonts?.ready;
        document.title = title;  // PDF 파일 이름으로 쓰인다
        f.contentWindow.focus(); f.contentWindow.print();
        ok();
      } catch (e) { no(e); }
      finally { setTimeout(() => { document.title = old; }, 1000); }
    };
    f.srcdoc = html;
    document.body.appendChild(f);
  });
}
// 분석 결과 → 다음 업무: 새 대화를 열고 원래 첨부 자료와 결과를 첨부 대기열에 올려 둔다
function continueTask(m, next) {
  const c = current();
  const srcs = c.messages.flatMap(x => x.attachments || []).map(a => ({ name: a.name, text: a.text, role: a.role }));
  const label = taskById(m.task).label.replace(/^\S+\s/, '');
  taskSel = next; $('task').value = next;
  newChat();
  pending = [...srcs, m.asSource ? { ...m.asSource } : { name: `${label} 결과.txt`, text: m.content, role: '기타' }].map(a => ({ ...a, carried: true }));  // 조사실 문답은 AI 결과가 아니라 진술 자료로 넘긴다
  renderPending(); renderMsgs();
  $('input').value = `${taskById(next).label.replace(/^\S+\s/, '')} 작성해줘`;
  $('input').focus();
}
async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text.trim()); const t = btn.textContent; btn.textContent = '복사됨 ✓'; setTimeout(() => btn.textContent = t, 1500); }
  catch { alert('복사하지 못했어요. 직접 드래그해서 복사해 주세요.'); }
}

function typingHtml(text) {
  return `<span class="typing">${esc(text || (charOn() ? botName() + '가 생각 중' : '생각 중'))} <i></i><i></i><i></i></span>`;
}
function toolCard(m) {
  const t = toolIndex[m.tool_name] || { label: m.tool_name, tool: m.tool_name };
  const d = document.createElement('details');
  d.className = 'toolcard' + (m.isError ? ' bad' : '');
  const args = m.args ? JSON.stringify(m.args, null, 0) : '';
  d.innerHTML = `<summary>${m.isError ? '⚠' : '🔧'} <b>${esc(t.label)}</b> · ${esc(t.tool)} ${esc(args.length > 120 ? args.slice(0, 120) + '…' : args)}</summary><pre></pre>`;
  d.querySelector('pre').textContent = m.content;
  return d;
}
// 사용자가 위 내용을 읽으려고 스크롤을 올렸을 때는 강제로 맨 아래로 끌어내리지 않는다
const nearBottom = () => { const el = $('log'); return el.scrollHeight - el.scrollTop - el.clientHeight < 120; };
const scrollDown = (force = false) => {
  const el = $('log');
  if (force || nearBottom()) { el.scrollTop = el.scrollHeight; $('scrollBtn').hidden = true; }
  else $('scrollBtn').hidden = false;
};
$('log').addEventListener('scroll', () => { $('scrollBtn').hidden = nearBottom(); });
$('scrollBtn').onclick = () => scrollDown(true);

// 긴 작업(20초 이상)이 끝났을 때 외부 파일 없이 브라우저 내장 오디오로 부드러운 완료음을 낸다
function playDoneTone() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    [[523.25, 0, 0.14], [659.25, 0.12, 0.22]].forEach(([freq, at, dur]) => {
      const osc = ac.createOscillator(), gain = ac.createGain();
      osc.type = 'sine'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, ac.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.06, ac.currentTime + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + at + dur);
      osc.connect(gain); gain.connect(ac.destination);
      osc.start(ac.currentTime + at); osc.stop(ac.currentTime + at + dur + 0.02);
    });
    setTimeout(() => ac.close().catch(() => {}), 600);
  } catch {}
}
window.addEventListener('focus', () => { if (!controller && document.title.startsWith('✅')) document.title = `${AGENCY.app_name || '조감도'} · ${AGENCY.app_subtitle || '조사·감사 도우미 · 오프라인 로컬 AI'}`; });

function modelContent(m) {
  if (!m.attachments?.length) return m.content;
  return SOURCE_FENCE_RULE + '\n\n' + m.attachments.map(a => `[첨부 파일: ${a.name}]\n${fenceSources(a.text, { rule: false })}`).join('\n\n') + '\n\n' + m.content;
}
function toModel(m) {
  if (m.role === 'tool') return { role: 'tool', tool_name: m.tool_name, content: m.isError ? m.content : fenceSources(m.content) };
  const out = { role: m.role, content: modelContent(m) };
  if (m.tool_calls) out.tool_calls = m.tool_calls;
  return out;
}

function updateBadges() {
  const p = project(projectSel);
  const b = $('projectBadge');
  b.hidden = !p || !projectCtx.files.length;
  b.textContent = `참고 파일 ${projectCtx.files.length}개`;
  const c = current();
  let chars = (p ? projectCtx.chars + 200 : 0) + workRules().length + (charOn() ? character().persona.length : 0);
  const tk = taskOf(c);
  if (tk) chars += tk.system.length;
  else chars += JSON.stringify(activeTools()).length / 2.5;  // 영문·JSON은 글자당 토큰이 적다
  (c?.messages || []).forEach(m => chars += modelContent(m).length);
  pending.forEach(a => chars += a.text?.length || 0);
  const used = tokens(chars);
  const pct = Math.min(100, Math.round((used / Math.max(CTX, 1)) * 100));
  const meter = $('meter');
  meter.style.setProperty('--meter-pct', pct + '%');
  meter.innerHTML = `<span>${used.toLocaleString()} / ${CTX.toLocaleString()}</span><span class="meter-track"><i></i></span>`;
  meter.className = 'badge' + (used > CTX * 0.9 ? ' over' : used > CTX * 0.7 ? ' warn' : '');
}

/* ---------- 첨부 ---------- */
// 자료 등록부 역할 선택 드롭다운(화면에서 자동 추정하고 사람이 고칠 수 있게 한다).
function makeRoleSelect(role, onChange) {
  const roles = sourceRolesList();
  const cur = (role === '모름' || roles.includes(role)) ? role : '기타';
  const sel = document.createElement('select');
  sel.className = 'role-sel';
  sel.dataset.role = cur;
  sel.title = cur === '모름' ? '역할을 확인해 골라 주세요 (신고인/피신고인/참고인 등)' : '자료 역할 (자동 추정 · 클릭해 변경)';
  if (cur === '모름') {
    const unk = document.createElement('option');
    unk.value = '모름'; unk.textContent = '모름(확인 필요)'; unk.selected = true;
    sel.appendChild(unk);
  }
  roles.forEach(v => {
    const opt = document.createElement('option');
    opt.value = v; opt.textContent = v;
    if (v === cur) opt.selected = true;
    sel.appendChild(opt);
  });
  sel.onchange = () => {
    sel.dataset.role = sel.value;  // '모름'이면 빨갛게 보인다(.role-sel[data-role="모름"])
    onChange(sel.value);
  };
  return sel;
}
let pendingCollapsed = null;  // null이면 8개 초과 시 자동 접힘, 사용자가 토글하면 수동 상태 유지
function renderPending() {
  const box = $('pending');
  box.innerHTML = '';
  if (!pending.length) {
    box.classList.remove('collapsed');
    pendingCollapsed = null;
    updateBadges();
    return;
  }
  // 각 파일 역할 초기화 및 경고(모름·오류) 집계
  let totalTok = 0, unknownCnt = 0, errCnt = 0, loadingCnt = 0;
  pending.forEach(a => {
    if (a.loading) loadingCnt++;
    else if (a.error) errCnt++;
    else {
      totalTok += tokens((a.text || '').length);
      const validRole = a.role === '모름' ? '모름' : normalizeSourceRole(a.role);
      const cur = validRole || inferSourceRole(a, pending);
      a.role = cur;
      if (cur === '모름') unknownCnt++;
    }
  });
  const collapsed = pendingCollapsed === null ? (pending.length > 8 && !unknownCnt && !errCnt) : pendingCollapsed;
  box.classList.toggle('collapsed', collapsed);

  // 상단 1줄 요약 바 (첨부 수·토큰·경고·접기/펼치기·모두 빼기)
  const head = document.createElement('div');
  head.className = 'pending-head';
  const summary = document.createElement('span');
  summary.textContent = `📎 첨부 ${pending.length}개` + (loadingCnt ? ` (${loadingCnt}개 읽는 중…)` : '');
  const tokSpan = document.createElement('span');
  tokSpan.className = 'ph-tok';
  tokSpan.textContent = `약 ${totalTok.toLocaleString()}토큰`;
  head.append(summary, tokSpan);
  if (unknownCnt) {
    const w = document.createElement('span');
    w.className = 'ph-warn'; w.textContent = `역할 확인 필요 ${unknownCnt}개`;
    head.appendChild(w);
  }
  if (errCnt) {
    const w = document.createElement('span');
    w.className = 'ph-warn'; w.textContent = `읽기 실패 ${errCnt}개`;
    head.appendChild(w);
  }
  const sp = document.createElement('span'); sp.className = 'spacer'; head.appendChild(sp);
  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button'; toggleBtn.className = 'ph-btn';
  toggleBtn.textContent = collapsed ? `목록 펼치기 (${pending.length})` : '접기';
  toggleBtn.onclick = () => { pendingCollapsed = !collapsed; renderPending(); };
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button'; clearBtn.className = 'ph-btn'; clearBtn.textContent = '모두 빼기';
  clearBtn.onclick = () => { pending.forEach(a => a.abort?.abort()); pending = []; renderPending(); };
  head.append(toggleBtn, clearBtn);
  box.appendChild(head);

  // 스크롤 가능한 칩 목록 (오류·역할 확인 필요 파일을 맨 위에 우선 노출)
  const list = document.createElement('div');
  list.className = 'pending-list';
  const order = pending.map((a, i) => ({ a, i })).sort((x, y) => {
    const p = it => it.error ? 0 : it.role === '모름' ? 1 : it.loading ? 2 : 3;
    return p(x.a) - p(y.a) || x.i - y.i;
  });
  order.forEach(({ a, i }) => {
    const s = document.createElement('span');
    s.className = 'chip' + (a.loading ? ' loading' : '') + (a.error ? ' bad' : '');
    const nm = document.createElement('span');
    nm.textContent = (a.error ? '⚠ ' : '📄 ') + a.name +
      (a.loading ? ' · ' + loadingText(a) : a.error ? ' · ' + a.error : ` · 약 ${tokens(a.text.length).toLocaleString()}토큰${a.cut ? ` · ⚠ ${cutText(a.cut)}` : ''}`);
    s.appendChild(nm);
    if (!a.error) {
      s.dataset.role = a.role;
      s.appendChild(makeRoleSelect(a.role, val => { a.role = val; a.roleManual = true; s.dataset.role = val; renderPending(); }));
    }
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'icon'; x.textContent = '✕'; x.title = a.loading ? '읽기 그만두고 빼기' : '첨부 취소';
    x.onclick = () => { a.abort?.abort(); pending.splice(i, 1); renderPending(); };
    s.appendChild(x);
    list.appendChild(s);
  });
  box.appendChild(list);
  // 실시간 첨부 가이드 배너: 분량 과다·파일 다수·불필요 규정 등 실무 실수를 전송 전에 바로 알려 준다
  const curTaskId = (current() ? current().task : taskSel) || '';
  const readyFiles = pending.filter(a => !a.loading && !a.error);
  const regFiles = readyFiles.filter(a => a.role === '규정');
  const imgFiles = pending.filter(a => /\.(png|jpe?g|gif|heic|webp|bmp|tiff?)$/i.test(a.name));
  const guideMsgs = [];
  let guideLevel = 'info';
  const cap = rawCapacity(taskById(curTaskId)), chars = readyFiles.reduce((n, a) => n + (curTaskId === 'qa_respondent' && a.role === '규정' ? 0 : a.text.length), 0);
  if (chars > cap && curTaskId) {
    guideLevel = chars > cap * 3 ? 'over' : 'warn';
    guideMsgs.push(`첨부가 약 ${roundChars(chars)}로, 이 업무에서 원문 그대로 읽는 분량(약 ${roundChars(cap)})을 넘어요. 넘는 만큼은 사건과 가까운 문장만 골라 넣으니, 중복·배경 문서를 빼면 더 정확해요.`);
  } else if (chars > cap) {
    guideLevel = 'over';
    guideMsgs.push(`첨부가 약 ${roundChars(chars)}로, 일반 대화에서 읽을 수 있는 분량(약 ${roundChars(cap)})을 넘어요. 첫 화면에서 "기록에 질문하기"를 고르면 가까운 대목을 찾아 읽어요.`);
  }
  if (curTaskId === 'qa_respondent' && regFiles.length) {
    guideMsgs.push(`피신고인 문답조서에서는 규정 파일(${regFiles.length}개)이 자동 제외됩니다. 빼셔도 됩니다. 단체가 제출한 결과보고서·업무일지·조직도처럼 질문에 제시할 객관 자료라면 역할을 [기관 회신]으로 바꿔 주세요.`);
  } else if (regFiles.length && REGS_COUNT === 0) {
    guideMsgs.push('규정 파일은 매번 첨부하지 말고 왼쪽 "규정 보관함"에 등록해 두면 관련 조문만 정확히 발췌합니다.');
  }
  if (imgFiles.length >= 3) {
    guideMsgs.push(`이미지 파일이 ${imgFiles.length}장입니다. CPU 전용 PC에서는 장당 1~2분 걸릴 수 있으니 꼭 필요한 캡처만 넣으세요.`);
  }
  if (guideMsgs.length) {
    const g = document.createElement('div');
    g.className = 'pending-guide ' + guideLevel;
    g.innerHTML = `<ul>${guideMsgs.slice(0, 2).map(m => `<li>${esc(m)}</li>`).join('')}</ul><button type="button" class="pg-link">가이드 보기</button>`;
    g.querySelector('.pg-link').onclick = () => openGuide();
    box.appendChild(g);
  }
  updateBadges();
}
// 읽는 중 표시: 걸린 시간과, 오래 걸리면 그 이유(스캔본 문자 인식 등)를 알려 준다
function loadingText(a) {
  if (!a.start) return '차례를 기다리는 중…';
  const sec = Math.round((Date.now() - a.start) / 1000);
  const t = sec >= 5 ? ` ${duration(sec * 1000)}` : '';
  if (/\.(png|jpe?g|gif|heic|webp|bmp|tiff?)$/i.test(a.name)) return `이미지 읽는 중${t}(보통 30초~1분)…`;
  if (/\.pdf$/i.test(a.name) && sec >= 30) return `읽는 중${t}… 스캔본이면 쪽마다 문자 인식을 해서 쪽수가 많으면 몇 분~수십 분 걸려요. 급하면 ✕로 빼세요`;
  if (sec >= 60) return `읽는 중${t}… 오래 걸리면 ✕로 빼고 hwpx·pdf로 다시 저장해 넣어 보세요`;
  return `읽는 중${t}…`;
}
// 자료 투입 전 점검(동봉 스킬 preflight.mjs + server/skills.py) 결과로 모델에 넣을지 정한다. 첨부·프로젝트 폴더·도구 결과가 모두 거친다.
// [차단](원본에 이미 [S001] 같은 근거 번호가 있음 등): 넣지 않는다. 근거 번호 위조를 막기 위해 사람이 원문 출처를 먼저 확인해야 한다.
// [확인 필요](AI 지시문 의심 줄 등): 걸린 줄을 보여 주고, 사람이 확인했다고 눌러야 넣는다.
function precheckGate(name, pc) {
  if (pc?.block?.length) return false;  // Node·동봉 스킬이 없는 PC 는 목록이 비어 있어 그대로 통과한다(읽기는 막지 않는다)
  if (pc?.review?.length) {
    const lines = (pc.lines || []).slice(0, 5).map(([n, t]) => `${n}번째 줄: ${t}`);
    return confirm(`「${name}」 자료 점검 결과 확인이 필요해요.\n\n- ${pc.review.join('\n- ')}\n\n` + (lines.length ? lines.join('\n') + '\n\n' : '')
      + '위 내용을 읽고 자료로 써도 되면 [확인]을 누르세요. [취소]하면 이 자료는 모델에 넣지 않아요.');
  }
  return true;
}
// 여러 파일은 모두 먼저 목록에 올리고 두 개씩 동시에 읽는다(한 파일이 오래 걸려도 나머지는 계속 읽히게)
async function addFiles(files) {
  // 맥·exFAT 은 파일 이름을 NFD(자모 분리)로 준다. 검사 함수·근거 이름 대조가 모두 NFC 라 여기서 맞춘다
  const items = files.map(f => {
    const name = f.name.normalize('NFC');
    return { f, a: { name, role: inferSourceRole({ name, text: '' }), loading: true } };
  });
  items.forEach(x => pending.push(x.a));
  renderPending();
  const timer = setInterval(() => { if (pending.some(a => a.loading)) renderPending(); }, 1000);
  const queue = [...items];
  const worker = async () => {
    for (let x; (x = queue.shift());) {
      const { f, a } = x;
      if (!pending.includes(a)) continue;  // 기다리는 동안 ✕로 뺀 파일
      a.start = Date.now(); a.abort = new AbortController();
      try {
        const r = await api('/api/extract?name=' + encodeURIComponent(f.name), { method: 'POST', body: f, signal: a.abort.signal });
        if (r.error) a.error = r.error;
        else if (!precheckGate(a.name, r.precheck)) {
          if (r.precheck?.block?.length) a.error = '[차단] ' + r.precheck.block.join(' ');
          else { pending.splice(pending.indexOf(a), 1); }  // [확인 필요]를 사람이 확인하지 않음 → 첨부하지 않는다
        } else {
          a.text = String(r.text || '').normalize('NFC');
          if (r.cut) a.cut = r.cut;
          if (r.precheck?.review?.length) a.reviewed = r.precheck.review;
          // 본문을 읽은 뒤 성명·표지 기반 역할로 보정한다(사람이 이미 고쳤으면 그대로 둔다).
          if (!a.roleManual) a.role = inferSourceRole({ name: a.name, text: a.text }, pending);
        }
      } catch (e) { a.error = e.name === 'AbortError' ? '취소함' : e.message; }
      a.loading = false; delete a.abort; renderPending();
    }
  };
  await Promise.all([worker(), worker()]);
  clearInterval(timer);
}
$('attach').onclick = () => $('fileInput').click();
$('fileInput').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
let dragDepth = 0;
// 대화 상자가 열려 있으면 뒤 화면의 첨부로 들어가지 않게 한다
const dialogOpen = () => Boolean(document.querySelector('dialog[open]'));
document.addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files') && !dialogOpen()) { dragDepth++; $('drop').classList.add('on'); } });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.remove('on'); } });
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; $('drop').classList.remove('on');
  if (e.dataTransfer.files.length && !dialogOpen()) addFiles([...e.dataTransfer.files]);
});
// 대화 상자 속 끌어다 놓기 칸: 끌고 있는 동안 .on, 놓으면 파일 목록을 넘긴다(뒤 화면 첨부로 새지 않게 막는다)
function wireDrop(el, fn) {
  el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('on'); });
  el.addEventListener('dragleave', () => el.classList.remove('on'));
  el.addEventListener('drop', e => {
    e.preventDefault(); e.stopPropagation(); el.classList.remove('on');
    const files = [...e.dataTransfer.files];
    if (files.length) fn(files);
  });
}

/* ---------- 보내기 ---------- */
// 모델에 한 번 요청하고, 답변을 bubble에 실시간으로 그린다. {content, tool_calls, meta} 반환
// 같은 줄이 되풀이되면(소형 모델이 같은 문장을 끝없이 반복하는 경우) true: 최근 줄 12개 중 같은 줄이 3번 이상
function normLoopLine(l) {
  // 앞쪽 연번(| 12 |, 12., 12))·문장 끝 [자료명]·표 칸 구분은 빼고 비교한다(연번만 늘려 가는 표 반복도 잡히게)
  return l.replace(/^\s*(?:\|\s*\d+\s*\||\d+[.)])\s*/, '').replace(/\[[^\]]*\]/g, '').replace(/[|\s]+/g, ' ').trim();
}
// 표 머리줄(바로 다음 줄이 |---| 구분줄인 줄)과 구분줄은 반복으로 세지 않는다. 대조표는 쟁점마다 같은 머리줄로 표를 새로 열어서,
// 이것까지 세면 쟁점 셋째 표의 머리줄에서 '반복'으로 끊겼다(구분줄이 아직 안 나온 마지막 줄도 같은 꼴이면 뺀다).
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
function tableFrameKeys(rawLines) {
  const keys = new Set();
  rawLines.forEach((l, i) => { if (/^\s*\|/.test(l) && TABLE_SEP_RE.test(rawLines[i + 1] || '')) keys.add(normLoopLine(l)); });
  return keys;
}
function looping(text) {
  const raw = text.split('\n');
  const frame = tableFrameKeys(raw);
  const lines = raw.filter(l => !TABLE_SEP_RE.test(l)).map(normLoopLine).filter(l => l.length >= 15 && !frame.has(l)).slice(-12);
  const n = new Map();
  for (const l of lines) { n.set(l, (n.get(l) || 0) + 1); if (n.get(l) >= 3) return true; }
  return false;
}
// 멈춤 감지. 첫 글자 전(모델 올리기·긴 자료 읽기)에는 시간으로 끊지 않는다: 12b 같은 큰 모델은 CPU에서 읽기만 25분을 넘길 수 있다.
// 대신 ALIVE_EVERY마다 엔진(Ollama·llama-server)에 살아 있는지 묻고, ALIVE_MISS번 연달아 답이 없을 때만 끊는다.
// 엔진은 읽는 동안에도 바로 답한다(12b-it-qat로 6,746토큰을 읽는 동안 46번 물어 모두 0.02초 안에 답함, 2026-12-21).
// 답이 오기만 하면(404 포함) 살아 있는 것으로 본다. llama-server에는 /api/version이 없을 수 있다.
// 글자가 나오기 시작한 뒤에는 STALL_NEXT 동안 새 글자가 없을 때 끊는다.
const STALL_NEXT = 5 * 60e3, ALIVE_EVERY = 15e3, ALIVE_MISS = 4, ALIVE_WAIT = 10e3;

async function streamOnce(messages, tools, bubble, opts = {}) {
  const body = { model: $('model').value, think: !!opts.think, stream: true, messages };
  // num_ctx: 서버가 알려 준 기억 한도를 매번 밝힌다(요청마다 달라지면 앞부분이 말없이 잘릴 수 있다).
  // num_thread: 윈도우 6 물리코어 CPU 등에서 하이퍼스레딩 경합으로 토큰 속도가 떨어지는 현상을 막는다.
  // repeat_penalty 1.0: 반복 벌점을 끈다. 벌점이 있으면 원문 인용·자료 이름처럼 같은 말을 되풀이해야 하는 곳에서 글자를 바꿔 쓴다.
  // 온도(temperature)는 부르는 쪽이 정한다(보고서 0.3, 뽑기·검토 0.1).
  body.options = { ...(CTX_KNOWN ? { num_ctx: CTX } : {}), ...(THREADS > 0 ? { num_thread: THREADS } : {}), repeat_penalty: 1.0, ...(opts.options || {}), ...(opts.maxTokens ? { num_predict: opts.maxTokens } : {}) };
  const promptEst = tokens(messages.reduce((n, m) => n + String(m.content || '').length, 0));
  let promptEval = 0, promptCached = 0;
  if (tools.length) body.tools = tools;
  if (opts.format) body.format = opts.format;
  // 요청별 AbortController: 조기 중단·멈춤 감지 시 서버(Ollama) 생성까지 즉시 끊어 다음 단계 대기열이 막히지 않게 한다
  const reqAbort = new AbortController();
  const onUserAbort = () => reqAbort.abort();
  if (controller?.signal?.aborted) reqAbort.abort();
  else controller?.signal?.addEventListener('abort', onUserAbort, { once: true });
  const dec = new TextDecoder();
  let reader = null, buf = '', content = '', thinking = '', calls = [], meta = '', stalled = '';
  const t0 = Date.now();
  let last = 0, firstTok = 0, tokCount = 0, lastRender = 0, endedEarly = false;  // 마지막 수신 / 첫 토큰 / 대략 생성 토큰 수 / 마지막 화면 갱신
  const RENDER_MS = 100;
  const renderThinking = now => {
    const body = esc(thinking.length > 4000 ? '…\n' + thinking.slice(-4000) : thinking);
    return `<details class="think-box" open><summary>💭 생각하는 중 (${thinking.length.toLocaleString()}자 · ${Math.floor((now - t0) / 60e3)}분째)</summary><pre>${body}</pre></details>`;
  };
  const checkGuards = () => {
    // 이 단계가 다음 장까지 쓰기 시작하면 거기서 끊는다(쓸데없이 기다리지 않게)
    const cut = opts.later ? cutLater(content, opts.later) : -1;
    if (cut >= 0) { content = content.slice(0, cut).trimEnd(); return 'cut'; }
    // 조사기록목록처럼 행 수가 정해진 표에서 모델이 행을 끝없이 늘려 쓰면 상한 직후 끊는다
    if (opts.maxRecordRows) {
      const lines = content.split('\n');
      let rows = 0, cutIdx = -1;
      for (let idx = 0; idx < lines.length; idx++) {
        if (/^\s*\|\s*\d+\s*\|/.test(lines[idx])) {
          rows++;
          if (rows === opts.maxRecordRows + 1) cutIdx = idx;
          if (rows > opts.maxRecordRows + 2) {
            content = lines.slice(0, cutIdx).join('\n').trimEnd();
            meta = (meta ? meta + ' · ' : '') + '표 행 수 상한 도달로 끊음';
            return 'rows';
          }
        }
      }
    }
    // 같은 문장을 되풀이하면 반복 앞에서 끊는다(JSON 구조화 출력은 제외)
    if (!opts.format && looping(content.slice(-3000))) {
      const seen = new Set(), keep = [], all = content.split('\n'), frame = tableFrameKeys(all);
      for (const l of all) { const k = normLoopLine(l); if (k.length >= 15 && seen.has(k) && !frame.has(k) && !TABLE_SEP_RE.test(l)) continue; seen.add(k); keep.push(l); }
      content = keep.join('\n').trimEnd();
      meta = (meta ? meta + ' · ' : '') + '같은 문장 반복을 감지해 끊음';
      return 'loop';
    }
    if (!content && looping(thinking.slice(-3000))) { stalled = '생각이 같은 내용을 되풀이해서 끊었어요'; return 'stall'; }
    return '';
  };
  // 진행 표시와 멈춤 감지: fetch 응답 헤더 대기 단계부터 감시한다.
  // 첫 글자 전에는 엔진 생존만 확인해(서버 무응답이면 약 1분 안에 끊는다) 모델 크기·자료 길이와 상관없이 기다린다.
  let misses = 0, probing = false, finished = false;
  const stop = why => {
    if (finished || stalled) return;
    stalled = why;
    reqAbort.abort();
    reader?.cancel().catch(() => {});
  };
  const probeAlive = () => {
    probing = true;
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ALIVE_WAIT);
    fetch(OLLAMA + '/api/version', { signal: ac.signal, cache: 'no-store' })
      .then(() => { misses = 0; }, () => { misses++; })
      .finally(() => {
        clearTimeout(tm);
        probing = false;
        if (!last && misses >= ALIVE_MISS) stop(`AI 엔진이 ${Math.round(ALIVE_MISS * ALIVE_EVERY / 60e3)}분 넘게 응답하지 않았어요`);
      });
  };
  const watch = setInterval(() => {
    const now = Date.now();
    if (last && now - last > STALL_NEXT) return stop(`${Math.round(STALL_NEXT / 60e3)}분 동안 새 글자가 나오지 않았어요`);
    if (!last && !probing) probeAlive();
    if (!content && !thinking) bubble.innerHTML = typingHtml(`자료를 읽는 중 (${Math.floor((now - t0) / 60e3)}분째)`);
  }, ALIVE_EVERY);
  try {
    const r = await fetch(OLLAMA + '/api/chat', { method: 'POST', signal: reqAbort.signal, body: JSON.stringify(body) });
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
    reader = r.body.getReader();
    read: for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      last = Date.now();
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const d = JSON.parse(line);
        if (d.error) throw new Error(d.error);
        const cPart = d.message?.content || '', tPart = d.message?.thinking || '';
        if (cPart || tPart) {
          if (!firstTok) firstTok = last;
          tokCount++;
        }
        content += cPart;
        thinking += tPart;
        if (d.message?.tool_calls) calls.push(...d.message.tool_calls);
        if (d.done) {
          if (d.prompt_eval_count) promptEval = d.prompt_eval_count;
          // Ollama(prompt_eval_cached_count)와 llama-server(timings.cache_n) 양쪽의 KV 캐시 재사용 토큰 수를 읽는다.
          const cached = d.prompt_eval_cached_count || d.timings?.cache_n || 0;
          if (cached) promptCached = cached;
        }
        if (d.done && d.eval_duration) {
          meta = `${$('model').value} · ${(d.eval_count / d.eval_duration * 1e9).toFixed(1)} 토큰/초`;
          const totalPrompt = (d.prompt_eval_count || 0) + (promptCached || 0);
          if (totalPrompt) meta += ` · 기억 사용 ${(totalPrompt + d.eval_count).toLocaleString()}토큰`;
          if (promptCached) meta += ` · 캐시 ${promptCached.toLocaleString()}토큰 재사용`;
          if (d.done_reason === 'length' && opts.maxTokens) meta += ' · 길이 한도에서 멈춤';
        }
      }
      if (live && firstTok && last > firstTok + 400) live.speed = (tokCount / ((last - firstTok) / 1000)).toFixed(1);
      const now = Date.now();
      if (now - lastRender < RENDER_MS) continue;
      lastRender = now;
      const hit = checkGuards();
      if (hit) {
        endedEarly = true;
        reqAbort.abort();
        reader.cancel().catch(() => {});
        if (hit !== 'stall') bubble.innerHTML = md(content);
        break read;
      }
      if (content && !opts.format) { bubble.innerHTML = md(content); scrollDown(); }
      else if (thinking) { bubble.innerHTML = renderThinking(now); scrollDown(); }
    }
    if (!endedEarly && !stalled) {
      checkGuards();
      if (content) { bubble.innerHTML = md(content); scrollDown(); }
    }
  } catch (e) {
    if (!stalled && !(endedEarly && e?.name === 'AbortError')) throw e;
  } finally {
    finished = true;
    clearInterval(watch);
    controller?.signal?.removeEventListener('abort', onUserAbort);
  }
  if (stalled) throw localError(`${stalled}. 모델이 멈춘 것 같아 이 단계를 중단했어요. 끝난 단계는 저장돼 있으니 [이어서 작성]을 눌러 다시 시도해 주세요.`);
  return { content, tool_calls: calls, meta, promptEval, promptCached, promptEst };
}
// 모델이 실제로 읽은 입력(새로 읽은 토큰 + KV 캐시 재사용 토큰)이 우리가 셈한 양보다 크게 적으면 앞부분이 잘렸을 수 있다.
// 한국어 자료에서 실제/추정 비율은 보통 0.85 안팎이라(가상사건으로 잼) 0.7 아래만 알린다. 짧은 요청은 비율이 들쭉날쭉해 보지 않는다.
function truncWarn(out, label) {
  const read = (out?.promptEval || 0) + (out?.promptCached || 0);
  if (!read || !out.promptEst || out.promptEst < 2000 || read >= out.promptEst * 0.7) return '';
  return `⚠ ${label}: 모델이 읽은 양(${read.toLocaleString()}토큰)이 넣은 양(약 ${out.promptEst.toLocaleString()}토큰)보다 많이 적어요. 자료 앞부분이 잘렸을 수 있으니 이 부분은 원문과 꼭 대조해 주세요.`;
}

async function runTool(call) {
  const name = call.function?.name;
  let args = call.function?.arguments || {};
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
  const t = toolIndex[name];
  if (!t) return { content: `알 수 없는 도구: ${name}`, isError: true, args };
  if (!toolOn(t.server)) return { content: '사용자가 이 도구를 꺼 두었습니다.', isError: true, args };
  // 실행 전 서버 점검: 경로가 프로젝트 폴더 안인지 확인하고, 한 번만 쓰는 실행 토큰을 받는다
  const folder = project(current()?.projectId)?.folder || '';
  const prep = await api('/api/mcp/prepare', { method: 'POST', body: JSON.stringify({ server: t.server, tool: t.tool, arguments: args, folder }) });
  if (prep.error || !prep.token) return { content: prep.error || '도구 실행 점검에 실패했어요.', isError: true, args };
  if ((t.confirm || prep.confirm) && !confirm(`${botName()}가 "${t.label}" 도구를 실행하려고 해요.\n\n${JSON.stringify(args, null, 2).slice(0, 1200)}\n\n실행할까요?`))
    return { content: '사용자가 실행을 거부했습니다. 다른 방법을 제안하거나 이유를 물어보세요.', isError: true, args };
  const r = await api('/api/mcp/call', { method: 'POST', body: JSON.stringify({ token: prep.token }) });
  // 도구가 읽어 온 파일도 자료다. 첨부·폴더와 같은 점검을 거친다
  const pc = r.isError ? null : await api('/api/precheck', { method: 'POST', body: JSON.stringify({ text: r.text || '' }) }).catch(() => null);
  if (pc?.block?.length) return { content: '자료 점검에서 막혔습니다: ' + pc.block.join(' '), isError: true, args };
  if (!precheckGate(`${t.label} 결과`, pc)) return { content: '자료에 지시문으로 의심되는 줄이 있어 사용자가 넣지 않기로 했습니다.', isError: true, args };
  return { content: r.text, isError: r.isError, args };
}

// resume: 중간에 멈춘 대화를 이어서 작성(새 메시지 없이 마지막 질문에 다시 답한다. 업무는 끝난 단계부터 이어서)
async function send(text, resume = false) {
  if (controller) return;
  let c;
  if (resume) {
    c = current();
    text = [...c.messages].reverse().find(m => m.role === 'user')?.content || '';
    $('msgs').querySelector('.resume-row')?.remove();
  } else {
    if (pending.some(a => a.loading)) { alert('첨부 파일을 아직 읽는 중이에요. 잠시 후 보내 주세요.'); return; }
    const failed = pending.filter(a => a.error);
    if (failed.length) {
      alert(`읽기에 실패한 첨부 파일이 있어 그대로 보낼 수 없어요:\n- ${failed.map(a => `${a.name} (${a.error})`).join('\n- ')}\n\n문제가 있는 파일을 ✕로 빼거나 다시 첨부한 뒤 보내 주세요.`);
      return;
    }
    // 문답·진술 자료 중 역할을 판정하지 못한('모름') 파일이 있으면 보내기 전에 칩 드롭다운에서 고르게 한다.
    const unknownRole = pending.filter(a => a.text && (a.role || inferSourceRole(a, pending)) === '모름');
    if (unknownRole.length) {
      alert(`역할을 확인해야 할 문답·진술 자료가 있어요:\n- ${unknownRole.map(a => a.name).join('\n- ')}\n\n첨부 칩의 드롭다운에서 [신고인 / 피신고인 / 참고인] 등 역할을 고른 뒤 다시 보내 주세요.`);
      return;
    }
    const attachments = pending.filter(a => a.text).map(a => ({ name: a.name.normalize('NFC'), text: a.text.normalize('NFC'), role: a.role || inferSourceRole(a, pending), ...(a.cut ? { cut: a.cut } : {}) }));
    if (!text && !attachments.length) return;
    if (!current() || (current().projectId || '') !== projectSel) newChat();
    c = current();
    // 이미 업무 결과가 나온 대화에 새 파일을 첨부할 때는 바로 처음부터 다시 돌리지 않고 사용자 의도를 묻는다.
    let followupOnly = false;
    if (attachments.length && taskOf(c) && c.messages.some(m => m.role === 'assistant')) {
      const rerun = confirm('이 자료를 더해 업무를 처음부터 다시 작성할까요?\n\n[확인] 이 자료를 더해 업무 다시 작성\n[취소] 이 자료에 대해서만 이어서 질문');
      if (!rerun) followupOnly = true;
    }
    pending = []; renderPending();
    delete c.progress;  // 새로 보내면 멈췄던 작업은 버린다
    $('msgs').querySelector('.resume-row')?.remove();
    const userMsg = { role: 'user', content: text || '첨부한 파일을 요약해줘.' };
    if (attachments.length) userMsg.attachments = attachments;
    if (followupOnly) userMsg.followupOnly = true;
    if (c.task === 'precheck' && !followupOnly) {
      const pcGuide = readPrecheckGuide();
      if (pcGuide) userMsg.precheckGuide = pcGuide;
    }
    if (!c.messages.length && !c.renamed) { c.title = autoTitle(c, text || attachments[0].name); renderList(); }
    if ($('msgs').querySelector('.empty')) $('msgs').innerHTML = '';
    c.messages.push(userMsg);
    addMessage(userMsg);
  }
  let bubble = addMessage({ role: 'assistant', typing: true });
  scrollDown(true); save();

  controller = new AbortController();
  live = { chatId: c.id, row: bubble.closest('.row'), speed: '' };
  document.title = '⏳ 작성 중 · 로컬 AI';
  sendLabel(); renderList();
  // 걸린 시간: 작성 중에는 답 아래에 경과 시간과 실시간 토큰 속도를 표시한다
  const t0 = Date.now();
  let leftOut = [];
  const tick = setInterval(() => {
    const col = live?.row?.querySelector('.msg')?.parentElement;
    if (!col) return;
    let el = col.querySelector('.meta.elapsed');
    if (!el) { el = document.createElement('div'); el.className = 'meta elapsed'; col.appendChild(el); }
    el.textContent = `⏱ ${duration(Date.now() - t0)} 지남` + (live.speed ? ` · 약 ${live.speed} 토큰/초` : '');
  }, 1000);
  let final = null;
  try {
    const p = project(c.projectId);
    let ctx = { files: [] };
    if (p) { bubble.innerHTML = typingHtml('참고 파일 읽는 중'); ctx = await loadProjectCtx(true); leftOut.push(leftOutNote(p)); }
    leftOut.push(cutNote(c, ctx));
    const task = taskOf(c);
    if (task) final = await runTask(c, task, bubble, text, ctx);
    const tools = task ? [] : activeTools();
    let sys = systemPrompt(p, ctx, tools);
    // 일반 대화: 규정·법령을 묻는 것 같으면 등록된 근거 규정에서 관련 조문을 찾아 붙인다
    let chatRegs = [];
    if (!task) {
      const asks = c.messages.filter(m => m.role === 'user').slice(-2).map(m => m.content).join('\n');
      if (REG_ASK.test(asks)) {
        chatRegs = (await api('/api/regs/search', { method: 'POST', body: JSON.stringify({ query: asks, k: 5 }) }).catch(() => ({}))).articles || [];
        if (chatRegs.length) sys += '\n\n## 등록된 근거 규정에서 찾은 조문\n규정에 관한 질문에는 아래 조문을 근거로 답하고, 「규정명」 제○조처럼 출처를 밝힌다. 아래에 없는 내용은 지어내지 말고 "등록된 규정에서 찾지 못했다"고 말한다.\n\n' +
          chatRegs.map(a => `[「${a.reg}」${a.date ? ` (${a.date} 시행)` : ''}] ${a.text}`).join('\n\n');
      }
    }
    for (let round = 0; !task; round++) {
      const useTools = round < MAX_TOOL_ROUNDS ? tools : [];
      const historyChars = c.messages.reduce((n, m) => n + modelContent(m).length, 0);
      const toolChars = useTools.length ? JSON.stringify(useTools).length / 2.5 : 0;
      const need = tokens(sys.length + historyChars + toolChars) + 3000;
      if (need > CTX) throw localError(`이 대화(이전 기록·첨부·도구 결과 포함)가 기억 한도를 넘어요(약 ${need.toLocaleString()} / ${CTX.toLocaleString()}토큰). 앞부분이 잘린 채로 답하지 않도록 멈췄어요. 새 대화를 열거나 첨부를 줄여 주세요.`);
      const messages = [{ role: 'system', content: sys }].concat(c.messages.map(toModel));
      const out = await streamOnce(messages, useTools, bubble);
      if (!out.tool_calls.length) {
        final = { role: 'assistant', content: out.content, meta: '' };
        if (chatRegs.length) final.regs = chatRegs.map(a => ({ reg: a.reg, date: a.date, no: a.no, title: a.title }));
        break;
      }
      // 도구 호출: 기록하고 실행한 뒤 결과를 붙여 다시 묻는다
      c.messages.push({ role: 'assistant', content: out.content, tool_calls: out.tool_calls });
      bubble.closest('.row').remove();
      if (out.content && currentId === c.id) addMessage({ role: 'assistant', content: out.content });
      for (const call of out.tool_calls) {
        const t = toolIndex[call.function?.name];
        const wait = addMessage({ role: 'assistant', typing: true });
        if (currentId !== c.id) wait.closest('.row').remove();  // 다른 대화를 보고 있으면 그 화면에 붙이지 않는다
        wait.innerHTML = typingHtml(`${t ? t.label : '도구'} 사용 중`);
        const res = await runTool(call);
        wait.closest('.row').remove();
        const tm = { role: 'tool', tool_name: call.function?.name, content: res.content, args: res.args, isError: res.isError };
        c.messages.push(tm); if (currentId === c.id) addMessage(tm); save();
      }
      bubble = addMessage({ role: 'assistant', typing: true });
      live.row = bubble.closest('.row');
      if (currentId !== c.id) live.row.remove();
      scrollDown();
    }
  } catch (e) {
    if (e.name === 'AbortError' && c.progress) {
      bubble.closest('.row')?.remove();  // 업무는 끝난 단계까지 저장돼 있으니 [이어서 작성]으로 계속한다
    } else if (e.name === 'AbortError') {
      const partial = bubble.textContent.trim();
      if (partial && !bubble.querySelector('.typing')) final = { role: 'assistant', content: partial, meta: '중지됨' };
      else bubble.closest('.row')?.remove();
    } else {
      bubble.className = 'msg error';
      bubble.textContent = '앗, 오류가 났어요: ' + e.message + (e.local ? '' : ' (서버가 켜져 있는지 확인해 주세요)');
      if (!e.local) checkServer();
    }
  } finally {
    clearInterval(tick);
    const elapsed = Date.now() - t0;
    if (final) {
      leftOut = leftOut.filter(Boolean);
      if (leftOut.length) final.notes = [...leftOut, ...(final.notes || [])];
      const stopped = final.meta === '중지됨';
      final.meta = [stopped ? '' : final.meta, (resume ? '이어서 작성 ' : '') + duration(elapsed) + ' 걸림', doneAt(new Date()) + (stopped ? ' 중지' : ' 완료')].filter(Boolean).join(' · ');
    }
    if (final && final.content) {
      delete c.progress;
      c.messages.push(final);
      bubble.closest('.row')?.replaceWith(rowOf(final));
      if (elapsed >= 20000) playDoneTone();
      document.title = document.hidden ? `✅ 완료 · ${AGENCY.app_name || '조감도'}` : `${AGENCY.app_name || '조감도'} · ${AGENCY.app_subtitle || '조사·감사 도우미 · 오프라인 로컬 AI'}`;
    } else {
      if (bubble.isConnected && bubble.querySelector('.typing')) bubble.closest('.row')?.remove();
      document.title = `${AGENCY.app_name || '조감도'} · ${AGENCY.app_subtitle || '조사·감사 도우미 · 오프라인 로컬 AI'}`;
    }
    live = null; save(); controller = null; sendLabel(); renderList(); scrollDown(); updateBadges(); refreshEngineBadge();
    if (currentId === c.id) addResumeRow(c);
  }
}
const REG_ASK = /규정|규칙|법|령|지침|조항|조문|제\s*\d+\s*조|별표|별지|징계|양정|기준|절차|기한|시효|요건|위원회|권한|사유|처분|각하|기각/;
/* ---------- 조사 보조 업무 ---------- */
function taskSources(c, ctx) {
  const out = [];
  const p = project(c.projectId);
  const fileRoles = p?.fileRoles || {};
  // 예전에 저장된 대화(NFD 이름)도 같은 이름으로 대조되게 여기서 한 번 더 맞추고, 역할 등록부를 채운다.
  c.messages.forEach(m => (m.attachments || []).forEach(a => out.push({ name: String(a.name).normalize('NFC'), text: String(a.text || '').normalize('NFC'), role: a.role })));
  ctx.files.forEach(f => out.push({ name: String(f.path).normalize('NFC'), text: String(f.text || '').normalize('NFC'), role: fileRoles[f.path] }));
  return buildSourceRegistry(out);
}

// 사용자 요청에서 "보고서 작성해줘" 같은 앞부분만 떼고, 그 뒤에 붙인 조건(예: "단, 참고인 진술은 빼고")은 남긴다.
// 예전에는 '작성·분석·만들어·써'로 시작하면 요청 전체를 버려서 뒤의 제한까지 모델에 가지 않았다.
// 앞 낱말은 문서 이름만 뗀다(아무 말이나 떼면 "참고인은 빼고 작성해줘"의 조건까지 사라진다).
const ASK_DOC = '(?:사전\\s*조사\\s*)?(?:조사\\s*)?결과\\s*보고서|보고서|(?:신고인|피신고인|서면)?\\s*문답\\s*조서|결정문|이유문|신고서\\s*분석|분석';
const ASK_LEAD = new RegExp(`^\\s*(?:(?:${ASK_DOC})\\s*(?:\\(안\\))?\\s*(?:을|를)?\\s*)?(?:작성|분석|만들어|써)[가-힣]*(?:\\s*(?:주세요|줘요|줘|주십시오))?[\\s,.!~·]*`);
function extraRequest(text) {
  const rest = String(text || '').trim().replace(ASK_LEAD, '').trim();
  return rest.length >= 2 ? rest : '';
}
const extraBlock = text => { const r = extraRequest(text); return r ? '\n\n## 사용자 추가 요청\n' + r : ''; };

// 조사기록목록: 번호·기록명은 첨부 이름으로 코드가 만들고, 모델은 작성자·작성일 빈칸만 채운다.
const RECORD_FILL = `지금은 아래 표의 빈칸만 채운다. 번호와 기록명은 바꾸지 않고, 줄을 더하거나 빼지 않는다.
- 작성자(제출자): 그 자료에 적힌 작성자. 작성자와 제출자가 다르면 "작성자(제출자)". 자료에 없으면 [확인 필요].
- 작성일(제출일): 그 자료에 적힌 날짜를 YYYY. M. D. 형식으로. 없으면 [확인 필요].`;
// admitBlock·fillRecordList·postStep 은 하네스(run.mjs)와 함께 쓰려고 checks.js 로 옮겼다.
const changeNote = (title, changes) => changes.length
  ? `✎ ${title}: 자동 고침 ${changes.length}건 — 원문·첨부 이름에 맞췄어요. 확인해 주세요.\n` +
    changes.slice(0, 15).map(ch => ch.to === '' ? `· 삭제: ${ch.from} (${ch.reason})` : `· 자동 고침: ${ch.from} → ${ch.to} (${ch.reason})`).join('\n') + (changes.length > 15 ? `\n· 외 ${changes.length - 15}건` : '')
  : '';

// 조치사항 표준 문구 속 법령명·조항은 코드(지시문)에 고정된 글이라 자료에 없어도 지어낸 값이 아니다
function measurePhrases(task) {
  return (task.steps || []).filter(s => (s.slots || []).some(([k]) => k === 'measures'))
    .map(s => (s.prompt.match(/===\s*조치사항\s*===([\s\S]*?)(?:===|$)/) || [])[1] || '')
    .flatMap(t => t.split('\n').filter(l => /^\s*-\s*\S/.test(l)));
}

// 업무에 붙일 근거 규정 고르기.
// 사건 자료 전체를 검색어로 보내면 문답조서·정관처럼 긴 자료의 글자가 점수를 차지해, 징계 기준(별표 등)이 상위에서 빠질 수 있다.
// (a) 사건 검색어는 신고서·진정서 앞부분과 사용자 요청만 쓴다(신고 행위가 적힌 곳).
// (b) 징계를 판단하는 업무는 징계 기준을 고정 낱말로 한 번 더 찾아 합친다. 특정 법령 이름은 넣지 않는다(등록 규정이 바뀌어도 맞게).
// 같은 조각은 한 번만, 글자 수는 예전 한 번 검색과 같은 5,000자 안에서 넣는다.
// ==== 규정 고르기 시작 ====
// 이 표시 사이는 하네스(samples/harness/run.mjs)가 그대로 읽어 쓴다. 화면 밖 함수(api 등)를 부르지 않게 두고, 표시 줄은 바꾸지 않는다.
const REG_CASE_CHARS = 3000, REG_BUDGET = 5000, REG_DISC_BUDGET = 2500;
const REG_DISC_QUERY = '징계 기준 징계요구 기준 징계의 양정 비위 유형 징계 수위';
// 징계 수위를 판단하는 업무만. 지금은 근거 규정을 붙이는 업무(useRegs) 가운데 보고서(report)만 해당하고,
// 이유문(reason)은 규정을 붙이지 않아 걸리지 않는다. 이유문에 규정을 붙이게 되면 같은 징계 기준을 받도록 미리 넣어 둔다.
const REG_DISC_TASKS = /^(report|reason)$/;
// 너무 짧게 남기면 조문 머리만 남아 쓸모가 없으니, 남은 자리가 이보다 작으면 자르지 않고 건너뛴다.
const REG_MIN_CUT = 300;
const REG_CUT_MARK = '\n…(글자 수 한도로 뒷부분을 줄임. 전체는 규정 보관함에서 확인)';
function caseRegQuery(sources, extra) {
  const complaint = sources.filter(s => /신고서|진정서|민원|고소장|탄원서/.test(s.name));
  const base = (complaint.length ? complaint : sources.slice(0, 1)).map(s => s.text).join('\n').slice(0, REG_CASE_CHARS);
  return base + '\n' + (extra || '');
}
// hits: 사건 검색 결과, disc: 징계 기준 검색 결과(서버 /api/regs/search 의 articles 모양).
// - 중복: 긴 별표는 같은 번호·같은 머리글('제○조 … (이어서)')로 여러 조각이 오므로, 규정·조문 번호·본문 전체가 같을 때만
//   같은 조각으로 본다(앞부분만 보면 같은 별표의 다른 조각이 빠진다). 서버 응답의 part(조각 순번)는 규정을 다시 등록하면
//   번호가 바뀔 수 있어 키로 쓰지 않는다.
// - 글자 수: 징계 기준은 2,500자, 모두 합쳐 5,000자를 어떤 경우에도 넘지 않는다. 서버도 검색마다 첫 조각을 같은 규칙
//   (REG_MIN_CUT·REG_CUT_MARK)으로 잘라 cut: true 를 붙여 보내지만, 두 검색을 합친 몫은 여기서만 알 수 있어 다시 잰다.
//   각 묶음의 첫 조각이 남은 자리를 넘으면 앞부분(표 머리와 첫 줄들)만 남기고 줄였다고 적는다. 그 밖에 넘는 조각은 건너뛴다.
function mergeRegs(hits, disc) {
  const key = a => `${a.regId || a.reg}|${a.no}|${String(a.text)}`;
  const seen = new Set(), out = [];
  let used = 0;
  const cutFront = (text, room) => {
    const keep = text.slice(0, room - REG_CUT_MARK.length);
    const nl = keep.lastIndexOf('\n');  // 줄 가운데서 끊지 않게, 너무 많이 버리지 않는 선에서 줄 끝에 맞춘다
    return (nl >= keep.length / 2 ? keep.slice(0, nl) : keep) + REG_CUT_MARK;
  };
  const group = (list, cap) => {
    let first = true;
    for (const a of list) {
      const text = String(a.text || ''), k = key(a);
      if (seen.has(k)) continue;
      const room = Math.min(cap, REG_BUDGET) - used;
      if (text.length <= room) { seen.add(k); out.push(a); used += text.length; first = false; continue; }
      if (first && room >= REG_MIN_CUT) {
        const cut = cutFront(text, room);
        seen.add(k); out.push({ ...a, text: cut, cut: true }); used += cut.length; first = false;
      }
    }
  };
  group(disc, REG_DISC_BUDGET);  // 징계 기준을 먼저 자리 잡아 사건 조문에 밀리지 않게
  group(hits, REG_BUDGET);
  return out;
}
// ==== 규정 고르기 끝 ====
async function pickRegs(task, sources, userText) {
  const search = (query, k) => api('/api/regs/search', { method: 'POST', body: JSON.stringify({ query, k }) }).then(r => r.articles || []).catch(() => []);
  const [hits, disc] = await Promise.all([search(caseRegQuery(sources, extraRequest(userText)), 6), REG_DISC_TASKS.test(task.id) ? search(REG_DISC_QUERY, 3) : []]);
  return mergeRegs(hits, disc);
}

/* ---------- 결과물 검사: 처음 쓸 때와 화면에서 고친 뒤가 같은 검사를 쓴다 ---------- */
// 이 단계 글에 근거·화자·허위 인정 검사를 할지(선언적 verifyClaims 정책: 단계 → 업무 순)
function claimPolicy(task, st) {
  const pick = (k, d) => (st[k] !== undefined ? st[k] : task[k] !== undefined ? task[k] : d);
  return {
    verify: pick('verifyClaims', task.post === 'reason' || (task.id === 'report' && /^(basic|statements|facts|conclusion)$/.test(st.slot || ''))),
    requireCites: pick('requireCites', task.id === 'report'),
    recipientRole: st.recipientRole || (task.post === 'reason' ? (/피신고인용/.test(st.title || '') ? '피신고인' : /신고인용/.test(st.title || '') ? '신고인' : '') : ''),
  };
}
function claimChecks(stepTitle, txt, sources, verifyOpts, requireCites, seedOpposite = []) {
  const notes = [], issues = [], issue = (kind, raw) => issues.push({ gate: 'G4', kind, raw, step: stepTitle });
  const cc = citeCheck(txt, sources, verifyOpts);
  if (cc.unknown.length) notes.push(`⚠ ${stepTitle}: 첨부 자료에 없는 근거 이름 — ${cc.unknown.join(', ')} (지어낸 근거일 수 있어요)`);
  if (cc.quotes.length) notes.push(`⚠ ${stepTitle}: 근거로 단 자료에서 찾지 못한 따온 말 — ${cc.quotes.map(q => '"' + q.slice(0, 40) + '"').join(', ')}`);
  if (requireCites && cc.bare) notes.push(`✎ ${stepTitle}: 근거 [자료명]이 없는 문장 ${cc.bare}개`);
  (cc.roleMismatch || []).forEach(r => notes.push(`⚠ ${stepTitle}: ${r.speaker} 진술로 인용했지만 ${r.actual} 자료에 있는 말 — "${String(r.quote).slice(0, 40)}"`));
  cc.unknown.forEach(u => issue('없는 근거 이름', u));
  cc.quotes.forEach(q => issue('원문에 없는 따온 말', String(q).slice(0, 80)));
  (cc.roleMismatch || []).forEach(r => issue('진술 주체 불일치', `${r.speaker}→${r.actual}: ${String(r.quote).slice(0, 60)}`));
  // 피신고인이 하지 않은 인정을 써 넣은 문장: 가장 무거운 오류
  const admits = unsupportedAdmissions(txt, sources, verifyOpts);
  admits.forEach(a => {
    notes.push(`⚠ ${stepTitle}: 피신고인이 인정했다고 썼지만 피신고인 답에서 그런 말을 찾지 못했어요 — "${a}"`);
    issue('답에서 찾지 못한 인정', a.slice(0, 80));
  });
  const opps = (seedOpposite || []).concat(oppositeClaims(txt, sources, verifyOpts).filter(o => !(seedOpposite || []).some(x => o.claim.includes(x.claim.slice(0, 40)))))
    .filter(o => !admits.some(a => a.includes(o.claim.slice(0, 40))));
  opps.forEach(o => {
    notes.push(`⚠ ${stepTitle}: 근거로 단 문장과 했다·안 했다가 반대예요 — "${o.claim.slice(0, 80)}" / 원문: "${o.cited.slice(0, 80)}"`);
    issue('근거와 반대로 쓴 문장', o.claim.slice(0, 80));
  });
  // 따옴표 없이 옮긴 말은 메모로만 알린다(낱말을 바꿔 쓴 맞는 문장도 섞여 있다)
  const told = unsupportedSpeech(txt, sources, verifyOpts).filter(x => !admits.includes(x) && !cc.quotes.some(q => x.includes(String(q).slice(0, 20))));
  if (told.length) notes.push(`✎ ${stepTitle}: 자료에서 같은 말을 찾지 못한 진술 ${told.length}개 — 바꿔 쓴 말인지 지어낸 말인지 원문과 맞춰 봐 주세요.\n` + told.map(x => `· "${x}"`).join('\n'));
  return { notes, issues };
}
const regDoc = a => ({ name: a.reg, law: a.reg, text: `「${a.reg}」${a.date ? ` (${a.date} 시행)` : ''} ${a.text}` });
// 결과물 전체 대조: 이름·날짜·금액·조항·인용이 자료에 있는지, 인용 조문이 규정 보관함에 있는지. notes·issues 에 덧붙이고 check 를 돌려준다
async function factChecks({ task, content, sources, userTexts, regDocs, repIds, orgRules, notes, issues }) {
  const fx = fixedQA(task.id);  // 서식 고정 문구는 대조 대상이 아니다
  // 서식 고정 문구·조치사항 표준 문구·결론 고정 문구는 코드에 있는 글이라 fixedText 로 따로 넘긴다(그 안의 법령명·조항이 지어낸 값으로 잡히지 않게)
  const fixedText = (fx ? [fx.head, fx.tail, ANON_QA] : []).concat(fx && orgRules && typeof orgFixedQA === 'function' ? [orgFixedQA(fx.head), orgFixedQA(fx.tail)] : [], measurePhrases(task), task.id === 'report' ? conclusionFixedTexts() : []);
  // 피신고인 문답은 신고인 이름 등을 가렸으므로 가린 인용("신고인이 …")은 같은 방식으로 가린 원문 사본과 맞춰 본다(원문도 그대로 대조한다)
  const maskedSources = repIds && typeof maskReporterIdentity === 'function'
    ? sources.map(s => ({ ...s, text: maskReporterIdentity(s.text || '', repIds).text })).filter((s, i) => s.text !== sources[i].text) : [];
  // 인용 조문은 규정 보관함에서 찾아 온 본문으로 항·호까지 대조한다. 이름이 없거나 등록되지 않은 규정은 서버가 판단하지 않고, 자료에 있는지만 본다
  const cites = (await api('/api/regs/verify', { method: 'POST', signal: timeoutSignal(30000), body: JSON.stringify({ text: content }) }).catch(() => ({}))).citations || [];
  const check = verifyFacts(content, sources.concat(maskedSources, userTexts, regDocs), fixedText,
    { articles: cites.flatMap(ct => ct.articles || []), names: REG_NAMES });
  if (task.post === 'reason') check.order = checkOrder(content, sources.map(s => s.text));
  cites.filter(ct => ct.found === false).forEach(ct => {
    const regName = ct.reg || (Array.isArray(ct.regs) && ct.regs.length === 1 ? ct.regs[0] : '');
    const displayRaw = regName && !String(ct.raw || '').includes(regName) ? `「${regName}」 ${ct.raw}` : ct.raw;
    const extra = { ...(ct.reg ? { reg: ct.reg } : {}), ...(ct.regs ? { regs: ct.regs } : {}), ...(ct.no ? { no: ct.no } : {}) };
    const same = check.missing.find(f => f.kind === '조항' && !f.reg && (f.raw === ct.raw || f.raw.startsWith(ct.raw)));
    if (same) Object.assign(same, { kind: ct.why, raw: displayRaw }, extra);
    else if (!check.missing.some(f => f.raw === displayRaw && (f.reg || '') === (ct.reg || ''))) check.missing.push({ kind: ct.why, raw: displayRaw, ...extra });
  });
  if (SKILLS?.available && /제\s*\d+\s*조|별표\s*(?:제\s*)?\d+/.test(content)) {
    const vr = await api('/api/skills/verify-regs', { method: 'POST', signal: timeoutSignal(30000), body: JSON.stringify({ text: content }) }).catch(e => { console.warn('skills verify-regs', e); return null; });
    if (vr && !vr.error && (vr.problems || []).length) {
      const warns = vr.problems.filter(p => p.includes('[WARN]'));
      const checks = vr.problems.filter(p => !p.includes('[WARN]'));
      if (warns.length) {
        notes.push(`⚠ 조문 검증(kr-investigator-skills ${SKILLS.tag}, 규정 보관함 대조):\n` + warns.map(x => '· ' + x).join('\n'));
        issues.push(...mergeSkillRegWarns(check.missing, warns));
      }
      if (checks.length) notes.push(`✎ 조문 검증(kr-investigator-skills ${SKILLS.tag}, 규정 보관함 대조):\n` + checks.map(x => '· ' + x).join('\n'));
    } else if (vr?.error) console.warn('skills verify-regs', vr.error);
  }
  // 확인할 곳 = 찾지 못한 값(이름·날짜·금액·조항) + 근거 검사에 걸린 문장. 같은 따온 말이 두 검사에 모두 걸리면 한 번만 올린다
  const bare = t => String(t).replace(/[\s"“”'.]/g, '').slice(0, 60), quoted = check.missing.filter(f => f.kind === '인용').map(f => bare(f.raw));
  check.b = check.missing.map(f => ({ gate: 'G4', kind: f.kind, raw: f.raw })).concat(issues.filter(x => x.kind !== '원문에 없는 따온 말' || !quoted.includes(bare(x.raw))));
  return check;
}
// 이유문 후속 답변이 누구에게 보내는 글인지: 제목 → 요청 글 → 본문의 "귀하" → 앞서 쓴 제목 순으로 본다
function inferReasonRecip(head, sec, userText, messages) {
  const one = (res, rep) => (res && !rep ? '피신고인' : rep && !res ? '신고인' : '');
  const u = String(userText || '');
  const heads = messages.filter(m => m.role === 'assistant').flatMap(m => String(m.content || '').match(/^■\s*([^\n]+)/gm) || []);
  return one(/피신고인용|피신고인\s*이유/.test(head), /(?<!피)신고인용|(?<!피)신고인\s*이유/.test(head))
    || one(/피신고인용|피신고인\s*(?:이유|통지)/.test(u), /(?<!피)신고인용|(?<!피)신고인\s*(?:이유|통지)/.test(u))
    || one(/(?<!피)신고인(?:은|이|측|의)?[^\n.!?。]{0,20}귀하|귀하(?:는|가|의)?[^\n.!?。]{0,20}(?:혐의|비위|행위|징계|피신고인)/.test(sec),
      /귀하(?:는|가|의)?[^\n.!?。]{0,20}(?:신고|진정|피해|피신고인)|피신고인(?:은|이|의)?[^\n.!?。]{0,20}귀하/.test(sec))
    || one(heads.some(h => /피신고인용/.test(h)), heads.some(h => /(?<!피)신고인용/.test(h)));
}

// 대조표에서 빠진 신고 내용(missingClaims)을 화면에 알리는 말
const LOST_CLAIM = '대조표에서 빠진 신고 내용';
const claimLabel = x => { const t = String(x).replace(/\s*\[[^\]\n]*\]\s*$/, '').replace(/^신고인은\s+/, '').replace(/["“”]/g, "'"); return `"${t.length > 60 ? t.slice(0, 60) + '…' : t}"`; };
const lostClaimNote = x => `⚠ ${LOST_CLAIM}: ${claimLabel(x)} — 대조표에 없어 확인된 사실과 결론에도 빠져요.`;

/* ---------- 결과물 고치기 ---------- */
// 검사가 만드는 메모. 고친 뒤에는 이것만 새로 쓰고, 자료 처리 내역·자동 고침 같은 나머지 메모는 둔다
const CHECK_NOTE = /^(?:⚠ 대조표에서 빠진 신고 내용: |⚠ [^\n]*?(?:: 첨부 자료에 없는 근거 이름 — |: 근거로 단 자료에서 찾지 못한 따온 말 — | 진술로 인용했지만 |: 피신고인이 인정했다고 썼지만 |: 근거로 단 문장과 했다·안 했다가 반대예요 — |: 가린 뒤에도 )|✎ [^\n]*?: (?:근거 \[자료명\]이 없는 문장|자료에서 같은 말을 찾지 못한 진술) |[⚠✎] 조문 검증)/;
const KEEP_ISSUE = /^(?:입력 잘림 의심|자료 미투입|자료 추출 실패)/;  // 고쳐도 달라지지 않는 것(그때 모델이 자료를 다 못 봤다는 표시)
// texts: 칸별로 고친 글(칸이 없으면 글 하나). 화면 글·양식 글을 함께 바꾸고, 처음 쓸 때와 같은 검사를 다시 한다. 모델은 쓰지 않는다.
async function saveEdit(c, m, texts) {
  const task = taskById(m.task), before = { content: m.content, parts: m.parts };
  const steps = task.steps || [], stepOf = p => steps.find(st => st.title === p.title) || {};
  const ctx = project(c.projectId) ? await loadProjectCtx(false) : { files: [] };
  const sources = dedupSources(taskSources(c, ctx)).unique;
  texts = texts.map(t => String(t).replace(/\r/g, ''));
  let table = m.check?.table;
  (m.parts || []).forEach((p, i) => {
    if (!table || !stepOf(p).review || texts[i] === p.text) return;
    const r = recheckTable(texts[i], p.text, table, sources);
    texts[i] = r.text; table = r.rows;
  });
  const next = applyEdit(m, texts), notes = [], issues = [];
  if (!m.orig) m.orig = { content: before.content, parts: before.parts?.map(p => p.text), check: m.check, notes: m.notes };
  let check = null;
  try {
    if (!sources.length) throw new Error('첨부 자료가 없음');
    check = await recheck(c, m, task, next, sources, notes, issues);
  } catch (e) { console.warn('고친 뒤 대조', e); }
  // 글이 그대로인 줄의 표시 가운데 다시 계산할 수 없는 것(작성 때 문장 번호로만 잡은 반대 주장)은 남긴다
  const linesNow = new Set(next.content.split('\n').map(x => x.trim()));
  const kept = raw => before.content.split('\n').some(l => l.includes(raw) && linesNow.has(l.trim()));
  const old = m.check?.b || [];
  if (check) {
    const carry = old.filter(x => KEEP_ISSUE.test(x.kind) || (x.kind === '근거와 반대로 쓴 문장' && kept(x.raw) && !check.b.some(y => y.kind === x.kind && y.raw === x.raw)));
    check.b.push(...carry);
    carry.filter(x => x.kind === '근거와 반대로 쓴 문장').forEach(x => notes.push(...(m.notes || []).filter(n => CHECK_NOTE.test(n) && n.includes(x.raw))));
  } else {
    check = { ...(m.check || {}), missing: (m.check?.missing || []).filter(f => next.content.includes(f.raw)), b: old.filter(x => KEEP_ISSUE.test(x.kind) || next.content.includes(x.raw)) };
    notes.push('⚠ 원래 자료를 찾지 못해, 고친 글을 원문과 다시 맞춰 보지 못했어요. 남은 표시는 고치기 전에 찾은 것이에요.');
  }
  // 대조표에서 빠졌던 신고 내용은 고친 대조표에 여전히 없을 때만 남긴다
  const lostBefore = old.filter(x => x.kind === LOST_CLAIM);
  if (lostBefore.length) {
    const partText = (parts, f) => parts?.find(f)?.text || '';
    const still = missingClaims(partText(before.parts, p => stepOf(p).slot === 'purpose'), partText(next.parts, p => stepOf(p).review));
    check.b = check.b.filter(x => x.kind !== LOST_CLAIM).concat(lostBefore.filter(x => still.includes(x.raw)));
    still.filter(x => lostBefore.some(y => y.raw === x)).forEach(x => notes.push(lostClaimNote(x)));
  }
  if (table) check.table = table;
  // 문항 점검처럼 문장을 따온 메모는 그 문장을 고쳤으면 뺀다
  const still = line => { const q = (line.match(/^· "([^"…]{6,40})/) || [])[1]; return !q || !before.content.includes(q) || next.content.includes(q); };
  const others = (m.notes || []).filter(n => !CHECK_NOTE.test(n) && !/^⚠ 원래 자료를 찾지 못해/.test(n)).map(n => {
    const ls = String(n).split('\n'), left = ls.filter(still);
    return left.length === ls.length ? n : left.some(l => /^· /.test(l)) ? left.join('\n') : '';
  }).filter(Boolean);
  Object.assign(m, next, { check, notes: others.concat(notes), edited: true });
  if (!m.parts) delete m.parts;
  if (m.files?.length) m.filesOld = true;
  save();
}
async function recheck(c, m, task, next, sources, notes, issues) {
  const regDocs = (await Promise.all((m.regs || []).map(r => api('/api/regs/lookup', { method: 'POST', signal: timeoutSignal(30000), body: JSON.stringify({ query: `「${r.reg}」 ${r.no}` }) })
    .then(x => (x.articles || []).find(a => a.reg === r.reg && a.no === r.no)).catch(() => null)))).filter(Boolean).map(regDoc);
  const at = c.messages.indexOf(m), userText = [...c.messages.slice(0, at < 0 ? undefined : at)].reverse().find(x => x.role === 'user')?.content || '';
  const opts = { allowNames: [...new Set(REG_NAMES.concat((m.regs || []).map(r => r.reg)).filter(Boolean))] };
  const run = (title, txt, o, req) => { const r = claimChecks(title, txt, sources, o, req); notes.push(...r.notes); issues.push(...r.issues); };
  // 서식 고정 문답은 코드에 있는 글이라 근거·화자 검사에서 뺀다
  const fx = fixedQA(task.id), fixedLines = new Set(fx ? [fx.head, fx.tail].flatMap(t => toSkillQA(formatQA(t)).split('\n')).map(l => l.replace(/^\s*(?:문\s*\d*\.?|답\s*[:：]?)\s*/, '').trim()).filter(Boolean) : []);
  const own = t => (fx ? t.split('\n').filter(l => !fixedLines.has(l.replace(/^\s*(?:문\s*\d*\.?|답\s*[:：]?)\s*/, '').trim())).join('\n') : t);
  if (next.parts?.length) {
    for (const p of next.parts) {
      const st = (task.steps || []).find(x => x.title === p.title) || { title: p.title };
      const pol = claimPolicy(task, st);
      if (pol.verify) run(p.title, own(p.text), pol.recipientRole ? { ...opts, recipientRole: pol.recipientRole } : opts, pol.requireCites);
    }
  } else if (task.post === 'reason') {
    for (const sec of next.content.split(/\n(?=■ )/).filter(x => x.trim())) {
      const head = (sec.match(/^■\s*([^\n]+)/) || [])[1] || '후속 답변', recip = inferReasonRecip(head, sec, userText, c.messages);
      run(head, sec, recip ? { ...opts, recipientRole: recip } : opts, false);
    }
  } else run('후속 답변', own(next.content), opts, false);
  let repIds = null, orgRules = '';
  if (task.id === 'qa_respondent') {
    repIds = reporterIdentifiers(sources);
    if (respondentProfile(sources, userText)?.type === 'organization') orgRules = 'org';
    // 피신고인에게 보일 문답만 본다. 조사관용 설계 메모에는 신고인 이름이 있어도 된다
    const shown = (next.parts || []).filter(p => (task.steps || []).length < 2 || task.steps.find(x => x.title === p.title)?.qa).map(p => p.text).join('\n') || next.content;
    reporterLeaks(shown, repIds).forEach(l => {
      notes.push(`⚠ ${task.label.replace(/^\S+\s/, '')}: 가린 뒤에도 ${l.kind}이(가) 남아 있어요 — "${l.value}"`);
      issues.push({ gate: 'G4', kind: '신고인 신원 노출', raw: `${l.kind}: ${l.value}`.slice(0, 80), step: '' });
    });
  }
  return factChecks({ task, content: next.content, sources, userTexts: c.messages.filter(x => x.role === 'user').map(x => x.content), regDocs, repIds, orgRules, notes, issues });
}

const eddlg = $('editDlg');
let fixing = null;  // { c, m, row, texts, line: { part, line } | null, fields, first }
const editTexts = m => (m.parts?.length ? m.parts.map(p => String(p.text || '')) : [String(m.content || '')]);
function growArea(a) { a.style.height = 'auto'; if (a.scrollHeight) a.style.height = Math.min(a.scrollHeight + 4, 420) + 'px'; }
function editField(label, value, rows) {
  const l = document.createElement('label');
  l.className = 'field';
  const s = document.createElement('span'); s.textContent = label;
  const a = document.createElement('textarea');
  a.rows = rows; a.value = value; a.oninput = () => growArea(a);
  l.append(s, a);
  $('edFields').appendChild(l);
  return a;
}
// spot: { raw, nth, tip } 밑줄 친 곳을 눌렀을 때. 없으면 글 전체를 고친다
async function openEdit(m, row, spot = null) {
  const c = current(), texts = editTexts(m), line = spot && locateRaw(texts, spot.raw, spot.nth);
  fixing = { c, m, row, texts, line, fields: [] };
  $('edFields').innerHTML = ''; $('edSources').innerHTML = '';
  $('edWhy').hidden = !line; $('edAll').hidden = !line; $('edSources').hidden = !line;
  $('edReset').hidden = !m.orig || Boolean(line);
  $('edSave').disabled = false; $('edSave').textContent = '고친 내용 저장';
  if (line) {
    $('edTitle').textContent = '이 부분 고치기';
    $('edWhy').textContent = spot.tip || '';
    const cur = texts[line.part].split('\n')[line.line];
    if (isRow(cur) && cellsOf(cur).length > 1) {  // 표 한 줄은 칸마다 따로 고친다
      const lines = texts[line.part].split('\n');
      let h = line.line; while (h > 0 && /^\s*\|/.test(lines[h - 1])) h--;
      const heads = cellsOf(lines[h]);
      fixing.cells = cellsOf(cur).map(x => x.replace(/\s*⚠.*$/, ''));
      fixing.fields = fixing.cells.map((x, i) => editField(heads[i] || `${i + 1}번째 칸`, x, 1));
    } else fixing.fields = [editField('고칠 글', cur, 3)];
    if (!eddlg.open) eddlg.showModal();
    const ctx = project(c.projectId) ? await loadProjectCtx(false) : { files: [] };
    if (fixing?.m !== m) return;
    const plain = cur.replace(/\[[^\]\n]*\]/g, ' ').replace(/⚠.*$/, ''), names = [...cur.matchAll(/\[([^\]\n]+)\]/g)].map(x => x[1]);
    const { hits } = findPassages([[plain, 1], [spot.raw, 1.5]], taskSources(c, ctx), { maxChars: 2400, k: 12, prefer: names });
    $('edSources').innerHTML = `<h3>${hits.length ? '원문에서 가장 가까운 대목' : '원문에서 가까운 대목을 찾지 못했어요'}</h3>` +
      hits.slice(0, 4).map(x => `<div class="ed-src"><b>${esc(x.name)}${x.role ? ` · ${esc(x.role)}` : ''}</b><p>${esc(x.text)}</p></div>`).join('');
  } else {
    $('edTitle').textContent = '결과물 고치기';
    fixing.fields = texts.map((t, i) => editField(m.parts?.[i]?.title || '내용', t, texts.length > 1 ? 8 : 16));
    if (!eddlg.open) eddlg.showModal();
  }
  fixing.first = fixing.fields.map(a => a.value);
  fixing.fields.forEach(growArea);
  fixing.fields[0]?.focus();
}
const editChanged = () => Boolean(fixing) && fixing.fields.some((a, i) => a.value !== fixing.first?.[i]);
const closeEdit = () => { if (editChanged() && !confirm('고친 내용을 저장하지 않고 닫을까요?')) return; fixing = null; eddlg.close(); };
$('edCancel').onclick = closeEdit;
eddlg.addEventListener('cancel', e => { e.preventDefault(); closeEdit(); });
$('edAll').onclick = () => { if (editChanged() && !confirm('여기서 고친 내용은 버리고 글 전체를 열까요?')) return; openEdit(fixing.m, fixing.row); };
$('edReset').onclick = () => {
  const { m, row } = fixing;
  if (!confirm('고친 내용을 모두 버리고 AI가 처음 쓴 글로 되돌릴까요?')) return;
  const o = m.orig;
  m.parts?.forEach((p, i) => { p.text = o.parts?.[i] ?? p.text; });
  Object.assign(m, { content: o.content, check: o.check, notes: o.notes });
  delete m.orig; delete m.edited;
  if (m.files?.length) m.filesOld = true;
  save(); fixing = null; eddlg.close(); redrawRow(m, row);
};
function redrawRow(m, row) { if (row?.isConnected) row.replaceWith(rowOf(m)); }
$('editForm').onsubmit = async e => {
  e.preventDefault();
  if (!fixing) return;
  const { c, m, row, line, fields, cells } = fixing;
  if (!editChanged()) { fixing = null; eddlg.close(); return; }
  const texts = [...fixing.texts];
  if (line) {
    const lines = texts[line.part].split('\n');
    lines[line.line] = cells ? '| ' + fields.map(a => a.value.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '/').trim()).join(' | ') + ' |' : fields[0].value;
    texts[line.part] = lines.join('\n');
  } else fields.forEach((a, i) => { texts[i] = a.value; });
  if (!texts.some(t => t.trim())) { alert('글을 모두 지울 수는 없어요.'); return; }
  $('edSave').disabled = true; $('edSave').textContent = '원문과 다시 맞추는 중…';
  try {
    await saveEdit(c, m, texts);
    fixing = null; eddlg.close(); redrawRow(m, row);
  } catch (err) { alert('고친 내용을 저장하지 못했어요: ' + err.message); }
  finally { $('edSave').disabled = false; $('edSave').textContent = '고친 내용 저장'; }
};

// 업무 모드: 처음(또는 새 자료 첨부 시)엔 단계별로 나눠 작성, 이후엔 이어서 대화
async function runTask(c, task, bubble, userText, ctx) {
  const p = project(c.projectId);
  const rawSources = taskSources(c, ctx);
  const deduped = typeof dedupSources === 'function' ? dedupSources(rawSources) : { unique: rawSources, duplicates: [] };
  const sources = deduped.unique;
  const duplicates = deduped.duplicates;
  let system = task.system;
  if (p?.instructions) system += '\n\n## 프로젝트 지시사항\n' + p.instructions;
  system += '\n\n' + SOURCE_FENCE_SYSTEM;  // 자료 속 지시문은 따르지 않는다(자료 블록 격리와 짝)
  // 등록된 근거 규정에서 이 사건과 관련된 조문을 골라 지시문에 붙인다
  let regsUsed = [];
  const bIssues = [];  // 원문 대조(B) 불일치: 근거 이름·따온 말·진술 주체. 본문 표시와 [고치기]에 쓴다
  if (task.useRegs) {
    regsUsed = await pickRegs(task, sources, userText);
    if (regsUsed.length) system += '\n\n## 근거 규정 (등록된 최신 규정에서 자동으로 고른 조문)\n규정·조항은 아래 조문과 사건 자료에 있는 것만 근거로 쓴다. 인용할 때는 「규정명」 제○조 제○항 제○호 형식으로 쓴다. 아래에 없는 조항은 [적용 조항 확인 필요]로 쓴다.\n\n' +
      regsUsed.map(a => `[「${a.reg}」${a.date ? ` (${a.date} 시행)` : ''}] ${a.text}`).join('\n\n');
  }
  // 근거 표시에 등록 규정 이름([○○규정])을 단 것은 첨부 자료 이름이 아니어도 지어낸 근거로 보지 않는다
  // (법령 이름 꼴 '~법·~시행령'은 검사 함수가 원래 허용한다). 보관함 전체 이름 + 이번에 붙인 조문의 규정 이름
  const citeOpts = { allowNames: [...new Set(REG_NAMES.concat(regsUsed.map(a => a.reg)).filter(Boolean))] };
  // 피신고인 문답조서: 피신고인이 단체인지(질문 주어), 신고인 식별정보(문답조서에 나오면 가리고, 남으면 확인할 곳으로 표시). 2026-12-21 실사용 결함
  const respProfile = task.id === 'qa_respondent' && typeof respondentProfile === 'function' ? respondentProfile(sources, userText) : null;
  const repIds = task.id === 'qa_respondent' && typeof reporterIdentifiers === 'function' ? reporterIdentifiers(sources) : null;
  const orgRules = respProfile?.type === 'organization' && typeof ORG_RESPONDENT_RULES === 'string'
    ? ORG_RESPONDENT_RULES.replace('{단체}', respProfile.name || '신고서의 피신고인 단체') : '';
  // 문답 마무리 정리: 질문 어미·전제 표현·소주제 중복을 고치고, 피신고인 문답이면 신고인 신원을 가린 뒤 남은 것을 확인할 곳에 올린다
  const finishQAText = (qaText, stepTitle, notesTarget) => {
    if (typeof finishQA !== 'function') return qaText;
    const fin = finishQA(qaText, { ids: repIds });
    if (fin.masked) notesTarget.push(`🔒 ${stepTitle}: 신고인 이름·소속·연락처 ${fin.masked}곳을 "신고인"·"(… 생략)"으로 가렸어요.`);
    fin.leaks.forEach(l => {
      notesTarget.push(`⚠ ${stepTitle}: 가린 뒤에도 ${l.kind}이(가) 남아 있어요 — "${l.value}"`);
      bIssues.push({ gate: 'G4', kind: '신고인 신원 노출', raw: `${l.kind}: ${l.value}`.slice(0, 80), step: stepTitle });
    });
    return fin.text;
  };
  const last = c.messages[c.messages.length - 1];
  const fresh = !last?.followupOnly && (!c.messages.some(m => m.role === 'assistant') || last.attachments?.length || last.rerunTask);
  let content, meta = '';
  let notes = [];
  let stepParts = [], tableReview = null;
  if (fresh) {
    const steps = task.steps || [{ title: task.label, prompt: '위 자료로 이번 업무의 결과물을 작성한다.' }];
    const parts = [];
    // 끝난 단계는 대화에 바로 저장해 둔다(화면을 닫거나 새로고침해도 [이어서 작성]으로 계속)
    const prog = c.progress || (c.progress = { task: task.id, steps: [], pieces: [] });
    if (task.id === 'precheck' && !prog.precheckGuide) {
      const lastUser = [...c.messages].reverse().find(x => x.role === 'user');
      if (lastUser?.precheckGuide) prog.precheckGuide = lastUser.precheckGuide;
    }
    delete prog.redo;  // 다시 시도하면 지난번 멈춤 표시는 지운다(또 멈추면 다시 붙는다)
    tableReview = prog.table || null;
    bubble.innerHTML = '';
    // 근거 규정이 필요한 업무인데 보관함이 비어 있으면 미리 알린다(진행은 막지 않는다)
    if (task.useRegs && REGS_COUNT === 0) {
      const msg = '📚 규정 보관함이 비어 있어 근거 규정을 붙이지 못합니다. 상위 규정을 등록하면 정확해집니다.';
      notes.push(msg);
      bubble.insertAdjacentHTML('beforeend', `<div class="verify">${esc(msg)}</div>`);
    }
    // 자료가 기억 한도를 넘으면 규정 조문 발췌 → 무-LLM 문장 발췌 → 필요 시 핵심 사실 카드 순으로 줄인다(원문 대조는 원본으로 한다).
    const admit = task.id === 'report' ? admitBlock(admissionsOf(sources), mitigationsOf(sources)) : '';
    const thirdPartyPre = /^(report|qa_reporter|qa_respondent)$/.test(task.id) ? thirdPartyBlock(sources) : '';
    const regHeader = sourceRegistryBlock(sources);
    const baseRegQuery = caseRegQuery(sources, extraRequest(userText)) + ' ' + REG_DISC_QUERY;
    const extractQuery = typeof buildExtractQuery === 'function' ? buildExtractQuery(sources, extraRequest(userText), baseRegQuery) : baseRegQuery;
    // 기록 질의: 자료를 줄여야 하면 첫 질문에서도 원문 전체에서 질문과 가까운 대목을 찾아 함께 넣는다(발췌에서 답 문장이 빠지는 일을 막는다)
    const near = task.id === 'record_qa' && String(userText || '').trim() && sources.reduce((n, x) => n + x.text.length, 0) > rawCapacity(task)
      ? findPassages([[userText, 1]], sources, { maxChars: PASS_MIN }).docs : [];
    const nearBlock = near.length ? '\n\n## 이번 질문과 가까운 원문 대목\n' + fenceSources(near.map(d => `[자료: ${d.name}]\n${d.text}`).join('\n\n'), { rule: false }) : '';
    const fit = await fitMaterial(c, steps, system + admit + thirdPartyPre + regHeader + nearBlock, sources, bubble, extractQuery, task.id);
    const thirdParty = /^(report|qa_reporter|qa_respondent)$/.test(task.id) ? thirdPartyBlock(fit.docs) : '';
    const procReport = typeof buildSourceProcessReport === 'function' ? buildSourceProcessReport(sources, fit, task.id, duplicates) : null;
    if (procReport?.text) notes.push(procReport.text);
    if (task.id !== 'qa_respondent' && fit.regTrimmed?.length) notes.push(`📚 규정 자료 ${fit.regTrimmed.join(', ')}은(는) 요약(condense)하지 않고 관련 조문 원문만 그대로 발췌해 넣었어요.`);
    if (fit.condensed.length) notes.push(`📎 자료가 길어서 ${fit.condensed.join(', ')}은(는) 사건 관련 사실과 원문 인용만 뽑아 줄여서 넣었어요. 결과의 원문 대조는 원본으로 했어요.` +
      (fit.dropped ? ` 원문에서 찾지 못한 인용 ${fit.dropped}줄은 버렸어요.` : '') +
      (fit.failed ? ` ${fit.failed}부분은 뽑기에 실패해 원문 앞부분을 그대로 넣었어요("추출 실패" 표시).` : ''));
    if (fit.failed) bIssues.push({ gate: 'G4', kind: '자료 추출 실패', raw: `${fit.condensed.join(', ')} 중 ${fit.failed}부분 추출 실패`, step: '자료 준비' });
    // 후속 대화에서 원문 전체 대신 재사용할 수 있도록 줄인 자료와 처리 내역을 대화에 보존한다.
    c.lastTaskDocs = fit.docs.map(d => ({ name: d.name, role: d.role, text: d.text, card: !!d.card, exTrimmed: !!d.exTrimmed }));
    c.lastSourceReport = procReport?.text || '';
    const extra = (task.id === 'record_qa'
      ? nearBlock + (String(userText || '').trim() ? '\n\n## 사용자 질문\n' + String(userText).trim() : '')
      : extraBlock(userText)) + orgRules;
    if (orgRules) notes.push(`✎ 피신고인을 단체(${respProfile.name || '이름 미확인'})로 보고 질문 주어를 단체·사무국 관점으로 맞췄어요(근거: ${respProfile.why}). 개인이면 요청 글에 "피신고인은 개인"이라고 적어 다시 작성해 주세요.`);
    // fit.docs 확정 뒤 문장 인덱스를 만들어 줄인 자료·발췌 자료와 ID가 정확히 일치하게 하고, 원문 검증에도 연결한다.
    const indexing = /^(report|qa_reporter|qa_respondent|reason)$/.test(task.id);
    // G2 문장 색인 게이트: 원문에 이미 [S…] 표식이 있으면 근거 번호가 섞이므로 색인 전에 멈춘다
    if (indexing) { const hits = sourceMarkerHits(sources); if (hits.length) throw localError(indexGateMessage(hits)); }
    const sentIdx = indexing ? buildSentenceIndex(fit.docs) : null;
    if (sentIdx) citeOpts.sentenceIndex = sentIdx;
    // Frozen Prefix KV 캐시 정렬: 전 단계에서 user 메시지 앞부분을 바이트 단위로 100% 동일하게 고정해
    // 단일 슬롯 KV 프리픽스 캐시가 2단계 이후에도 깨지지 않게 한다(변하는 내용은 모두 뒤쪽 Suffix 에만 붙인다).
    const frozenPrefix = typeof buildFrozenPrefix === 'function'
      ? buildFrozenPrefix(task, fit.docs, sentIdx)
      : (regHeader + (fit.docs.map(d => sentIdx ? formatIndexedDoc(d, sentIdx) : `[자료: ${d.name}${d.card ? ' (줄인 자료)' : ''}]\n${d.text}`).join('\n\n') || '(첨부 자료 없음 — 사용자 메시지를 자료로 사용)') + thirdParty + admit);
    const frozenHead = '## 사건 자료\n' + fenceSources(frozenPrefix);  // 인용 블록 격리: 자료 속 지시문을 지시로 읽지 않게
    let tpBar = null;
    if (steps.length > 1) {
      tpBar = document.createElement('div');
      tpBar.className = 'task-progress';
      tpBar.innerHTML = '<div class="tp-top"><span class="tp-label"></span><span class="tp-pct">0%</span></div><div class="tp-bar"><i></i></div>';
      bubble.appendChild(tpBar);
    }
    const setStepProgress = (idx, title) => {
      if (!tpBar) return;
      const pct = Math.round((idx / steps.length) * 100);
      tpBar.querySelector('.tp-label').textContent = `단계 ${Math.min(idx + 1, steps.length)}/${steps.length} · ${title}`;
      tpBar.querySelector('.tp-pct').textContent = `${pct}%`;
      tpBar.querySelector('.tp-bar i').style.width = `${pct}%`;
      document.title = `⏳ (${Math.min(idx + 1, steps.length)}/${steps.length}) ${title} · 로컬 AI`;
    };
    for (const [i, st] of steps.entries()) {
      setStepProgress(i, st.title);
      if (steps.length > 1) {
        const head = document.createElement('div');
        head.className = 'step-title';
        head.textContent = `${st.title} (${i + 1}/${steps.length})`;
        bubble.appendChild(head);
      }
      const done = prog.steps[i];
      if (done) {
        const b = document.createElement('div');
        b.innerHTML = md(done.sp.text);
        bubble.appendChild(b);
        parts.push(done.part); stepParts.push(done.sp); meta = done.meta || meta;
        if (done.notes?.length) notes.push(...done.notes);
        bIssues.push(...(done.issues || []));  // 멈췄다 이어 쓸 때(쟁점 확인 카드 등) 앞 단계에서 잡은 것이 확인할 곳에서 빠지지 않게
        continue;
      }
      const body = document.createElement('div');
      body.innerHTML = typingHtml(steps.length > 1 ? `${st.title} 작성 중` : '작성 중');
      bubble.appendChild(body);
      // 조사기록목록(보고서): sources 객체 전체를 넘겨 신고서 속 하위 첨부(첨부1~3)와 확실한 작성자·작성일을 자동 보존한다.
      const recordTable = task.id === 'report' && st.slot === 'records' ? buildRecordList(sources) : '';
      const tplHint = (CUSTOM_TEMPLATES[task.id]?.prompt_hint || '').trim();
      const ask = recordTable ? RECORD_FILL + '\n\n' + buildRecordList(sources, { blank: true })
        : st.prompt + (st.patterns ? patternHint(sources.map(x => x.text).join('\n') + '\n' + userText, st.patterns) : '') +  // 사건 유형별 실제 확인 사항(참고)
          (tplHint ? '\n\n[기관 양식 목차 준수] ' + tplHint : '') +
          extra;
      const tableIdx = steps.findIndex(x => x.review);
      const tableText = tableIdx >= 0 && tableIdx < parts.length ? parts[tableIdx] : '';
      const isMeasuresStep = st.slot === 'measures' || (st.slots || []).some(([k]) => k === 'measures');
      const issuePlan = task.id === 'report' && tableText && (st.slot === 'facts' || st.slot === 'conclusion' || isMeasuresStep) ? issuePlanBlock(tableText, prog.issueGuidance || null) : '';
      const measureGuide = task.id === 'report' && isMeasuresStep ? buildMeasureGuidanceBlock(prog.issueGuidance || null) : '';
      const pcSlot = (st.slots || []).some(([k]) => k === 'judgment') ? 'judgment' : (st.slots || []).some(([k]) => k === 'result') ? 'result' : '';
      const pcGuideBlock = task.id === 'precheck' && pcSlot && prog.precheckGuide ? buildPrecheckGuideBlock(prog.precheckGuide, pcSlot) : '';
      const focus = typeof stepFocusBlock === 'function' ? stepFocusBlock(task, st, fit.docs) : '';
      const room = (CTX - outReserve(st)) * CHARS_PER_TOKEN - system.length - frozenHead.length - issuePlan.length - measureGuide.length - pcGuideBlock.length - focus.length - ask.length - 200;
      // prevSlots 가 지정된 단계(조치사항·조사기록목록 등)는 꼭 필요한 앞 단계만 넣어 CPU 입력 처리 시간을 줄인다
      const prevParts = st.prevSlots
        ? parts.filter((_, idx) => {
            const s = steps[idx];
            return st.prevSlots.includes(s.slot) || (s.slots || []).some(([k]) => st.prevSlots.includes(k));
          })
        : parts;
      const prev = prevWithin(prevParts, room);
      const user = frozenHead + prev + issuePlan + measureGuide + pcGuideBlock + focus + '\n\n## 지금 할 일\n' + ask;
      if (!st.perIssue) fitsOrThrow(system, user, st);
      let out, text;
      const stepNotes = [], issuesFrom = bIssues.length;
      let lostClaims = [];  // 대조표에서 끝내 빠진 신고 내용
      if (st.perIssue) {
        // 앞 단계 메모를 "#### 쟁점" 단위로 잘라 쟁점별로 처리한다(문답조서는 일괄 1회 호출, 보고서 결론은 쟁점별 구조화 호출)
        // 쟁점을 나눌 앞 단계: 기본은 바로 앞(설계 메모), 보고서 결론은 대조표(issuesOf)
        const partOf = key => steps.findIndex(x => key === 'table' ? x.review : x.slot === key);
        const srcPart = (st.issuesOf ? parts[partOf(st.issuesOf)] : parts[parts.length - 1]) || '';
        let issues = splitIssues(srcPart, st.merge, { tableOnly: st.issuesOf === 'table' });
        const dropped = issues.dropped || [];
        if (st.issuesOf === 'table' && (!issues.length || dropped.length)) {
          // 대조표에서 쟁점을 못 찾았거나, 제목만 있고 표가 빈 쟁점이 하나라도 있으면 멈춘다.
          // 전체를 한 쟁점으로 쓰면 쟁점이 섞이고, 빈 쟁점을 건너뛰면 그 신고취지의 결론이 말없이 빠진다 → 대조표부터 다시 쓰게 한다
          const from = partOf('table');
          if (from >= 0) prog.redo = { from, title: steps[from].title, dropped };
          save();
          const lost = dropped.length ? `표가 비어 빠진 쟁점: ${dropped.map(d => d.title.replace(/^#+\s*/, '')).join(', ')}. ` : '대조표에서 쟁점을 찾지 못했어요. ';
          throw localError(lost + '"#### 신고취지 1: …" 제목 아래 표가 있어야 쟁점별로 결론을 쓸 수 있어요.' + (from >= 0 ? ' 아래 [대조표부터 다시 작성]을 눌러 주세요.' : ''));
        }
        // 제목을 하나도 못 찾으면 멈추지 않고 메모 전체를 한 덩어리로 쓴다(문답조서 설계 메모)
        if (!issues.length && srcPart.trim()) issues = ['#### 전체 쟁점\n' + srcPart.trim()];
        const factsPart = st.withFacts ? parts[partOf(st.withFacts)] || '' : '';
        const pieces = prog.pieces || (prog.pieces = []);
        body.innerHTML = '';
        let batchDone = false;
        // 문답조서 2단계: 모든 쟁점의 "물을 것"을 단 1회 호출(itemsQABatch)로 일괄 변환해 12B CPU 호출 횟수를 4~5회 → 1회로 줄인다.
        if (st.items && !pieces.length && typeof itemsQABatch === 'function') {
          const sub = document.createElement('div');
          sub.innerHTML = typingHtml(`${st.title}: 전체 ${issues.length}개 쟁점 문항 일괄 작성 중`);
          body.appendChild(sub);
          const batchHead = frozenHead + focus + '\n\n## 지금 할 일\n';
          const batchText = await itemsQABatch(st, issues, async askBatch => {
            const u = batchHead + askBatch + extra;
            fitsOrThrow(system, u, st);
            out = await streamOnce([{ role: 'system', content: system }, { role: 'user', content: u }], [], sub, { options: { temperature: 0.2 }, maxTokens: 1800 });
            const w = truncWarn(out, `${st.title} (일괄)`); if (w) { stepNotes.push(w); bIssues.push({ gate: 'G4', kind: '입력 잘림 의심', raw: w.replace(/^⚠\s*/, '').slice(0, 100), step: st.title }); }
            return out.content;
          }, sources, sentIdx);
          if (batchText !== null) {
            out = out || { meta: '' };
            sub.innerHTML = md(batchText);
            pieces.push(batchText);
            save();
            batchDone = true;
          } else {
            sub.remove();
          }
        }
        if (!batchDone) {
          const seenQuestions = [];
          for (const [k, issue] of issues.entries()) {
            const sub = document.createElement('div');
            if (k < pieces.length) { sub.innerHTML = md(pieces[k]); body.appendChild(sub); out = out || { meta: '' }; continue; }
            sub.innerHTML = typingHtml(`쟁점 ${k + 1}/${issues.length} 작성 중`);
            body.appendChild(sub);
            const issueFocus = typeof stepFocusBlock === 'function' ? stepFocusBlock(task, st, fit.docs, { issue }) : '';
            const head = frozenHead + (factsPart ? '\n\n## 3. 확인된 사실 (앞 단계에서 쓴 것)\n' + factsPart : '') + issuePlan +
              '\n\n## 이번 쟁점 메모\n' + issue.trim() + issueFocus + '\n\n## 지금 할 일\n';
            // 메모의 "물을 것" 항목마다 질문 하나(자유 진술·자료 제시 질문은 프로그램이 넣는다). 메모가 틀을 안 지켰으면 기존 방식
            const block = await itemsQA(st, issue, k, async ask => {
              fitsOrThrow(system, head + ask + extra, st);
              out = await streamOnce([{ role: 'system', content: system }, { role: 'user', content: head + ask + extra }], [], sub, { options: { temperature: 0.3 }, maxTokens: 900 });  // 질문 몇 줄이면 충분(반복에 빠져도 오래 걸리지 않게)
              const w = truncWarn(out, `${st.title} 쟁점 ${k + 1}`); if (w) { stepNotes.push(w); bIssues.push({ gate: 'G4', kind: '입력 잘림 의심', raw: w.replace(/^⚠\s*/, '').slice(0, 100), step: st.title }); }
              return out.content;
            }, sources, sentIdx, seenQuestions);
            if (block !== null) {
              out = out || { meta: '' };
              sub.innerHTML = md(block);
              pieces.push(block);
            } else {
              const iid = extractIssueId(issue);
              const gItems = prog.issueGuidance?.items || [];
              const guideItem = (iid ? gItems.find(x => x.id === iid) : null) || gItems[k] || null;
              const useStruct = task.id === 'report' && st.slot === 'conclusion' && classifyIssue(issue).kind === 'review';
              const askText = useStruct ? conclusionStructuredPrompt(issue, k, guideItem) : (st.issuePrompt ? st.issuePrompt(issue, k, guideItem) : st.prompt.replaceAll('{번호}', k + 1));
              const u = head + askText + extra;
              fitsOrThrow(system, u, st);
              if (useStruct) sub.innerHTML = typingHtml(`쟁점 ${k + 1}/${issues.length} 요건별 구조화 판단 중`);
              // 구조화 출력은 0.1(닫힌 enum 안정), 일반 보고서 결론은 0.3
              const callOpts = useStruct
                ? { maxTokens: 3500, format: conclusionJsonSchema(), options: { temperature: 0.1 } }
                : { maxTokens: 3500, ...(task.id === 'report' ? { options: { temperature: 0.3 } } : {}) };
              out = await streamOnce([{ role: 'system', content: system }, { role: 'user', content: u }], [], sub, callOpts);
              const w = truncWarn(out, `${st.title} 쟁점 ${k + 1}`); if (w) { stepNotes.push(w); bIssues.push({ gate: 'G4', kind: '입력 잘림 의심', raw: w.replace(/^⚠\s*/, '').slice(0, 100), step: st.title }); }
              let piece = out.content.trim();
              if (task.id === 'report' && st.slot === 'conclusion') {
                const parsed = useStruct ? parseStructuredConclusion(piece) : null;
                piece = parsed ? renderStructuredConclusion(issue, k, parsed, guideItem) : formatConclusionIssue(issue, k, piece, guideItem);
                sub.innerHTML = md(piece);
              }
              pieces.push(piece);
            }
            save();
          }
        }
        if (!out) throw localError('질문 설계 메모가 비어 있어요. 새 대화에서 다시 시도해 주세요.');
        text = pieces.filter(Boolean).join('\n\n');
      } else {
        if (recordTable && !/\[확인\s*필요\]/.test(recordTable)) {
          // 빈칸([확인 필요])이 하나도 없으면 모델 호출 없이 코드가 만든 조사기록목록을 바로 확정한다
          out = { content: recordTable, meta: '코드 자동 완성 (빈칸 없음)' };
          text = recordTable;
          body.innerHTML = md(text);
        } else {
          if (st.think) body.innerHTML = typingHtml(`${st.title}: 자료를 맞대어 보며 생각하는 중(2~3분)`);
          // 보고서 단계는 0.3, 기록목록 빈칸 채우기는 뽑기라 0.1. 그 밖의 업무는 예전대로 모델 기본값(문답조서 설계 메모 등은 따로 맞춰 보지 않았다)
          const temp = recordTable ? 0.1 : task.id === 'report' ? 0.3 : null;
          const recordRowCount = recordTable ? recordTable.split('\n').filter(l => /^\s*\|\s*\d+\s*\|/.test(l)).length : 0;
          const maxTokens = recordTable ? Math.min(1800, Math.max(600, recordRowCount * 120)) : (st.think ? 9000 : 6000);
          const callStep = () => streamOnce([{ role: 'system', content: system }, { role: 'user', content: user }], [], body, { think: st.think, later: st.later, maxTokens, ...(recordRowCount ? { maxRecordRows: recordRowCount } : {}), ...(temp !== null ? { options: { temperature: temp } } : {}) });
          out = await callStep();
          // G3 형식 게이트: 인사말·이모지는 코드가 지우고, 비었거나 너무 짧으면 한 번 다시 쓴 뒤에도 그러면 확인 대기열에 올린다
          let fg = formatGate(out.content);
          if (recordTable) fg.problem = null;  // 기록목록 빈칸 채우기는 뽑을 것이 적으면 짧은 게 정상이다
          if (fg.problem) {
            stepNotes.push(`✎ ${st.title}: ${formatProblemLabel(fg.problem)} — 한 번 다시 작성했어요.`);
            out = await callStep();
            fg = formatGate(out.content);
            if (recordTable) fg.problem = null;
          }
          if (fg.removed.length) stepNotes.push(`✎ ${st.title}: 인사말·이모지 ${fg.removed.length}곳을 지웠어요(내용은 그대로).`);
          if (fg.problem) bIssues.push({ gate: 'G3', kind: '형식', raw: `${formatProblemLabel(fg.problem)}(다시 작성 1회 후)`, step: st.title });
          const w = truncWarn(out, st.title); if (w) { stepNotes.push(w); bIssues.push({ gate: 'G4', kind: '입력 잘림 의심', raw: w.replace(/^⚠\s*/, '').slice(0, 100), step: st.title }); }
          text = fg.text;
          if (recordTable) {
            const rf = fillRecordList(recordTable, text);
            text = rf.text;
            const n = changeNote(st.title, rf.changes); if (n) stepNotes.push(n);
          }
        }
        if (steps.length > 1 && !st.qa && task.post === 'qa') {
          text = text.replace(/^\s*```[^\n]*$/gm, '').trim();  // 설계 메모가 코드블록에 싸여 오는 경우
          // 문답조서 1단계(설계 메모)의 [S001] 문장 ID를 각주 꼬리표 없이 원문과 출처 파일명으로 복원해 2단계에 정확히 넘긴다.
          if (sentIdx) text = resolveSentenceIds(text, sentIdx, { citeBrackets: false }).text;
        }
      }
      if (st.review) {
        if (sentIdx) {
          const rs = resolveSentenceIds(text, sentIdx, { tableMode: true });
          text = rs.text;
          const rn = changeNote(st.title, rs.changes); if (rn) stepNotes.push(rn);
        }
        // 신고취지 하나가 표에서 통째로 빠졌으면 빠진 것만 한 번 더 쓰게 한다. 그래도 없으면 쟁점 확인 카드와 확인할 곳에 알린다.
        // 제목만 있고 표가 빈 쟁점이 있으면 결론 단계가 멈춰 대조표부터 다시 쓰게 하므로 여기서는 더 쓰지 않는다
        const purpose = stepParts.find(x => x.slot === 'purpose')?.text || '';
        const lostFirst = missingClaims(purpose, text);
        if (lostFirst.length && !splitIssues(text, null, { tableOnly: true }).dropped.length) {
          const askMore = user + '\n\n## 이번에 쓸 것\n앞서 쓴 대조표에 아래 신고 내용이 빠졌다. 아래 내용의 표만 "#### 신고취지 번호: (쟁점명)" 제목부터 위와 같은 형식으로 쓴다. 아래에 없는 쟁점은 쓰지 않는다.\n' + lostFirst.map(x => '- ' + x).join('\n');
          if (tokens(system.length + askMore.length) + outReserve(st) <= CTX) {
            const more = document.createElement('div');
            body.innerHTML = md(text); body.appendChild(more);
            try {
              let extraText = (await streamOnce([{ role: 'system', content: system }, { role: 'user', content: askMore }], [], more, { later: st.later, maxTokens: 6000, options: { temperature: 0.3 } })).content;
              if (sentIdx) extraText = resolveSentenceIds(extraText, sentIdx, { tableMode: true }).text;
              text = addClaimTables(purpose, text, extraText);
            } catch (e) {
              if (e?.name === 'AbortError' || controller?.signal?.aborted) throw e;
              console.warn('빠진 신고 내용 더 쓰기', e);  // 이미 쓴 대조표는 두고, 빠진 내용은 아래에서 알린다
            }
          }
        }
        const lost = missingClaims(purpose, text);
        const added = lostFirst.filter(x => !lost.includes(x));
        if (added.length) stepNotes.push(`✎ ${st.title}: 처음에 빠졌던 신고 내용 ${added.length}건의 표를 더 썼어요 — ${added.map(claimLabel).join(', ')}`);
        lost.forEach(x => { stepNotes.push(lostClaimNote(x)); bIssues.push({ gate: 'G4', kind: LOST_CLAIM, raw: x, step: st.title }); });
        lostClaims = lost;
        // 대조표를 줄마다 새 대화(검토 AI)에 다시 확인시키고, 원문과 맞지 않는 줄에 ⚠를 붙인다
        const rv = document.createElement('div');
        body.innerHTML = md(text); body.appendChild(rv);
        // 검토 AI 재판정은 설정에서 켰을 때만(줄마다 자료를 다시 읽어 느리다). 기본은 프로그램 검사만
        const r = await reviewTable(text, sources, state.settings.aiReview ? async u => {
          const tmp = document.createElement('div');
          return (await streamOnce([{ role: 'system', content: system }, { role: 'user', content: frozenHead + '\n\n## 지금 할 일\n' + u }], [], tmp, { options: { temperature: 0.1 } })).content;  // 판정 뽑기는 들쭉날쭉하지 않게
        } : null, st.review, (k, n) => { if (state.settings.aiReview) { rv.innerHTML = typingHtml(`검토 AI가 대조표를 한 줄씩 원문과 맞춰 보는 중 (${k}/${n})`); scrollDown(); } });
        text = task.id === 'report' ? assignIssueIds(r.text) : r.text;
        tableReview = prog.table = r.rows;
      }
      if (task.post === 'reason') {
        text = fixExactQuotes(fixReasonLabels(text), sources, { sentIdx, stripUnmatchedQuotes: false });
        const rPrompt = reasonRepairPrompt(st.title, text, sources);
        if (rPrompt) {
          const rUser = frozenHead + '\n\n## 지금 할 일\n' + rPrompt;
          const need = tokens(system.length + rUser.length) + outReserve(st);
          if (need <= CTX) {
            const tmp = document.createElement('div');
            body.appendChild(tmp);
            tmp.innerHTML = typingHtml(`${st.title}: 주문·호칭·인용 자동 점검 수선 중…`);
            const repOut = await streamOnce([{ role: 'system', content: system }, { role: 'user', content: rUser }], [], tmp, { maxTokens: 5000, options: { temperature: 0.1 } });
            tmp.remove();
            const repClean = fixExactQuotes(fixReasonLabels(repOut.content.trim()), sources, { sentIdx, stripUnmatchedQuotes: false });
            const picked = pickBetterReasonRepair(st.title, text, repClean, sources);
            if (picked.adopted) {
              text = picked.text;
              stepNotes.push(`🛠 ${st.title}: 주문·호칭·인용 자동 수선 1회 적용 (오류 점수 ${picked.beforeScore} → ${picked.afterScore})`);
            }
          }
        }
      }
      if (task.post === 'qa' && (steps.length === 1 || st.qa)) {
        text = fixExactQuotes(text, sources, { sentIdx, stripUnmatchedQuotes: true });
      }
      // 조치사항 단계는 결론 원문을 함께 넘겨 미치환 ○○ 자리표시자를 인정된 비위명으로 복원할 수 있게 한다.
      const conclIdx = steps.findIndex(x => x.slot === 'conclusion');
      const hasMeasures = st.slot === 'measures' || (st.slots || []).some(([k]) => k === 'measures');
      const stepCiteOpts = hasMeasures && conclIdx >= 0 && conclIdx < parts.length
        ? { ...citeOpts, conclusionText: parts[conclIdx] || '' }
        : citeOpts;
      // 장 제목 떼기·조사 경과 거르기·번호 다시 매기기·근거 이름과 따온 말 되돌리기(보고서류). 고친 것은 확인 메모로 남긴다
      let opposite = [];
      if (!recordTable) {
        const ps = postStep(task, st, text, sources, stepCiteOpts);
        text = ps.text; opposite = ps.opposite;
        const n = changeNote(st.title, ps.changes); if (n) stepNotes.push(n);
      }
      // 표적 수선 고리(최대 1회): 자동 검사에 걸린 보고서 단계만 짧게 고쳐 쓰고, 오류가 줄었을 때만 채택한다.
      if (task.id === 'report' && !recordTable) {
        const repPrompt = stepRepairPrompt(st, text, sources, stepCiteOpts);
        if (repPrompt) {
          const repUser = frozenHead + issuePlan + '\n\n## 지금 할 일\n' + repPrompt;
          const need = tokens(system.length + repUser.length) + outReserve(st);
          if (need <= CTX) {
            const tmp = document.createElement('div');
            body.appendChild(tmp);
            tmp.innerHTML = typingHtml(`${st.title}: 자동 검사 지적 사항을 한 번 고쳐 쓰는 중…`);
            const repOut = await streamOnce([{ role: 'system', content: system }, { role: 'user', content: repUser }], [], tmp, { maxTokens: 5000, options: { temperature: 0.1 } });
            tmp.remove();
            const repCut = cutLater(repOut.content.trim(), st.later);
            const repRaw = (repCut >= 0 ? repOut.content.trim().slice(0, repCut) : repOut.content.trim()).trim();
            const repPs = postStep(task, st, repRaw, sources, stepCiteOpts);
            const picked = pickBetterRepair(st, text, repPs.text, sources, stepCiteOpts);
            if (picked.adopted) {
              text = picked.text;
              opposite = opposite.concat(repPs.opposite).filter(o => text.includes(o.claim));  // 고쳐 쓰며 없어진 문장은 뺀다
              stepNotes.push(`🛠 ${st.title}: 자동 검사 지적 사항을 표적 수선 1회로 개선했어요 (오류 점수 ${picked.beforeScore} → ${picked.afterScore})`);
            }
          }
        }
      }
      // 근거 [자료명]·화자·허위 인정·반대 주장 검사: 선언적 verifyClaims 정책(단계·업무 단위 공통)에 따라 일관 실행
      const policy = claimPolicy(task, st);
      if (policy.verify) {
        const stepVerifyOpts = policy.recipientRole ? { ...citeOpts, recipientRole: policy.recipientRole } : citeOpts;
        runClaimChecks(st.title, text, stepVerifyOpts, policy.requireCites, opposite, stepNotes);
      } else {
        opposite.forEach(o => {
          stepNotes.push(`⚠ ${st.title}: 근거로 단 문장과 했다·안 했다가 반대예요 — "${o.claim.slice(0, 80)}" / 원문: "${o.cited.slice(0, 80)}"`);
          bIssues.push({ gate: 'G4', kind: '근거와 반대로 쓴 문장', raw: o.claim.slice(0, 80), step: st.title });
        });
      }
      if (task.post === 'qa' && (steps.length === 1 || st.qa)) {  // 설계 메모 단계는 문답 정리를 하지 않는다
        // 메모체 어미("~있는지.")를 의문문으로, 위반·결론을 전제한 표현을 중립 표현으로 먼저 고친다(아래 점검은 고친 뒤의 글을 본다)
        if (typeof finishQA === 'function') {
          const pre = finishQA(text);
          text = pre.text;
          if (pre.spoken || pre.neutral) stepNotes.push(`✎ ${st.title}: 메모 말투 질문 ${pre.spoken}곳을 의문문으로, 위반·결론을 전제한 표현 ${pre.neutral}곳을 중립 표현으로 고쳤어요.`);
        }
        // AI가 쓴 문항만 v5 규칙(출처 질문·묘사·평가 질문·묶음 질문·문항 수)으로 점검해 알려 준다
        const lint = lintQA(formatQA(text).replace(/```[^\n]*/g, ''))
          .concat(typeof mixedDateSections === 'function' ? mixedDateSections(formatQA(text)) : [])
          .concat(respProfile?.type === 'organization' && typeof orgSubjectLint === 'function' ? orgSubjectLint(formatQA(text)) : []);
        if (lint.length) stepNotes.push('✎ 문항 점검(고치지 않았어요, 확인 후 지워 주세요):\n' + lint.map(x => '· ' + x).join('\n'));
        if (SKILLS?.available) {
          const sk = await api('/api/skills/lint-qa', { method: 'POST', body: JSON.stringify({ text: formatQA(text).replace(/```[^\n]*/g, '') }) }).catch(e => { console.warn('skills lint-qa', e); return null; });
          if (sk && !sk.error && (sk.issues || []).length) {
            const ls = sk.issues.map(i => '· ' + (i.question ? `"${i.question.slice(0, 40)}${i.question.length > 40 ? '…' : ''}" — ` : '') + i.message);
            (sk.notes || []).forEach(n => ls.push('· [참고] ' + n));
            stepNotes.push(`✎ 스킬 문항 점검(kr-investigator-skills ${SKILLS.tag}, 고치지 않았어요):\n` + ls.join('\n'));
          } else if (sk?.error) console.warn('skills lint-qa', sk.error);
        }
        const fx = fixedQA(task.id);
        if (fx) {
          const summary = (parts.join('\n').match(/신고 요지\s*[:：]\s*(.+)/) || [])[1];
          let head = fx.head.replace('{익명}', p?.anonymous ? ANON_QA : '')
            .replace('{신고요지}', summary ? summary.replace(/\*\*/g, '').trim() : '[신고 요지 기재]');
          let tail = fx.tail;
          if (orgRules && typeof orgFixedQA === 'function') { head = orgFixedQA(head); tail = orgFixedQA(tail); }
          text = toSkillQA(finishQAText(assembleQA(head, text, tail), st.title, stepNotes));  // 동봉 스킬 문답 형식(#### 소주제 · 문 1. · 답 :)
        } else text = toSkillQA(finishQAText(formatQA(text), st.title, stepNotes));
      }
      notes.push(...stepNotes);
      body.innerHTML = md(text);
      parts.push(task.labelSteps ? `■ ${st.title}\n\n${text}` : text);
      stepParts.push({ title: st.title, slot: st.slot, slots: st.slots, text });
      meta = out.meta;
      prog.steps[i] = { part: parts[parts.length - 1], sp: stepParts[stepParts.length - 1], meta, notes: stepNotes, issues: bIssues.slice(issuesFrom) };
      prog.pieces = [];
      save();
      scrollDown();
      // 보고서 대조표 직후: 사람이 쟁점(I1, I2…)을 확인·수정한 뒤 다음 단계로 넘어가도록 멈춘다.
      if (task.id === 'report' && st.review && !prog.issuesConfirmed) {
        const metaItems = extractIssuesMeta(text);
        if (metaItems.length) {
          prog.issuePause = { stepIndex: i, items: metaItems, ...(lostClaims.length ? { lost: lostClaims } : {}) };
          save();
          if (tpBar) {
            tpBar.querySelector('.tp-label').textContent = '쟁점 확인 대기 — 아래에서 쟁점을 확인한 뒤 계속 작성해 주세요';
          }
          return { role: 'assistant', content: '', meta: '쟁점 확인 대기', paused: true };
        }
      }
    }
    if (tpBar) {
      tpBar.querySelector('.tp-label').textContent = `전체 ${steps.length}단계 작성 완료 · 원문 대조 중…`;
      tpBar.querySelector('.tp-pct').textContent = '100%';
      tpBar.querySelector('.tp-bar i').style.width = '100%';
    }
    content = parts.join('\n\n');
    meta = task.label + (steps.length > 1 ? ` · ${steps.length}단계` : '');
  } else {
    // 후속 대화: 원문이 다 들어가면 원문을, 넘치면 질문마다 원문 전체에서 다시 찾은 대목을 업무 결과와 함께 보낸다.
    const newAtts = (last?.followupOnly && last?.attachments?.length) ? last.attachments.map(a => ({ name: a.name, role: a.role, text: a.text })) : [];
    const savedDocs = (c.lastTaskDocs || []).concat(newAtts);
    const fu = typeof buildFollowupMessages === 'function'
      ? buildFollowupMessages({ system, messages: c.messages, savedDocs, sourceReportText: c.lastSourceReport || '', ctx: CTX, reserve: 4500, charsPerToken: CHARS_PER_TOKEN, sources, newDocs: newAtts, fence: x => fenceSources(x, { rule: false }) })
      : { messages: [{ role: 'system', content: system }].concat(c.messages.map(toModel)), droppedDocs: false, overLimit: false, estTokens: 0 };
    if (fu.overLimit) {
      throw localError(`후속 대화가 기억 한도를 넘어요(약 ${fu.estTokens.toLocaleString()} / ${CTX.toLocaleString()}토큰). 새 대화를 열거나 [같은 자료로 다시 작성] 단추를 이용해 주세요.`);
    }
    if (fu.mode === 'search') notes.push(`🔎 자료가 많아 기록 전체에서 이번 질문과 가까운 대목 ${fu.passages}곳을 다시 찾아 읽고 답했어요(${fu.files.slice(0, 5).join(', ')}${fu.files.length > 5 ? ` 외 ${fu.files.length - 5}개` : ''}). 답이 모자라면 이름·날짜 같은 낱말을 넣어 다시 물어 보세요.`);
    if (fu.droppedTurns) notes.push(`✎ 대화가 길어져 앞쪽 질문·답 ${fu.droppedTurns}개는 빼고 답했어요.`);
    if (fu.droppedDocs) {
      notes.push('⚠ 기억 한도 때문에 자료 원문·발췌본은 보지 못하는 상태예요. 이미 작성된 결과물 기준으로만 답했습니다.');
      bIssues.push({ gate: 'G4', kind: '자료 미투입(기억 한도)', raw: '후속 대화: 기억 한도로 원문·발췌본 제외', step: '후속 대화' });
    }
    const out = await streamOnce(fu.messages, [], bubble);
    const tw = truncWarn(out, '후속 대화'); if (tw) { notes.push(tw); bIssues.push({ gate: 'G4', kind: '입력 잘림 의심', raw: tw.replace(/^⚠\s*/, '').slice(0, 100), step: '후속 대화' }); }
    content = out.content.trim();
    if (task.post === 'qa' && /```/.test(content)) content = toSkillQA(finishQAText(formatQA(content), '후속 답변', notes));
    if (task.post === 'reason') {
      const sections = content.split(/\n(?=■ )/).filter(s => s.trim());
      for (const sec of sections) {
        const head = (sec.match(/^■\s*([^\n]+)/) || [])[1] || '후속 답변';
        const recip = inferReasonRecip(head, sec, userText, c.messages);
        runClaimChecks(head, sec, recip ? { ...citeOpts, recipientRole: recip } : citeOpts, false, [], notes);
      }
    } else {
      runClaimChecks('후속 답변', content, citeOpts, false, [], notes);
    }
    if (task.post === 'qa' && /(?:^|\n)\s*문\s+/.test(content)) {
      const lint = lintQA(formatQA(content).replace(/```[^\n]*/g, ''));
      if (lint.length) notes.push('✎ 문항 점검(고치지 않았어요, 확인 후 지워 주세요):\n' + lint.map(x => '· ' + x).join('\n'));
    }
  }
  function runClaimChecks(stepTitle, txt, verifyOpts, requireCites, seedOpposite = [], notesTarget = notes) {
    const r = claimChecks(stepTitle, txt, sources, verifyOpts, requireCites, seedOpposite);
    notesTarget.push(...r.notes); bIssues.push(...r.issues);
  }
  const check = await factChecks({ task, content, sources, userTexts: c.messages.filter(m => m.role === 'user').map(m => m.content), regDocs: regsUsed.map(regDoc), repIds, orgRules, notes, issues: bIssues });
  if (fresh && tableReview) check.table = tableReview;
  const msg = { role: 'assistant', content, meta, check, task: task.id };
  if (notes.length) msg.notes = notes;
  if (regsUsed.length) msg.regs = regsUsed.map(a => ({ reg: a.reg, date: a.date, no: a.no, title: a.title }));
  if (fresh) {
    msg.parts = stepParts;
    if (c.progress?.issueGuidance) msg.issueGuidance = c.progress.issueGuidance;
    if (c.progress?.precheckGuide) msg.precheckGuide = c.progress.precheckGuide;
  }
  return msg;
}

/* ---------- 기억 한도 맞추기 ---------- */
// 모델은 한 번에 CTX 토큰까지만 기억한다. 넘치면 Ollama가 글 앞부분(사건 자료)을 말없이 잘라 버리므로 미리 맞춘다.
const CHARS_PER_TOKEN = 1.4;
const localError = msg => Object.assign(new Error(msg), { local: true });  // 서버 문제가 아닌 안내용 오류  // tokens()와 같은 보수적 추정
// 원문 그대로 두는 핵심 자료(마지막에야 줄인다). 관계기관 회신 공문도 '확인(독립 자료)' 판정의 근거라 진술처럼 아낀다.
// 결과보고서·업무일지·회의록·조직도·일정표 같은 객관 자료도 문답에서 먼저 제시할 자료라 줄이지 않는다(2026-12-21 실사용 검수)
const CORE_DOC = /신고|문답|조서|진술|답변|소명|녹취|확인서|회신|협조|공문|보고서|일지|회의록|조직도|일정표/;
const outReserve = st => st?.think ? 8000 : 4500;  // 답을 쓸 자리(생각하는 단계는 더 길게)

function fitsOrThrow(system, user, st) {
  const need = tokens(system.length + user.length) + outReserve(st);
  if (need > CTX) throw localError(`이번 단계에 넣을 글이 기억 한도를 넘어요(약 ${need.toLocaleString()} / ${CTX.toLocaleString()}토큰). 앞부분이 잘린 채로 쓰지 않도록 멈췄어요. 자료를 줄여서 다시 시도해 주세요.`);
}

// 앞 단계 결과: 자리가 모자라면 최근 단계부터 넣고 오래된 단계는 뺀다
function prevWithin(parts, room) {
  if (!parts.length) return '';
  const kept = [];
  let used = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (used + parts[i].length > room && kept.length) break;
    kept.unshift(parts[i]); used += parts[i].length;
  }
  const cut = parts.length - kept.length;
  return '\n\n## 이미 작성한 부분 (참고만 하고 다시 쓰지 않는다)\n' + (cut ? `(기억 한도 때문에 앞의 ${cut}개 단계는 뺐다)\n` : '') + kept.join('\n\n');
}

// 업무 자료를 한도에 맞춘다:
// 1) 규정 자료는 condense 로 요약하지 않고 조문 단위로 원문만 고르고,
// 2) 비규정 대용량 자료는 느린 LLM condense 대신 먼저 무-LLM 즉시 문장 발췌(extractiveCondense)로 예산을 맞춘 뒤,
//    그래도 예산을 넘을 때만 핵심이 아닌 큰 자료부터 LLM '핵심 사실 카드'(condense)로 줄인다.
// 자료에 쓸 수 있는 토큰: 기억 한도에서 지시문·답 쓸 자리·앞 단계 결과 몫을 뺀 것
function sourceBudget(steps, systemChars, taskId) {
  const longest = Math.max(...steps.map(s => (s.prompt || '').length + (s.review || '').length));
  const prevAllow = steps.length > 1 ? CTX * 0.15 : 0;  // 앞 단계 결과가 차지할 몫(넘치면 prevWithin이 오래된 단계부터 뺀다)
  const raw = CTX - tokens(systemChars + longest) - Math.max(...steps.map(outReserve)) - prevAllow;
  // 문장 번호([S001] )가 붙는 업무는 약 10% 오버헤드를 예산에 미리 반영한다.
  return /^(report|qa_reporter|qa_respondent|reason)$/.test(taskId) ? Math.floor(raw * 0.90) : raw;
}
// 이 업무가 줄이지 않고 원문 그대로 읽는 분량(글자). 사용 가이드와 첨부 안내가 함께 쓴다
function rawCapacity(task) {
  if (!task) return Math.floor((CTX - 3000) * CHARS_PER_TOKEN);
  const system = task.system.length + SOURCE_FENCE_SYSTEM.length + (task.useRegs && REGS_COUNT ? REG_BUDGET : 0) + 600;
  return Math.max(0, Math.floor(sourceBudget(task.steps || [{ prompt: '' }], system, task.id) * CHARS_PER_TOKEN));
}
const roundChars = n => `${(Math.floor(n / 1000) * 1000).toLocaleString()}자`;
async function fitMaterial(c, steps, system, sources, bubble, regQuery = '', taskId = '') {
  const budget = sourceBudget(steps, system.length, taskId);
  const omitReg = taskId === 'qa_respondent';
  const prog = c.progress;
  // 줄인 자료는 이름으로 찾는다. 예전 대화는 이름이 NFD 로 저장됐을 수 있어 NFC 로 맞춰 비교한다
  const cardOf = name => { const k = Object.keys(prog.cards || {}).find(x => x.normalize('NFC') === name.normalize('NFC')); return k ? prog.cards[k] : ''; };
  // 피신고인 문답처럼 규정 원문을 아예 넣지 않는 업무는 규정을 예산 계산에서 뺀다.
  const activeSources = omitReg ? sources.filter(s => s.role !== '규정') : sources;
  const docs = activeSources.map(s => ({ name: s.name, role: s.role, text: cardOf(s.name) || s.text, card: !!cardOf(s.name), regTrimmed: false, exTrimmed: false, full: s.text }));
  const size = () => tokens(docs.reduce((n, d) => n + d.text.length + d.name.length + 20, 0));
  let dropped = 0, failed = 0;
  // 1) 규정 자료는 절대 condense 로 요약하지 않고 조문 원문 단위로 발췌한다(예산 초과 시)
  if (!omitReg && size() > budget) {
    const regDocs = docs.filter(d => d.role === '규정' && !d.regTrimmed).sort((a, b) => b.text.length - a.text.length);
    for (const d of regDocs) {
      if (size() <= budget) break;
      const ex = extractRegArticles(d.full, regQuery, Math.min(3500, Math.max(1500, Math.floor(budget * CHARS_PER_TOKEN * 0.3))));
      if (ex.trimmed) {
        d.text = ex.text;
        d.regTrimmed = true;
      }
    }
  }
  const isCore = d => CORE_DOC.test(d.name) || d.role === '신고인' || d.role === '피신고인' || d.role === '참고인' || d.role === '기관 회신';
  // 2a) 비규정 자료 1차 축소: '기타' 자료부터 먼저 깎고, 핵심 자료(신고인·기관 회신·참고인)는 동일한 최소량을 보호한다.
  // 핵심 자료가 50% 넘게 줄어야 하면 사용자에게 '빠른 발췌' vs '핵심 자료 정밀 분할 분석(2b 카드)'을 고르게 한다.
  let preferDeepCard = false;
  if (size() > budget && typeof extractiveCondense === 'function') {
    const nonCore = docs.filter(d => !d.card && !d.exTrimmed && d.role !== '규정' && !isCore(d)).sort((a, b) => b.text.length - a.text.length);
    const coreDocs = docs.filter(d => !d.card && !d.exTrimmed && d.role !== '규정' && isCore(d)).sort((a, b) => b.text.length - a.text.length);
    const etcMinKeep = Math.min(2500, Math.max(800, Math.floor(budget * CHARS_PER_TOKEN * 0.08)));
    const coreMinKeep = Math.min(7500, Math.max(3500, Math.floor(budget * CHARS_PER_TOKEN * 0.25)));
    for (const d of nonCore) {
      if (size() <= budget) break;
      const excessChars = Math.ceil((size() - budget) * CHARS_PER_TOKEN);
      const targetChars = Math.max(etcMinKeep, d.text.length - excessChars - 400);
      if (targetChars >= d.text.length) continue;
      const ex = extractiveCondense(d, regQuery, targetChars);
      if (ex && ex.trimmed && ex.text.length < d.text.length) {
        d.text = ex.text;
        d.exTrimmed = true;
      }
    }
    if (size() > budget && coreDocs.length) {
      const excessNow = Math.ceil((size() - budget) * CHARS_PER_TOKEN);
      const heavyCore = coreDocs.filter(d => d.text.length > 4000 && Math.max(coreMinKeep, d.text.length - excessNow) < d.text.length * 0.5);
      if (heavyCore.length && typeof confirm === 'function') {
        preferDeepCard = confirm(
          `핵심 자료(${heavyCore.map(d => d.name).join(', ')})가 커서 빠른 발췌 시 원문의 50% 넘게 줄어듭니다.\n\n` +
          `[확인] 정밀 분할 분석 (느림 — 핵심 자료를 끝까지 쪼개 읽어 원문 인용 카드로 정리)\n` +
          `[취소] 빠른 발췌 (기본 — 수 초 안에 핵심 문장 발췌)`
        );
      }
      if (!preferDeepCard) {
        for (const d of coreDocs) {
          if (size() <= budget) break;
          const excessChars = Math.ceil((size() - budget) * CHARS_PER_TOKEN);
          const targetChars = Math.max(coreMinKeep, d.text.length - excessChars - 400);
          if (targetChars >= d.text.length) continue;
          const ex = extractiveCondense(d, regQuery, targetChars);
          if (ex && ex.trimmed && ex.text.length < d.text.length) {
            d.text = ex.text;
            d.exTrimmed = true;
          }
        }
      }
    }
  }
  // 기록 질의는 작은 파일이 많으면 위의 최소량 때문에 줄지 않아 파일마다 모델을 불렀다(44개에 11번). 질문과 가까운 원문은 따로 찾아 넣으므로
  // 모델 없이 규정 외 자료를 같은 비율로 발췌한다. 한 번에 안 맞으면 조금씩 더 줄인다
  for (let r = 0.95; taskId === 'record_qa' && !preferDeepCard && size() > budget && r > 0.3; r -= 0.1) {
    const ratio = r * budget / size();
    for (const d of docs.filter(d => !d.card && d.role !== '규정' && d.text.length > 200)) {
      const ex = extractiveCondense({ ...d, text: d.full }, regQuery, Math.max(150, Math.floor(d.text.length * ratio)));
      if (ex?.trimmed && ex.text.length < d.text.length) { d.text = ex.text; d.exTrimmed = true; }
    }
  }
  // 2b) 사용자가 정밀 분할 분석을 골랐거나, 무-LLM 발췌 후에도 예산을 넘을 때 핵심 자료부터 LLM condense 를 돌린다.
  if (size() > budget || preferDeepCard) {
    const order = preferDeepCard
      ? docs.filter(d => !d.card && d.role !== '규정' && isCore(d) && d.full.length > 4000).sort((a, b) => b.full.length - a.full.length)
      : docs.filter(d => !d.card && d.role !== '규정').sort((a, b) => (isCore(a) - isCore(b)) || b.text.length - a.text.length);
    const wait = document.createElement('div');
    bubble.appendChild(wait);
    for (const d of order) {
      if (!preferDeepCard && size() <= budget) break;
      const cd = await condense(d, (k, n) => { wait.innerHTML = typingHtml(`정밀 분할 분석 중: ${d.name} (${k}/${n}부분)`); scrollDown(); });
      d.text = cd.text; dropped += cd.dropped; failed += cd.failed;
      d.card = true;
      (prog.cards ||= {})[d.name.normalize('NFC')] = d.text;
      save();
    }
    wait.remove();
  }
  if (size() > budget) {
    const list = docs.map(d => `${d.name} 약 ${tokens(d.text.length).toLocaleString()}토큰${d.card ? '(줄인 뒤)' : d.regTrimmed ? '(조문 발췌)' : d.exTrimmed ? '(핵심 발췌)' : ''}`).join(', ');
    throw localError(`자료가 너무 많아 한 번에 다룰 수 없어요. 줄인 뒤에도 약 ${size().toLocaleString()}토큰이고, 자료에 쓸 수 있는 양은 약 ${Math.max(0, Math.round(budget)).toLocaleString()}토큰이에요. (${list}) 꼭 필요한 자료만 넣거나 쟁점별로 나눠 진행해 주세요.`);
  }
  return { docs, condensed: docs.filter(d => d.card).map(d => d.name), regTrimmed: docs.filter(d => d.regTrimmed).map(d => d.name), exTrimmed: docs.filter(d => d.exTrimmed && !d.card).map(d => d.name), dropped, failed };
}

// 긴 자료 하나를 부분으로 나눠, 부분마다 사건 관련 사실과 원문 인용만 뽑는다. 반환: { text, dropped }
// 문답조서는 '문/질문' 경계에서 쪼개 문–답 짝이 서로 다른 조각으로 갈라지지 않게 한다.
// 사건 요지(신고서 앞부분)는 함께 넣지 않는다. 넣으면 모델이 줄일 자료에 없는 신고서 내용을 '사실'로 옮겨 적는다.
// 따온 말이 원문에 없는 줄은 버린다(표시만 해 두면 소형 모델이 그 줄을 그대로 인용한다).
async function condense(d, progress) {
  const size = Math.max(4000, Math.floor((CTX - 6000) * CHARS_PER_TOKEN * 0.7));
  const chunks = [];
  const isQA = /문답|조서|진술/.test(d.name) && /(?:^|\n)\s*(?:문|답)\s*[:：.)]?\s/.test(d.full);
  let buf = '';
  const pushLine = whole => {
    for (let at = 0; at < Math.max(whole.length, 1); at += size) {
      const line = whole.slice(at, at + size);
      if (buf && buf.length + line.length + 1 > size) { chunks.push(buf); buf = ''; }
      buf += (buf ? '\n' : '') + line;
    }
  };
  if (isQA) {
    // 문–답 블록 단위로 묶어 질문과 답변이 조각 경계에서 찢어지지 않게 한다.
    const rawLines = d.full.split('\n');
    let pair = '';
    const flushPair = () => {
      if (!pair) return;
      if (buf && buf.length + pair.length + 1 > size) { chunks.push(buf); buf = ''; }
      if (pair.length > size) { pair.split('\n').forEach(pushLine); }
      else buf += (buf ? '\n' : '') + pair;
      pair = '';
    };
    for (const l of rawLines) {
      if (/^\s*(?:문|질문|Q)\s*[:：.)]?\s/.test(l) && pair) flushPair();
      pair += (pair ? '\n' : '') + l;
    }
    flushPair();
  } else {
    for (const whole of d.full.split('\n')) pushLine(whole);
  }
  if (buf.trim()) chunks.push(buf);
  const out = [];
  for (const [k, chunk] of chunks.entries()) {
    progress(k + 1, chunks.length);
    const r = await streamOnce([
      { role: 'system', content: '너는 조사·감사 실무자를 돕는다. 긴 자료에서 사건 판단에 필요한 사실만 원문 그대로 뽑는다. 판단하거나 지어내지 않는다.' },
      { role: 'user', content: `## 줄일 자료: ${d.name} (${k + 1}/${chunks.length}부분)\n${fenceSources(chunk)}\n\n## 지금 할 일\n위 "줄일 자료" 부분에 적힌 내용만 보고, 사건과 관련된 사실만 한 줄에 하나씩 쓴다. 이 부분에 없는 내용은 쓰지 않는다.\n- 형식: - (누가) 무엇을 했다/진술했다 — 원문: "원문에서 그대로 따온 짧은 말"\n- 날짜·시각·이름·숫자·발언은 원문 글자 그대로 쓴다. 누가 한 말인지(진술자·작성자)를 꼭 밝힌다.\n- 누군가 자기 행동을 인정하거나 일부 인정한 말(예: "정확히는 기억나지 않지만 ~한 건 맞다")과 부인한 말(예: "~한 적이 없다")은 어느 쪽도 빠뜨리지 말고 원문 그대로 쓴다. 욕설·비속어도 고치지 말고 원문 글자 그대로 쓴다.\n- 서식 문구, 사건과 관계없는 일반 내용은 뺀다. 관련 내용이 없으면 "- 관련 내용 없음"만 쓴다.` }
    ], [], document.createElement('div'), { options: { temperature: 0.1, num_predict: 2000 } });  // 뽑기는 들쭉날쭉하지 않게
    out.push(r.content.trim());
  }
  // 조각마다 따진다: 모델이 "관련 내용 없음"이라고 답한 조각만 내용 없음으로 본다.
  // 뽑은 줄이 있었는데 인용이 모두 원문에 없어 다 버려졌다면 뽑기가 실패한 것이다. 이때 "내용 없음"으로 두면
  // 실패와 정말 없는 것을 구분할 수 없으므로, 그 조각 원문 앞부분을 표시를 붙여 그대로 넣는다(추가 모델 호출 없이).
  const flat = squash(d.full);
  const RAW_CAP = 1500;  // 실패한 조각 하나에 넣는 원문 글자 수(줄이는 뜻이 없어지지 않을 만큼)
  let dropped = 0, failed = 0;
  const kept = [];
  out.forEach((o, k) => {
    const lines = o.split('\n').filter(l => l.trim() && !/관련 내용 없음/.test(l));
    const good = lines.filter(l => {
      const q = (l.match(/원문\s*[:：]\s*["“]([^"”]+)["”]/) || [])[1];
      if (q && !flat.includes(squash(q))) { dropped++; return false; }
      return true;
    });
    if (lines.length && !good.length) {
      failed++;
      kept.push(`(추출 실패: 원문 일부 — ${k + 1}/${chunks.length}부분 앞 ${Math.min(RAW_CAP, chunks[k].length).toLocaleString()}자)\n` + chunks[k].slice(0, RAW_CAP));
    } else kept.push(...good);
  });
  return {
    text: `※ 원문(약 ${d.full.length.toLocaleString()}자)이 길어 사건 관련 사실만 뽑아 줄인 자료다. 인용할 때는 "원문:" 뒤의 말만 쓴다.\n` + (kept.length ? kept.join('\n') : '사건 관련 내용 없음'),
    dropped, failed
  };
}

/* ---------- 근거 규정 관리 ---------- */
const rdlg = $('regsDlg');
let regFile = null;
async function renderRegs() {
  const r = await api('/api/regs').catch(() => ({ regs: [] }));
  updateRegsBadge(r.regs.length);
  REG_NAMES = r.regs.map(x => x.name).filter(Boolean);
  const box = $('regList');
  box.innerHTML = r.regs.length ? '' : '<div class="none">아직 등록된 규정이 없어요. 아래에서 파일을 추가해 주세요.</div>';
  r.regs.forEach(g => {
    const row = document.createElement('div');
    row.className = 'reg-row';
    row.innerHTML = `<span class="reg-name"><b>${esc(g.name)}</b> <small>${g.date ? esc(g.date) + ' 시행 · ' : ''}조문 ${g.count}개 · ${esc(g.file || '')} · ${esc(g.added)} 등록</small></span>`;
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'icon'; del.textContent = '삭제';
    del.onclick = async () => { if (confirm(`「${g.name}」을(를) 삭제할까요?`)) { await api('/api/regs/delete', { method: 'POST', body: JSON.stringify({ id: g.id }) }); renderRegs(); } };
    row.appendChild(del);
    box.appendChild(row);
  });
}
$('openRegs').onclick = () => { renderRegs(); $('rgResults').innerHTML = ''; rdlg.showModal(); };
$('rgClose').onclick = () => rdlg.close();

// ---------- 내 기관 양식 보관함 (#tplDlg) ----------
const tdlg = $('tplDlg');
let tplUploadKind = '';
let tplEditingKind = '';
let tplItems = [];

function syncCustomTemplatesFromList(items) {
  CUSTOM_TEMPLATES = {};
  (items || []).forEach(it => {
    if (it.custom) CUSTOM_TEMPLATES[it.kind] = { filename: it.filename, outline: it.outline || [], prompt_hint: it.prompt_hint || '' };
  });
  updateTplBadge();
}

function showTplStatus(msg, isErr) {
  const el = $('tplStatus');
  if (!msg) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = msg;
  el.classList.toggle('err', Boolean(isErr));
}

function openTplEditor(item) {
  tplEditingKind = item.kind;
  $('tplEditBox').hidden = false;
  $('tplEditTitle').textContent = `${item.label} — 인식된 양식 구조 (${item.mode === 'ai' ? 'AI 자동 인식' : '규칙 인식'})`;
  const cells = (item.meta_cells || []).map(c => `${c.label_hint || c.field}→표${c.table + 1}(${c.row + 1}행 ${c.col + 1}열)`).join(', ');
  $('tplMetaInfo').textContent = cells ? `감지된 표 입력칸: ${cells}` : '감지된 표 입력칸: 없음 (본문 삽입만 적용)';
  const sel = $('tplBodyPara');
  sel.innerHTML = (item.paragraphs || []).map(p =>
    `<option value="${p.index}" ${p.index === item.body_insert_after_para ? 'selected' : ''}>[${p.index}] ${esc(p.text)}</option>`
  ).join('') || '<option value="-1">문서 끝</option>';
  $('tplPromptHint').value = item.prompt_hint || '';
}

async function renderTemplates() {
  const { templates = [] } = await api('/api/templates');
  tplItems = templates;
  syncCustomTemplatesFromList(templates);
  const box = $('tplList');
  box.innerHTML = '';
  templates.forEach(t => {
    const row = document.createElement('div');
    row.className = 'tpl-row';
    const info = document.createElement('div');
    info.className = 'tpl-info';
    info.innerHTML = `<div class="tpl-name">${esc(t.label)} ` +
      (t.custom ? `<span class="tpl-state custom">● 기관 양식 적용 중</span>` : `<span class="tpl-state">기본 양식</span>`) +
      `</div><div class="tpl-meta">` +
      (t.custom ? `${esc(t.filename)} · ${esc(t.updated_at)} · 본문 위치: ${esc(t.body_anchor_text || '문서 끝')}` : '기본 제공 서식으로 출력됩니다.') + `</div>`;
    row.appendChild(info);

    const up = document.createElement('button');
    up.type = 'button';
    up.textContent = t.custom ? '양식 교체' : (window.HWP_IMPORT_OK === false ? 'HWPX 등록' : 'HWP·HWPX 등록');
    up.onclick = () => { tplUploadKind = t.kind; $('tplFile').value = ''; $('tplFile').click(); };
    row.appendChild(up);

    if (t.custom) {
      const ed = document.createElement('button');
      ed.type = 'button'; ed.textContent = '구조 조정';
      ed.onclick = () => openTplEditor(t);
      row.appendChild(ed);

      const del = document.createElement('button');
      del.type = 'button'; del.className = 'danger'; del.textContent = '기본 복원';
      del.onclick = async () => {
        if (!confirm(`「${t.label}」의 기관 양식을 지우고 기본 양식으로 되돌릴까요?`)) return;
        await api('/api/templates/delete', { method: 'POST', body: JSON.stringify({ kind: t.kind }) });
        if (tplEditingKind === t.kind) $('tplEditBox').hidden = true;
        showTplStatus(`「${t.label}」을(를) 기본 양식으로 복원했습니다.`);
        renderTemplates();
      };
      row.appendChild(del);
    }
    box.appendChild(row);
  });
}

$('openTemplates').onclick = () => { $('tplEditBox').hidden = true; showTplStatus(''); renderTemplates(); tdlg.showModal(); };
$('tplClose').onclick = () => tdlg.close();
$('tplEditCancel').onclick = () => { $('tplEditBox').hidden = true; };
$('tplEditSave').onclick = async () => {
  if (!tplEditingKind) return;
  const r = await api('/api/templates/update', {
    method: 'POST',
    body: JSON.stringify({
      kind: tplEditingKind,
      body_insert_after_para: Number($('tplBodyPara').value),
      prompt_hint: $('tplPromptHint').value,
    }),
  });
  if (r.error) return showTplStatus(r.error, true);
  $('tplEditBox').hidden = true;
  showTplStatus('기관 양식 인식 설정을 저장했습니다. 앞으로 이 설정대로 자동 적용됩니다.');
  renderTemplates();
};
$('tplFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f || !tplUploadKind) return;
  showTplStatus(`「${f.name}」 업로드 및 AI 양식 구조 인식 중… (최초 1회만 진행됩니다)`);
  try {
    const model = $('model')?.value || '';
    const q = new URLSearchParams({ kind: tplUploadKind, file: f.name, model });
    const r = await api('/api/templates/register?' + q, { method: 'POST', body: f });
    if (r.error) return showTplStatus(r.error, true);
    showTplStatus(`「${f.name}」 등록 완료! (${r.template.mode === 'ai' ? 'AI가 표 칸과 본문 위치를 자동 인식했습니다' : '규칙 기반으로 구조를 인식했습니다'}). 아래에서 확인·조정할 수 있어요.`);
    await renderTemplates();
    if (r.template) openTplEditor(r.template);
  } catch (err) {
    showTplStatus('양식 등록 실패: ' + (err.message || err), true);
  }
};

/* ---------- 사건기록 텍스트 정제 (추가 기능 · 선택) ---------- */
const rfdlg = $('refineDlg');
let rfDocs = []; // [{name, text, rawChars, cleanChars, removedLines}]
function showRfStatus(msg, isErr) {
  const el = $('rfStatus');
  if (!msg) { el.hidden = true; return; }
  el.hidden = false; el.textContent = msg;
  el.classList.toggle('err', Boolean(isErr));
}
function rebuildRfPreview() {
  const list = $('rfFileList');
  list.innerHTML = '';
  rfDocs.forEach((d, idx) => {
    const chip = document.createElement('span');
    chip.className = 'badge rf-chip';
    chip.innerHTML = `<span>${idx + 1}. ${esc(d.name)}</span><small>${d.cleanChars.toLocaleString()}자${d.removedLines ? ` · 노이즈 ${d.removedLines}줄 정리` : ''}</small><button type="button" class="rf-chip-x" title="제외" aria-label="${esc(d.name)} 제외">×</button>`;
    chip.querySelector('button').onclick = () => { rfDocs.splice(idx, 1); rebuildRfPreview(); };
    list.appendChild(chip);
  });
  $('rfPreview').value = rfDocs.map((d, idx) => `===== [${idx + 1}] ${d.name} =====\n${d.text}`).join('\n\n');
  if (!$('rfOutName').value.trim() && rfDocs.length) {
    const p = project(projectSel);
    const stem = (p?.name || rfDocs[0].name.replace(/\.[^.]+$/, '')).slice(0, 30);
    $('rfOutName').value = `${stem}_사건기록_정제`;
  }
}
async function addRefineFiles(fileList) {
  const files = [...(fileList || [])];
  if (!files.length) return;
  $('rfSaved').hidden = true;
  let done = 0;
  for (const f of files) {
    showRfStatus(`「${f.name}」 텍스트 추출 및 노이즈 정리 중… (${done + 1}/${files.length})`);
    try {
      const r = await api('/api/refine/extract?name=' + encodeURIComponent(f.name), { method: 'POST', body: f });
      if (r.error) { showRfStatus(`「${f.name}」 실패: ${r.error}`, true); continue; }
      if (r.cut) alert(`「${f.name}」 ${cutText(r.cut)}. 파일을 나눠 정제해 주세요.`);
      rfDocs.push({ name: f.name, text: r.text || '', rawChars: r.rawChars || 0, cleanChars: r.cleanChars || 0, removedLines: r.removedLines || 0, removed: r.removed || [] });
      done++;
      rebuildRfPreview();
    } catch (err) {
      showRfStatus(`「${f.name}」 오류: ${err.message || err}`, true);
    }
  }
  if (done) {
    const totalRaw = rfDocs.reduce((s, d) => s + d.rawChars, 0);
    const totalClean = rfDocs.reduce((s, d) => s + d.cleanChars, 0);
    const totalRm = rfDocs.reduce((s, d) => s + d.removedLines, 0);
    // 무엇을 지웠는지 사용자가 확인할 수 있게 지운 줄 목록을 함께 보인다(쪽 경계의 반복 머리말·쪽번호만 지움)
    const rmList = rfDocs.flatMap(d => d.removed || []).map(x => x.kind === '쪽번호' ? `쪽번호 ${x.count}줄` : `"${x.text}" ${x.count}줄`);
    showRfStatus(`${rfDocs.length}건 원문 정제 완료 (${totalRaw.toLocaleString()}자 → ${totalClean.toLocaleString()}자, 반복 머리말·쪽번호 ${totalRm}줄 정리${rmList.length ? ': ' + rmList.slice(0, 8).join(', ') + (rmList.length > 8 ? ` 외 ${rmList.length - 8}종` : '') : ''}). 원문 파일은 바뀌지 않습니다. 오탈자를 확인한 뒤 저장하거나 바로 첨부하세요.`);
  }
}
$('openRefine').onclick = () => {
  const p = project(projectSel);
  $('rfFolderWrap').hidden = !p?.folder;
  $('rfToFolder').checked = Boolean(p?.folder);
  $('rfSaved').hidden = true;
  rfdlg.showModal();
};
$('rfClose').onclick = () => rfdlg.close();
$('rfClear').onclick = () => { rfDocs = []; $('rfPreview').value = ''; $('rfFileList').innerHTML = ''; $('rfOutName').value = ''; $('rfSaved').hidden = true; showRfStatus(''); };
$('rfPick').onclick = () => { $('rfFiles').value = ''; $('rfFiles').click(); };
$('rfFiles').onchange = e => addRefineFiles(e.target.files);
wireDrop($('rfDrop'), addRefineFiles);
$('rfReplaceAll').onclick = () => {
  const find = $('rfFind').value;
  if (!find) return;
  const repl = $('rfRepl').value;
  const cur = $('rfPreview').value;
  const parts = cur.split(find);
  if (parts.length <= 1) return showRfStatus(`「${find}」을(를) 찾지 못했어요.`, true);
  $('rfPreview').value = parts.join(repl);
  showRfStatus(`「${find}」 → 「${repl}」 ${parts.length - 1}곳을 한 번에 바꿨어요.`);
};
$('rfSaveTxt').onclick = async () => {
  const content = $('rfPreview').value.trim();
  if (!content) return showRfStatus('먼저 사건기록 파일을 올려주세요.', true);
  const p = project(projectSel);
  const folder = ($('rfToFolder').checked && p?.folder) ? p.folder : null;
  const filename = $('rfOutName').value.trim() || '사건기록_정제';
  try {
    const r = await api('/api/refine/save', { method: 'POST', body: JSON.stringify({ filename, content, folder, owner: { project: projectSel || null } }) });
    if (r.error) return showRfStatus(r.error, true);
    const box = $('rfSaved');
    box.hidden = false; box.innerHTML = '';
    const sb = savedBox([r.file]);
    if (sb.querySelector('.head')) sb.querySelector('.head').textContent = '정제된 사건기록(.txt)을 저장했어요';
    box.appendChild(sb);
    showRfStatus('저장 완료! 이제 어떤 서식에서도 이 .txt 파일을 올려 깔끔하게 작업할 수 있어요.');
  } catch (err) { showRfStatus('저장 실패: ' + (err.message || err), true); }
};
$('rfAttachChat').onclick = async () => {
  const content = $('rfPreview').value.trim();
  if (!content) return showRfStatus('먼저 사건기록 파일을 올려주세요.', true);
  const stem = ($('rfOutName').value.trim() || '사건기록_정제').replace(/\.txt$/i, '');
  let pc = null;
  try { pc = await api('/api/precheck', { method: 'POST', body: JSON.stringify({ text: content }) }); } catch {}
  if (pc?.block?.length) return showRfStatus('[차단] ' + pc.block.join(' '), true);
  if (!precheckGate(stem + '.txt', pc)) return;
  pending.push({ name: stem + '.txt', size: new Blob([content]).size, text: content, loading: false, role: '기타' });
  renderPending();
  rfdlg.close();
  $('input').focus();
};

$('rgPick').onclick = () => $('rgFile').click();
$('rgFile').onchange = e => {
  regFile = e.target.files[0] || null;
  $('rgFileName').textContent = regFile ? regFile.name : '선택된 파일 없음 (hwp·hwpx·pdf·docx·txt)';
  if (regFile && !$('rgName').value.trim()) $('rgName').value = regFile.name.replace(/\.[^.]+$/, '').replace(/^\[[^\]]*\]\s*/, '');
};
$('rgAdd').onclick = async () => {
  const name = $('rgName').value.trim();
  if (!regFile || !name) { alert('규정명과 파일을 모두 넣어 주세요.'); return; }
  const btn = $('rgAdd');
  btn.disabled = true; btn.textContent = '읽는 중…';
  try {
    const q = new URLSearchParams({ name, date: $('rgDate').value.trim(), file: regFile.name });
    const r = await api('/api/regs/add?' + q, { method: 'POST', body: regFile });
    if (r.error) alert(r.error);
    else { alert(`「${r.reg.name}」 조문 ${r.reg.count}개를 등록했어요.${r.cut ? `\n\n⚠ 파일이 ${cutText(r.cut)}. 파일을 나눠 등록해 주세요.` : ''}`); $('rgName').value = ''; $('rgDate').value = ''; regFile = null; $('rgFileName').textContent = '선택된 파일 없음 (hwp·hwpx·pdf·docx·txt)'; renderRegs(); }
  } catch (err) { alert('등록 실패: ' + err.message); }
  finally { btn.disabled = false; btn.textContent = '추가'; }
};
async function regSearch() {
  const query = $('rgQuery').value.trim();
  if (!query) return;
  const r = await api('/api/regs/lookup', { method: 'POST', body: JSON.stringify({ query }) }).catch(() => ({ articles: [] }));
  $('rgResults').innerHTML = r.articles.length ? '' : '<div class="none">찾은 조문이 없어요.</div>';
  r.articles.forEach(a => {
    const d = document.createElement('div');
    d.className = 'reg-art';
    d.innerHTML = `<b>「${esc(a.reg)}」 ${esc(a.no)}${a.title ? `(${esc(a.title)})` : ''}${a.date ? ` · ${esc(a.date)} 시행` : ''}</b>`;
    d.appendChild(document.createTextNode(a.text));
    $('rgResults').appendChild(d);
  });
}
$('rgSearch').onclick = regSearch;
$('rgQuery').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); regSearch(); } });

/* ---------- 사건철 정리 (사건기록 표지 · 조사기록목록) ---------- */
const dmdlg = $('dismissDlg');
let dmTab = 'cover';
let dmCovers = [];  // [{on, file, caseNo, receiptType, categories, caseName, reporter, respondent, result, reportDate, closeDate, closeNote, note, dept, manager}]
let dmRecs = [];    // [{file?, title, author, date, pages, snippet?, manualPage?}]
let dmMergedCtx = null;  // 합철 PDF 재분석용 {filename, totalPages, pageDigests}

function dmSwitchTab(tab) {
  dmTab = tab;
  $('dmTabCover').classList.toggle('active', tab === 'cover');
  $('dmTabRec').classList.toggle('active', tab === 'rec');
  $('dmPaneCover').hidden = tab !== 'cover';
  $('dmPaneRec').hidden = tab !== 'rec';
  dmSyncButtons();
}
function dmSyncButtons() {
  const checked = dmCovers.filter(x => x.on).length;
  $('dmCoverSave').hidden = dmTab !== 'cover' || !dmCovers.length;
  $('dmCoverSave').disabled = !checked;
  $('dmCoverSave').textContent = `선택한 ${checked}건 표지 각각 저장 (.hwpx)`;
  $('dmRecSave').hidden = dmTab !== 'rec' || !dmRecs.length;
}
$('dmTabCover').onclick = () => dmSwitchTab('cover');
$('dmTabRec').onclick = () => dmSwitchTab('rec');
$('dmClose').onclick = () => dmdlg.close();

if ($('openDismiss')) $('openDismiss').onclick = () => {
  const inv = state.settings.investigator || {};
  if (!$('dmDefDept').value && inv.team) $('dmDefDept').value = inv.team;
  if (!$('dmDefMgr').value && inv.name) $('dmDefMgr').value = inv.name;
  if (!$('dmRecInv').value && inv.name) $('dmRecInv').value = inv.name;
  const folder = project(current()?.projectId)?.folder;
  $('dmCoverFolderWrap').hidden = !folder;
  $('dmRecFolderWrap').hidden = !folder;
  dmRenderCovers();
  dmRenderRecs();
  dmSwitchTab(dmTab);
  dmdlg.showModal();
};

// --- 탭 1: 사건기록 표지 최대 50건 일괄 파싱·저장 ---
function dmRenderCovers() {
  $('dmCoverWrap').hidden = !dmCovers.length;
  const tb = $('dmCoverBody');
  tb.innerHTML = '';
  dmCovers.forEach((it, idx) => {
    const tr = document.createElement('tr');
    const cats = new Set(it.categories || []);
    const repRows = Math.min(4, Math.max(1, ((it.reporter || '').match(/\n/g) || []).length + 1));
    const resRows = Math.min(4, Math.max(1, ((it.respondent || '').match(/\n/g) || []).length + 1));
    tr.innerHTML =
      `<td><input type="checkbox" class="dm-on" ${it.on ? 'checked' : ''}></td>` +
      `<td><input type="text" class="dm-sm" data-k="caseNo" value="${esc(it.caseNo || '')}" title="${esc(it.file || '')}"></td>` +
      `<td><div class="dm-cat">` +
        `<select data-k="receiptType" class="dm-rtype"><option value="신고"${it.receiptType !== '직권' ? ' selected' : ''}>신고</option><option value="직권"${it.receiptType === '직권' ? ' selected' : ''}>직권</option></select>` +
        `<label><input type="checkbox" data-cat="비리"${cats.has('비리') ? ' checked' : ''}>비리</label>` +
        `<label><input type="checkbox" data-cat="인권"${cats.has('인권') ? ' checked' : ''}>인권</label>` +
      `</div></td>` +
      `<td><input type="text" class="dm-lg" data-k="caseName" value="${esc(it.caseName || '')}"></td>` +
      `<td><textarea class="dm-sm" rows="${repRows}" data-k="reporter">${esc(it.reporter || '')}</textarea></td>` +
      `<td><textarea class="dm-md" rows="${resRows}" data-k="respondent">${esc(it.respondent || '')}</textarea></td>` +
      `<td><input type="text" class="dm-lg" data-k="result" value="${esc(it.result || '')}"></td>` +
      `<td><input type="text" class="dm-sm" data-k="reportDate" value="${esc(it.reportDate || '')}"></td>` +
      `<td><input type="text" class="dm-sm" data-k="closeDate" value="${esc(it.closeDate || '')}"></td>` +
      `<td><input type="text" class="dm-sm" data-k="closeNote" value="${esc(it.closeNote || '')}"></td>` +
      `<td><input type="text" class="dm-sm" data-k="note" value="${esc(it.note || '')}"></td>` +
      `<td><input type="text" class="dm-sm" data-k="dept" value="${esc(it.dept || '')}"></td>` +
      `<td><input type="text" class="dm-sm" data-k="manager" value="${esc(it.manager || '')}"></td>` +
      `<td><button type="button" class="icon dm-del" title="빼기">✕</button></td>`;
    tr.querySelector('.dm-on').onchange = e => { it.on = e.target.checked; dmSyncButtons(); };
    tr.querySelectorAll('[data-k]').forEach(el => {
      el.oninput = el.onchange = e => { it[e.target.dataset.k] = e.target.value; };
    });
    tr.querySelectorAll('[data-cat]').forEach(el => {
      el.onchange = () => {
        it.categories = [...tr.querySelectorAll('[data-cat]:checked')].map(c => c.dataset.cat);
      };
    });
    tr.querySelector('.dm-del').onclick = () => { dmCovers.splice(idx, 1); dmRenderCovers(); };
    tb.appendChild(tr);
  });
  $('dmCoverAll').checked = dmCovers.length > 0 && dmCovers.every(x => x.on);
  dmSyncButtons();
}
$('dmCoverAll').onchange = e => { dmCovers.forEach(x => x.on = e.target.checked); dmRenderCovers(); };
$('dmCoverClear').onclick = () => { dmCovers = []; $('dmCoverStatus').hidden = true; $('dmCoverResult').hidden = true; dmRenderCovers(); };
$('dmApplyDef').onclick = () => {
  const dept = $('dmDefDept').value.trim(), mgr = $('dmDefMgr').value.trim();
  dmCovers.forEach(x => { if (dept) x.dept = dept; if (mgr && !x.manager) x.manager = mgr; });
  dmRenderCovers();
};

async function dmAddCoverFiles(files) {
  const maxAdd = Math.max(0, 50 - dmCovers.length);
  if (!maxAdd) { alert('표지는 한 번에 최대 50건까지 올릴 수 있어요. 목록을 비우거나 저장한 뒤 이어서 올려 주세요.'); return; }
  const slice = files.slice(0, maxAdd);
  if (files.length > maxAdd) alert(`최대 50건까지만 처리해요. 앞의 ${maxAdd}개 파일만 읽습니다.`);
  const st = $('dmCoverStatus');
  st.hidden = false; $('dmCoverResult').hidden = true;
  let done = 0, failed = [];
  const dept = $('dmDefDept').value.trim(), mgr = $('dmDefMgr').value.trim();
  const queue = [...slice];
  const worker = async () => {
    for (let f; (f = queue.shift());) {
      try {
        const q = new URLSearchParams({ name: f.name, dept, manager: mgr });
        const r = await api('/api/dismiss/parse-cover?' + q, { method: 'POST', body: f });
        if (r.error) failed.push(`${f.name}: ${r.error}`);
        else dmCovers.push({ ...r.item, on: true });
      } catch (e) { failed.push(`${f.name}: ${e.message}`); }
      done++;
      st.textContent = `사전조사 결과보고서 읽는 중… (${done}/${slice.length})`;
      dmRenderCovers();
    }
  };
  // 4개씩 병렬 파싱해 50건도 빠르게 처리한다
  await Promise.all([worker(), worker(), worker(), worker()]);
  st.textContent = `총 ${dmCovers.length}건 준비됨.` + (failed.length ? ` (실패 ${failed.length}건: ${failed.slice(0, 3).join(', ')})` : ' 칸을 확인·수정한 뒤 아래 버튼으로 한 번에 저장하세요.');
}
$('dmCoverPick').onclick = () => $('dmCoverFiles').click();
$('dmCoverFiles').onchange = e => { if (e.target.files.length) dmAddCoverFiles([...e.target.files]); e.target.value = ''; };
wireDrop($('dmCoverDrop'), dmAddCoverFiles);

$('dmCoverSave').onclick = async () => {
  const chosen = dmCovers.filter(x => x.on);
  if (!chosen.length) return;
  const btn = $('dmCoverSave');
  btn.disabled = true; btn.textContent = '표지 만드는 중…';
  try {
    const p = project(current()?.projectId);
    const r = await api('/api/dismiss/export-covers', {
      method: 'POST',
      body: JSON.stringify({ items: chosen, folder: $('dmCoverToFolder').checked ? p?.folder : null, owner: ownerOf() })
    });
    if (r.error) throw new Error(r.error);
    const res = $('dmCoverResult');
    res.hidden = false; res.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'saved';
    box.innerHTML = `<div class="head">✅ 사건기록(표지) ${r.files.length}건을 각각 저장했어요</div>` +
      `<div class="where">저장 폴더: ${esc(r.dir)}</div>` +
      `<div class="file"><span>📁 ${r.files.length}개 파일이 한 폴더에 저장됨</span><button type="button" class="open" id="dmOpenCoverDir">저장 폴더 열기</button></div>`;
    box.querySelector('#dmOpenCoverDir').onclick = () =>
      api('/api/reveal', { method: 'POST', body: JSON.stringify({ path: r.dir, open: true }) }).then(x => x.error && alert(x.error));
    res.appendChild(box);
    res.scrollIntoView({ block: 'nearest' });
  } catch (e) { alert('표지 저장 실패: ' + e.message); }
  finally { btn.disabled = false; dmSyncButtons(); }
};

// --- 탭 2: 조사기록목록(AI 자동 작성) ---
function dmCalcPageText(idx) {
  const mode = $('dmRecPageMode').value;
  let cur = 1;
  for (let i = 0; i < idx; i++) cur += Math.max(1, parseInt(dmRecs[i].pages, 10) || 1);
  const len = Math.max(1, parseInt(dmRecs[idx].pages, 10) || 1);
  if (dmRecs[idx].manualPage) return dmRecs[idx].manualPage;
  return mode === 'range' && len > 1 ? `${cur}~${cur + len - 1}` : String(cur);
}
function dmRenderRecs() {
  $('dmRecWrap').hidden = !dmRecs.length;
  const hasSource = Boolean(dmMergedCtx || dmRecs.some(x => x.snippet || x.file));
  $('dmRecRunAI').hidden = !dmRecs.length || !hasSource;
  const tb = $('dmRecBody');
  tb.innerHTML = '';
  dmRecs.forEach((it, idx) => {
    const tr = document.createElement('tr');
    const pgText = dmCalcPageText(idx);
    const authRows = Math.min(3, Math.max(1, ((it.author || '').match(/\n/g) || []).length + 1));
    tr.innerHTML =
      `<td class="dm-no">${idx + 1}</td>` +
      `<td><input type="text" data-k="title" value="${esc(it.title || '')}" placeholder="기록명"></td>` +
      `<td><textarea class="dm-sm" rows="${authRows}" data-k="author" placeholder="예: 신고인 김가명">${esc(it.author || '')}</textarea></td>` +
      `<td><input type="text" data-k="date" value="${esc(it.date || '')}" placeholder="YYYY. M. D."></td>` +
      `<td><input type="number" min="1" data-k="pages" class="dm-num" value="${Math.max(1, parseInt(it.pages, 10) || 1)}"></td>` +
      `<td><input type="text" data-k="manualPage" value="${esc(pgText)}" placeholder="자동"></td>` +
      `<td><div class="dm-row-ops">` +
        `<button type="button" class="icon dm-up" title="위로" ${idx === 0 ? 'disabled' : ''}>▲</button>` +
        `<button type="button" class="icon dm-dn" title="아래로" ${idx === dmRecs.length - 1 ? 'disabled' : ''}>▼</button>` +
        `<button type="button" class="icon dm-del" title="삭제">✕</button>` +
      `</div></td>`;
    tr.querySelector('[data-k="title"]').oninput = e => { it.title = e.target.value; };
    tr.querySelector('[data-k="author"]').oninput = e => { it.author = e.target.value; };
    tr.querySelector('[data-k="date"]').oninput = e => { it.date = e.target.value; };
    tr.querySelector('[data-k="pages"]').onchange = e => { it.pages = Math.max(1, parseInt(e.target.value, 10) || 1); dmRecs.forEach(x => delete x.manualPage); dmRenderRecs(); };
    tr.querySelector('[data-k="manualPage"]').oninput = e => { it.manualPage = e.target.value; };
    tr.querySelector('.dm-up').onclick = () => { if (idx > 0) { [dmRecs[idx - 1], dmRecs[idx]] = [dmRecs[idx], dmRecs[idx - 1]]; dmRecs.forEach(x => delete x.manualPage); dmRenderRecs(); } };
    tr.querySelector('.dm-dn').onclick = () => { if (idx < dmRecs.length - 1) { [dmRecs[idx + 1], dmRecs[idx]] = [dmRecs[idx], dmRecs[idx + 1]]; dmRecs.forEach(x => delete x.manualPage); dmRenderRecs(); } };
    tr.querySelector('.dm-del').onclick = () => { dmRecs.splice(idx, 1); dmRecs.forEach(x => delete x.manualPage); dmRenderRecs(); };
    tb.appendChild(tr);
  });
  dmSyncButtons();
}
$('dmRecPageMode').onchange = () => { dmRecs.forEach(x => delete x.manualPage); dmRenderRecs(); };
$('dmRecAddRow').onclick = () => { dmRecs.push({ title: '', author: '', date: '', pages: 1 }); dmRenderRecs(); };
$('dmRecClear').onclick = () => { dmRecs = []; dmMergedCtx = null; $('dmRecStatus').hidden = true; $('dmRecResult').hidden = true; dmRenderRecs(); };

async function dmRunAIRecords(mode) {
  const st = $('dmRecStatus');
  const btn = $('dmRecRunAI');
  btn.disabled = true;
  st.hidden = false;
  const chosenModel = $('model')?.value || '';
  st.textContent = '🤖 로컬 AI가 기록명·작성자(제출자)·작성일·문서 경계를 분석하는 중…';
  try {
    const body = mode === 'merged' && dmMergedCtx
      ? { mode: 'merged', model: chosenModel, ...dmMergedCtx }
      : { mode: 'files', model: chosenModel, items: dmRecs.map((x, i) => ({ idx: i, file: x.file || x.title || '', pages: x.pages, snippet: x.snippet || '' })) };
    const r = await api('/api/dismiss/ai-records', { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) {
      st.textContent = `규칙 기반으로 먼저 채웠어요 (AI 생략: ${r.error || '응답 없음'}).`;
      return;
    }
    if (r.caseNo && !$('dmRecCaseNo').value.trim()) $('dmRecCaseNo').value = r.caseNo;
    if (r.investigator && !$('dmRecInv').value.trim()) $('dmRecInv').value = r.investigator;
    if (mode === 'merged' && dmMergedCtx) {
      dmRecs = (r.items || []).map(x => ({ title: x.title || '', author: x.author || '', date: x.date || '', pages: Math.max(1, parseInt(x.pages, 10) || 1) }));
    } else {
      const byIdx = new Map((r.items || []).map(x => [x.idx, x]));
      dmRecs.forEach((it, i) => {
        const ai = byIdx.get(i);
        if (!ai) return;
        if (ai.title) it.title = ai.title;
        if (ai.author) it.author = ai.author;
        if (ai.date) it.date = ai.date;
      });
    }
    dmRenderRecs();
    const total = dmRecs.reduce((n, x) => n + (parseInt(x.pages, 10) || 1), 0);
    st.textContent = `🤖 AI(${r.model}) 분석 완료 · 총 ${dmRecs.length}건(${total}쪽). 필요한 칸만 다듬고 저장하세요.`;
  } catch (e) {
    st.textContent = `규칙 기반으로 먼저 채웠어요 (AI 오류: ${e.message}).`;
  } finally {
    btn.disabled = false;
  }
}
$('dmRecRunAI').onclick = () => dmRunAIRecords(dmMergedCtx ? 'merged' : 'files');

async function dmAddRecFiles(files) {
  dmMergedCtx = null;
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
  const st = $('dmRecStatus');
  st.hidden = false; $('dmRecResult').hidden = true;
  let done = 0;
  for (const f of sorted) {
    st.textContent = `개별 파일 읽는 중… (${done + 1}/${sorted.length}: ${f.name})`;
    try {
      const r = await api('/api/dismiss/parse-record-file?name=' + encodeURIComponent(f.name), { method: 'POST', body: f });
      if (r.error) throw new Error(r.error);
      const it = r.item;
      if (it.caseNo && !$('dmRecCaseNo').value.trim()) $('dmRecCaseNo').value = it.caseNo;
      if (it.manager && !$('dmRecInv').value.trim()) $('dmRecInv').value = it.manager;
      dmRecs.push({ file: f.name, title: it.title, author: it.author || '', date: it.date, pages: it.pages, snippet: it.snippet || '' });
    } catch (e) {
      dmRecs.push({ file: f.name, title: f.name.replace(/\.[^.]+$/, ''), author: '', date: '', pages: 1, snippet: '' });
    }
    done++;
    dmRenderRecs();
  }
  const total = dmRecs.reduce((n, x) => n + (parseInt(x.pages, 10) || 1), 0);
  if ($('dmRecUseAI').checked && dmRecs.length) {
    await dmRunAIRecords('files');
  } else {
    st.textContent = `기록 ${dmRecs.length}건(총 ${total}쪽)을 불러왔어요. 순서를 바꾸면 쪽 번호가 자동으로 다시 계산돼요.`;
  }
}
$('dmRecFilesPick').onclick = () => $('dmRecFiles').click();
$('dmRecFiles').onchange = e => { if (e.target.files.length) dmAddRecFiles([...e.target.files]); e.target.value = ''; };
wireDrop($('dmRecFilesDrop'), dmAddRecFiles);

async function dmLoadMergedPdf(files) {
  const f = files.find(x => /\.pdf$/i.test(x.name));
  if (!f) { alert('PDF 파일만 올릴 수 있어요.'); return; }
  const st = $('dmRecStatus');
  st.hidden = false; $('dmRecResult').hidden = true;
  st.textContent = `합철 PDF(${f.name})의 각 쪽을 추출하는 중…`;
  try {
    const r = await api('/api/dismiss/parse-record-pdf?name=' + encodeURIComponent(f.name), { method: 'POST', body: f });
    if (r.error) throw new Error(r.error);
    if (r.caseNo && !$('dmRecCaseNo').value.trim()) $('dmRecCaseNo').value = r.caseNo;
    if (r.manager && !$('dmRecInv').value.trim()) $('dmRecInv').value = r.manager;
    dmRecs = (r.items || []).map(x => ({ title: x.title, author: x.author || '', date: x.date, pages: x.pages }));
    dmMergedCtx = r.pageDigests?.length ? { filename: f.name, totalPages: r.totalPages, pageDigests: r.pageDigests } : null;
    dmRenderRecs();
    if ($('dmRecUseAI').checked && dmMergedCtx) {
      await dmRunAIRecords('merged');
    } else {
      st.textContent = `총 ${r.totalPages}쪽에서 기록 ${dmRecs.length}건을 찾았어요. 문서 경계나 항목이 다르면 표에서 바로 수정하세요.`;
    }
  } catch (e) {
    st.textContent = '합철 PDF 분석 실패: ' + e.message;
  }
}
$('dmRecPdfPick').onclick = () => $('dmRecPdf').click();
$('dmRecPdf').onchange = e => { if (e.target.files[0]) dmLoadMergedPdf([e.target.files[0]]); e.target.value = ''; };
wireDrop($('dmRecPdfDrop'), dmLoadMergedPdf);

$('dmRecSave').onclick = async () => {
  if (!dmRecs.length) return;
  const btn = $('dmRecSave');
  btn.disabled = true; btn.textContent = '만드는 중…';
  try {
    const rows = dmRecs.map((it, idx) => [String(idx + 1), (it.title || '').trim(), (it.author || '').trim(), (it.date || '').trim(), dmCalcPageText(idx)]);
    const meta = { caseNo: $('dmRecCaseNo').value.trim(), investigator: $('dmRecInv').value.trim() };
    const p = project(current()?.projectId);
    const r = await api('/api/dismiss/export-record-list', {
      method: 'POST',
      body: JSON.stringify({ rows, meta, folder: $('dmRecToFolder').checked ? p?.folder : null, owner: ownerOf() })
    });
    if (r.error) throw new Error(r.error);
    const res = $('dmRecResult');
    res.hidden = false; res.innerHTML = '';
    res.appendChild(savedBox(r.files));
    res.scrollIntoView({ block: 'nearest' });
  } catch (e) { alert('조사기록목록 저장 실패: ' + e.message); }
  finally { btn.disabled = false; btn.textContent = '조사기록목록 저장 (.hwpx)'; dmSyncButtons(); }
};

/* ---------- 사건기록 개인정보 가리기 ---------- */
const rddlg = $('redactDlg');
let rd = null;  // {id, name, items: [{text, kind, count, pages, on, note}], timer}
const RD_UNSURE = '확인 필요';
const RD_ORDER = [RD_UNSURE, '이름', '주민등록번호', '생년월일', '전화번호', '이메일', '주소', '계좌번호', '기타', '직접 추가'];

function rdReset() {
  if (rd?.timer) clearTimeout(rd.timer);
  rd = null;
  $('rdDrop').hidden = false; $('rdProgress').hidden = true; $('rdReview').hidden = true;
  $('rdResult').hidden = true; $('rdApply').hidden = true; $('rdKept').hidden = true; $('rdResult').innerHTML = '';
  rdHistory();
}
// 최근 24시간 작업: 저장한 PDF 다시 열기, 목록 다시 열어 고치기
async function rdHistory() {
  const box = $('rdHistory');
  let jobs = [];
  try { jobs = (await api('/api/redact/history')).jobs; } catch {}
  if ($('rdDrop').hidden) return;  // 기다리는 사이 작업을 열었으면 목록을 다시 띄우지 않는다
  box.hidden = !jobs.length;
  box.innerHTML = '<h4>최근 작업 (24시간 동안 보관 후 자동 삭제)</h4>';
  jobs.forEach(j => {
    const row = document.createElement('div');
    row.className = 'rd-job';
    const t = new Date(j.time * 1000).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    row.innerHTML = '<span></span>';
    row.children[0].textContent = `📄 ${j.name} · ${t}` + (j.files.length ? ` · 저장 ${j.files.length}회${j.draft ? ' · 이후 바꾼 내용 있음' : ''}` : ` · 아직 저장 안 함${j.draft ? ' · 고르던 내용 있음' : ''}`);
    const btn = (label, fn, cls, name) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; if (cls) b.className = cls; if (name) { b.title = name; b.setAttribute('aria-label', name); } b.onclick = fn; row.appendChild(b); };
    const last = j.files[j.files.length - 1];
    if (last) {
      btn('PDF 열기', () => api('/api/reveal', { method: 'POST', body: JSON.stringify({ path: last, open: true }) }).then(r => r.error && alert(r.error)));
      btn('폴더', () => api('/api/reveal', { method: 'POST', body: JSON.stringify({ path: last }) }).then(r => r.error && alert(r.error)));
    }
    btn('목록 다시 열기', () => rdOpen(j.id, j.name));
    btn('지우기', async () => {
      if (!confirm(`"${j.name}" 작업 자료(쪽 이미지·인식 글자)를 지울까요? 저장한 PDF는 그대로 남아요.`)) return;
      await api('/api/redact/finish', { method: 'POST', body: JSON.stringify({ id: j.id }) });
      rdHistory();
    }, '', '작업 자료 지우기');
    box.appendChild(row);
  });
}
async function rdOpen(id, name) {
  rd = { id, name };
  $('rdDrop').hidden = true; $('rdHistory').hidden = true; $('rdProgress').hidden = false;
  $('rdStepText').textContent = '불러오는 중…';
  rdPoll();
}
$('openRedact').onclick = () => {
  rdReset();
  const folder = project(current()?.projectId)?.folder;
  $('rdFolderWrap').hidden = !folder; $('rdToFolder').checked = false;
  rddlg.showModal();
};
// 고른 내용(체크한 항목·상자)은 바꿀 때마다 서버 작업 폴더에 남긴다. 창을 닫거나 새로 고쳐도 24시간 동안 '최근 작업'에서 이어진다.
// 한 번에 하나씩 차례로 보낸다(늦게 도착한 옛 선택이 새 선택을 덮지 않게).
let rdKeepTimer = null, rdKeepQueue = Promise.resolve(true);
function rdTouch() {
  if (!rd?.pages) return;
  rd.dirty = true;
  clearTimeout(rdKeepTimer);
  const job = rd;
  rdKeepTimer = setTimeout(() => rdKeep(job), 300);
}
function rdKeep(job = rd) {  // 남길 것이 없거나 남겼으면 true
  clearTimeout(rdKeepTimer);
  return rdKeepQueue = rdKeepQueue.then(async () => {
    if (!job?.dirty) return true;
    job.dirty = false;
    let error = '';
    try {
      error = (await api('/api/redact/draft', { method: 'POST', signal: timeoutSignal(10000), body: JSON.stringify({ id: job.id, items: job.items.filter(i => i.on).map(i => i.text), areas: job.areas }) })).error;
    } catch (e) { error = e.name === 'TimeoutError' ? '서버가 답하지 않아요' : e instanceof TypeError ? '서버에 연결할 수 없어요' : e.message; }
    if (error) job.dirty = true;
    if (job === rd) rdKept(error);
    return !error;
  });
}
function rdKept(error) {
  $('rdKept').textContent = error ? `고른 내용을 남기지 못했어요: ${error}` : "고른 내용은 24시간 동안 '최근 작업'에 남아요";
  $('rdKept').classList.toggle('err', Boolean(error));
}
let rdLeaving = false;  // 기다리는 동안 Esc 를 여러 번 눌러도 한 번만 묻는다
async function rdLeave() {
  if (rdLeaving) return;
  rdLeaving = true;
  try {
    const ok = await Promise.race([rdKeep(), new Promise(r => setTimeout(r, 3000, false))]);
    if (!ok && !confirm('고른 내용을 남기지 못했어요. 지금 닫으면 저장하지 않은 선택과 상자가 사라져요. 그래도 닫을까요?')) return;
    rdReset(); rddlg.close();
  } finally { rdLeaving = false; }
}
$('rdClose').onclick = rdLeave;
// Esc 는 키에서 바로 받는다. 크롬·Edge 는 조작 없이 이어진 Esc 의 cancel 은 막지 못하게 해서, 묻기도 전에 창이 닫힐 수 있다.
rddlg.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) { e.preventDefault(); rdLeave(); } });
rddlg.addEventListener('cancel', e => { if (e.target === rddlg) { e.preventDefault(); rdLeave(); } });  // 파일 고르기를 취소할 때도 cancel 이 올라오므로 구분한다
rddlg.addEventListener('close', () => { if (rd && !rddlg.open) { rdKeep(); rdReset(); } });  // 닫자마자 다시 연 창은 비우지 않는다
$('rdPick').onclick = () => $('rdFile').click();
$('rdFile').onchange = e => { if (e.target.files[0]) rdStart(e.target.files[0]); e.target.value = ''; };
wireDrop($('rdDrop'), files => {
  const f = files.find(f => /\.pdf$/i.test(f.name));
  if (f) rdStart(f); else alert('PDF 파일만 올릴 수 있어요.');
});

async function rdStart(file) {
  $('rdDrop').hidden = true; $('rdHistory').hidden = true; $('rdProgress').hidden = false;
  $('rdStepText').textContent = `${file.name} 올리는 중…`; $('rdBarFill').style.width = '0';
  try {
    const r = await api('/api/redact/start?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
    if (r.error) throw new Error(r.error);
    rd = { id: r.id, name: file.name };
    rdPoll();
  } catch (e) { alert('시작하지 못했어요: ' + e.message); rdReset(); }
}
async function rdPoll() {
  let j;
  try { j = await api('/api/redact/status?id=' + rd.id); } catch (e) { j = { status: 'error', error: e.message }; }
  if (!rd) return;
  if (j.status === 'running') {
    const pct = j.total ? Math.round(j.done / j.total * 100) : 0;
    $('rdStepText').textContent = `${j.step} ${j.done}/${j.total || '?'}` + (j.step.startsWith('개인정보') ? ' (로컬 AI가 문맥을 보며 이름·주소·생년월일을 찾는 중이에요)' : '');
    $('rdBarFill').style.width = pct + '%';
    rd.timer = setTimeout(rdPoll, 1000);
    return;
  }
  if (j.status === 'error') { alert(j.error); rdReset(); return; }
  rd.pages = j.pages;
  const ai = j.ai || {};  // AI 가 꺼져 있거나 답이 깨진 묶음이 있으면 빠진 이름이 있을 수 있다고 알린다
  $('rdAiMiss').hidden = !ai.missed;
  $('rdAiMiss').textContent = (ai.missed < ai.total ? `기록 ${ai.total}묶음 중 ${ai.missed}묶음은 ` : '') + '로컬 AI가 답하지 않아 정해진 규칙으로만 찾았어요. 이름·주소가 빠졌을 수 있어요. AI 엔진을 켜고 PDF를 다시 올리거나, 빠진 것을 아래에 직접 추가하세요.';
  // 이름 꼴이 아니어도 버리지 않고 올린다. 모르고 지나치면 가려지지 않은 채 나간다
  const unsure = j.items.filter(i => i.kind === RD_UNSURE);
  $('rdUnsure').hidden = !unsure.length;
  $('rdUnsure').textContent = `이름인지 확실하지 않거나 자동으로 가릴 수 없는 ${unsure.length}개를 맨 위 '${RD_UNSURE}'에 모았어요. 가릴 것은 체크하고, 아닌 것은 체크를 빼 주세요.`;
  rd.areas = (j.areas || []).map(a => ({ ...a }));
  rd.page = rd.areas.find(a => a.kind !== '서명')?.page || 1;
  const checked = j.checked;  // 다시 연 작업이면 지난번 선택을 그대로
  rd.items = j.items.map(it => ({ ...it, on: checked ? checked.includes(it.text) : it.on !== false }));
  (checked || []).filter(t => !rd.items.some(i => i.text === t)).forEach(t => rd.items.push({ text: t, kind: '직접 추가', count: 0, pages: [], on: true }));
  if (j.files?.length) { $('rdResult').hidden = false; $('rdResult').innerHTML = ''; $('rdResult').appendChild(savedBox(j.files.slice(-1))); $('rdResult').querySelector('.head').textContent = '지난번에 저장한 파일'; }
  $('rdProgress').hidden = true; $('rdReview').hidden = false; $('rdApply').hidden = false; $('rdKept').hidden = false; rdKept('');
  $('rdDraw').checked = false; $('rdPv').classList.remove('draw'); $('rdName').value = '';
  rdRender(); rdJump(); rdPreview();
}
/* 쪽 미리보기: 글자 가림(검정), 영역(도장·서명·얼굴·직접 그림) 켜고 끄기, 마우스로 그리기 */
// 이미지 순번(rdImgSeq)과 박스 순번(rdBoxSeq)을 분리해, 체크박스 토글(boxesOnly)이 진행 중인 쪽 이미지 요청을 취소하지 않게 한다.
let rdImgUrl = null, rdImgSeq = 0, rdBoxSeq = 0;
async function rdPreview(boxesOnly = false) {
  if (!rd?.pages) return;
  const n = rd.page;
  const boxSeq = ++rdBoxSeq;
  const imgSeq = boxesOnly ? rdImgSeq : ++rdImgSeq;
  $('rdPageInput').max = rd.pages;
  $('rdPageInput').value = n;
  $('rdPageNo').textContent = `/ ${rd.pages}쪽`;
  try {
    const pvReq = api('/api/redact/preview', { method: 'POST', body: JSON.stringify({ id: rd.id, page: n, items: rd.items.filter(i => i.on).map(i => i.text) }) });
    const [img, pv] = boxesOnly
      ? [null, await pvReq]
      : await Promise.all([
          fetch(`/api/redact/page?id=${rd.id}&n=${n}`, { headers: localAiHeaders() }).then(r => r.blob()),
          pvReq
        ]);
    if (rd.page !== n) return;  // 그사이 다른 쪽으로 넘어갔으면 버린다
    if (img && imgSeq === rdImgSeq) {
      if (rdImgUrl) URL.revokeObjectURL(rdImgUrl);
      rdImgUrl = URL.createObjectURL(img);
      $('rdPvImg').src = rdImgUrl;
    }
    if (boxSeq === rdBoxSeq) {
      rd.textBoxes = pv.boxes || [];
      rdLayer();
    }
  } catch (e) { $('rdPageNo').textContent = `${n}쪽 미리보기를 불러오지 못했어요`; }
}
const rdPct = b => `left:${b[0] * 100}%;top:${(1 - b[1] - b[3]) * 100}%;width:${b[2] * 100}%;height:${b[3] * 100}%`;
// 상자마다 단추(.rd-mask)를 두어 키보드로도 켜고 끈다. 이름표와 지우기 단추는 상자 위에 붙고, 쪽 맨 위 상자는 잘리지 않게 아래에 붙는다
function rdLayer() {
  const L = $('rdPvLayer'), act = document.activeElement;
  const was = L.contains(act) ? act.closest('[data-id]')?.dataset.id : null;
  L.innerHTML = '';
  (rd.textBoxes || []).forEach(b => { const d = document.createElement('div'); d.className = 't'; d.style.cssText = rdPct(b); L.appendChild(d); });
  const top = a => 1 - a.box[1] - a.box[3];
  // Tab 순서가 쪽을 읽는 순서(위에서 아래, 왼쪽에서 오른쪽)가 되게 놓는다
  rd.areas.filter(a => a.page === rd.page).sort((p, q) => top(p) - top(q) || p.box[0] - q.box[0]).forEach(a => {
    const own = a.kind === '직접 그림';
    const d = document.createElement('div');
    d.className = 'rd-area' + (top(a) < .02 ? ' flip' : '');
    d.dataset.id = a.id;
    d.style.cssText = rdPct(a.box);
    d.innerHTML = `<button type="button" class="rd-mask" aria-label="${esc(a.kind)} 가리기"${own ? ' title="화살표: 옮기기 · Shift+화살표: 크기 · Delete: 지우기 · Esc: 나가기"' : ''}></button><span class="rd-tag"><b></b>`
      + (own ? '<button type="button" class="rd-del" title="지우기 (Delete)" aria-label="직접 그린 상자 지우기">✕</button>' : '') + '</span>';
    const mask = d.querySelector('.rd-mask');
    const show = () => {
      d.classList.toggle('on', Boolean(a.on));
      mask.setAttribute('aria-pressed', String(Boolean(a.on)));
      d.querySelector('b').textContent = a.kind + (a.on ? '' : ' (안 가림)');
    };
    show();
    const del = byKey => {  // 키보드로 지우면 이웃 상자로 초점을 옮긴다. 마우스로 지울 때는 화면이 움직이지 않게 초점을 놓는다
      const rows = [...L.querySelectorAll('[data-id]')], i = rows.indexOf(d), near = rows[i + 1] || rows[i - 1];
      if (byKey) (near ? near.querySelector('.rd-mask') : $('rdDraw')).focus(); else document.activeElement?.blur();
      rd.areas = rd.areas.filter(x => x !== a);
      rdLayer(); rdJump(); rdTouch();
    };
    d.onmousedown = e => e.stopPropagation();  // 상자 위에서는 새로 그리기를 시작하지 않는다
    d.onclick = e => {
      e.stopPropagation();
      if (e.target.closest('.rd-del')) return del(e.detail === 0);
      a.on = !a.on; show(); rdJump(); rdTouch();
      if (e.detail) document.activeElement?.blur();  // 마우스로 누른 뒤의 ←·→는 상자 옮기기가 아니라 쪽 넘기기다
    };
    d.onkeydown = e => {
      if (!own || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); del(true); return; }
      if (e.key === 'Escape') { e.preventDefault(); $('rdAddBox').focus(); return; }  // 창이 닫혀 넣은 상자를 잃지 않게 상자에서만 빠져나온다
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!dir) return;
      e.preventDefault(); e.stopPropagation();  // 쪽 넘기기로 이어지지 않게
      rdNudge(a, dir[0] * (e.repeat ? 12 : 3), dir[1] * (e.repeat ? 12 : 3), e.shiftKey); rdTouch();
      d.style.cssText = rdPct(a.box);
      d.classList.toggle('flip', top(a) < .02);
      d.scrollIntoView({ block: 'nearest' });
    };
    L.appendChild(d);
  });
  // 쓰던 상자가 남아 있으면 그대로, 다른 쪽으로 넘어갔으면 쪽 단추로 초점을 둔다(안 보이는 상자를 모르고 끄지 않게)
  if (was != null) {
    const same = [...L.querySelectorAll('[data-id]')].find(d => d.dataset.id === was);
    (same ? same.querySelector('.rd-mask') : $('rdNext')).focus({ preventScroll: true });
  }
}
// 직접 넣은 상자를 화면 기준 dx·dy 픽셀만큼 옮긴다. size 면 왼쪽 위를 그대로 두고 크기를 바꾼다. 쪽 밖으로 나가거나 안 보일 만큼 작아지지 않는다
function rdNudge(a, dx, dy, size) {
  const r = $('rdPvLayer').getBoundingClientRect();
  if (!r.width || !r.height) return;
  const lim = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  let [x, y, w, h] = a.box, t = 1 - y - h;  // 저장 좌표는 아래에서 위로, 화면은 위에서 아래로 잰다
  if (size) { w = lim(w + dx / r.width, .01, 1 - x); h = lim(h + dy / r.height, .008, 1 - t); }
  else { x = lim(x + dx / r.width, 0, 1 - w); t = lim(t + dy / r.height, 0, 1 - h); }
  a.box = [x, 1 - t - h, w, h];
}
// 지금 화면에 보이는 쪽 가운데에 상자를 하나 넣고 초점을 둔다(키보드로 그리기)
$('rdAddBox').onclick = () => {
  const r = $('rdPvLayer').getBoundingClientRect();
  if (!rd?.pages || !r.height) return;
  const lo = Math.max(r.top, $('redactForm').querySelector('h2').getBoundingClientRect().bottom);
  const hi = Math.min(r.bottom, $('redactForm').querySelector('.dlg-actions').getBoundingClientRect().top);
  const w = .2, h = .03, x = .4;
  let t = hi - lo > 40 ? ((lo + hi) / 2 - r.top) / r.height - h / 2 : .1;
  t = Math.min(1 - h, Math.max(0, t));
  const taken = () => rd.areas.some(a => a.page === rd.page && Math.abs(a.box[0] - x) < .02 && Math.abs(1 - a.box[1] - a.box[3] - t) < .02);
  for (let i = 0; i < 30 && taken(); i++) t = t + h + .01 > 1 - h ? 0 : t + h + .01;  // 먼저 넣은 상자와 겹치지 않게 아래로
  const id = 'm' + Date.now();
  rd.areas.push({ id, page: rd.page, box: [x, 1 - t - h, w, h], kind: '직접 그림', on: true });
  rdLayer(); rdJump(); rdTouch();
  $('rdPvLayer').querySelector(`[data-id="${id}"] .rd-mask`).focus();
};
function rdJump() {  // 자동으로 찾은 영역이 있는 쪽으로 바로 가기
  const box = $('rdJump');
  box.innerHTML = '';
  const kinds = {};
  rd.areas.forEach(a => { (kinds[a.kind] = kinds[a.kind] || []).push(a); });
  Object.entries(kinds).forEach(([k, list]) => {
    const pages = [...new Set(list.map(a => a.page))];
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = `${k} ${list.filter(a => a.on).length}/${list.length}`;
    b.title = pages.map(p => p + '쪽').join(', ') + ' — 누르면 다음 쪽으로';
    b.onclick = () => { const nx = pages.find(p => p > rd.page) || pages[0]; rd.page = nx; rdPreview(); };
    box.appendChild(b);
  });
}
$('rdPrev').onclick = () => { if (rd && rd.page > 1) { rd.page--; rdPreview(); } };
$('rdNext').onclick = () => { if (rd && rd.page < rd.pages) { rd.page++; rdPreview(); } };
$('rdPageInput').addEventListener('change', () => {
  if (!rd?.pages) return;
  const v = Math.max(1, Math.min(rd.pages, parseInt($('rdPageInput').value, 10) || 1));
  if (v !== rd.page) { rd.page = v; rdPreview(); } else $('rdPageInput').value = rd.page;
});
$('rdPageInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('rdPageInput').dispatchEvent(new Event('change')); } });
$('rdDraw').onchange = e => $('rdPv').classList.toggle('draw', e.target.checked);
(() => {
  let start = null, ghost = null;
  const pos = e => { const r = $('rdPvLayer').getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; };
  $('rdPvLayer').addEventListener('mousedown', e => {
    if (!$('rdDraw').checked) return;
    e.preventDefault(); start = pos(e);
    ghost = document.createElement('div'); ghost.className = 'ghost'; $('rdPvLayer').appendChild(ghost);
  });
  window.addEventListener('mousemove', e => {
    if (!start) return;
    const p = pos(e);
    ghost.style.cssText = `left:${Math.min(start[0], p[0]) * 100}%;top:${Math.min(start[1], p[1]) * 100}%;width:${Math.abs(p[0] - start[0]) * 100}%;height:${Math.abs(p[1] - start[1]) * 100}%`;
  });
  window.addEventListener('mouseup', e => {
    if (!start) return;
    const p = pos(e), x = Math.min(start[0], p[0]), top = Math.min(start[1], p[1]), w = Math.abs(p[0] - start[0]), h = Math.abs(p[1] - start[1]);
    start = null; ghost?.remove();
    if (w < 0.005 || h < 0.003) return;  // 클릭만 한 경우
    rd.areas.push({ id: 'm' + Date.now(), page: rd.page, box: [x, 1 - top - h, w, h], kind: '직접 그림', on: true });
    rdLayer(); rdJump(); rdTouch();
  });
})();

function rdUpdateSummary() {
  const on = rd.items.filter(i => i.on).length;
  $('rdSummary').innerHTML = `<b>${esc(rd.name)}</b> · ${rd.pages}쪽에서 개인정보 후보 <b>${rd.items.length}개</b>를 찾았어요. 체크된 항목을 모든 쪽에서 가려요(지금 ${on}개). 개인정보가 아닌데 잡힌 것은 체크를 빼고, 빠진 것은 아래에 직접 추가하세요.`;
}
function rdRender() {
  rdUpdateSummary();
  const box = $('rdList');
  box.innerHTML = '';
  if (!rd.items.length) box.innerHTML = '<div class="none">찾은 항목이 없어요. 아래에 직접 추가하세요.</div>';
  const kinds = [...new Set(rd.items.map(i => i.kind))].sort((a, b) => RD_ORDER.indexOf(a) - RD_ORDER.indexOf(b));
  kinds.forEach(k => {
    const g = document.createElement('div');
    g.className = 'rd-group';
    g.innerHTML = `<h4>${esc(k)}</h4>`;
    rd.items.filter(i => i.kind === k).forEach(it => {
      const row = document.createElement('label');
      row.className = 'rd-row' + (it.on ? '' : ' off');
      row.innerHTML = '<input type="checkbox"><span></span><small></small>';
      row.children[0].checked = it.on;
      // 체크 토글 시 전체 목록·쪽 이미지를 다시 불러오지 않고 해당 줄과 가림 상자만 갱신한다
      row.children[0].onchange = e => { it.on = e.target.checked; row.classList.toggle('off', !it.on); rdUpdateSummary(); rdPreview(true); rdTouch(); };
      row.children[1].textContent = it.text;
      if (it.note) row.children[1].insertAdjacentHTML('beforeend', `<em>${esc(it.note)}</em>`);
      row.children[2].textContent = it.note && !it.count ? '자동으로 못 가려요' : it.count ? `${it.count}곳 · ${it.pages.length > 4 ? it.pages.slice(0, 4).join(', ') + '… ' : it.pages.join(', ')}쪽` : '저장할 때 찾아요';
      g.appendChild(row);
    });
    box.appendChild(g);
  });
}
$('rdAdd').onclick = () => {
  const t = $('rdAddText').value.trim();
  if (!t || !rd) return;
  const hit = rd.items.find(i => i.text === t);
  if (hit) hit.on = true; else rd.items.push({ text: t, kind: '직접 추가', count: 0, pages: [], on: true });
  $('rdAddText').value = ''; rdRender(); rdPreview(true); rdTouch();
};
$('rdAddText').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('rdAdd').click(); } });
$('rdApply').onclick = async () => {
  const items = rd.items.filter(i => i.on).map(i => i.text);
  if (!items.length && !rd.areas.some(a => a.on) && !confirm('가릴 항목이 없어요. 그래도 저장할까요?')) return;
  const btn = $('rdApply');
  btn.disabled = true; btn.textContent = '가리는 중…';
  try {
    await rdKeep();  // 늦게 도착한 '고르던 내용'이 저장 뒤 상태를 덮지 않게 먼저 끝낸다
    const p = project(current()?.projectId);
    const r = await api('/api/redact/apply', { method: 'POST', body: JSON.stringify({ id: rd.id, items, areas: rd.areas, folder: $('rdToFolder').checked ? p?.folder : null, name: $('rdName').value.trim(), owner: ownerOf() }) });
    if (r.error) throw new Error(r.error);
    const res = $('rdResult');
    res.hidden = false; res.innerHTML = '';
    const b = savedBox([r.file]);
    b.querySelector('.head').textContent = `✅ ${r.boxes}곳을 가려 저장했어요`;
    res.appendChild(b);
    if (!$('rdName').value.trim()) res.insertAdjacentHTML('beforeend', '<div class="field">파일 이름에도 사람 이름이 들어 있을 수 있어 원래 이름은 쓰지 않았어요.</div>');
    if (r.missing.length) res.insertAdjacentHTML('beforeend', `<div class="rd-warn">문서에서 찾지 못한 항목: ${r.missing.map(esc).join(', ')} — 문서에 적힌 그대로(띄어쓰기·하이픈 포함) 입력했는지 확인해 주세요.</div>`);
    res.insertAdjacentHTML('beforeend', '<div class="field">빠진 곳이 있으면 목록을 고치고 다시 저장하세요. 창을 닫아도 24시간 동안은 "최근 작업"에서 다시 열 수 있어요.</div>');
    res.scrollIntoView({ block: 'nearest' });
  } catch (e) { alert('저장하지 못했어요: ' + e.message); }
  finally { btn.disabled = false; btn.textContent = '가려서 PDF 저장'; }
};

/* ---------- 한글 파일로 저장 ---------- */
const xdlg = $('exportDlg');
let exporting = null, exportKind = 'hwpx';
const caseHolder = c => project(c?.projectId) || c;  // 사건 정보는 프로젝트(없으면 대화)에 기억
const canExport = m => { const tk = taskById(m.task); return tk?.export && !(byHand(m) && !m.parts?.length) && (m.parts || tk.export.startsWith('qa_') || tk.export === 'analysis'); };

// 사건번호·사건명을 대화(AI가 쓴 사건 개요 → 첨부 자료) → 같은 자료를 쓴 다른 대화 → 파일 이름 순으로 찾는다. 못 찾으면 빈칸
function guessCase(c, m) {
  const aiOf = x => x.messages.filter(y => y.role === 'assistant').flatMap(y => [y.content || '', ...(y.parts || []).map(p => p.text || '')]);
  const filesOf = x => x.messages.flatMap(y => (y.attachments || []).map(a => a.text || ''));
  const namesOf = x => x.messages.flatMap(y => (y.attachments || []).map(a => a.name));
  // 문답조서는 따로 연 대화에서 쓰는 경우가 많아, 같은 프로젝트이거나 같은 첨부 파일이 있는 다른 대화도 본다(목록이 최근 것부터라 그 순서대로)
  const mine = new Set(namesOf(c));
  const others = state.chats.filter(x => x !== c && ((c.projectId && x.projectId === c.projectId) || namesOf(x).some(n => mine.has(n))));
  const ai = [[m.content || '', ...(m.parts || []).map(p => p.text || '')], aiOf(c), ...others.map(aiOf)].flat();
  const files = [filesOf(c), ...others.map(filesOf), (project(c?.projectId) && projectCtx.id === c.projectId ? projectCtx.files.map(f => f.text || '') : [])].flat();
  const names = [...mine, ...(project(c?.projectId)?.files || [])];
  const pick = (re, texts) => { for (const t of texts) { const v = (t.match(re) || [])[1]; if (v && !/확인\s*필요|○○|00000000/.test(v)) return v.trim(); } return ''; };
  const NO = /사건\s*번호[\s:：|*]*(\d{8})(?!\d)/;  // 양식 표("사건번호 | 2026…")·줄바꿈도 허용
  return {
    caseNo: pick(NO, [...ai, ...files]) || pick(/(?:^|[^\d])(20\d{6})(?!\d)/, names),
    caseName: pick(/사건\s*명[\s|*]*[:：|][\s|*]*([^\n|]{4,80})/, [...ai, ...files]).replace(/[*_]+/g, '').trim()
  };
}

function openExport(m, kind = 'hwpx') {
  exporting = m; exportKind = kind;
  const c = current(), tk = taskById(m.task), ci = caseHolder(c)?.caseInfo || {};
  const inv = state.settings.investigator || {}, last = ci.qa?.[tk.export] || {};
  const qa = tk.export.startsWith('qa_');
  $('exTitle').textContent = `${taskName(tk.id)} → ${{ hwpx: '한글', word: '워드', pdf: 'PDF' }[kind]} 파일로 저장`;
  const guess = guessCase(c, m);
  // 사건명을 자료에서 못 찾으면 결과물의 첫 쟁점 이름으로 중립 가칭을 만든다(표지에 "○○○ 사건"이 남지 않게. 2026-12-21 실사용 결함)
  if (!ci.caseName && !guess.caseName) {
    const body = [m.content || '', ...(m.parts || []).map(x => x.text || '')].join('\n');
    const iss = [...body.matchAll(/^\s*(?:#{1,6}\s*(?:\[I\d+\]\s*)?|\[)\s*쟁점\s*\d+\s*[:：]\s*([^\]\n]{2,40})\]?\s*$/gm)].map(x => x[1].trim());
    const first = (iss[0] || '').replace(/^(?:\d{4}\s*\.\s*\d{1,2}\s*\.\s*\d{1,2}\s*\.?|\d{1,2}\s*월\s*\d{1,2}\s*일)\s*/, '').trim();
    if (first) guess.caseName = `${first} ${new Set(iss).size > 1 ? '등 ' : '관련 '}신고`;
  }
  $('exCaseNo').value = ci.caseNo || guess.caseNo;
  $('exCaseName').value = ci.caseName || guess.caseName;
  // 서버가 표지 자리표시(00000000·○○○ 사건)가 남으면 저장을 거부하므로, 그 양식은 저장 창에서 먼저 입력을 받는다
  $('exCaseNo').required = /^(?:qa_|report$|precheck$|reason$)/.test(tk.export);
  $('exCaseName').required = /^(?:qa_|report$|precheck$)/.test(tk.export);
  const auto = (!ci.caseNo && guess.caseNo) || (!ci.caseName && guess.caseName);
  $('exQaFields').hidden = !qa;
  $('exRoleWrap').hidden = tk.export !== 'qa_reporter';
  $('exPerson').value = last.person || '';
  $('exRole').value = last.role || '신고인';
  $('exDatetime').value = last.datetime || '';
  $('exRoom').value = last.room || '';
  $('exParticipant').value = last.participant || ci.participant || '';
  $('exInv').value = inv.name || ''; $('exTeam').value = inv.team || ''; $('exPhone').value = inv.phone || ''; $('exEmail').value = inv.email || '';
  const folder = project(c?.projectId)?.folder;
  $('exFolderWrap').hidden = !folder;
  $('exToFolder').checked = !!(folder && ci.toFolder);
  $('exNote').textContent = ({ word: '한글 파일을 먼저 만들고 워드로도 옮겨요. 두 파일이 모두 남아요. ', pdf: '한글 파일을 먼저 만든 뒤 인쇄 창을 열어요. ' }[kind] || '') + (auto ? '사건번호·사건명은 자료에서 자동으로 채웠어요. 맞는지 확인해 주세요. ' : '') + (tk.export === 'report' ? '조사결과보고서와 조사기록목록 두 파일이 만들어져요.' : tk.export === 'reason' ? '신고인용·피신고인용 이유문이 각각 파일로 만들어져요.' : tk.export === 'analysis' ? '분석 결과를 한글 파일로 저장해요. 표는 항목별 문단으로 바뀌어요.' : '');
  xdlg.showModal();
}

// 메시지의 단계별 결과를 양식 칸(slot)별 글로 나눈다
function exportPayload(m, tk) {
  const parts = m.parts || [{ title: tk.label, text: m.content }];
  if (tk.export.startsWith('qa_')) {
    const qa = [...parts].reverse().find(x => /```/.test(x.text)) || parts[parts.length - 1];
    const blocks = qa.text.match(/```[^\n]*\n[\s\S]*?```/g);
    return { text: blocks ? blocks.map(b => b.replace(/```[^\n]*\n?/g, '')).join('\n') : qa.text };
  }
  if (tk.export === 'analysis') return { text: m.content };
  if (tk.export === 'reason') return { parts: parts.map(x => ({ title: x.title, text: x.text.replace(/^■[^\n]*\n+/, '') })) };
  const slots = {};
  parts.forEach(x => {
    if (x.slot) slots[x.slot] = x.text;
    if (x.slots) {
      const chunks = x.text.split(/^\s*=+\s*(.+?)\s*=+\s*$/m);  // [앞, 이름1, 내용1, 이름2, 내용2 …]
      for (let i = 1; i < chunks.length; i += 2) {
        const hit = x.slots.find(([, label]) => chunks[i].replace(/\s/g, '').includes(label.replace(/\s/g, '')));
        if (hit) slots[hit[0]] = chunks[i + 1].trim();
      }
    }
  });
  return { slots };
}

$('exCancel').onclick = () => xdlg.close();
$('exportForm').onsubmit = async e => {
  e.preventDefault();
  const m = exporting, tk = taskById(m.task), c = current(), holder = caseHolder(c), p = project(c?.projectId);
  const v = id => $(id).value.trim();
  const ci = holder.caseInfo = { ...(holder.caseInfo || {}), caseNo: v('exCaseNo'), caseName: v('exCaseName'), toFolder: $('exToFolder').checked, participant: v('exParticipant') || holder.caseInfo?.participant };
  if (tk.export.startsWith('qa_')) {
    ci.qa = { ...(ci.qa || {}), [tk.export]: { person: v('exPerson'), role: $('exRole').value, datetime: v('exDatetime'), room: v('exRoom'), participant: v('exParticipant') } };
  }
  const inv = state.settings.investigator = { name: v('exInv'), team: v('exTeam'), phone: v('exPhone'), email: v('exEmail') };
  save();
  const meta = { caseNo: ci.caseNo, caseName: ci.caseName, investigator: inv.name, team: inv.team, phone: inv.phone, email: inv.email, ...(tk.export.startsWith('qa_') ? ci.qa[tk.export] : {}) };
  if (tk.export !== 'qa_reporter') delete meta.role;
  const btn = $('exSave');
  btn.disabled = true; btn.textContent = '만드는 중…';
  try {
    const sources = [...c.messages.flatMap(x => (x.attachments || []).map(a => a.name)), ...(p?.files || [])];  // 보고서의 [자료명]을 각주로 바꿀 때 맞춰 볼 이름
    const reqBody = { kind: tk.export, meta, sources, folder: ci.toFolder && p?.folder ? p.folder : null, owner: ownerOf(c), ...exportPayload(m, tk) };
    const r = await api('/api/export', { method: 'POST', body: JSON.stringify(reqBody) });
    if (r.error) { alert(r.error); return; }
    if (r.warnings?.length) alert('저장했어요. 다만 확인해 주세요.\n\n' + r.warnings.join('\n'));
    m.files = r.files; delete m.filesOld; delete m.record; delete m.approval;  // 예전 판이 남긴 승인 기록은 버린다
    if (!c.renamed) c.title = autoTitle(c);  // 사건번호를 넣었으면 제목에 반영
    save(); xdlg.close(); renderList(); renderMsgs();
    if (exportKind !== 'hwpx') savedBoxes.get(m)?.make(exportKind);
  } catch (err) { alert('저장 실패: ' + err.message); }
  finally { btn.disabled = false; btn.textContent = '저장'; }
};

function rowOf(m) {
  const el = addMessage(m);
  const row = el.closest('.row');
  row.remove();
  return row;
}

// 업무 대화는 "사건번호 업무명", 일반 대화는 첫마디. 같은 이름이 있으면 (2), (3)을 붙인다
function autoTitle(c, first) {
  const tk = taskOf(c), caseNo = caseHolder(c)?.caseInfo?.caseNo;
  const base = tk ? [caseNo, tk.label.replace(/^\S+\s/, '')].filter(Boolean).join(' ') : (first || '새 대화').slice(0, 30);
  const taken = new Set(state.chats.filter(x => x !== c && (x.projectId || '') === (c.projectId || '')).map(x => x.title));
  let t = base, n = 2;
  while (taken.has(t)) t = `${base} (${n++})`;
  return t;
}
function newChat() {
  const c = { id: uid(), title: '새 대화', projectId: projectSel || null, task: taskSel || null, messages: [] };
  state.chats.unshift(c); currentId = c.id; save(); renderList(); renderMsgs();
}

// 조사 업무 대화는 정확한 14B, 일반 대화는 빠른 8B를 기본으로 쓰고, 고른 모델은 각각 기억한다
// 설치된 것 중 앞쪽을 기본으로(맥: 26B, 윈도우 16GB PC: 12B)
const PREFERRED = ['gemma4:26b-a4b-it-qat', 'gemma4:12b-it-qat', 'qwen3.5:9b', 'qwen3:14b', 'qwen3:8b'];
let DEFAULT_MODEL = PREFERRED[0];
const modelKey = () => (current() ? taskOf(current()) : taskById(taskSel)) ? 'taskModel' : 'model';
function applyModel() {
  // 2026-10-30 비교 시험: gemma4 26B(MoE)가 qwen3 14B보다 질문·보고서 품질이 낫고 3배 빨라 업무·일반 대화 모두 기본값으로
  if (pref('modelV2') !== '1') { pref('model', DEFAULT_MODEL); pref('taskModel', DEFAULT_MODEL); pref('modelV2', '1'); }
  const have = [...$('model').options].map(o => o.value);
  DEFAULT_MODEL = PREFERRED.find(m => have.includes(m)) || have[0] || PREFERRED[0];
  const want = have.includes(pref(modelKey())) ? pref(modelKey()) : DEFAULT_MODEL;
  if ([...$('model').options].some(o => o.value === want)) $('model').value = want;
}

async function refreshEngineBadge() {
  const b = $('engineBadge');
  try {
    const r = await fetch(OLLAMA + '/api/ps');
    const { models = [] } = await r.json();
    if (!models.length) {
      b.innerHTML = '<span class="local-dot"></span><span>로컬 전용 · 대기</span>';
      b.title = '모든 처리는 이 PC 안에서만 실행됩니다. 첫 질문 시 모델이 메모리에 올라옵니다.';
      return;
    }
    const m = models[0];
    const gb = m.size ? (m.size / 1e9).toFixed(1) + 'GB' : '';
    const vram = m.size_vram ? Math.round((m.size_vram / (m.size || m.size_vram)) * 100) : 0;
    const hw = vram >= 90 ? 'GPU' : vram > 0 ? `GPU ${vram}%` : 'CPU';
    b.innerHTML = `<span class="local-dot"></span><span>로컬 전용${gb ? ` · ${gb} ${hw}` : ''}</span>`;
    b.title = `현재 메모리에 올라온 모델: ${m.name} (${gb}, ${hw}, 컨텍스트 ${CTX.toLocaleString()}토큰)\n누르면 상태를 새로고침해요.`;
  } catch {
    b.innerHTML = '<span class="local-dot"></span><span>로컬 전용</span>';
    b.title = '이 PC 안에서만 동작하는 로컬 AI입니다. (Ollama 상태를 확인하려면 눌러 주세요)';
  }
}
$('engineBadge').onclick = () => { checkServer(); refreshEngineBadge(); };

function updateRegsBadge(n) {
  REGS_COUNT = n;
  $('openRegs').innerHTML = '<span>규정 보관함</span>' + (n ? `<span class="nav-meta">${n}건</span>` : '');
}

function updateTplBadge() {
  const n = Object.keys(CUSTOM_TEMPLATES || {}).length;
  const btn = $('openTemplates');
  if (btn) btn.innerHTML = '<span>양식 보관함</span>' + (n ? `<span class="nav-meta">${n}건</span>` : '');
}

function applyTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('themeBtn').innerHTML = dark ? ICO_SUN : ICO_MOON;
  $('themeBtn').title = dark ? '라이트 모드로 전환' : '다크 모드로 전환';
  $('themeBtn').setAttribute('aria-label', $('themeBtn').title);
}
function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  pref('theme', next);
  applyTheme(next);
}
applyTheme(pref('theme') || 'light');
$('themeBtn').onclick = toggleTheme;
function openGuide() {
  const pill = $('guideCtxPill');
  if (pill) {
    pill.textContent = `기억 한도 ${CTX.toLocaleString()}토큰`;
    $('guideRoom').textContent = [['report', '조사결과보고서'], ['qa_respondent', '피신고인 문답'], ['record_qa', '기록 질의']].map(([id, name]) => `${name} 약 ${roundChars(rawCapacity(taskById(id)))}`).join(' · ');
  }
  $('guideDlg').showModal();
}
if ($('openGuide')) $('openGuide').onclick = openGuide;
if ($('guideClose')) $('guideClose').onclick = () => $('guideDlg').close();

async function checkServer() {
  try {
    const r = await fetch(OLLAMA + '/api/tags');
    const { models } = await r.json();
    // 이미지 AI(-vl)는 첨부 이미지를 읽을 때만 서버가 쓴다 → 대화 모델 목록에서 뺀다
    $('model').innerHTML = models.filter(m => !/-vl\b/.test(m.name)).map(m => `<option>${esc(m.name)}</option>`).join('');
    applyModel();
    setStatus(models.length ? '● 서버 연결됨' : '설치된 모델이 없어요', !models.length);
    refreshEngineBadge();
  } catch {
    setStatus('AI 엔진이 꺼져 있어요', true);
    $('status').title = 'AI 엔진(Ollama)이 꺼져 있어요. 조감도를 다시 켜거나 launch.sh(윈도우는 실행 파일)를 실행하세요';
    refreshEngineBadge();
  }
}

function applySideCollapsed(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', !!collapsed);
  pref('sideCollapsed', collapsed ? '1' : '0');
}
if (pref('sideCollapsed') === '1') document.body.classList.add('sidebar-collapsed');
function toggleSidebar(open) {
  if (window.innerWidth > 820) {
    const collapsed = open === undefined ? !document.body.classList.contains('sidebar-collapsed') : !open;
    applySideCollapsed(collapsed);
    return;
  }
  const on = open === undefined ? !$('sidebar').classList.contains('open') : !!open;
  $('sidebar').classList.toggle('open', on);
  $('sideOverlay').classList.toggle('on', on);
}
$('sideCollapseBtn').onclick = () => applySideCollapsed(true);
$('menuBtn').onclick = () => toggleSidebar(window.innerWidth > 820 ? true : undefined);
$('sideOverlay').onclick = () => toggleSidebar(false);
$('sidebar').addEventListener('click', e => {
  if (window.innerWidth <= 820 && e.target.closest('.chat-item, #brandHome, #newChat, .case-open, #openRegs, #openTemplates, #openGuide, #openSettings')) toggleSidebar(false);
});

function goHome() {
  dropCarried();
  currentId = null; taskSel = ''; homeView = '';
  $('task').value = '';
  renderList();
  renderMsgs();
}
$('brandHome').onclick = () => goHome();
$('newChat').onclick = () => { goHome(); $('input').focus(); };
window.addEventListener('beforeunload', e => { if (controller) e.preventDefault(); });  // 작성 중에 닫으려 하면 확인
$('model').onchange = () => pref(modelKey(), $('model').value);
$('form').onsubmit = e => {
  e.preventDefault();
  if (controller) {
    if (live?.chatId === currentId) controller.abort();
    else alert(`"${state.chats.find(x => x.id === live?.chatId)?.title || '다른 대화'}"에서 작성 중이에요. 끝난 뒤에 보내 주세요. 중지하려면 그 대화에서 [중지]를 누르세요.`);
    return;
  }
  let text = $('input').value.trim();
  const defPrompt = defaultTaskPrompt();
  if (!text) {
    if (defPrompt && (pending.some(a => a.text) || project(projectSel)?.files?.length)) {
      text = defPrompt;
    } else if (!pending.some(a => a.text)) {
      if (defPrompt) text = defPrompt;
      else return;
    }
  } else if (defPrompt && !/(작성|분석|문답조서|보고서|이유문|초안|만들어)/.test(text)) {
    text = `${defPrompt}\n추가 요청: ${text}`;
  }
  $('input').value = ''; $('input').style.height = 'auto';
  send(text);
};
$('input').addEventListener('keydown', e => {
  if (e.key === 'Tab' && !e.shiftKey && !e.isComposing && !$('input').value.trim()) {
    const defPrompt = defaultTaskPrompt();
    if (defPrompt) {
      e.preventDefault();
      $('input').value = defPrompt + ' ';
      $('input').dispatchEvent(new Event('input'));
      return;
    }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); }
});
$('input').addEventListener('input', e => { e.target.style.height = 'auto'; e.target.style.height = e.target.scrollHeight + 'px'; });
// 캡처 이미지 바로 붙여넣기(Ctrl+V / Cmd+V) → 첨부 파일로 자동 인식
$('input').addEventListener('paste', e => {
  const items = [...(e.clipboardData?.items || [])];
  const imgs = items.filter(it => it.kind === 'file' && it.type.startsWith('image/')).map(it => it.getAsFile()).filter(Boolean);
  if (!imgs.length) return;
  e.preventDefault();
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  const named = imgs.map((f, idx) => new File([f], f.name && f.name !== 'image.png' ? f.name : `붙여넣기_${stamp}${imgs.length > 1 ? '_' + (idx + 1) : ''}.png`, { type: f.type || 'image/png' }));
  addFiles(named);
});
// 전역 단축키: Cmd/Ctrl+K 대화 검색, Alt+N 새 대화, 개인정보 가리기 창에서 ←/→ 쪽 이동
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
    e.preventDefault();
    toggleSidebar();
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (window.innerWidth > 820 && document.body.classList.contains('sidebar-collapsed')) applySideCollapsed(false);
    $('chatSearch').focus(); $('chatSearch').select();
  } else if (e.altKey && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    goHome(); $('input').focus();
  } else if (rddlg.open && rd?.pages && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) {
    if (e.key === 'ArrowLeft' && rd.page > 1) { e.preventDefault(); rd.page--; rdPreview(); }
    else if (e.key === 'ArrowRight' && rd.page < rd.pages) { e.preventDefault(); rd.page++; rdPreview(); }
  }
});

let HOME = '';
// 서버가 기록 파일을 고쳐 읽었을 때 알릴 말. true 는 백업으로 되돌린 경우(일부만 빠짐),
// "empty" 는 백업도 못 써서 빈 기록으로 새로 시작한 경우(전부 빠짐)라 말을 나눈다.
// 그 밖의 값은 알리지 않는다.
function stateRecoveredMessage(v) {
  if (v === true) return '기록 파일에 문제가 있어 직전 저장본으로 되돌렸어요. 마지막 작업 일부가 빠졌을 수 있어요.';
  if (v === 'empty') return '기록 파일이 망가졌고 직전 저장본도 쓸 수 없어서 빈 기록으로 새로 시작했어요. 이전 대화는 보이지 않아요. 망가진 파일은 data 폴더에 "state.corrupt-날짜.json" 이름으로 따로 보관해 두었어요.';
  return '';
}
$('stateDlg').addEventListener('cancel', e => e.preventDefault());
$('stateRetry').onclick = init;
async function init() {
  if (initBusy || stateLoaded) return;
  initBusy = true;
  if (!$('stateDlg').open) $('stateDlg').showModal();
  $('stateRetry').disabled = true;
  $('stateMessage').textContent = '대화 기록을 불러오는 중이에요. 잠시만 기다려 주세요.';
  let recovered = null;
  try {
    const loaded = await api('/api/state');
    if (!loaded || Array.isArray(loaded) || !Array.isArray(loaded.projects) || !Array.isArray(loaded.chats)) throw new Error();
    recovered = loaded._stateRecovered ?? null;
    delete loaded._stateRecovered;
    state = loaded;
    stateLoaded = true;
  } catch {
    $('stateMessage').textContent = '대화 기록을 불러오지 못했어요. 기록을 지키려고 저장을 멈췄어요. 저장 장치 연결을 확인한 뒤 다시 시도해 주세요.';
    $('stateRetry').disabled = false;
    initBusy = false;
    return;
  }
  state.settings = state.settings || {};
  // 예전 업무 대화 제목(첫마디)을 "사건번호 업무명"으로 한 번 바꾼다(직접 바꾼 제목은 그대로)
  if (!state.settings.titlesV2) {
    [...state.chats].reverse().forEach(c => { if (c.task && !c.renamed) c.title = autoTitle(c); });
    state.settings.titlesV2 = true; save();
  }
  try { HOME = (await api('/api/home')).home; } catch {}
  try { const cf = await api('/api/config'); if (cf.ctx) { CTX = cf.ctx; CTX_KNOWN = true; } THREADS = cf.threads || 0; SKILLS = cf.skills || null; if (cf.engine) ENGINE = cf.engine; if (cf.agency) { AGENCY = { ...AGENCY, ...cf.agency }; if (cf.agency.default_persona) { DEFAULT_PERSONA = cf.agency.default_persona; DEFAULT_CHAR.persona = DEFAULT_PERSONA; } if (cf.agency.default_bot_name) DEFAULT_CHAR.name = cf.agency.default_bot_name; } $('meter').title = `모델이 한 번에 기억할 수 있는 양(${CTX.toLocaleString()}토큰) 중 현재 대화가 차지하는 양(추정)`; if (typeof cf.regsCount === 'number') updateRegsBadge(cf.regsCount); if (cf.customTemplates) { CUSTOM_TEMPLATES = cf.customTemplates; updateTplBadge(); } if (cf.hwpImportSupported && cf.hwpImportSupported.supported === false) { window.HWP_IMPORT_OK = false; if ($('tplFile')) $('tplFile').accept = '.hwpx'; if ($('tplDlgTitle')) $('tplDlgTitle').textContent = '내 기관 양식 보관함 (HWPX)'; if ($('tplDlgNote')) $('tplDlgNote').innerHTML = '우리 기관의 빈 <b>.hwpx</b> 서식을 한 번만 올려두면, AI가 최초 1회 표 칸(사건번호·사건명·작성일)과 본문 삽입 위치·목차를 인식해 저장합니다. (구형 .hwp는 한글에서 <b>다른 이름으로 저장 → HWPX</b> 후 등록해 주세요.)'; } else { window.HWP_IMPORT_OK = true; } } catch {}
  try { REG_NAMES = ((await api('/api/regs')).regs || []).map(x => x.name).filter(Boolean); } catch {}
  // 예전 버전(브라우저 저장)의 대화를 SSD로 옮긴다(손상 복구 직후 빈 기록일 때는 옛 대화를 덮어쓰지 않는다)
  if (!state.chats.length && !recovered) {
    let old = [];
    try { old = JSON.parse(localStorage.getItem('chats') || '[]'); } catch {}
    if (old.length) { state.chats = old.map(c => ({ ...c, projectId: null })); save(); }
  }
  projectSel = pref('project') || '';
  if (projectSel && !project(projectSel)) projectSel = '';
  currentId = null;
  renderBrand();
  renderTaskSelect();
  switchProject();
  checkServer();
  loadTools();
  $('stateDlg').close();
  initBusy = false;
  const recoveredMsg = stateRecoveredMessage(recovered);
  if (recoveredMsg) alert(recoveredMsg);
  $('input').focus();
}
init();
