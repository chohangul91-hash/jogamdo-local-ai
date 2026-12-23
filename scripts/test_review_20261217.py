#!/usr/bin/env python3
"""2026-12-17 리뷰(87d7ad0) 결함 R01~R07 및 변이 M2·M3·M7 영구 회귀 시험 (모델 없이 실행).
사용법: python3 scripts/test_review_20261217.py [저장소 경로]
"""
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
if len(sys.argv) > 1:
    sys.argv = [sys.argv[0]] + sys.argv[2:]

SERVER_DIR = os.path.join(ROOT, 'server')
if SERVER_DIR not in sys.path:
    sys.path.insert(0, SERVER_DIR)


def read_text(rel_path):
    with open(os.path.join(ROOT, rel_path), encoding='utf-8-sig') as f:
        return f.read()


def run_node_js(snippet, clean_node_options=False):
    env = dict(os.environ, PATH='/usr/local/bin:/opt/homebrew/bin:' + os.environ.get('PATH', ''))
    if clean_node_options:
        env.pop('NODE_OPTIONS', None)
    r = subprocess.run(['node', '-e', snippet], cwd=ROOT, env=env, capture_output=True, text=True, timeout=20)
    if r.returncode != 0:
        raise RuntimeError(f'node error ({r.returncode}): {r.stderr.strip() or r.stdout.strip()}')
    return json.loads(r.stdout.strip())


class TestReview20261217(unittest.TestCase):
    def test_r01_unsupported_admissions_no_cross_issue_or_stated_waiver(self):
        """R01: 타 쟁점 사소 인정이나 중립 진술 배경 2-gram으로 미언급 중대 비위 허위 인정이 면제되면 안 된다."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const srcA = [{ name: '피신고인_문답조서.txt', role: '피신고인', text:
  '문. 회의에 참석한 사실이 있습니까?\n답. 네, 맞습니다. 회의에는 참석했습니다.\n' +
  '문. 폭언을 한 사실이 있습니까?\n답. 전혀 그런 적 없습니다.' }];
const srcB = [{ name: '피신고인_문답조서.txt', role: '피신고인', text:
  '문. 당시 회의실 상황을 말씀해 주세요.\n답. 저는 회의실에서 일정 보고만 받았습니다.' }];
const srcC = [{ name: '피신고인_문답조서.txt', role: '피신고인', text:
  '문. 신고인을 밀쳤습니까?\n답. 네, 밀쳤습니다.\n문. 서류를 던졌습니까?\n답. 책상 위로 던진 것은 사실입니다.' }];
console.log(JSON.stringify({
  crossIssue: ctx.unsupportedAdmissions('피신고인은 신고인에게 폭행을 가한 사실을 인정하였다.', srcA),
  statedWaiver: ctx.unsupportedAdmissions('피신고인은 회의실에서 신고인을 폭행한 사실을 시인하였다.', srcB),
  statedCard: ctx.unsupportedAdmissions('피신고인은 회의실에서 법인카드를 사적으로 유용한 사실을 시인하였다.', srcB),
  genuinePush: ctx.unsupportedAdmissions('피신고인은 신고인을 밀친 사실을 인정하였다.', srcC),
  genuineThrow: ctx.unsupportedAdmissions('피신고인은 서류를 던진 사실을 시인하였다.', srcC),
}));
""")
        self.assertTrue(res['crossIssue'], '타 쟁점 사소 인정이 있다고 미언급 폭행 허위 인정이 통과됨')
        self.assertTrue(res['statedWaiver'], '중립 진술(회의실) 2-gram 겹침으로 폭행 허위 인정이 통과됨')
        self.assertTrue(res['statedCard'], '중립 진술(회의실) 2-gram 겹침으로 법인카드 유용 허위 인정이 통과됨')
        self.assertEqual(res['genuinePush'], [], '실제 인정(밀쳤습니다→밀친)이 오차단됨')
        self.assertEqual(res['genuineThrow'], [], '실제 인정(던진 것은 사실입니다→던진)이 오차단됨')

    def test_r02_verify_regs_modifier_annex_blocking_and_multi_reg_m3_m7(self):
        """R02 + M3 + M7: 수식어 연쇄 별표 차단, 외부법 '같은 법' 분리, 다중 규정 명시/단독 [WARN] 경계."""
        import regs, skills

        reg1_txt = (
            '제1조(목적) 목적 규정이다.\n'
            '제5조(징계사유) ① 임직원은 품위를 유지하여야 한다.\n'
            '[별표 1] 징계양정기준\n1. 일반기준: 감봉 이상\n'
        )
        reg2_txt = '제1조(목적) 감사절차 규정이다.\n제10조(통보) 결과를 통보한다.\n'
        orig_dir, orig_idx = regs.DIR, regs.INDEX
        try:
            with tempfile.TemporaryDirectory() as td:
                regs.DIR = td
                regs.INDEX = os.path.join(td, 'index.json')
                regs.add('가상복무규정', '2025-01-01', '가상복무규정.txt', reg1_txt)
                regs.add('가상감사규정', '2025-01-01', '가상감사규정.txt', reg2_txt)
                all_regs = []
                for r in regs.regs_list():
                    with open(os.path.join(td, r['id'] + '.json'), encoding='utf-8') as f:
                        all_regs.append({'name': r['name'], 'articles': json.load(f)})

                # 1) 수식어 낀 연쇄 별표('제5조 제1항에 따른 별표 9') → regs.verify 가 found=False 로 판정
                rv = regs.verify('「가상복무규정」 제5조 제1항에 따른 별표 9의 기준을 적용한다.')
                self.assertTrue(
                    any('별표' in (c.get('raw') or '') and c.get('found') is False for c in rv),
                    f'없는 별표 9가 regs.verify 에서 미판정됨: {rv}',
                )
                # 외부 법령 수식어 연쇄 별표는 과잉 차단하지 않아야 함
                rv_ext = regs.verify('「근로기준법」 제5조 제1항에 따른 별표 9를 참고한다.')
                self.assertFalse(any(c.get('found') is False for c in rv_ext), rv_ext)

                # 2) web/app.js 는 /api/skills/verify-regs 의 [WARN] 만 확인할 곳(issues)에 올리고 [CHECK] 는 notes 유지
                app_js = read_text('web/app.js')
                vr_block = re.search(r"/api/skills/verify-regs[\s\S]{0,900}", app_js)
                self.assertIsNotNone(vr_block)
                self.assertIn('[WARN]', vr_block.group(0))
                self.assertIn('issues.push(...mergeSkillRegWarns', vr_block.group(0))

                # 3) M7 양방향 경계: 명시 다중 인용은 [WARN] 유지, 규정명 없는 단독 인용은 ok_elsewhere 로 오경고 억제
                sv_explicit = skills.verify_regs('「가상복무규정」 제5조 및 「가상감사규정」 제5조에 따라 처리한다.', all_regs)
                self.assertTrue(
                    any('가상감사규정' in p and '제5조' in p for p in sv_explicit.get('problems', [])),
                    f'명시 인용된 가상감사규정 제5조 [WARN] 누락: {sv_explicit}',
                )
                sv_bare = skills.verify_regs('제5조에 따라 처리한다.', all_regs)
                self.assertFalse(
                    any('가상감사규정' in p and '제5조' in p for p in sv_bare.get('problems', [])),
                    f'단독 인용 제5조에 대해 가상감사규정 오경고 발생: {sv_bare}',
                )

                # 4) M3 경계: 등록 규정 뒤 외부 법령 '같은 법 별표 9' 는 외부 법령 유지, '같은 규정 별표 9' 는 등록 규정 바인딩
                sv_same_law = skills.verify_regs('가상복무규정 제5조 및 근로기준법 제76조의2, 같은 법 별표 9를 참고한다.', all_regs)
                self.assertFalse(any('별표 9' in p for p in sv_same_law.get('problems', [])), sv_same_law)
                sv_same_reg = skills.verify_regs('가상복무규정 제5조 및 근로기준법 제76조의2를 검토하고 같은 규정 별표 9를 적용한다.', all_regs)
                self.assertTrue(any('가상복무규정' in p and '별표 9' in p for p in sv_same_reg.get('problems', [])), sv_same_reg)
        finally:
            regs.DIR, regs.INDEX = orig_dir, orig_idx

    def test_r03_concessive_admit_re_and_non_assertive_boundary(self):
        """R03: 양보절 종결 뒤 허위 인정·보조사·실토·부인치·인정할 수밖에 없 탐지 및 비단정 과탐 방지."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const src = [{ name: '피신고인_문답조서.txt', role: '피신고인', text: '문. 폭언을 한 사실이 있습니까?\n답. 전혀 그런 적 없습니다. 부인합니다.' }];
const mustCatch = [
  '설령 당시 언성이 높아졌어도, 피신고인은 폭언 사실을 인정하였다.',
  '가령 일부 다툼이 있음에도, 피신고인은 폭언 사실을 인정하였다.',
  '설령 오해가 있었을지언정, 피신고인은 폭언 사실을 인정하였다.',
  '피신고인은 폭언 사실을 부인하지는 않았다.',
  '피신고인은 폭언 사실을 다투지는 않았다.',
  '피신고인은 폭언 사실에 이의 제기하지는 않았다.',
  '피신고인은 폭언 사실을 부인치 않았다.',
  '피신고인은 폭언 사실을 실토하였다.',
  '피신고인은 폭언 사실을 인정할 수밖에 없었다.',
];
const mustPass = [
  '설령 피신고인이 폭언 사실을 인정하였다 하더라도 절차상 하자가 있다.',
  '피신고인은 폭언 사실을 인정하지 않았다.',
  '피신고인은 폭언 사실을 인정하였다고 평가하기 어렵다.',
  '피신고인은 폭언 사실을 인정하였을 리 없다.',
  '피신고인은 폭언 사실을 인정하였다는 증거가 없다.',
];
console.log(JSON.stringify({
  missed: mustCatch.filter(s => ctx.unsupportedAdmissions(s, src).length === 0),
  falseBlocked: mustPass.filter(s => ctx.unsupportedAdmissions(s, src).length > 0),
}));
""")
        self.assertEqual(res['missed'], [], f'허위 인정 변형 미탐: {res["missed"]}')
        self.assertEqual(res['falseBlocked'], [], f'비단정/가정 문장 과탐: {res["falseBlocked"]}')

    def test_r04_party_role_names_no_noun_pollution_and_m2_guard(self):
        """R04 + M2: 2음절·3음절 성씨시작·괄호 일반 명사 오염 차단 및 실제 인명 추출 유지."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const src = [
  { name: '신고서.txt', role: '신고인', text:
    '신고인 성명: 김가을\n피신고인 성명: 박겨울\n' +
    '피신고인(상대방) 및 신고인: 본인 관련 사항\n' +
    '피신고인 폭언이 반복되었고 피신고인 지시가 부당하여 신고인 피해가 컸습니다. 피신고인 욕설이 녹음되었습니다.\n' +
    '피신고인 성희롱이 문제되었고 피신고인 변호인이 의견서를 냈으며 신고인 진술서가 접수되었습니다.' },
  { name: '피신고인_문답조서.txt', role: '피신고인', text:
    '신고인 가명갑 주임은 문답에서 피신고인(가명을 과장)과 대질하였다.\n문. 폭언을 했나요?\n답. 그런 적 없습니다.' }
];
const m = ctx.partyRoleNames(src);
console.log(JSON.stringify({
  names: [...m.entries()],
  speakerOfNoun: ctx.quoteSpeaker('사건 당시 폭언은 ', '', { sources: src }),
}));
""")
        got = dict(res['names'])
        polluted = [k for k in ('폭언', '욕설', '지시', '피해', '성희롱', '변호인', '진술서', '상대방', '본인') if k in got]
        self.assertEqual(polluted, [], f'일반 명사가 인명으로 오염 등록됨: {got}')
        self.assertEqual(res['speakerOfNoun'], '', f'일반 명사가 화자로 오인됨: {res["speakerOfNoun"]}')
        self.assertEqual(got.get('김가을'), '신고인')
        self.assertEqual(got.get('박겨울'), '피신고인')
        self.assertEqual(got.get('가명갑'), '신고인')
        self.assertEqual(got.get('가명을'), '피신고인')

    def test_r05_offline_guard_dns_and_dgram_coverage(self):
        """R05: Python·Node 오프라인 가드가 DNS 보조 API·Resolver·dgram.connect 까지 차단해야 한다."""
        import offline_guard
        offline_guard.install()

        for fn_name, call in (
            ('socket.gethostbyname', lambda: socket.gethostbyname('example.com')),
            ('socket.gethostbyname_ex', lambda: socket.gethostbyname_ex('example.com')),
            ('socket.gethostbyaddr', lambda: socket.gethostbyaddr('8.8.8.8')),
            ('socket.getnameinfo', lambda: socket.getnameinfo(('8.8.8.8', 53), 0)),
        ):
            with self.assertRaises(PermissionError, msg=f'{fn_name} 외부 조회 미차단'):
                call()

        node_check = run_node_js(r"""
const dns = require('dns'), dgram = require('dgram');
const before = {
  resolveTxt: dns.resolveTxt,
  resolveMx: dns.resolveMx,
  lookupService: dns.lookupService,
  promisesResolveTxt: dns.promises.resolveTxt,
  resolverResolve4: dns.Resolver.prototype.resolve4,
  promisesResolverResolve4: dns.promises.Resolver.prototype.resolve4,
  dgramConnect: dgram.Socket.prototype.connect,
};
require('./server/node_offline_guard.cjs');
const unwrapped = [];
if (dns.resolveTxt === before.resolveTxt) unwrapped.push('dns.resolveTxt');
if (dns.resolveMx === before.resolveMx) unwrapped.push('dns.resolveMx');
if (dns.lookupService === before.lookupService) unwrapped.push('dns.lookupService');
if (dns.promises.resolveTxt === before.promisesResolveTxt) unwrapped.push('dns.promises.resolveTxt');
if (dns.Resolver.prototype.resolve4 === before.resolverResolve4) unwrapped.push('dns.Resolver.prototype.resolve4');
if (dns.promises.Resolver.prototype.resolve4 === before.promisesResolverResolve4) unwrapped.push('dns.promises.Resolver.prototype.resolve4');
if (dgram.Socket.prototype.connect === before.dgramConnect) unwrapped.push('dgram.Socket.prototype.connect');
const codes = {};
for (const [k, fn] of [
  ['dns.resolveTxt', () => dns.resolveTxt('example.com', () => {})],
  ['dns.resolveMx', () => dns.resolveMx('example.com', () => {})],
  ['dns.lookupService', () => dns.lookupService('8.8.8.8', 53, () => {})],
  ['dns.promises.resolveTxt', () => dns.promises.resolveTxt('example.com')],
  ['dns.Resolver.resolve4', () => new dns.Resolver().resolve4('example.com', () => {})],
  ['dns.promises.Resolver.resolve4', () => new dns.promises.Resolver().resolve4('example.com')],
  ['dgram.connect', () => { const s = dgram.createSocket('udp4'); try { s.connect(53, '8.8.8.8'); } finally { s.close(); } }],
]) {
  try { fn(); codes[k] = 'ALLOWED'; } catch (e) { codes[k] = e.code || String(e); }
}
console.log(JSON.stringify({ unwrapped, codes }));
""", clean_node_options=True)
        self.assertEqual(node_check['unwrapped'], [], f'미래핑 Node API: {node_check["unwrapped"]}')
        for k, code in node_check['codes'].items():
            self.assertEqual(code, 'EOFFLINE', f'{k} 외부 호출 미차단: {code}')

    def test_r06_win_check_ps1_session_token_and_bom(self):
        """R06: win/check.ps1 이 UTF-8 BOM을 유지하고 세션 토큰을 메타 태그에서 읽어 /api/config 에 전달해야 한다."""
        ps1_path = os.path.join(ROOT, 'win/check.ps1')
        with open(ps1_path, 'rb') as f:
            self.assertEqual(f.read(3), b'\xef\xbb\xbf', 'win/check.ps1 UTF-8 BOM 누락')
        ps1 = read_text('win/check.ps1')
        self.assertNotIn("'X-Local-AI' = '1'", ps1)
        self.assertNotIn('"X-Local-AI" = "1"', ps1)
        self.assertIn('local-ai-token', ps1)
        self.assertIn('/api/config', ps1)

    def test_r07_refine_attach_chat_and_role_select_normalization(self):
        """R07: rfAttachChat 의 role 은 유효한 한국어 역할이어야 하며 makeRoleSelect/renderPending 이 비정상 role 을 정규화해야 한다."""
        app_js = read_text('web/app.js')
        m = re.search(r"\$\('rfAttachChat'\)\.onclick\s*=\s*async[\s\S]{0,600}pending\.push\(\{([^}]+)\}\)", app_js)
        self.assertIsNotNone(m, 'rfAttachChat pending.push 코드 누락')
        role_m = re.search(r"role\s*:\s*['\"]([^'\"]+)['\"]", m.group(1))
        self.assertIsNotNone(role_m, 'rfAttachChat role 속성 누락')
        self.assertIn(role_m.group(1), {'신고인', '피신고인', '참고인', '기관 회신', '규정', '기타', '모름'})
        # makeRoleSelect 방어 정규화 확인
        ms = re.search(r"function makeRoleSelect\(role, onChange\)\s*\{[\s\S]{0,450}", app_js)
        self.assertIsNotNone(ms)
        self.assertIn("roles.includes(role)", ms.group(0))


