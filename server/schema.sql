-- 知返 EchoNote · 知识图谱 schema（v1）
-- 口径来源：docs/proposal/知返EchoNote-项目计划书-v2.1.md §2.1 / §2.2 / §2.3 / §4.4 / §6.2
--
-- 四层：材料层(source_doc, knowledge_unit) → 概念层(concept, concept_surface)
--       → 命题与目标层(proposition, evidence) → 关系层(relation)
-- 治理：graph_version, review_log, merge_candidate, concept_redirect, build_log
--
-- 硬约束（写在库里，不靠应用层自觉）：
--   1. usable_proposition / usable_relation 视图只放 approved + explicit + 证据校验通过的行
--   2. char_span 一律是 knowledge_unit.content 上的 [start, end)，标准化规则变更即失效
--   3. 环检测只对 PART_OF 子图，CAUSES 成环合法，CONTRASTS_WITH 是对称关系

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------- 材料层

-- 1. 材料原件
CREATE TABLE IF NOT EXISTS source_doc (
  doc_id          TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  format          TEXT NOT NULL
                  CHECK (format IN ('markdown', 'text', 'docx', 'pptx', 'pdf')),
  origin          TEXT,                          -- 来源说明：课程笔记 / 公开讲义
  origin_path     TEXT,
  sha256          TEXT NOT NULL,                 -- 原件字节指纹
  byte_size       INTEGER NOT NULL,
  parser_version  TEXT NOT NULL,
  norm_version    TEXT NOT NULL,                 -- 标准化规则版本，决定 char_span 坐标系
  clean_version   TEXT NOT NULL DEFAULT 'clean-v0', -- 清洗规则与提示词版本，与 norm_version 同样决定 span 有效性
  doc_version     INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  UNIQUE (sha256)                                -- 同内容重复导入复用同一 doc_id
);

-- 2. 文本单元（char_span 的坐标系）
CREATE TABLE IF NOT EXISTS knowledge_unit (
  unit_id         TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES source_doc(doc_id) ON DELETE CASCADE,
  parent_unit_id  TEXT REFERENCES knowledge_unit(unit_id),
  is_split_parent INTEGER NOT NULL DEFAULT 0,    -- 超长段落拆句时保留的父单元
  order_index     REAL NOT NULL,
  heading_path    TEXT NOT NULL DEFAULT '',      -- '§3.1 进程与线程 / 进程与线程的核心区别'
  source_locator  TEXT NOT NULL,                 -- JSON：Markdown 标题与段落号 / PDF 页码
  content         TEXT NOT NULL,                 -- 标准化文本
  char_len        INTEGER NOT NULL,
  quality         TEXT NOT NULL DEFAULT 'ok'     -- 清洗关卡 L1 的降级标记，不物理删除
                  CHECK (quality IN ('ok', 'low', 'unusable')),
  doc_version     INTEGER NOT NULL,
  created_at      TEXT NOT NULL,
  UNIQUE (doc_id, order_index),
  CHECK (char_len >= 0)
);

CREATE INDEX IF NOT EXISTS ix_unit_doc ON knowledge_unit(doc_id, order_index);
CREATE INDEX IF NOT EXISTS ix_unit_parent ON knowledge_unit(parent_unit_id);

-- ---------------------------------------------------------------- 概念层

-- 3. 概念（规范名与原文写法分开存）
CREATE TABLE IF NOT EXISTS concept (
  concept_id      TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES source_doc(doc_id) ON DELETE CASCADE,
  canonical_name  TEXT NOT NULL,                 -- 规范名，不凭模型常识补
  review_status   TEXT NOT NULL DEFAULT 'candidate'
                  CHECK (review_status IN ('candidate', 'validated', 'approved', 'rejected')),
  graph_version   TEXT,
  created_at      TEXT NOT NULL
);

-- 同文档允许同名不同义（§2.2 S5：有歧义保留独立节点），因此不设唯一约束
CREATE INDEX IF NOT EXISTS ix_concept_doc_name ON concept(doc_id, canonical_name);

-- 4. 概念的原文写法与出现位置（surface，别名）
CREATE TABLE IF NOT EXISTS concept_surface (
  surface_id      TEXT PRIMARY KEY,
  concept_id      TEXT NOT NULL REFERENCES concept(concept_id) ON DELETE CASCADE,
  unit_id         TEXT NOT NULL REFERENCES knowledge_unit(unit_id) ON DELETE CASCADE,
  surface         TEXT NOT NULL,                 -- 材料中的原文写法
  span_start      INTEGER NOT NULL,
  span_end        INTEGER NOT NULL,
  doc_version     INTEGER NOT NULL,
  check_status    TEXT NOT NULL DEFAULT 'pending'
                  CHECK (check_status IN ('pending', 'ok', 'span_mismatch', 'out_of_range', 'unit_not_found')),
  CHECK (span_start >= 0 AND span_end > span_start)
);

