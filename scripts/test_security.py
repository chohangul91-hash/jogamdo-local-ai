#!/usr/bin/env python3
"""보안 경계 회귀 테스트(표준 라이브러리만, 네트워크·Ollama 없음).

막는 것:
  1. 화면이 PUT /api/state 로 적어 넣은 폴더를 서버가 읽기·쓰기 허용 폴더로 믿는 문제(allowed_folder 우회)
  2. /api/reveal 의 open 이 .command·.app·.exe·.bat 같은 실행 대상을 실행하는 문제
  3. MCP 도구 서버 설정에 confirm 이 없으면 확인 없이 실행되는 문제, 허용 목록 밖 도구를 /api/mcp/call 로 직접 부르는 문제,
     윈도우 번들 기본 설정의 쓰기 도구·무확인

사용법: python3 -I scripts/test_security.py
"""
import json
import os
import re
import shutil
import sys
import tempfile
import unittest
import gc
import warnings

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
sys.dont_write_bytecode = True

import app  # noqa: E402
import mcp  # noqa: E402


class FolderTrust(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='jogamdo-sec-')
        self.saved = (app.STATE, app.FOLDERS, set(app.picked_folders))
        app.STATE = os.path.join(self.tmp, 'data', 'state.json')
        app.FOLDERS = os.path.join(self.tmp, 'data', 'folders.json')
        app.picked_folders.clear()
        self.a, self.b, self.c = (os.path.join(self.tmp, n) for n in ('사건A', 'victim', '고른 폴더'))
        for d in (self.a, self.b, self.c):
            os.makedirs(d)

    def tearDown(self):
        app.STATE, app.FOLDERS = self.saved[0], self.saved[1]
        app.picked_folders.clear()
        app.picked_folders.update(self.saved[2])
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _state(self, *folders):
        app.save_state({'projects': [{'id': str(i), 'name': 'p%d' % i, 'folder': f} for i, f in enumerate(folders)],
                        'chats': [], 'settings': {}})

    def test_seed_once_from_existing_state(self):
        self._state(self.a)
        app._seed_folders()
        self.assertEqual(app.allowed_folder(self.a), os.path.realpath(self.a))
        # 서버가 뜬 뒤 화면이 대화 기록에 새 폴더를 적어 넣어도 허용되지 않는다
        self._state(self.a, self.b)
        self.assertIsNone(app.allowed_folder(self.b))
        app._seed_folders()  # 두 번째 호출은 목록을 다시 만들지 않는다
        self.assertIsNone(app.allowed_folder(self.b))

    def test_state_only_folder_is_not_trusted(self):
        app._seed_folders()
        self._state('/private/etc' if os.path.isdir('/private/etc') else self.b)
        self.assertIsNone(app.allowed_folder('/private/etc'))
        self.assertIsNone(app.allowed_folder(self.b))

    def test_picked_folder_survives_restart(self):
        app._seed_folders()
        app._remember_folder(self.c)
        app.picked_folders.clear()  # 서버 재시작 흉내
        self.assertEqual(app.allowed_folder(self.c), os.path.realpath(self.c))

    def test_empty_or_broken_registry(self):
        self.assertIsNone(app.allowed_folder(''))
        os.makedirs(os.path.dirname(app.FOLDERS), exist_ok=True)
        with open(app.FOLDERS, 'w', encoding='utf-8') as f:
            f.write('{깨진 json')
        self.assertIsNone(app.allowed_folder(self.a))


