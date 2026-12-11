"""JoGamDo HWPX template generator (Python stdlib only)."""
import os
import zipfile
from xml.sax.saxutils import escape

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEMPLATES_DIR = os.path.join(BASE, 'templates')
MIMETYPE = 'application/hwp+zip'

_P = 'http' + '://'
HWP_NS = _P + 'www.hancom.co.kr/hwpml/2011/'
HWP16_NS = _P + 'www.hancom.co.kr/hwpml/2016/'
HPF_NS = _P + 'www.hancom.co.kr/schema/2011/'
OPF_NS = _P + 'www.idpf.org/2007/opf/'

CONTAINER_XML = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="{HPF_NS}hpf">'
    '<ocf:rootfiles>'
    '<ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>'
    '</ocf:rootfiles></ocf:container>'
)

VERSION_XML = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<hv:HCFVersion xmlns:hv="{HPF_NS}version" '
    'tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" '
    'os="1" xmlVersion="1.4" application="JoGamDo" appVersion="1.0.0"/>'
)

CONTENT_HPF = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<opf:package xmlns:opf="{OPF_NS}" version="" unique-identifier="" id="">'
    '<opf:metadata><opf:title>{title}</opf:title><opf:language>ko</opf:language></opf:metadata>'
    '<opf:manifest>'
    '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>'
    '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>'
    '</opf:manifest>'
    '<opf:spine><opf:itemref idref="section0" linear="yes"/></opf:spine>'
    '</opf:package>'
)

NS_ATTRS = (
    f'xmlns:ha="{HWP_NS}app" xmlns:hp="{HWP_NS}paragraph" xmlns:hp10="{HWP16_NS}paragraph" '
    f'xmlns:hs="{HWP_NS}section" xmlns:hc="{HWP_NS}core" xmlns:hh="{HWP_NS}head"'
)
BODY_W = 48190
SEC_PR = (
    '<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" '
    'outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">'
    '<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>'
    '<hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>'
    '<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" '
    'border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>'
    '<hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY">'
    '<hp:margin header="4252" footer="4252" gutter="0" left="5669" right="5669" top="5669" bottom="4252"/>'
    '</hp:pagePr>'
    '<hp:footNotePr>'
    '<hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/>'
    '<hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/>'
    '<hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/>'
    '<hp:numbering type="CONTINUOUS" newNum="1"/>'
    '<hp:placement place="EACH_COLUMN" beneathText="0"/>'
    '</hp:footNotePr></hp:secPr>'
)