CREATE INDEX IF NOT EXISTS ix_surface_concept ON concept_surface(concept_id);

-- ------------------------------------------------------- 命题与目标层

-- 5. 命题（简化决定：本期不单独建学习目标表，用 is_objective 标记命题是否纳入必检）
CREATE TABLE IF NOT EXISTS proposition (
  proposition_id  TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES source_doc(doc_id) ON DELETE CASCADE,
  statement       TEXT NOT NULL,                 -- 规范化后的命题陈述
  kind            TEXT NOT NULL CHECK (kind IN ('cause', 'boundary', 'contrast')),
  evidence_type   TEXT NOT NULL DEFAULT 'explicit'
                  CHECK (evidence_type IN ('explicit', 'inferred', 'guessed')),
  is_objective    INTEGER NOT NULL DEFAULT 0,    -- 1 = 已进入必检目标清单
  duplicate_of    TEXT REFERENCES proposition(proposition_id),  -- 去重时指向保留行，原行不删
  review_status   TEXT NOT NULL DEFAULT 'candidate'
                  CHECK (review_status IN ('candidate', 'validated', 'approved', 'rejected')),
  graph_version   TEXT,
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_prop_doc ON proposition(doc_id, review_status);

-- 每次修订保留上一版。已锁定的会话仍能核验原证据，新的选题只使用末版。
CREATE TABLE IF NOT EXISTS proposition_revision (
  previous_id TEXT PRIMARY KEY REFERENCES proposition(proposition_id) ON DELETE CASCADE,
  current_id TEXT NOT NULL UNIQUE REFERENCES proposition(proposition_id) ON DELETE CASCADE,
  CHECK (previous_id <> current_id)
);

-- 6. 证据（命题与关系共用：引文 + 区间）
CREATE TABLE IF NOT EXISTS evidence (
  evidence_id     TEXT PRIMARY KEY,
  unit_id         TEXT NOT NULL REFERENCES knowledge_unit(unit_id) ON DELETE CASCADE,
  proposition_id  TEXT REFERENCES proposition(proposition_id) ON DELETE CASCADE,
  quote           TEXT NOT NULL,
  span_start      INTEGER NOT NULL,
  span_end        INTEGER NOT NULL,
  doc_version     INTEGER NOT NULL,
  check_status    TEXT NOT NULL DEFAULT 'pending'
                  CHECK (check_status IN ('pending', 'ok', 'span_mismatch', 'out_of_range',
                                         'unit_not_found', 'doc_version_mismatch')),
  created_at      TEXT NOT NULL,
  CHECK (span_start >= 0 AND span_end > span_start)
);

CREATE INDEX IF NOT EXISTS ix_evidence_prop ON evidence(proposition_id);
CREATE INDEX IF NOT EXISTS ix_evidence_unit ON evidence(unit_id);

-- ---------------------------------------------------------------- 关系层

-- 7. 关系（本期仅三类）
CREATE TABLE IF NOT EXISTS relation (
  relation_id     TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES source_doc(doc_id) ON DELETE CASCADE,
  rel_type        TEXT NOT NULL CHECK (rel_type IN ('PART_OF', 'CAUSES', 'CONTRASTS_WITH')),
  src_kind        TEXT NOT NULL CHECK (src_kind IN ('concept', 'proposition')),
  src_id          TEXT NOT NULL,
  dst_kind        TEXT NOT NULL CHECK (dst_kind IN ('concept', 'proposition')),
  dst_id          TEXT NOT NULL,
  evidence_id     TEXT REFERENCES evidence(evidence_id),  -- 有文本出处才能成为可用候选
  evidence_type   TEXT NOT NULL DEFAULT 'explicit'
                  CHECK (evidence_type IN ('explicit', 'inferred', 'guessed')),
  duplicate_of    TEXT REFERENCES relation(relation_id),   -- 去重时指向保留边，原边不删
  review_status   TEXT NOT NULL DEFAULT 'candidate'
                  CHECK (review_status IN ('candidate', 'validated', 'approved', 'rejected')),
  reject_reason   TEXT,
  graph_version   TEXT,
  created_at      TEXT NOT NULL,
  CHECK (src_id <> dst_id)                       -- 禁止自环
);

CREATE INDEX IF NOT EXISTS ix_rel_doc ON relation(doc_id, rel_type);
CREATE INDEX IF NOT EXISTS ix_rel_src ON relation(src_kind, src_id);
CREATE INDEX IF NOT EXISTS ix_rel_dst ON relation(dst_kind, dst_id);

-- ---------------------------------------------------------------- 治理层

-- 8. 图谱版本（规范化摘要，历史回放靠它）
CREATE TABLE IF NOT EXISTS graph_version (
  graph_version   TEXT PRIMARY KEY,              -- g-v1 / g-v2 ...
  doc_id          TEXT NOT NULL REFERENCES source_doc(doc_id) ON DELETE CASCADE,
  digest          TEXT NOT NULL,                 -- 单元+概念+命题+关系的规范化 sha256
  builder_version TEXT NOT NULL,
  parent_version  TEXT,
  stats_json      TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL,
  UNIQUE (doc_id, digest)                        -- 内容没变就不产生新版本
);

-- 9. 人工确认日志（确认 / 编辑 / 停用 / 否决 / 合并）
CREATE TABLE IF NOT EXISTS review_log (
  log_id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_kind     TEXT NOT NULL CHECK (entity_kind IN ('concept', 'proposition', 'relation', 'merge')),
  entity_id       TEXT NOT NULL,
  action          TEXT NOT NULL CHECK (action IN ('confirm', 'edit', 'disable', 'reject', 'merge')),
  before_json     TEXT,
  after_json      TEXT,
  operator        TEXT NOT NULL,
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_review_entity ON review_log(entity_kind, entity_id);

-- 10. 消歧合并候选（同名或高相似只能提合并建议，不自动合并）
CREATE TABLE IF NOT EXISTS merge_candidate (
  merge_id        TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES source_doc(doc_id) ON DELETE CASCADE,
  from_concept_id TEXT NOT NULL REFERENCES concept(concept_id),
  to_concept_id   TEXT NOT NULL REFERENCES concept(concept_id),
  reason          TEXT NOT NULL,
  rank_score      REAL NOT NULL DEFAULT 0,       -- 只用于候选排序，不是正确概率
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at      TEXT NOT NULL,
  CHECK (from_concept_id <> to_concept_id)
);

-- 11. 合并后的概念重定向（防历史回放断链）
CREATE TABLE IF NOT EXISTS concept_redirect (
  from_concept_id TEXT PRIMARY KEY REFERENCES concept(concept_id),
  to_concept_id   TEXT NOT NULL REFERENCES concept(concept_id),
  merge_id        TEXT NOT NULL REFERENCES merge_candidate(merge_id),
  created_at      TEXT NOT NULL
);

-- 12. 构建日志（保留首次生成结果、拦截与拒判记录，不只报过滤后的结果）
CREATE TABLE IF NOT EXISTS build_log (
  log_id          INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id          TEXT,
  step            TEXT NOT NULL,                 -- S1 / S2 / S4 / S6 / S7
  input_digest    TEXT,
  output_json     TEXT,
  status          TEXT NOT NULL CHECK (status IN ('ok', 'warn', 'fail')),
  error           TEXT,
  duration_ms     INTEGER,
  created_at      TEXT NOT NULL
);

-- ------------------------------------------------- 可用集合视图（硬隔离）

-- 未确认内容（candidate / inferred / guessed）在这里物理上取不到
CREATE VIEW IF NOT EXISTS usable_proposition AS
SELECT p.*
FROM proposition p
WHERE p.review_status = 'approved'
  AND p.evidence_type = 'explicit'
  AND EXISTS (
    SELECT 1 FROM evidence e
    WHERE e.proposition_id = p.proposition_id
      AND e.check_status = 'ok'
  );

CREATE VIEW IF NOT EXISTS usable_relation AS
SELECT r.*
FROM relation r
WHERE r.review_status = 'approved'
  AND r.evidence_type = 'explicit'
  AND r.evidence_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM evidence e
    WHERE e.evidence_id = r.evidence_id
      AND e.check_status = 'ok'
  );

CREATE VIEW IF NOT EXISTS usable_concept AS
SELECT c.*
FROM concept c
WHERE c.review_status = 'approved';

-- 学习会话固定本次人工确认的图谱版本、目标及原文证据。
CREATE TABLE IF NOT EXISTS practice_session (
  session_id      TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES source_doc(doc_id) ON DELETE CASCADE,
  graph_version   TEXT NOT NULL REFERENCES graph_version(graph_version),
  objectives_json TEXT NOT NULL,
  created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS practice_question (
  question_id TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL REFERENCES practice_session(session_id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  prompt_json TEXT NOT NULL,
  answer_text TEXT,
  grade_json  TEXT,
  UNIQUE (session_id, position)
);

-- 旧会话无需迁移。再练保留独立的题目、作答和批注。
CREATE TABLE IF NOT EXISTS practice_retry (
  session_id TEXT PRIMARY KEY REFERENCES practice_session(session_id) ON DELETE CASCADE,
  parent_id  TEXT NOT NULL REFERENCES practice_session(session_id) ON DELETE CASCADE,
  CHECK (session_id <> parent_id)
);

-- 保留初判和复核依据，不把被拦截的批注送回学生端。
CREATE TABLE IF NOT EXISTS practice_check (
  question_id TEXT PRIMARY KEY REFERENCES practice_question(question_id) ON DELETE CASCADE,
  check_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
