// 오프라인 보안 잠금(Node 하위 프로세스용): kordoc·MCP·스킬 스크립트가 루프백 밖으로 연결하지 못하게 한다.
// server/offline_guard.py 가 NODE_OPTIONS="--require <이 파일>" 로 주입한다(서버가 띄우는 모든 node 에 적용).
// 막는 것: TCP·TLS·HTTP(net.Socket.connect 경유), UDP(dgram send), DNS 조회. 유닉스 소켓·윈도우 파이프는 그대로 둔다.
// Node 가 아닌 하위 프로세스(ollama·PowerShell 등)는 막지 못하므로 윈도우에서는 win/firewall.ps1 을 함께 쓴다.
'use strict';
const net = require('net');
const dgram = require('dgram');
const dns = require('dns');

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '']);

function isLoopback(host) {
  if (host === undefined || host === null) return true;
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  return LOOPBACK.has(h) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) || h === '::ffff:127.0.0.1';
}

function deny(op, host) {
  const err = new Error(`오프라인 보안 잠금: 외부 네트워크 접근 차단됨 (${op} -> ${host})`);
  err.code = 'EOFFLINE';
  throw err;
}

const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.connect() 는 정규화한 [options, cb] 배열을 첫 인자로 넘긴다
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === 'object') {
    if (!first.path && !isLoopback(first.host)) deny('net.connect', first.host);
  } else if (!(typeof first === 'string' && Number.isNaN(Number(first)))) {  // (port, host) 꼴. 숫자가 아닌 문자열은 파이프·소켓 경로
    const host = typeof args[1] === 'string' ? args[1] : 'localhost';
    if (!isLoopback(host)) deny('net.connect', host);
  }
  return origConnect.apply(this, args);
};

const origSend = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function (msg, ...rest) {
  const host = rest.find(x => typeof x === 'string');
  if (host !== undefined && !isLoopback(host)) deny('dgram.send', host);
  return origSend.call(this, msg, ...rest);
};

const origDgramConnect = dgram.Socket.prototype.connect;
if (typeof origDgramConnect === 'function') {
  dgram.Socket.prototype.connect = function (port, ...rest) {
    const host = typeof rest[0] === 'string' ? rest[0] : 'localhost';
    if (!isLoopback(host)) deny('dgram.connect', host);
    return origDgramConnect.call(this, port, ...rest);
  };
}

const DNS_QUERY_RE = /^(?:lookup|lookupService|reverse|resolve.*)$/;
const DNS_KNOWN_METHODS = [
  'lookup', 'lookupService', 'reverse', 'resolve', 'resolve4', 'resolve6', 'resolveAny',
  'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr',
  'resolveSoa', 'resolveSrv', 'resolveTxt',
];
const dnsTargets = [
  [dns, 'dns.'],
  [dns.promises, 'dns.promises.'],
  [dns.Resolver && dns.Resolver.prototype, 'dns.Resolver.'],
  [dns.promises && dns.promises.Resolver && dns.promises.Resolver.prototype, 'dns.promises.Resolver.'],
];
for (const [mod, label] of dnsTargets) {
  if (!mod) continue;
  const names = new Set([...Object.getOwnPropertyNames(mod), ...DNS_KNOWN_METHODS]);
  for (const name of names) {
    if (!DNS_QUERY_RE.test(name)) continue;
    const orig = mod[name];
    if (typeof orig !== 'function') continue;
    mod[name] = function (host, ...rest) {
      if (!isLoopback(host)) deny(label + name, host);
      return orig.call(this, host, ...rest);
    };
  }
}
