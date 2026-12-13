"""链路编排：S0 转换清洗 → S1 摄入 → S2/S3/S4 抽取 → S6 校验 → 版本快照 → 报告。"""

from __future__ import annotations

import json
import pathlib
import sqlite3
import time
from typing import Protocol

from . import candidates, clean, converters, course_samples, db, extract, repo, splitter, validate
from .document import Document
from .normalize import sha256_text


class GraphExtractor(Protocol):
    graph_extraction_key: str

    def extract_graph(self, units: list[splitter.SplitUnit], baseline: extract.ExtractionResult) -> extract.ExtractionResult:
        ...


def _load_document(path: pathlib.Path, title: str | None) -> Document:
    """`.json` 视为已转换好的 IR，其余按扩展名走对应 converter。"""
    if path.suffix.lower() == '.json':
        return Document.load(path)
    return converters.convert(path, title=title)


def ingest_and_build(
    con: sqlite3.Connection,
    source_path: str | pathlib.Path,
    *,
    origin: str = '',
    origin_path: str | None = None,
    title: str | None = None,
    relations_path: str | None = None,
    provider: clean.CleanProvider | None = None,
    graph_extractor: GraphExtractor | None = None,
    course_mode: course_samples.CourseMode | None = None,
) -> dict[str, object]:
    path = pathlib.Path(source_path)
    started = time.perf_counter()

    # ---- S0 转换 + 清洗
    annotations = []
    if course_mode:
        document, annotations = course_samples.load(path, course_mode)
        title = document.title
    else:
        document = _load_document(path, title)
    document, clean_report = clean.clean_document(document, provider)
    known_doc_id = repo.find_doc_id(con, document.sha256)
    units = splitter.split_blocks(known_doc_id or db.short_id('doc', document.sha256), document.blocks)
    extraction_mode = 'ai' if graph_extractor else 'rules'
    extraction_reused = False
    input_digest = None
    if annotations:
        extraction_mode = 'annotated'
    elif graph_extractor:
        input_digest = sha256_text(json.dumps([
            graph_extractor.graph_extraction_key, [(u.unit_id, u.heading_path, u.content) for u in units],
        ], ensure_ascii=False))
        extraction_reused = con.execute(
            "SELECT 1 FROM build_log WHERE doc_id = ? AND step = 'S2-S4' AND input_digest = ? AND status = 'ok'",
            (known_doc_id, input_digest),
        ).fetchone() is not None
    extraction = None
    if annotations:
        extraction = course_samples.extract_notes(annotations, units)
    elif not extraction_reused:
        extraction = extract.extract([unit.content for unit in units])
        if graph_extractor:
            extraction = graph_extractor.extract_graph(units, extraction)

    repo.log_step(
        con, doc_id=None, step='S0-clean',
        status='warn' if clean_report.get('degraded') else 'ok',
        output={'format': document.source_format, 'blocks': len(document.blocks),
                'dropped': len(document.dropped), 'clean_version': document.clean_version,
                'provider': clean_report.get('provider'), 'repair': clean_report.get('repair'),
                'instructions': clean_report.get('instructions')},
        error=clean_report.get('degraded'),
    )

    # ---- S1 摄入
    doc_id, created = repo.get_or_create_doc(
        con,
        title=title or document.title or path.stem,
        fmt=document.source_format,
        origin=origin,
        origin_path=str(path) if origin_path is None else origin_path,
        sha256=document.sha256,
        byte_size=path.stat().st_size,
        parser_version=converters.PARSER_VERSION,
        norm_version=document.norm_version,
        clean_version=document.clean_version,
    )
    units_added = repo.insert_units(con, doc_id, units)
    repo.log_step(con, doc_id=doc_id, step='S1', status='ok',
                  output={'units': len(units), 'units_added': units_added,
                          'blocks': len(document.blocks)})

    # ---- S2/S3/S4 抽取（全部 candidate）
    inserted = dict.fromkeys(('concept', 'surface', 'proposition', 'evidence', 'relation'), 0)
    if extraction is not None:
        inserted = repo.insert_candidates(con, doc_id, units, extraction)
        repo.log_step(
            con, doc_id=doc_id, step='S2-S4', status='ok', output={**inserted, 'mode': extraction_mode},
            input_digest=input_digest,
        )

    # ---- S4 候选关系（模型或人工标注，走同一条校验通道）
    relation_import: dict[str, object] = {'imported': 0, 'skipped': []}
    if relations_path:
        payload = candidates.load_json(relations_path)
        relation_import = candidates.import_relations(
            con, doc_id, units, payload.get('relations', [])
        )
        repo.log_step(
            con, doc_id=doc_id, step='S4-import',
            status='warn' if relation_import['skipped'] else 'ok',
            output={'imported': relation_import['imported'],
                    'skipped': relation_import['skipped']},
        )

    # ---- S6 校验
    check_counts = validate.revalidate_evidence(con, doc_id)
    promoted = validate.promote_validated(con, doc_id)
    repo.log_step(
        con, doc_id=doc_id, step='S6',
        status='warn' if (check_counts.get('span_mismatch') or check_counts.get('out_of_range')) else 'ok',
        output={'check': check_counts, 'promoted': {
            'concept': promoted['concept_validated'],
            'proposition': promoted['proposition_validated'],
            'relation': promoted['relation_validated'],
        }, 'part_of_cycles': promoted['part_of_cycles']},
    )

    # ---- 版本快照
    version, version_created = repo.create_graph_version(con, doc_id)

    stats = repo.doc_stats(con, doc_id)
    duration_ms = int((time.perf_counter() - started) * 1000)

    return {
        'doc_id': doc_id,
        'title': title or document.title or path.name,
        'format': document.source_format,
        'blocks': len(document.blocks),
        'dropped_blocks': len(document.dropped),
        'clean_version': document.clean_version,
        'clean_report': clean_report,
        'doc_reused': not created,
        'graph_version': version,
        'version_created': version_created,
        'units': len(units),
        'units_added': units_added,
        'extracted': inserted,
        'extraction_mode': extraction_mode,
        'extraction_reused': extraction_reused,
        'relation_import': relation_import,
        'checks': check_counts,
        'promoted': promoted,
        'stats': stats,
        'duration_ms': duration_ms,
    }


