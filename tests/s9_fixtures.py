#!/usr/bin/env python3
"""S9-01 fixture 產生器：造三個 xlsx 用於證明「有內容但解析 0 格」的資料遺失紅線。
純 zipfile 手刻，不依賴 openpyxl（保證與本機環境無關）。"""
import zipfile, sys, os

CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types'
MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
RNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

def ct(with_chart=False, with_style=False):
    parts = [
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
    ]
    if with_chart:
        parts.append('<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>')
        parts.append('<Override PartName="/xl/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>')
    if with_style:
        parts.append('<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>')
        parts.append('<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>')
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<Types xmlns="{CT_NS}">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            + ''.join(parts) + '</Types>')

def wb():
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<workbook xmlns="{MAIN}" xmlns:r="{RNS}"><sheets>'
            '<sheet name="圖表頁" sheetId="1" r:id="rId1"/></sheets></workbook>')

def wbrels(with_chart=False, with_style=False):
    rs = ['<Relationship Id="rId1" Type="%s/worksheets/sheet1.xml" Target="worksheets/sheet1.xml"/>' % (RNS)]
    n = 2
    if with_style:
        rs.append('<Relationship Id="rId%d" Type="%s/styles" Target="styles.xml"/>' % (n, RNS)); n += 1
        rs.append('<Relationship Id="rId%d" Type="%s/sharedStrings" Target="sharedStrings.xml"/>' % (n, RNS)); n += 1
    if with_chart:
        rs.append('<Relationship Id="rId%d" Type="%s/drawing" Target="drawings/drawing1.xml"/>' % (n, RNS)); n += 1
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + ''.join(rs) + '</Relationships>')

def srels(with_chart=False):
    if not with_chart:
        return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>')
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="%s/drawing" Target="../drawings/drawing1.xml"/>'
            '</Relationships>' % RNS)

def sheet(with_chart=False, data=False, dim='A1:E12'):
    data_xml = ''
    if data:
        rows = []
        rows.append('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>')
        rows.append('<row r="2"><c r="A2"><v>100</v></c><c r="B2"><v>250</v></c></row>')
        rows.append('<row r="3"><c r="A3"><v>200</v></c><c r="B3" t="s"><v>2</v></c></row>')
        data_xml = '<sheetData>' + ''.join(rows) + '</sheetData>'
    else:
        data_xml = '<sheetData/>'
    drawing = '<drawing r:id="rId1"/>' if with_chart else ''
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<worksheet xmlns="{MAIN}" xmlns:r="{RNS}">'
            f'<dimension ref="{dim}"/>{data_xml}{drawing}</worksheet>')

CHART = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" '
         'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
         '<c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>年度營收圖表</a:t></a:r></a:p></c:rich></c:tx></c:title>'
         '<c:plotArea><c:barChart><c:ser><c:cat><c:strRef><c:f>圖表頁!$A$1:$A$3</c:f></c:strRef></c:cat>'
         '<c:val><c:numRef><c:f>圖表頁!$B$1:$B$3</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea>'
         '</c:chart></c:chartSpace>')

DRAWING = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" '
           'xmlns:r="%s"><xdr:twoCellAnchor><xdr:graphicFrame macro="">'
           '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
           '<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/>'
           '</a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>' % RNS)

# 真實風格：粗體標題＋底色＋百分比數字格式（目前 importXlsxBytes 完全不讀 styles.xml）
STYLES = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          f'<styleSheet xmlns="{MAIN}">'
          '<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts>'
          '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>'
          '<font><b/><sz val="12"/><color rgb="FFFF0000"/><name val="Calibri"/></font></fonts>'
          '<fills count="2"><fill><patternFill patternType="none"/></fill>'
          '<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill></fills>'
          '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
          '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
          '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
          '<xf numFmtId="0" fontId="1" fillId="1" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center"/></xf>'
          '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>'
          '<cellStyles count="1"><cellStyle name="Standard" xfId="0" builtinId="0"/></cellStyles></styleSheet>')

SST = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
       f'<sst xmlns="{MAIN}" count="3" uniqueCount="3">'
       '<si><t>項目</t></si><si><t>金額</t></si><si><t>執行率</t></si></sst>')

