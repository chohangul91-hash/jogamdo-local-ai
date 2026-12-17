# 오프라인 보안 잠금: 서버 파이썬 프로세스의 외부 연결 경로(socket connect·sendto·DNS·urllib)를 막고,
# 서버가 띄우는 Node 하위 프로세스(kordoc·MCP·스킬)에는 NODE_OPTIONS 로 같은 잠금(node_offline_guard.cjs)을 주입한다.
# 허용 대상은 로컬 루프백(127.0.0.1, localhost, ::1)뿐이다.
# 한계: C 수준 _socket.socket 을 직접 쓰는 코드와 Node 가 아닌 하위 프로세스(ollama·PowerShell·llama-server)는
# 막지 못한다. 윈도우에서는 win/firewall.ps1(폐쇄망 잠금 켜기.bat)로 휴대용 프로그램 전체의 외부 연결을 막는다.
import ipaddress
import os
import socket
import urllib.request
from urllib.parse import urlparse

_INSTALLED = False
_NODE_GUARD = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'node_offline_guard.cjs')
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
_RESOLVED = {}  # 루프백 이름 → 실제 해석 결과가 모두 루프백인지(hosts 파일이 바뀐 PC 대비)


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
    h = h.rstrip('.') if h not in ('.',) else h  # 'localhost.' 같은 완전한 이름 표기
    if not h or h in _LOOPBACK_NAMES:
        return True
    try:
        return ipaddress.ip_address(h).is_loopback
    except ValueError:
        return False


def _is_ip_literal(h):
    try:
        ipaddress.ip_address(h.split('%', 1)[0].strip('[]'))
        return True
    except ValueError:
        return False


def _name_resolves_to_loopback(host):
    """localhost 같은 이름이 실제로도 루프백 주소로만 해석되는지 확인한다(원래 getaddrinfo 로, 결과는 기억)."""
    h = (host.decode('ascii', 'ignore') if isinstance(host, bytes) else str(host)).strip().lower().rstrip('.')
    if h not in _RESOLVED:
        try:
            infos = (_ORIG_GETADDRINFO or socket.getaddrinfo)(h, None)
            _RESOLVED[h] = bool(infos) and all(ipaddress.ip_address(i[4][0].split('%', 1)[0]).is_loopback for i in infos)
        except (OSError, ValueError):
            _RESOLVED[h] = False
    return _RESOLVED[h]


