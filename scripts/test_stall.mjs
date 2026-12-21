// 멈춤 감지 시험(노드만, 외부 패키지 없음). 사용법(저장소 루트): node scripts/test_stall.mjs [저장소 경로]
// web/app.js 의 streamOnce 는 첫 글자 전에는 시간으로 끊지 않고 엔진 생존만 본다(2026-12-21, 12b가 25분 제한에 걸리던 것).
// 시계(Date.now)와 감시 주기(setInterval 15초)를 가짜로 빨리 돌려 몇십 분을 몇 초 안에 흉내 낸다. 자료는 모두 지어낸 것이다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openScreen } from './fake_dom.mjs';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const json = v => ({ ok: true, status: 200, statusText: 'OK', json: async () => v, text: async () => JSON.stringify(v) });
const abortErr = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
// 신호가 끊기면 거절하는, 끝나지 않는 약속(멈춘 서버 흉내)
const hang = signal => new Promise((_, no) => signal?.addEventListener('abort', () => no(abortErr()), { once: true }));
const sleep = ms => new Promise(r => setTimeout(r, ms));

let engine = null;  // 시험마다 바꾸는 엔진 흉내: { chat(signal), version() }
const fetch = async (url, opts = {}) => {
  url = String(url);
  if (url.endsWith(':11434/api/chat') && engine) return engine.chat(opts.signal);
  if (url.endsWith(':11434/api/version') && engine) return engine.version(opts.signal);
  if (url.endsWith(':11434/api/tags')) return json({ models: [{ name: 'fake-model' }] });
  if (url.includes(':11434')) return json({ models: [] });
  if (url === '/api/state') return json(opts.method === 'PUT' ? { rev: 2 } : { projects: [], chats: [], settings: {}, rev: 1 });
  if (url === '/api/home') return json({ home: '/home/test' });
  if (url === '/api/config') return json({ ctx: 40960, engine: 'ollama', regs: 0 });
  if (url === '/api/mcp/tools') return json({ servers: [] });
  if (url.startsWith('/api/regs')) return json({ regs: [] });
  return json({});
};
const s = openScreen(ROOT, { fetch });
for (const t0 = Date.now(); !(s.run('stateLoaded') && !s.run('initBusy') && s.$('model').value);) {
  if (Date.now() - t0 > 10000) throw new Error('화면이 열리지 않음');
  await sleep(5);
}

// 가짜 시계: 15초 감시 주기 한 번이 실제로는 2ms, 그때마다 시계를 15초 앞으로 돌린다
const clock = { now: Date.now(), ticks: 0 };
s.ctx.__clock = clock;
s.run('Date.now = () => __clock.now');
s.ctx.setInterval = (f, ms, ...a) => (ms === 15e3 ? setInterval(() => { clock.now += ms; clock.ticks++; f(...a); }, 2) : setInterval(f, ms, ...a));

const oneLine = text => {
  const bytes = new TextEncoder().encode(JSON.stringify({ message: { content: text }, done: true, eval_count: 1, eval_duration: 1e9 }) + '\n');
  let sent = false;
  return { ...json({}), body: { getReader: () => ({ read: async () => (sent ? { done: true } : (sent = true, { done: false, value: bytes })), cancel: async () => {} }) } };
};
const run = () => {
  s.ctx.__bubble = s.doc.createElement('div');
  return s.run(`streamOnce([{ role: 'user', content: '가상 자료를 요약해' }], [], __bubble)`);
};

// 1) 엔진은 살아 있고(llama-server처럼 /api/version 이 404여도) 첫 글자까지 40분 걸린다 → 끊지 않고 끝까지 기다린다
{
  clock.ticks = 0;
  const start = clock.now;
  let probes = 0;
  engine = {
    chat: async signal => {
      while (clock.ticks < 160) { if (signal?.aborted) throw abortErr(); await sleep(1); }
      return oneLine('요약: 가상 사건');
    },
    version: async () => { probes++; return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}), text: async () => '' }; },
  };
  const out = await run();
  assert.equal(out.content, '요약: 가상 사건');
  assert.ok(clock.now - start >= 40 * 60e3, `가짜 시계가 40분을 넘지 않음(${(clock.now - start) / 60e3}분)`);
  assert.ok(probes >= 100, `생존 확인이 충분히 돌지 않음(${probes}번)`);
  console.log(`[ok] 첫 글자까지 ${Math.round((clock.now - start) / 60e3)}분 걸려도 끊지 않음(생존 확인 ${probes}번, 404도 살아 있음)`);
}

// 2) 엔진이 죽었다(생존 확인이 모두 실패) → 약 1분(4번) 뒤 끊고 이유를 알린다
{
  clock.ticks = 0;
  const start = clock.now;
  engine = { chat: async signal => hang(signal), version: async () => { throw new TypeError('Failed to fetch'); } };
  await assert.rejects(run(), e => /AI 엔진이 1분 넘게 응답하지 않았어요/.test(e.message) && /\[이어서 작성\]/.test(e.message));
  const took = (clock.now - start) / 60e3;
  assert.ok(took >= 1 && took <= 2, `끊기까지 ${took}분`);
  console.log(`[ok] 엔진이 답하지 않으면 ${took}분 만에 끊음`);
}

// 3) 생존 확인이 한두 번 실패했다 다시 살아나면 셈을 0으로 되돌리고 계속 기다린다
{
  clock.ticks = 0;
  let n = 0;
  engine = {
    chat: async signal => {
      while (clock.ticks < 40) { if (signal?.aborted) throw abortErr(); await sleep(1); }
      return oneLine('요약: 가상 사건 2');
    },
    version: async () => { if (++n % 4 === 0) return json({ version: 'x' }); throw new TypeError('Failed to fetch'); },
  };
  const out = await run();
  assert.equal(out.content, '요약: 가상 사건 2');
  console.log('[ok] 생존 확인이 세 번까지 실패해도 다시 답하면 계속 기다림');
}

// 4) 글자가 나오기 시작한 뒤 5분 동안 새 글자가 없으면 끊는다(기존 동작 유지)
{
  engine = {
    chat: async signal => {
      const bytes = new TextEncoder().encode(JSON.stringify({ message: { content: '요약 중' }, done: false }) + '\n');
      let sent = false;
      return { ...json({}), body: { getReader: () => ({ read: async () => (sent ? hang(signal) : (sent = true, { done: false, value: bytes })), cancel: async () => {} }) } };
    },
    version: async () => json({ version: 'x' }),
  };
  await assert.rejects(run(), e => /5분 동안 새 글자가 나오지 않았어요/.test(e.message));
  console.log('[ok] 글자가 나온 뒤 5분 멈추면 끊음');
}
console.log('OK');
process.exit(0);
