"""落库：把抽取结果写进图谱表（全部 candidate），并生成版本快照。"""

from __future__ import annotations

import hashlib
import json
import sqlite3

from .db import now, short_id
from .extract import ExtractionResult
from .splitter import SplitUnit

BUILDER_VERSION = 'builder-v1.0'


def find_doc_id(con: sqlite3.Connection, sha256: str) -> str | None:
    row = con.execute('SELECT doc_id FROM source_doc WHERE sha256 = ?', (sha256,)).fetchone()
    return row['doc_id'] if row else None


def get_or_create_doc(
    con: sqlite3.Connection,
    *,
    title: str,
    fmt: str,
    origin: str,
    origin_path: str,
    sha256: str,
    byte_size: int,
    parser_version: str,
    norm_version: str,
    clean_version: str = 'clean-v0',
) -> tuple[str, bool]:
    """同内容重复导入直接复用 doc_id（幂等）。"""
    existing = find_doc_id(con, sha256)
    if existing:
        return existing, False

    doc_id = short_id('doc', sha256)
    con.execute(
        'INSERT INTO source_doc (doc_id, title, format, origin, origin_path, sha256, byte_size,'
        ' parser_version, norm_version, clean_version, doc_version, created_at)'
        ' VALUES (?,?,?,?,?,?,?,?,?,?,1,?)',
        (doc_id, title, fmt, origin, origin_path, sha256, byte_size, parser_version,
         norm_version, clean_version, now()),
    )
    con.commit()
    return doc_id, True


def insert_units(con: sqlite3.Connection, doc_id: str, units: list[SplitUnit], doc_version: int = 1) -> int:
    inserted = 0
    for unit in units:
        exists = con.execute('SELECT 1 FROM knowledge_unit WHERE unit_id = ?', (unit.unit_id,)).fetchone()
        if exists:
            continue
        con.execute(
            'INSERT INTO knowledge_unit (unit_id, doc_id, parent_unit_id, is_split_parent, order_index,'
            ' heading_path, source_locator, content, char_len, doc_version, created_at)'
            ' VALUES (?,?,?,?,?,?,?,?,?,?,?)',
            (
                unit.unit_id, doc_id, unit.parent_unit_id, unit.is_split_parent, unit.order_index,
                unit.heading_path, unit.source_locator, unit.content, len(unit.content),
                doc_version, now(),
            ),
        )
        inserted += 1
    con.commit()
    return inserted


def insert_candidates(
    con: sqlite3.Connection,
    doc_id: str,
    units: list[SplitUnit],
    result: ExtractionResult,
    doc_version: int = 1,
) -> dict[str, int]:
    counts = {'concept': 0, 'surface': 0, 'proposition': 0, 'evidence': 0, 'relation': 0}
    concept_ids: dict[str, str] = {}

    for cand in result.concepts:
        concept_id = short_id('c', doc_id, cand.canonical_name)
        concept_ids[cand.canonical_name] = concept_id
        if not con.execute('SELECT 1 FROM concept WHERE concept_id = ?', (concept_id,)).fetchone():
            con.execute(
                "INSERT INTO concept (concept_id, doc_id, canonical_name, review_status, created_at)"
                " VALUES (?,?,?,'candidate',?)",
                (concept_id, doc_id, cand.canonical_name, now()),
            )
            counts['concept'] += 1

        for surface in cand.surfaces:
            unit_id = units[surface.unit_index].unit_id
            surface_id = short_id('s', concept_id, unit_id, surface.start, surface.end, surface.surface)
            if con.execute('SELECT 1 FROM concept_surface WHERE surface_id = ?', (surface_id,)).fetchone():
                continue
            con.execute(
                'INSERT INTO concept_surface (surface_id, concept_id, unit_id, surface, span_start,'
                ' span_end, doc_version, check_status) VALUES (?,?,?,?,?,?,?,?)',
                (surface_id, concept_id, unit_id, surface.surface, surface.start, surface.end,
                 doc_version, 'pending'),
            )
            counts['surface'] += 1

    proposition_ids: dict[str, str] = {}
    for cand in result.propositions:
        proposition_id = short_id('p', doc_id, cand.kind, cand.statement)
        proposition_ids[cand.statement] = proposition_id
        unit_id = units[cand.unit_index].unit_id
        if not con.execute('SELECT 1 FROM proposition WHERE proposition_id = ?', (proposition_id,)).fetchone():
            con.execute(
                'INSERT INTO proposition (proposition_id, doc_id, statement, kind, evidence_type,'
                " is_objective, review_status, created_at) VALUES (?,?,?,?,?,0,'candidate',?)",
                (proposition_id, doc_id, cand.statement, cand.kind, cand.evidence_type, now()),
            )
            counts['proposition'] += 1

        evidence_id = short_id('e', proposition_id, unit_id, cand.start, cand.end, cand.quote)
        if con.execute('SELECT 1 FROM evidence WHERE evidence_id = ?', (evidence_id,)).fetchone():
            continue
        con.execute(
            'INSERT INTO evidence (evidence_id, unit_id, proposition_id, quote, span_start, span_end,'
            " doc_version, check_status, created_at) VALUES (?,?,?,?,?,?,?,'pending',?)",
            (evidence_id, unit_id, proposition_id, cand.quote, cand.start, cand.end, doc_version, now()),
        )
        counts['evidence'] += 1

    for cand in result.relations:
        if cand.src_kind == 'concept':
            src_id = concept_ids.get(cand.src_ref)
            dst_id = concept_ids.get(cand.dst_ref)
            if not src_id or not dst_id:
                continue
        else:
            src_id = proposition_ids.get(cand.src_ref)
            dst_id = proposition_ids.get(cand.dst_ref)
            if not src_id or not dst_id:
                continue

        unit_id = units[cand.unit_index].unit_id
        relation_id = short_id('r', doc_id, cand.rel_type, src_id, dst_id)
        if con.execute('SELECT 1 FROM relation WHERE relation_id = ?', (relation_id,)).fetchone():
            continue

        evidence_id = short_id('e', 'rel', relation_id, unit_id, cand.start, cand.end, cand.quote)
        if not con.execute('SELECT 1 FROM evidence WHERE evidence_id = ?', (evidence_id,)).fetchone():
            con.execute(
                'INSERT INTO evidence (evidence_id, unit_id, proposition_id, quote, span_start, span_end,'
                " doc_version, check_status, created_at) VALUES (?,?,NULL,?,?,?,?,'pending',?)",
                (evidence_id, unit_id, cand.quote, cand.start, cand.end, doc_version, now()),
            )
            counts['evidence'] += 1

        con.execute(
            'INSERT INTO relation (relation_id, doc_id, rel_type, src_kind, src_id, dst_kind, dst_id,'
            " evidence_id, review_status, created_at) VALUES (?,?,?,?,?,?,?,?,'candidate',?)",
            (relation_id, doc_id, cand.rel_type, cand.src_kind, src_id, cand.dst_kind, dst_id,
             evidence_id, now()),
        )
        counts['relation'] += 1

    con.commit()
    return counts


