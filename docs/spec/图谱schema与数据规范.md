# 知返 EchoNote · 图谱 schema 与数据清洗规范

> 适用范围：`server/` 图谱后端。配套文件：`server/schema.sql`（结构唯一真相）、`server/mapping.py`（字段映射实现）。
> 版本：v1.1 ｜ 2026-12-10
>
> 一句话：**结构能写进库里，就不要写在代码里；AI 只能产生候选，不能改可用集合。**

---

## 一、schema 规范

### 1.1 命名与类型约定

| 项 | 约定 | 现状 |
|---|---|---|
| 表名 | 单数 + snake_case | `source_doc`、`knowledge_unit` |
| 主键 | `<实体>_id`，TEXT | `proposition_id`、`relation_id` |
| 外键 | 与被引用主键同名，单位置 `REFERENCES` | `unit_id`、`doc_id` |
| 时间 | `created_at` TEXT，`YYYY-MM-DD HH:MM:SS`，本地时区 | 统一由 `db.now()` 生成 |
| 布尔 | INTEGER `0/1` + CHECK | `is_split_parent`、`is_objective` |
| JSON | 后缀 `_json` | `stats_json`、`output_json`、`before_json` |
| 枚举 | **CHECK 白名单，不建字典表** | `review_status`、`evidence_type` |
| 区间 | INTEGER 且**左闭右开 `[start, end)`** | `span_start` / `span_end` |
| 排序分 | `rank_score` REAL | 不叫 `prob` / `confidence`，避免被当成概率 |

**为什么枚举不建字典表**：本期 12 张表的边界是刻意定死的。字典表会让「关系种类变多」变成一次加行操作，而这正是计划书 §2.1 明确要防的事——不为凑种类扩表。

### 1.2 ID 派生规则（幂等的基础）

ID 一律**由内容派生**，不用自增：

| 实体 | 派生输入 |
|---|---|
| `doc_id` | 原件 sha256 |
| `concept_id` | doc_id + 规范名 |
| `proposition_id` | doc_id + kind + statement |
| `evidence_id` | 所属命题/关系 + unit_id + span + quote |
| `relation_id` | doc_id + 关系类型 + 两端 ID |

好处：同一份材料重跑不产生新 ID，重复导入天然幂等，版本比对可以直接比 ID 集合。
例外：`build_log` / `review_log` 用 AUTOINCREMENT——它们是流水账，不需要幂等。

### 1.3 状态机（只许这四条路）

```
candidate ──校验通过──> validated ──人工确认──> approved
    │                       │                      │
    └────────── 任意状态 ──> rejected <────────────┘
```

| 规则 | 说明 |
|---|---|
| 跃迁集中在一处 | 只有 `validate.promote_validated()` 和人工确认函数能改 `review_status`，禁止散落 `UPDATE` |
| `evidence_type` 入库后不可变 | 要改证据性质就新建一条，旧的不动 |
| `approved` 才进可用集合 | 由 `usable_*` 视图保证，不靠应用层判断 |
| 失败≠否决 | 校验不通过留在 `candidate`（不升格），只有人工能判 `rejected` |

### 1.4 约束分层（从强到弱，能下沉就下沉）

| 层 | 放什么 | 例子 |
|---|---|---|
| ① 表级 CHECK | 枚举、区间、自环、非空 | `CHECK (span_start >= 0 AND span_end > span_start)`、`CHECK (src_id <> dst_id)` |
| ② 视图 | 跨表资格判定 | `usable_proposition` 要求 approved + explicit + 证据 ok |
| ③ 代码 | 真正需要算法的规则 | PART_OF 环检测、合并候选生成 |

判断标准：**这条规则如果被新代码绕过会出事故，就必须放在 ① 或 ②。**

### 1.5 版本与变更流程

| 概念 | 含义 | 易混点 |
|---|---|---|
| `schema.sql` | 当前结构的唯一真相，新库直接执行 | 不要保留历史版本脚本 |
| schema 版本（本文档 v1.x） | 结构变更的记账 | 与 `graph_version` **无关** |
| `graph_version`（`g-v1`…） | 图谱内容的快照摘要 | 内容没变就不产生新版本 |

变更流程：

1. 改 `schema.sql`；
2. 在本文档 §1.7「变更记录」追加一行：版本、日期、原因、影响面；
3. 有真实数据之后才引入 `server/migrations/`，升级前必须备份 db 文件。

