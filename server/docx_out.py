"""완성된 한글 파일(hwpx)을 워드(docx)로 옮긴다. 표준 라이브러리만 쓴다.

업무마다 워드 양식을 따로 두지 않고, 기관 양식까지 채워 저장한 hwpx 를 읽어 옮긴다. 그래서 어떤 결과물이든, 기관이 올린
양식이든 같은 길로 간다. 옮기는 것: 글자 모양, 문단 모양, 표(셀 병합·테두리·음영), 각주, 그림, 머리말·꼬리말, 쪽 번호, 쪽 설정.
옮기지 못한 것은 조용히 버리지 않고 convert() 가 돌려주는 목록에 적는다. 끝에는 원문 글자와 옮긴 글자 수를 맞춰 본다."""
import collections
import io
import os
import re
import xml.etree.ElementTree as ET
import zipfile

import hwpx
from hwpx import FillError, escape

_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
_NS = ('xmlns:w="%s" xmlns:r="%s" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
       'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"') % (_W, _R)
_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.%s+xml'
_IMG = {'png': 'image/png', 'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'gif': 'image/gif', 'bmp': 'image/bmp', 'tif': 'image/tiff', 'tiff': 'image/tiff'}
_LINE = {'SOLID': 'single', 'DASH': 'dashed', 'DOT': 'dotted', 'DASH_DOT': 'dotDash', 'DASH_DOT_DOT': 'dotDotDash', 'LONG_DASH': 'dashed',
         'CIRCLE': 'dotted', 'DOUBLE_SLIM': 'double', 'SLIM_THICK': 'thinThickSmallGap', 'THICK_SLIM': 'thickThinSmallGap', 'SLIM_THICK_SLIM': 'thinThickThinSmallGap'}
_SHAPES = {'rect', 'ellipse', 'line', 'arc', 'polygon', 'curve', 'connectLine', 'container', 'textart'}
_LOST = {'ole': '개체', 'chart': '차트', 'video': '동영상', 'compose': '겹친 글자', 'dutmal': '덧말', 'btn': '입력 단추', 'radioBtn': '입력 단추',
         'checkBtn': '입력 단추', 'comboBox': '입력 단추', 'listBox': '입력 단추', 'edit': '입력 단추', 'scrollBar': '입력 단추'}
_HIDDEN = {'hiddenComment', 'fieldBegin'}  # 숨은 설명·메모: 본문에 보이는 글이 아니다
MAX_COLS = 300  # 표의 칸 수 상한(거짓 값으로 메모리를 채우는 것을 막는다)
# 칸 사이에 낀 표가 붙어 버리지 않게, 셀이 표로 끝나지 않게 넣는 아주 낮은 빈 문단
_THIN = '<w:p><w:pPr>%s<w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>%s</w:pPr></w:p>'


def _n(e):
    return e.tag.rsplit('}', 1)[-1] if isinstance(e.tag, str) else ''


def _kid(e, name):
    return next((c for c in e if _n(c) == name), None) if e is not None else None


def _walk(e):
    """자손을 차례로 준다. hp:switch 는 두 벌(case·default) 중 앞의 것만 본다(default 의 여백은 두 배로 적힌 옛 단위다)."""
    for c in e:
        if _n(c) == 'switch':
            pick = _kid(c, 'case')
            pick = _kid(c, 'default') if pick is None else pick
            if pick is not None:
                yield from _walk(pick)
            continue
        yield c
        yield from _walk(c)


def _find(e, name):
    return next((c for c in _walk(e) if _n(c) == name), None) if e is not None else None


def _int(v, default=0):
    try:
        return int(float(v))
    except (TypeError, ValueError, OverflowError):
        return default


def _tw(v):
    return round(_int(v) / 5)  # HWPUNIT(1/7200인치) → 1/1440인치


def _color(v):
    m = re.fullmatch(r'#([0-9A-Fa-f]{6})', v or '')
    return m.group(1).upper() if m else ''


def _number(n, fmt):
    """자동 번호 글자"""
    if fmt == 'HANGUL_SYLLABLE' and 1 <= n <= 14:
        return '가나다라마바사아자차카타파하'[n - 1]
    if fmt == 'HANGUL_JAMO' and 1 <= n <= 14:
        return 'ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ'[n - 1]
    if fmt == 'CIRCLED_DIGIT' and 1 <= n <= 20:
        return chr(0x2460 + n - 1)
    if fmt in ('LATIN_SMALL', 'LATIN_CAPITAL') and 1 <= n <= 26:
        return chr((97 if fmt == 'LATIN_SMALL' else 65) + n - 1)
    if fmt in ('ROMAN_SMALL', 'ROMAN_CAPITAL') and 1 <= n <= 39:
        s = 'X' * (n // 10) + ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'][n % 10]
        return s.lower() if fmt == 'ROMAN_SMALL' else s
    return str(n)


def visible_chars(files):
    """본문에 보이는 글자(한글·영문·숫자)를 센다. 옮긴 뒤 빠진 글자가 있는지 맞춰 볼 때 쓴다."""
    c = collections.Counter()
    try:
        todo = [ET.fromstring(files[name]) for name in sections(files)]
    except ET.ParseError as e:
        raise FillError('한글 파일의 내용이 깨져 있습니다(%s).' % e)
    while todo:  # 아무리 깊게 겹친 문서라도 멈추지 않게 재귀를 쓰지 않는다
        e = todo.pop()
        if _n(e) == 't':
            c.update(x for x in ''.join(e.itertext()) if x.isalnum())
        elif _n(e) not in _HIDDEN:
            todo.extend(e)
    return c


def sections(files):
    names = [n for n in files if re.fullmatch(r'Contents/section\d+\.xml', n)]
    return sorted(names, key=lambda n: int(re.search(r'\d+', n).group()))


class _Doc:
    def __init__(self, files):
        self.files, self.lost, self.put = files, [], collections.Counter()
        self.notes, self.media, self.heads = [], {}, []
        self.rels = {'document': [], 'footnotes': []}
        self.part, self.shapes, self.counts = 'document', 0, {}
        head = ET.fromstring(files.get('Contents/header.xml') or b'<x/>')
        self.fonts, self.chars, self.paras, self.fills, self.tabs, self.nums, self.bullets = {}, {}, {}, {}, {}, {}, {}
        for e in _walk(head):
            k, i = _n(e), e.get('id')
            if k == 'fontface':
                self.fonts[e.get('lang')] = {f.get('id'): f.get('face') or '' for f in e if _n(f) == 'font'}
            elif k == 'charPr':
                self.chars[i] = e
            elif k == 'paraPr':
                self.paras[i] = e
            elif k == 'borderFill':
                self.fills[i] = e
            elif k == 'tabPr':
                self.tabs[i] = e
            elif k == 'numbering' and i is not None:
                self.nums[i] = {_int(h.get('level'), 1): (h.text or '', h.get('numFormat') or 'DIGIT', _int(h.get('start'), 1)) for h in e if _n(h) == 'paraHead'}
            elif k == 'bullet':
                self.bullets[i] = e.get('char') or '•'
        self.items = {}
        for name, data in files.items():
            if name.lower().endswith('.hpf'):
                for e in ET.fromstring(data).iter():
                    if _n(e) == 'item' and e.get('id'):
                        self.items[e.get('id')] = e.get('href') or ''

    def miss(self, what):
        if what not in self.lost:
            self.lost.append(what)

    # ---- 글자 모양 ----
    def size(self, cid):
        c = self.chars.get(cid)
        return _int(c.get('height'), 1000) if c is not None else 1000

    def rpr(self, cid, sup=False):
        c = self.chars.get(cid)
        if c is None:
            return '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>' if sup else ''
        ref = _kid(c, 'fontRef')

        def face(lang, attr):
            return (self.fonts.get(lang) or {}).get(ref.get(attr) if ref is not None else None) or ''

        def val(name, default):
            e = _kid(c, name)
            return _int(e.get('hangul'), default) if e is not None else default
        han, lat = face('HANGUL', 'hangul'), face('LATIN', 'latin')
        h = self.size(cid) * (val('relSz', 100) or 100) / 100
        o = ''
        if han or lat:
            o += '<w:rFonts w:ascii="{1}" w:hAnsi="{1}" w:eastAsia="{0}" w:cs="{1}"/>'.format(_attr(han or lat), _attr(lat or han))
        o += '<w:b/>' if _kid(c, 'bold') is not None else ''
        o += '<w:i/>' if _kid(c, 'italic') is not None else ''
        k = _kid(c, 'strikeout')
        o += '<w:strike/>' if k is not None and (k.get('shape') or 'NONE') not in ('NONE', '3D') else ''
        o += '<w:color w:val="%s"/>' % (_color(c.get('textColor')) or '000000')
        gap, ratio = round(h / 5 * val('spacing', 0) / 100), val('ratio', 100)
        o += '<w:spacing w:val="%d"/>' % gap if gap else ''
        o += '<w:w w:val="%d"/>' % ratio if ratio != 100 and 1 <= ratio <= 600 else ''
        o += '<w:sz w:val="{0}"/><w:szCs w:val="{0}"/>'.format(max(2, round(h / 50)))
        k = _kid(c, 'underline')
        o += '<w:u w:val="single"/>' if k is not None and k.get('type') == 'BOTTOM' else ''
        shade = _color(c.get('shadeColor'))
        o += '<w:shd w:val="clear" w:color="auto" w:fill="%s"/>' % shade if shade and shade != 'FFFFFF' else ''
        if sup or _kid(c, 'supscript') is not None:
            o += '<w:vertAlign w:val="superscript"/>'
        elif _kid(c, 'subscript') is not None:
            o += '<w:vertAlign w:val="subscript"/>'
        return '<w:rPr>%s</w:rPr>' % o

    # ---- 테두리·음영 ----
    def line(self, e, tag):
        kind = (e.get('type') if e is not None else None) or 'NONE'
        if kind == 'NONE':
            return '<w:%s w:val="nil"/>' % tag
        mm = re.match(r'[\d.]+', e.get('width') or '')
        width = min(96, max(2, round(float(mm.group()) * 22.68))) if mm and mm.group().count('.') < 2 and mm.group() != '.' else 4
        return '<w:%s w:val="%s" w:sz="%d" w:space="0" w:color="%s"/>' % (tag, _LINE.get(kind, 'single'), width, _color(e.get('color')) or '000000')

    def box(self, fid, order=('top', 'left', 'bottom', 'right')):
        f = self.fills.get(fid)
        return ''.join(self.line(_kid(f, side + 'Border'), side) for side in order)

    def shade(self, fid):
        f = self.fills.get(fid)
        b = _find(f, 'winBrush')
        color = _color(b.get('faceColor')) if b is not None else ''
        if f is not None and b is None and _find(f, 'fillBrush') is not None:
            self.miss('무늬·그림 배경')
        return '<w:shd w:val="clear" w:color="auto" w:fill="%s"/>' % color if color else ''

    # ---- 문단 모양 ----
    def ppr(self, p, size, brk, mark, fixed_ok=True, sect=''):
        e = self.paras.get(p.get('paraPrIDRef'))
        o = ('<w:pStyle w:val="FootnoteText"/>' if self.part == 'footnotes' else '')
        if e is None:
            return '<w:pPr>%s%s%s</w:pPr>' % (o, '<w:pageBreakBefore/>' if brk else '', mark)
        b, m, s, a = _find(e, 'breakSetting'), _find(e, 'margin'), _find(e, 'lineSpacing'), _find(e, 'align')

        def on(name):
            return b is not None and b.get(name) == '1'

        def mar(name):
            v = _find(m, name) if m is not None else None
            return _tw(v.get('value')) if v is not None else 0
        o += '<w:keepNext/>' if on('keepWithNext') else ''
        o += '<w:keepLines/>' if on('keepLines') else ''
        o += '<w:pageBreakBefore/>' if brk or on('pageBreakBefore') else ''
        o += '<w:widowControl w:val="%d"/>' % on('widowOrphan')
        bd = _find(e, 'border')
        f = self.fills.get(bd.get('borderFillIDRef')) if bd is not None else None
        if f is not None:
            if any((_kid(f, k + 'Border') is not None and (_kid(f, k + 'Border').get('type') or 'NONE') != 'NONE') for k in ('top', 'left', 'bottom', 'right')):
                o += '<w:pBdr>%s</w:pBdr>' % self.box(bd.get('borderFillIDRef'))
            o += self.shade(bd.get('borderFillIDRef'))
        o += self.tabstops(e.get('tabPrIDRef'))
        o += '<w:wordWrap w:val="0"/>' if b is not None and b.get('breakNonLatinWord') == 'BREAK_WORD' else ''
        kind, v = (s.get('type'), _int(s.get('value'), 160)) if s is not None else ('PERCENT', 160)
        # 줄 간격: 한글의 %는 글자 크기의 배수라, 글꼴 자체 높이의 배수인 워드의 '배수'로 옮기면 줄이 벌어진다 → 최솟값으로 옮긴다
        if kind == 'FIXED' and fixed_ok:
            gap, rule = _tw(v), 'exact'
        elif kind == 'PERCENT' or v > 100000:
            gap, rule = round(size / 5 * min(v, 1000) / 100), 'atLeast'
        else:
            gap, rule = _tw(v) + (round(size / 5 * 1.3) if kind == 'BETWEEN_LINES' else 0), 'atLeast'
        o += '<w:spacing w:before="%d" w:after="%d" w:line="%d" w:lineRule="%s"/>' % (max(0, mar('prev')), max(0, mar('next')), max(1, gap), rule)
        first = mar('intent')
        o += '<w:ind w:left="%d" w:right="%d" %s/>' % (mar('left') + max(0, -first), mar('right'), 'w:hanging="%d"' % -first if first < 0 else 'w:firstLine="%d"' % first)
        jc = {'CENTER': 'center', 'RIGHT': 'right', 'JUSTIFY': 'both', 'DISTRIBUTE': 'distribute', 'DISTRIBUTE_SPACE': 'distribute'}
        o += '<w:jc w:val="%s"/>' % jc.get(a.get('horizontal') if a is not None else '', 'left')
        return '<w:pPr>%s%s%s</w:pPr>' % (o, mark, sect)

    def tabstops(self, tid):
        e, o = self.tabs.get(tid), {}
        if e is None:
            return ''
        for t in _walk(e):
            if _n(t) == 'tabItem' and 0 < _tw(t.get('pos')) < 31000:
                kind = {'RIGHT': 'right', 'CENTER': 'center', 'DECIMAL': 'decimal'}.get(t.get('type'), 'left')
                lead = {'DOT': 'dot', 'DASH': 'hyphen', 'SOLID': 'underscore'}.get(t.get('leader'), 'none')
                o[_tw(t.get('pos'))] = '<w:tab w:val="%s" w:leader="%s" w:pos="%d"/>' % (kind, lead, _tw(t.get('pos')))
        if e.get('autoTabRight') == '1':
            o[self.width] = '<w:tab w:val="right" w:pos="%d"/>' % self.width
        return '<w:tabs>%s</w:tabs>' % ''.join(o[k] for k in sorted(o)) if o else ''

    def bullet(self, p):
        """문단 머리의 자동 번호·글머리표를 글자로 적는다(워드의 자동 번호로 바꾸면 모양이 달라진다)"""
        h = _find(self.paras.get(p.get('paraPrIDRef')), 'heading')
        kind = h.get('type') if h is not None else 'NONE'
        if kind == 'BULLET':
            ch = self.bullets.get(h.get('idRef'), '•')
            return ('•' if '\ue000' <= ch[:1] <= '\uf8ff' else ch) + ' '  # 한글 전용 글자(PUA)는 워드에서 네모로 나온다
        if kind not in ('NUMBER', 'OUTLINE'):
            return ''
        nid = h.get('idRef') if kind == 'NUMBER' else self.outline
        shape, level = self.nums.get(nid) or {}, _int(h.get('level')) + 1
        if level not in shape:
            return ''
        n = self.counts.setdefault(nid, {})
        n[level] = n[level] + 1 if level in n else shape[level][2]
        for k in [k for k in n if k > level]:
            del n[k]

        def one(m):
            k = int(m.group(1))
            text, fmt, start = shape.get(k, ('', 'DIGIT', 1))
            return _number(n.get(k, start), fmt)
        text = re.sub(r'\^(\d)', one, shape[level][0])
        return text + ' ' if text else ''

    # ---- 글 ----
    def text(self, t, rp):
        o = []

        def add(s):
            if s:
                self.put.update(x for x in s if x.isalnum())
                o.append('<w:t xml:space="preserve">%s</w:t>' % escape(s))
        add(t.text)
        for k in t:
            name = _n(k)
            if name == 'tab':
                o.append('<w:tab/>')
            elif name == 'lineBreak':
                o.append('<w:br/>')
            elif name in ('nbSpace', 'fwSpace', 'hyphen'):
                add({'nbSpace': '\u00a0', 'fwSpace': '\u3000', 'hyphen': '-'}[name])
            add(k.tail)
        return '<w:r>%s%s</w:r>' % (rp, ''.join(o)) if o else ''

    def para(self, p, sect=''):
        """문단 하나 → 워드 문단·표를 차례로 이은 글"""
        blocks, runs, sizes, first, brk = [], [], [], None, p.get('pageBreak') == '1'
        state = {'brk': brk, 'pic': False}
        a = _find(self.paras.get(p.get('paraPrIDRef')), 'align')
        side = {'CENTER': 'center', 'RIGHT': 'right'}.get(a.get('horizontal') if a is not None else '', '')

        def flush():
            size = max(sizes) if sizes else self.size(first)
            blocks.append('<w:p>%s%s</w:p>' % (self.ppr(p, size, state['brk'], self.rpr(first), not state['pic'], sect), ''.join(runs)))
            runs.clear()
            sizes.clear()
            state.update(brk=False, pic=False)

        def block(xml):
            if runs:
                flush()
            elif state['brk']:  # 쪽을 넘기고 시작하는 표
                blocks.append(_THIN % ('<w:pageBreakBefore/>', ''))
                state['brk'] = False
            blocks.append(xml)
        for run in p:
            if _n(run) != 'run':
                continue
            cid = run.get('charPrIDRef')
            if first is None:
                first = cid
                mark = self.bullet(p)
                if mark:
                    runs.append('<w:r>%s<w:t xml:space="preserve">%s</w:t></w:r>' % (self.rpr(cid), escape(mark)))
                    sizes.append(self.size(cid))
            for c in run:
                name = _n(c)
                if name == 't':
                    x = self.text(c, self.rpr(cid))
                    if x:
                        runs.append(x)
                        sizes.append(self.size(cid))
                elif name == 'ctrl':
                    for k in c:
                        runs.append(self.ctrl(k, cid))
                elif name == 'tbl':
                    block(self.table(c, side))
                elif name == 'pic':
                    x = self.picture(c)
                    runs.append(x)
                    state['pic'] = state['pic'] or bool(x)
                elif name in _SHAPES:
                    inner = self.shape(c)
                    if inner:
                        block(inner)
                elif name == 'equation':
                    s = _kid(c, 'script')
                    self.miss('수식')
                    runs.append('<w:r>%s<w:t xml:space="preserve">[수식: %s]</w:t></w:r>' % (self.rpr(cid), escape(((s.text if s is not None else '') or '').strip())))
                elif name in _LOST:
                    self.miss(_LOST[name])
            while '' in runs:
                runs.remove('')
        if runs or not blocks:
            flush()
        elif sect:
            blocks.append(_THIN % ('', sect))
        return ''.join(blocks)

    def ctrl(self, k, cid):
        name = _n(k)
        if name in ('footNote', 'endNote'):
            if self.part != 'document':
                return ''
            back, self.part, self.first_note = self.part, 'footnotes', True
            self.notes.append('')
            i, end = len(self.notes), chr(_int(k.get('suffixChar'))) if 32 < _int(k.get('suffixChar')) < 0xd800 else ''
            self.note_end = end
            body = self.sub(k)
            self.part = back
            self.notes[i - 1] = body
            tail = '<w:t>%s</w:t>' % escape(end) if end else ''
            return '<w:r>%s<w:footnoteReference w:id="%d"/>%s</w:r>' % (self.rpr(cid, True), i, tail)
        if name == 'autoNum':
            if self.part == 'footnotes' and k.get('numType') in ('FOOTNOTE', 'ENDNOTE'):
                self.first_note = False
                return '<w:r>%s<w:footnoteRef/>%s</w:r>' % (self.rpr(cid), '<w:t>%s</w:t>' % escape(self.note_end) if self.note_end else '')
            if k.get('numType') == 'PAGE':
                return _page(self.rpr(cid))
            f = _kid(k, 'autoNumFormat')
            s = _number(_int(k.get('num'), 1), f.get('type') if f is not None else 'DIGIT')
            return '<w:r>%s<w:t>%s</w:t></w:r>' % (self.rpr(cid), escape(s))
        if name in ('header', 'footer') and self.part == 'document':
            if k.get('applyPageType') == 'EVEN':
                self.miss('짝수 쪽 머리말·꼬리말')
            else:
                self.sect_heads[name] = self.extra(name, lambda: self.sub(k), self.sect_heads.get(name))
        elif name == 'pageNum' and (k.get('pos') or 'NONE') != 'NONE' and self.part == 'document':
            pos, dash = k.get('pos'), k.get('sideChar') or ''
            jc = 'left' if 'LEFT' in pos else 'right' if 'RIGHT' in pos else 'center'
            side = ['<w:r><w:t xml:space="preserve">%s</w:t></w:r>' % escape(x) if dash else '' for x in (dash + ' ', ' ' + dash)]
            body = '<w:p><w:pPr><w:jc w:val="%s"/></w:pPr>%s%s%s</w:p>' % (jc, side[0], _page(''), side[1])
            where = 'header' if pos.startswith('TOP') else 'footer'
            self.sect_heads[where] = self.extra(where, lambda: body, self.sect_heads.get(where))
        elif name == 'colPr' and _int(k.get('colCount'), 1) > 1:
            n = min(45, _int(k.get('colCount')))
            if self.cols not in (None, n):
                self.miss('쪽 가운데에서 바뀌는 단')
            self.cols = n
        elif name == 'fieldBegin' and k.get('type') == 'MEMO':
            self.miss('메모')
        elif name == 'hiddenComment':
            self.miss('숨은 설명')
        return ''

    def extra(self, kind, make, old):
        """머리말·꼬리말 파일. 같은 구역에 이미 있으면 뒤에 잇는다"""
        if old is None:
            old = '%s%d' % (kind, len(self.heads) + 1)
            self.heads.append([old, ''])
            self.rels[old] = []
        back, self.part = self.part, old
        body = make()
        self.part = back
        next(h for h in self.heads if h[0] == old)[1] += body
        return old

    def sub(self, e):
        """안쪽 문단 묶음(셀·각주·글상자·머리말). 워드는 표로 끝나는 셀과 맞붙은 표를 받지 않는다"""
        s = _find(e, 'subList')
        return _join([self.para(p) for p in s if _n(p) == 'p'] if s is not None else [])

    def shape(self, e):
        self.miss('도형·글상자의 모양(안의 글은 본문으로 옮겼어요)')
        if _n(e) == 'container':
            return ''.join(self.shape(c) if _n(c) in _SHAPES else '<w:p>%s</w:p>' % self.picture(c) if _n(c) == 'pic' else '' for c in e)
        d = _find(e, 'drawText')
        return self.sub(d) if d is not None else ''

    # ---- 그림 ----
    def picture(self, e):
        img, sz = _find(e, 'img'), _kid(e, 'sz')
        name = self.items.get(img.get('binaryItemIDRef') if img is not None else None, '')
        data = self.files.get(name) or self.files.get('Contents/' + name)
        ext = name.rsplit('.', 1)[-1].lower()
        w, h = (_int(sz.get('width')), _int(sz.get('height'))) if sz is not None else (0, 0)
        if not data or ext not in _IMG or w <= 0 or h <= 0:
            self.miss('그림')
            return ''
        if w > self.width * 5:
            w, h = self.width * 5, max(1, round(h * self.width * 5 / w))
        if name not in self.media:
            self.media[name] = 'image%d.%s' % (len(self.media) + 1, ext)
        target = 'media/' + self.media[name]
        rels = self.rels[self.part]
        if ('image', target) not in rels:
            rels.append(('image', target))
        self.shapes += 1
        size = 'cx="%d" cy="%d"' % (w * 127, h * 127)
        return ('<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent {s}/><wp:docPr id="{i}" name="그림 {i}"/>'
                '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="{i}" name="그림 {i}"/><pic:cNvPicPr/></pic:nvPicPr>'
                '<pic:blipFill><a:blip r:embed="rId{r}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext {s}/></a:xfrm>'
                '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>').format(
            s=size, i=self.shapes, r=rels.index(('image', target)) + 10)

    # ---- 표 ----
    def table(self, t, side):
        rows = [r for r in t if _n(r) == 'tr']
        cells, cover, ncol = {}, {}, 1
        for r, tr in enumerate(rows):
            for tc in tr:
                if _n(tc) != 'tc':
                    continue
                ad, sp, sz = _kid(tc, 'cellAddr'), _kid(tc, 'cellSpan'), _kid(tc, 'cellSz')
                c = _int(ad.get('colAddr')) if ad is not None else 0
                cs, rs = (max(1, _int(sp.get('colSpan'), 1)), max(1, _int(sp.get('rowSpan'), 1))) if sp is not None else (1, 1)
                if c < 0 or c + cs > MAX_COLS:
                    raise FillError('표의 칸 수가 너무 많아 워드로 옮기지 못했습니다.')
                rs = min(rs, len(rows) - r)
                ncol = max(ncol, c + cs)
                cells[r, c] = (tc, cs, rs, _tw(sz.get('width')) if sz is not None else 0, _tw(sz.get('height')) if sz is not None else 0)
                for y in range(r + 1, r + rs):
                    cover[y, c] = (tc, cs)
        # 칸 경계: 병합된 셀의 폭까지 써서 모든 세로줄의 자리를 구한다
        pos, moved = {0: 0}, True
        while moved:
            moved = False
            for (r, c), (tc, cs, rs, w, h) in cells.items():
                if c in pos and c + cs not in pos:
                    pos[c + cs] = pos[c] + w
                    moved = True
                elif c + cs in pos and c not in pos:
                    pos[c] = pos[c + cs] - w
                    moved = True
        for c in range(1, ncol + 1):
            pos[c] = max(pos.get(c, pos[c - 1] + 400), pos[c - 1] + 1)
        inner = _kid(t, 'inMargin')
        out, heading = [], t.get('repeatHeader') == '1'
        for r in range(len(rows)):
            c, row, high, mine = 0, [], 0, []
            while c < ncol:
                if (r, c) in cells:
                    tc, cs, rs, w, h = cells[r, c]
                    mine.append(tc)
                    high = max(high, h) if rs == 1 else high
                    row.append(self.cell(tc, cs, pos[c + cs] - pos[c], 'restart' if rs > 1 else '', inner))
                elif (r, c) in cover:
                    tc, cs = cover[r, c]
                    row.append(self.cell(tc, cs, pos[c + cs] - pos[c], 'continue', inner))
                else:
                    cs = 1
                    row.append('<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/></w:tcPr><w:p/></w:tc>' % (pos[c + 1] - pos[c]))
                c += cs
            heading = heading and len(rows) > 1 and bool(mine) and all(x.get('header') == '1' for x in mine)
            out.append('<w:tr><w:trPr>%s%s</w:trPr>%s</w:tr>' % (
                '<w:trHeight w:val="%d" w:hRule="atLeast"/>' % high if high > 0 else '', '<w:tblHeader/>' if heading else '', ''.join(row)))
        if not out:
            return ''
        cap = _kid(t, 'caption')
        xml = '<w:tbl><w:tblPr><w:tblW w:w="%d" w:type="dxa"/>%s<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>%s</w:tblGrid>%s</w:tbl>' % (
            pos[ncol], '<w:jc w:val="%s"/>' % side if side else '', ''.join('<w:gridCol w:w="%d"/>' % (pos[c + 1] - pos[c]) for c in range(ncol)), ''.join(out))
        if cap is None:
            return xml
        return self.sub(cap) + xml if cap.get('side') == 'TOP' else xml + self.sub(cap)

    def cell(self, tc, cs, width, merge, inner):
        s, fid = _kid(tc, 'subList'), tc.get('borderFillIDRef')
        m = _kid(tc, 'cellMargin') if tc.get('hasMargin') == '1' else inner
        o = '<w:tcW w:w="%d" w:type="dxa"/>' % width
        o += '<w:gridSpan w:val="%d"/>' % cs if cs > 1 else ''
        o += '<w:vMerge w:val="%s"/>' % merge if merge else ''
        o += '<w:tcBorders>%s</w:tcBorders>' % self.box(fid) + self.shade(fid)
        if m is not None:
            o += '<w:tcMar>%s</w:tcMar>' % ''.join('<w:%s w:w="%d" w:type="dxa"/>' % (k, max(0, _tw(m.get(k)))) for k in ('top', 'left', 'bottom', 'right'))
        o += '<w:textDirection w:val="tbRl"/>' if s is not None and s.get('textDirection', '').startswith('VERTICAL') else ''
        o += '<w:vAlign w:val="%s"/>' % {'CENTER': 'center', 'BOTTOM': 'bottom'}.get(s.get('vertAlign') if s is not None else '', 'top')
        return '<w:tc><w:tcPr>%s</w:tcPr>%s</w:tc>' % (o, '<w:p/>' if merge == 'continue' else self.sub(tc) or '<w:p/>')

    # ---- 구역 ----
    def section(self, root, last):
        sec = _find(root, 'secPr')
        page = _find(sec, 'pagePr') if sec is not None else None
        m = _kid(page, 'margin')
        w, h = (_tw(page.get('width')), _tw(page.get('height'))) if page is not None else (11906, 16838)
        wide = page is not None and page.get('landscape') == 'NARROWLY'
        if wide and w < h:
            w, h = h, w
        g = {k: max(0, _tw(m.get(k))) if m is not None else 850 for k in ('top', 'bottom', 'left', 'right', 'header', 'footer', 'gutter')}
        self.width = max(1000, w - g['left'] - g['right'] - g['gutter'])
        self.outline = sec.get('outlineShapeIDRef') if sec is not None else None
        self.sect_heads, self.cols = {}, None
        body = [self.para(p) for p in root if _n(p) == 'p']
        refs = ''
        for kind in ('header', 'footer'):
            part = self.sect_heads.get(kind)
            if part:
                self.rels['document'].append((kind, part + '.xml'))
                refs += '<w:%sReference w:type="default" r:id="rId%d"/>' % (kind, len(self.rels['document']) + 9)
        # 한글은 머리말 자리만큼 본문이 더 내려간다: 위쪽 여백 + 머리말
        sect = ('<w:sectPr>%s<w:pgSz w:w="%d" w:h="%d"%s/><w:pgMar w:top="%d" w:right="%d" w:bottom="%d" w:left="%d" w:header="%d" w:footer="%d" w:gutter="%d"/>%s</w:sectPr>' % (
            refs, w, h, ' w:orient="landscape"' if w > h else '', g['top'] + g['header'], g['right'], g['bottom'] + g['footer'], g['left'], g['top'], g['bottom'], g['gutter'],
            '<w:cols w:num="%d" w:space="425"/>' % self.cols if self.cols else ''))
        return _join(body) + (sect if last else _THIN % ('', sect))


def _attr(s):
    return escape(s).replace('"', '&quot;')


def _join(blocks):
    s = re.sub(r'</w:tbl>(?=<w:tbl>)', lambda m: '</w:tbl>' + _THIN % ('', ''), ''.join(blocks))
    return s + _THIN % ('', '') if s.endswith('</w:tbl>') else s


def _page(rp):
    return ''.join('<w:r>%s%s</w:r>' % (rp, x) for x in (
        '<w:fldChar w:fldCharType="begin"/>', '<w:instrText xml:space="preserve"> PAGE </w:instrText>', '<w:fldChar w:fldCharType="separate"/>', '<w:t>1</w:t>', '<w:fldChar w:fldCharType="end"/>'))


_STYLES = ('<w:styles %s><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="{0}" w:hAnsi="{0}" w:eastAsia="{0}" w:cs="{0}"/><w:sz w:val="20"/><w:szCs w:val="20"/>'
           '<w:lang w:val="en-US" w:eastAsia="ko-KR" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>'
           '<w:spacing w:before="0" w:after="0"/></w:pPr></w:pPrDefault></w:docDefaults>'
           '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
           '<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/></w:style></w:styles>') % _NS
_SETTINGS = ('<w:settings %s><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>'
             '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>') % _NS


def build(src):
    """hwpx 경로 → (docx bytes, 옮기지 못한 것 목록)"""
    files = hwpx.open_package(src)[1]
    names = sections(files)
    if not names:
        raise FillError('한글 파일 안에 본문이 없습니다.')
    try:
        want = visible_chars(files)
        d = _Doc(files)
        body = ''.join(d.section(ET.fromstring(files[n]), n == names[-1]) for n in names)
    except ET.ParseError as e:
        raise FillError('한글 파일의 내용이 깨져 있습니다(%s).' % e)
    except RecursionError:
        raise FillError('표 안의 표가 너무 깊어 워드로 옮기지 못했습니다.')
    gone = sum((want - d.put).values())
    if gone:
        d.miss('글자 %d자(원본과 견줘 보세요)' % gone)
    font = collections.Counter(re.findall(r'w:eastAsia="([^"]+)"', body)).most_common(1)
    notes = ''.join('<w:footnote w:id="%d">%s</w:footnote>' % (i + 1, n or '<w:p/>') for i, n in enumerate(d.notes))
    parts = {
        'word/document.xml': ('document.main', '<w:document %s><w:body>%s</w:body></w:document>' % (_NS, body)),
        'word/styles.xml': ('styles', _STYLES.replace('{0}', font[0][0] if font else '맑은 고딕')),
        'word/settings.xml': ('settings', _SETTINGS),
        'word/footnotes.xml': ('footnotes', '<w:footnotes %s><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0">'
                               '<w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>%s</w:footnotes>' % (_NS, notes)),
    }
    for name, inner in d.heads:
        tag = 'hdr' if name.startswith('header') else 'ftr'
        parts['word/%s.xml' % name] = (re.sub(r'\d+', '', name), '<w:%s %s>%s</w:%s>' % (tag, _NS, inner or '<w:p/>', tag))
    fixed = [('rId%d' % (i + 1), k) for i, k in enumerate(('styles', 'settings', 'footnotes'))]
    out = {'[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
           '<Default Extension="xml" ContentType="application/xml"/>%s%s</Types>' % (
               ''.join('<Default Extension="%s" ContentType="%s"/>' % (e, _IMG[e]) for e in sorted({n.rsplit('.', 1)[-1] for n in d.media.values()})),
               ''.join('<Override PartName="/%s" ContentType="%s"/>' % (n, _TYPE % t) for n, (t, x) in parts.items())),
           '_rels/.rels': _rels([('rId1', 'officeDocument', 'word/document.xml')])}
    for part, rows in d.rels.items():
        links = [('rId%d' % (i + 10), k, t) for i, (k, t) in enumerate(rows)]
        if part == 'document':
            links = [(i, k, k + '.xml') for i, k in fixed] + links
        if links:
            out['word/_rels/%s.xml.rels' % part] = _rels(links)
    out.update({n: x for n, (t, x) in parts.items()})
    out = {n: (_XML + x).encode('utf-8') for n, x in out.items()}
    hwpx.check_xml_parts(out)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        for n, x in out.items():
            z.writestr(n, x)
        for n, target in d.media.items():
            z.writestr('word/media/' + target, files.get(n) or files['Contents/' + n])
    return buf.getvalue(), d.lost


def _rels(rows):
    return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">%s</Relationships>' % ''.join(
        '<Relationship Id="%s" Type="%s/%s" Target="%s"/>' % (i, _R, k, _attr(t)) for i, k, t in rows)


def convert(src, out):
    """hwpx 를 docx 로 옮겨 out 에 저장하고, 옮기지 못한 것의 목록을 돌려준다. 다 만든 뒤에만 파일을 쓴다."""
    data, lost = build(src)
    tmp = out + '.tmp'
    try:
        with open(tmp, 'wb') as f:
            f.write(data)
        os.replace(tmp, out)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    return lost