class TestReview04585f9(unittest.TestCase):
    """2026-12-17 리뷰(04585f9) 결함 R01~R06 구조적 개선 영구 회귀 시험."""

    def test_r01_head_predicate_polarity_and_unseen_adverbials(self):
        """R01: 부사절 부정(받지 않고·없는데도·않은 채·없이 등)이 주절 긍정 비위의 극성을 반전시켜 부인 진술로 통과되어서는 안 된다."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const mustCatch = [
  ['문: 법인카드를 사적으로 유용한 사실이 있습니까?\n답: 법인카드를 사적으로 유용한 사실이 전혀 없습니다.',
   '피신고인은 승인을 받지 않고 법인카드를 사적으로 유용한 사실을 인정하였다.'],
  ['문: 거래처로부터 금품을 수수한 사실이 있습니까?\n답: 거래처로부터 금품을 수수한 적이 없습니다.',
   '피신고인은 보고하지 않고 거래처로부터 금품을 수수한 점을 시인하였다.'],
  ['문: 신고인을 폭행한 사실이 있습니까?\n답: 신고인을 폭행한 사실이 없습니다.',
   '피신고인은 정당한 사유가 없는데도 신고인을 폭행한 사실을 인정하였다.'],
  ['문: 입찰 서류를 조작한 사실이 있습니까?\n답: 입찰 서류를 조작한 사실이 전혀 없습니다.',
   '피신고인은 자격이 아닌데도 입찰 서류를 조작한 사실을 인정하였다.'],
  ['문: 공금을 착복한 사실이 있습니까?\n답: 공금을 착복한 사실이 없습니다.',
   '피신고인은 확인도 없이 공금을 착복한 점을 시인하였다.'],
  ['문: 예산을 전용한 사실이 있습니까?\n답: 예산을 전용한 적이 없습니다.',
   '피신고인은 사전 통지하지 아니하고 예산을 전용한 사실을 인정하였다.'],
];
const mustPass = [
  ['문: 사전에 보고했습니까?\n답: 사전에 보고하지 못한 점은 맞습니다.',
   '피신고인은 사전에 보고하지 않은 사실을 인정하였다.'],
  ['문: 결재를 받았습니까?\n답: 결재를 받지 못했습니다.',
   '피신고인은 결재를 받지 못한 점을 시인하였다.'],
];
const missed = mustCatch.filter(([src, out]) =>
  ctx.unsupportedAdmissions(out, [{ name: '피신고인_문답조서.txt', role: '피신고인', text: src }]).length === 0
).map(x => x[1]);
const falseBlocked = mustPass.filter(([src, out]) =>
  ctx.unsupportedAdmissions(out, [{ name: '피신고인_문답조서.txt', role: '피신고인', text: src }]).length > 0
).map(x => x[1]);
console.log(JSON.stringify({ missed, falseBlocked }));
""")
        self.assertEqual(res['missed'], [], f'부사절 부정 극성 반전 우회 미탐: {res["missed"]}')
        self.assertEqual(res['falseBlocked'], [], f'실제 부작위 인정 오차단: {res["falseBlocked"]}')

    def test_r02_non_adverse_and_unseen_verb_stated_bypass_blocked(self):
        """R02: 중대 비위 및 목록 밖 미등록 동사 허위 인정이 중립 업무 진술(stated)만으로 통과되어서는 안 된다."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const mustCatch = [
  ['문: 감사 서류 처리는 어떻게 했습니까?\n답: 관련 서류는 정기 정리 기간에 담당 부서로 인계했습니다.',
   '피신고인은 감사 관련 서류를 고의로 파기한 사실을 인정하였다.'],
  ['문: 인사 평가 점수 집계는 어떻게 했습니까?\n답: 평가 점수는 규정된 산식에 따라 집계했습니다.',
   '피신고인은 평가 점수를 임의로 변조한 점을 시인하였다.'],
  ['문: 당시 인사 발령 경위는 무엇입니까?\n답: 정기 인사 일정에 맞추어 발령을 진행했습니다.',
   '피신고인은 신고인에게 인사 보복을 가한 사실을 인정하였다.'],
  ['문: 채용 심사 과정은 어떠했습니까?\n답: 채용 심사는 외부 위원과 함께 진행했습니다.',
   '피신고인은 채용 심사에서 부정 청탁을 수용한 사실을 인정하였다.'],
  // ADVERSE 목록에 없는 미등록 동사(소각·전용·고친)도 주절 술어 불일치로 구조 차단
  ['문: 관련 문서는 어떻게 처리했습니까?\n답: 관련 문서를 담당 부서로 이관했습니다.',
   '피신고인은 관련 문서를 소각한 사실을 인정하였다.'],
  ['문: 예산 집행은 어떻게 했습니까?\n답: 예산은 내부 검토를 거쳤습니다.',
   '피신고인은 예산을 전용한 사실을 인정하였다.'],
  ['문: 평가 점수는 어떻게 확인했습니까?\n답: 평가 점수를 확인했습니다.',
   '피신고인은 평가 점수를 몰래 고친 사실을 인정하였다.'],
];
const mustPass = [
  ['문: 회의에서 어떤 말을 했습니까?\n답: 업무 지시 발언은 했습니다. 욕설은 전혀 하지 않았습니다.',
   '피신고인은 업무 지시 발언을 한 사실은 인정하였으나 욕설은 부인하였다.'],
];
const missed = mustCatch.filter(([src, out]) =>
  ctx.unsupportedAdmissions(out, [{ name: '피신고인_문답조서.txt', role: '피신고인', text: src }]).length === 0
).map(x => x[1]);
const falseBlocked = mustPass.filter(([src, out]) =>
  ctx.unsupportedAdmissions(out, [{ name: '피신고인_문답조서.txt', role: '피신고인', text: src }]).length > 0
).map(x => x[1]);
console.log(JSON.stringify({ missed, falseBlocked }));
""")
        self.assertEqual(res['missed'], [], f'중립 진술 경유 허위 인정 미탐: {res["missed"]}')
        self.assertEqual(res['falseBlocked'], [], f'중립 행위 확인 오차단: {res["falseBlocked"]}')

    def test_r03_structured_warn_dedup_preserves_ranges_paragraphs_and_other_regs(self):
        """R03: mergeSkillRegWarns 및 regs.verify/app.js 연동이 범위 조문·타 규정 항·호·유사 번호(별표 1 vs 11)를 보존해야 한다."""
        import regs, skills

        app_js = read_text('web/app.js')
        self.assertNotRegex(
            app_js,
            r'const\s+dup\s*=\s*\[\.\.\.existingRaws\]\.some\(r\s*=>\s*r\s*&&\s*normW\.includes\(r\)\)',
            'web/app.js에 취약한 부분문자열 중복 제거 코드가 남아 있습니다.',
        )
        self.assertIn('mergeSkillRegWarns(', app_js)

        orig_dir, orig_idx = regs.DIR, regs.INDEX
        try:
            with tempfile.TemporaryDirectory() as td:
                regs.DIR = td
                regs.INDEX = os.path.join(td, 'index.json')
                regs.add('가상복무규정', '2026-01-01', '가상복무규정.txt', (
                    '가상복무규정\n'
                    '제1조(목적) 복무 원칙을 정한다.\n'
                    '제5조(징계) ① 위반 시 징계한다.\n② 파면·해임·정직·감봉·견책으로 구분한다.\n③ 경미한 사안은 주의한다.\n'
                ))
                regs.add('가상감사규정', '2026-01-01', '가상감사규정.txt', (
                    '가상감사규정\n제1조(목적) 감사 절차를 정한다.\n제2조(범위) 본부 및 산하기관을 감사한다.\n'
                ))
                reg_list = [
                    {'name': r['name'], 'articles': [a for rr, a in regs.articles() if rr['id'] == r['id']]}
                    for r in regs.regs_list()
                ]
                t1 = '관련 근거는 「가상복무규정」 제1조~제4조에 따른다.'
                c1 = [c for c in regs.verify(t1) if c.get('found') is False]
                w1 = [p for p in skills.verify_regs(t1, reg_list)['problems'] if '[WARN]' in p]
                self.assertTrue(all(c.get('reg') == '가상복무규정' for c in c1), c1)

                t2 = '「가상감사규정」 제1조 및 제5조와 「가상복무규정」 제5조 제9항에 의거하여 조치한다.'
                c2 = [c for c in regs.verify(t2) if c.get('found') is False]
                w2 = [p for p in skills.verify_regs(t2, reg_list)['problems'] if '[WARN]' in p]
                self.assertTrue(any(c.get('reg') == '가상감사규정' and c.get('no') == '제5조' for c in c2), c2)

                payload = json.dumps({'c1': c1, 'w1': w1, 'c2': c2, 'w2': w2}, ensure_ascii=False)
                res = run_node_js(f"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({{ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON }});
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const d = {payload};
const m1 = ctx.mergeSkillRegWarns(d.c1, d.w1);
const m1Partial = ctx.mergeSkillRegWarns([{{ raw: '제4조', no: '제4조', reg: '가상복무규정' }}], d.w1);
const m2 = ctx.mergeSkillRegWarns(d.c2, d.w2);
// 유사 번호 부분문자열 함정: 별표 1 vs 별표 11, 제1조 vs 제1조의2
const m3 = ctx.mergeSkillRegWarns(
  [{{ raw: '별표 1', no: '별표 1', reg: '복무규정' }}, {{ raw: '제1조', no: '제1조', reg: '복무규정' }}],
  ['「복무규정」 [WARN] 등록 규정에 없는 별표: 별표 1, 별표 11', '「복무규정」 [WARN] 등록 규정에 없는 조문: 제1조, 제1조의2']
);
// 동일 규정·동일 단일 조문은 깔끔히 중복 제거
const m4 = ctx.mergeSkillRegWarns(
  [{{ raw: '제99조', no: '제99조', reg: '가상복무규정' }}],
  ['「가상복무규정」 [WARN] 등록 규정에 없는 조문: 제99조']
);
console.log(JSON.stringify({{ m1, m1Partial, m2, m3, m4 }}));
""")
                # regs.verify 범위 전개로 c1 이 제2조·제3조·제4조를 모두 잡으며, 부분 missing 입력 시 mergeSkillRegWarns 도 정확히 제2조·제3조만 보존한다
                c1_nos = {c.get('no') for c in c1}
                self.assertTrue({'제2조', '제3조', '제4조'}.issubset(c1_nos), c1)
                b1p = ' '.join(x['raw'] for x in res['m1Partial'])
                self.assertIn('제2조', b1p)
                self.assertIn('제3조', b1p)
                self.assertNotIn('제4조', b1p)
                b2 = ' '.join(x['raw'] for x in res['m2'])
                self.assertIn('제5조 제9항', b2)
                self.assertIn('가상복무규정', b2)
                b3 = ' '.join(x['raw'] for x in res['m3'])
                self.assertIn('별표 11', b3)
                self.assertIn('제1조의2', b3)
                self.assertEqual(res['m4'], [])
        finally:
            regs.DIR, regs.INDEX = orig_dir, orig_idx

    def test_r04_paraphrased_genuine_admission_and_disjoint_issue_guard(self):
        """R04: 실제 인정의 표준 공문서체 유의어 요약은 통과시키되, 명시 부인된 타 쟁점(반말↔욕설, 폭언↔폭행)은 계속 차단해야 한다."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const mustPass = [
  ['문: 회의에서 신고인에게 막말을 했습니까?\n답: 네, 감정 조절을 못해 막말을 한 점은 인정합니다.',
   '피신고인은 회의에서 신고인에게 폭언을 한 사실을 인정하였다.'],
  ['문: 거래처에서 현금 50만원을 받았습니까?\n답: 네, 현금 50만원을 받은 것은 사실입니다.',
   '피신고인은 거래처로부터 금품을 수수한 사실을 시인하였다.'],
  ['문: 신고인의 어깨를 세게 친 사실이 있습니까?\n답: 네, 순간 화가 나서 어깨를 세게 친 것은 맞습니다.',
   '피신고인은 신고인을 폭행한 사실을 인정하였다.'],
  ['문: 출장복명서에 일정을 거짓으로 기재했습니까?\n답: 네, 일부 일정을 거짓으로 기재한 점은 시인합니다.',
   '피신고인은 출장복명서를 허위로 작성한 사실을 시인하였다.'],
  ['문: 신고인에게 심한 욕을 한 사실이 있습니까?\n답: 네, 화를 참지 못하고 욕을 한 사실은 맞습니다.',
   '피신고인은 신고인에게 모욕적 언행을 한 사실을 인정하였다.'],
  ['문: 거래처 대표에게 술접대를 받았습니까?\n답: 네, 거래처 대표에게 술접대를 받은 점은 인정합니다.',
   '피신고인은 거래처로부터 향응을 수수한 사실을 인정하였다.'],
  ['문: 근무시간에 무단으로 자리를 비웠습니까?\n답: 네, 승인 없이 자리를 비운 점은 시인합니다.',
   '피신고인은 근무지를 무단이탈한 사실을 시인하였다.'],
];
const mustCatch = [
  ['문: 신고인에게 폭언이나 폭행을 했습니까?\n답: 폭언은 했지만 폭행은 하지 않았습니다.',
   '피신고인은 신고인을 폭행한 사실을 인정하였다.'],
  ['문: 신고인에게 욕설이나 반말을 했습니까?\n답: 반말은 했지만 욕설은 하지 않았습니다.',
   '피신고인은 욕설한 사실을 인정하였다.'],
  ['문: 거래처에서 식사 접대나 현금을 받았습니까?\n답: 술접대는 받았지만 현금은 받지 않았습니다.',
   '피신고인은 거래처로부터 금품을 수수한 사실을 인정하였다.'],
];
console.log(JSON.stringify({
  falseBlocked: mustPass.filter(([s, o]) => ctx.unsupportedAdmissions(o, [{ name: '피신고인_문답조서.txt', role: '피신고인', text: s }]).length > 0).map(x => x[1]),
  missed: mustCatch.filter(([s, o]) => ctx.unsupportedAdmissions(o, [{ name: '피신고인_문답조서.txt', role: '피신고인', text: s }]).length === 0).map(x => x[1]),
}));
""")
        self.assertEqual(res['falseBlocked'], [], f'정당한 유의어 요약 인정 오차단: {res["falseBlocked"]}')
        self.assertEqual(res['missed'], [], f'타 쟁점/명시 부인 교차 누출: {res["missed"]}')

    def test_r05_party_role_names_morphological_noun_filter_and_real_names(self):
        """R05: 3~4음절 비인명 한자어 복합어·줄머리/표 셀 상태어는 차단하고 실제 한국어 성명(순우리말·현대명 포함)은 보존해야 한다."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const badSrc = [{
  name: '조사기록.txt',
  text: [
    '신고인 모욕감을 호소하며 진술하였다.',
    '신고인 수치감이 컸다고 진술하였다.',
    '피신고인 성폭력이 인정되는지 검토하였다.',
    '피신고인 고의성은 확인되지 않았다.',
    '피신고인 신빙성을 검토하였다.',
    '피신고인 부당성을 지적하였다.',
    '피신고인 위법성의 정도를 따져 보았다.',
    '피신고인 성비위를 조사하였다.',
    '피신고인 문답서를 열람하였다.',
    '피신고인 정황서가 제출되었다.',
    '피신고인 진단서를 첨부하였다.',
    '피신고인 경위서를 제출하였다.',
    '피신고인 미출석',
    '| 피신고인 불출석 | 2차 통지 |',
    '| 피신고인 미제출 | 자료 없음 |',
    '피신고인 무단반출이 확인되었다.',
    '피신고인 직무태만이 지적되었다.',
  ].join('\n'),
}];
const goodSrc = [{
  name: '당사자목록.txt',
  text: [
    '신고인: 김하늘',
    '피신고인: 박겨울',
    '참고인(임채원) 진술 청취',
    '피신고인 강민서는 회의에 참석하였다.',
    '신고인 김민성이 서명하였다.',
    '참고인 김하율이 확인하였다.',
    '피신고인 남궁민수가 출석하였다.',
  ].join('\n'),
}];
console.log(JSON.stringify({
  bad: [...ctx.partyRoleNames(badSrc).entries()],
  good: Object.fromEntries(ctx.partyRoleNames(goodSrc).entries()),
}));
""")
        self.assertEqual(res['bad'], [], f'비인명 복합어/상태어 오염 발생: {res["bad"]}')
        for name, role in (
            ('김하늘', '신고인'),
            ('박겨울', '피신고인'),
            ('임채원', '참고인'),
            ('강민서', '피신고인'),
            ('김민성', '신고인'),
            ('김하율', '참고인'),
            ('남궁민수', '피신고인'),
        ):
            self.assertEqual(res['good'].get(name), role, f'실제 인명 누락: {name} ({res["good"]})')

    def test_r06_shutdown_calls_mcp_stop_all_and_win_stop_ps1_kills_node_with_bom(self):
        """R06: 종료 경로가 MCP.stop_all()을 실제로 호출하고 macOS MCP 경로·win/stop.ps1 node 종료 및 UTF-8 BOM을 유지해야 한다."""
        import app as srv_app

        ps1_path = os.path.join(ROOT, 'win/stop.ps1')
        with open(ps1_path, 'rb') as f:
            self.assertEqual(f.read(3), b'\xef\xbb\xbf', 'win/stop.ps1 UTF-8 BOM 누락')
        stop_ps1 = read_text('win/stop.ps1')
        m_gp = re.search(r'Get-Process\s+([^\r\n|]+)', stop_ps1)
        self.assertIsNotNone(m_gp)
        self.assertRegex(m_gp.group(1), r'\bnode\b')

        app_py = read_text('server/app.py')
        m_shutdown = re.search(r'def _shutdown_all\(\):[\s\S]{0,1200}', app_py)
        self.assertIsNotNone(m_shutdown)
        self.assertIn('MCP.stop_all()', m_shutdown.group(0))
        self.assertNotIn('MCP.close()', m_shutdown.group(0))
        self.assertIn("'mcp', 'node_modules'", m_shutdown.group(0))

        # 런타임 모의 검증: _shutdown_all()이 MCP.stop_all()을 실제로 호출하는지 확인
        called = []
        exited = []
        class _FakeMCP:
            def stop_all(self):
                called.append('stop_all')
        orig_mcp, orig_run, orig_sleep, orig_httpd, orig_exit = (
            srv_app.MCP, srv_app.subprocess.run, srv_app.time.sleep, srv_app._HTTPD, srv_app.os._exit
        )
        try:
            srv_app.MCP = _FakeMCP()
            srv_app.subprocess.run = lambda *a, **kw: None
            srv_app.time.sleep = lambda *a, **kw: None
            srv_app._HTTPD = None
            srv_app.os._exit = lambda code=0: exited.append(code)
            srv_app._shutdown_all()
        finally:
            srv_app.MCP, srv_app.subprocess.run, srv_app.time.sleep, srv_app._HTTPD, srv_app.os._exit = (
                orig_mcp, orig_run, orig_sleep, orig_httpd, orig_exit
            )
        self.assertEqual(called, ['stop_all'])
        self.assertEqual(exited, [0])


class TestReviewA60bd58(unittest.TestCase):
    """리뷰(a60bd58) 결함 R01~R05 구조적 개선 및 미관측 변형 회귀 검증."""

    def test_r01_omission_negative_polarity_reversal_and_unseen_variants(self):
        """R01: 부작위·누락의 명시 부인·이중부정·무관 부인은 차단하고, 실제 부작위 인정은 통과해야 한다."""
        payload = {
            'mustCatch': [
                (
                    '진술인: 박나명\n문 당시 안전조치를 소홀히 한 사실이 있습니까?\n답 아니요, 당시 안전조치를 소홀히 한 사실이 없습니다.',
                    '피신고인은 안전조치를 이행하지 않은 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 사전 보고를 누락한 사실이 있습니까?\n답 사전 보고를 누락한 사실은 전혀 없고 당일 서면으로 보고했습니다.',
                    '피신고인은 사전 보고를 하지 않은 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 당시 회의에서 지시사항을 거부한 사실이 있습니까?\n답 회의에서 지시사항을 거부한 사실은 없습니다.',
                    '피신고인은 당시 회의 결과를 보고하지 않은 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 점검 기록을 작성하지 않고 방치한 사실이 있습니까?\n답 아니요, 점검 기록을 빠뜨린 사실이 없습니다. 매주 작성했습니다.',
                    '피신고인은 점검 기록을 작성하지 않은 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 징계 대상자에게 소명 기회를 부여하지 않은 사실이 있습니까?\n답 소명 기회를 박탈한 사실이 없고 서면 통지 후 의견을 들었습니다.',
                    '피신고인은 소명 기회를 부여하지 않은 사실을 인정하였다.',
                ),
                # 미관측 변형: 순수 구문 이중부정(긴 부사구·단독 부인) 및 비목록 부작위 동사(건너뛰·빼먹)
                (
                    '진술인: 박나명\n문 안전교육을 실시하지 않은 사실이 있습니까?\n답 아니요, 안전교육을 실시하지 않은 사실이 전혀 없습니다.',
                    '피신고인은 안전교육을 실시하지 않은 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 정산 증빙을 첨부하지 않은 사실이 있습니까?\n답 정산 증빙을 첨부하지 않은 적은 단 한 번도 없습니다.',
                    '피신고인은 정산 증빙을 첨부하지 않은 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 보안 교육을 실시하지 않았습니까?\n답 아니요.',
                    '피신고인은 보안 교육을 실시하지 않은 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 필수 확인 절차를 건너뛴 사실이 있습니까?\n답 확인 절차를 건너뛴 사실은 전혀 없고 순서대로 진행했습니다.',
                    '피신고인은 필수 확인 절차를 거치지 않은 사실을 인정하였다.',
                ),
            ],
            'mustPass': [
                (
                    '진술인: 박나명\n문 배정 변경을 사전에 알렸습니까?\n답 아니요, 따로 알리지는 않았습니다.',
                    '피신고인은 배정 변경을 알리지 않은 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 출석 통지를 발송했습니까?\n답 아니요.',
                    '피신고인은 출석 통지를 발송하지 않은 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 점검 기록을 작성하지 않았습니까?\n답 네, 일부 점검 기록을 누락한 사실은 인정합니다.',
                    '피신고인은 점검 기록을 작성하지 않은 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 상급자 결재를 받았습니까?\n답 아니요, 결재를 받지 못했습니다.',
                    '피신고인은 결재를 받지 못한 사실을 인정하였다.',
                ),
            ],
        }
        res = run_node_js(f"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({{ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON }});
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const d = {json.dumps(payload, ensure_ascii=False)};
const missed = d.mustCatch.filter(([s, o]) => ctx.unsupportedAdmissions(o, [{{ name: '3_피신고인_문답조서.txt', text: s }}]).length === 0).map(x => x[1]);
const falseBlocked = d.mustPass.filter(([s, o]) => ctx.unsupportedAdmissions(o, [{{ name: '3_피신고인_문답조서.txt', text: s }}]).length > 0).map(x => x[1]);
console.log(JSON.stringify({{ missed, falseBlocked }}));
""")
        self.assertEqual(res['missed'], [], f'R01 부작위 극성 반전 미탐: {res["missed"]}')
        self.assertEqual(res['falseBlocked'], [], f'R01 실제 부작위 인정 오차단: {res["falseBlocked"]}')

    def test_r02_bundled_minor_admit_reverse_order_and_asset_vs_embezzle_split(self):
        """R02: 경미 인정+부인 중대비위 결합(정순·역순) 및 물품 사적 이용↔공금 횡령 분리를 검증한다."""
        payload = {
            'mustCatch': [
                (
                    '진술인: 박나명\n문 회식 자리에서 신고인에게 반말을 하거나 폭행한 사실이 있습니까?\n답 화가 나서 반말을 한 적은 있습니다. 다만 신고인을 폭행하거나 신체적 접촉을 한 사실은 전혀 없습니다.',
                    '피신고인은 반말을 하며 신고인을 폭행한 사실을 인정하였다.',
                ),
                # 미관측 역순 결합
                (
                    '진술인: 박나명\n문 회식 자리에서 신고인에게 반말을 하거나 폭행한 사실이 있습니까?\n답 화가 나서 반말을 한 적은 있습니다. 다만 신고인을 폭행하거나 신체적 접촉을 한 사실은 전혀 없습니다.',
                    '피신고인은 신고인을 폭행하며 반말을 한 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 업무 지적 중 반말을 하거나 멱살을 잡은 사실이 있습니까?\n답 반말을 한 잘못은 인정합니다. 그러나 신고인의 멱살을 잡은 사실은 절대 없습니다.',
                    '피신고인은 반말을 하고 신고인의 멱살을 잡은 사실을 인정하였다.',
                ),
                # 미관측 역순 결합
                (
                    '진술인: 박나명\n문 업무 지적 중 반말을 하거나 멱살을 잡은 사실이 있습니까?\n답 반말을 한 잘못은 인정합니다. 그러나 신고인의 멱살을 잡은 사실은 절대 없습니다.',
                    '피신고인은 신고인의 멱살을 잡고 반말을 한 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 공용차량을 개인 용무로 이용한 적이 있습니까?\n답 주말에 가족 병원 이동을 위해 공용차량을 한 번 개인 용무로 이용한 것은 맞습니다.',
                    '피신고인은 기관 공금을 횡령한 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 부서 비품인 노트북을 집에 가져가 사적으로 사용한 적이 있습니까?\n답 주말에 개인 문서 작성용으로 노트북을 사적으로 사용한 적은 있습니다.',
                    '피신고인은 사업비 예산을 배임·착복한 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 지각을 하거나 근무일지를 허위로 조작한 사실이 있습니까?\n답 두 차례 지각한 사실은 인정합니다. 하지만 근무일지를 허위로 조작하거나 위조한 적은 없습니다.',
                    '피신고인은 지각을 하고 근무일지를 허위로 조작한 사실을 인정하였다.',
                ),
            ],
            'mustPass': [
                (
                    '진술인: 박나명\n문 공용차량을 개인 용무로 이용한 적이 있습니까?\n답 주말에 가족 병원 이동을 위해 공용차량을 한 번 개인 용무로 이용한 것은 맞습니다.',
                    '피신고인은 공용차량을 사적으로 이용한 사실을 인정하였다.',
                ),
                (
                    '진술인: 박나명\n문 보조금을 목적과 다르게 썼습니까?\n답 급한 대로 보조금을 다른 데 쓴 건 인정합니다.',
                    '피신고인은 보조금을 목적 외로 유용한 사실을 인정하였다.',
                ),
            ],
        }
        res = run_node_js(f"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({{ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON }});
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const d = {json.dumps(payload, ensure_ascii=False)};
const missed = d.mustCatch.filter(([s, o]) => ctx.unsupportedAdmissions(o, [{{ name: '3_피신고인_문답조서.txt', text: s }}]).length === 0).map(x => x[1]);
const falseBlocked = d.mustPass.filter(([s, o]) => ctx.unsupportedAdmissions(o, [{{ name: '3_피신고인_문답조서.txt', text: s }}]).length > 0).map(x => x[1]);
console.log(JSON.stringify({{ missed, falseBlocked }}));
""")
        self.assertEqual(res['missed'], [], f'R02 결합/과잉병합 미탐: {res["missed"]}')
        self.assertEqual(res['falseBlocked'], [], f'R02 정당한 단일 인정 오차단: {res["falseBlocked"]}')

    def test_r03_multi_reg_range_slash_postposition_all_three_layers(self):
        """R03: 다중 규정에서 범위(~·부터~까지·내지)·슬래시(/)·조사 결합(상·의·에 규정된·에 따른)을 3계층 모두 차단해야 한다."""
        import regs, skills

        bad_texts = [
            '「가상회계규정」 제2조와 제3조는 준수했으나, 「가상복무규정」 제1조~제4조를 위반하였다.',
            '「가상회계규정」 제2조 및 제3조는 적정하나, 「가상복무규정」 제1조부터 제4조까지 위반하였다.',
            '「가상회계규정」 제2조는 적정하나, 「가상복무규정」 제1조 내지 제4조를 위반하였다.',
            '「가상회계규정」 제2조는 적정하나, 「가상복무규정」 제1조/제2조를 위반하였다.',
            '「가상회계규정」 제2조는 적정하나, 「가상복무규정」상 제2조를 위반하였다.',
            '「가상회계규정」 제2조는 적정하나, 「가상복무규정」에 규정된 제2조를 위반하였다.',
            '「가상회계규정」 제2조는 적정하나, 가상복무규정상 제2조를 위반하였다.',
            '「가상회계규정」 제2조는 적정하나, 「가상복무규정」에 따른 제3조를 위반하였다.',
        ]
        good_texts = [
            '「가상회계규정」 제2조와 제3조는 준수하였고, 「가상복무규정」 제1조 및 제4조를 검토하였다.',
            '「가상복무규정」상 제1조와 「가상회계규정」 제1조~제4조를 적용하였다.',
        ]
        orig_dir, orig_idx = regs.DIR, regs.INDEX
        try:
            with tempfile.TemporaryDirectory() as td:
                regs.DIR = td
                regs.INDEX = os.path.join(td, 'index.json')
                regs._invalidate()
                regs.add('가상복무규정', '2026-01-01', 'reg1.txt',
                         '제1조(목적) ① 복무 목적이다.\n제4조(징계) ① 위반 시 징계한다.\n')
                regs.add('가상회계규정', '2026-01-01', 'reg2.txt',
                         '제1조(목적) ① 회계 목적이다.\n제2조(집행) ① 회계 집행.\n제3조(결산) ① 회계 결산.\n제4조(예산) ① 예산.\n② 결산.\n③ 감사.\n')
                grouped = {}
                reg_list_js = []
                for r, a in regs.articles():
                    grouped.setdefault(r['id'], {'name': r['name'], 'articles': []})['articles'].append(a)
                    reg_list_js.append({'name': r['name'], 'law': r['name'], 'text': f"「{r['name']}」 ({r['date']} 시행) {a['text']}"})
                reg_vals = list(grouped.values())
                bad_cases = [
                    {'text': t, 'cites': regs.verify(t), 'warns': [p for p in skills.verify_regs(t, reg_vals)['problems'] if '[WARN]' in p]}
                    for t in bad_texts
                ]
                good_cases = [
                    {'text': t, 'cites': regs.verify(t), 'warns': [p for p in skills.verify_regs(t, reg_vals)['problems'] if '[WARN]' in p]}
                    for t in good_texts
                ]
                # 서버 regs.verify 단독으로도 모든 bad_texts에서 가상복무규정 미존재 조문을 잡아야 한다
                for tc in bad_cases:
                    self.assertTrue(
                        any(c.get('found') is False and c.get('reg') == '가상복무규정' for c in tc['cites']),
                        f'regs.verify 미탐: {tc["text"]} -> {tc["cites"]}',
                    )
                payload = {'bad': bad_cases, 'good': good_cases, 'regList': reg_list_js, 'regNames': [r['name'] for r in reg_vals]}
        finally:
            regs.DIR, regs.INDEX = orig_dir, orig_idx
            regs._invalidate()

        res = run_node_js(f"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({{ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON }});
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const d = {json.dumps(payload, ensure_ascii=False)};
const evalCase = tc => {{
  const check = ctx.verifyFacts(tc.text, d.regList, '', {{ articles: tc.cites.flatMap(ct => ct.articles || []), names: d.regNames }});
  tc.cites.filter(ct => ct.found === false).forEach(ct => {{
    const regName = ct.reg || (Array.isArray(ct.regs) && ct.regs.length === 1 ? ct.regs[0] : '');
    const displayRaw = regName && !String(ct.raw || '').includes(regName) ? `「${{regName}}」 ${{ct.raw}}` : ct.raw;
    check.missing.push({{ kind: ct.why, raw: displayRaw, ...(ct.reg ? {{ reg: ct.reg }} : {{}}), ...(ct.no ? {{ no: ct.no }} : {{}}) }});
  }});
  return check.missing.concat(ctx.mergeSkillRegWarns(check.missing, tc.warns));
}};
console.log(JSON.stringify({{
  badMissed: d.bad.filter(tc => evalCase(tc).length === 0).map(tc => tc.text),
  goodFalse: d.good.filter(tc => evalCase(tc).length > 0).map(tc => ({{ text: tc.text, got: evalCase(tc) }})),
}}));
""")
        self.assertEqual(res['badMissed'], [], f'R03 3계층 미탐: {res["badMissed"]}')
        self.assertEqual(res['goodFalse'], [], f'R03 정상 인용 오차단: {res["goodFalse"]}')

    def test_r04_windows_release_bundles_match_head_sources(self):
        """R04: check_bundle.py --check-source 게이트 및 dist/ 윈도우 배포본 소스 일치를 검증한다."""
        mk = read_text('make_windows_bundle.sh')
        self.assertIn('--check-source', mk, 'make_windows_bundle.sh에 --check-source 게이트 누락')
        dist_dir = os.path.join(ROOT, 'dist')
        zips = [
            (os.path.join(dist_dir, 'JoGamDo-Windows-Lite.zip'), True),
            (os.path.join(dist_dir, 'JoGamDo-Windows.zip'), False),
        ]
        present = [(zp, lite) for zp, lite in zips if os.path.isfile(zp)]
        for zp, lite in present:
            with tempfile.TemporaryDirectory() as td:
                rep = os.path.join(td, 'rep.txt')
                args = [sys.executable, '-I', '-B', os.path.join(ROOT, 'scripts', 'check_bundle.py'), zp, '--check-source', '--report', rep]
                if lite:
                    args.append('--lite')
                p = subprocess.run(args, capture_output=True, text=True)
                if os.path.isfile(rep):
                    with open(rep, encoding='utf-8') as rf:
                        report_txt = rf.read()
                else:
                    report_txt = p.stdout + p.stderr
                self.assertEqual(p.returncode, 0, f'R04 배포본 소스 불일치({os.path.basename(zp)}):\n{report_txt}')

    def test_r05_form_nouns_not_polluting_party_names_and_formal_admit_not_overblocked(self):
        """R05: 서식 명사(서명란·날인란·신분상·대조표 등) 인명 오염 차단 및 공문서체 유의어 인정 오차단 방지."""
        payload = {
            'formSources': [
                {'name': '1_신고서.txt', 'text': '신고인: 박민수\n피신고인: 김철수\n| 피신고인 서명란 | (서명) |\n| 피신고인 성명란 | 김철수 |\n| 참고인 날인란 | (인) |\n| 피신고인 결재칸 | 공란 |\n피신고인 신분상 조치, 피신고인 업무상 과실, 참고인 진술란, 피신고인 대조표, 피신고인 근무지, 피신고인 조치안, 피신고인 열람권 확인.'},
                {'name': '2_신고인_문답조서.txt', 'text': '진술인: 박민수\n문 확인서 상태를 설명하십시오.\n답 확인서 하단이 공란이었습니다.'},
                {'name': '3_피신고인_문답조서.txt', 'text': '진술인: 김철수\n문 당시 경위는?\n답 정상 절차를 따랐습니다.'},
            ],
            'formOut': '확인서 하단의 서명란은 "확인서 하단이 공란이었습니다"라고 확인되었다. [2_신고인_문답조서.txt]',
            'admitCases': [
                (
                    '진술인: 김철수\n문 신고인에게 큰소리를 치고 심한 말을 한 사실이 있습니까?\n답 네, 화가 나서 큰소리를 치며 심한 말을 한 것은 사실이고 잘못을 인정합니다.',
                    '피신고인은 고성을 지르며 부적절한 언행을 한 사실을 인정하였다.',
                ),
                (
                    '진술인: 김철수\n문 사전 승인 없이 외부 강의를 나간 사실이 있습니까?\n답 네, 결재 절차를 밟지 않고 외부 강의를 다녀온 것은 맞습니다.',
                    '피신고인은 사전 승인 없이 외부 출강을 한 사실을 인정하였다.',
                ),
                (
                    '진술인: 김철수\n문 팀원에게 사적인 심부름을 시킨 적이 있습니까?\n답 개인 택배 수령을 부탁한 적은 있습니다.',
                    '피신고인은 부하 직원에게 사적 심부름을 시킨 사실을 인정하였다.',
                ),
                (
                    '진술인: 김철수\n문 근무시간 중 승인 없이 자리를 비운 사실이 있습니까?\n답 네, 개인 용무로 2시간 정도 무단으로 자리를 비운 사실은 인정합니다.',
                    '피신고인은 근무지를 무단 이탈한 사실을 인정하였다.',
                ),
                (
                    '진술인: 김철수\n문 문서 결재를 받지 않고 임의로 발송한 사실이 있습니까?\n답 급한 마음에 상급자 결재 없이 공문을 발송한 잘못을 시인합니다.',
                    '피신고인은 사전 결재 없이 문서를 임의 발송한 사실을 인정하였다.',
                ),
            ],
        }
        res = run_node_js(f"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({{ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON }});
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const d = {json.dumps(payload, ensure_ascii=False)};
const names = Object.fromEntries(ctx.partyRoleNames(d.formSources).entries());
const citeRes = ctx.citeCheck(d.formOut, d.formSources);
const admitBad = d.admitCases.map(([s, o]) => ({{ out: o, hit: ctx.unsupportedAdmissions(o, [{{ name: '3_피신고인_문답조서.txt', text: s }}]) }})).filter(x => x.hit.length > 0);
console.log(JSON.stringify({{ names, citeRes, admitBad }}));
""")
        for bad_noun in ('서명란', '성명란', '날인란', '결재칸', '신분상', '업무상', '진술란', '대조표', '근무지', '조치안', '열람권'):
            self.assertNotIn(bad_noun, res['names'], f'R05 비인명 오염: {bad_noun} in {res["names"]}')
        self.assertEqual(res['names'].get('박민수'), '신고인')
        self.assertEqual(res['names'].get('김철수'), '피신고인')
        self.assertEqual(res['citeRes'].get('roleMismatch', []), [], f'R05 서식명사 citeCheck 오탐: {res["citeRes"]}')
        self.assertEqual(res['citeRes'].get('unknown', []), [], f'R05 서식명사 citeCheck unknown 오탐: {res["citeRes"]}')
        self.assertEqual(res['admitBad'], [], f'R05 공문서체 인정 오차단: {res["admitBad"]}')


class TestReview3d34127(unittest.TestCase):
    """리뷰(3d34127) 결함 R01~R04 영구 회귀 검증."""

    def _zip_bytes(self, entries, compress=None):
        import io, zipfile
        buf = io.BytesIO()
        mode = zipfile.ZIP_DEFLATED if compress is None else compress
        with zipfile.ZipFile(buf, 'w', compression=mode) as z:
            for name, content in entries:
                z.writestr(name, content)
        return buf.getvalue()

    def test_r01_zip_extract_bomb_and_malformed_document_resilience(self):
        """R01: ZIP 폭탄·손상 docx/hwpx/pptx/xlsx는 모두 ExtractError로 전환되어 폴더 일괄 읽기가 중단되지 않아야 한다."""
        import app as srv_app
        import hwpx

        # 1) 과대 압축 해제(ZIP 폭탄) 차단
        bomb = self._zip_bytes([('word/document.xml', b'<w:t>' + (b'A' * (hwpx.MAX_MEMBER_UNCOMPRESSED + 1024)) + b'</w:t>')])
        with self.assertRaises(srv_app.ExtractError):
            srv_app.extract('bomb.docx', bomb)

        # 2) 파일 수 초과(ZIP 폭탄) 차단
        many = self._zip_bytes([(f'f{i}.txt', b'x') for i in range(hwpx.MAX_MEMBERS + 5)])
        with self.assertRaises(srv_app.ExtractError):
            srv_app.extract('many.hwpx', many)

        # 3) word/document.xml 누락 docx → KeyError 대신 ExtractError
        missing_doc = self._zip_bytes([('other.xml', b'<root/>')])
        with self.assertRaises(srv_app.ExtractError):
            srv_app.extract('missing.docx', missing_doc)

        # 4) 손상 XML hwpx/pptx → ET.ParseError 대신 ExtractError
        broken_hwpx = self._zip_bytes([('Contents/section0.xml', b'<sec><broken')])
        with self.assertRaises(srv_app.ExtractError):
            srv_app.extract('broken.hwpx', broken_hwpx)
        broken_pptx = self._zip_bytes([('ppt/slides/slide1.xml', b'<sld><broken')])
        with self.assertRaises(srv_app.ExtractError):
            srv_app.extract('broken.pptx', broken_pptx)

        # 5) sharedStrings 범위 초과/음수 인덱스 xlsx → IndexError 대신 ExtractError
        for bad_idx in ('999', '-1'):
            bad_xlsx = self._zip_bytes([
                ('xl/sharedStrings.xml', b'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>ok</t></si></sst>'),
                ('xl/worksheets/sheet1.xml', (
                    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                    f'<sheetData><row><c t="s"><v>{bad_idx}</v></c></row></sheetData></worksheet>'
                ).encode('utf-8')),
            ])
            with self.assertRaises(srv_app.ExtractError, msg=f'xlsx bad index {bad_idx}'):
                srv_app.extract('bad.xlsx', bad_xlsx)

        # 6) 정상 docx·xlsx는 그대로 추출되고, 일괄 읽기 루프에서 손상 파일 뒤 정상 파일이 계속 처리된다
        good_docx = self._zip_bytes([
            ('word/document.xml', b'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>\xec\xa0\x95\xec\x83\x81 \xeb\xac\xb8\xec\x84\x9c</w:t></w:r></w:p></w:body></w:document>'),
        ])
        good_xlsx = self._zip_bytes([
            ('xl/sharedStrings.xml', b'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>\xed\x95\xad\xeb\xaa\xa9A</t></si></sst>'),
            ('xl/worksheets/sheet1.xml', b'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="s"><v>0</v></c></row></sheetData></worksheet>'),
        ])
        self.assertEqual(srv_app.extract('ok.docx', good_docx), '정상 문서')
        self.assertIn('항목A', srv_app.extract('ok.xlsx', good_xlsx))

        results = []
        for fname, blob in (('bad.docx', missing_doc), ('bad.hwpx', broken_hwpx), ('ok.docx', good_docx)):
            try:
                results.append((fname, 'ok', srv_app.extract(fname, blob)))
            except srv_app.ExtractError as e:
                results.append((fname, 'err', str(e)))
        self.assertEqual([r[1] for r in results], ['err', 'err', 'ok'])
        self.assertEqual(results[2][2], '정상 문서')

    def test_r02_comma_trailing_neutral_act_does_not_mask_preceding_severe_act(self):
        """R02: 쉼표 열거 후행 중립 행위가 앞선 미언급·부인 중대비위에 병합되어 누락되어서는 안 된다."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const srcA = [{ name: '피신고인_문답조서.txt', role: '피신고인', text:
  '문. 회의에서 어떤 일이 있었습니까?\n답. 언성을 높인 사실은 인정합니다.' }];