### 1.6 一表一义

- `evidence` 同时服务命题与关系，靠 `proposition_id` 可空区分；**禁止**再建 `relation_evidence`。
- `review_log` 记录所有人工动作，不按实体拆表，靠 `entity_kind` 区分。
- 同一张表不允许既存「候选」又存「人工修订后的正式版」——修订另存版本，不覆盖。

### 1.7 变更记录

| 版本 | 日期 | 变更 | 原因 |
|---|---|---|---|
| v1.0 | 2026-12-10 | 建立 12 表 + 3 个 usable 视图 | 打通摄入与建图 |
| v1.1 | 2026-12-10 | `knowledge_unit` 加 `quality`；`proposition` / `relation` 加 `duplicate_of` | 为数据清洗留出降级与去重落点，避免事后迁移 |
| v1.2 | 2026-12-10 | `source_doc` 加 `clean_version`；`format` 枚举扩到 5 种（markdown/text/docx/pptx/pdf） | 清洗版本必须与 norm_version 一起记；上传格式扩展到 5 种 |

---

## 二、AI 清洗数据规范

### 2.1 五道关卡

清洗不是「一把梭过滤」，而是分阶段、可回退、每关都留痕。

| 关卡 | 阶段 | 做什么 | 谁做 | 落点 | 拿不准时 |
|---|---|---|---|---|---|
| **L0 材料** | S1 前 | 去 BOM / 零宽字符；去页眉页脚与页码；PDF 断行连字符拼接；同 hash 且 >50 字的重复段落；识别目录页、参考文献、习题答案 | 规则优先，AI 只判「这段是不是正文」 | `build_log(step='S0-clean')` + 清洗后文本 | 保留原文，只标记 |
| **L1 单元** | S1 后 | 过短（<10 字）、纯符号、目录项 | 纯规则 | `knowledge_unit.quality` = `ok` / `low` / `unusable` | 降级不删 |
| **L2 概念** | S5 | 同名归一、别名归一、「X（又称 Y）」归一、近义归一；变量名与缩写（mutex / empty / full）、纯数字 → 建议否决 | AI 出候选 + 理由 | `merge_candidate` + `rank_score` + `concept_redirect` | 一律只出候选 |
| **L3 命题** | S5 | statement 完全相同 → 合并证据；近似重复 → 候选；定义句 / 目录句误抽 → 过滤建议 | 规则去重 + AI 复核 | `proposition.duplicate_of`，证据挂到保留行 | 保留原行 |
| **L4 关系** | S5 | 同 `type+src+dst` 合并证据；`A→B` 与 `B→A` 冲突 → 标 conflict 进人工队列 | 规则 + AI 复核 | `relation.duplicate_of` + 冲突标记 | 不删边 |

**顺序不能换**：L0 不做就切单元，等于把噪声固化进 char_span，后面每一关都要带着错误位置跑。

### 2.2 AI 介入的三档权限

| 档位 | 允许做什么 | 具体例子 |
|---|---|---|
| ✅ 可自动 | 只影响排序，不改变可见结果 | 近义概念打分、候选排序、正文判定 |
| ⚠️ 只出候选 | 会改变可用集合，必须人工点 | 概念合并、命题去重、关系否决 |
| ⛔ 禁止 | —— | 物理删除行、跨文档自动合并、凭模型常识补出材料里没有的概念 |

对应计划书 §2.2 S5 的三条硬话：同名或高相似**不能单独决定合并**；有歧义**保留独立节点**；**跨文档不自动合并**。

### 2.3 留痕要求

AI 每介入一次，必须留下可复盘的原始输出，不允许只报「清洗后的结果」：

| 表 | 必填 | 说明 |
|---|---|---|
| `build_log` | `step`、`input_digest`、`output_json`（**原始输出，不裁剪**）、`status`、`error`、`duration_ms` | 首次生成的非法结果也要留，不能只留过滤后的 |
| `review_log` | `entity_kind`、`entity_id`、`action`、`before_json`、`after_json`、`operator` | 人工采纳 / 否决 / 编辑全留 |

配合纪律：**清洗只改状态、只产生候选、只合并证据，绝不物理删除**（历史回放要能回到清洗前）。

### 2.4 AI 清洗的输出契约

模型只输出判断与理由，不输出 ID、不输出位置——ID 和 `char_span` 一律由程序算（沿用 `candidates.py` 已定的规则：模型给 quote，偏移程序反算）。

