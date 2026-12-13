"""Compare an identical objective with and without a reviewed edge. No writes to the user's DB."""
import json
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic

from fastapi.testclient import TestClient

from server.learning_ai import PracticeAI
from server import db
from server.web import create_app
from .run import RUN_DIR


def compare(client, database, doc, source, target, phrase):
    base = '/documents/' + doc
    graph = client.get(base + '/graph').json()
    nodes = {node['id']: node['name'] for node in graph['nodes']}
    edge = next(e for e in graph['edges'] if e['type'] == 'CONTRASTS_WITH'
                and {nodes[e['source']], nodes[e['target']]} == {source, target})
    candidates = client.get(base + '/candidates').json()
    obj = next(c for c in candidates if phrase in c['label'])

    def run():
        paths = client.get(base + '/graph/search', params={'q': source}).json()['paths']
        session = client.post('/objectives/lock', json={'docId': doc, 'objectiveIds': [obj['id']]}).json()
        start = monotonic()
        response = client.post('/practice/generate', json={'sessionId': session['sessionId']})
        response.raise_for_status()
        question, = response.json()['questions']
        with closing(db.connect(database)) as con:
            prompt = con.execute('SELECT prompt_json FROM practice_question WHERE question_id=?',
                                 (question['questionId'],)).fetchone()[0]
        context = json.loads(prompt)['objective'].get('relations', [])
        reachable = {source, *(nodes[p['to']] for p in paths)}
        ids = {key for node in graph['nodes'] if node['name'] in reachable for key in node['objectiveIds']}
        return dict(paths=[nodes[p['to']] for p in paths], stem=question['stem'], context=context,
                    reachableObjectives=len(ids), seconds=round(monotonic()-start, 2))

    before = run()
    url = base + '/relations/' + edge['id'] + '/review'
    approved = client.post(url, json={'graphVersion': graph['graphVersion'], 'status': 'approved'})
    approved.raise_for_status()
    after = run()
    assert target not in before['paths'] and target in after['paths']
    assert not before['context'] and edge['id'] in [item['id'] for item in after['context']]
    client.post(url, json={'graphVersion': approved.json()['graphVersion'], 'status': 'validated'}).raise_for_status()
    return dict(source=source, target=target, objective=obj['label'], before=before, after=after)


def main():
    ai = PracticeAI.from_env()
    if not ai:
        raise SystemExit('请启用模型')
    with TemporaryDirectory() as folder:
        database = Path(folder) / 'graph.db'
        # Freeze the same bundled, manually annotated graph for both arms.
        with TestClient(create_app(database)) as client:
            doc = client.post('/documents/import-sample').json()['docId']
        with TestClient(create_app(database, ai=ai)) as client:
            rows = [compare(client, database, doc, *item) for item in [
                ('进程', '线程', '因此线程切换'),
                ('死锁', '饥饿', '成因不同'),
                ('死锁预防', '死锁避免', '允许系统保留更多并发度'),
            ]]
    result = json.dumps(dict(model=ai.provider.model, rows=rows), ensure_ascii=False, indent=2)
    RUN_DIR.mkdir(parents=True, exist_ok=True)
    (RUN_DIR / 'graph_compare.json').write_text(result, encoding='utf8')
    print(result)


if __name__ == '__main__':
    main()