class OpenGuard(unittest.TestCase):
    def test_executables_and_bundles_are_not_opened(self):
        tmp = tempfile.mkdtemp(prefix='jogamdo-open-')
        try:
            for name in ('run_me.command', 'x.sh', 'x.exe', 'x.bat', 'x.cmd', 'x.ps1', 'x.vbs', 'x.lnk', 'x.js', 'x.scr', 'x.msi', 'x.hta', 'x.jar', '확장자없음'):
                p = os.path.join(tmp, name)
                open(p, 'w').close()
                self.assertFalse(app.safe_to_open(p), name)
            for name in ('Evil.app', 'Setup.pkg', 'a.workflow'):
                os.makedirs(os.path.join(tmp, name))
                self.assertFalse(app.safe_to_open(os.path.join(tmp, name)), name)
            for name in ('보고서.hwpx', '기록.pdf', '메모.txt', '표.xlsx', '쪽.png'):
                p = os.path.join(tmp, name)
                open(p, 'w').close()
                self.assertTrue(app.safe_to_open(p), name)
            self.assertTrue(app.safe_to_open(tmp))  # 일반 폴더는 탐색기·Finder로 연다
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class ToolConfirm(unittest.TestCase):
    def test_confirm_defaults_to_true(self):
        tmp = tempfile.mkdtemp(prefix='jogamdo-mcp-')
        saved = mcp.CONFIG, mcp.LOG_DIR
        try:
            mcp.CONFIG, mcp.LOG_DIR = os.path.join(tmp, 'mcp.json'), tmp  # 가짜 서버 로그를 저장소 logs/ 에 남기지 않는다
            with open(mcp.CONFIG, 'w', encoding='utf-8') as f:
                # confirm 을 적지 않은 설정. 실행 즉시 끝나는 가짜 서버라 도구 목록은 오류로 남고 confirm 값만 본다
                json.dump({'servers': {'t': {'command': sys.executable, 'args': ['-I', '-c', 'pass']}}}, f)
            m = mcp.Manager()
            with warnings.catch_warnings():  # unittest 가 경고 필터를 되돌리므로 여기서 끈다: 이미 끝난 가짜 서버의 파이프 경고는 시험 대상이 아님
                warnings.simplefilter('ignore', ResourceWarning)
                cat = m.catalog()
                m.stop_all()
                gc.collect()
            self.assertEqual([c['confirm'] for c in cat], [True])
        finally:
            mcp.CONFIG, mcp.LOG_DIR = saved
            shutil.rmtree(tmp, ignore_errors=True)

    def test_call_rejects_tool_outside_allowlist(self):
        tmp = tempfile.mkdtemp(prefix='jogamdo-mcp-')
        saved = mcp.CONFIG, mcp.LOG_DIR
        try:
            mcp.CONFIG, mcp.LOG_DIR = os.path.join(tmp, 'mcp.json'), tmp  # 가짜 서버 로그를 저장소 logs/ 에 남기지 않는다
            with open(mcp.CONFIG, 'w', encoding='utf-8') as f:
                json.dump({'servers': {'t': {'command': sys.executable, 'args': ['-I', '-c', 'pass'],
                                             'tools': {'parse_document': ['file_path']}}}}, f)
            m = mcp.Manager()
            with self.assertRaises(mcp.MCPError):
                m.call('t', 'generate_document', {'output_path': os.path.join(tmp, 'x.hwpx')})
            self.assertEqual(m.servers, {}, '허용하지 않은 도구 요청에 서버 프로세스를 띄움')
        finally:
            mcp.CONFIG, mcp.LOG_DIR = saved
            shutil.rmtree(tmp, ignore_errors=True)

    def test_windows_bundle_default_tools(self):
        with open(os.path.join(ROOT, 'make_windows_bundle.sh'), encoding='utf-8') as f:
            sh = f.read()
        m = re.search(r"cat > \"\$OUT/data/mcp\.json\" <<'JSON'\n(.*?)\nJSON\n", sh, re.S)
        self.assertIsNotNone(m, '번들 스크립트에서 mcp.json 설정을 찾지 못함')
        conf = json.loads(m.group(1))
        for name, s in conf['servers'].items():
            self.assertIs(s.get('confirm'), True, name + ': 실행 전 확인이 꺼져 있음')
            self.assertNotIn('generate_document', s.get('tools') or {}, name + ': 파일을 쓰는 도구가 기본으로 켜져 있음')


if __name__ == '__main__':
    r = unittest.main(argv=[sys.argv[0], '-q'], exit=False, verbosity=1).result
    sys.exit(0 if r.wasSuccessful() else 1)
