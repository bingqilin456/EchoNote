"""本地 Web 入口：python -m uvicorn server.web:app --host 127.0.0.1"""

import json
import os
import shutil
import sqlite3
from collections.abc import Iterator
from contextlib import asynccontextmanager, closing
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from . import clean, converters, course_samples, db, graph, pipeline, practice, validate
from .learning_ai import PracticeAI

ROOT = Path(__file__).resolve().parent.parent
SAMPLE = ROOT / 'data' / 'samples' / 'os_ch3_ch4.md'


class ObjectiveRequest(BaseModel):
    docId: str
    objectiveIds: list[str] = Field(min_length=1)


class RelationReview(BaseModel):
    graphVersion: str
    status: Literal['approved', 'rejected', 'validated']


class ObjectiveEdit(BaseModel):
    graphVersion: str
    evidenceId: str
    statement: str = Field(min_length=1, max_length=4000)
    quote: str = Field(min_length=1, max_length=8000)
    kind: Literal['boundary', 'cause', 'contrast']


class PracticeRequest(BaseModel):
    sessionId: str
    localOnly: bool = False


class AnswerRequest(BaseModel):
    text: str = Field(default='', max_length=10_000)
    skipped: bool = False
    usedHint: bool = False


def create_app(db_path: str | Path, *, ai: PracticeAI | None = None) -> FastAPI:
    database = Path(db_path)
    import_lock = Lock()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        database.parent.mkdir(parents=True, exist_ok=True)
        with closing(db.connect(database)) as con:
            db.init_db(con)
        yield

    app = FastAPI(title='EchoNote', lifespan=lifespan)

    def connection() -> Iterator[sqlite3.Connection]:
        with closing(db.connect(database, check_same_thread=False)) as con:
            yield con

    @app.exception_handler(practice.PracticeError)
    async def practice_error(_request, exc: practice.PracticeError):
        return JSONResponse({'detail': str(exc)}, status_code=exc.status)

    @app.get('/', include_in_schema=False)
    def index():
        return FileResponse(ROOT / 'web.html')

    @app.get('/styles.css', include_in_schema=False)
    def styles():
        return FileResponse(ROOT / 'prototype/css/styles.css', media_type='text/css')

    @app.get('/workspace.css', include_in_schema=False)
    def workspace_styles():
        return FileResponse(ROOT / 'workspace.css', media_type='text/css')

    @app.get('/workspace.js', include_in_schema=False)
    def workspace_script():
        return FileResponse(ROOT / 'workspace.js', media_type='text/javascript')

    @app.get('/runtime')
    def runtime(details: bool = False):
        if details and ai:
            return {'aiEnabled': True, 'model': ai.provider.model}
        return {'aiEnabled': ai is not None}

    @app.get('/graph.js', include_in_schema=False)
    def graph_script():
        return FileResponse(ROOT / 'graph.js', media_type='text/javascript')

    @app.get('/graph.css', include_in_schema=False)
    def graph_styles():
        return FileResponse(ROOT / 'graph.css', media_type='text/css')

    def build(con: sqlite3.Connection, path: Path, **kwargs) -> dict:
        with import_lock:
            try:
                report = pipeline.ingest_and_build(con, path, graph_extractor=ai, **kwargs)
            except converters.ConvertError as exc:
                raise HTTPException(422, str(exc)) from exc
            except clean.CleanError as exc:
                raise HTTPException(503, 'AI 图谱抽取暂时不可用，请重新导入。') from exc
        result = {
            'docId': report['doc_id'], 'docName': report['title'],
            'graphVersion': report['graph_version'], 'unitCount': report['units'],
            'extractionMode': report['extraction_mode'],
        }
        if kwargs.get('course_mode') == 'ai':
            result['extractionReused'] = report['extraction_reused']
        return result

    @app.post('/documents/import')
    def import_document(con: Annotated[sqlite3.Connection, Depends(connection)], file: Annotated[UploadFile, File()]):
        name = Path((file.filename or '').replace('\\', '/')).name
        suffix = Path(name).suffix.lower()
        if suffix not in converters.FORMAT_BY_SUFFIX:
            raise HTTPException(415, '请选择 Markdown、TXT、DOCX、PPTX 或文本型 PDF。')
        if file.size is None or file.size > converters.MAX_FILE_BYTES:
            raise HTTPException(413, '单文件上限为 50 MB。')
        with TemporaryDirectory(prefix='echonote-upload-') as directory:
            source = Path(directory) / f'upload{suffix}'
            with source.open('wb') as output:
                shutil.copyfileobj(file.file, output)
            return build(con, source, title=Path(name).stem, origin='本地上传', origin_path='')

    @app.post('/documents/import-sample')
    def import_sample(con: Annotated[sqlite3.Connection, Depends(connection)]):
        return build(
            con, SAMPLE, title='操作系统 第 3-4 章：进程同步与死锁', origin='内置课程样例',
            relations_path=str(SAMPLE.with_suffix('.relations.json')),
        )

    @app.post('/documents/import-course/{course}')
    def import_course(
        course: Literal['java', 'probability'],
        con: Annotated[sqlite3.Connection, Depends(connection)],
        mode: course_samples.CourseMode = 'annotated',
    ):
        if mode == 'ai' and not ai:
            raise HTTPException(409, '当前为本地规则模式，请打开预标注图谱。')
        return build(con, SAMPLE.with_name(course + '.json'), course_mode=mode,
                     origin='知识点与考点 · 课程节选', origin_path='')

    @app.get('/documents')
    def documents(con: Annotated[sqlite3.Connection, Depends(connection)], details: bool = False):
        if not details:
            return [dict(row) for row in con.execute(
                """SELECT d.doc_id AS docId, d.title AS docName, d.created_at AS createdAt
                   FROM source_doc d WHERE EXISTS (SELECT 1 FROM graph_version v WHERE v.doc_id=d.doc_id)
                   ORDER BY d.created_at DESC, d.rowid DESC"""
            )]
        return [dict(row) for row in con.execute(
            """SELECT d.doc_id AS docId, d.title AS docName, d.created_at AS createdAt,
                      d.format, d.sha256, d.doc_version AS docVersion,
                      (SELECT COUNT(*) FROM knowledge_unit u WHERE u.doc_id=d.doc_id
                       AND u.doc_version=d.doc_version AND u.is_split_parent=0) AS unitCount
               FROM source_doc d WHERE EXISTS (SELECT 1 FROM graph_version v WHERE v.doc_id=d.doc_id)
               ORDER BY d.created_at DESC, d.rowid DESC"""
        )]

    @app.get('/documents/{doc_id}/units')
    def units(doc_id: str, con: Annotated[sqlite3.Connection, Depends(connection)]):
        """按需打开原笔记。拆分过的长段仅返回子单元，保留引文对应的坐标系。"""
        con.execute('BEGIN')
        version = practice.graph_version(con, doc_id)
        rows = con.execute(
            """SELECT u.unit_id AS unitId, u.content, u.doc_version AS docVersion,
                      u.source_locator AS sourceLocator, u.quality
               FROM knowledge_unit u JOIN source_doc d USING(doc_id)
               WHERE u.doc_id=? AND u.doc_version=d.doc_version AND u.is_split_parent=0
               ORDER BY u.order_index""", (doc_id,)
        )
        return {'graphVersion': version, 'units': [
            {**dict(row), 'sourceLocator': json.loads(row['sourceLocator'])} for row in rows
        ]}

    @app.get('/documents/{doc_id}/candidates')
    def candidates(doc_id: str, con: Annotated[sqlite3.Connection, Depends(connection)]):
        con.execute('BEGIN')
        return practice.list_candidates(con, doc_id)

    @app.post('/documents/{doc_id}/candidates/{objective_id}/edit')
    def edit(doc_id: str, objective_id: str, payload: ObjectiveEdit,
             con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.edit_objective(
            con, doc_id, objective_id, version=payload.graphVersion, evidence_id=payload.evidenceId,
            statement=payload.statement, quote=payload.quote, kind=payload.kind, ai=ai,
        )

    @app.get('/documents/{doc_id}/graph')
    def document_graph(doc_id: str, con: Annotated[sqlite3.Connection, Depends(connection)]):
        con.execute('BEGIN')
        index = graph.Graph(con, doc_id, practice.list_candidates(con, doc_id))
        return {'graphVersion': practice.graph_version(con, doc_id), 'nodes': list(index.nodes.values()),
                'edges': list(index.edges.values())}

    @app.get('/documents/{doc_id}/graph/search')
    def search_graph(doc_id: str, con: Annotated[sqlite3.Connection, Depends(connection)],
                     q: str = '', nodeId: str = '', relationType: Literal['', 'CAUSES', 'PART_OF', 'CONTRASTS_WITH'] = '',
                     direction: Literal['both', 'in', 'out'] = 'both'):
        con.execute('BEGIN')
        version = practice.graph_version(con, doc_id)
        index = graph.Graph(con, doc_id, [], source_node=nodeId)
        if nodeId and nodeId not in index.nodes:
            raise HTTPException(404, '当前材料中没有这个概念。')
        return {'graphVersion': version, **index.search(q, nodeId, relationType, direction)}

    @app.post('/documents/{doc_id}/relations/{relation_id}/review')
    def review_relation(doc_id: str, relation_id: str, payload: RelationReview,
                        con: Annotated[sqlite3.Connection, Depends(connection)]):
        with con:
            con.execute('BEGIN IMMEDIATE')
            version = practice.graph_version(con, doc_id)
            if version != payload.graphVersion:
                raise HTTPException(409, '图谱已更新，请刷新图谱再操作。')
            edge = graph.Graph(con, doc_id, []).edges.get(relation_id)
            if not edge:
                raise HTTPException(404, '关系不存在或原文校验未通过。')
            if payload.status != edge['review_status']:
                version = graph.record_review(con, doc_id, edge, payload.status)
                if payload.status != 'rejected' and edge['type'] == 'PART_OF' and any(
                    edge['source'] in cycle for cycle in validate.find_part_of_cycles(con, doc_id)
                ):
                    raise HTTPException(409, '这条归属关系会形成循环，已取消操作。')
        return {'graphVersion': version, 'status': payload.status}

    @app.post('/objectives/lock')
    def lock(payload: ObjectiveRequest, con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.lock_objectives(con, payload.docId, payload.objectiveIds)

    @app.post('/practice/generate')
    def generate(payload: PracticeRequest, con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.generate(con, payload.sessionId, ai, local_only=payload.localOnly)

    @app.post('/questions/{question_id}/answer')
    def answer(question_id: str, payload: AnswerRequest, con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.submit(con, question_id, payload.text, payload.skipped, payload.usedHint, ai)

    @app.get('/sessions')
    def history(con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.history(con)

    @app.get('/sessions/{session_id}')
    def resume(session_id: str, con: Annotated[sqlite3.Connection, Depends(connection)]):
        con.execute('BEGIN')
        return practice.resume(con, session_id)

    @app.post('/sessions/{session_id}/retry')
    def retry(session_id: str, con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.retry(con, session_id)

    @app.get('/sessions/{session_id}/review')
    def review(session_id: str, con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.review(con, session_id)

    return app


app = create_app(os.environ.get('ECHONOTE_DB', ROOT / '.tmp' / 'echonote-web.db'), ai=PracticeAI.from_env())