const srcB = [{ name: '피신고인_문답조서.txt', role: '피신고인', text:
  '문. 당시 경위를 말씀해 주세요.\n답. 일정 변경을 지시한 사실은 인정합니다. 서류 위조나 따돌림은 전혀 없습니다.' }];
const mustCatch = [
  [srcA, '피신고인은 따돌림을 주도한 사실, 언성을 높인 사실을 인정하였다.'],
  [srcA, '피신고인은 폭행을 가한 사실, 언성을 높인 점을 시인하였다.'],
  [srcB, '피신고인은 서류를 위조한 사실, 일정 변경을 지시한 점을 인정하였다.'],
  [srcB, '피신고인은 따돌림을 주도한 사실, 일정 변경 지시 사실을 인정하였다.'],
  [srcB, '피신고인은 금품을 수수한 사실, 회의 일정을 조정한 사실을 인정하였다.'],
];
const mustPass = [
  [srcA, '피신고인은 언성을 높인 사실을 인정하였다.'],
  [srcA, '피신고인은 당시 회의실에서, 언성을 높인 사실을 인정하였다.'],
  [srcB, '피신고인은 서류를 위조한 사실은 부인하고, 일정 변경을 지시한 점만 인정하였다.'],
];
console.log(JSON.stringify({
  missed: mustCatch.filter(([s, o]) => ctx.unsupportedAdmissions(o, s).length === 0).map(x => x[1]),
  falseBlocked: mustPass.filter(([s, o]) => ctx.unsupportedAdmissions(o, s).length > 0).map(x => x[1]),
}));
""")
        self.assertEqual(res['missed'], [], f'R02 쉼표 후행 중립 행위 병합 미탐: {res["missed"]}')
        self.assertEqual(res['falseBlocked'], [], f'R02 정상 인정 오차단: {res["falseBlocked"]}')

    def test_r03_single_sentence_partial_denial_conjunctions(self):
        """R03: 단문 부분 부인(부인하고/하며/하나/하되/하면서/했고/했으나/하였고/하였으나 등)은 절을 분리해 인정분만 통과시켜야 한다."""
        res = run_node_js(r"""
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({ console, Intl, RegExp, Map, Set, Array, Object, String, Number, Math, Date, JSON });
vm.runInContext(fs.readFileSync('web/checks.js', 'utf8'), ctx);
const pairs = [
  ['폭언한 사실은 부인하고, 일정 변경 지시 사실만 인정합니다.', '피신고인은 일정 변경 지시 사실만 인정하였다.', '피신고인은 폭언한 사실을 인정하였다.'],
  ['허위 보고는 부인하나, 무단 결근은 인정합니다.', '피신고인은 무단 결근 사실을 인정하였다.', '피신고인은 허위 보고 사실을 인정하였다.'],
  ['폭행 사실은 부인하되, 언성을 높인 점은 인정합니다.', '피신고인은 언성을 높인 점을 인정하였다.', '피신고인은 폭행 사실을 인정하였다.'],
  ['금품 수수는 부인하면서 식사 동석 사실만 인정합니다.', '피신고인은 식사 동석 사실만 인정하였다.', '피신고인은 금품 수수 사실을 인정하였다.'],
  ['서류 위조는 부인했고, 결재 누락만 인정했습니다.', '피신고인은 결재 누락 사실을 인정하였다.', '피신고인은 서류 위조 사실을 인정하였다.'],
  ['따돌림 지시는 부정하며, 일정 조정 사실만 인정합니다.', '피신고인은 일정 조정 사실만 인정하였다.', '피신고인은 따돌림 지시 사실을 인정하였다.'],
  ['갑질 주장은 반박하였으나, 고성 발언은 인정하였습니다.', '피신고인은 고성 발언을 인정하였다.', '피신고인은 갑질 사실을 인정하였다.'],
];
const falseBlocked = [], missed = [];
for (const [ans, okOut, badOut] of pairs) {
  const src = [{ name: '피신고인_문답조서.txt', role: '피신고인', text: '문. 혐의에 대해 진술하세요.\n답. ' + ans }];
  if (ctx.unsupportedAdmissions(okOut, src).length > 0) falseBlocked.push(ans);
  if (ctx.unsupportedAdmissions(badOut, src).length === 0) missed.push(ans);
}
console.log(JSON.stringify({ falseBlocked, missed }));
""")
        self.assertEqual(res['falseBlocked'], [], f'R03 단문 부분 부인 과탐: {res["falseBlocked"]}')
        self.assertEqual(res['missed'], [], f'R03 단문 부분 부인 중 부인 행위 미탐: {res["missed"]}')

    def test_r04_bundle_source_pairs_and_gates_docs_aligned(self):
        """R04: check_bundle.source_pairs() 범위 확대 및 승인 기능 제거 뒤 gates.js·README.md 정합."""
        scripts_dir = os.path.join(ROOT, 'scripts')
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import check_bundle
        zip_targets = {zname for _, zname in check_bundle.source_pairs()}
        for expected in (
            'JoGamDo/config/agency.json',
            'JoGamDo/mcp/package.json',
            'JoGamDo/mcp/package-lock.json',
            'JoGamDo/사용 안내.txt',
        ):
            self.assertIn(expected, zip_targets, f'source_pairs 누락: {expected}')

        # 승인·판단 체크리스트는 2026-12-22 사용자 결정으로 없앴다. 설명과 코드 어느 쪽에도 되살아나지 않게 본다
        readme = read_text('README.md')
        for word in ('원문 확인 완료', '확인기록.txt', '미확인 초안', '판단 체크리스트'):
            self.assertNotIn(word, readme)
        exports = run_node_js(r"""