def make_header_xml():
    langs = ['HANGUL', 'LATIN', 'HANJA', 'JAPANESE', 'OTHER', 'SYMBOL', 'USER']
    fontfaces = ''.join(
        f'<hh:fontface lang="{lang}" fontCnt="1"><hh:font id="0" face="맑은 고딕" type="TTF" isEmbedded="0"/></hh:fontface>'
        for lang in langs
    )

    def border_fill(bid, bordered=True, fill_hex=None):
        bt, bw, bc = ('SOLID', '0.12 mm', '#333333') if bordered else ('NONE', '0.1 mm', '#000000')
        fill = f'<hc:fillBrush><hc:winBrush faceColor="{fill_hex}" hatchColor="#000000" alpha="0"/></hc:fillBrush>' if fill_hex else ''
        return (
            f'<hh:borderFill id="{bid}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">'
            f'<hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>'
            f'<hh:leftBorder type="{bt}" width="{bw}" color="{bc}"/><hh:rightBorder type="{bt}" width="{bw}" color="{bc}"/>'
            f'<hh:topBorder type="{bt}" width="{bw}" color="{bc}"/><hh:bottomBorder type="{bt}" width="{bw}" color="{bc}"/>'
            f'<hh:diagonal type="NONE" width="0.1 mm" color="#000000"/>{fill}</hh:borderFill>'
        )

    def char_pr(cid, height, bold=False, color='#000000'):
        return (
            f'<hh:charPr id="{cid}" height="{height}" textColor="{color}" shadeColor="none" '
            f'useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">'
            f'<hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>'
            f'<hh:ratio hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>'
            f'<hh:spacing hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>'
            f'<hh:relSz hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>'
            f'<hh:offset hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>'
            f'{"<hh:bold/>" if bold else ""}</hh:charPr>'
        )

    def para_pr(pid, align='JUSTIFY', left=0, intent=0, prev=0, nxt=0, ls=160, tab_ref=0):
        margin = (
            f'<hh:margin><hc:intent value="{intent}" unit="HWPUNIT"/><hc:left value="{left}" unit="HWPUNIT"/>'
            f'<hc:right value="0" unit="HWPUNIT"/><hc:prev value="{prev}" unit="HWPUNIT"/><hc:next value="{nxt}" unit="HWPUNIT"/></hh:margin>'
            f'<hh:lineSpacing type="PERCENT" value="{ls}" unit="HWPUNIT"/>'
        )
        return (
            f'<hh:paraPr id="{pid}" tabPrIDRef="{tab_ref}" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0">'
            f'<hh:align horizontal="{align}" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/>'
            f'<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>'
            f'<hh:autoSpacing eAsianEng="0" eAsianNum="0"/>'
            f'<hp:switch><hp:case hp:required-namespace="{HWP16_NS}HwpUnitChar">{margin}</hp:case><hp:default>{margin}</hp:default></hp:switch>'
            f'<hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr>'
        )

    return (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hh:head {NS_ATTRS} version="1.4" secCnt="1">'
        f'<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList>'
        f'<hh:fontfaces itemCnt="7">{fontfaces}</hh:fontfaces>'
        f'<hh:borderFills itemCnt="3">{border_fill(1, False)}{border_fill(2, True)}{border_fill(3, True, "#F0F2F5")}</hh:borderFills>'
        f'<hh:charProperties itemCnt="5">{char_pr(0, 1000)}{char_pr(1, 1100)}{char_pr(2, 1100, True)}{char_pr(3, 1600, True)}{char_pr(4, 950, False, "#444444")}</hh:charProperties>'
        f'<hh:tabProperties itemCnt="2"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/><hh:tabPr id="1" autoTabLeft="0" autoTabRight="0"><hh:tabItem pos="2712" type="LEFT" leader="NONE"/></hh:tabPr></hh:tabProperties>'
        f'<hh:paraProperties itemCnt="5">{para_pr(0, "LEFT")}{para_pr(1, "CENTER", prev=100, nxt=200)}{para_pr(2, "LEFT", prev=400, nxt=150)}{para_pr(3, "JUSTIFY", prev=80, nxt=80)}{para_pr(4, "LEFT", left=2712, intent=-2712, prev=120, nxt=120, tab_ref=1)}</hh:paraProperties>'
        f'<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="1" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>'
        f'</hh:refList></hh:head>'
    )


def p_xml(text='', ppr=3, cpr=1, first_sec=False, tab_after_first=False):
    sec = f'<hp:run charPrIDRef="{cpr}">{SEC_PR}</hp:run>' if first_sec else ''
    inner = (escape(text[0]) + '<hp:tab width="2712" leader="0" type="1"/>' + escape(text[1:])) if (tab_after_first and text) else escape(text)
    return f'<hp:p id="0" paraPrIDRef="{ppr}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">{sec}<hp:run charPrIDRef="{cpr}"><hp:t>{inner}</hp:t></hp:run></hp:p>'


def cell_xml(row, col, text='', width=6000, height=2400, col_span=1, row_span=1, header=False, ppr=0, cpr=1, bordered=True):
    bf = 3 if header else (2 if bordered else 1)
    if header and cpr == 1:
        cpr = 2
    return (
        f'<hp:tc name="" header="{1 if header else 0}" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="{bf}">'
        f'<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" '
        f'linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">'
        f'{p_xml(text, ppr=ppr, cpr=cpr)}</hp:subList>'
        f'<hp:cellAddr colAddr="{col}" rowAddr="{row}"/><hp:cellSpan colSpan="{col_span}" rowSpan="{row_span}"/>'
        f'<hp:cellSz width="{width}" height="{height}"/><hp:cellMargin left="283" right="283" top="141" bottom="141"/></hp:tc>'
    )


def table_xml(rows_xml, row_cnt, col_cnt, width=BODY_W, height=6000, tid=100):
    return (
        f'<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="1">'
        f'<hp:tbl id="{tid}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" '
        f'lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="{row_cnt}" colCnt="{col_cnt}" '
        f'cellSpacing="0" borderFillIDRef="2" noAdjust="0">'
        f'<hp:sz width="{width}" widthRelTo="ABSOLUTE" height="{height}" heightRelTo="ABSOLUTE" protect="0"/>'
        f'<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" '
        f'vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>'
        f'<hp:outMargin left="0" right="0" top="141" bottom="141"/><hp:inMargin left="283" right="283" top="141" bottom="141"/>'
        f'{"".join(rows_xml)}</hp:tbl></hp:run></hp:p>'
    )


