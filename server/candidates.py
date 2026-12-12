"""候选关系导入：模型抽取或人工标注产出的边，走同一条校验通道。

关键设计：**模型只给 quote（原文摘句），区间由程序自己算。**
这样模型不必自报 char_span，也不会因为算错偏移把整条边连到错误位置；
找不到引文的边直接丢弃并记日志，不猜位置。
"""

from __future__ import annotations

import json
import pathlib
import sqlite3

from . import mapping
from .db import now, short_id
from .splitter import SplitUnit
from .validate import causal_evidence_error, part_of_evidence_error


def load_json(path: str | pathlib.Path) -> dict:
    return json.loads(pathlib.Path(path).read_text(encoding='utf-8'))


def locate_quote(units: list[SplitUnit], quote: str, hint: str | None = None) -> tuple[int, int, int] | None:
    """在单元里定位引文，返回 (unit_index, start, end)；定位不到返回 None。"""
    candidates = list(enumerate(units))
    if hint:
        preferred = [(i, u) for i, u in candidates if hint in u.heading_path]
        candidates = preferred + [item for item in candidates if item not in preferred]

    for index, unit in candidates:
        pos = unit.content.find(quote)
        if pos >= 0:
            return index, pos, pos + len(quote)
    return None


def import_relations(
    con: sqlite3.Connection,
    doc_id: str,
    units: list[SplitUnit],
    items: list[dict],
    doc_version: int = 1,
) -> dict[str, object]:
    imported = 0
    skipped: list[dict[str, str]] = []

    for item in items:
        adapted, reason = mapping.adapt_relation(item)
        if adapted is None:
            skipped.append({
                'src': str(item.get('src') or item.get('source') or ''),
                'dst': str(item.get('dst') or item.get('target') or ''),
                'reason': reason,
            })
            continue

        rel_type = adapted['rel_type']
        src_name, dst_name = adapted['src'], adapted['dst']
        quote = adapted['quote']
        evidence_type = adapted['evidence_type']

        src = con.execute(
            'SELECT concept_id FROM concept WHERE doc_id = ? AND canonical_name = ?',
            (doc_id, src_name),
        ).fetchone()
        dst = con.execute(
            'SELECT concept_id FROM concept WHERE doc_id = ? AND canonical_name = ?',
            (doc_id, dst_name),
        ).fetchone()
        if src is None or dst is None:
            missing = src_name if src is None else dst_name
            skipped.append({'src': src_name, 'dst': dst_name, 'reason': f'概念不存在：{missing}'})
            continue

        located = locate_quote(units, quote, adapted.get('unit_hint'))
        if located is None:
            skipped.append({'src': src_name, 'dst': dst_name, 'reason': '引文在材料里找不到，拒绝落库'})
            continue
        if rel_type == 'CAUSES' and (reason := causal_evidence_error(quote)):
            skipped.append({'src': src_name, 'dst': dst_name, 'reason': reason})
            continue
        if rel_type == 'PART_OF' and (reason := part_of_evidence_error(quote, src_name, dst_name)):
            skipped.append({'src': src_name, 'dst': dst_name, 'reason': reason})
            continue

        unit_index, start, end = located
        unit_id = units[unit_index].unit_id
        relation_id = short_id('r', doc_id, rel_type, src['concept_id'], dst['concept_id'])
        if con.execute('SELECT 1 FROM relation WHERE relation_id = ?', (relation_id,)).fetchone():
            continue

        evidence_id = short_id('e', 'rel', relation_id, unit_id, start, end, quote)
        if not con.execute('SELECT 1 FROM evidence WHERE evidence_id = ?', (evidence_id,)).fetchone():
            con.execute(
                'INSERT INTO evidence (evidence_id, unit_id, proposition_id, quote, span_start,'
                " span_end, doc_version, check_status, created_at) VALUES (?,?,NULL,?,?,?,?,'pending',?)",
                (evidence_id, unit_id, quote, start, end, doc_version, now()),
            )

        con.execute(
            'INSERT INTO relation (relation_id, doc_id, rel_type, src_kind, src_id, dst_kind, dst_id,'
            ' evidence_id, evidence_type, review_status, created_at)'
            " VALUES (?,?,?,'concept',?,'concept',?,?,?,'candidate',?)",
            (relation_id, doc_id, rel_type, src['concept_id'], dst['concept_id'],
             evidence_id, evidence_type, now()),
        )
        imported += 1

    con.commit()
    return {'imported': imported, 'skipped': skipped}
