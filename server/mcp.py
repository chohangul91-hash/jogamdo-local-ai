# MCP(stdio) 클라이언트: 도구 서버를 켜 두고 도구 목록 조회·실행을 중계한다
import json
import os
import queue
import subprocess
import threading

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG = os.path.join(BASE, 'data', 'mcp.json')
LOG_DIR = os.path.join(BASE, 'logs')
PROTOCOL = '2025-06-18'
MAX_RESULT = 30000


def expand(s):
    return s.replace('{BASE}', BASE).replace('{HOME}', os.path.expanduser('~'))


class MCPError(Exception):
    pass


class MCPServer:
    def __init__(self, name, conf):
        self.name, self.conf = name, conf
        self.proc, self.tools = None, None
        self.next_id, self.waiting = 0, {}
        self.lock = threading.Lock()

    def alive(self):
        return self.proc is not None and self.proc.poll() is None

    def start(self):
        env = dict(os.environ)
        node_dir = os.path.join(BASE, 'node') if os.name == 'nt' else os.path.join(BASE, 'node', 'bin')
        # 윈도우는 구분자가 ; 이고 드라이브 문자(C:)가 있어 맥 경로를 ':' 로 이어 붙이면 첫 항목이 깨진다
        extra = [] if os.name == 'nt' else ['/opt/homebrew/bin', '/usr/local/bin']
        env['PATH'] = os.pathsep.join([node_dir] + extra + [env.get('PATH') or os.defpath])
        env.update({k: expand(v) for k, v in self.conf.get('env', {}).items()})
        cmd = expand(self.conf['command'])
        if not os.path.isfile(cmd) and os.path.basename(cmd) in ('node', 'node.exe'):
            import shutil as _shutil
            for cand in (_shutil.which('node'), '/opt/homebrew/bin/node', '/usr/local/bin/node'):
                if cand and os.path.isfile(cand):
                    cmd = cand
                    break
        os.makedirs(LOG_DIR, exist_ok=True)
        with open(os.path.join(LOG_DIR, 'mcp-%s.log' % self.name), 'ab') as log:
            self.proc = subprocess.Popen([cmd] + [expand(a) for a in self.conf.get('args', [])],
                                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, env=env,
                                         cwd=expand(self.conf.get('cwd', '{HOME}')))
        threading.Thread(target=self._read, args=(self.proc,), daemon=True).start()
        self.tools = None
        self._request('initialize', {'protocolVersion': PROTOCOL, 'capabilities': {},
                                     'clientInfo': {'name': 'local-ai', 'version': '1.0'}}, timeout=60)
        self._send({'jsonrpc': '2.0', 'method': 'notifications/initialized'})

    def stop(self):
        if self.alive():
            self.proc.terminate()
        self.proc = None

    def _send(self, msg):
        data = (json.dumps(msg, ensure_ascii=False) + '\n').encode('utf-8')
        with self.lock:
            self.proc.stdin.write(data)
            self.proc.stdin.flush()

    def _read(self, proc):
        for line in proc.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if 'method' in msg and 'id' in msg:  # 서버가 보낸 요청: ping 만 응답, 나머지는 미지원
                reply = {'jsonrpc': '2.0', 'id': msg['id']}
                if msg['method'] == 'ping':
                    reply['result'] = {}
                else:
                    reply['error'] = {'code': -32601, 'message': 'not supported'}
                self._send(reply)
            elif 'id' in msg and msg['id'] in self.waiting:
                self.waiting[msg['id']].put(msg)
        for q in list(self.waiting.values()):
            q.put({'error': {'message': '도구 서버가 종료되었습니다'}})

    def _request(self, method, params, timeout=180):
        with self.lock:
            self.next_id += 1
            rid = self.next_id
        q = self.waiting[rid] = queue.Queue()
        try:
            self._send({'jsonrpc': '2.0', 'id': rid, 'method': method, 'params': params})
            try:
                msg = q.get(timeout=timeout)
            except queue.Empty:
                raise MCPError('%s 응답 시간 초과' % self.name)
        finally:
            self.waiting.pop(rid, None)
        if 'error' in msg:
            raise MCPError(msg['error'].get('message', '알 수 없는 오류'))
        return msg.get('result', {})

    def ensure(self):
        if not self.alive():
            self.start()

    def list_tools(self):
        self.ensure()
        if self.tools is None:
            tools, cursor = [], None
            while True:
                r = self._request('tools/list', {'cursor': cursor} if cursor else {}, timeout=60)
                tools += r.get('tools', [])
                cursor = r.get('nextCursor')
                if not cursor:
                    break
            self.tools = tools
        return self.tools

    def call(self, tool, args):
        self.ensure()
        r = self._request('tools/call', {'name': tool, 'arguments': args or {}}, timeout=300)
        parts = []
        for c in r.get('content', []):
            if c.get('type') == 'text':
                parts.append(c['text'])
            elif c.get('type') == 'resource' and 'text' in c.get('resource', {}):
                parts.append(c['resource']['text'])
            else:
                parts.append('[%s 형식 결과 생략]' % c.get('type'))
        if not parts and r.get('structuredContent') is not None:
            parts.append(json.dumps(r['structuredContent'], ensure_ascii=False))
        text = '\n'.join(parts) or '(결과 없음)'
        if len(text) > MAX_RESULT:
            text = text[:MAX_RESULT] + '\n…(결과가 너무 길어 뒷부분 생략)'
        return text, bool(r.get('isError'))