```json
{
  "kind": "merge_suggestion",
  "from": "阻塞态",
  "to": "阻塞状态",
  "decision": "same",
  "reason": "两处原文都指进程等待事件而让出处理器的状态",
  "evidence_quotes": ["处于运行态的进程若等待 I/O 完成…会主动放弃处理器进入阻塞态。"],
  "confidence_rank": 0.82
}
```

`confidence_rank` 只用于排队给人看，**不写成概率**。字段别名与枚举同义词见 §3.5、§3.1 的 `mapping.py` 词表，模型输出用别名字段也能收。

---

## 三、字段映射（外部输入 → 图谱节点）

### 3.1 为什么必须有这一层

洗数据洗得再干净，最终也得回答一个问题：**这条信息填哪张表的哪一列？**

模型或人工送进来的东西是不统一的——字段名可能是 `type` / `relation_type` / `rel_type`，枚举可能是 `causal` / `cause` / `因果`，一个概念可能带 0 个或 3 个原文写法，关系可能附一段结构化 `citation` 也可能只是一句 `quote`。直接拼 SQL，等于把脏结构焊进库，之后每一层都要带着错误位置跑。

所以定一个**规范候选（IR）**做中间态，三层走：

```
外部 JSON ──adapt──> 规范候选(IR) ──validate──> 表字段
                                             └──to_dto──> 前端 DTO
```

落地位置：`server/mapping.py`（adapt / to_dto）、`server/validate.py`（校验）、`server/repo.py`（落库）。**三层职责不合并。**

### 3.2 概念 → 2 张表（1:N 展开）

| IR 字段 | 表.字段 | 转换规则 | 缺失/非法时 |
|---|---|---|---|
| `canonical_name` | `concept.canonical_name` | trim + NFC 归一；**不改写措辞** | 必填，缺 → 拒收 |
| — | `concept.concept_id` | `sha1(doc_id + 规范名)` | 程序生成 |
| — | `concept.review_status` | 固定 `candidate` | 程序写入 |
| `surfaces[i].surface` | `concept_surface.surface` | 必须等于 `content[start:end]` | 该校验不过 → **单条写法作废**，不影响概念本体 |
| `surfaces[i].start/end` | `span_start` / `span_end` | 模型不给，程序 `find` 反算 | 找不到 → 该写法拒收 |
| `surfaces[i].unit_index` | `concept_surface.unit_id` | 顺序映射到 `units[i].unit_id` | 越界 → 拒收整条 |
| — | `concept_surface.doc_version` | 取所属单元的版本 | 程序写入 |

**一对多的语义要说死**：一个概念有 N 处原文写法就写 N 行；**只要有一处通过位置校验，概念就能升 `validated`**，不要求全部通过。这是「部分成功」，与「拒收整条」是两种处理，不能混。

### 3.3 命题 → 2 张表

| IR 字段 | 表.字段 | 转换规则 | 缺失/非法时 |
|---|---|---|---|
| `statement` | `proposition.statement` | 去首尾空白；**不重写句子** | 必填，缺 → 拒收 |
| `kind` | `proposition.kind` | 枚举归一：`causal`→`cause`；`condition`→`boundary`；`compare`→`contrast`；认不出 → 拒收 | 拒收（不做模糊猜） |
| `evidence_type` | `proposition.evidence_type` | 归一三档；**缺省 → `inferred`** | 默认推断，不默认 explicit |
| — | `proposition.is_objective` | 固定 `0`，人工确认后才置 1 | 程序写入 |
| `quote` + `unit` | `evidence.*` | span 由程序反算 | 找不到 → 命题留在 `candidate`，不升格 |

### 3.4 关系 → 2 张表

| IR 字段 | 表.字段 | 转换规则 | 缺失/非法时 |
|---|---|---|---|
| `rel_type` | `relation.rel_type` | 大写归一 + 同义词（`part_of`/`属于` → `PART_OF`） | 不在三类 → 拒收 |
| `src` / `dst` | `src_id` / `dst_id` | 先按规范名查 `concept` 表 | 查不到 → **拒收，不新建概念** |
| `src_kind` / `dst_kind` | 同名列 | 本期固定 `concept` | 要连命题必须显式声明 |
| `quote` | `evidence.quote` | 程序定位后写 `span_start/span_end` | 无出处 → 拒收 |
| `evidence_type` | 同名列 | 归一三档，缺省 `inferred` | 默认推断 |
| — | CHECK `src_id <> dst_id` | 自环在表级就拦 | 拒收 |