def format_report(report: dict[str, object]) -> str:
    stats = report['stats']
    promoted = report['promoted']
    clean_report = report.get('clean_report') or {}
    instruction = clean_report.get('instructions') or {}
    lines = [
        f'材料   {report["title"]}（{report.get("format", "?")}）',
        f'清洗   {report.get("clean_version", "?")} · {clean_report.get("provider", "none")}'
        + (f' · 丢 {instruction.get("dropped", 0)} 块 · 并 {instruction.get("merged", 0)} 块'
           if instruction else ' · 未接模型'),
        f'文档   {report["doc_id"]}'
        + ('（已存在，复用）' if report['doc_reused'] else '（新建）'),
        f'版本   {report["graph_version"]}'
        + ('（新建）' if report['version_created'] else '（内容未变，复用）'),
        f'抽取   {"AI + 规则" if report.get("extraction_mode") == "ai" else "规则"}'
        + ('（复用已有抽取结果）' if report.get('extraction_reused') else ''),
        '',
        f'块     {report.get("blocks", 0)} 个进链路，{report.get("dropped_blocks", 0)} 块被清洗掉',
        f'单元   {stats["unit"]} 个（本次新增 {report["units_added"]}）',
        f'概念   {stats["concept"]} 个，其中程序校验通过 {stats["concept_validated"]}',
        f'      原文写法 {stats["surface"]} 处，位置校验通过 {stats["surface_ok"]}',
        f'命题   {stats["proposition"]} 条，其中程序校验通过 {stats["proposition_validated"]}',
        f'      证据 {stats["evidence"]} 条，位置校验通过 {stats["evidence_ok"]}',
        f'关系   {stats["relation"]} 条，其中程序校验通过 {stats["relation_validated"]}'
        + (f'（其中 {report["relation_import"]["imported"]} 条来自候选文件）'
           if report.get('relation_import', {}).get('imported') else ''),
        '',
        f'PART_OF 环检测：{"发现 " + str(len(promoted["part_of_cycles"])) + " 个环" if promoted["part_of_cycles"] else "通过"}',
        f'被拦下的关系 {len(promoted["relation_blocked"])} 条',
    ]
    if clean_report.get('degraded'):
        lines.append(f'清洗降级：{clean_report["degraded"]}')
    for ignored in (instruction.get('ignored') or [])[:3]:
        lines.append(f'  模型指令被忽略：{ignored.get("reason")}')
    for rel_id, reason in promoted['relation_blocked'][:5]:
        lines.append(f'  - {rel_id}: {reason}')
    skipped = report.get('relation_import', {}).get('skipped') or []
    if skipped:
        lines.append(f'候选关系被拒收 {len(skipped)} 条')
        for item in skipped[:5]:
            lines.append(f'  - {item["src"]} → {item["dst"]}: {item["reason"]}')
    if promoted['proposition_blocked']:
        lines.append(f'证据定位失败、留在候选的命题 {len(promoted["proposition_blocked"])} 条')

    lines += [
        '',
        f'可用集合（需人工确认后才可用）：命题 {stats["usable_proposition"]} 条 · 关系 {stats["usable_relation"]} 条',
        f'耗时   {report["duration_ms"]} ms',
    ]
    return '\n'.join(lines)
