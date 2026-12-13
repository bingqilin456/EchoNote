"""课程原文节选和预标注关系。仅供内置样例使用，不接收客户端路径。"""

import json
import re
from pathlib import Path
from typing import Literal

from .document import Block, Document
from .extract import ConceptCandidate, ExtractionResult, PropositionCandidate, RelationCandidate, Surface
from .normalize import NORM_VERSION, normalize_text, sha256_text
from .splitter import SplitUnit

TITLES = {'java': '面向对象程序设计（Java）', 'probability': '概率论与数理统计'}
VERSION = 'course-v2'
KINDS = {'PART_OF': 'boundary', 'CAUSES': 'cause', 'CONTRASTS_WITH': 'contrast'}
CourseMode = Literal['annotated', 'ai']


def term_pattern(term: str) -> re.Pattern[str]:
    # Java 标识符按完整单词定位，List 不能命中 ArrayList 或 LinkedList 内部。
    literal = re.escape(term)
    if term.isascii():
        return re.compile(r'(?<!\w)' + literal + r'(?!\w)', re.ASCII)
    return re.compile(literal)


def load(path: Path, mode: CourseMode) -> tuple[Document, list[dict]]:
    """完整节选使用预标注；模型试抽只取同一主题的前三段，独立入库。"""
    rows = json.loads(path.read_text(encoding='utf-8'))
    title = TITLES[path.stem]
    if mode == 'ai':
        rows = [{key: row[key] for key in ('source', 'line', 'text')} for row in rows[:3]]
        title += ' · AI 试抽'

    digest = sha256_text(json.dumps([VERSION, path.stem, mode, rows], ensure_ascii=False, sort_keys=True))
    blocks = []
    for item in rows:
        chapter, filename = item['source'].split('/')
        blocks.append(Block(len(blocks), chapter, level=1, tag='标题'))
        blocks.append(Block(len(blocks), filename, level=2, tag='标题'))
        locator = {'line': item['line'], 'course': path.stem, 'courseMode': mode}
        if mode == 'annotated':
            locator['cloze'] = item['to']
            locator['relationType'] = item['type']
        blocks.append(Block(len(blocks), normalize_text(item['text']), locator=locator))
    document = Document(title, 'markdown', digest, NORM_VERSION, VERSION, blocks)
    return document, rows if mode == 'annotated' else []


def extract_notes(rows: list[dict], units: list[SplitUnit]) -> ExtractionResult:
    result = ExtractionResult()
    concepts = {}
    for index, (item, unit) in enumerate(zip(rows, units, strict=True)):
        text = unit.content
        relation = item['type']
        if text != normalize_text(item['text']):
            raise ValueError('课程节选与原文不一致')
        source = item.get('fromLabel', item['from'])
        for name, surface in ((source, item['from']), (item['to'], item['to'])):
            match = term_pattern(surface).search(text)
            if not match:
                raise ValueError(f'课程节选中未找到完整术语：{surface}')
            concept = concepts.setdefault(name, ConceptCandidate(name))
            concept.surfaces.append(Surface(index, surface, match.start(), match.end()))
        result.propositions.append(PropositionCandidate(text, KINDS[relation], index, text, 0, len(text)))
        result.relations.append(RelationCandidate(
            relation, 'concept', source, 'concept', item['to'], index, text, 0, len(text)
        ))
    result.concepts = list(concepts.values())
    return result
