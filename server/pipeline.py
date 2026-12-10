"""链路编排：S0 转换清洗 → S1 摄入 → S2/S3/S4 抽取 → S6 校验 → 版本快照 → 报告。"""

from __future__ import annotations

import pathlib
import sqlite3
import time

from . import candidates, clean, converters, extract, repo, splitter, validate
from .document import Document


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
    title: str | None = None,
    relations_path: str | None = None,
    provider: clean.CleanProvider | None = None,
) -> dict[str, object]:
    path = pathlib.Path(source_path)
    started = time.perf_counter()

    # ---- S0 转换 + 清洗
    document = _load_document(path, title)
    document, clean_report = clean.clean_document(document, provider)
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
        origin_path=str(path),
        sha256=document.sha256,
        byte_size=path.stat().st_size,
        parser_version=converters.PARSER_VERSION,
        norm_version=document.norm_version,
        clean_version=document.clean_version,
    )
    units = splitter.split_blocks(doc_id, document.blocks)
    units_added = repo.insert_units(con, doc_id, units)
    repo.log_step(con, doc_id=doc_id, step='S1', status='ok',
                  output={'units': len(units), 'units_added': units_added,
                          'blocks': len(document.blocks)})

    # ---- S2/S3/S4 抽取（全部 candidate）
    unit_texts = [unit.content for unit in units]
    extraction = extract.extract(unit_texts)
    inserted = repo.insert_candidates(con, doc_id, units, extraction)
    repo.log_step(con, doc_id=doc_id, step='S2-S4', status='ok', output=inserted)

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
