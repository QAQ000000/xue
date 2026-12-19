"""python scripts/strokes.py path/to/kanjivg-20260714-main.zip (or extracted directory)"""
from pathlib import Path
from xml.etree import ElementTree as ET
import json
import re
import sys
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
plan = json.loads((ROOT / 'course/grade1.json').read_text('utf8'))
source = Path(sys.argv[1])
archive = ZipFile(source) if source.is_file() else None
files = {Path(n).name: n for n in (archive.namelist() if archive else source.rglob('*.svg'))}
groups = {}
paths = {}
for section, label in [('hiragana','平假名'), ('katakana','片假名'), ('kanjiGroups','一年级汉字')]:
    text = ''.join(val for val in plan[section].values() if val != '综合复习')
    chars = ''.join(dict.fromkeys(text.replace('・','')))
    groups[label] = chars
    for char in chars:
        code = f'{ord(char):05x}'
        filename = files[code + '.svg']
        svg = ET.fromstring(archive.read(filename) if archive else filename.read_bytes())
        if svg.get('viewBox') != '0 0 109 109':
            raise ValueError(char)
        strokes = []
        for node in svg.iter():
            if node.tag.endswith('}path'):
                d = node.get('d','')
                if node.get('id') != f'kvg:{code}-s{len(strokes)+1}' or not re.fullmatch(r'[Mm][MmLlZzHhVvCcSsQqTtAa0-9eE.,+\s-]+',d):
                    raise ValueError((char,node.attrib))
                strokes.append(d)
        if not strokes or any(n.get('transform') for n in svg.iter() if n.tag.endswith(('}g','}path'))):
            raise ValueError(f'Inspect {char} manually')
        paths[char] = strokes
    print(label,len(chars),sum(len(paths[c]) for c in chars),'strokes')

notice = """// KanjiVG © 2009/2010/2011 Ulrich Apel. SVG paths extracted in stroke order.
// https://github.com/KanjiVG/kanjivg/releases/tag/r20260714
// Adapted data licensed CC BY-SA 3.0 https://creativecommons.org/licenses/by-sa/3.0/
"""
out = json.dumps(dict(groups=groups, paths=paths), ensure_ascii=False, indent=1)
(ROOT / 'docs/stroke-data.js').write_text(notice+'const strokeData = '+out+'\n',encoding='utf8')
