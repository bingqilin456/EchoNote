"""本地 Web 入口：python -m uvicorn server.web:app --host 127.0.0.1"""

import os
import shutil
import sqlite3
from collections.abc import Iterator
from contextlib import asynccontextmanager, closing
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from typing import Annotated

from fastapi import Depends, FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from . import clean, converters, db, pipeline, practice
from .learning_ai import PracticeAI

ROOT = Path(__file__).resolve().parent.parent
SAMPLE = ROOT / 'data' / 'samples' / 'os_ch3_ch4.md'


class ObjectiveRequest(BaseModel):
    docId: str
    objectiveIds: list[str] = Field(min_length=1)


class PracticeRequest(BaseModel):
    sessionId: str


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

    def build(con: sqlite3.Connection, path: Path, **kwargs) -> dict:
        with import_lock:
            try:
                report = pipeline.ingest_and_build(con, path, graph_extractor=ai, **kwargs)
            except converters.ConvertError as exc:
                raise HTTPException(422, str(exc)) from exc
            except clean.CleanError as exc:
                raise HTTPException(503, 'AI 图谱抽取暂时不可用，请重新导入。') from exc
        return {
            'docId': report['doc_id'], 'docName': report['title'],
            'graphVersion': report['graph_version'], 'unitCount': report['units'],
            'extractionMode': report['extraction_mode'],
        }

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

    @app.get('/documents/{doc_id}/candidates')
    def candidates(doc_id: str, con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.list_candidates(con, doc_id)

    @app.post('/objectives/lock')
    def lock(payload: ObjectiveRequest, con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.lock_objectives(con, payload.docId, payload.objectiveIds)

    @app.post('/practice/generate')
    def generate(payload: PracticeRequest, con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.generate(con, payload.sessionId, ai)

    @app.post('/questions/{question_id}/answer')
    def answer(question_id: str, payload: AnswerRequest, con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.submit(con, question_id, payload.text, payload.skipped, payload.usedHint, ai)

    @app.get('/sessions/{session_id}/review')
    def review(session_id: str, con: Annotated[sqlite3.Connection, Depends(connection)]):
        return practice.review(con, session_id)

    return app


app = create_app(os.environ.get('ECHONOTE_DB', ROOT / '.tmp' / 'echonote-web.db'), ai=PracticeAI.from_env())