def sheet_styled():
    rows = [
        '<row r="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="1" t="s"><v>1</v></c></row>',
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" s="2"><v>0.835</v></c></row>',
    ]
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<worksheet xmlns="{MAIN}" xmlns:r="{RNS}"><dimension ref="A1:B2"/>'
            '<sheetData>' + ''.join(rows) + '</sheetData></worksheet>')

def write(path, files):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, content in files.items():
            z.writestr(name, content)

out = sys.argv[1] if len(sys.argv) > 1 else '/tmp/s9_fixtures'
os.makedirs(out, exist_ok=True)

# (1) 僅圖表、無任何儲存格：目前會被當成「成功開檔」→ 存檔蓋掉原檔 = 圖表資料遺失
write(os.path.join(out, 'chart_only.xlsx'), {
    '[Content_Types].xml': ct(with_chart=True),
    '_rels/.rels': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                    '<Relationship Id="rId1" Type="%s/officeDocument" Target="xl/workbook.xml"/></Relationships>' % RNS),
    'xl/workbook.xml': wb(),
    'xl/_rels/workbook.xml.rels': wbrels(with_chart=True),
    'xl/worksheets/sheet1.xml': sheet(with_chart=True),
    'xl/worksheets/_rels/sheet1.xml.rels': srels(with_chart=True),
    'xl/drawings/drawing1.xml': DRAWING,
    'xl/charts/chart1.xml': CHART,
})

# (2) 有真實樣式（粗體/紅字/底色/置中/百分比格式）：目前樣式全滅但照樣「成功開檔＋原檔名存檔」
write(os.path.join(out, 'styled.xlsx'), {
    '[Content_Types].xml': ct(with_style=True),
    '_rels/.rels': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                    '<Relationship Id="rId1" Type="%s/officeDocument" Target="xl/workbook.xml"/></Relationships>' % RNS),
    'xl/workbook.xml': wb(),
    'xl/_rels/workbook.xml.rels': wbrels(with_style=True),
    'xl/worksheets/sheet1.xml': sheet_styled(),
    'xl/styles.xml': STYLES,
    'xl/sharedStrings.xml': SST,
    'xl/worksheets/_rels/sheet1.xml.rels': srels(False),
})

# (3) 正常有資料、無樣式：反向鎖，證明新紅線不會誤殺可安全開的檔
write(os.path.join(out, 'plain.xlsx'), {
    '[Content_Types].xml': ct(),
    '_rels/.rels': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                    '<Relationship Id="rId1" Type="%s/officeDocument" Target="xl/workbook.xml"/></Relationships>' % RNS),
    'xl/workbook.xml': wb(),
    'xl/_rels/workbook.xml.rels': wbrels(),
    'xl/worksheets/sheet1.xml': sheet(data=True),
    'xl/worksheets/_rels/sheet1.xml.rels': srels(False),
    'xl/sharedStrings.xml': SST,
})
# (4) 有資料、但含我們完全無法承載的樞紐分析表 → 必須「可開但降唯讀」（不走拒開）
write(os.path.join(out, 'pivot_mixed.xlsx'), {
    '[Content_Types].xml': ct(with_style=True),
    '_rels/.rels': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                    '<Relationship Id="rId1" Type="%s/officeDocument" Target="xl/workbook.xml"/></Relationships>' % RNS),
    'xl/workbook.xml': wb(),
    'xl/_rels/workbook.xml.rels': wbrels(with_style=True),
    'xl/worksheets/sheet1.xml': sheet(data=True),
    'xl/sharedStrings.xml': SST,
    'xl/styles.xml': STYLES,
    'xl/pivotTables/pivotTable1.xml': '<?xml version="1.0" encoding="UTF-8"?><pivotTableDefinition xmlns="%s" name="樞紐分析表1"/>' % MAIN,
    'xl/worksheets/_rels/sheet1.xml.rels': srels(False),
})
for n in ('chart_only.xlsx', 'styled.xlsx', 'plain.xlsx', 'pivot_mixed.xlsx'):
    p = os.path.join(out, n)
    print(n, os.path.getsize(p), 'bytes')