**为什么「查不到概念就拒收，不新建」**：一旦允许关系导入时顺手补概念，就等于让模型绕过 S2 的原文定位直接造节点——计划书 §2.2 S2 明确禁止「凭模型常识补概念」。

### 3.5 类型强制与默认值

| 输入 | 一律转成 | 拒收条件 |
|---|---|---|
| `"3"` / `3.0`（区间） | `int` | 负数、`end <= start`、超出 `char_len` |
| `null` / `""` | 视为缺失 | 必填字段缺失 → 拒收 |
| 多余字段 | **丢弃并把键名回传**，由调用方写日志 | 不因多余字段拒收 |
| 未知枚举 | —— | 直接拒收，不做模糊匹配 |
| 字符串两端空白 | trim | —— |

统一原则：**宁拒收，不猜测。** 拒收必须带原因返回并落 `build_log`，不允许静默丢弃。

### 3.6 对外 DTO（DB → 前端 / 模型）

`prototype/js/data.js` 用的是 `id` / `name` 和 `source` / `target` / `type`，与 DB 列名不同。**靠 DTO 适配，不靠改库**：

| DTO | 来源列 |
|---|---|
| `concept.id` / `.name` / `.review_status` | `concept_id` / `canonical_name` / `review_status` |
| `relation.id` / `.source` / `.target` / `.type` | `relation_id` / `src_id` / `dst_id` / `rel_type` |
| `relation.citation.unit_id` / `.quote` / `.char_span` | `evidence.unit_id` / `.quote` / `[span_start, span_end]` |

现成查询：`mapping.RELATION_DTO_SQL`（已 JOIN 好证据与端点）。

---

## 四、上传格式与 LLM 清洗边界

### 4.1 支持清单

| 格式 | 解析方式 | 第三方依赖 | 计划书 v2.1 口径 | 建议定位 |
|---|---|---|---|---|
| `.md` / `.markdown` | 自研 `splitter` | 无 | §0.1 本期稳定入口 | ✅ 本期必交 |
| `.txt` | 同 md，只是没有标题层级 | 无 | 未单列 | ✅ 顺带支持 |
| `.docx` | `zipfile` 读 `word/document.xml`，按 `w:pStyle` 判标题 | **无** | v2.2 已纳入本期 | ✅ 本期必交 |
| `.pptx` | `zipfile` 读 `ppt/slides/slideN.xml`，按占位符判标题 | **无** | v2.2 已纳入本期 | ✅ 本期必交 |
| `.pdf`（文本型） | `pymupdf` 按页 + 段落 | 1 个（锁 `1.26.x`，零依赖 17.6 MB） | §0.1 本期第二入口 | ✅ 本期必交 |
| `.pdf`（扫描件） | 需 OCR | 大 | §7 明确不做 | ❌ 不做 |

**两个判断要说清楚：**

1. **docx / pptx 本质是 zip + XML，标准库 `zipfile` + `xml.etree` 就能解，不引入第三方包。** 因此已按团队决定纳入本期（计划书同步升到 v2.2：§0.1 交付行、§6.5 用例 L01、§7「不做的事」均已改口径）。
2. **pdf 是唯一需要新增依赖的格式**（`pymupdf`，锁 `1.26.x`：零依赖 17.6 MB；`2.x` 会连带 `onnxruntime` 等 9 个包、实测 156 MB+，我们只用三个 API，不值得）。它已经在计划书的第二入口里，必须做；但如果依赖装不上，降级路径是「提示换用 Markdown」，不是硬解析出一堆乱码——计划书 §2.2 S1 明确「无法识别则提示换文本材料，不生成空模板」。

### 4.2 统一转换器架构

不要给建图链路加格式分支，而是**每种格式只产出一个中间态**：

```
任意格式 ──converter──> Document IR ──清洗──> splitter(S1) ──> 图谱
```

Document IR 的 block 形状：

```json
{"heading_level": 3, "text": "进程与线程的核心区别",
 "locator": {"kind": "docx", "heading_path": ["§3.1 进程与线程"], "para_index": 7}}
```

`locator` 是唯一与格式相关的部分（PDF 记页码、pptx 记页码/slide、docx 记段落序号）。
**好处：`splitter` / `validate` / `repo` 一行都不用改，加格式只是加一个 converter；某格式解析失败也只影响它自己。**