def graph_digest(con: sqlite3.Connection, doc_id: str) -> tuple[str, dict[str, int]]:
    """规范化摘要：只覆盖结构本身，不含时间戳与人工确认状态之外的易变字段。"""
    lines: list[str] = []
    stats: dict[str, int] = {}

    units = con.execute(
        'SELECT unit_id, order_index, content FROM knowledge_unit WHERE doc_id = ? ORDER BY order_index',
        (doc_id,),
    ).fetchall()
    stats['unit'] = len(units)
    lines += [f'u|{row["unit_id"]}|{row["content"]}' for row in units]

    concepts = con.execute(
        'SELECT concept_id, canonical_name FROM concept WHERE doc_id = ? ORDER BY concept_id', (doc_id,)
    ).fetchall()
    stats['concept'] = len(concepts)
    lines += [f'c|{row["concept_id"]}|{row["canonical_name"]}' for row in concepts]

    props = con.execute(
        'SELECT proposition_id, kind, statement FROM proposition WHERE doc_id = ? ORDER BY proposition_id',
        (doc_id,),
    ).fetchall()
    stats['proposition'] = len(props)
    lines += [f'p|{row["proposition_id"]}|{row["kind"]}|{row["statement"]}' for row in props]

    rels = con.execute(
        "SELECT relation_id, rel_type, src_id, dst_id FROM relation"
        " WHERE doc_id = ? AND review_status <> 'rejected' ORDER BY relation_id",
        (doc_id,),
    ).fetchall()
    stats['relation'] = len(rels)
    lines += [f'r|{row["relation_id"]}|{row["rel_type"]}|{row["src_id"]}|{row["dst_id"]}' for row in rels]
    # 关系审核改变可检索范围。保留最近一次人工决定，使撤销后仍能追溯版本。
    decisions = con.execute(
        "SELECT r.relation_id, r.review_status, MAX(l.log_id) AS revision FROM relation r"
        " JOIN review_log l ON l.entity_kind = 'relation' AND l.entity_id = r.relation_id"
        " WHERE r.doc_id = ? GROUP BY r.relation_id ORDER BY r.relation_id", (doc_id,),
    )
    lines += [f'review|{r["relation_id"]}|{r["review_status"]}|{r["revision"]}' for r in decisions]

    digest = hashlib.sha256('\n'.join(lines).encode('utf-8')).hexdigest()
    return digest, stats