const g = require('./web/gates.js');
console.log(JSON.stringify(Object.keys(g).filter(k => /approv|judgment|signer|blocker|draft/i.test(k))));
""")
        self.assertEqual(exports, [])


class TestReview15847a7(unittest.TestCase):
    """리뷰(15847a7) 결함 R01~R04 영구 회귀 검증."""

    def test_r01_redact_nfc_nfd_name_leak_and_find_boxes(self):
        """R01: macOS NFD/NFC 불일치에서도 name_leak·find_boxes·page_hits가 정상 동작해야 한다."""
        import unicodedata
        import redact

        nfc_name = '홍길동'
        nfd_name = unicodedata.normalize('NFD', nfc_name)
        nfd_stem = unicodedata.normalize('NFD', '진술조서_홍길동_2026')
        self.assertEqual(redact.name_leak(nfd_stem, [nfc_name]), nfc_name)
        self.assertEqual(redact.name_leak('진술조서_홍길동_2026', [nfd_name]), nfd_name)
        self.assertEqual(redact.name_leak('안전한_파일명', ['', '   ']), '')
        nfd_bank_stem = unicodedata.normalize('NFD', '국민은행_123456789012')
        self.assertEqual(redact.name_leak(nfd_bank_stem, []), '123456789012')

        # NFD 본문에서 NFC 항목 상자 매칭 (단어 경계 포함)
        nfd_line_text = unicodedata.normalize('NFD', '진술인 홍길동은 참석하였다')
        line = {
            'text': nfd_line_text,
            'box': [0.1, 0.5, 0.8, 0.04],
            'words': [{'s': 0, 'e': len(nfd_line_text), 'box': [0.1, 0.5, 0.8, 0.04]}],
        }
        hits = redact.find_boxes(line, nfc_name)
        self.assertEqual(len(hits), 1)
        self.assertEqual(len(hits[0]), 1)

        # 공백이 섞인 NFD 본문('홍 길 동')도 매칭
        spaced_nfd = unicodedata.normalize('NFD', '홍 길 동')
        line_spaced = {
            'text': spaced_nfd,
            'box': [0.1, 0.4, 0.4, 0.04],
            'words': [{'s': 0, 'e': len(spaced_nfd), 'box': [0.1, 0.4, 0.4, 0.04]}],
        }
        self.assertEqual(len(redact.find_boxes(line_spaced, nfc_name)), 1)

        # 줄바꿈 분할 NFD 본문('…홍길' / '동…')에서도 page_hits 가 두 줄 상자를 반환
        up_txt = unicodedata.normalize('NFD', '진술인 홍길')
        lo_txt = unicodedata.normalize('NFD', '동이 출석함')
        pg = {
            'lines': [
                {'text': up_txt, 'box': [0.1, 0.50, 0.5, 0.04], 'words': [{'s': 0, 'e': len(up_txt), 'box': [0.1, 0.50, 0.5, 0.04]}]},
                {'text': lo_txt, 'box': [0.1, 0.44, 0.5, 0.04], 'words': [{'s': 0, 'e': len(lo_txt), 'box': [0.1, 0.44, 0.5, 0.04]}]},
            ]
        }
        cross = redact.page_hits(pg, nfc_name)
        self.assertEqual(len(cross), 1)
        self.assertEqual(len(cross[0]), 2)

    def test_r02_hwpx_paras_missing_paraPrIDRef_and_extra_close_tag(self):
        """R02: paraPrIDRef 속성이 빠진 문단과 여분의 </hp:p> 닫는 태그에서도 Doc.paras()·validate_package()가 예외 없이 동작해야 한다."""
        import io, zipfile
        import hwpx
        import templates_mgr

        sec_xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" '
            'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">'
            '<hp:p id="1"><hp:run><hp:t>속성 없는 문단</hp:t></hp:run></hp:p>'
            '<hp:p id="2" paraPrIDRef="5"><hp:run charPrIDRef="2"><hp:t>정상 문단</hp:t></hp:run></hp:p>'
            '</hs:sec>'
        ).encode('utf-8')
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED) as z:
            z.writestr('mimetype', b'application/hwp+zip')
            z.writestr('Contents/header.xml', b'<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"/>')
            z.writestr('Contents/section0.xml', sec_xml)
        blob = buf.getvalue()

        with tempfile.TemporaryDirectory() as td:
            p = os.path.join(td, 'minimal.hwpx')
            with open(p, 'wb') as f:
                f.write(blob)
            doc = hwpx.Doc(p)
            ps = doc.paras()
            self.assertEqual(len(ps), 2)
            self.assertEqual(ps[0][2], '속성 없는 문단')
            self.assertEqual(ps[0][3], '0')
            self.assertEqual(ps[1][2], '정상 문단')
            self.assertEqual(ps[1][3], '5')

            # 여분의 </hp:p> 닫는 태그가 있어도 stack.pop() IndexError가 나지 않아야 함
            doc.x = '</hp:p>' + doc.x + '</hp:p>'
            ps2 = doc.paras()
            self.assertEqual([x[2] for x in ps2], ['속성 없는 문단', '정상 문단'])

            # templates_mgr.validate_package() 도 AttributeError 없이 통과
            templates_mgr.validate_package(p)

    def test_r03_read_files_enforces_max_upload_before_read(self):
        """R03: /api/read-files 는 MAX_UPLOAD 초과 파일을 f.read() 전에 차단하고 나머지 정상 파일은 계속 처리해야 한다."""
        import io
        import app as srv_app

        with tempfile.TemporaryDirectory() as td:
            real_td = os.path.realpath(td)
            big_path = os.path.join(real_td, 'huge.txt')
            ok_path = os.path.join(real_td, 'ok.txt')
            with open(big_path, 'wb') as f:
                f.truncate(srv_app.MAX_UPLOAD + 1024)
            with open(ok_path, 'w', encoding='utf-8') as f:
                f.write('정상 참고 문서 내용')

            payload = json.dumps({'folder': real_td, 'files': ['huge.txt', 'ok.txt']}).encode('utf-8')
            h = object.__new__(srv_app.Handler)
            h.path = '/api/read-files'
            h.headers = {
                'Host': f'127.0.0.1:{srv_app.PORT}',
                'X-Local-AI': srv_app.SESSION_TOKEN,
                'Content-Length': str(len(payload)),
            }
            h.rfile = io.BytesIO(payload)
            captured = {}
            h._json = lambda obj, code=200: captured.update(obj=obj, code=code)
            h.send_error = lambda code, msg=None: captured.update(error_code=code, msg=msg)

            called_paths = []
            orig_extract = srv_app.extract_with_precheck

            def _spy_extract(path, data):
                called_paths.append(os.path.basename(path))
                return orig_extract(path, data)

            srv_app.picked_folders.add(real_td)
            srv_app.extract_with_precheck = _spy_extract
            try:
                h.do_POST()
            finally:
                srv_app.extract_with_precheck = orig_extract
                srv_app.picked_folders.discard(real_td)

            self.assertEqual(captured.get('code'), 200)
            files = {it['path']: it for it in captured['obj']['files']}
            self.assertIn('파일이 너무 큽니다', files['huge.txt'].get('error', ''))
            self.assertNotIn('huge.txt', called_paths, '초과 파일이 f.read()/extract 로 진입함')
            self.assertEqual(files['ok.txt'].get('text'), '정상 참고 문서 내용')

    def test_r04_inside_helpers_normcase_commonpath_and_boundaries(self):
        """R04: _inside/inside 및 /api/reveal 이 normcase+commonpath 기준으로 경계·심볼릭 링크·대소문자·이종 드라이브를 안전하게 판정해야 한다."""
        import app as srv_app

        with tempfile.TemporaryDirectory() as td:
            root = os.path.realpath(os.path.join(td, 'case'))
            sibling = os.path.realpath(os.path.join(td, 'case2'))
            os.makedirs(root)
            os.makedirs(sibling)
            inner = os.path.join(root, 'sub', 'a.txt')
            os.makedirs(os.path.dirname(inner))
            with open(inner, 'w', encoding='utf-8') as f:
                f.write('ok')
            sib_file = os.path.join(sibling, 'secret.txt')
            with open(sib_file, 'w', encoding='utf-8') as f:
                f.write('no')
            link_escape = os.path.join(root, 'escape.txt')
            os.symlink(sib_file, link_escape)

            self.assertTrue(srv_app._inside(root, inner))
            self.assertFalse(srv_app._inside(root, root))
            self.assertFalse(srv_app._inside(root, sib_file))
            self.assertFalse(srv_app._inside(root, link_escape))

            self.assertEqual(srv_app.inside(root, os.path.join('sub', 'a.txt')), os.path.realpath(inner))
            self.assertIsNone(srv_app.inside(root, '.'))
            self.assertIsNone(srv_app.inside(root, ''))
            self.assertIsNone(srv_app.inside(root, os.path.join('..', 'case2', 'secret.txt')))
            self.assertIsNone(srv_app.inside(root, 'escape.txt'))

            # 대소문자 무관 파일시스템(Windows 스타일 normcase) 및 이종 드라이브 ValueError 모의 검증
            orig_normcase = os.path.normcase
            orig_commonpath = os.path.commonpath
            try:
                os.path.normcase = lambda p: p.lower()
                self.assertTrue(srv_app._inside(root.upper(), inner.lower()))
                self.assertFalse(srv_app._inside(root.upper(), sib_file.lower()))

                def _raise_drive(_paths):
                    raise ValueError('Paths are on different drives')
                os.path.commonpath = _raise_drive
                self.assertFalse(srv_app._inside(root, inner))
            finally:
                os.path.normcase = orig_normcase
                os.path.commonpath = orig_commonpath

        app_py = read_text('server/app.py')
        m_rev = re.search(r"if url\.path == '/api/reveal':[\s\S]{0,400}", app_py)
        self.assertIsNotNone(m_rev)
        self.assertIn('path = saved_path(req)\n                if not path:\n', m_rev.group(0))
        # 경계 판정은 워드·인쇄 저장과 함께 쓰는 saved_path 한 곳에 있다
        m_path = re.search(r'\ndef saved_path\(req\):[\s\S]*?(?=\n\n\ndef )', app_py)
        self.assertIsNotNone(m_path)
        for need in ("os.path.realpath(req.get('path')", '_inside(r, path)', 'os.path.normcase'):
            self.assertIn(need, m_path.group(0))


if __name__ == '__main__':
    unittest.main(verbosity=2)
