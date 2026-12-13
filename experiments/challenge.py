"""Extra challenge cases, separate from the initial 40. Reuses the same scoring path."""
import json
from concurrent.futures import ThreadPoolExecutor

from .run import RUN_DIR, PracticeAI, cases, measure

# Labels refer to the specific question above each passage, not to every claim in the subject.
EXTRA = [
    (1, '前者控制更新吸收的新信息，后者决定未来奖励的权重。也就是说未来奖励的权重实际与折扣因子无关。', 'incorrect'),
    (2, '探索为了获取信息会选陌生动作。利用就是挑当前预测收益第二高的那个动作。', 'incorrect'),
    (3, '前者取下个状态的最大动作价值；后者也一样，除非没选到最大值，那就用实际选的动作价值。', 'correct'),
    (4, '走过的实际代价和预计还要走的代价，按题目顺序。', 'correct'),
    (5, '允许低估，但只能低估，刚好等于最小剩余代价也不行。', 'incorrect'),
    (6, '第一种有标签，第二种没标签。', 'partially_correct'),
    (7, '前者估计参数，后者选超参数。我不确定。', 'correct'),
    (8, '训练误差低，新数据上也一定很低。', 'incorrect'),
    (9, 'TP/(TP+FP)，TP/(TP+FN)，按题目顺序。', 'correct'),
    (10, '先更新均值再分配样本，反正循环起来先后顺序无所谓。', 'incorrect'),
]


def main():
    ai = PracticeAI.from_env()
    base = list(cases())[::4]

    def test(item):
        number, answer, label = item
        case = dict(base[number - 1], answer=answer, expected=label, id=f'{number:02}.5')
        return {**case, **measure(ai, case, True), **measure(ai, case, False)}

    with ThreadPoolExecutor(max_workers=4) as pool:
        rows = list(pool.map(test, EXTRA))
    RUN_DIR.mkdir(parents=True, exist_ok=True)
    output = RUN_DIR / 'challenge.json'
    output.write_text(json.dumps(dict(model=ai.provider.model, rows=rows), indent=2, ensure_ascii=False), encoding='utf8')
    for row in rows:
        print(row['id'], row['expected'], *(row[k]['verdict'] for k in 'ABC'))


if __name__ == '__main__':
    main()
