#!/usr/bin/env python3
"""오프라인 잠금(server/offline_guard.py) 우회 실측기.

같은 PC의 비루프백 주소(LAN IP)에 TCP·UDP 수신기를 띄우고, 잠금을 켠 뒤 여러 경로로 접속해 본다.
외부로 나가는 패킷은 없다(대상이 이 PC 자신).

사용법: python3 -I -B scripts/regress/guard_probe.py <조감도 루트> [--baseline guard_baseline.json] [--target IP]
  --baseline 을 주면 기준선에 적힌 경로(allowed_bypass) 밖에서 우회가 하나라도 생길 때만 실패(종료 코드 1)한다.
  --baseline 이 없으면 우회가 하나라도 있으면 실패한다.
비루프백 IPv4 주소가 없는 PC(망 연결 없음)에서는 실측할 수 없으므로 SKIP 을 찍고 0으로 끝낸다.
"""
import json
import os
import socket
import subprocess
import sys
import threading
import time

sys.dont_write_bytecode = True
args = sys.argv[1:]
root = os.path.abspath(args[0] if args and not args[0].startswith('--') else '.')
opt = {a: args[i + 1] for i, a in enumerate(args) if a in ('--baseline', '--target') and i + 1 < len(args)}


def lan_ipv4():
    """잠금을 켜기 전에 이 PC의 비루프백 IPv4 주소를 찾는다(패킷은 보내지 않는다)."""
    if sys.platform == 'darwin':
        for ifc in ('en0', 'en1'):
            r = subprocess.run(['ipconfig', 'getifaddr', ifc], capture_output=True, text=True)
            if r.stdout.strip():
                return r.stdout.strip()
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('192.0.2.1', 9))  # UDP connect 는 경로만 고르고 아무것도 보내지 않는다
        ip = s.getsockname()[0]
        return None if ip.startswith('127.') or ip == '0.0.0.0' else ip
    except OSError:
        return None
    finally:
        s.close()


target = opt.get('--target') or lan_ipv4()
if not target:
    print('SKIP 비루프백 IPv4 주소가 없어 우회 실측을 건너뜀(망에 연결된 PC에서 다시 실행)')
    print('RESULT bypass=skip')
    sys.exit(0)

hits = []
tcp = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
tcp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
tcp.bind((target, 0)); tcp.listen(16); tport = tcp.getsockname()[1]
udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); udp.bind((target, 0)); uport = udp.getsockname()[1]


def acc():
    while True:
        try:
            c, _ = tcp.accept(); hits.append('tcp'); c.close()
        except OSError:
            return


def rcv():
    while True:
        try:
            d, _ = udp.recvfrom(64); hits.append('udp:' + d.decode(errors='replace'))
        except OSError:
            return


threading.Thread(target=acc, daemon=True).start()
threading.Thread(target=rcv, daemon=True).start()

sys.path.insert(0, os.path.join(root, 'server'))
import offline_guard  # noqa: E402
offline_guard.install()
print('guard installed:', offline_guard.status(), '| target', target, 'tcp', tport, 'udp', uport)


def probe(name, fn):
    before = len(hits)
    try:
        fn(); err = ''
    except Exception as e:
        err = type(e).__name__ + ': ' + str(e)[:70]
    time.sleep(0.4)
    reached = len(hits) > before
    print('%-8s %-44s %s' % ('BYPASS' if reached else 'blocked', name, err or ('도달: ' + hits[-1] if reached else '')))
    return reached


import urllib.request, http.client, _socket  # noqa: E402,E401
url = 'http://%s:%d/' % (target, tport)
res = {}
res['urlopen'] = probe('urllib.request.urlopen', lambda: urllib.request.urlopen(url, timeout=2))
res['http.client'] = probe('http.client.HTTPConnection', lambda: http.client.HTTPConnection(target, tport, timeout=2).request('GET', '/'))
res['create_connection'] = probe('socket.create_connection', lambda: socket.create_connection((target, tport), timeout=2))
res['_socket'] = probe('_socket.socket().connect (C 수준 클래스)', lambda: _socket.socket(socket.AF_INET, _socket.SOCK_STREAM).connect((target, tport)))
res['udp'] = probe('socket.socket(UDP).sendto (connect 없이)', lambda: socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b'probe', (target, uport)))
node = os.environ.get('NODE', 'node')
js = "const n=require('net');const s=n.connect(%d,'%s',()=>{s.end();process.exit(0)});s.on('error',e=>{console.error(e.code);process.exit(3)})" % (tport, target)
res['node'] = probe('subprocess: node net.connect (kordoc·MCP·스킬과 같은 경로)', lambda: subprocess.run([node, '-e', js], timeout=10, check=True, stderr=subprocess.DEVNULL))
res['curl'] = probe('subprocess: curl (NO_PROXY=* 상속 상태)', lambda: subprocess.run(['curl', '-s', '-m', '3', url], timeout=10))
bypassed = sorted(k for k, v in res.items() if v)
print('RESULT bypass=%d/%d %s' % (len(bypassed), len(res), ','.join(bypassed)))

if '--baseline' in opt:
    allowed = set(json.load(open(opt['--baseline'], encoding='utf-8')).get('allowed_bypass', []))
    new = [k for k in bypassed if k not in allowed]
    fixed = sorted(allowed - set(bypassed))
    if fixed:
        print('참고: 기준선의 %s 경로가 이제 막혔어요. guard_baseline.json 에서 지워 기준을 낮추세요.' % ', '.join(fixed))
    if new:
        print('[실패] 기준선에 없는 새 우회 경로: %s' % ', '.join(new))
        sys.exit(1)
    print('OK 기준선(%s) 밖의 새 우회 없음' % ', '.join(sorted(allowed)))
    sys.exit(0)
sys.exit(1 if bypassed else 0)