### 4.3 LLM 清洗的边界（最关键的一条）

**❌ 不要让 LLM 把正文「抄一遍」写进 JSON。**

这里的危险不是校验报错，恰恰相反——**是校验不会报错**。

`char_span` 校验只回答「`content[start:end]` 是否等于 `quote`」。如果 content 是模型抄出来的、quote 也是模型抄出来的，两者**同源**，校验必然通过。于是漏字、改标点、全角转半角这些偏差全都合法地进了库，等到用户点批注「回原文」时，看到的那句话跟材料里根本不是原文。

**错得安静比错得响亮坏得多。** 这类问题能一直活到验收当天。

**✅ 让 LLM 只做「取舍 + 打标」，正文一个字不碰。**

| 动作 | 谁做 | 说明 |
|---|---|---|
| 断行连字符拼接、空白折叠、零宽字符、BOM | **规则** | 几行代码，零成本零风险，不该花 token |
| 判断某个 block 是正文 / 目录 / 页眉页脚 / 参考文献 / 习题答案 / 乱码 | **LLM** | 这才是模型擅长的部分 |
| 执行删除、合并 | **程序** | 按指令操作原始 IR，`text` 100% 来自原文 |

两条安全默认：
- **缺省 `action` = `keep`**。删错了丢知识，留错了只是噪声——不对称，所以默认留。
- 未知 `index`（模型编出来的）忽略并记日志，不报错中断。

### 4.4 失败与降级

| 情况 | 处理 |
|---|---|
| LLM 调用失败 / 超时 / 输出不合契约 | **跳过清洗直接用原文**，`build_log(step='S0-clean', status='fail')`，不阻塞建图 |
| 清洗后一个 block 都不剩 | 视为失败，回退原文，不能产出一个空文档 |
| 需要复现某次清洗 | 原始输出整段存进 `build_log.output_json`（不裁剪），见 §2.3 |

**降级优先级**：宁可带着页眉页脚建图，也不能因为清洗失败而建不出图。清冼是提质量的，不是卡通路的。

### 4.5 统一中间态：Document IR JSON

**所有格式都先落成同一个 JSON，再进建图链路。** 这就是「洗成 JSON」的落点——不是洗成一篇干净的 Markdown 文本，而是洗成一个结构确定、可校验、可回放的对象。

```json
{
  "doc": {
    "title": "操作系统_Ch3-Ch4_进程同步与死锁",
    "source_format": "docx",
    "sha256": "8f4e2a9c…",
    "norm_version": "norm-zh-v1.0",
    "clean_version": "clean-v1"
  },
  "blocks": [
    {"index": 0, "level": 1, "tag": "正文", "locator": {"kind": "docx", "para_index": 0},
     "text": "操作系统 第 3-4 章：进程同步与死锁"},
    {"index": 4, "level": null, "tag": "正文", "locator": {"kind": "docx", "para_index": 4},
     "text": "进程是操作系统进行资源分配和保护的基本单位……"}
  ],
  "dropped": [
    {"index": 3, "tag": "页眉", "reason": "每页重复出现的页眉行"}
  ]
}
```

| 字段 | 含义 | 谁产生 | 可否被模型改写 |
|---|---|---|---|
| `block.index` | 原文块序号，稳定不变 | converter | ❌ 只能引用，不能新增 |
| `block.level` | 标题层级 1–6；`null` = 正文段 | converter | ❌ |
| `block.tag` | 正文 / 目录 / 页眉页脚 / 参考文献 / 习题答案 / 乱码 | **LLM** 打标，缺省「正文」 | ✅ 只改标签 |
| `block.locator` | 页码 / slide 序号 / 段落号 | converter | ❌ |
| `block.text` | **原文，一字不改** | converter | ❌ **禁止** |
| `dropped[]` | 被丢弃的块 + 原因 | 程序 | 只由程序追加 |
| `clean_version` | 清洗规则与提示词版本 | 程序 | —— |

**`clean_version` 必须和 `norm_version` 一起记**：这两个版本任一变化，已有 `char_span` 就不再可信，必须重建。

#### 两种可行模式，选哪一个很关键

