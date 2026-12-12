"""SQLite 连接、建表、版本标记。"""

from __future__ import annotations

import pathlib
import sqlite3

from .validate import quarantine_invalid_relations

SCHEMA_PATH = pathlib.Path(__file__).with_name('schema.sql')


def connect(db_path: str | pathlib.Path, *, check_same_thread: bool = True) -> sqlite3.Connection:
    """打开连接并强制外键约束。"""
    con = sqlite3.connect(str(db_path), check_same_thread=check_same_thread)
    con.row_factory = sqlite3.Row
    con.execute('PRAGMA foreign_keys = ON')
    return con


def init_db(con: sqlite3.Connection) -> None:
    """执行 schema.sql 建表建视图，并尝试建立 FTS5 trigram 索引。"""
    con.executescript(SCHEMA_PATH.read_text(encoding='utf-8'))
    quarantine_invalid_relations(con)

    # FTS5 trigram 需要较新的 SQLite；不可用时不阻塞主流程（关键词检索是后续环节）
    try:
        con.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS unit_fts "
            "USING fts5(content, tokenize='trigram')"
        )
        con.execute('CREATE TABLE IF NOT EXISTS unit_fts_map (rowid INTEGER PRIMARY KEY, unit_id TEXT NOT NULL)')
    except sqlite3.OperationalError as exc:  # pragma: no cover - 依赖环境
        con.execute('CREATE TABLE IF NOT EXISTS fts_unavailable (reason TEXT)')
        con.execute('INSERT INTO fts_unavailable (reason) VALUES (?)', (str(exc),))

    con.commit()


def sync_unit_fts(con: sqlite3.Connection, doc_id: str) -> int:
    """把某文档的全部单元同步进 FTS5（不可用时静默跳过）。"""
    try:
        con.execute(
            'DELETE FROM unit_fts WHERE rowid IN '
            '(SELECT rowid FROM unit_fts_map WHERE unit_id IN '
            '(SELECT unit_id FROM knowledge_unit WHERE doc_id = ?))',
            (doc_id,),
        )
        con.execute(
            'DELETE FROM unit_fts_map WHERE unit_id IN '
            '(SELECT unit_id FROM knowledge_unit WHERE doc_id = ?)',
            (doc_id,),
        )
        rows = con.execute(
            'SELECT unit_id, content FROM knowledge_unit WHERE doc_id = ? ORDER BY order_index',
            (doc_id,),
        ).fetchall()
        for row in rows:
            cur = con.execute('INSERT INTO unit_fts (content) VALUES (?)', (row['content'],))
            con.execute(
                'INSERT INTO unit_fts_map (rowid, unit_id) VALUES (?, ?)',
                (cur.lastrowid, row['unit_id']),
            )
        con.commit()
        return len(rows)
    except sqlite3.OperationalError:
        con.rollback()
        return 0


def short_id(prefix: str, *parts: object) -> str:
    """基于内容派生稳定 ID：同一份材料重跑不会产生新 ID，便于幂等与版本比对。"""
    import hashlib

    digest = hashlib.sha1('|'.join(str(p) for p in parts).encode('utf-8')).hexdigest()
    return f'{prefix}_{digest[:10]}'


def now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).astimezone().strftime('%Y-%m-%d %H:%M:%S')
