"""命令行入口。

    python -m server.cli convert note.docx -o note.ir.json      # 转 IR（可选 --instructions 洗一遍）
    python -m server.cli build note.ir.json --relations rel.json # IR 直接建图
    python -m server.cli build data/samples/os_ch3_ch4.md        # 也支持直接给源文件
    python -m server.cli report / graph / confirm
"""

from __future__ import annotations

import argparse
import pathlib

import json
from contextlib import closing

from . import clean, converters, db, repo
from .learning_ai import PracticeAI
from .pipeline import format_report, ingest_and_build

DEFAULT_DB = pathlib.Path(__file__).resolve().parent.parent / 'echonote.db'


def _provider(args: argparse.Namespace):
    """清洗用的 provider：不给就全部保留（链路照跑），给 fixture 就用固定指令，给 --llm 才真调模型。"""
    instructions = getattr(args, 'instructions', None)
    if instructions:
        return clean.FixtureProvider(instructions)
    if getattr(args, 'use_llm', False):
        return clean.OpenAICompatibleProvider.from_env()
    return None


def cmd_convert(args: argparse.Namespace) -> int:
    """任意格式 → Document IR JSON；加 --instructions 就顺手走一遍清洗。"""
    try:
        document = converters.convert(args.path, title=args.title)
    except converters.ConvertError as exc:
        print(f'转换失败：{exc}')
        return 1

    provider = _provider(args)
    if provider is not None:
        document, report = clean.clean_document(document, provider)
        print(f'清洗：{json.dumps(report, ensure_ascii=False)}')

    target = pathlib.Path(args.output or (pathlib.Path(args.path).stem + '.ir.json'))
    document.save(target)
    print(f'{document.source_format} → {target}  '
          f'（block {len(document.blocks)} 个，丢弃 {len(document.dropped)} 个）')
    return 0


def _connect(db_path: str) -> 'db.sqlite3.Connection':
    path = pathlib.Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    con = db.connect(path)
    db.init_db(con)
    return con


def cmd_build(args: argparse.Namespace) -> int:
    try:
        extractor = PracticeAI.from_env() if args.ai_graph else None
        if args.ai_graph and extractor is None:
            raise clean.CleanError('请配置 ECHONOTE_LLM_BASE_URL / ECHONOTE_LLM_API_KEY / ECHONOTE_LLM_MODEL')
        with closing(_connect(args.db)) as con:
            report = ingest_and_build(
                con, args.path, origin=args.origin or '', relations_path=args.relations,
                provider=_provider(args), graph_extractor=extractor,
            )
    except (clean.CleanError, converters.ConvertError) as exc:
        print(f'建图失败：{exc}')
        return 1
    print(format_report(report))
    return 0


def cmd_report(args: argparse.Namespace) -> int:
    con = _connect(args.db)
    doc = con.execute('SELECT doc_id, title FROM source_doc ORDER BY created_at DESC LIMIT 1').fetchone()
    if doc is None:
        print('库里还没有材料，先跑 build')
        return 1
    stats = repo.doc_stats(con, doc['doc_id'])
    print(f'{doc["title"]}  {doc["doc_id"]}')
    for key, value in stats.items():
        print(f'  {key:22s} {value}')
    return 0


def cmd_graph(args: argparse.Namespace) -> int:
    """把建好的图导出成 Mermaid，方便直接贴进文档或编辑器看形状。"""
    con = _connect(args.db)
    doc = con.execute('SELECT doc_id FROM source_doc ORDER BY created_at DESC LIMIT 1').fetchone()
    if doc is None:
        print('库里还没有材料，先跑 build')
        return 1

    rows = con.execute(
        'SELECT r.rel_type, r.review_status, r.evidence_type,'
        ' cs.canonical_name AS s, cd.canonical_name AS d'
        ' FROM relation r'
        ' JOIN concept cs ON cs.concept_id = r.src_id'
        ' JOIN concept cd ON cd.concept_id = r.dst_id'
        " WHERE r.doc_id = ? AND r.review_status <> 'rejected' ORDER BY r.rel_type, cs.canonical_name",
        (doc['doc_id'],),
    ).fetchall()
    if not rows:
        print('还没有关系边')
        return 0

    arrow = {'PART_OF': '-->|属于|', 'CAUSES': '-->|导致|', 'CONTRASTS_WITH': '<-->|对比|'}
    print('```mermaid')
    print('graph LR')
    for row in rows:
        mark = '' if row['evidence_type'] == 'explicit' else ' ⚠推断'
        style = '' if row['review_status'] == 'approved' else ' ·候选'
        print(f'  {row["s"]} {arrow[row["rel_type"]]} {row["d"]}{mark}{style}')
    print('```')
    return 0


def cmd_confirm(args: argparse.Namespace) -> int:
    """演示人工确认：approved 之后命题才会出现在 usable 视图里。"""
    con = _connect(args.db)
    row = con.execute(
        "SELECT proposition_id, statement FROM proposition WHERE review_status = 'validated' LIMIT 1"
    ).fetchone()
    if row is None:
        print('没有待确认的命题（先 build）')
        return 1
    repo.confirm_objective(con, row['proposition_id'], args.operator)
    con.commit()
    print(f'已确认：{row["statement"]}')
    print(f'usable 命题数：{con.execute("SELECT COUNT(*) FROM usable_proposition").fetchone()[0]}')
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog='echonote', description='知返 EchoNote 图谱后端')
    parser.add_argument('--db', default=str(DEFAULT_DB), help='SQLite 路径')
    sub = parser.add_subparsers(dest='command', required=True)

    p_convert = sub.add_parser('convert', help='任意格式转 Document IR JSON')
    p_convert.add_argument('path', help='md / txt / docx / pptx / pdf')
    p_convert.add_argument('-o', '--output', default=None, help='输出 JSON 路径')
    p_convert.add_argument('--title', default=None)
    p_convert.add_argument('--instructions', default=None, help='清洗指令 JSON（模拟模型输出）')
    p_convert.add_argument('--llm', dest='use_llm', action='store_true',
                           help='调用真实模型清洗（需 ECHONOTE_LLM_* 环境变量）')
    p_convert.set_defaults(func=cmd_convert)

    p_build = sub.add_parser('build', help='导入材料并建图')
    p_build.add_argument('path', help='源文件（md/txt/docx/pptx/pdf）或已转换的 IR JSON')
    p_build.add_argument('--origin', default='', help='材料来源说明')
    p_build.add_argument('--relations', default=None,
                         help='候选关系 JSON（模型输出或人工标注），引文由程序定位')
    p_build.add_argument('--instructions', default=None, help='清洗指令 JSON（模拟模型输出）')
    p_build.add_argument('--llm', dest='use_llm', action='store_true',
                        help='调用真实模型清洗（需 ECHONOTE_LLM_* 环境变量）')
    p_build.add_argument('--ai-graph', action='store_true', help='用模型补充图谱候选（需 ECHONOTE_LLM_* 环境变量）')
    p_build.set_defaults(func=cmd_build)

    p_report = sub.add_parser('report', help='查看最近一份材料的统计')
    p_report.set_defaults(func=cmd_report)

    p_graph = sub.add_parser('graph', help='导出 Mermaid 图')
    p_graph.set_defaults(func=cmd_graph)

    p_confirm = sub.add_parser('confirm', help='把一条命题人工确认（演示）')
    p_confirm.add_argument('--operator', default='demo')
    p_confirm.set_defaults(func=cmd_confirm)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == '__main__':
    raise SystemExit(main())
