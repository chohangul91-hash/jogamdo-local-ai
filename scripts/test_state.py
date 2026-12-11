#!/usr/bin/env python3
"""대화 기록 저장 회귀 테스트(표준 라이브러리만, Ollama 없음). 모두 임시 폴더에서 한다.

막는 것:
  1. 빈 기록을 두 번 저장하면 state.json 과 .bak 이 모두 비어 몇 달치 대화가 복구 불가로 사라지는 문제(대화 수 급감 거절)
  2. 백업이 1세대뿐인 문제(.bak·.bak2·.bak3)
  3. 큰 기록을 보내는 중 뒤따른 작은 저장이 먼저 끝나 낡은 기록이 새 기록을 덮는 문제, 다른 창의 저장을 덮는 문제(rev 409)
  4. 200MB 를 넘는 기록을 "형식 오류"로 안내하는 문제(413 과 전용 문구)

사용법: python3 -I scripts/test_state.py
"""
import http.client
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
sys.dont_write_bytecode = True

import app  # noqa: E402


def chats(n, prefix='c'):
    return [{'id': '%s%d' % (prefix, i), 'title': '대화 %d' % i, 'messages': [{'role': 'user', 'content': 'x'}]} for i in range(n)]


class StateBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='jogamdo-state-')
        self.saved = app.STATE
        app.STATE = os.path.join(self.tmp, 'state.json')

    def tearDown(self):
        app.STATE = self.saved
        shutil.rmtree(self.tmp, ignore_errors=True)

    def read(self, name='state.json'):
        with open(os.path.join(self.tmp, name), encoding='utf-8') as f:
            return json.load(f)


class SaveRules(StateBase):
    def test_empty_twice_keeps_chats(self):
        app.save_state({'projects': [], 'chats': chats(1)})
        for _ in range(2):
            with self.assertRaises(app.StateConflict) as cm:
                app.save_state({'projects': [], 'chats': []})
            self.assertEqual(cm.exception.kind, 'shrink')
        self.assertEqual(len(self.read()['chats']), 1)

    def test_bulk_drop_needs_user_delete_flag(self):
        app.save_state({'projects': [], 'chats': chats(5)})
        with self.assertRaises(app.StateConflict):
            app.save_state({'projects': [], 'chats': chats(3)})
        app.save_state({'projects': [], 'chats': chats(4)})  # 하나씩 지우는 것은 그대로 된다
        app.save_state({'projects': [], 'chats': [], '_shrinkOk': True})  # 사용자가 직접 지운 저장
        st = self.read()
        self.assertEqual(st['chats'], [])
        self.assertNotIn('_shrinkOk', st)

    def test_rev_conflict(self):
        r1 = app.save_state({'projects': [], 'chats': chats(1), 'rev': 0})
        self.assertEqual(r1, 1)
        with self.assertRaises(app.StateConflict) as cm:
            app.save_state({'projects': [], 'chats': chats(2), 'rev': 0})  # 낡은 rev
        self.assertEqual((cm.exception.kind, cm.exception.rev), ('rev', 1))
        self.assertEqual(app.save_state({'projects': [], 'chats': chats(2), 'rev': 1}), 2)

    def test_three_generations_and_recovery(self):
        for i in range(1, 6):
            app.save_state({'projects': [], 'chats': chats(i)})
        self.assertEqual([len(self.read(n)['chats']) for n in ('state.json', 'state.json.bak', 'state.json.bak2', 'state.json.bak3')],
                         [5, 4, 3, 2])
        for n in ('state.json', 'state.json.bak'):
            with open(os.path.join(self.tmp, n), 'w') as f:
                f.write('{깨진')
        st = app.load_state(with_recovery=True)
        self.assertEqual((len(st['chats']), st['_stateRecovered']), (3, True))


class HttpRules(StateBase):
    def setUp(self):
        super().setUp()
        self.srv = ThreadingHTTPServer(('127.0.0.1', 0), app.Handler)
        self.port = self.srv.server_address[1]
        self.saved_hosts = set(app.ALLOWED_HOSTS)
        app.ALLOWED_HOSTS.add('127.0.0.1:%d' % self.port)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        app.ALLOWED_HOSTS.clear()
        app.ALLOWED_HOSTS.update(self.saved_hosts)
        super().tearDown()

    def req(self, method, body=None, headers=None):
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=60)
        h = {'Host': '127.0.0.1:%d' % self.port, 'X-Local-AI': '1'}
        h.update(headers or {})
        c.request(method, '/api/state', body=body, headers=h)
        r = c.getresponse()
        out = (r.status, json.loads(r.read() or b'{}'))
        c.close()
        return out

    def put(self, state):
        return self.req('PUT', json.dumps(state).encode('utf-8'))

    def test_get_rev_and_put_conflict(self):
        code, st = self.req('GET')
        self.assertEqual((code, st['rev']), (200, 0))
        self.assertEqual(self.put({'projects': [], 'chats': chats(1), 'rev': 0}), (200, {'ok': True, 'rev': 1}))
        code, j = self.put({'projects': [], 'chats': chats(2), 'rev': 0})
        self.assertEqual((code, j['conflict'], j['rev']), (409, 'rev', 1))
        code, j = self.put({'projects': [], 'chats': chats(2)})  # rev 없는 옛 화면
        self.assertEqual((code, j['conflict']), (409, 'rev'))

    def test_stale_big_put_does_not_win(self):
        self.put({'projects': [], 'chats': chats(1), 'rev': 0})
        big = {'projects': [], 'chats': chats(1, 'big'), 'rev': 1, 'pad': 'x' * (40 * 1024 * 1024)}
        small = {'projects': [], 'chats': chats(1, 'new'), 'rev': 1}
        res = {}
        t = threading.Thread(target=lambda: res.setdefault('big', self.put(big)[0]))
        t.start()
        res['small'] = self.put(small)[0]
        t.join()
        self.assertEqual(sorted(res.values()), [200, 409], res)  # 하나만 저장되고 다른 하나는 덮어쓰지 못한다
        winner = 'big' if res['big'] == 200 else 'new'
        self.assertTrue(self.read()['chats'][0]['id'].startswith(winner))

    def test_too_large_is_413(self):
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=30)
        c.putrequest('PUT', '/api/state')
        for k, v in (('Host', '127.0.0.1:%d' % self.port), ('X-Local-AI', '1'), ('Content-Length', str(210 * 1024 * 1024))):
            c.putheader(k, v)
        c.endheaders()  # 본문은 보내지 않는다: 서버가 읽지 않고 바로 답해야 한다
        r = c.getresponse()
        j = json.loads(r.read())
        c.close()
        self.assertEqual((r.status, j.get('tooLarge')), (413, True))
        self.assertIn('200MB', j['error'])


if __name__ == '__main__':
    unittest.main(verbosity=1)
