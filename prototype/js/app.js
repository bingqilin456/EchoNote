/* EchoNote 知返 · 极简学生视图 + 一键答辩/原理视图 交互引擎 (v3.0)
 * 默认界面：零工程黑话、聚焦“看笔记→勾重点→默写自测→对照原话复盘”
 * 答辩视角：一键展开四道校验闸门、char_span/SHA-256、消歧、环校验、断网降级、消融看板与 L01–L15 快捷验证
 */
(function () {
  'use strict';

  const D = window.ECHONOTE_DATA;
  const G = window.ECHONOTE_GRAPH;
  const STORAGE_KEY = 'echonote_saved_sessions_v2';

  const VIEW_TITLES = {
    practice: '开始自测',
    confirm: '确认复习重点',
    ingest: '我的课程笔记',
    review: '本次薄弱复盘',
    history: '历史复习记录'
  };

  const VERDICT_META = {
    correct: { label: '答对了', defenseLabel: '正确 (correct)', chipClass: 'chip-verdict-correct' },
    partially_correct: { label: '答对了一半', defenseLabel: '部分正确 (partially_correct)', chipClass: 'chip-verdict-partially_correct' },
    incorrect: { label: '这里理解有偏差', defenseLabel: '错误 (incorrect)', chipClass: 'chip-verdict-incorrect' },
    unanswerable: { label: '笔记里没写，暂时没法判', defenseLabel: '无法判定 (unanswerable)', chipClass: 'chip-verdict-unanswerable' },
    skipped: { label: '先跳过（已加入待复习）', defenseLabel: '已跳过 (objective_unfilled)', chipClass: 'chip-verdict-unanswerable' }
  };

  const QTYPE_SIMPLE = {
    cause: '原理解释',
    boundary: '条件辨析',
    contrast: '概念对比'
  };

  const QTYPE_DEFENSE = {
    cause: '因果 cause',
    boundary: '条件 boundary',
    contrast: '对比 contrast'
  };

  const PRESET_SHORT_TAGS = {
    correct: '答对试试',
    partially_correct: '漏点试试',
    incorrect: '答错试试'
  };

  function loadPersistedSessions() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function persistUserSessions(sessions) {
    try {
      const userOnly = sessions.filter((s) => s.is_user_saved);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(userOnly));
    } catch (_) {
      // Ignore storage quota errors gracefully
    }
  }

  const state = {
    activeView: 'practice',
    defenseMode: false,
    confirmTab: 'propositions',
    showFilteredGuesses: false,
    graphFilter: 'ALL',
    selectedConceptId: null,
    selectedRelationId: null,
    cycleTestActive: false,
    offline: false,
    sourceOpen: false, // Collapsed by default for focused active recall
    sourceFilter: '',
    activeAnchor: null,
    graphVersionNum: 3,

    sources: D.SOURCES.map((s) => ({ ...s })),
    units: D.UNITS.map((u) => ({ ...u, keywords: u.keywords.slice() })),
    concepts: D.CONCEPTS.map((c) => ({ ...c, aliases: (c.aliases || []).slice() })),
    propositions: D.PROPOSITIONS.map((p) => ({ ...p, concepts: p.concepts.slice(), citation: { ...p.citation } })),
    relations: D.RELATIONS.map((r) => ({ ...r, citation: { ...r.citation } })),
    disambigs: D.DISAMBIGUATION_CANDIDATES.map((d) => ({ ...d, alias_terms: (d.alias_terms || []).slice() })),
    historySessions: loadPersistedSessions().concat(D.HISTORY_SESSIONS.map((h) => ({ ...h }))),
    activeReplayId: null,

    editingPropId: null,
    simulateBatchGap: false,
    showPayloadQId: null,
    showJsonQId: null,
    activeBoundaryDemo: null,

    session: {
      questions: [],
      frozenObjectiveIds: [],
      graphVersionAtGen: 'g-v1.3'
    },
    currentQIndex: 0,
    drafts: {},
    evaluations: {}
  };

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function shortHash(h) {
    if (!h) return '无哈希';
    return h.length > 12 ? h.slice(0, 12) : h;
  }

  function currentGraphVerStr() {
    return `g-v1.${state.graphVersionNum}`;
  }

  function getUnitById(id) {
    return state.units.find((u) => u.unit_id === id);
  }

  function getSourceById(docId) {
    return state.sources.find((s) => s.doc_id === docId);
  }

  function verifyCitationDetailed(cit) {
    if (!cit || !cit.unit_id || !Array.isArray(cit.char_span)) {
      return { ok: false, code: 'citation_missing', detail: '缺少引用字段' };
    }
    const u = getUnitById(cit.unit_id);
    if (!u) return { ok: false, code: 'unit_not_found', detail: `单元 ${cit.unit_id} 不存在` };
    const src = getSourceById(u.doc_id);
    if (!src || src.quality !== 'ok') return { ok: false, code: 'source_unavailable', detail: '来源文档不可用' };
    if (cit.doc_id && cit.doc_id !== u.doc_id) return { ok: false, code: 'doc_mismatch', detail: `跨文档越权：${cit.doc_id} ≠ ${u.doc_id}` };
    if (cit.doc_hash && cit.doc_hash !== src.hash) return { ok: false, code: 'version_mismatch', detail: '文档版本哈希失配' };
    const [start, end] = cit.char_span;
    if (start < 0 || end <= start || end > u.content.length) return { ok: false, code: 'span_out_of_range', detail: 'char_span 越界' };
    if (u.content.slice(start, end) !== cit.quote) return { ok: false, code: 'quote_mismatch', detail: '原文切片与 quote 不一致' };
    return { ok: true, code: 'ok', detail: `${cit.unit_id} [${start}, ${end}) & 版本一致` };
  }

  function verifyCitation(cit) {
    return verifyCitationDetailed(cit).ok;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function verdictText(status) {
    const m = VERDICT_META[status] || VERDICT_META.unanswerable;
    return state.defenseMode ? m.defenseLabel : m.label;
  }

  // ===========================
  // DEFENSE / ENGINEERING VIEW PROGRESSIVE DISCLOSURE
  // ===========================
  function setDefenseMode(on) {
    state.defenseMode = on;
    document.body.classList.toggle('defense-mode', on);

    const railBtn = document.getElementById('toggleDefenseBtn');
    const pill = document.getElementById('defensePillText');
    const topBtn = document.getElementById('topbarDefenseBtn');
    if (railBtn) railBtn.setAttribute('aria-pressed', String(on));
    if (pill) pill.textContent = on ? '已开启' : '已关闭';
    if (topBtn) {
      topBtn.setAttribute('aria-pressed', String(on));
      topBtn.textContent = on ? '答辩视角：开' : '答辩视角：关';
    }

    // If turning off defense mode while on defense-only sub-tab, return to propositions
    if (!on && state.confirmTab === 'disambig') {
      setConfirmTab('propositions');
    }

    const searchTitle = document.getElementById('searchSectionTitle');
    if (searchTitle) {
      searchTitle.textContent = on ? '本地混合检索沙盒（FTS5 + BGE 语义 + 图谱 1 跳 · RRF k=60）' : '在笔记里搜知识点';
    }

    updateProvenanceBadges();
    renderSourcePane();
    if (state.activeView === 'practice') renderPractice();
    if (state.activeView === 'confirm') renderConfirm();
    if (state.activeView === 'ingest') renderIngest();
    if (state.activeView === 'review') renderReview();
    if (state.activeView === 'history') renderHistory();

    showToast(on ? '已开启答辩 / 原理视图：完整展示四道校验、图谱机制与评测面板' : '已切回极简学生视图');
  }

  // ===========================
  // DYNAMIC SESSION GENERATOR (CONFIRM -> PRACTICE REAL LINKAGE)
  // ===========================
  function getGraphContextForConcepts(conceptIds) {
    const idSet = new Set(conceptIds || []);
    const conceptById = {};
    state.concepts.forEach((c) => { conceptById[c.id] = c; });
    const lines = [];
    state.relations.forEach((r) => {
      if (r.review_status !== 'approved') return;
      if (idSet.has(r.source) || idSet.has(r.target)) {
        const s = conceptById[r.source];
        const t = conceptById[r.target];
        if (s && t) lines.push(`${s.name} --[${r.type}]--> ${t.name}`);
      }
    });
    return lines.length ? lines.slice(0, 2) : ['暂无已确认邻接关系'];
  }

  function buildQuestionFromProp(prop) {
    const tpl = D.QUESTION_TEMPLATES[prop.id];
    const citationCopy = { ...prop.citation };
    const graphContext = getGraphContextForConcepts(prop.concepts);
    if (tpl) {
      return {
        id: tpl.id,
        objective_id: prop.objective_id || `obj_${prop.id}`,
        proposition_id: prop.id,
        proposition_statement: prop.statement,
        concept_ids: prop.concepts.slice(),
        qtype: prop.qtype,
        qtype_label: tpl.qtype_label,
        prompt: tpl.prompt,
        hint: tpl.hint,
        citation: citationCopy,
        graph_context: graphContext,
        presets: tpl.presets.map((p) => ({ ...p })),
        evaluate: function (text) {
          return tpl.evaluate(text, citationCopy);
        }
      };
    }
    return {
      id: `q_${prop.id}`,
      objective_id: prop.objective_id || `obj_${prop.id}`,
      proposition_id: prop.id,
      proposition_statement: prop.statement,
      concept_ids: prop.concepts.slice(),
      qtype: prop.qtype,
      qtype_label: QTYPE_SIMPLE[prop.qtype] || '主动回忆',
      prompt: `请用自己的话解释：${prop.title}的核心原理或适用条件是什么？`,
      hint: '思考方向：回忆这个知识点里的关键条件和前因后果。',
      citation: citationCopy,
      graph_context: graphContext,
      presets: [],
      evaluate: function (text) {
        const overlap = text.trim().length >= 12;
        return {
          verdict: overlap ? 'partially_correct' : 'incorrect',
          support_status: 'supported',
          reason: overlap ? '已结合核心概念作答，可以对照下面参考要点查查有没有漏掉细节。' : '写得还比较简短，可以再展开说说具体原因或条件。',
          error_point: overlap ? '建议核对是否覆盖全部关键条件' : '缺少原因与条件展开',
          correct_direction: prop.statement,
          citations: [citationCopy]
        };
      }
    };
  }

  function rebuildPracticeSession(resetAnswers) {
    const confirmedMustCheck = state.propositions.filter((p) =>
      p.evidence_type === 'explicit' && p.review_status === 'approved' && p.is_must_check && verifyCitation(p.citation)
    );
    const questions = confirmedMustCheck.map(buildQuestionFromProp);
    state.session = {
      questions,
      frozenObjectiveIds: confirmedMustCheck.map((p) => p.objective_id || `obj_${p.id}`),
      graphVersionAtGen: currentGraphVerStr()
    };
    if (resetAnswers) {
      state.drafts = {};
      state.evaluations = {};
      state.currentQIndex = 0;
      state.showPayloadQId = null;
      state.showJsonQId = null;
      state.activeBoundaryDemo = null;
    } else if (state.currentQIndex >= questions.length) {
      state.currentQIndex = Math.max(0, questions.length - 1);
    }
    updateProvenanceBadges();
  }

  function getReviewQueueItems() {
    const items = [];
    state.session.questions.forEach((q, idx) => {
      const ev = state.evaluations[q.id];
      if (!ev) return;
      if (ev.status !== 'correct') items.push({ q, idx, ev });
    });
    return items;
  }

  function updateProvenanceBadges() {
    const ver = currentGraphVerStr();
    const mdHash = shortHash(state.sources[0] ? state.sources[0].hash : '');
    document.getElementById('railGraphVer').textContent = ver;
    document.getElementById('topbarProvenance').textContent = `sha256:${mdHash.slice(0, 6)} · ${ver}`;

    const totalQ = state.session.questions.length;
    const doneQ = state.session.questions.filter((q) => Boolean(state.evaluations[q.id])).length;
    document.getElementById('navBadgePractice').textContent = `${doneQ}/${totalQ}`;

    const mustCheckCount = state.propositions.filter((p) => p.review_status === 'approved' && p.is_must_check).length;
    document.getElementById('navBadgeConfirm').textContent = `${mustCheckCount} 个`;

    const okDocs = state.sources.filter((s) => s.quality === 'ok').length;
    document.getElementById('navBadgeUnits').textContent = state.defenseMode ? `${state.units.length} 单元` : `${okDocs} 份`;

    const reviewCount = getReviewQueueItems().length + (state.simulateBatchGap ? 1 : 0);
    document.getElementById('navBadgeReview').textContent = String(reviewCount);

    const explicitProps = state.propositions.filter((p) => p.evidence_type === 'explicit').length;
    const tabProps = document.getElementById('tabCountProps');
    if (tabProps) tabProps.textContent = String(state.defenseMode ? state.propositions.length : explicitProps);
    const tabDis = document.getElementById('tabCountDisambig');
    if (tabDis) tabDis.textContent = String(state.disambigs.length);
  }

  // ===========================
  // RIGHT ORIGINAL COURSE NOTES DRAWER
  // ===========================
  function setSourcePaneVisible(open) {
    state.sourceOpen = open;
    const shell = document.getElementById('appShell');
    const pane = document.getElementById('sourcePane');
    const btn = document.getElementById('toggleSourceBtn');
    const backdrop = document.getElementById('drawerBackdrop');

    if (window.innerWidth > 1220) {
      shell.classList.toggle('source-collapsed', !open);
      pane.classList.remove('drawer-open');
    } else {
      shell.classList.remove('source-collapsed');
      pane.classList.toggle('drawer-open', open);
      if (open) {
        document.getElementById('navRail').classList.remove('drawer-open');
        backdrop.classList.add('open');
        const closeBtn = document.getElementById('closeSourceBtn');
        if (closeBtn) closeBtn.focus();
      } else {
        backdrop.classList.remove('open');
      }
    }
    btn.classList.toggle('active', open);
    btn.setAttribute('aria-expanded', String(open));
  }

  function renderSourcePane() {
    const body = document.getElementById('sourcePaneBody');
    const bar = document.getElementById('spanVerifierBar');
    const q = state.sourceFilter.trim();

    if (state.activeAnchor) {
      const a = state.activeAnchor;
      const check = verifyCitationDetailed(a);
      const u = getUnitById(a.unit_id);
      if (check.ok) {
        bar.style.background = 'var(--evidence-wash)';
        bar.style.borderColor = 'var(--evidence-border)';
        bar.style.color = 'var(--evidence-ink)';
        bar.innerHTML = state.defenseMode
          ? `<span>已定位 <strong class="mono">${escapeHtml(a.unit_id)} [${a.char_span[0]}, ${a.char_span[1]})</strong></span><span class="mono">区间与版本校验 ✓</span>`
          : `<span>已定位到 <strong>${escapeHtml(u ? u.locator : a.unit_id)}</strong></span><span>原话已高亮 ✓</span>`;
      } else {
        bar.style.background = 'var(--verdict-wrong-bg)';
        bar.style.borderColor = 'var(--verdict-wrong-border)';
        bar.style.color = 'var(--verdict-wrong-ink)';
        bar.innerHTML = `<span>${escapeHtml(check.detail)}</span><span class="mono">未通过核验</span>`;
      }
    } else {
      bar.style.background = 'var(--bg-subtle)';
      bar.style.borderColor = 'var(--border-hairline)';
      bar.style.color = 'var(--ink-secondary)';
      bar.innerHTML = state.defenseMode
        ? `<span>作答提交或点击引用徽标后，自动定位 <span class="mono">char_span</span></span>`
        : `<span>点批注里的“在原笔记中高亮”，这里会自动翻到对应段落</span>`;
    }

    const filtered = state.units.filter((u) => {
      if (!q) return true;
      return u.content.includes(q) || u.heading.includes(q) || u.unit_id.includes(q) || u.locator.includes(q);
    });

    if (!filtered.length) {
      body.innerHTML = `<div class="alert-inline alert-info">笔记里没有找到包含“${escapeHtml(q)}”的内容。</div>`;
      return;
    }

    body.innerHTML = filtered.map((u) => {
      const isAnchored = state.activeAnchor && state.activeAnchor.unit_id === u.unit_id && verifyCitation(state.activeAnchor);
      let renderedText = escapeHtml(u.content);
      if (isAnchored) {
        const [start, end] = state.activeAnchor.char_span;
        const pre = escapeHtml(u.content.slice(0, start));
        const mid = escapeHtml(u.content.slice(start, end));
        const post = escapeHtml(u.content.slice(end));
        renderedText = `${pre}<mark class="evidence-mark">${mid}</mark>${post}`;
      }
      const doc = getSourceById(u.doc_id);
      return `
        <article class="unit-block ${isAnchored ? 'active-anchor' : ''}" id="src-unit-${u.unit_id}">
          <div class="unit-meta-row">
            <span class="unit-locator" style="font-weight:600;color:var(--primary);">${escapeHtml(u.locator)}</span>
            <span class="unit-id-tag defense-only">${escapeHtml(u.unit_id)}</span>
          </div>
          <div class="unit-heading">${escapeHtml(u.heading)}</div>
          <p class="unit-text">${renderedText}</p>
          <div class="unit-meta-row defense-only" style="margin-top:8px;margin-bottom:0;">
            <span class="unit-locator mono" title="完整 SHA-256：${doc ? escapeHtml(doc.hash) : ''}">${doc ? escapeHtml(doc.format) : 'Markdown'} · len=${u.content.length}</span>
            ${isAnchored ? `<span class="chip chip-inferred mono">[${state.activeAnchor.char_span[0]}, ${state.activeAnchor.char_span[1]})</span>` : ''}
          </div>
        </article>
      `;
    }).join('');
  }

  function anchorEvidence(citation, openPane) {
    if (!citation) return;
    state.activeAnchor = citation;
    state.sourceFilter = '';
    document.getElementById('sourceFilterInput').value = '';
    if (openPane !== false) setSourcePaneVisible(true);
    renderSourcePane();

    requestAnimationFrame(() => {
      const target = document.getElementById(`src-unit-${citation.unit_id}`);
      if (target) {
        target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      }
    });
  }

  // ===========================
  // VIEW SWITCHING & OFFLINE BOUNDARY
  // ===========================
  function setConfirmTab(tabName) {
    state.confirmTab = tabName;
    document.querySelectorAll('[data-confirm-tab]').forEach((t) => {
      const active = t.dataset.confirmTab === tabName;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    });
  }

  function switchView(view) {
    state.activeView = view;
    document.querySelectorAll('.nav-item').forEach((btn) => {
      const active = btn.dataset.view === view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${view}`);
    });
    document.getElementById('topbarTitle').textContent = VIEW_TITLES[view] || '知返 EchoNote';

    document.getElementById('navRail').classList.remove('drawer-open');
    if (window.innerWidth <= 900) {
      document.getElementById('drawerBackdrop').classList.remove('open');
    }

    if (view === 'practice') renderPractice();
    if (view === 'confirm') renderConfirm();
    if (view === 'ingest') renderIngest();
    if (view === 'review') renderReview();
    if (view === 'history') renderHistory();
  }

  function setOfflineMode(offline) {
    state.offline = offline;
    const dot = document.getElementById('runtimeDot');
    const label = document.getElementById('runtimeLabel');
    const btn = document.getElementById('toggleOfflineBtn');
    const note = document.getElementById('runtimeNote');
    const banner = document.getElementById('offlineBanner');

    dot.classList.toggle('offline', offline);
    label.textContent = offline ? '本地断网模式' : 'API 在线模式';
    btn.textContent = offline ? '恢复在线' : '模拟断网';
    note.textContent = offline
      ? '已断开外部模型 API：本地索引检索与历史回放仍可用；新判答与 AI 抽取已禁用。'
      : '原件、本地索引与历史保存在本机；判答与抽取会向模型接口发送必要片段与作答。';
    banner.classList.toggle('visible', offline);

    const mdBtn = document.getElementById('simMdIngestBtn');
    if (mdBtn) {
      mdBtn.disabled = offline;
      mdBtn.textContent = offline ? '断网状态下暂不可导入抽取' : '导入补充笔记（管程.md）';
    }
    const l06Btn = document.getElementById('runL06DemoBtn');
    const l09Btn = document.getElementById('runL09DemoBtn');
    if (l06Btn) l06Btn.disabled = offline;
    if (l09Btn) l09Btn.disabled = offline;

    if (state.activeView === 'practice') renderPractice();
    if (state.activeView === 'ingest') renderIngest();
    showToast(offline ? '已切换至本地断网模式：本地搜索与历史回看仍可用' : '已恢复在线模式');
  }

  // ===========================
  // STAGE 1: ACTIVE RECALL PRACTICE
  // ===========================
  function renderPractice() {
    const qList = state.session.questions;
    const isStale = state.session.graphVersionAtGen !== currentGraphVerStr();

    const staleAlert = document.getElementById('staleGraphAlert');
    if (staleAlert) {
      staleAlert.style.display = isStale ? 'flex' : 'none';
      if (isStale) {
        document.getElementById('staleOldVer').textContent = state.session.graphVersionAtGen;
        document.getElementById('staleNewVer').textContent = currentGraphVerStr();
      }
    }

    const denom = state.session.frozenObjectiveIds.length + (state.simulateBatchGap ? 1 : 0);
    const doneCount = qList.filter((item) => Boolean(state.evaluations[item.id])).length;
    const covEl = document.getElementById('coverageDisplay');
    const progEl = document.getElementById('progressDisplay');
    const batchChip = document.getElementById('batchChip');

    if (denom === 0) {
      covEl.textContent = '未设置';
      progEl.textContent = '还没选复习重点';
      batchChip.textContent = '当前无已确认必检目标';
    } else {
      const pctVal = (qList.length / denom) * 100;
      const pctStr = Number.isInteger(pctVal) ? `${pctVal}%` : `${pctVal.toFixed(1)}%`;
      covEl.textContent = `${qList.length} / ${denom} (${pctStr})`;
      progEl.textContent = `已完成 ${doneCount} / ${qList.length} 题`;
      batchChip.textContent = state.simulateBatchGap
        ? '批次 1/2 · 存在 1 个未生成目标缺口'
        : `批次 1/1 · 冻结版本 ${state.session.graphVersionAtGen}`;
      const gapRatio = document.getElementById('batchGapRatioText');
      if (gapRatio) gapRatio.textContent = `${qList.length}/${denom} (${pctStr})`;
    }
    document.getElementById('batchGapAlert').style.display = (state.defenseMode && state.simulateBatchGap) ? 'flex' : 'none';

    const stepper = document.getElementById('questionStepper');
    stepper.innerHTML = qList.map((item, idx) => {
      const ev = state.evaluations[item.id];
      const stClass = ev ? `st-${ev.status}` : '';
      const stText = ev ? verdictText(ev.status) : '未作答';
      const isCur = idx === state.currentQIndex;
      const label = state.defenseMode ? `Q${idx + 1}` : `${idx + 1}`;
      return `<button class="q-pill ${stClass} ${isCur ? 'current' : ''}" data-qidx="${idx}" type="button" aria-label="第 ${idx + 1} 题，状态：${escapeHtml(stText)}">${label}</button>`;
    }).join('');

    stepper.querySelectorAll('.q-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const curQ = qList[state.currentQIndex];
        const ta = document.getElementById('answerTextarea');
        if (curQ && ta && !state.evaluations[curQ.id]) {
          state.drafts[curQ.id] = { ...(state.drafts[curQ.id] || { usedHint: false }), text: ta.value };
        }
        state.currentQIndex = Number(btn.dataset.qidx);
        state.showPayloadQId = null;
        state.showJsonQId = null;
        renderPractice();
      });
    });

    const card = document.getElementById('practiceCard');
    if (!qList.length) {
      card.innerHTML = `
        <div class="alert-inline alert-warn" style="margin-top:0;">
          <div>
            <strong>还没有勾选要自测的重点：</strong>
            先去“确认重点”里勾几个想复习的知识点，就能自动生成今天的自测题。
            <button class="btn btn-primary btn-sm" id="goConfirmEmptyBtn" type="button" style="margin-left:10px;">去挑选重点</button>
          </div>
        </div>
      `;
      document.getElementById('goConfirmEmptyBtn').addEventListener('click', () => switchView('confirm'));
      renderBoundaryDemo();
      return;
    }

    const q = qList[state.currentQIndex];
    const ev = state.evaluations[q.id];
    const draft = state.drafts[q.id] || { text: '', usedHint: false };
    const isEvaluated = Boolean(ev);
    const currentText = isEvaluated ? ev.text : draft.text;
    const usedHint = isEvaluated ? ev.usedHint : draft.usedHint;

    const sanitizedPayload = JSON.stringify({
      note: '前端原型模拟接口契约（正式部署由后端拦截，提交前不下发 reference_points）',
      endpoint: `GET /api/sessions/current/questions/${q.id}`,
      question_id: q.id,
      objective_id: q.objective_id,
      proposition_id: q.proposition_id,
      graph_version: state.session.graphVersionAtGen,
      qtype: q.qtype,
      prompt: q.prompt,
      reference_points: '<< OMITTED_IN_PRE_SUBMIT_RESPONSE >>',
      verdict: null
    }, null, 2);

    card.innerHTML = `
      <div class="sheet-head">
        <div class="prop-btn-group">
          <span class="chip chip-primary">第 ${state.currentQIndex + 1} 题 · ${escapeHtml(QTYPE_SIMPLE[q.qtype] || q.qtype_label)}</span>
          <span class="chip chip-neutral mono defense-only">${escapeHtml(q.id.toUpperCase())} · ${escapeHtml(q.objective_id)} · ${escapeHtml(q.proposition_id)}</span>
          ${usedHint ? '<span class="chip chip-inferred">已看思路提示</span>' : ''}
        </div>
        <span class="unit-locator mono defense-only">图谱上下文：${escapeHtml(q.graph_context.join(' | '))}</span>
      </div>

      <p class="question-prompt">${escapeHtml(q.prompt)}</p>

      ${!isEvaluated ? `
        <div class="sealed-notice">
          <span>${state.defenseMode
            ? '<strong>先作答再看参考（L10 契约演示）：</strong>正式版由服务端延迟下发参考要点；本原型用前端闭包模拟提交后再解锁。'
            : '提交后才会显示参考要点和原笔记出处，用自己的话说就行，不用逐字背书。'}</span>
          <button class="btn btn-secondary btn-sm defense-only" id="togglePayloadBtn" type="button" aria-expanded="${state.showPayloadQId === q.id}">
            ${state.showPayloadQId === q.id ? '收起模拟报文' : '查看延迟下发接口契约'}
          </button>
        </div>
        ${(state.defenseMode && state.showPayloadQId === q.id) ? `<pre class="payload-pre">${escapeHtml(sanitizedPayload)}</pre>` : ''}
      ` : ''}

      ${usedHint ? `<div class="hint-box"><strong>小提示（只给思路，不剧透答案）：</strong>${escapeHtml(q.hint.replace(/^思考方向：/, ''))}</div>` : ''}

      <label for="answerTextarea" class="metric-label" style="display:block;margin-top:12px;">
        写下你的理解：
      </label>
      <textarea
        id="answerTextarea"
        class="answer-textarea"
        placeholder="试着用自己的话解释一下……（不想打字也可以点下面快捷示例体验批改效果）"
        ${isEvaluated ? 'readonly' : ''}
      >${escapeHtml(currentText)}</textarea>

      ${!isEvaluated ? `
        ${q.presets.length ? `
          <div class="preset-strip" aria-label="快捷试答示例">
            <span class="unit-locator" style="align-self:center;">懒得打字？点一个试试批改效果：</span>
            ${q.presets.map((p, i) => `
              <button class="preset-chip" data-preset="${i}" type="button">
                <span>${escapeHtml(state.defenseMode ? p.label : p.label.replace(/^示例 [A-C] · /, ''))}</span>
                <span style="color:var(--primary);font-weight:600;">${escapeHtml(state.defenseMode ? p.tag : (PRESET_SHORT_TAGS[p.expected] || '试试'))}</span>
              </button>
            `).join('')}
          </div>
        ` : ''}

        <div class="answer-actions">
          <div class="prop-btn-group">
            <button class="btn btn-secondary btn-sm" id="hintBtn" type="button" ${usedHint ? 'disabled' : ''}>
              ${usedHint ? '已看过提示' : '给点思路提示'}
            </button>
            <button class="btn btn-secondary btn-sm" id="skipBtn" type="button">先跳过</button>
          </div>
          <button class="btn btn-primary" id="submitAnswerBtn" type="button" ${state.offline ? 'disabled' : ''}>
            ${state.offline ? '当前断网，暂不可批改' : (state.defenseMode ? '提交作答并运行四道批注校验' : '交卷看批注')}
          </button>
        </div>
      ` : renderVerdictHtml(q, ev)}
    `;

    const payloadBtn = document.getElementById('togglePayloadBtn');
    if (payloadBtn) {
      payloadBtn.addEventListener('click', () => {
        state.showPayloadQId = state.showPayloadQId === q.id ? null : q.id;
        renderPractice();
      });
    }

    card.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.preset);
        const ta = document.getElementById('answerTextarea');
        ta.value = q.presets[idx].text;
        state.drafts[q.id] = { ...(state.drafts[q.id] || { usedHint: false }), text: ta.value };
        ta.focus();
      });
    });

    const hintBtn = document.getElementById('hintBtn');
    if (hintBtn) {
      hintBtn.addEventListener('click', () => {
        const ta = document.getElementById('answerTextarea');
        state.drafts[q.id] = { text: ta.value, usedHint: true };
        renderPractice();
      });
    }

    const skipBtn = document.getElementById('skipBtn');
    if (skipBtn) {
      skipBtn.addEventListener('click', () => {
        const ta = document.getElementById('answerTextarea');
        const citCheck = verifyCitationDetailed(q.citation);
        state.evaluations[q.id] = {
          text: ta.value,
          usedHint,
          status: 'skipped',
          result: {
            verdict: 'skipped',
            reason: '你先跳过了这道题，已帮你放进“薄弱复盘”清单，不会算作答错。',
            error_point: '',
            correct_direction: '可以先看看下面的参考要点和笔记原话，回头再重新默写一遍。',
            citations: citCheck.ok ? [q.citation] : [],
            support_status: 'n/a'
          },
          gates: [
            { name: '① 结构与身份', status: 'skipped', detail: '已跳过' },
            { name: '② 引用存在性', status: citCheck.ok ? 'pass' : 'fail', detail: citCheck.detail },
            { name: '③ 判定完整性', status: 'skipped', detail: '未判答' },
            { name: '④ 证据支持性', status: 'skipped', detail: '未判答' }
          ],
          timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false })
        };
        delete state.drafts[q.id];
        updateProvenanceBadges();
        renderPractice();
        showToast('已跳过本题并加入待复习清单');
      });
    }

    const submitBtn = document.getElementById('submitAnswerBtn');
    if (submitBtn) {
      submitBtn.addEventListener('click', () => {
        const ta = document.getElementById('answerTextarea');
        const text = ta.value.trim();
        if (!text) {
          showToast('先写两句你的理解，或者点下方示例一键试试');
          ta.focus();
          return;
        }
        runFourGateEvaluation(q, text, usedHint);
      });
    }

    const retryBtn = document.getElementById('retryQBtn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        const prevHint = state.evaluations[q.id] ? state.evaluations[q.id].usedHint : false;
        delete state.evaluations[q.id];
        state.drafts[q.id] = { text: '', usedHint: prevHint };
        updateProvenanceBadges();
        renderPractice();
      });
    }

    const nextQBtn = document.getElementById('nextQBtn');
    if (nextQBtn) {
      nextQBtn.addEventListener('click', () => {
        if (state.currentQIndex < qList.length - 1) {
          state.currentQIndex += 1;
          renderPractice();
        } else {
          switchView('review');
        }
      });
    }

    const toggleJsonBtn = document.getElementById('toggleJsonBtn');
    if (toggleJsonBtn) {
      toggleJsonBtn.addEventListener('click', () => {
        state.showJsonQId = state.showJsonQId === q.id ? null : q.id;
        renderPractice();
      });
    }

    card.querySelectorAll('.cite-anchor[data-cite-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.citeIdx);
        const cit = (ev.result.citations && ev.result.citations[idx]) || q.citation;
        anchorEvidence(cit, true);
      });
    });

    renderBoundaryDemo();
  }

  function verifyFourGates(q, evalRes) {
    const validVerdicts = ['correct', 'partially_correct', 'incorrect', 'unanswerable'];
    const gate1Ok = Boolean(
      q.id && q.proposition_id && state.session.graphVersionAtGen &&
      validVerdicts.includes(evalRes.verdict) && typeof evalRes.reason === 'string'
    );
    const gate1 = {
      name: '① 结构与身份',
      status: gate1Ok ? 'pass' : 'fail',
      detail: gate1Ok ? `${q.id}/${q.proposition_id} · ${state.session.graphVersionAtGen}` : '字段或身份不匹配'
    };

    if (!gate1Ok) {
      return {
        finalResult: {
          ...evalRes,
          verdict: 'unanswerable',
          reject_code: 'schema_invalid',
          support_status: 'uncertain',
          reason: '系统自检未通过，已转为“暂时没法判”，不计为答错。'
        },
        gates: [
          gate1,
          { name: '② 引用存在性', status: 'skipped', detail: '前置拦截' },
          { name: '③ 判定完整性', status: 'skipped', detail: '前置拦截' },
          { name: '④ 证据支持性', status: 'skipped', detail: '前置拦截' }
        ]
      };
    }

    const cits = Array.isArray(evalRes.citations) ? evalRes.citations : [];
    const citChecks = cits.map(verifyCitationDetailed);
    const gate2Ok = evalRes.verdict === 'unanswerable'
      ? (cits.length === 0 ? false : citChecks.every((c) => c.ok))
      : (cits.length > 0 && citChecks.every((c) => c.ok));

    const gate2 = {
      name: '② 引用存在性',
      status: gate2Ok ? 'pass' : 'fail',
      detail: gate2Ok
        ? citChecks[0].detail
        : (citChecks.find((c) => !c.ok)?.detail || '材料无匹配证据')
    };

    if (!gate2Ok) {
      return {
        finalResult: {
          ...evalRes,
          verdict: 'unanswerable',
          reject_code: cits.length ? 'citation_invalid' : (evalRes.reject_code || 'evidence_absent'),
          support_status: 'uncertain',
          citations: [],
          reason: cits.length
            ? `引用校验未通过（${gate2.detail}），系统拒绝输出确定性判定。`
            : evalRes.reason
        },
        gates: [
          gate1,
          gate2,
          { name: '③ 判定完整性', status: 'skipped', detail: '拒判保护触发' },
          { name: '④ 证据支持性', status: 'skipped', detail: '不输出确定性判定' }
        ]
      };
    }

    const needsCorrection = evalRes.verdict === 'partially_correct' || evalRes.verdict === 'incorrect';
    const gate3Ok = Boolean(
      evalRes.reason.trim().length > 0 &&
      (!needsCorrection || (evalRes.error_point && evalRes.error_point.trim().length > 0 && evalRes.correct_direction && evalRes.correct_direction.trim().length > 0))
    );
    const gate3 = {
      name: '③ 判定完整性',
      status: gate3Ok ? 'pass' : 'fail',
      detail: gate3Ok ? '理由、偏差点与修正方向完整' : '缺少错误点或修正方向'
    };

    if (!gate3Ok) {
      return {
        finalResult: {
          ...evalRes,
          verdict: 'unanswerable',
          reject_code: 'incomplete_annotation',
          support_status: 'uncertain',
          reason: '批注内容不完整，系统已自动拦截。'
        },
        gates: [gate1, gate2, gate3, { name: '④ 证据支持性', status: 'skipped', detail: '前置拦截' }]
      };
    }

    const gate4Ok = evalRes.support_status === 'supported';
    const gate4 = {
      name: '④ 证据支持性',
      status: gate4Ok ? 'pass' : 'fail',
      detail: gate4Ok ? 'support_status: supported' : `${evalRes.support_status || 'uncertain'} · 已拦截`
    };

    if (!gate4Ok) {
      return {
        finalResult: {
          ...evalRes,
          verdict: 'unanswerable',
          reject_code: evalRes.reject_code || 'support_uncertain'
        },
        gates: [gate1, gate2, gate3, gate4]
      };
    }

    return { finalResult: evalRes, gates: [gate1, gate2, gate3, gate4] };
  }

  function runFourGateEvaluation(q, text, usedHint) {
    const rawEval = q.evaluate(text);
    const { finalResult, gates } = verifyFourGates(q, rawEval);

    state.evaluations[q.id] = {
      text,
      usedHint,
      status: finalResult.verdict,
      result: finalResult,
      gates,
      timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false })
    };
    delete state.drafts[q.id];

    updateProvenanceBadges();
    renderPractice();

    // Auto-highlight in source pane ONLY if the pane is already open (respecting uncluttered default)
    if (state.sourceOpen && finalResult.citations && finalResult.citations.length > 0) {
      anchorEvidence(finalResult.citations[0], true);
    }

    showToast(`批注已生成：${verdictText(finalResult.verdict)}`);
  }

  function renderVerdictHtml(q, ev) {
    const res = ev.result;
    const meta = VERDICT_META[ev.status] || VERDICT_META.unanswerable;
    const isUnanswerable = ev.status === 'unanswerable';
    const refPoints = D.getSealedReference(q.proposition_id, q.proposition_statement);
    const primaryCit = (res.citations && res.citations[0]) || null;
    const primaryUnit = primaryCit ? getUnitById(primaryCit.unit_id) : null;

    const payloadJson = JSON.stringify({
      answer_id: `a_${q.id}`,
      question_id: q.id,
      proposition_id: q.proposition_id,
      graph_version: state.session.graphVersionAtGen,
      used_hint: ev.usedHint,
      verdict: res.verdict,
      citations: (res.citations || []).map((c) => ({
        unit_id: c.unit_id,
        doc_id: c.doc_id,
        doc_hash_prefix: shortHash(c.doc_hash),
        quote: c.quote,
        char_span: c.char_span
      })),
      reason: res.reason,
      error_point: res.error_point || null,
      correct_direction: res.correct_direction,
      support_status: res.support_status
    }, null, 2);

    return `
      <div class="gate-strip defense-only" aria-label="四道批注校验闸门结果">
        ${ev.gates.map((g) => `
          <div class="gate-step ${g.status}">
            <span class="gate-name">${escapeHtml(g.name)}</span>
            <span class="gate-status">${escapeHtml(g.detail)}</span>
          </div>
        `).join('')}
      </div>

      <div class="verdict-panel v-${escapeHtml(ev.status)}">
        <div class="sheet-head" style="margin-bottom:10px;">
          <div class="prop-btn-group">
            <span class="chip ${meta.chipClass}">${escapeHtml(verdictText(ev.status))}</span>
            ${ev.usedHint ? '<span class="chip chip-inferred">看提示后作答</span>' : ''}
            ${(state.defenseMode && res.reject_code) ? `<span class="chip chip-neutral mono">${escapeHtml(res.reject_code)}</span>` : ''}
          </div>
          <div class="prop-btn-group">
            ${(res.citations || []).map((c, idx) => `
              <button class="cite-anchor" data-cite-idx="${idx}" type="button" title="点击在右侧高亮原笔记出处">
                <span>${state.defenseMode
                  ? `锚定原文 ${escapeHtml(c.unit_id)} [${c.char_span[0]}, ${c.char_span[1]})`
                  : `在原笔记中高亮原话${primaryUnit ? `（${escapeHtml(primaryUnit.locator)}）` : ''}`}</span>
              </button>
            `).join('')}
          </div>
        </div>

        <p style="font-size:0.92rem;color:var(--ink-primary);line-height:1.65;">${escapeHtml(res.reason)}</p>

        ${primaryCit ? `
          <div class="prop-quote" style="margin-top:10px;">
            <span><strong>笔记原话：</strong>“${escapeHtml(primaryCit.quote)}”</span>
          </div>
        ` : ''}

        ${(state.defenseMode && res.raw_intercept) ? `
          <div class="alert-inline alert-warn" style="margin-top:10px;">
            <div><strong>原始拦截日志：</strong><span class="mono">${escapeHtml(res.raw_intercept)}</span></div>
          </div>
        ` : ''}

        ${(res.error_point || res.correct_direction) ? `
          <div class="verdict-grid">
            ${res.error_point ? `
              <div class="verdict-detail-box">
                <div class="verdict-detail-label">哪里偏了 / 漏了什么</div>
                <div>${escapeHtml(res.error_point)}</div>
              </div>
            ` : ''}
            <div class="verdict-detail-box" ${!res.error_point ? 'style="grid-column:1 / -1;"' : ''}>
              <div class="verdict-detail-label">${isUnanswerable ? '说明' : '怎么记住 / 怎么改'}</div>
              <div>${escapeHtml(res.correct_direction)}</div>
            </div>
          </div>
        ` : ''}

        ${!(isUnanswerable && res.reject_code === 'evidence_absent') ? `
          <div class="ref-points-list">
            <div class="verdict-detail-label">参考要点（对照你的笔记整理）</div>
            <ul>
              ${refPoints.map((pt) => `<li>${escapeHtml(pt)}</li>`).join('')}
            </ul>
          </div>
        ` : `
          <div class="ref-points-list">
            <div class="verdict-detail-label">原笔记未覆盖</div>
            <p style="font-size:0.84rem;color:var(--ink-muted);margin-top:4px;">你上传的笔记里没有提到这块内容，为了不误导你，系统不会瞎编标准答案。</p>
          </div>
        `}

        <div class="answer-actions" style="margin-top:14px;">
          <div class="prop-btn-group">
            <button class="btn btn-secondary btn-sm" id="retryQBtn" type="button">重答这题</button>
            <button class="btn btn-secondary btn-sm defense-only" id="toggleJsonBtn" type="button" aria-expanded="${state.showJsonQId === q.id}">
              ${state.showJsonQId === q.id ? '收起判答 JSON' : '查看判答记录 JSON'}
            </button>
          </div>
          <button class="btn btn-primary btn-sm" id="nextQBtn" type="button">
            ${state.currentQIndex < state.session.questions.length - 1 ? '下一题' : '查看本次复盘'}
          </button>
        </div>

        ${(state.defenseMode && state.showJsonQId === q.id) ? `<pre class="payload-pre" style="margin-top:10px;">${escapeHtml(payloadJson)}</pre>` : ''}
      </div>
    `;
  }

  function renderBoundaryDemo() {
    const out = document.getElementById('boundaryDemoOutput');
    if (!out) return;
    if (!state.defenseMode || !state.activeBoundaryDemo) {
      out.innerHTML = '';
      return;
    }
    const demo = D.BOUNDARY_DEMOS[state.activeBoundaryDemo];
    const mockQ = { id: demo.code, proposition_id: demo.code === 'L09' ? 'p01' : 'none' };
    const { finalResult, gates } = verifyFourGates(mockQ, demo.result);

    out.innerHTML = `
      <div class="verdict-panel v-unanswerable" style="margin-top:12px;">
        <div class="sheet-head" style="margin-bottom:8px;">
          <div class="prop-btn-group">
            <span class="chip chip-verdict-unanswerable">无法判定（灰色）</span>
            <span class="chip chip-neutral mono">${escapeHtml(demo.title)}</span>
          </div>
          <button class="btn btn-secondary btn-sm" id="closeBoundaryDemoBtn" type="button">收起演示</button>
        </div>
        <p style="font-size:0.86rem;color:var(--ink-secondary);"><strong>测试问句：</strong>${escapeHtml(demo.sample_question)}</p>
        ${demo.simulated_bad_draft ? `<p style="font-size:0.84rem;color:var(--verdict-wrong-ink);margin-top:4px;"><strong>模拟故障初判：</strong>${escapeHtml(demo.simulated_bad_draft)}</p>` : ''}
        <div class="gate-strip" style="margin-top:10px;">
          ${gates.map((g) => `
            <div class="gate-step ${g.status}">
              <span class="gate-name">${escapeHtml(g.name)}</span>
              <span class="gate-status">${escapeHtml(g.detail)}</span>
            </div>
          `).join('')}
        </div>
        <p style="font-size:0.88rem;color:var(--ink-primary);margin-top:10px;">${escapeHtml(finalResult.reason)}</p>
        <div class="alert-inline alert-warn" style="margin-top:8px;">
          <div><strong>保留原始拦截日志：</strong><span class="mono">${escapeHtml(finalResult.raw_intercept)}</span></div>
        </div>
        ${finalResult.citations && finalResult.citations.length ? `
          <div style="margin-top:10px;">
            <button class="cite-anchor" id="anchorBoundaryCitBtn" type="button">
              锚定原文核对 ${escapeHtml(finalResult.citations[0].unit_id)} [${finalResult.citations[0].char_span[0]}, ${finalResult.citations[0].char_span[1]})
            </button>
          </div>
        ` : ''}
      </div>
    `;

    document.getElementById('closeBoundaryDemoBtn').addEventListener('click', () => {
      state.activeBoundaryDemo = null;
      renderBoundaryDemo();
    });
    const anchorBtn = document.getElementById('anchorBoundaryCitBtn');
    if (anchorBtn && finalResult.citations[0]) {
      anchorBtn.addEventListener('click', () => anchorEvidence(finalResult.citations[0], true));
    }
  }

  // ===========================
  // STAGE 2: CONFIRM KEY POINTS & CONCEPT MAP
  // ===========================
  function renderConfirm() {
    const approved = state.propositions.filter((p) => p.review_status === 'approved');
    const mustCheck = approved.filter((p) => p.is_must_check);
    const isolated = state.propositions.filter((p) => p.evidence_type !== 'explicit');
    const leaked = state.propositions.filter((p) => (p.evidence_type !== 'explicit' || p.review_status !== 'approved') && p.is_must_check);

    document.getElementById('confirmMetrics').innerHTML = `
      <div class="metric-cell">
        <div class="metric-label">已确认必检目标</div>
        <div class="metric-value">${mustCheck.length}</div>
        <div class="metric-sub">已确认命题共 ${approved.length} / ${state.propositions.length} 条</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">概念与可用关系</div>
        <div class="metric-value">${state.concepts.length} 概念 · ${state.relations.filter((r) => r.review_status === 'approved').length} 边</div>
        <div class="metric-sub">候选未确认边 ${state.relations.filter((r) => r.review_status !== 'approved').length} 条</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">未确认内容进入必检数</div>
        <div class="metric-value" style="color:var(--verdict-correct-ink);">${leaked.length}</div>
        <div class="metric-sub">已隔离 ${isolated.length} 条 inferred/guessed</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">当前图谱版本</div>
        <div class="metric-value mono">${escapeHtml(currentGraphVerStr())}</div>
        <div class="metric-sub">变动后须重新生成同步至练习</div>
      </div>
    `;

    setConfirmTab(state.confirmTab);
    document.getElementById('confirmTabPropositions').style.display = state.confirmTab === 'propositions' ? 'block' : 'none';
    document.getElementById('confirmTabGraph').style.display = state.confirmTab === 'graph' ? 'block' : 'none';
    document.getElementById('confirmTabDisambig').style.display = state.confirmTab === 'disambig' ? 'block' : 'none';

    if (state.confirmTab === 'propositions') renderPropositionsList();
    if (state.confirmTab === 'graph') renderConfirmGraph();
    if (state.confirmTab === 'disambig') renderDisambigList();
  }

  function renderPropositionItem(p) {
    const isExplicit = p.evidence_type === 'explicit';
    const citCheck = verifyCitationDetailed(p.citation);
    const isEditing = state.editingPropId === p.id;
    const u = getUnitById(p.citation.unit_id);
    const evChipClass = p.evidence_type === 'explicit' ? 'chip-explicit' : (p.evidence_type === 'inferred' ? 'chip-inferred' : 'chip-guessed');
    const statusLabels = state.defenseMode
      ? { approved: '已人工确认 approved', validated: '待二次确认 validated', candidate: '待确认 candidate', rejected: '已隔离/否决 rejected' }
      : { approved: '已确认', validated: '待确认', candidate: 'AI 推测（已过滤）', rejected: '已停用' };

    return `
      <article class="prop-row ${!isExplicit ? 'isolated' : ''}">
        <div class="prop-row-head">
          <div>
            <div class="prop-title">${escapeHtml(p.title)}</div>
            <p class="prop-statement">${escapeHtml(p.statement)}</p>
          </div>
          <div class="prop-btn-group">
            <span class="chip chip-neutral">${escapeHtml(state.defenseMode ? `${p.id} · ${QTYPE_DEFENSE[p.qtype]}` : QTYPE_SIMPLE[p.qtype])}</span>
            <span class="chip ${evChipClass} mono defense-only">${escapeHtml(p.evidence_type)}</span>
            <span class="chip chip-primary">${escapeHtml(statusLabels[p.review_status])}</span>
          </div>
        </div>

        <div class="prop-quote">
          <span>“${escapeHtml(p.citation.quote)}”</span>
          ${p.citation.unit_id ? `
            <button class="cite-anchor ${citCheck.ok ? '' : 'invalid'}" data-anchor-prop="${escapeHtml(p.id)}" type="button">
              ${citCheck.ok
                ? (state.defenseMode ? `${escapeHtml(p.citation.unit_id)} [${p.citation.char_span[0]}, ${p.citation.char_span[1]}) ✓` : `定位原文（${escapeHtml(u ? u.locator : p.citation.unit_id)}）`)
                : `${escapeHtml(citCheck.detail)} ✕`}
            </button>
          ` : ''}
        </div>

        ${p.semantic_warning ? `
          <div class="alert-inline alert-warn" style="margin-top:8px;padding:8px 10px;font-size:0.8rem;">
            <span>${escapeHtml(p.semantic_warning)}</span>
          </div>
        ` : ''}

        ${(state.defenseMode && p.isolation_note) ? `
          <div class="alert-inline alert-warn" style="margin-top:8px;padding:8px 10px;font-size:0.79rem;">
            <span>${escapeHtml(p.isolation_note)}</span>
          </div>
        ` : ''}

        ${isEditing ? `
          <div class="inline-editor">
            <label for="editStmt-${p.id}">修改这个考点的要点描述：</label>
            <textarea id="editStmt-${p.id}" class="textarea-field">${escapeHtml(p.statement)}</textarea>
            <div class="prop-btn-group" style="justify-content:space-between;">
              <label for="editUnit-${p.id}">对应的笔记段落：</label>
              <select id="editUnit-${p.id}" class="inline-select">
                ${state.units.map((unit) => `<option value="${escapeHtml(unit.unit_id)}" ${unit.unit_id === p.citation.unit_id ? 'selected' : ''}>${escapeHtml(unit.locator)} · ${escapeHtml(unit.heading)}</option>`).join('')}
              </select>
            </div>
            <label for="editQuote-${p.id}">对应的笔记原话（必须能在所选段落里找到）：</label>
            <textarea id="editQuote-${p.id}" class="textarea-field">${escapeHtml(p.citation.quote)}</textarea>
            <label class="defense-only" style="display:flex;align-items:center;gap:7px;font-weight:500;">
              <input type="checkbox" id="tamperHash-${p.id}" />
              <span>模拟文档版本哈希篡改（测试 Gate ② 版本一致性拦截 L08）</span>
            </label>
            <div class="prop-btn-group">
              <button class="btn btn-primary btn-sm" data-save-prop="${escapeHtml(p.id)}" type="button">${state.defenseMode ? '保存并运行 Gate ② 重校验 (L07/L08)' : '保存修改并核对原话'}</button>
              <button class="btn btn-secondary btn-sm" data-cancel-edit="${escapeHtml(p.id)}" type="button">取消</button>
            </div>
          </div>
        ` : `
          <div class="prop-actions">
            <div class="prop-btn-group">
              ${isExplicit ? `
                <button class="btn btn-sm ${p.is_must_check ? 'btn-primary' : 'btn-secondary'}" data-toggle-must="${escapeHtml(p.id)}" type="button" ${p.review_status !== 'approved' ? 'disabled' : ''}>
                  ${p.is_must_check ? '已选中自测 ✓' : '加入今天自测'}
                </button>
                ${p.review_status !== 'approved' ? `<button class="btn btn-evidence btn-sm" data-approve-prop="${escapeHtml(p.id)}" type="button">确认无误，启用</button>` : ''}
                <button class="btn btn-secondary btn-sm" data-edit-prop="${escapeHtml(p.id)}" type="button">修改</button>
                ${p.review_status !== 'rejected' ? `<button class="btn btn-danger-ghost btn-sm" data-reject-prop="${escapeHtml(p.id)}" type="button">暂不考这条</button>` : ''}
              ` : `
                <button class="btn btn-secondary btn-sm" disabled type="button">笔记里没明确写，已自动排除出考题</button>
              `}
            </div>
            <span class="unit-locator mono defense-only">关联概念：${escapeHtml(p.concepts.join(', '))}</span>
          </div>
        `}
      </article>
    `;
  }

  function renderPropositionsList() {
    const container = document.getElementById('confirmTabPropositions');
    const explicitList = state.propositions.filter((p) => p.evidence_type === 'explicit');
    const filteredList = state.propositions.filter((p) => p.evidence_type !== 'explicit');

    let html = `<div class="prop-list">${explicitList.map(renderPropositionItem).join('')}</div>`;
    if (filteredList.length) {
      if (state.defenseMode || state.showFilteredGuesses) {
        html += `
          <div style="margin-top:14px;">
            <button class="filtered-drawer-toggle" id="toggleFilteredBtn" type="button">
              <span>已自动过滤 ${filteredList.length} 条笔记里没写清楚的 AI 推测（不会用来出题）</span>
              <span>${state.defenseMode ? '答辩视图常显' : '收起'}</span>
            </button>
            <div class="prop-list" style="margin-top:10px;">${filteredList.map(renderPropositionItem).join('')}</div>
          </div>
        `;
      } else {
        html += `
          <button class="filtered-drawer-toggle" id="toggleFilteredBtn" type="button">
            <span>已自动帮你过滤 ${filteredList.length} 条笔记里没写清楚的 AI 推测（点击查看）</span>
            <span>展开</span>
          </button>
        `;
      }
    }
    container.innerHTML = html;

    const toggleFiltered = document.getElementById('toggleFilteredBtn');
    if (toggleFiltered && !state.defenseMode) {
      toggleFiltered.addEventListener('click', () => {
        state.showFilteredGuesses = !state.showFilteredGuesses;
        renderPropositionsList();
      });
    }

    container.querySelectorAll('[data-anchor-prop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = state.propositions.find((item) => item.id === btn.dataset.anchorProp);
        if (p) anchorEvidence(p.citation, true);
      });
    });

    container.querySelectorAll('[data-toggle-must]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = state.propositions.find((item) => item.id === btn.dataset.toggleMust);
        if (!p || p.review_status !== 'approved') return;
        p.is_must_check = !p.is_must_check;
        state.graphVersionNum += 1;
        updateProvenanceBadges();
        renderConfirm();
        showToast(p.is_must_check ? '已加入今天自测重点' : '已移出今天自测重点');
      });
    });

    container.querySelectorAll('[data-approve-prop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = state.propositions.find((item) => item.id === btn.dataset.approveProp);
        if (!p) return;
        const chk = verifyCitationDetailed(p.citation);
        if (!chk.ok) {
          showToast(`核验未通过：${chk.detail}，请先修正原话出处`);
          return;
        }
        p.review_status = 'approved';
        p.semantic_warning = '';
        state.graphVersionNum += 1;
        updateProvenanceBadges();
        renderConfirm();
        showToast('已确认启用，现在可以勾选加入今天自测');
      });
    });

    container.querySelectorAll('[data-reject-prop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = state.propositions.find((item) => item.id === btn.dataset.rejectProp);
        if (!p) return;
        p.review_status = 'rejected';
        p.is_must_check = false;
        state.graphVersionNum += 1;
        updateProvenanceBadges();
        renderConfirm();
        showToast('已停用这条考点');
      });
    });

    container.querySelectorAll('[data-edit-prop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.editingPropId = btn.dataset.editProp;
        renderPropositionsList();
      });
    });

    container.querySelectorAll('[data-cancel-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.editingPropId = null;
        renderPropositionsList();
      });
    });

    container.querySelectorAll('[data-save-prop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.saveProp;
        const p = state.propositions.find((item) => item.id === id);
        if (!p) return;
        const newStmt = document.getElementById(`editStmt-${id}`).value.trim();
        const newUnitId = document.getElementById(`editUnit-${id}`).value;
        const newQuote = document.getElementById(`editQuote-${id}`).value.trim();
        const tamperEl = document.getElementById(`tamperHash-${id}`);
        const tamperHash = tamperEl ? tamperEl.checked : false;

        const targetUnit = getUnitById(newUnitId);
        const targetSrc = targetUnit ? getSourceById(targetUnit.doc_id) : null;
        const idx = targetUnit ? targetUnit.content.indexOf(newQuote) : -1;

        const candidateCit = {
          unit_id: newUnitId,
          doc_id: targetUnit ? targetUnit.doc_id : null,
          doc_hash: tamperHash ? '000000000000tampered_stale_hash_v0' : (targetSrc ? targetSrc.hash : null),
          quote: newQuote || '（空引用）',
          char_span: idx >= 0 ? [idx, idx + newQuote.length] : [0, 0]
        };

        const chk = verifyCitationDetailed(candidateCit);
        p.statement = newStmt || p.statement;
        p.citation = { ...candidateCit, valid: chk.ok };
        state.editingPropId = null;
        state.graphVersionNum += 1;

        if (!chk.ok) {
          p.review_status = 'rejected';
          p.is_must_check = false;
          p.semantic_warning = '';
          updateProvenanceBadges();
          renderConfirm();
          anchorEvidence(p.citation, true);
          showToast(`核验拦截：${chk.detail}，已自动暂停该考点`);
        } else {
          p.review_status = 'validated';
          p.is_must_check = false;
          const polarityConflict = (/一定导致死锁|必然发生死锁|不需要就绪|直接进入运行态/.test(p.statement) && /不足以|并非|不是|而非/.test(newQuote));
          p.semantic_warning = polarityConflict
            ? '提醒：你修改后的说法和所引笔记原话意思可能相反，请核对后再点“确认无误，启用”。'
            : '原话已核对一致，请再点一次“确认无误，启用”让修改生效。';
          updateProvenanceBadges();
          renderConfirm();
          anchorEvidence(p.citation, true);
          showToast('原话核对通过，请点击“确认无误，启用”完成确认');
        }
      });
    });
  }

  function renderConfirmGraph() {
    const svg = document.getElementById('confirmGraphSvg');
    const rels = state.cycleTestActive
      ? state.relations.concat([{
        id: 'r_cycle_sim',
        source: 'c01',
        target: 'c02',
        type: 'PART_OF',
        label: '非法环路',
        evidence_type: 'guessed',
        review_status: 'candidate',
        citation: state.relations[0].citation
      }])
      : state.relations;

    const acyclic = G.checkPartOfAcyclic(rels);
    const badge = document.getElementById('acyclicBadge');
    badge.textContent = acyclic ? 'PART_OF 无环校验：通过' : 'PART_OF 检测到归属环：已拦截';
    badge.className = `chip mono ${acyclic ? 'chip-explicit' : 'chip-guessed'}`;

    const cycleBtn = document.getElementById('testCycleBtn');
    if (cycleBtn) {
      cycleBtn.textContent = state.cycleTestActive ? '清除模拟环路' : '模拟环路检测 (L15)';
    }

    G.renderGraph(svg, {
      concepts: state.concepts,
      relations: rels,
      filterType: state.graphFilter,
      showCandidates: state.defenseMode,
      selectedConceptId: state.selectedConceptId,
      selectedRelationId: state.selectedRelationId,
      onSelectConcept: (c) => {
        state.selectedConceptId = c.id;
        state.selectedRelationId = null;
        renderConfirmGraph();
        const u = getUnitById(c.unit_id);
        const doc = u ? getSourceById(u.doc_id) : null;
        const idx = u ? u.content.indexOf(c.surface) : 0;
        const cit = {
          unit_id: c.unit_id,
          doc_id: u ? u.doc_id : null,
          doc_hash: doc ? doc.hash : null,
          quote: c.surface,
          char_span: idx >= 0 ? [idx, idx + c.surface.length] : [0, Math.min(8, u ? u.content.length : 0)]
        };
        anchorEvidence(cit, true);
        const aliasText = c.aliases && c.aliases.length ? `（别名：${c.aliases.join(' / ')}）` : '';
        document.getElementById('graphInspectBar').innerHTML =
          `<span>已定位知识点 <strong>${escapeHtml(c.name)}</strong>${escapeHtml(aliasText)}，右侧已高亮原笔记 ${escapeHtml(u ? u.locator : c.unit_id)}。</span>`;
      },
      onSelectRelation: (r) => {
        state.selectedRelationId = r.id;
        state.selectedConceptId = null;
        renderConfirmGraph();
        anchorEvidence(r.citation, true);
        const s = state.concepts.find((c) => c.id === r.source);
        const t = state.concepts.find((c) => c.id === r.target);
        document.getElementById('graphInspectBar').innerHTML =
          `<span><strong>${escapeHtml(s ? s.name : r.source)} → ${escapeHtml(t ? t.name : r.target)}</strong>（${escapeHtml(r.label)}），笔记原话：“${escapeHtml(r.citation.quote)}”</span>`;
      }
    });
  }

  function renderDisambigList() {
    const el = document.getElementById('confirmTabDisambig');
    el.innerHTML = `<div class="prop-list">${state.disambigs.map((d) => `
      <article class="prop-row">
        <div class="prop-row-head">
          <div>
            <div class="prop-title">${escapeHtml(d.term_a)}  ↔  ${escapeHtml(d.term_b)}</div>
            <p class="prop-statement">${escapeHtml(d.reason)}</p>
          </div>
          <div class="prop-btn-group">
            <span class="chip chip-neutral mono">字符相似度 ${d.similarity.toFixed(2)}</span>
            <span class="chip ${d.recommended === 'merge' ? 'chip-explicit' : 'chip-inferred'}">
              ${d.recommended === 'merge' ? '建议：同文档别名合并' : '建议：保留独立节点'}
            </span>
          </div>
        </div>
        <div class="prop-quote">
          <span>“${escapeHtml(d.citation.quote)}”</span>
          <button class="cite-anchor" data-disambig-cite="${escapeHtml(d.id)}" type="button">
            ${escapeHtml(d.citation.unit_id)} [${d.citation.char_span[0]}, ${d.citation.char_span[1]}) ✓
          </button>
        </div>
        <div class="prop-actions">
          <div class="prop-btn-group">
            ${d.status === 'pending' ? `
              <button class="btn btn-primary btn-sm" data-disambig-act="merge" data-id="${escapeHtml(d.id)}" type="button">批准合并为别名</button>
              <button class="btn btn-secondary btn-sm" data-disambig-act="separate" data-id="${escapeHtml(d.id)}" type="button">保持两个独立概念</button>
            ` : `
              <span class="chip chip-primary">
                ${d.status === 'merge' ? '已合并别名（图谱与搜索已同步）' : '已保留独立概念节点（防误合并）'}
              </span>
              <button class="btn btn-secondary btn-sm" data-disambig-act="pending" data-id="${escapeHtml(d.id)}" type="button">重新审核</button>
            `}
          </div>
          <span class="unit-locator">跨文档不自动合并</span>
        </div>
      </article>
    `).join('')}</div>`;

    el.querySelectorAll('[data-disambig-cite]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = state.disambigs.find((x) => x.id === btn.dataset.disambigCite);
        if (d) anchorEvidence(d.citation, true);
      });
    });

    el.querySelectorAll('[data-disambig-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = state.disambigs.find((x) => x.id === btn.dataset.id);
        if (!d) return;
        d.status = btn.dataset.disambigAct;
        const concept = state.concepts.find((c) => c.id === d.concept_id);
        if (concept && d.alias_terms && d.alias_terms.length) {
          concept.aliases = d.status === 'merge' ? d.alias_terms.slice() : [];
        }
        state.graphVersionNum += 1;
        updateProvenanceBadges();
        renderConfirm();
        showToast(d.status === 'separate' ? '已保留为两个独立概念' : (d.status === 'merge' ? '已合并别名并同步至图谱与搜索' : '已重置为待审核'));
      });
    });
  }

  // ===========================
  // STAGE 3: MY NOTES & SEARCH
  // ===========================
  function renderIngest() {
    const tbody = document.getElementById('sourceTableBody');
    tbody.innerHTML = state.sources.map((s) => `
      <tr>
        <td>
          <strong>${escapeHtml(s.title)}</strong>
          <div class="unit-locator">${escapeHtml(s.origin)}</div>
        </td>
        <td><span class="chip chip-neutral">${escapeHtml(s.format)}</span></td>
        <td class="mono defense-only" style="font-size:0.77rem;" title="完整 SHA-256：${escapeHtml(s.hash)}">
          <div>sha256:${escapeHtml(shortHash(s.hash))}…</div>
          <div style="color:var(--ink-muted);">${escapeHtml(s.parser_version)}</div>
        </td>
        <td class="tabular">${s.unit_count} 段</td>
        <td>
          ${s.quality === 'ok'
            ? '<span class="chip chip-explicit">已就绪 ✓</span>'
            : '<span class="chip chip-guessed">无法识别，已跳过</span>'}
        </td>
      </tr>
    `).join('');

    runHybridSearch(document.getElementById('hybridQueryInput').value);
  }

  function runHybridSearch(rawQuery) {
    const q = (rawQuery || '').trim();
    const qLower = q.toLowerCase();
    const list = document.getElementById('hybridHitList');
    if (!q) {
      list.innerHTML = '<div class="alert-inline alert-info">输入你想找的词，比如“进程”“互斥”“死锁”或“不安全状态”。</div>';
      return;
    }

    const matchedConceptIds = new Set();
    state.concepts.forEach((c) => {
      const aliasHit = (c.aliases || []).some((al) => al.toLowerCase().includes(qLower) || qLower.includes(al.toLowerCase().replace('()', '')));
      if (c.name.includes(q) || c.surface.includes(q) || q.includes(c.name) || aliasHit) {
        matchedConceptIds.add(c.id);
      }
    });

    const graphExpandedUnits = new Map();
    state.relations.forEach((r) => {
      if (r.review_status !== 'approved') return;
      const s = state.concepts.find((c) => c.id === r.source);
      const t = state.concepts.find((c) => c.id === r.target);
      if (!s || !t) return;
      if (matchedConceptIds.has(r.source)) {
        const arr = graphExpandedUnits.get(t.unit_id) || [];
        arr.push(`${s.name} -[${r.type}]-> ${t.name}`);
        graphExpandedUnits.set(t.unit_id, arr);
      }
      if (matchedConceptIds.has(r.target)) {
        const arr = graphExpandedUnits.get(s.unit_id) || [];
        arr.push(`${s.name} -[${r.type}]-> ${t.name}`);
        graphExpandedUnits.set(s.unit_id, arr);
      }
    });

    const kwRouteLabel = q.length === 2 ? 'LIKE 两字兜底' : (q.length === 1 ? 'LIKE 单字兜底' : 'FTS5 trigram');

    const scored = state.units.map((u) => {
      const exactIdx = u.content.toLowerCase().indexOf(qLower);
      const kwMatch = u.keywords.some((k) => k.toLowerCase().includes(qLower) || qLower.includes(k.toLowerCase()));
      const aliasConceptHit = state.concepts.some((c) =>
        c.unit_id === u.unit_id && (c.aliases || []).some((al) => al.toLowerCase().includes(qLower) || qLower.includes(al.toLowerCase().replace('()', '')))
      );
      const graphEdges = graphExpandedUnits.get(u.unit_id) || [];
      const ftsRank = exactIdx >= 0 ? 1 : ((kwMatch || aliasConceptHit) ? 4 : 0);
      const bgeRank = (kwMatch || exactIdx >= 0 || u.heading.includes(q) || aliasConceptHit) ? (exactIdx >= 0 ? 2 : 3) : 0;
      const graphBoost = graphEdges.length > 0;
      const rrf = (ftsRank ? 1 / (60 + ftsRank) : 0) + (bgeRank ? 1 / (60 + bgeRank) : 0) + (graphBoost ? 1 / 62 : 0);
      return { u, exactIdx, ftsRank, bgeRank, graphBoost, graphEdges, aliasConceptHit, rrf };
    }).filter((x) => x.rrf > 0).sort((a, b) => b.rrf - a.rrf).slice(0, 6);

    if (!scored.length) {
      list.innerHTML = `<div class="alert-inline alert-warn">在已导入的笔记里没有找到和“${escapeHtml(q)}”相关的段落。</div>`;
      return;
    }

    list.innerHTML = scored.map(({ u, exactIdx, ftsRank, bgeRank, graphBoost, graphEdges, aliasConceptHit, rrf }) => {
      const routes = [];
      if (ftsRank) routes.push(kwRouteLabel);
      if (bgeRank) routes.push('BGE 语义');
      if (aliasConceptHit) routes.push('别名命中');
      if (graphBoost) routes.push(`图谱 1 跳：${graphEdges[0]}`);
      const spanStart = exactIdx >= 0 ? exactIdx : 0;
      const spanEnd = exactIdx >= 0 ? exactIdx + q.length : Math.min(20, u.content.length);
      return `
        <div class="search-hit">
          <div class="search-hit-head">
            <div class="prop-btn-group">
              <span class="unit-id-tag defense-only">${escapeHtml(u.unit_id)}</span>
              <strong style="font-size:0.9rem;">${escapeHtml(u.heading)}</strong>
              <span class="unit-locator">${escapeHtml(u.locator)}</span>
            </div>
            <button class="cite-anchor" data-hit-unit="${escapeHtml(u.unit_id)}" data-s="${spanStart}" data-e="${spanEnd}" type="button">
              ${state.defenseMode ? `RRF ${(rrf * 100).toFixed(2)} · 定位原文` : '在原笔记中查看'}
            </button>
          </div>
          <p style="font-size:0.85rem;color:var(--ink-secondary);line-height:1.58;">${escapeHtml(u.content.slice(0, 118))}${u.content.length > 118 ? '…' : ''}</p>
          <div class="prop-btn-group defense-only">
            ${routes.map((r) => `<span class="chip chip-primary" style="font-size:0.74rem;">${escapeHtml(r)}</span>`).join('')}
          </div>
        </div>
      `;
    }).join('');

    list.querySelectorAll('[data-hit-unit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const u = getUnitById(btn.dataset.hitUnit);
        const doc = u ? getSourceById(u.doc_id) : null;
        const s = Number(btn.dataset.s);
        const e = Number(btn.dataset.e);
        if (u) {
          anchorEvidence({ unit_id: u.unit_id, doc_id: u.doc_id, doc_hash: doc ? doc.hash : null, quote: u.content.slice(s, e), char_span: [s, e] }, true);
        }
      });
    });
  }

  // ===========================
  // STAGE 4: REVIEW & WEAK SPOTS
  // ===========================
  function renderReview() {
    const vals = state.session.questions.map((q) => state.evaluations[q.id]).filter(Boolean);
    const counts = {
      correct: vals.filter((a) => a.status === 'correct').length,
      partially_correct: vals.filter((a) => a.status === 'partially_correct').length,
      incorrect: vals.filter((a) => a.status === 'incorrect').length,
      skipped: vals.filter((a) => a.status === 'skipped').length,
      unanswerable: vals.filter((a) => a.status === 'unanswerable').length,
      hinted: vals.filter((a) => a.usedHint).length
    };

    document.getElementById('reviewMetrics').innerHTML = `
      <div class="metric-cell">
        <div class="metric-label">本次答对</div>
        <div class="metric-value" style="color:var(--verdict-correct-ink);">${counts.correct} 题</div>
        <div class="metric-sub">仅代表这次答得不错</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">需要再看看</div>
        <div class="metric-value" style="color:var(--verdict-wrong-ink);">${counts.partially_correct + counts.incorrect} 题</div>
        <div class="metric-sub">答对一半 ${counts.partially_correct} · 有偏差 ${counts.incorrect}</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">跳过 / 暂时没法判</div>
        <div class="metric-value" style="color:var(--verdict-unknown-ink);">${counts.skipped + counts.unanswerable} 题</div>
        <div class="metric-sub">灰色单独列出，不算答错</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">看过提示的题</div>
        <div class="metric-value">${counts.hinted} 题</div>
        <div class="metric-sub">全题统计，供自己参考</div>
      </div>
    `;

    const priority = { incorrect: 4, partially_correct: 3, skipped: 2, unanswerable: 2, correct: 1 };
    const conceptStatusMap = {};
    state.session.questions.forEach((q) => {
      const ev = state.evaluations[q.id];
      if (!ev) return;
      q.concept_ids.forEach((cid) => {
        const cur = conceptStatusMap[cid];
        if (!cur || (priority[ev.status] || 0) > (priority[cur] || 0)) {
          conceptStatusMap[cid] = ev.status;
        }
      });
    });

    G.renderGraph(document.getElementById('reviewGraphSvg'), {
      concepts: state.concepts,
      relations: state.relations.filter((r) => r.review_status === 'approved'),
      filterType: 'ALL',
      showCandidates: false,
      conceptStatusMap,
      onSelectConcept: (c) => {
        const u = getUnitById(c.unit_id);
        const doc = u ? getSourceById(u.doc_id) : null;
        const idx = u ? u.content.indexOf(c.surface) : 0;
        anchorEvidence({
          unit_id: c.unit_id,
          doc_id: u ? u.doc_id : null,
          doc_hash: doc ? doc.hash : null,
          quote: c.surface,
          char_span: idx >= 0 ? [idx, idx + c.surface.length] : [0, 4]
        }, true);
        showToast(`已打开“${c.name}”在原笔记里的段落`);
      },
      onSelectRelation: (r) => anchorEvidence(r.citation, true)
    });

    const items = getReviewQueueItems();
    document.getElementById('reviewQueueCount').textContent = `${items.length + (state.simulateBatchGap ? 1 : 0)} 项`;
    const list = document.getElementById('reviewList');

    if (!vals.length) {
      list.innerHTML = `
        <div class="alert-inline alert-info">
          <div>
            这轮还没交卷哦。先去“开始自测”答一两题，这里会自动整理你没答全或有偏差的重点。
            <button class="btn btn-primary btn-sm" id="goPracticeEmptyBtn" type="button" style="margin-left:10px;">去开始自测</button>
          </div>
        </div>
      `;
      document.getElementById('goPracticeEmptyBtn').addEventListener('click', () => switchView('practice'));
      return;
    }

    if (!items.length && !state.simulateBatchGap) {
      list.innerHTML = `<div class="alert-inline alert-info">这轮已答的 ${vals.length} 道题全部答对了！可以点右上角保存这次复习记录。</div>`;
      return;
    }

    let html = items.map(({ q, idx, ev }) => {
      const meta = VERDICT_META[ev.status] || VERDICT_META.unanswerable;
      const cit = (ev.result.citations && ev.result.citations[0]) || q.citation;
      return `
        <div class="review-item">
          <div style="flex:1;min-width:240px;">
            <div class="prop-btn-group" style="margin-bottom:6px;">
              <span class="chip ${meta.chipClass}">${escapeHtml(verdictText(ev.status))}</span>
              <span class="chip chip-neutral">${escapeHtml(QTYPE_SIMPLE[q.qtype] || q.qtype_label)}</span>
              ${ev.usedHint ? '<span class="chip chip-inferred">看提示后作答</span>' : ''}
            </div>
            <div style="font-weight:700;font-size:0.93rem;color:var(--ink-primary);">${escapeHtml(q.prompt)}</div>
            <p style="font-size:0.85rem;color:var(--ink-secondary);margin-top:5px;">
              ${escapeHtml(ev.result.error_point || ev.result.reason)}
            </p>
          </div>
          <div class="prop-btn-group">
            ${ev.result.citations && ev.result.citations.length ? `
              <button class="cite-anchor" data-rev-cite="${escapeHtml(q.id)}" type="button">看笔记原话</button>
            ` : '<span class="chip chip-neutral">笔记未覆盖</span>'}
            <button class="btn btn-secondary btn-sm" data-retry-from-rev="${idx}" type="button">再答一次</button>
          </div>
        </div>
      `;
    }).join('');

    if (state.simulateBatchGap) {
      html += `
        <div class="review-item" style="background:var(--bg-inset);">
          <div style="flex:1;min-width:240px;">
            <div class="prop-btn-group" style="margin-bottom:6px;">
              <span class="chip chip-inferred">下一批待出题</span>
              <span class="chip chip-neutral mono defense-only">objective_not_generated · obj07</span>
            </div>
            <div style="font-weight:700;font-size:0.92rem;">阻塞态唤醒后进入就绪态而非直接运行态</div>
            <p style="font-size:0.84rem;color:var(--ink-secondary);margin-top:5px;">因单次篇幅限制安排在第 2 批练习中。</p>
          </div>
          <button class="cite-anchor" id="anchorGapU02" type="button">看笔记原话</button>
        </div>
      `;
    }

    list.innerHTML = html;

    list.querySelectorAll('[data-rev-cite]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = state.session.questions.find((x) => x.id === btn.dataset.revCite);
        if (!q) return;
        const ev = state.evaluations[q.id];
        anchorEvidence((ev && ev.result.citations && ev.result.citations[0]) || q.citation, true);
      });
    });

    list.querySelectorAll('[data-retry-from-rev]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.retryFromRev);
        const q = state.session.questions[idx];
        if (!q) return;
        delete state.evaluations[q.id];
        state.currentQIndex = idx;
        updateProvenanceBadges();
        switchView('practice');
      });
    });

    const gapBtn = document.getElementById('anchorGapU02');
    if (gapBtn) {
      gapBtn.addEventListener('click', () => {
        const p7 = state.propositions.find((p) => p.id === 'p07');
        if (p7) anchorEvidence(p7.citation, true);
      });
    }
  }

  // ===========================
  // STAGE 5: HISTORY REPLAY (+ DEFENSE-ONLY LAB)
  // ===========================
  function renderHistory() {
    const list = document.getElementById('historySessionList');
    list.innerHTML = state.historySessions.map((s) => `
      <div class="review-item">
        <div style="flex:1;min-width:250px;">
          <div class="prop-btn-group" style="margin-bottom:5px;">
            <strong style="font-size:0.95rem;">${escapeHtml(s.title)}</strong>
            <span class="chip chip-neutral tabular">${escapeHtml(s.created_at)}</span>
            ${s.is_user_saved ? '<span class="chip chip-explicit">你刚保存的</span>' : ''}
          </div>
          <div class="unit-locator mono defense-only" style="line-height:1.6;" title="材料完整哈希：${escapeHtml(s.doc_hash)}">
            材料 sha256:${escapeHtml(shortHash(s.doc_hash))}… · 图谱 ${escapeHtml(s.graph_version)} · 练习 ${escapeHtml(s.practice_version)} · 模型 ${escapeHtml(s.model_config)}
          </div>
          <div class="prop-btn-group" style="margin-top:7px;">
            <span class="chip chip-primary mono defense-only">覆盖率 ${escapeHtml(s.coverage)}</span>
            <span class="chip chip-verdict-correct">答对 ${s.summary.correct}</span>
            <span class="chip chip-verdict-partially_correct">答对一半 ${s.summary.partially_correct}</span>
            <span class="chip chip-verdict-incorrect">有偏差 ${s.summary.incorrect}</span>
            <span class="chip chip-verdict-unanswerable">无法判定 ${s.summary.unanswerable}${s.summary.skipped ? ` · 跳过 ${s.summary.skipped}` : ''}</span>
          </div>
        </div>
        <button class="btn ${state.activeReplayId === s.session_id ? 'btn-primary' : 'btn-secondary'} btn-sm" data-replay-id="${escapeHtml(s.session_id)}" type="button">
          ${state.activeReplayId === s.session_id ? '收起记录' : '回看这次记录'}
        </button>
      </div>
    `).join('');

    list.querySelectorAll('[data-replay-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeReplayId = state.activeReplayId === btn.dataset.replayId ? null : btn.dataset.replayId;
        renderHistory();
      });
    });

    const drawer = document.getElementById('historyReplayDrawer');
    if (state.activeReplayId) {
      const sess = state.historySessions.find((x) => x.session_id === state.activeReplayId);
      if (sess) {
        drawer.innerHTML = `
          <div class="verdict-panel" style="margin-top:0;background:var(--bg-inset);">
            <div class="sheet-head">
              <div class="prop-btn-group">
                <strong>回看：${escapeHtml(sess.title)}</strong>
                <span class="chip chip-explicit defense-only mono">本地存储读取 · 0 次模型调用</span>
              </div>
              <button class="btn btn-secondary btn-sm" id="closeReplayBtn" type="button">收起</button>
            </div>
            <div class="prop-list">
              ${sess.records.map((r, i) => {
                const meta = VERDICT_META[r.verdict] || VERDICT_META.unanswerable;
                const cits = Array.isArray(r.citations) ? r.citations : (r.citation ? [r.citation] : []);
                return `
                  <div class="prop-row" style="padding:12px;">
                    <div class="prop-row-head">
                      <strong style="font-size:0.9rem;">${escapeHtml(r.prompt)}</strong>
                      <div class="prop-btn-group">
                        <span class="chip ${meta.chipClass}">${escapeHtml(verdictText(r.verdict))}</span>
                        ${r.used_hint ? '<span class="chip chip-inferred">看提示后作答</span>' : ''}
                        ${cits.length ? `<button class="cite-anchor" data-replay-cite="${i}" type="button">${state.defenseMode ? `${escapeHtml(cits[0].unit_id)} [${cits[0].char_span[0]}, ${cits[0].char_span[1]})` : '看笔记原话'}</button>` : '<span class="chip chip-neutral">笔记未覆盖</span>'}
                      </div>
                    </div>
                    <p style="font-size:0.84rem;color:var(--ink-secondary);margin-top:5px;"><strong>当时写的：</strong>${escapeHtml(r.answer)}</p>
                    <p style="font-size:0.84rem;color:var(--ink-primary);margin-top:3px;"><strong>当时批注：</strong>${escapeHtml(r.reason)}</p>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
        document.getElementById('closeReplayBtn').addEventListener('click', () => {
          state.activeReplayId = null;
          renderHistory();
        });
        drawer.querySelectorAll('[data-replay-cite]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const rec = sess.records[Number(btn.dataset.replayCite)];
            const cits = rec && (Array.isArray(rec.citations) ? rec.citations : (rec.citation ? [rec.citation] : []));
            if (cits && cits[0]) anchorEvidence(cits[0], true);
          });
        });
      }
    } else {
      drawer.innerHTML = '';
    }

    document.getElementById('ablationTableBody').innerHTML = D.ABLATION_DEMO.map((row) => `
      <tr>
        <td><strong>${escapeHtml(row.arm)}</strong><div class="unit-locator">${escapeHtml(row.note)}</div></td>
        <td>${escapeHtml(row.scope)}</td>
        <td class="mono"><strong>${escapeHtml(row.macro_f1)}</strong></td>
        <td class="mono">${escapeHtml(row.false_neg)}</td>
        <td class="mono">${escapeHtml(row.reject_rate)}</td>
        <td class="mono">${escapeHtml(row.oos_recall)}</td>
        <td class="mono">${escapeHtml(row.support_rate)}</td>
        <td class="mono">${escapeHtml(row.median_ms)}</td>
      </tr>
    `).join('');

    document.getElementById('testCaseTableBody').innerHTML = D.TEST_CASES.map((tc) => `
      <tr>
        <td class="mono"><strong>${escapeHtml(tc.id)}</strong></td>
        <td>${escapeHtml(tc.name)}</td>
        <td style="color:var(--ink-secondary);font-size:0.83rem;">${escapeHtml(tc.desc)}</td>
        <td><button class="btn btn-secondary btn-sm" data-jump-tc="${escapeHtml(tc.id)}" type="button" aria-label="前往验证 ${escapeHtml(tc.id)} ${escapeHtml(tc.name)}">前往验证</button></td>
      </tr>
    `).join('');

    document.querySelectorAll('[data-jump-tc]').forEach((btn) => {
      btn.addEventListener('click', () => handleTestCaseJump(btn.dataset.jumpTc));
    });
  }

  function handleTestCaseJump(id) {
    if (!state.defenseMode) setDefenseMode(true);
    if (id === 'L01' || id === 'L02') {
      switchView('ingest');
      if (id === 'L02') document.getElementById('simScanPdfBtn').click();
    } else if (id === 'L03') {
      state.simulateBatchGap = true;
      updateProvenanceBadges();
      switchView('practice');
    } else if (id === 'L04' || id === 'L05' || id === 'L10') {
      state.currentQIndex = 0;
      const firstQ = state.session.questions[0];
      if (firstQ) {
        delete state.evaluations[firstQ.id];
        if (id === 'L10') state.showPayloadQId = firstQ.id;
      }
      switchView('practice');
    } else if (id === 'L06' || id === 'L09') {
      state.activeBoundaryDemo = id;
      switchView('practice');
      showToast(id === 'L06' ? '已展开 L06 材料不足拒判演示' : '已展开 L09 闸门④拦截演示');
    } else if (id === 'L07' || id === 'L08') {
      setConfirmTab('propositions');
      state.editingPropId = 'p04';
      switchView('confirm');
      showToast('已展开编辑框：可修改原话或勾选哈希篡改验证拦截');
    } else if (id === 'L14') {
      setConfirmTab('disambig');
      switchView('confirm');
    } else if (id === 'L15') {
      setConfirmTab('graph');
      state.cycleTestActive = true;
      switchView('confirm');
    } else if (id === 'L11') {
      switchView('review');
    } else if (id === 'L12') {
      state.activeReplayId = state.historySessions[0].session_id;
      renderHistory();
      showToast('已打开本地历史快照只读回放');
    } else if (id === 'L13') {
      setOfflineMode(true);
    }
  }

  // ===========================
  // GLOBAL EVENT WIRING
  // ===========================
  function bindEvents() {
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    document.getElementById('toggleDefenseBtn').addEventListener('click', () => setDefenseMode(!state.defenseMode));
    document.getElementById('topbarDefenseBtn').addEventListener('click', () => setDefenseMode(!state.defenseMode));

    document.querySelectorAll('[data-confirm-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setConfirmTab(btn.dataset.confirmTab);
        renderConfirm();
      });
    });

    document.querySelectorAll('.graph-filter').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.graphFilter = btn.dataset.relFilter;
        document.querySelectorAll('.graph-filter').forEach((b) => {
          b.classList.toggle('btn-primary', b.dataset.relFilter === state.graphFilter);
          b.classList.toggle('btn-secondary', b.dataset.relFilter !== state.graphFilter);
        });
        renderConfirmGraph();
      });
    });

    document.getElementById('testCycleBtn').addEventListener('click', () => {
      state.cycleTestActive = !state.cycleTestActive;
      renderConfirmGraph();
      showToast(state.cycleTestActive ? '已注入模拟环路：校验已拦截报警' : '已清除模拟环路');
    });

    document.getElementById('jumpPracticeFromConfirm').addEventListener('click', () => {
      rebuildPracticeSession(true);
      switchView('practice');
      showToast(`已按选中的 ${state.session.questions.length} 个重点生成新一轮自测`);
    });

    document.getElementById('regenSessionBtn').addEventListener('click', () => {
      rebuildPracticeSession(true);
      renderPractice();
      showToast(`已按最新重点重新生成 ${state.session.questions.length} 道自测题`);
    });

    document.getElementById('simulateBatchGapBtn').addEventListener('click', () => {
      state.simulateBatchGap = !state.simulateBatchGap;
      updateProvenanceBadges();
      renderPractice();
    });

    document.getElementById('clearBatchGapBtn').addEventListener('click', () => {
      state.simulateBatchGap = false;
      updateProvenanceBadges();
      renderPractice();
    });

    document.getElementById('resetSessionBtn').addEventListener('click', () => {
      state.simulateBatchGap = false;
      rebuildPracticeSession(true);
      renderPractice();
      showToast('已重新开始本轮自测');
    });

    document.getElementById('runL06DemoBtn').addEventListener('click', () => {
      state.activeBoundaryDemo = 'L06';
      renderBoundaryDemo();
      showToast('已触发 L06：材料不足灰色拒判');
    });

    document.getElementById('runL09DemoBtn').addEventListener('click', () => {
      state.activeBoundaryDemo = 'L09';
      renderBoundaryDemo();
      const cit = D.BOUNDARY_DEMOS.L09.result.citations[0];
      if (cit) anchorEvidence(cit, true);
      showToast('已触发 L09：引用真实但极性矛盾，已拦截');
    });

    document.getElementById('simMdIngestBtn').addEventListener('click', () => {
      if (state.offline) {
        showToast('断网状态下暂不可导入抽取新笔记');
        return;
      }
      const targetQuote = '管程每次只允许一个进程在其内部执行';
      const existing = getUnitById('u11');
      if (existing) {
        const doc = getSourceById(existing.doc_id);
        const idx = existing.content.indexOf(targetQuote);
        showToast('《管程补充笔记》已导入，可去“确认重点”勾选自测');
        anchorEvidence({ unit_id: 'u11', doc_id: existing.doc_id, doc_hash: doc.hash, quote: targetQuote, char_span: [idx, idx + targetQuote.length] }, true);
        return;
      }

      const newSource = {
        doc_id: 'doc_os_monitor',
        title: 'OS_Ch3_管程补充笔记.md',
        format: 'Markdown',
        entry_tier: '稳定入口',
        hash: '9d20a6f44e817c35b2a084e19f63d2c7a5b841e09f2d6c3a8b1e4057f9c2a614',
        parser_version: 'md-ast-v1.2',
        norm_version: 'norm-zh-v1.1',
        quality: 'ok',
        unit_count: 1,
        imported_at: '刚刚',
        origin: '刚刚导入的补充笔记'
      };
      const newUnit = {
        unit_id: 'u11',
        doc_id: 'doc_os_monitor',
        locator: '§3.5 管程机制 · 段落 1',
        heading: '管程与条件变量的互斥语义',
        content: '管程将共享数据结构与操作过程封装在一起，由编译器自动保证互斥：管程每次只允许一个进程在其内部执行。当条件不满足时，进程调用条件变量的 wait() 释放管程锁并挂起等待。',
        keywords: ['管程', 'Monitor', '互斥', '条件变量', 'wait', '封装', '管程锁']
      };
      state.sources.push(newSource);
      state.units.push(newUnit);

      state.concepts.push({
        id: 'c11',
        name: '管程',
        surface: '管程',
        unit_id: 'u11',
        x: 702,
        y: 112,
        group: '同步互斥',
        aliases: ['Monitor']
      });

      const fullQuote = '管程每次只允许一个进程在其内部执行。当条件不满足时，进程调用条件变量的 wait() 释放管程锁并挂起等待。';
      const p10Cit = D.buildCitation('u11', fullQuote, state.units, state.sources);
      state.propositions.push({
        id: 'p10',
        objective_id: 'obj10',
        title: '管程如何保证互斥以及 wait() 为什么要释放管程锁',
        statement: '管程由编译器自动保证互斥，条件不满足时调用 wait() 释放管程锁并挂起等待。',
        qtype: 'contrast',
        evidence_type: 'explicit',
        review_status: 'validated',
        is_must_check: false,
        concepts: ['c11', 'c05'],
        citation: p10Cit
      });

      state.relations.push({
        id: 'r09',
        source: 'c11',
        target: 'c05',
        type: 'CONTRASTS_WITH',
        label: '对比',
        evidence_type: 'explicit',
        review_status: 'candidate',
        citation: p10Cit
      });

      state.graphVersionNum += 1;
      document.getElementById('ingestFeedback').innerHTML = `
        <div class="alert-inline alert-info">
          <div>
            <strong>导入成功：</strong>已整理出 1 条新考点（管程的互斥与 wait() 释放锁机制）。
            <button class="btn btn-primary btn-sm" id="jumpConfirmNewPropBtn" type="button" style="margin-left:8px;">去“确认重点”勾选加入自测</button>
          </div>
        </div>
      `;
      document.getElementById('jumpConfirmNewPropBtn').addEventListener('click', () => {
        setConfirmTab('propositions');
        switchView('confirm');
      });

      updateProvenanceBadges();
      renderIngest();
      renderSourcePane();
      anchorEvidence(p10Cit, true);
      showToast('已导入《管程补充笔记》并整理出新考点');
    });

    document.getElementById('simScanPdfBtn').addEventListener('click', () => {
      if (!state.sources.some((s) => s.doc_id === 'doc_scan_failed')) {
        state.sources.push({
          doc_id: 'doc_scan_failed',
          title: 'OS_手写笔记扫描件.pdf',
          format: '扫描件 PDF',
          entry_tier: '未支持 OCR',
          hash: 'e71a9c4b002f85d1a3c9e041b87d6f20a4c8e193b5d70f62c4a18e3b9d0f2741',
          parser_version: 'pymupdf-text-v1.0',
          norm_version: 'norm-zh-v1.1',
          quality: 'failed',
          unit_count: 0,
          imported_at: '刚刚',
          origin: '扫描件无文本层（有效字符占比 2.1%）'
        });
        renderIngest();
      }
      document.getElementById('ingestFeedback').innerHTML = `
        <div class="alert-inline alert-error">
          <div>
            <strong>无法识别这份扫描件 PDF（extraction_low_quality）：</strong><br />
            当前版本暂不支持图片 OCR，系统已跳过并且不会生成空练习；请换用 Markdown 或可复制文字的 PDF 重新导入。
          </div>
        </div>
      `;
      showToast('扫描件 PDF 已安全拦截，未生成空题目');
    });

    document.getElementById('runHybridSearchBtn').addEventListener('click', () => {
      runHybridSearch(document.getElementById('hybridQueryInput').value);
    });
    document.getElementById('hybridQueryInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runHybridSearch(e.target.value);
    });
    document.querySelectorAll('.quick-query').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('hybridQueryInput').value = btn.dataset.q;
        runHybridSearch(btn.dataset.q);
      });
    });

    document.getElementById('saveSnapshotBtn').addEventListener('click', () => {
      const evaluatedQs = state.session.questions.filter((q) => Boolean(state.evaluations[q.id]));
      if (!evaluatedQs.length) {
        showToast('先答完或跳过至少一题，再保存复习记录哦');
        return;
      }
      const vals = evaluatedQs.map((q) => state.evaluations[q.id]);
      const snap = {
        session_id: `sess_${Date.now()}`,
        is_user_saved: true,
        title: `操作系统自测记录（完成 ${evaluatedQs.length}/${state.session.questions.length} 题）`,
        created_at: new Date().toLocaleString('zh-CN', { hour12: false }),
        doc_hash: state.sources[0].hash,
        graph_version: `${state.session.graphVersionAtGen} (approved=${state.propositions.filter((p) => p.review_status === 'approved').length})`,
        practice_version: 'p-v1.1 · prompt-zh-04',
        model_config: 'Qwen2.5-32B-Instruct · temp=0.1',
        coverage: document.getElementById('coverageDisplay').textContent,
        summary: {
          correct: vals.filter((a) => a.status === 'correct').length,
          partially_correct: vals.filter((a) => a.status === 'partially_correct').length,
          incorrect: vals.filter((a) => a.status === 'incorrect').length,
          unanswerable: vals.filter((a) => a.status === 'unanswerable').length,
          skipped: vals.filter((a) => a.status === 'skipped').length
        },
        records: evaluatedQs.map((q) => {
          const ev = state.evaluations[q.id];
          return {
            qid: q.id,
            proposition_id: q.proposition_id,
            prompt: q.prompt,
            answer: ev.text || '（已跳过）',
            used_hint: ev.usedHint,
            verdict: ev.status,
            support_status: ev.result.support_status,
            reason: ev.result.reason,
            error_point: ev.result.error_point || '',
            correct_direction: ev.result.correct_direction || '',
            gates: ev.gates,
            citations: (ev.result.citations || []).slice(),
            reference_points: D.getSealedReference(q.proposition_id, q.proposition_statement),
            timestamp: ev.timestamp
          };
        })
      };
      state.historySessions.unshift(snap);
      persistUserSessions(state.historySessions);
      state.activeReplayId = snap.session_id;
      switchView('history');
      showToast('复习记录已保存到本地，刷新页面也不会丢');
    });

    document.getElementById('toggleSourceBtn').addEventListener('click', () => {
      setSourcePaneVisible(!state.sourceOpen);
    });
    document.getElementById('closeSourceBtn').addEventListener('click', () => {
      setSourcePaneVisible(false);
    });
    document.getElementById('sourceFilterInput').addEventListener('input', (e) => {
      state.sourceFilter = e.target.value;
      renderSourcePane();
    });

    document.getElementById('toggleOfflineBtn').addEventListener('click', () => setOfflineMode(!state.offline));
    document.getElementById('restoreOnlineBtn').addEventListener('click', () => setOfflineMode(false));

    document.getElementById('mobileMenuBtn').addEventListener('click', () => {
      const rail = document.getElementById('navRail');
      const open = !rail.classList.contains('drawer-open');
      rail.classList.toggle('drawer-open', open);
      document.getElementById('sourcePane').classList.remove('drawer-open');
      document.getElementById('drawerBackdrop').classList.toggle('open', open);
    });

    document.getElementById('drawerBackdrop').addEventListener('click', () => {
      document.getElementById('navRail').classList.remove('drawer-open');
      setSourcePaneVisible(false);
      document.getElementById('drawerBackdrop').classList.remove('open');
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.getElementById('navRail').classList.remove('drawer-open');
        if (window.innerWidth <= 1220) setSourcePaneVisible(false);
        document.getElementById('drawerBackdrop').classList.remove('open');
      }
    });

    window.addEventListener('resize', () => {
      if (window.innerWidth > 1220) {
        document.getElementById('navRail').classList.remove('drawer-open');
        document.getElementById('drawerBackdrop').classList.remove('open');
        setSourcePaneVisible(state.sourceOpen);
      }
    });
  }

  function init() {
    bindEvents();
    rebuildPracticeSession(true);
    state.activeAnchor = null;
    setSourcePaneVisible(false); // Start focused & uncluttered; opens when user clicks "查看原笔记" or citation
    renderSourcePane();
    renderPractice();
  }

  init();
})();