def _cut(text, n):
    return text if len(text) <= n else text[:n] + '…'


def _compact(schema, keep):
    props = schema.get('properties', {})
    required = schema.get('required', [])
    names = [k for k in props if keep is None or k in keep or k in required]
    out = {'type': 'object', 'properties': {}}
    for k in names:
        p = {key: v for key, v in props[k].items() if key in ('type', 'enum', 'items', 'description', 'default')}
        if 'description' in p:
            p['description'] = _cut(p['description'], 160)
        if 'items' in p and isinstance(p['items'], dict):
            p['items'] = {key: v for key, v in p['items'].items() if key in ('type', 'enum')}
        out['properties'][k] = p
    req = [k for k in required if k in names]
    if req:
        out['required'] = req
    return out


class Manager:
    def __init__(self):
        self.servers = {}
        self.lock = threading.Lock()

    def config(self):
        try:
            with open(CONFIG, encoding='utf-8') as f:
                return json.load(f)
        except (FileNotFoundError, ValueError):
            return {'servers': {}}

    def server(self, name):
        conf = self.config()['servers'].get(name)
        if not conf:
            raise MCPError('등록되지 않은 도구 서버: %s' % name)
        with self.lock:
            s = self.servers.get(name)
            if s is None or s.conf != conf:
                if s:
                    s.stop()
                s = self.servers[name] = MCPServer(name, conf)
        return s

    def catalog(self):
        """서버별 도구 목록과 설정(켜짐 여부, 실행 전 확인 여부)."""
        out = []
        for name, conf in self.config()['servers'].items():
            item = {'name': name, 'label': conf.get('label', name), 'description': conf.get('description', ''),
                    'confirm': conf.get('confirm', True), 'tools': []}  # 실행 전 확인을 끄려면 설정에 명시해야 한다(기본은 확인)
            try:
                allow = conf.get('tools')  # {도구: [남길 입력 항목] 또는 null(전부)} — 작은 모델용으로 설명을 줄인다
                for t in self.server(name).list_tools():
                    if allow is None or t['name'] in allow:
                        params = allow.get(t['name']) if allow else None
                        item['tools'].append({'name': t['name'],
                                              'description': _cut(t.get('description', ''), conf.get('max_desc', 700)),
                                              'inputSchema': _compact(t.get('inputSchema', {'type': 'object'}), params)})
            except Exception as e:
                item['error'] = str(e)
            out.append(item)
        return out

    def call(self, name, tool, args):
        # 화면의 도구 목록(catalog)뿐 아니라 실행 단계에서도 설정의 허용 도구만 부른다(/api/mcp/call 직접 호출 대비)
        allow = (self.config()['servers'].get(name) or {}).get('tools')
        if isinstance(allow, dict) and tool not in allow:
            raise MCPError('설정에서 허용하지 않은 도구: %s' % tool)
        return self.server(name).call(tool, args)

    def stop_all(self):
        for s in self.servers.values():
            s.stop()