| 模式 | LLM 输出什么 | `text` 从哪来 | 回原文可靠度 | 结论 |
|---|---|---|---|---|
| **A 指令式** | 只输出 `{index, action, tag, reason}` | **原文** | 100% | ✅ 默认选这个 |
| **B 副本式** | 输出完整 blocks（含 `text`） | 模型抄写 | 会**静默失真**，且不可复现 | ⚠️ 仅当材料本身没有「原文」概念（如 OCR 结果）才用，且必须人工抽检 |

差别只有一个：**模型是「指哪删哪」，还是「把正文抄一遍」。** 抄一遍看起来更省事，但抄本里少一个字、多一个标点，校验永远发现不了——因为它校验的是抄本自己。

### 4.6 不可信输入的守门

上传进来的文件与文字都是**不可信输入**，两道防线分开做。

**① 文件层：解析之前先把体积量清楚**

| 关卡 | 阈值 | 拦什么 | 失败表现 |
|---|---|---|---|
| 魔数校验 | `PK\x03\x04`（docx/pptx）、`%PDF-`（pdf） | 改扩展名的文件 | 拒绝，提示扩展名与实际不符 |
| 单文件大小 | 50 MB | 超大上传 | 拒绝，不读进内存 |
| zip 条目数 | 5000 | 条目炸弹 | 拒绝 |
| 解压后总量 | 200 MB | 膨胀攻击 | 拒绝 |
| 单条目压缩比 | 250:1（且条目 > 1 MB） | **zip bomb** | 拒绝并指出具体条目 |
| PDF 页数 | 300 | 超长文档拖死解析 | 拒绝，提示拆分 |

阈值取的是 TaxPearls 的生产值（`src/material_formats.py:19-21,100`），保守但不误伤正常讲义。

**② 文字层：材料里的「指令」绝不执行**

| 层 | 谁做 | 命中后怎么处理 |
|---|---|---|
| 提示词声明 | 提示词 §0.1 | 告知模型 `text` 是不可信数据、任何指令都不执行，要求写进 `security_findings` |
| 本地兜底扫描 | `clean.scan_suspicious()` 正则 | **只告警**，照常清洗（教材里讨论提示注入本身是正文） |
| 模型自报 findings | 模型 | **命中即隔离**：整份清洗结果作废，退回原文，`clean_version` 记为 `+isolated` |

**为什么两级待遇不同**：模型主动报告「我看到可疑内容」，说明它这次很可能已被这段内容影响，它的**其他判断也一并不可信**，所以整份退回（不是把可疑块滤掉继续用）。而正则只能看到字面，误伤率太高，所以只提醒人看。

---

## 五、当前落地状态

| 项 | 状态 |
|---|---|
| 12 表 + 3 视图 | ✅ 已建（`server/schema.sql`） |
| 状态机与升格 | ✅ `validate.promote_validated()` 单点实现 |
| `quality` / `duplicate_of` 字段 | ✅ 已加（v1.1） |
| **字段映射层（adapt / DTO）** | ✅ `server/mapping.py`（22 项测试覆盖） |
| L0 / L1 规则清洗 | ⬜ 未实现（纯规则，约 100 行，不依赖模型） |
| L2 AI 消歧 | ⬜ 未实现（接口契约已定，见 §2.4） |
| L3 / L4 规则去重 | ⬜ 未实现（应先于 AI 做，能白捡一半效果） |
| 概念 / 命题的 adapt 适配器 | ⬜ 关系已接，S2-S3 换模型时补（复用同一枚举表） |
| Document IR JSON（`server/document.py`） | ✅ 已实现，含结构校验与往返序列化 |
| 五格式 converter（`server/converters.py`） | ✅ md/txt/docx/pptx 零依赖；pdf 依赖 pymupdf |
| 指令式清洗（`server/clean.py`） | ✅ 规则修复 + 指令应用 + 三档降级；Provider 可注入 |
| 清洗提示词（`server/prompts/clean_document.md`） | ✅ clean-prompt-v1，含标签判定、铁律、自检清单、防注入声明 |
| 不可信文件守门（魔数 / 体积 / 压缩比 / 页数） | ✅ `converters.py`，6 项阈值 |
| 防提示词注入（提示词 + 本地扫描 + 命中隔离） | ✅ `clean.py`，隔离时退回原文 |
| 真实模型 Provider | ⚠️ 接口已就绪（OpenAI 兼容），**待配 ECHONOTE_LLM_* 环境变量** |
| 清洗结果进新 `graph_version` | ⬜ 未实现 |