def _assert_loopback(host, op):
    ok = is_loopback_host(host)
    if ok and host and not _is_ip_literal(host.decode('ascii', 'ignore') if isinstance(host, bytes) else str(host)):
        ok = _name_resolves_to_loopback(host)
    if not ok:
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
    _ORIG_GETHOSTBYNAME = socket.gethostbyname
    _ORIG_GETHOSTBYNAME_EX = socket.gethostbyname_ex
    _ORIG_GETHOSTBYADDR = socket.gethostbyaddr
    _ORIG_GETNAMEINFO = socket.getnameinfo
    _ORIG_URLOPEN = urllib.request.urlopen
    orig_sendto = socket.socket.sendto
    orig_sendmsg = getattr(socket.socket, 'sendmsg', None)  # 윈도우 파이썬에는 sendmsg 가 없다(있을 때만 감싼다)

    def _guarded_connect(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6) and isinstance(address, tuple) and address:
            _assert_loopback(address[0], 'socket.connect')
        return _ORIG_CONNECT(self, address)

    def _guarded_connect_ex(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6) and isinstance(address, tuple) and address:
            _assert_loopback(address[0], 'socket.connect_ex')
        return _ORIG_CONNECT_EX(self, address)

    def _guarded_sendto(self, data, *args):
        # sendto(data, address) / sendto(data, flags, address): connect 없이 보내는 UDP
        if self.family in (socket.AF_INET, socket.AF_INET6) and args and isinstance(args[-1], tuple) and args[-1]:
            _assert_loopback(args[-1][0], 'socket.sendto')
        return orig_sendto(self, data, *args)

    def _guarded_sendmsg(self, buffers, *args):
        if self.family in (socket.AF_INET, socket.AF_INET6) and len(args) >= 3 and isinstance(args[2], tuple) and args[2]:
            _assert_loopback(args[2][0], 'socket.sendmsg')
        return orig_sendmsg(self, buffers, *args)

    def _guarded_create_connection(address, *args, **kwargs):
        if isinstance(address, tuple) and address:
            _assert_loopback(address[0], 'socket.create_connection')
        return _ORIG_CREATE_CONNECTION(address, *args, **kwargs)

    def _guarded_getaddrinfo(host, port, *args, **kwargs):
        _assert_loopback(host, 'socket.getaddrinfo')
        return _ORIG_GETADDRINFO(host, port, *args, **kwargs)

    def _guarded_gethostbyname(hostname):
        _assert_loopback(hostname, 'socket.gethostbyname')
        return _ORIG_GETHOSTBYNAME(hostname)

    def _guarded_gethostbyname_ex(hostname):
        _assert_loopback(hostname, 'socket.gethostbyname_ex')
        return _ORIG_GETHOSTBYNAME_EX(hostname)

    def _guarded_gethostbyaddr(ip_address):
        _assert_loopback(ip_address, 'socket.gethostbyaddr')
        return _ORIG_GETHOSTBYADDR(ip_address)

    def _guarded_getnameinfo(sockaddr, flags):
        if isinstance(sockaddr, tuple) and sockaddr:
            _assert_loopback(sockaddr[0], 'socket.getnameinfo')
        return _ORIG_GETNAMEINFO(sockaddr, flags)

    def _guarded_urlopen(url, *args, **kwargs):
        raw = url.full_url if hasattr(url, 'full_url') else str(url)
        parsed = urlparse(raw)
        if parsed.scheme not in ('http', 'https'):
            raise OfflineGuardError('오프라인 보안 잠금: 허용되지 않은 URL 스킴 차단됨 (%s)' % parsed.scheme)
        _assert_loopback(parsed.hostname, 'urllib.urlopen')
        return _ORIG_URLOPEN(url, *args, **kwargs)

    socket.socket.connect = _guarded_connect
    socket.socket.connect_ex = _guarded_connect_ex
    socket.socket.sendto = _guarded_sendto
    if orig_sendmsg is not None:
        socket.socket.sendmsg = _guarded_sendmsg
    socket.create_connection = _guarded_create_connection
    socket.getaddrinfo = _guarded_getaddrinfo
    socket.gethostbyname = _guarded_gethostbyname
    socket.gethostbyname_ex = _guarded_gethostbyname_ex
    socket.gethostbyaddr = _guarded_gethostbyaddr
    socket.getnameinfo = _guarded_getnameinfo
    urllib.request.urlopen = _guarded_urlopen
    _inject_node_guard()
    _INSTALLED = True


def _inject_node_guard():
    """이 프로세스가 띄우는 node 가 시작할 때 node_offline_guard.cjs 를 먼저 읽게 한다(환경변수는 하위 프로세스에 상속됨)."""
    if not os.path.isfile(_NODE_GUARD):
        return
    # NODE_OPTIONS 의 따옴표 안에서 역슬래시는 이스케이프로 읽히므로 윈도우 경로도 / 로 바꿔 넘긴다
    req = '--require "%s"' % _NODE_GUARD.replace('\\', '/').replace('"', '\\"')
    opts = os.environ.get('NODE_OPTIONS', '')
    if req not in opts:
        os.environ['NODE_OPTIONS'] = (opts + ' ' + req).strip()


def is_installed():
    return _INSTALLED


def status():
    return {'installed': _INSTALLED, 'loopbackOnly': True,
            'nodeGuard': _INSTALLED and _NODE_GUARD.replace('\\', '/') in os.environ.get('NODE_OPTIONS', '')}