def create_graph_version(con: sqlite3.Connection, doc_id: str, *, commit: bool = True) -> tuple[str, bool]:
    """内容没变就复用已有版本，变了则递增 g-vN。返回 (版本号, 是否新建)。"""
    digest, stats = graph_digest(con, doc_id)
    existing = con.execute(
        'SELECT graph_version FROM graph_version WHERE doc_id = ? AND digest = ?', (doc_id, digest)
    ).fetchone()
    if existing:
        return existing['graph_version'], False

    last = con.execute(
        'SELECT graph_version FROM graph_version WHERE doc_id = ? '
        "ORDER BY CAST(SUBSTR(graph_version, 4) AS INTEGER) DESC LIMIT 1",
        (doc_id,),
    ).fetchone()
    # 版本号是全库主键，父版本则只沿同一份材料追踪。
    parent = last['graph_version'] if last else None
    row = con.execute(
        'INSERT INTO graph_version (graph_version, doc_id, digest, builder_version, parent_version,'
        " stats_json, created_at) SELECT 'g-v' || (COALESCE(MAX(CAST(SUBSTR(graph_version, 4) AS INTEGER)), 0) + 1),"
        ' ?,?,?,?,?,? FROM graph_version WHERE true ON CONFLICT(doc_id, digest) DO NOTHING RETURNING graph_version',
        (doc_id, digest, BUILDER_VERSION, parent, json.dumps(stats, ensure_ascii=False), now()),
    ).fetchone()
    if commit:
        con.commit()
    if row is None:
        return con.execute(
            'SELECT graph_version FROM graph_version WHERE doc_id = ? AND digest = ?', (doc_id, digest),
        ).fetchone()['graph_version'], False
    return row['graph_version'], True


def confirm_objective(con: sqlite3.Connection, proposition_id: str, operator: str) -> None:
    updated = con.execute(
        "UPDATE proposition SET review_status = 'approved', is_objective = 1 WHERE proposition_id = ?"
        " AND (review_status = 'validated' OR (review_status = 'approved' AND is_objective = 0))",
        (proposition_id,),
    )
    if updated.rowcount:
        con.execute(
            'INSERT INTO review_log (entity_kind, entity_id, action, operator, created_at)'
            " VALUES ('proposition', ?, 'confirm', ?, ?)",
            (proposition_id, operator, now()),
        )


def log_step(
    con: sqlite3.Connection,
    *,
    doc_id: str | None,
    step: str,
    status: str,
    output: dict | None = None,
    input_digest: str | None = None,
    error: str | None = None,
    duration_ms: int | None = None,
) -> None:
    con.execute(
        'INSERT INTO build_log (doc_id, step, input_digest, output_json, status, error, duration_ms, created_at)'
        ' VALUES (?,?,?,?,?,?,?,?)',
        (doc_id, step, input_digest, json.dumps(output, ensure_ascii=False) if output else None,
         status, error, duration_ms, now()),
    )
    con.commit()


def doc_stats(con: sqlite3.Connection, doc_id: str) -> dict[str, int]:
    def count(sql: str) -> int:
        return int(con.execute(sql, (doc_id,)).fetchone()[0])

    return {
        'unit': count('SELECT COUNT(*) FROM knowledge_unit WHERE doc_id = ?'),
        'concept': count('SELECT COUNT(*) FROM concept WHERE doc_id = ?'),
        'concept_validated': count(
            "SELECT COUNT(*) FROM concept WHERE doc_id = ? AND review_status = 'validated'"
        ),
        'surface': count(
            'SELECT COUNT(*) FROM concept_surface s JOIN knowledge_unit u ON u.unit_id = s.unit_id'
            ' WHERE u.doc_id = ?'
        ),
        'surface_ok': count(
            "SELECT COUNT(*) FROM concept_surface s JOIN knowledge_unit u ON u.unit_id = s.unit_id"
            " WHERE u.doc_id = ? AND s.check_status = 'ok'"
        ),
        'proposition': count('SELECT COUNT(*) FROM proposition WHERE doc_id = ?'),
        'proposition_validated': count(
            "SELECT COUNT(*) FROM proposition WHERE doc_id = ? AND review_status = 'validated'"
        ),
        'evidence': count(
            'SELECT COUNT(*) FROM evidence e JOIN knowledge_unit u ON u.unit_id = e.unit_id'
            ' WHERE u.doc_id = ?'
        ),
        'evidence_ok': count(
            'SELECT COUNT(*) FROM evidence e JOIN knowledge_unit u ON u.unit_id = e.unit_id'
            " WHERE u.doc_id = ? AND e.check_status = 'ok'"
        ),
        'relation': count('SELECT COUNT(*) FROM relation WHERE doc_id = ?'),
        'relation_validated': count(
            "SELECT COUNT(*) FROM relation WHERE doc_id = ? AND review_status = 'validated'"
        ),
        'usable_proposition': count(
            'SELECT COUNT(*) FROM usable_proposition WHERE doc_id = ?'
        ),
        'usable_relation': count('SELECT COUNT(*) FROM usable_relation WHERE doc_id = ?'),
    }
