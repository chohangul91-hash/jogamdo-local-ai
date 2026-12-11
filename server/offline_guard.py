# 오프라인 보안 잠금: 파이썬 서버 프로세스의 모든 외부 네트워크·DNS 연결을 원천 차단한다.
# 허용 대상은 로컬 루프백(127.0.0.1, localhost, ::1)뿐이다.
import ipaddress
import os
import socket
import urllib.request
from urllib.parse import urlparse

_INSTALLED = False
_ORIG_CONNECT = None
_ORIG_CONNECT_EX = None
_ORIG_CREATE_CONNECTION = None
_ORIG_GETADDRINFO = None
_ORIG_URLOPEN = None

_PROXY_VARS = (
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY',
    'http_proxy', 'https_proxy', 'all_proxy',
)
_LOOPBACK_NAMES = {'localhost', 'localhost.localdomain', '127.0.0.1', '::1'}


class OfflineGuardError(PermissionError):
    """오프라인 보안 잠금에 의해 외부 네트워크 연결이 차단되었을 때 발생한다."""


def is_loopback_host(host):
    """주어진 호스트가 로컬 루프백(127.0.0.1 / localhost / ::1)인지 판별한다."""
    if host is None or host == '':
        return True
    if isinstance(host, bytes):
        host = host.decode('ascii', errors='ignore')
    h = str(host).strip().lower()
    if h.startswith('[') and h.endswith(']'):
        h = h[1:-1]
    if '%' in h:
        h = h.split('%', 1)[0]
    if not h or h in _LOOPBACK_NAMES:
        return True
    try:
        return ipaddress.ip_address(h).is_loopback
    except ValueError:
        return False


def _assert_loopback(host, op):
    if not is_loopback_host(host):
        raise OfflineGuardError('오프라인 보안 잠금: 외부 네트워크 접근 차단됨 (%s -> %s)' % (op, host))


def install():
    """프로세스 전역에 오프라인(루프백 전용) 네트워크 잠금을 설치한다. 여러 번 호출해도 안전하다."""
    global _INSTALLED, _ORIG_CONNECT, _ORIG_CONNECT_EX, _ORIG_CREATE_CONNECTION, _ORIG_GETADDRINFO, _ORIG_URLOPEN
    if _INSTALLED:
        return

    # 외부 프록시 경유 및 kordoc 온라인 동작을 환경변수 단계에서 먼저 차단한다.
    for key in _PROXY_VARS:
        os.environ.pop(key, None)
    os.environ['NO_PROXY'] = '*'
    os.environ['KORDOC_OFFLINE'] = '1'

    _ORIG_CONNECT = socket.socket.connect
    _ORIG_CONNECT_EX = socket.socket.connect_ex
    _ORIG_CREATE_CONNECTION = socket.create_connection
    _ORIG_GETADDRINFO = socket.getaddrinfo
    _ORIG_URLOPEN = urllib.request.urlopen

    def _guarded_connect(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6) and isinstance(address, tuple) and address:
            _assert_loopback(address[0], 'socket.connect')
        return _ORIG_CONNECT(self, address)

    def _guarded_connect_ex(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6) and isinstance(address, tuple) and address:
            _assert_loopback(address[0], 'socket.connect_ex')
        return _ORIG_CONNECT_EX(self, address)

    def _guarded_create_connection(address, *args, **kwargs):
        if isinstance(address, tuple) and address:
            _assert_loopback(address[0], 'socket.create_connection')
        return _ORIG_CREATE_CONNECTION(address, *args, **kwargs)

    def _guarded_getaddrinfo(host, port, *args, **kwargs):
        _assert_loopback(host, 'socket.getaddrinfo')
        return _ORIG_GETADDRINFO(host, port, *args, **kwargs)

    def _guarded_urlopen(url, *args, **kwargs):
        raw = url.full_url if hasattr(url, 'full_url') else str(url)
        parsed = urlparse(raw)
        if parsed.scheme not in ('http', 'https'):
            raise OfflineGuardError('오프라인 보안 잠금: 허용되지 않은 URL 스킴 차단됨 (%s)' % parsed.scheme)
        _assert_loopback(parsed.hostname, 'urllib.urlopen')
        return _ORIG_URLOPEN(url, *args, **kwargs)

    socket.socket.connect = _guarded_connect
    socket.socket.connect_ex = _guarded_connect_ex
    socket.create_connection = _guarded_create_connection
    socket.getaddrinfo = _guarded_getaddrinfo
    urllib.request.urlopen = _guarded_urlopen
    _INSTALLED = True


def is_installed():
    return _INSTALLED


def status():
    return {'installed': _INSTALLED, 'loopbackOnly': True}