def write_hwpx(filename, title, body_xml):
    out_path = os.path.join(TEMPLATES_DIR, filename)
    os.makedirs(TEMPLATES_DIR, exist_ok=True)
    with zipfile.ZipFile(out_path, 'w') as z:
        zi = zipfile.ZipInfo('mimetype')
        zi.compress_type = zipfile.ZIP_STORED
        z.writestr(zi, MIMETYPE.encode('ascii'))
        z.writestr('META-INF/container.xml', CONTAINER_XML.encode('utf-8'), zipfile.ZIP_DEFLATED)
        z.writestr('version.xml', VERSION_XML.encode('utf-8'), zipfile.ZIP_DEFLATED)
        z.writestr('Contents/content.hpf', CONTENT_HPF.format(title=escape(title)).encode('utf-8'), zipfile.ZIP_DEFLATED)
        z.writestr('Contents/header.xml', make_header_xml().encode('utf-8'), zipfile.ZIP_DEFLATED)
        z.writestr('Contents/section0.xml', f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hs:sec {NS_ATTRS}>{body_xml}</hs:sec>'.encode('utf-8'), zipfile.ZIP_DEFLATED)
        z.writestr('Preview/PrvText.txt', b'', zipfile.ZIP_DEFLATED)
    return out_path


def build_qa(title, role_placeholder, is_written=False):
    w_lbl, w_val = 9600, BODY_W - 9600
    rows = [
        '<hp:tr>' + cell_xml(0, 0, '사건번호', w_lbl, 2200, header=True, ppr=1) + cell_xml(0, 1, '00000000', w_val, 2200) + '</hp:tr>',
        '<hp:tr>' + cell_xml(1, 0, '사 건 명', w_lbl, 2200, header=True, ppr=1) + cell_xml(1, 1, '○○○ 사건', w_val, 2200) + '</hp:tr>',
        '<hp:tr>' + cell_xml(2, 0, '성  명 :', w_lbl, 2200, header=True, ppr=1) + cell_xml(2, 1, '', w_val, 2200) + '</hp:tr>',
        '<hp:tr>' + cell_xml(3, 0, '구    분', w_lbl, 2200, header=True, ppr=1) + cell_xml(3, 1, role_placeholder, w_val, 2200) + '</hp:tr>',
        '<hp:tr>' + cell_xml(4, 0, '일    시', w_lbl, 2200, header=True, ppr=1) + cell_xml(4, 1, '202 . 0. 0. 00:00경', w_val, 2200) + '</hp:tr>',
        '<hp:tr>' + cell_xml(5, 0, '장    소', w_lbl, 2200, header=True, ppr=1) + cell_xml(5, 1, '서면 조사' if is_written else '진술청취실○', w_val, 2200) + '</hp:tr>',
        '<hp:tr>' + cell_xml(6, 0, '담 당 자', w_lbl, 2200, header=True, ppr=1) + cell_xml(6, 1, '조사0팀 ○○○ 조사관 / 00-0000-0000 / ○○○○@example.org', w_val, 2200) + '</hp:tr>',
    ]
    intro = '위 사건에 관하여 아래와 같이 서면으로 질의하고 답변을 받는다.' if is_written else '조사관 ○○○은 조사관 ○○○을 참여하게 하여 위 사건에 관하여 아래와 같이 문답한다.'
    return ''.join([
        p_xml(title, ppr=1, cpr=3, first_sec=True), p_xml('○○기관', ppr=1, cpr=4),
        table_xml(rows, 7, 2, BODY_W, 15400, tid=101), p_xml(intro, ppr=3, cpr=1),
        p_xml('문', ppr=4, cpr=1, tab_after_first=True), p_xml('답', ppr=4, cpr=1, tab_after_first=True),
        p_xml('문', ppr=4, cpr=1, tab_after_first=True), p_xml('답', ppr=4, cpr=1, tab_after_first=True),
        p_xml('', ppr=3, cpr=1), p_xml('위와 같이 진술하였음을 확인하고 서명·날인한다.', ppr=1, cpr=1),
        p_xml('진 술 인 :                      (서명 또는 인)', ppr=1, cpr=1), p_xml('조사관 ○○○', ppr=1, cpr=1),
    ])


def _overview_table():
    w_lbl, w_val = 9600, BODY_W - 9600
    fields = [('사건번호:', '00000000'), ('신고일:', ''), ('사건명:', '○○○ 사건'), ('신고인:', ''), ('피신고인:', ''), ('피해자:', ''), ('참고인:', '')]
    rows = ['<hp:tr>' + cell_xml(i, 0, lbl, w_lbl, 2100, header=True, ppr=1) + cell_xml(i, 1, val, w_val, 2100) + '</hp:tr>' for i, (lbl, val) in enumerate(fields)]
    return table_xml(rows, len(fields), 2, BODY_W, 2100 * len(fields), tid=102)


def build_report():
    return ''.join([
        p_xml('조 사 결 과 보 고 서', ppr=1, cpr=3, first_sec=True),
        p_xml('○○기관  |  조사0팀 ○○○ 조사관 / 00-0000-0000 / ○○○○@example.org', ppr=1, cpr=4),
        p_xml('Ⅰ. 사건 개요', ppr=2, cpr=2), _overview_table(),
        p_xml('Ⅱ. 조사 주요 경과', ppr=2, cpr=2), p_xml('• 조사 경과 기재', ppr=3, cpr=1),
        p_xml('Ⅲ. 신고취지', ppr=2, cpr=2), p_xml('신고취지 기재', ppr=3, cpr=1),
        p_xml('Ⅳ. 조사 내용', ppr=2, cpr=2),
        p_xml('1. 기초사실', ppr=2, cpr=2), p_xml('기초사실 기재', ppr=3, cpr=1),
        p_xml('2. 당사자 및 관계인 진술요지', ppr=2, cpr=2), p_xml('진술요지 기재', ppr=3, cpr=1),
        p_xml('3. 확인된 사실', ppr=2, cpr=2), p_xml('확인된 사실 기재', ppr=3, cpr=1),
        p_xml('Ⅴ. 결론 및 조치사항', ppr=2, cpr=2),
        p_xml('1. 결론', ppr=2, cpr=2), p_xml('결론 기재', ppr=3, cpr=1),
        p_xml('2. 조치사항', ppr=2, cpr=2), p_xml('조치사항 기재', ppr=3, cpr=1),
        p_xml('Ⅵ. 검토 의견', ppr=2, cpr=2), p_xml('검토 의견 기재', ppr=3, cpr=1),
        p_xml('붙임  1. 조사기록목록 1부.', ppr=2, cpr=2),
    ])


def build_precheck():
    return ''.join([
        p_xml('사 전 조 사 결 과 보 고 서', ppr=1, cpr=3, first_sec=True),
        p_xml('○○기관  |  조사0팀 ○○○ 조사관 / 00-0000-0000 / ○○○○@example.org', ppr=1, cpr=4),
        p_xml('Ⅰ. 사건 개요', ppr=2, cpr=2), _overview_table(),
        p_xml('Ⅱ. 조사 진행 경과', ppr=2, cpr=2), p_xml('• 진행 경과 기재', ppr=3, cpr=1),
        p_xml('Ⅲ. 신고취지', ppr=2, cpr=2), p_xml('신고취지 기재', ppr=3, cpr=1),
        p_xml('Ⅳ. 조사결과 (조사내용에 따라 당사자 진술 및 확인된 사실 등 항목 추가)', ppr=2, cpr=2), p_xml('조사결과 기재', ppr=3, cpr=1),
        p_xml('Ⅴ. 판단', ppr=2, cpr=2), p_xml('판단 기재', ppr=3, cpr=1),
        p_xml('Ⅵ. 검토 의견', ppr=2, cpr=2), p_xml('검토 의견 기재', ppr=3, cpr=1),
        p_xml('붙임  1. 관련 자료 1부.', ppr=2, cpr=2),
    ])


def build_reason():
    hdr_rows = [
        '<hp:tr>' + cell_xml(0, 0, '○○기관', BODY_W, 2000, header=True, ppr=1, cpr=2) + '</hp:tr>',
        '<hp:tr>' + cell_xml(1, 0, '00000000 사건 결정 이유서', BODY_W, 3000, header=False, ppr=1, cpr=3) + '</hp:tr>',
    ]
    return ''.join([
        p_xml('', ppr=0, cpr=1, first_sec=True), table_xml(hdr_rows, 2, 1, BODY_W, 5000, tid=103),
        p_xml('Ⅰ. 피신고인', ppr=2, cpr=2), p_xml('Ⅱ. 사건명', ppr=2, cpr=2),
        p_xml('Ⅲ. 결정(주문)', ppr=2, cpr=2), p_xml('Ⅳ. 결정 이유', ppr=2, cpr=2),
        p_xml('1. 신고취지', ppr=2, cpr=2), p_xml('신고취지 기재', ppr=3, cpr=1),
        p_xml('2. 확인된 사실', ppr=2, cpr=2), p_xml('확인된 사실 기재', ppr=3, cpr=1),
        p_xml('3. 결정 이유', ppr=2, cpr=2), p_xml('결정 이유 기재', ppr=3, cpr=1),
        p_xml('Ⅴ. 심의위원회 결정일:', ppr=2, cpr=2),
    ])


def build_case_cover():
    u, rem = BODY_W // 12, BODY_W - (BODY_W // 12) * 12
    w = lambda cols, last=False: u * cols + (rem if last else 0)
    rows = [
        '<hp:tr>' + cell_xml(0, 0, '사 건 기 록 (표 지)', w(10), 4200, col_span=10, header=True, ppr=1, cpr=3) + cell_xml(0, 10, '제 1 권', w(2, True), 4200, col_span=2, ppr=1, cpr=2) + '</hp:tr>',
        '<hp:tr>' + cell_xml(1, 0, '○○기관', BODY_W, 2200, col_span=12, ppr=1, cpr=2) + '</hp:tr>',
        '<hp:tr>' + cell_xml(2, 0, '사건번호', w(1), 2400, header=True, ppr=1) + cell_xml(2, 1, '', w(7), 2400, col_span=7) + cell_xml(2, 8, '접수', w(1), 2400, header=True, ppr=1) + cell_xml(2, 9, '□ 신고', w(2), 2400, col_span=2, ppr=1) + cell_xml(2, 11, '□ 직권', w(1, True), 2400, ppr=1) + '</hp:tr>',
        '<hp:tr>' + cell_xml(3, 0, '구분', w(1), 2400, header=True, ppr=1) + cell_xml(3, 1, '', w(7), 2400, col_span=7) + cell_xml(3, 8, '분야', w(1), 2400, header=True, ppr=1) + cell_xml(3, 9, '□ 비리', w(2), 2400, col_span=2, ppr=1) + cell_xml(3, 11, '□ 인권', w(1, True), 2400, ppr=1) + '</hp:tr>',
        '<hp:tr>' + cell_xml(4, 0, '사건명', w(1), 3000, header=True, ppr=1) + cell_xml(4, 1, '', w(11, True), 3000, col_span=11) + '</hp:tr>',
        '<hp:tr>' + cell_xml(5, 0, '신고인', w(1), 2600, header=True, ppr=1) + cell_xml(5, 1, '', w(11, True), 2600, col_span=11) + '</hp:tr>',
        '<hp:tr>' + cell_xml(6, 0, '피신고인', w(1), 2600, header=True, ppr=1) + cell_xml(6, 1, '', w(11, True), 2600, col_span=11) + '</hp:tr>',
        '<hp:tr>' + cell_xml(7, 0, '처리결과', w(1), 2800, header=True, ppr=1) + cell_xml(7, 1, '', w(11, True), 2800, col_span=11) + '</hp:tr>',
        '<hp:tr>' + cell_xml(8, 0, '신고일', w(3), 2400, col_span=3, header=True, ppr=1) + cell_xml(8, 3, '', w(3), 2400, col_span=3, ppr=1) + cell_xml(8, 6, '', w(6, True), 2400, col_span=6) + '</hp:tr>',
        '<hp:tr>' + cell_xml(9, 0, '종결일', w(3), 2400, col_span=3, header=True, ppr=1) + cell_xml(9, 3, '', w(3), 2400, col_span=3, ppr=1) + cell_xml(9, 6, '', w(6, True), 2400, col_span=6) + '</hp:tr>',
        '<hp:tr>' + cell_xml(10, 0, '조치요청', w(3), 2400, col_span=3, header=True, ppr=1) + cell_xml(10, 3, '', w(3), 2400, col_span=3, ppr=1) + cell_xml(10, 6, '', w(6, True), 2400, col_span=6) + '</hp:tr>',
        '<hp:tr>' + cell_xml(11, 0, '비고', w(1), 3200, header=True, ppr=1) + cell_xml(11, 1, '', w(11, True), 3200, col_span=11) + '</hp:tr>',
        '<hp:tr>' + cell_xml(12, 0, '담당부서', w(1), 2600, header=True, ppr=1) + cell_xml(12, 1, '', w(6), 2600, col_span=6, ppr=1) + cell_xml(12, 7, '담당자', w(1), 2600, header=True, ppr=1) + cell_xml(12, 8, '', w(4, True), 2600, col_span=4, ppr=1) + '</hp:tr>',
    ]
    return p_xml('', ppr=0, cpr=1, first_sec=True) + table_xml(rows, 13, 12, BODY_W, 35200, tid=104)


def _record_header_table(title, tid):
    w0, w1, w2, w3 = 9000, 15095, 9000, BODY_W - 9000 - 15095 - 9000
    rows = [
        '<hp:tr>' + cell_xml(0, 0, title, BODY_W, 3200, col_span=4, header=True, ppr=1, cpr=3) + '</hp:tr>',
        '<hp:tr>' + cell_xml(1, 0, '○○기관', BODY_W, 2000, col_span=4, ppr=1, cpr=4) + '</hp:tr>',
        '<hp:tr>' + cell_xml(2, 0, '사건번호', w0, 2200, header=True, ppr=1) + cell_xml(2, 1, '00000000', w1, 2200, ppr=1) + cell_xml(2, 2, '담당자', w2, 2200, header=True, ppr=1) + cell_xml(2, 3, '조사관 ○○○', w3, 2200, ppr=1) + '</hp:tr>',
    ]
    return table_xml(rows, 3, 4, BODY_W, 7400, tid=tid)


def _build_record_list(title, cols, tid_hdr, tid_tbl):
    hdr = '<hp:tr>' + ''.join(cell_xml(0, c, lbl, w, 2400, header=True, ppr=1) for c, (lbl, w) in enumerate(cols)) + '</hp:tr>'
    data = ['<hp:tr>' + ''.join(cell_xml(r, c, '', w, 2200, ppr=(0 if c == 1 else 1)) for c, (_, w) in enumerate(cols)) + '</hp:tr>' for r in range(1, 6)]
    return p_xml('', ppr=0, cpr=1, first_sec=True) + _record_header_table(title, tid=tid_hdr) + p_xml('', ppr=0, cpr=1) + table_xml([hdr] + data, 6, len(cols), BODY_W, 13400, tid=tid_tbl)


def generate_all():
    targets = [
        ('qa_reporter.hwpx', '신고인 문답조서', build_qa('문 답 조 서', '신고인(또는 참고인, 피해자)', False)),
        ('qa_respondent.hwpx', '피신고인 문답조서', build_qa('문 답 조 서', '피신고인', False)),
        ('qa_written.hwpx', '서면 문답조서', build_qa('서 면 문 답 조 서', '신고인(또는 참고인, 피해자)', True)),
        ('report.hwpx', '조사결과보고서', build_report()),
        ('precheck.hwpx', '사전조사 결과보고서', build_precheck()),
        ('reason.hwpx', '결정 이유서', build_reason()),
        ('case_cover.hwpx', '사건기록 표지', build_case_cover()),
        ('record_list.hwpx', '조사기록목록', _build_record_list('조 사 기 록 목 록', [('번호', 4200), ('기록명', 20990), ('작성자(제출자)', 9600), ('작성일(제출일)', 8200), ('쪽수', 5200)], 105, 106)),
        ('record_list_35.hwpx', '기록목록', _build_record_list('기 록 목 록', [('번호', 4600), ('기록명', 27390), ('작성일', 9600), ('쪽수', 6600)], 107, 108)),
    ]
    for fn, title, body in targets:
        path = write_hwpx(fn, title, body)
        print(f'Generated {os.path.relpath(path, BASE)} ({os.path.getsize(path)} bytes)')


if __name__ == '__main__':
    generate_all()
