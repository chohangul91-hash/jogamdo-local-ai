// 화면 시험(scripts/test_screen.mjs)용 작은 가짜 브라우저. 외부 패키지 없이 web/index.html 과 web/*.js 를 그대로 불러와 돌린다.
// 화면 코드가 실제로 쓰는 기능만 흉내 낸다(그리기·배치 없음). 모르는 선택자는 조용히 넘기지 않고 오류를 낸다.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));
const RAW = new Set(['script', 'style', 'textarea', 'title']);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => s.replace(/&(#x?[\da-f]+|\w+);/gi, (m, e) => (e[0] === '#'
  ? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m));
const escText = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

class FakeEvent {
  constructor(type, init = {}) { Object.assign(this, init); this.type = type; this.defaultPrevented = false; this.stopped = false; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  stopImmediatePropagation() { this.stopped = true; }
}
class Target {
  addEventListener(type, fn) { ((this._ev ??= {})[type] ??= []).push(fn); }
  removeEventListener(type, fn) { if (this._ev?.[type]) this._ev[type] = this._ev[type].filter(f => f !== fn); }
  dispatchEvent(ev) {
    ev.target ??= this;
    for (let n = this; n && !ev.stopped; n = n.parentNode || (n === this.ownerDocument ? null : n.ownerDocument)) {
      ev.currentTarget = n;
      if (typeof n['on' + ev.type] === 'function') n['on' + ev.type](ev);
      for (const fn of [...(n._ev?.[ev.type] || [])]) fn.call(n, ev);
    }
    return !ev.defaultPrevented;
  }
}
class Node extends Target {
  constructor(doc) { super(); this.ownerDocument = doc; this.childNodes = []; this.parentNode = null; }
  get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes.at(-1) || null; }
  _sib(d, elOnly) {
    const list = elOnly ? this.parentNode?.children : this.parentNode?.childNodes;
    return list ? list[list.indexOf(this) + d] || null : null;
  }
  get nextSibling() { return this._sib(1); }
  get previousSibling() { return this._sib(-1); }
  get nextElementSibling() { return this._sib(1, true); }
  get previousElementSibling() { return this._sib(-1, true); }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument; }
  remove() { if (this.parentNode) { const l = this.parentNode.childNodes; l.splice(l.indexOf(this), 1); this.parentNode = null; } }
  _insert(nodes, ref = null) {
    for (let n of nodes) {
      if (!(n instanceof Node)) n = new Text(this.ownerDocument, String(n));
      const moved = n instanceof Fragment ? [...n.childNodes] : [n];
      for (const x of moved) {
        x.remove(); x.parentNode = this;
        const i = ref ? this.childNodes.indexOf(ref) : -1;
        if (i < 0) this.childNodes.push(x); else this.childNodes.splice(i, 0, x);
      }
    }
  }
  appendChild(n) { this._insert([n]); return n; }
  append(...n) { this._insert(n); }
  prepend(...n) { this._insert(n, this.firstChild); }
  insertBefore(n, ref) { this._insert([n], ref); return n; }
  removeChild(n) { n.remove(); return n; }
  replaceChildren(...n) { this.childNodes.slice().forEach(x => x.remove()); this._insert(n); }
  replaceWith(...n) { const p = this.parentNode, ref = this.nextSibling; this.remove(); p._insert(n, ref); }
  before(...n) { this.parentNode._insert(n, this); }
  after(...n) { this.parentNode._insert(n, this.nextSibling); }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  get children() { return this.childNodes.filter(x => x instanceof Element); }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children.at(-1) || null; }
  get textContent() { return this.childNodes.map(x => x.textContent).join(''); }
  set textContent(v) { this.replaceChildren(); if (v != null && String(v)) this.appendChild(new Text(this.ownerDocument, String(v))); }
  *_walk() { for (const c of this.childNodes) if (c instanceof Element) { yield c; yield* c._walk(); } }
  querySelectorAll(sel) { const s = compile(sel); return [...this._walk()].filter(e => s(e)); }
  querySelector(sel) { const s = compile(sel); for (const e of this._walk()) if (s(e)) return e; return null; }
}
class Text extends Node {
  constructor(doc, t) { super(doc); this.data = t; }
  get nodeType() { return 3; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
  get nodeValue() { return this.data; }
  set nodeValue(v) { this.data = String(v); }
  get _html() { return escText(this.data); }
}
class Fragment extends Node { get nodeType() { return 11; } }

const camel = k => k.replace(/-(\w)/g, (_, c) => c.toUpperCase());
const kebab = k => k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
class Element extends Node {
  constructor(doc, tag) {
    super(doc);
    this.tagName = tag.toUpperCase(); this.attrs = new Map();
    this.style = { setProperty(k, v) { this[camel(k)] = v; }, removeProperty(k) { delete this[camel(k)]; }, getPropertyValue(k) { return this[camel(k)] || ''; } };
    const el = this;
    this.dataset = new Proxy({}, {
      get: (_, k) => (typeof k === 'string' ? el.attrs.get('data-' + kebab(k)) : undefined),
      set: (_, k, v) => { el.attrs.set('data-' + kebab(k), String(v)); return true; },
      deleteProperty: (_, k) => { el.attrs.delete('data-' + kebab(k)); return true; },
      has: (_, k) => el.attrs.has('data-' + kebab(k)),
    });
    this.classList = {
      _get: () => (el.attrs.get('class') || '').split(/\s+/).filter(Boolean),
      _set: l => el.attrs.set('class', [...new Set(l)].join(' ')),
      contains(c) { return this._get().includes(c); },
      add(...c) { this._set([...this._get(), ...c]); },
      remove(...c) { this._set(this._get().filter(x => !c.includes(x))); },
      toggle(c, on = !this.contains(c)) { if (on) this.add(c); else this.remove(c); return on; },
    };
    this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0; this.offsetWidth = 0; this.offsetHeight = 0;
  }
  get nodeType() { return 1; }
  get localName() { return this.tagName.toLowerCase(); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  removeAttribute(k) { this.attrs.delete(k); }
  hasAttribute(k) { return this.attrs.has(k); }
  toggleAttribute(k, on = !this.attrs.has(k)) { if (on) this.attrs.set(k, ''); else this.attrs.delete(k); return on; }
  get options() { return this.querySelectorAll('option'); }
  get value() {
    if (this.tagName === 'SELECT') return (this.options.find(o => o._sel) || this.options.find(o => o.attrs.has('selected')) || this.options[0])?.value ?? '';
    if (this.tagName === 'OPTION') return this.attrs.get('value') ?? this.textContent;
    if (this.tagName === 'TEXTAREA') return this._value ?? this.textContent;
    return this._value ?? this.attrs.get('value') ?? (/^(checkbox|radio)$/.test(this.type) ? 'on' : '');
  }
  set value(v) {
    if (this.tagName === 'SELECT') this.options.forEach(o => { o._sel = o.value === String(v); });
    else if (this.tagName === 'OPTION' || this.tagName === 'BUTTON') this.attrs.set('value', String(v));
    else this._value = String(v ?? '');
  }
  get selectedOptions() { return this.options.filter(o => o.value === this.value); }
  get checked() { return this._checked ?? this.attrs.has('checked'); }
  set checked(v) { this._checked = !!v; }
  get outerHTML() { return this._html; }
  get _html() {
    const t = this.localName, a = [...this.attrs].map(([k, v]) => ` ${k}="${escText(v).replace(/"/g, '&quot;')}"`).join('');
    return `<${t}${a}>` + (VOID.has(t) ? '' : this.innerHTML + `</${t}>`);
  }
  get innerHTML() { return RAW.has(this.localName) ? this.textContent : this.childNodes.map(x => x._html).join(''); }
  set innerHTML(v) { this.replaceChildren(); parseInto(this, String(v ?? '')); }
  insertAdjacentHTML(pos, html) {
    const f = new Fragment(this.ownerDocument); parseInto(f, html); this.insertAdjacentElement(pos, f);
  }
  insertAdjacentElement(pos, n) {
    ({ beforebegin: () => this.before(n), afterbegin: () => this.prepend(n), beforeend: () => this.append(n), afterend: () => this.after(n) })[pos]();
    return n;
  }
  matches(sel) { return compile(sel)(this); }
  closest(sel) { const s = compile(sel); for (let n = this; n instanceof Element; n = n.parentNode) if (s(n)) return n; return null; }
  click() {
    if (this.disabled) return;  // 잠긴 단추는 눌러도 아무 일이 없다(브라우저와 같음)
    if (this.tagName === 'INPUT' && this.type === 'checkbox') this.checked = !this.checked;
    this.dispatchEvent(new FakeEvent('click'));
  }
  focus() { this.ownerDocument.activeElement = this; }
  blur() {}
  select() {}
  scrollIntoView() {}
  scrollTo() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; }
  showModal() { this.open = true; }
  show() { this.open = true; }
  close() { if (this.open) { this.open = false; this.dispatchEvent(new FakeEvent('close')); } }
}
for (const k of ['id', 'type', 'title', 'name', 'href', 'src', 'placeholder', 'download', 'role']) {
  Object.defineProperty(Element.prototype, k, { get() { return this.attrs.get(k) ?? ''; }, set(v) { this.attrs.set(k, String(v)); } });
}
Object.defineProperty(Element.prototype, 'className', { get() { return this.attrs.get('class') ?? ''; }, set(v) { this.attrs.set('class', String(v)); } });
for (const k of ['hidden', 'disabled', 'open', 'selected', 'multiple', 'readonly', 'required']) {
  Object.defineProperty(Element.prototype, k, { get() { return this.attrs.has(k); }, set(v) { if (v) this.attrs.set(k, ''); else this.attrs.delete(k); } });
}

const compiled = new Map();
function compile(sel) {
  if (compiled.has(sel)) return compiled.get(sel);
  const groups = String(sel).split(',').map(g => g.trim().split(/\s+/).map(part => {
    const tests = [];
    const rest = part.replace(/^[a-zA-Z][\w-]*|[#.][\w가-힣-]+|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]|:checked|\*/g, (m, k, a, b, c) => {
      if (m === '*') tests.push(() => true);
      else if (m === ':checked') tests.push(e => e.checked);
      else if (m[0] === '#') tests.push(e => e.id === m.slice(1));
      else if (m[0] === '.') tests.push(e => e.classList.contains(m.slice(1)));
      else if (m[0] === '[') { const v = a ?? b ?? c; tests.push(e => (v === undefined ? e.attrs.has(k) : e.attrs.get(k) === v)); }
      else tests.push(e => e.localName === m.toLowerCase());
      return '';
    });
    if (rest || !tests.length) throw new Error(`가짜 브라우저가 모르는 선택자: ${sel}`);
    return e => tests.every(t => t(e));
  }));
  const fn = el => groups.some(g => {
    if (!g.at(-1)(el)) return false;
    let i = g.length - 2;
    for (let n = el.parentNode; i >= 0 && n instanceof Element; n = n.parentNode) if (g[i](n)) i--;
    return i < 0;
  });
  compiled.set(sel, fn);
  return fn;
}

const TOKEN = /<!--[\s\S]*?-->|<!\w[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=>"'/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?|\s*\/)*)\s*>/g;
const ATTR = /([^\s=>"'/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
function parseInto(root, html) {
  const doc = root.ownerDocument || root;
  let cur = root, at = 0, m;
  const text = t => { if (t) cur.appendChild(new Text(doc, decode(t))); };
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(html))) {
    text(html.slice(at, m.index)); at = TOKEN.lastIndex;
    if (m[1]) {
      for (let n = cur; n && n !== root; n = n.parentNode) if (n.localName === m[1].toLowerCase()) { cur = n.parentNode; break; }
    } else if (m[2]) {
      const tag = m[2].toLowerCase(), el = new Element(doc, tag);
      for (const a of (m[3] || '').matchAll(ATTR)) el.attrs.set(a[1], decode(a[2] ?? a[3] ?? a[4] ?? ''));
      cur.appendChild(el);
      if (RAW.has(tag)) {
        const end = html.toLowerCase().indexOf('</' + tag, at), stop = end < 0 ? html.length : end;
        if (stop > at) el.appendChild(new Text(doc, /script|style/.test(tag) ? html.slice(at, stop) : decode(html.slice(at, stop))));
        at = end < 0 ? html.length : html.indexOf('>', end) + 1; TOKEN.lastIndex = at;
      } else if (!VOID.has(tag)) cur = el;
    }
  }
  text(html.slice(at));
}
class Document extends Node {
  constructor() { super(null); this.ownerDocument = this; this.title = ''; this.hidden = false; this.activeElement = null; }
  get nodeType() { return 9; }
  get documentElement() { return this.children[0]; }
  get body() { return this.querySelector('body'); }
  get head() { return this.querySelector('head'); }
  createElement(t) { return new Element(this, t); }
  createTextNode(t) { return new Text(this, String(t)); }
  createDocumentFragment() { return new Fragment(this); }
  getElementById(id) { for (const e of this._walk()) if (e.id === id) return e; return null; }
  createTreeWalker(root) {  // 화면 코드는 글자 노드(SHOW_TEXT)만 훑는다
    const list = []; (function go(n) { for (const c of n.childNodes) { if (c instanceof Text) list.push(c); else go(c); } })(root);
    let i = -1;
    return { currentNode: root, nextNode() { this.currentNode = list[++i] || null; return this.currentNode; } };
  }
}

// 화면을 연다. fetch(url, opts) 는 시험이 준다. 반환값 run(코드)은 화면 스크립트와 같은 자리에서 코드를 돌린다(const·let 도 보인다).
export function openScreen(root, { fetch, asks = {} }) {
  const doc = new Document();
  const html = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
  parseInto(doc, html);
  const store = new Map(), errors = [], said = [];
  const win = new Target();
  const ctx = vm.createContext({
    document: doc, console, fetch, AbortController, AbortSignal, TextDecoder, TextEncoder, Blob, URL, performance, structuredClone,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, Event: FakeEvent, Node, Element,
    NodeFilter: { SHOW_TEXT: 4 }, navigator: { platform: 'Win32', clipboard: { writeText: async () => {} } },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    innerWidth: 1200, innerHeight: 800, close() {}, requestAnimationFrame: f => setTimeout(f, 0), matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener: (...a) => win.addEventListener(...a), removeEventListener: (...a) => win.removeEventListener(...a),
    alert: t => { said.push({ kind: 'alert', text: String(t) }); },
    confirm: t => { said.push({ kind: 'confirm', text: String(t) }); return asks.confirm ? asks.confirm(t) : true; },
    prompt: (t, d) => { said.push({ kind: 'prompt', text: String(t) }); return asks.prompt ? asks.prompt(t, d) : null; },
  });
  ctx.window = ctx; ctx.self = ctx;
  const scripts = [...doc.querySelectorAll('script[src]')].map(s => s.getAttribute('src'));
  for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, 'web', s), 'utf8'), ctx, { filename: `web/${s}` });
  return { doc, ctx, errors, said, scripts, $: id => doc.getElementById(id), run: code => vm.runInContext(code, ctx) };
}
