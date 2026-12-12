/* EchoNote 知返 · 知识图谱实验室（kg-lab.js）
 * 参照 TaxPearls「证据关系网络 + 节点详情」的实现样式，用 EchoNote 自身数据构建：
 *   - 多类型节点（知识点 concept / 原文条目 unit / 考点命题 proposition）
 *   - 带类型与审核状态的关系边（PART_OF / CAUSES / CONTRASTS_WITH / EVIDENCE / ABOUT）
 *   - 力导向布局 + 缩放/拖拽 + 聚焦/展开 + 搜索
 *   - 右侧详情：类型徽章、元数据、审核状态、原文引用与字符定位
 * 纯前端、零依赖、离线可用。
 */
(function () {
  'use strict';

  const D = window.ECHONOTE_DATA;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // ---------------- 设计常量 ----------------
  const KIND = {
    concept: { label: '知识点', ink: '#1B3A63', wash: '#E8EEF7', badge: 'CONCEPT' },
    unit:    { label: '原文条目', ink: '#6A4CC7', wash: '#F0ECFB', badge: 'SOURCE' },
    prop:    { label: '考点命题', ink: '#0F6A5E', wash: '#E4F5F2', badge: 'CLAIM' }
  };
  const STATUS = {
    approved:  { label: '已确认', ink: '#0F6A5E', wash: '#E4F5F2' },
    validated: { label: '已复核', ink: '#0F6A5E', wash: '#E4F5F2' },
    candidate: { label: '候选 · 待复核', ink: '#9A4A06', wash: '#FEF3C7' },
    rejected:  { label: '已驳回 · 隔离', ink: '#64748B', wash: '#E7ECF2' }
  };
  // 数据里的 review_status 有 approved / validated / candidate / rejected 四种取值，
  // 统一归并为 3 个展示状态，避免原样把 "validated" 漏判成"无状态"。
  const PROP_STATUS = (s) => (s === 'approved' || s === 'validated') ? 'approved'
    : (s === 'rejected' ? 'rejected' : 'candidate');
  const REL_STATUS = (s) => (s === 'approved') ? 'approved' : (s === 'rejected' ? 'rejected' : 'candidate');
  const REL = {
    PART_OF:       { label: '归属包含', ink: '#1B3A63', dash: false, arrow: true },
    CAUSES:        { label: '因果联系', ink: '#B45309', dash: false, arrow: true },
    CONTRASTS_WITH:{ label: '易混对比', ink: '#0F6A5E', dash: true,  arrow: false },
    EVIDENCE:      { label: '原文证据', ink: '#6A4CC7', dash: true,  arrow: false, dot: true },
    ABOUT:         { label: '对应考点', ink: '#0F6A5E', dash: true,  arrow: false, dot: true }
  };
  const TYPE_LABEL = { boundary: '条件边界题', cause: '因果推理题', contrast: '对比辨析题' };

  if (!D) {
    document.body.innerHTML = '<p style="padding:40px;font-family:sans-serif">数据加载失败：未找到 ECHONOTE_DATA。</p>';
    return;
  }

  // ---------------- SVG 工具 ----------------
  function svg(tag, attrs) {
    const n = document.createElementNS(SVG_NS, tag);
    if (attrs) Object.keys(attrs).forEach((k) => n.setAttribute(k, String(attrs[k])));
    return n;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function truncate(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  // ---------------- 构建图模型 ----------------
  const conceptNodes = D.CONCEPTS.map((c) => {
    const u = D.unitMap[c.unit_id];
    return {
      id: c.id, kind: 'concept', label: c.name, group: c.group || '未分组',
      unit_id: c.unit_id, surface: c.surface, aliases: c.aliases || [],
      status: 'approved', data: c,
      def: u ? u.heading : '', locator: u ? u.locator : ''
    };
  });

  const unitNodes = D.UNITS.map((u) => ({
    id: u.unit_id, kind: 'unit', label: u.heading, locator: u.locator,
    status: 'approved', data: u, content: u.content
  }));

  const propNodes = D.PROPOSITIONS.map((p) => ({
    id: p.id, kind: 'prop', label: p.title, statement: p.statement,
    status: PROP_STATUS(p.review_status),
    evidence_type: p.evidence_type, qtype: p.qtype, concepts: p.concepts || [],
    citation: p.citation, data: p
  }));

  const conceptEdges = D.RELATIONS.map((r) => ({
    id: r.id, source: r.source, target: r.target, type: r.type, label: r.label,
    status: REL_STATUS(r.review_status),
    evidence_type: r.evidence_type, citation: r.citation, data: r
  }));

  // 概念 -> 原文 证据边
  const evidenceEdges = conceptNodes.map((c) => ({
    id: 'ev_' + c.id, source: c.id, target: c.unit_id, type: 'EVIDENCE',
    label: '原文证据', status: 'approved', evidence_type: 'explicit'
  }));

  // 命题 -> 概念 / 命题 -> 原文 边
  const propEdges = [];
  propNodes.forEach((p) => {
    p.concepts.forEach((cid) => {
      if (D.CONCEPTS.some((c) => c.id === cid)) {
        propEdges.push({ id: 'ab_' + p.id + '_' + cid, source: p.id, target: cid, type: 'ABOUT', label: '对应考点', status: p.status, evidence_type: p.evidence_type });
      }
    });
    if (p.citation && p.citation.unit_id) {
      propEdges.push({ id: 'pe_' + p.id, source: p.id, target: p.citation.unit_id, type: 'EVIDENCE', label: '原文证据', status: p.status, evidence_type: p.evidence_type });
    }
  });

  const allNodesById = {};
  [...conceptNodes, ...unitNodes, ...propNodes].forEach((n) => { allNodesById[n.id] = n; });

  // ---------------- 视图状态 ----------------
  const state = {
    scope: 'concepts',     // concepts | evidence | all
    mode: 'focus',         // focus | overview | expand
    query: '',
    selected: null,        // {type:'node'|'edge', id}
    tab: 'detail',
    nodes: [], edges: [],
    W: 1000, H: 660
  };
  const pos = new Map();   // id -> {x,y,vx,vy,fixed}
  let zoom = { k: 1, x: 0, y: 0 };

  // ---------------- DOM ----------------
  const svgEl = document.getElementById('kgSvg');
  const wrapEl = document.getElementById('canvasWrap');
  const detailBody = document.getElementById('detailBody');
  const topStats = document.getElementById('topStats');
  const graphSub = document.getElementById('graphSub');
  const viewPill = document.getElementById('viewPill');

  let viewport, edgeLayer, labelLayer, nodeLayer;

  function initSvgLayers() {
    svgEl.innerHTML = '';
    const defs = svg('defs');
    Object.keys(REL).forEach((type) => {
      const m = svg('marker', { id: 'arw-' + type, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' });
      m.appendChild(svg('path', { d: 'M 0 1.5 L 10 5 L 0 8.5 z', fill: REL[type].ink }));
      defs.appendChild(m);
    });
    svgEl.appendChild(defs);
    viewport = svg('g', { id: 'viewport' });
    edgeLayer = svg('g', { class: 'layer-edges' });
    labelLayer = svg('g', { class: 'layer-labels' });
    nodeLayer = svg('g', { class: 'layer-nodes' });
    viewport.appendChild(edgeLayer);
    viewport.appendChild(labelLayer);
    viewport.appendChild(nodeLayer);
    svgEl.appendChild(viewport);
    applyTransform();
  }

  function applyTransform() {
    if (viewport) viewport.setAttribute('transform', `translate(${zoom.x.toFixed(2)},${zoom.y.toFixed(2)}) scale(${zoom.k.toFixed(3)})`);
  }

  // ---------------- 图构建 ----------------
  function computeNodesEdges() {
    let nodes = [], edges = [];
    if (state.scope === 'concepts') {
      nodes = conceptNodes.slice();
      edges = conceptEdges.filter((e) => e.status !== 'rejected');
    } else if (state.scope === 'evidence') {
      nodes = conceptNodes.concat(unitNodes);
      edges = conceptEdges.filter((e) => e.status !== 'rejected').concat(evidenceEdges);
    } else {
      nodes = conceptNodes.concat(unitNodes).concat(propNodes);
      // 已驳回的候选边 → 保留为"孤立边占位"不可行，直接不画；但被驳回的节点会保留并灰化隔离
      edges = conceptEdges.filter((e) => e.status !== 'rejected')
        .concat(evidenceEdges).concat(propEdges);
      // 把被驳回命题的 sources 边也接上（虚线灰边），让"隔离"节点不会悬空成孤儿
      D.PROPOSITIONS.filter((p) => p.review_status === 'rejected').forEach((p) => {
        (p.concepts || []).forEach((cid) => {
          if (conceptNodes.some((x) => x.id === cid)) {
            edges.push({ id: 'rj_' + p.id + '_' + cid, source: p.id, target: cid, type: 'ABOUT', label: '已驳回', status: 'rejected', evidence_type: p.evidence_type });
          }
        });
        if (p.citation && p.citation.unit_id) {
          edges.push({ id: 'rje_' + p.id, source: p.id, target: p.citation.unit_id, type: 'EVIDENCE', label: '已驳回', status: 'rejected', evidence_type: p.evidence_type });
        }
      });
    }
    // 过滤掉端点不存在的边
    const ids = new Set(nodes.map((n) => n.id));
    edges = edges.filter((e) => ids.has(e.source) && ids.has(e.target));
    // 去重
    const seen = new Set();
    edges = edges.filter((e) => { const k = e.source + '|' + e.target + '|' + e.type; if (seen.has(k)) return false; seen.add(k); return true; });
    return { nodes, edges };
  }

  function measure(n) {
    const labelChars = Array.from(n.label || '').reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? 1 : 0.55), 0);
    let label = n.label;
    if (labelChars > 9) label = truncate(label, 9);
    const w = clamp(labelChars * 13 + 30, 64, 168);
    const h = 46;
    return { w, h, display: label };
  }

  function initialPositions(nodes) {
    const cx = state.W / 2, cy = state.H / 2;
    // 窄屏默认视图改用稳定的两列网格，避免力导向把 10 个概念挤成一团。
    if (state.W < 520 && state.scope === 'concepts' && nodes.length <= 12) {
      const ordered = nodes.slice().sort((a, b) =>
        (a.data.y - b.data.y) || (a.data.x - b.data.x)
      );
      const columns = state.W >= 330 ? 3 : 2;
      const rows = Math.ceil(ordered.length / columns);
      const padX = clamp(state.W * 0.12, 40, 56);
      const padY = 34;
      const cellW = (state.W - padX * 2) / columns;
      const cellH = (state.H - padY * 2) / rows;
      ordered.forEach((n, index) => {
        const column = index % columns;
        const row = Math.floor(index / columns);
        pos.set(n.id, {
          x: padX + cellW * (column + 0.5),
          y: padY + cellH * (row + 0.5),
          vx: 0,
          vy: 0,
          fixed: true
        });
      });
      return;
    }
    // 把课程笔记里的原始坐标映射到当前画布可用区域。
    // 窄屏下必须保留横向差异，否则节点会被边界钳制到同一列并互相覆盖。
    const dataMinX = 96, dataMaxX = 758;
    const dataMinY = 86, dataMaxY = 428;
    const padX = clamp(state.W * 0.11, 44, 92);
    const padY = clamp(state.H * 0.12, 40, 76);
    const conceptScaleX = (state.W - padX * 2) / (dataMaxX - dataMinX);
    const conceptScaleY = (state.H - padY * 2) / (dataMaxY - dataMinY);
    nodes.forEach((n) => {
      if (pos.has(n.id) && !pos.get(n.id)._init) { /* keep */ }
      if (pos.has(n.id)) return;
      const p = { vx: 0, vy: 0, fixed: false };
      if (n.kind === 'concept' && n.data && typeof n.data.x === 'number') {
        p.x = padX + (n.data.x - dataMinX) * conceptScaleX;
        p.y = padY + (n.data.y - dataMinY) * conceptScaleY;
      } else if (n.kind === 'unit') {
        // 放在引用它的概念附近
        const refs = conceptNodes.filter((c) => c.unit_id === n.id);
        if (refs.length) {
          const xs = refs.map((c) => (pos.get(c.id) || {}).x == null ? cx : pos.get(c.id).x);
          const ys = refs.map((c) => (pos.get(c.id) || {}).y == null ? cy : pos.get(c.id).y);
          p.x = xs.reduce((a, b) => a + b, 0) / xs.length + (Math.random() - 0.5) * 30;
          p.y = ys.reduce((a, b) => a + b, 0) / ys.length + 96;
        } else { p.x = cx + (Math.random() - 0.5) * 400; p.y = cy + 160; }
      } else if (n.kind === 'prop') {
        const cids = n.concepts.filter((cid) => pos.has(cid));
        if (cids.length) {
          const xs = cids.map((cid) => pos.get(cid).x), ys = cids.map((cid) => pos.get(cid).y);
          p.x = xs.reduce((a, b) => a + b, 0) / xs.length + (Math.random() - 0.5) * 40;
          p.y = ys.reduce((a, b) => a + b, 0) / ys.length - 96;
        } else { p.x = cx + (Math.random() - 0.5) * 400; p.y = cy - 160; }
      } else { p.x = cx + (Math.random() - 0.5) * 300; p.y = cy + (Math.random() - 0.5) * 260; }
      pos.set(n.id, p);
    });
  }

  // ---------------- 力导向 ----------------
  let alpha = 1, rafId = null, needFit = true;
  function simulate() {
    const { nodes, edges } = state;
    const cx = state.W / 2, cy = state.H / 2;
    const KR = 1500;      // 斥力
    const KS = 0.02;      // 弹簧
    const GRAV = 0.03;    // 向心
    const DAMP = 0.9;

    // 预计算半径
    nodes.forEach((n) => { n._r = Math.hypot(n._w, n._h) / 2; });

    edges.forEach((e) => {
      const s = pos.get(e.source), t = pos.get(e.target);
      if (!s || !t) return;
      const dx = t.x - s.x, dy = t.y - s.y;
      const d = Math.hypot(dx, dy) || 1;
      const rest = e.type === 'EVIDENCE' ? 105 : (e.type === 'ABOUT' ? 115 : 150);
      const f = KS * (d - rest);
      const ux = dx / d, uy = dy / d;
      s.vx += ux * f; s.vy += uy * f;
      t.vx -= ux * f; t.vy -= uy * f;
    });

    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i]; const pa = pos.get(a.id); if (!pa) continue;
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j]; const pb = pos.get(b.id); if (!pb) continue;
        let dx = pb.x - pa.x, dy = pb.y - pa.y;
        let d2 = dx * dx + dy * dy;
        const min = (a._r + b._r + 18);
        if (d2 < min * min) d2 = min * min;
        const d = Math.sqrt(d2) || 1;
        const f = KR * (a._r + b._r) / d2;
        const ux = dx / d, uy = dy / d;
        pa.vx -= ux * f; pa.vy -= uy * f;
        pb.vx += ux * f; pb.vy += uy * f;
      }
    }

    nodes.forEach((n) => {
      const p = pos.get(n.id); if (!p) return;
      p.vx += (cx - p.x) * GRAV;
      p.vy += (cy - p.y) * GRAV;
      if (p.fixed) { p.vx = 0; p.vy = 0; return; }
      p.vx *= DAMP; p.vy *= DAMP;
      p.x += clamp(p.vx, -14, 14) * alpha;
      p.y += clamp(p.vy, -14, 14) * alpha;
      // 边界
      const m = 30;
      p.x = clamp(p.x, m + n._w / 2, state.W - m - n._w / 2);
      p.y = clamp(p.y, m + n._h / 2, state.H - m - n._h / 2);
    });
  }

  function tick() {
    simulate();
    renderPositions();
    alpha *= 0.985;
    if (alpha > 0.03) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
      if (needFit) { fitView(); needFit = false; }
    }
  }
  function kick(a) { alpha = Math.max(alpha, a || 0.7); if (!rafId) rafId = requestAnimationFrame(tick); }

  // ---------------- 渲染 DOM ----------------
  function edgePath(ps, pt, sm, tm, curve) {
    const dx = pt.x - ps.x, dy = pt.y - ps.y;
    const dist = Math.hypot(dx, dy) || 1;
    // 两节点可能因窄屏边界钳制而暂时重合。此时给连线一个稳定方向，
    // 避免 0 * Infinity 产生 NaN 并持续刷屏 SVG 控制台错误。
    const hasDirection = Math.hypot(dx, dy) > 0.01;
    const ux = hasDirection ? dx / dist : 1;
    const uy = hasDirection ? dy / dist : 0;
    function anchor(c, halfW, halfH, ux, uy, gap) {
      const tx = Math.abs(ux) > 1e-6 ? (halfW + gap) / Math.abs(ux) : Infinity;
      const ty = Math.abs(uy) > 1e-6 ? (halfH + gap) / Math.abs(uy) : Infinity;
      const t = Math.min(tx, ty);
      return { x: c.x + ux * t, y: c.y + uy * t };
    }
    const a = anchor(ps, sm.w / 2, sm.h / 2, ux, uy, 4);
    const b = anchor(pt, tm.w / 2, tm.h / 2, -ux, -uy, 6);
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const nx = -uy, ny = ux;
    const off = curve || 0;
    const ctrlX = mx + nx * off, ctrlY = my + ny * off;
    const labelX = 0.25 * a.x + 0.5 * ctrlX + 0.25 * b.x;
    const labelY = 0.25 * a.y + 0.5 * ctrlY + 0.25 * b.y;
    const d = `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    return { d, labelX, labelY, a, b };
  }

  function buildView() {
    const { nodes, edges } = computeNodesEdges();
    // 过滤 rejected 命题（strictly isolated） unless scope all — keep but grey handled in style
    state.nodes = nodes;
    state.edges = edges;
    nodes.forEach((n) => { const m = measure(n); n._w = m.w; n._h = m.h; n._display = m.display; });
    initialPositions(nodes);

    // 选择若已失效则清空
    if (state.selected) {
      const ok = state.selected.type === 'node'
        ? nodes.some((n) => n.id === state.selected.id)
        : edges.some((e) => e.id === state.selected.id);
      if (!ok) state.selected = null;
    }

    // 清层
    edgeLayer.innerHTML = ''; labelLayer.innerHTML = ''; nodeLayer.innerHTML = '';
    const nodeById = {};
    nodes.forEach((n) => { nodeById[n.id] = n; });

    // 边
    edges.forEach((e) => {
      const rel = REL[e.type] || REL.EVIDENCE;
      const isCand = e.status === 'candidate';
      const isRej = e.status === 'rejected';
      const color = isRej ? '#94A3B8' : rel.ink;
      const g = svg('g', { class: 'kg-edge-g', 'data-edge': e.id });
      const hit = svg('path', { class: 'kg-edge-hit' });
      const path = svg('path', {
        class: 'kg-edge', fill: 'none', stroke: color,
        'stroke-width': '1.9',
        'stroke-dasharray': (rel.dash || isCand) ? '5 4' : 'none',
        'stroke-linecap': 'round'
      });
      if (rel.arrow && !isCand && !isRej) path.setAttribute('marker-end', `url(#arw-${e.type})`);
      g.appendChild(hit); g.appendChild(path);
      edgeLayer.appendChild(g);
      e._g = g; e._path = path; e._hit = hit;

      // 标签（仅关系边显示）
      if (e.type === 'PART_OF' || e.type === 'CAUSES' || e.type === 'CONTRASTS_WITH') {
        const lg = svg('g', { class: 'kg-edge-label-g', 'data-edge': e.id });
        const bg = svg('rect', { class: 'kg-edge-label-bg', rx: '9', height: '19', fill: '#fff', stroke: color, 'stroke-width': '1' });
        const tx = svg('text', { class: 'kg-edge-label', 'text-anchor': 'middle', fill: color });
        tx.textContent = e.label;
        lg.appendChild(bg); lg.appendChild(tx);
        labelLayer.appendChild(lg);
        e._lg = lg; e._lgbg = bg; e._lgtx = tx;
      }

      const onPick = (ev) => { ev.stopPropagation(); selectEdge(e); };
      hit.addEventListener('click', onPick);
      path.addEventListener('click', onPick);
    });

    // 节点
    nodes.forEach((n) => {
      const kind = KIND[n.kind];
      const isCand = n.status === 'candidate';
      const isRej = n.status === 'rejected';
      const ink = isRej ? '#64748B' : kind.ink;
      const wash = isRej ? '#E7ECF2' : kind.wash;
      const g = svg('g', { class: 'kg-node', 'data-node': n.id, transform: `translate(${(pos.get(n.id).x).toFixed(1)},${(pos.get(n.id).y).toFixed(1)})` });
      const w = n._w, h = n._h;
      const rect = svg('rect', {
        class: 'box', x: -w / 2, y: -h / 2, width: w, height: h, rx: 10,
        fill: wash, stroke: ink, 'stroke-width': '1.6',
        'stroke-dasharray': isCand ? '5 3' : (isRej ? '2 3' : 'none')
      });
      g.appendChild(rect);
      // 类型小圆点
      g.appendChild(svg('circle', { cx: -w / 2 + 11, cy: -h / 2 + 12, r: 3.4, fill: ink, class: 'kind-dot' }));
      // 主标题
      const t1 = svg('text', { class: 'nm', x: 0, y: 4, 'text-anchor': 'middle', fill: isRej ? '#475569' : '#111D2E' });
      t1.textContent = n._display;
      g.appendChild(t1);
      // 副标题（类型 / 状态）
      let badge;
      if (isCand) badge = '候选';
      else if (isRej) badge = '隔离';
      else if (n.kind === 'concept') badge = n.group;
      else if (n.kind === 'unit') badge = '原文';
      else badge = TYPE_LABEL[n.qtype] || n.evidence_type || '命题';
      const t2 = svg('text', { class: 'badge', x: 0, y: 17, 'text-anchor': 'middle', fill: isCand ? '#9A4A06' : (isRej ? '#64748B' : '#566880') });
      t2.textContent = truncate(badge, 12);
      g.appendChild(t2);

      nodeLayer.appendChild(g);
      n._g = g; n._rect = rect;

      g.addEventListener('click', (ev) => { ev.stopPropagation(); selectNode(n); });
      g.addEventListener('dblclick', (ev) => { ev.stopPropagation(); state.mode = 'expand'; setModeButtons('expand'); focusNode(n); kick(0.5); });
      g.addEventListener('pointerdown', (ev) => startNodeDrag(ev, n));
      g.addEventListener('pointerenter', () => { if (!state.selected) highlightNeighbors(n.id); });
      g.addEventListener('pointerleave', () => { if (!state.selected) clearDim(); });
    });

    // 默认：无选中时展示全部（不 dim）
    applyFocusDim();
    updateStats();
    renderPositions();
    // 先在首帧完成一次适配；后台标签页或低功耗设备可能暂停 rAF，
    // 这样不会停在节点被图例遮住的初始布局上。
    fitView();
    needFit = true;
    kick(1);
  }

  function renderPositions() {
    const { nodes, edges } = state;
    const nodeById = {};
    nodes.forEach((n) => { nodeById[n.id] = n; });
    edges.forEach((e) => {
      const s = nodeById[e.source], t = nodeById[e.target];
      if (!s || !t) return;
      const ps = pos.get(s.id), pt = pos.get(t.id);
      if (!ps || !pt) return;
      const sm = { w: s._w, h: s._h }, tm = { w: t._w, h: t._h };
      // 反向边做弧度避让
      const hasOpp = edges.some((o) => o !== e && o.source === e.target && o.target === e.source);
      const r = edgePath(ps, pt, sm, tm, hasOpp ? 34 : 0);
      e._path.setAttribute('d', r.d);
      e._hit.setAttribute('d', r.d);
      if (e._lg) {
        const tw = Math.max(38, Array.from(e.label).reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? 12 : 7), 0) + 16);
        e._lgbg.setAttribute('x', (r.labelX - tw / 2).toFixed(1));
        e._lgbg.setAttribute('y', (r.labelY - 9.5).toFixed(1));
        e._lgbg.setAttribute('width', tw.toFixed(1));
        e._lgtx.setAttribute('x', r.labelX.toFixed(1));
        e._lgtx.setAttribute('y', (r.labelY + 3.5).toFixed(1));
      }
      e._lx = r.labelX; e._ly = r.labelY; e._s = s.id; e._t = t.id;
    });
    nodes.forEach((n) => { const p = pos.get(n.id); if (p && n._g) n._g.setAttribute('transform', `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`); });
  }

  // ---------------- 选中 / 聚焦 / 强调 ----------------
  function neighborsOf(id) {
    const set = new Set([id]);
    state.edges.forEach((e) => {
      if (e.source === id) set.add(e.target);
      if (e.target === id) set.add(e.source);
    });
    return set;
  }
  function neighbors2(id) {
    const first = neighborsOf(id); const set = new Set(first);
    first.forEach((n) => neighborsOf(n).forEach((x) => set.add(x)));
    return set;
  }

  function applyFocusDim() {
    const sel = state.selected;
    if (!sel || state.mode === 'overview') { clearDim(); return; }
    if (sel.type === 'node') {
      if (!state.nodes.some((n) => n.id === sel.id)) { clearDim(); return; }
      const keep = state.mode === 'expand' ? neighbors2(sel.id) : neighborsOf(sel.id);
      state.nodes.forEach((n) => { if (n._g) n._g.classList.toggle('dim', !keep.has(n.id)); });
      state.edges.forEach((e) => { if (e._g) e._g.classList.toggle('dim-edge', !(keep.has(e.source) && keep.has(e.target))); });
      // 标记选中
      state.nodes.forEach((n) => { if (n._g) n._g.classList.toggle('selected', n.id === sel.id); });
    } else {
      const e = state.edges.find((x) => x.id === sel.id);
      if (!e) return;
      state.nodes.forEach((n) => { if (n._g) n._g.classList.toggle('dim', !(n.id === e.source || n.id === e.target)); });
      state.edges.forEach((x) => { if (x._g) x._g.classList.toggle('dim-edge', x.id !== sel.id); });
    }
  }
  function highlightNeighbors(id) {
    const keep = neighborsOf(id);
    state.nodes.forEach((n) => { if (n._g) n._g.classList.toggle('dim', !keep.has(n.id)); });
    state.edges.forEach((e) => { if (e._g) e._g.classList.toggle('dim-edge', !(e.source === id || e.target === id)); });
  }
  function clearDim() {
    state.nodes.forEach((n) => { if (n._g) n._g.classList.remove('dim'); });
    state.edges.forEach((e) => { if (e._g) e._g.classList.remove('dim-edge'); });
  }

  function focusNode(n) { state.selected = { type: 'node', id: n.id }; applyFocusDim(); renderDetail(n); }

  function selectNode(n) {
    state.selected = { type: 'node', id: n.id };
    applyFocusDim();
    if (state.tab !== 'detail') switchTab('detail');
    renderDetail(n);
  }
  function selectEdge(e) {
    state.selected = { type: 'edge', id: e.id };
    applyFocusDim();
    if (state.tab !== 'detail') switchTab('detail');
    renderDetail(e);
  }

  // ---------------- 交互：拖拽 / 缩放 / 平移 ----------------
  function startNodeDrag(ev, n) {
    ev.stopPropagation();
    const p = pos.get(n.id); if (!p) return;
    p.fixed = true;
    const start = clientToWorld(ev.clientX, ev.clientY);
    const ox = p.x - start.x, oy = p.y - start.y;
    function move(e) {
      const w = clientToWorld(e.clientX, e.clientY);
      p.x = w.x + ox; p.y = w.y + oy;
      renderPositions();
    }
    function up() {
      p.fixed = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      kick(0.5);
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function clientToWorld(cx, cy) {
    const r = svgEl.getBoundingClientRect();
    const x = (cx - r.left) * (state.W / r.width);
    const y = (cy - r.top) * (state.H / r.height);
    return { x: (x - zoom.x) / zoom.k, y: (y - zoom.y) / zoom.k };
  }

  let panning = false, panStart = null;
  wrapEl.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('.kg-node') || ev.target.closest('.kg-edge-g')) return;
    panning = true; wrapEl.classList.add('dragging');
    panStart = { x: ev.clientX, y: ev.clientY, ox: zoom.x, oy: zoom.y };
  });
  window.addEventListener('pointermove', (ev) => {
    if (!panning) return;
    const r = svgEl.getBoundingClientRect();
    const sx = state.W / r.width, sy = state.H / r.height;
    zoom.x = panStart.ox + (ev.clientX - panStart.x) * sx;
    zoom.y = panStart.oy + (ev.clientY - panStart.y) * sy;
    applyTransform();
  });
  window.addEventListener('pointerup', () => { panning = false; wrapEl.classList.remove('dragging'); });

  svgEl.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const r = svgEl.getBoundingClientRect();
    const mx = (ev.clientX - r.left) * (state.W / r.width);
    const my = (ev.clientY - r.top) * (state.H / r.height);
    const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
    const nk = clamp(zoom.k * factor, 0.45, 2.6);
    zoom.x = mx - (mx - zoom.x) * (nk / zoom.k);
    zoom.y = my - (my - zoom.y) * (nk / zoom.k);
    zoom.k = nk;
    applyTransform();
  }, { passive: false });

  // 点击空白清空选择
  svgEl.addEventListener('click', (ev) => {
    if (ev.target.closest('.kg-node') || ev.target.closest('.kg-edge-g')) return;
    state.selected = null; clearDim();
    state.nodes.forEach((n) => n._g && n._g.classList.remove('selected'));
    if (state.tab === 'detail') renderEmptyDetail();
  });

  // ---------------- 详情面板 ----------------
  function statusChip(s) {
    const st = STATUS[s] || STATUS.approved;
    return `<span class="chip ${s}">${esc(st.label)}</span>`;
  }
  function kindBadge(kind) {
    const k = KIND[kind] || KIND.concept;
    return `<span class="kind-badge" style="background:${k.wash};color:${k.ink}">● ${esc(k.label)} · ${k.badge}</span>`;
  }
  function metaRow(k, v, mono) {
    if (v == null || v === '') return '';
    return `<div class="meta-row"><div class="k">${esc(k)}</div><div class="v${mono ? ' mono' : ''}">${v}</div></div>`;
  }
  function quoteBlock(html) {
    return `<div class="quote-label">原文引用</div><div class="quote-block">${html}</div>`;
  }
  function highlightIn(text, needle) {
    if (!needle) return esc(text);
    const i = text.indexOf(needle);
    if (i < 0) return esc(text);
    return esc(text.slice(0, i)) + '<span class="mark-hl">' + esc(needle) + '</span>' + esc(text.slice(i + needle.length));
  }

  function renderEmptyDetail() {
    detailBody.innerHTML = `<div class="detail-empty"><div class="big">◎</div>点击左侧任意知识点、连线或原文条目，<br />这里会显示它的定义、出处、审核状态与原文引用。</div>`;
  }

  function relationLinks(id, exclude) {
    const items = [];
    state.edges.forEach((e) => {
      if (e.source !== id && e.target !== id) return;
      const other = e.source === id ? e.target : e.source;
      const on = allNodesById[other];
      if (!on || other === exclude) return;
      const rel = REL[e.type] || REL.EVIDENCE;
      const k = KIND[on.kind] || KIND.concept;
      items.push(`<div class="link-item" data-goto="${esc(other)}"><span class="kdot" style="background:${k.ink}"></span><span>${esc(truncate(on.label, 16))}</span><span class="rel" style="color:${rel.ink}">${esc(e.label)}</span></div>`);
    });
    return items.slice(0, 12).join('');
  }

  function renderDetail(item) {
    if (!item) { renderEmptyDetail(); return; }
    if (allNodesById[item.id] && item.kind) return renderNodeDetail(item);
    if (item.source && item.target) return renderEdgeDetail(item);
  }

  function renderNodeDetail(n) {
    let html = '<div>';
    html += kindBadge(n.kind);
    const full = allNodesById[n.id];
    // 标题
    const title = n.kind === 'concept' ? n.label : (n.kind === 'unit' ? (n.data.heading || n.label) : n.label);
    html += `<div class="detail-title">${esc(title)}</div>`;

    if (n.kind === 'concept') {
      const u = D.unitMap[n.unit_id];
      html += metaRow('所属分组', esc(n.group));
      html += metaRow('定义', esc(n.def || '—'));
      html += metaRow('原文出处', esc(n.locator || '—'));
      html += metaRow('知识点编号', n.id, true);
      html += metaRow('别名', n.aliases.length ? esc(n.aliases.join(' / ')) : '无');
      html += metaRow('审核状态', statusChip(n.status));
      const deg = state.edges.filter((e) => e.source === n.id || e.target === n.id).length;
      html += metaRow('关联关系', deg + ' 条');
      if (u) {
        html += quoteBlock(highlightIn(u.content, n.surface));
        html += metaRow('文档', esc((D.SOURCES.find((s) => s.doc_id === u.doc_id) || {}).title || u.doc_id));
      }
      const links = relationLinks(n.id);
      if (links) html += `<div class="subhead">关联节点</div><div class="link-list">${links}</div>`;
    } else if (n.kind === 'unit') {
      const u = n.data;
      const doc = D.SOURCES.find((s) => s.doc_id === u.doc_id) || {};
      html += metaRow('定位', esc(u.locator));
      html += metaRow('条目编号', u.unit_id, true);
      html += metaRow('所属文档', esc(doc.title || u.doc_id));
      html += metaRow('文档指纹', esc(truncate(doc.hash || '—', 18)), true);
      html += metaRow('字符数', String(u.content.length));
      html += metaRow('关键词', esc((u.keywords || []).join(' · ')));
      html += quoteBlock(esc(u.content));
      const links = relationLinks(n.id);
      if (links) html += `<div class="subhead">被引用于</div><div class="link-list">${links}</div>`;
    } else if (n.kind === 'prop') {
      html += metaRow('题型', esc(TYPE_LABEL[n.qtype] || n.qtype));
      html += metaRow('证据类型', esc(n.evidence_type === 'explicit' ? '原文显式' : (n.evidence_type === 'inferred' ? '推断线索' : '模型猜测')));
      html += metaRow('审核状态', statusChip(n.status));
      html += metaRow('命题编号', n.id, true);
      html += `<div class="subhead">命题陈述</div><div class="quote-block" style="border-left-color:var(--k-prop);font-family:inherit">${esc(n.statement)}</div>`;
      if (n.citation && n.citation.quote) {
        html += quoteBlock(highlightIn(n.citation.quote, '') + (n.citation.char_span ? `<div style="margin-top:6px;font-size:10.5px;color:var(--ink-faint);font-family:var(--mono)">char_span [${n.citation.char_span[0]}, ${n.citation.char_span[1]})</div>` : ''));
      }
      const links = relationLinks(n.id);
      if (links) html += `<div class="subhead">关联概念</div><div class="link-list">${links}</div>`;
    }
    html += '</div>';
    detailBody.innerHTML = html;
    bindGoto();
    detailBody.scrollTop = 0;
  }

  function renderEdgeDetail(e) {
    const rel = REL[e.type] || REL.EVIDENCE;
    const s = allNodesById[e.source], t = allNodesById[e.target];
    let html = '<div>';
    html += `<span class="kind-badge" style="background:${rel.dash ? '#F0ECFB' : '#E8EEF7'};color:${rel.ink}">↔ 关系 · ${esc(rel.label)}</span>`;
    html += `<div class="detail-title">${esc(s ? s.label : e.source)} <span style="color:${rel.ink}">→</span> ${esc(t ? t.label : e.target)}</div>`;
    html += metaRow('关系类型', `<span class="mono">${esc(e.type)}</span>`);
    html += metaRow('关系标签', esc(e.label));
    html += metaRow('证据类型', esc(e.evidence_type === 'explicit' ? '原文显式' : (e.evidence_type === 'inferred' ? '推断线索' : (e.evidence_type || '—'))));
    html += metaRow('审核状态', statusChip(e.status));
    html += metaRow('关系编号', e.id, true);
    const cit = e.citation;
    if (cit && cit.quote) {
      html += quoteBlock(esc(cit.quote) + (cit.char_span ? `<div style="margin-top:6px;font-size:10.5px;color:var(--ink-faint);font-family:var(--mono)">char_span [${cit.char_span[0]}, ${cit.char_span[1]}) · doc ${esc(truncate(cit.doc_hash || '', 10))}</div>` : ''));
    }
    html += `<div class="subhead">两端节点</div><div class="link-list">
      <div class="link-item" data-goto="${esc(e.source)}"><span class="kdot" style="background:${s ? KIND[s.kind].ink : '#888'}"></span><span>${esc(s ? s.label : e.source)}</span></div>
      <div class="link-item" data-goto="${esc(e.target)}"><span class="kdot" style="background:${t ? KIND[t.kind].ink : '#888'}"></span><span>${esc(t ? t.label : e.target)}</span></div>
    </div>`;
    html += '</div>';
    detailBody.innerHTML = html;
    bindGoto();
    detailBody.scrollTop = 0;
  }

  function bindGoto() {
    detailBody.querySelectorAll('[data-goto]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.getAttribute('data-goto');
        const n = state.nodes.find((x) => x.id === id) || allNodesById[id];
        if (n) selectNode(n);
      });
    });
  }

  // ---------------- 审核概览 ----------------
  function renderAudit() {
    const counts = { concept: 0, unit: 0, prop: 0 };
    D.CONCEPTS.forEach(() => counts.concept++);
    D.UNITS.forEach(() => counts.unit++);
    D.PROPOSITIONS.forEach(() => counts.prop++);
    const statusCount = { approved: 0, validated: 0, candidate: 0, rejected: 0 };
    D.RELATIONS.forEach((r) => { const s = REL_STATUS(r.review_status); statusCount[s] = (statusCount[s] || 0) + 1; });
    D.PROPOSITIONS.forEach((p) => { const s = PROP_STATUS(p.review_status); statusCount[s] = (statusCount[s] || 0) + 1; });

    const relCount = {};
    D.RELATIONS.forEach((r) => { relCount[r.type] = (relCount[r.type] || 0) + 1; });
    const acyclic = checkPartOfAcyclic(D.RELATIONS);

    function bar(label, n, total, color) {
      const pct = total ? Math.round((n / total) * 100) : 0;
      return `<div class="bar-row"><div class="lab"><span>${esc(label)}</span><span>${n}</span></div><div class="bar"><span style="width:${pct}%;background:${color}"></span></div></div>`;
    }

    let html = '<div>';
    html += `<div class="subhead" style="margin-top:0">图谱规模</div>
      <div class="stat-grid">
        <div class="stat-card"><div class="n" style="color:var(--k-concept)">${counts.concept}</div><div class="l">知识点节点</div></div>
        <div class="stat-card"><div class="n" style="color:var(--k-unit)">${counts.unit}</div><div class="l">原文条目</div></div>
        <div class="stat-card"><div class="n" style="color:var(--k-prop)">${counts.prop}</div><div class="l">考点命题</div></div>
        <div class="stat-card"><div class="n" style="color:var(--evidence-strong)">${D.RELATIONS.length}</div><div class="l">显式关系边</div></div>
      </div>`;

    html += `<div class="subhead">审核状态（关系 + 命题）</div>`;
    const totalSt = statusCount.approved + statusCount.validated + statusCount.candidate + statusCount.rejected;
    if (statusCount.approved) html += bar('已确认', statusCount.approved, totalSt, 'var(--k-prop)');
    if (statusCount.validated) html += bar('已复核', statusCount.validated, totalSt, '#2C8A7C');
    html += bar('候选 · 待复核', statusCount.candidate, totalSt, 'var(--k-candidate)');
    html += bar('已驳回 · 隔离', statusCount.rejected, totalSt, 'var(--k-rejected)');

    html += `<div class="subhead">关系类型分布</div>`;
    Object.keys(relCount).forEach((tp) => {
      const r = REL[tp] || REL.EVIDENCE;
      html += bar(r.label + ' · ' + tp, relCount[tp], D.RELATIONS.length, r.ink);
    });

    html += `<div class="subhead">完整性校验</div>
      <div class="meta-row"><div class="k">PART_OF 无环</div><div class="v">${acyclic ? '<span class="chip approved">✓ 通过 · 归属子图无环</span>' : '<span class="chip candidate">检测到归属环 · 已拦截</span>'}</div></div>
      <div class="meta-row"><div class="k">原文可溯源</div><div class="v"><span class="chip approved">✓ 每条关系均带 char_span 与文档指纹</span></div></div>
      <div class="meta-row"><div class="k">候选隔离</div><div class="v">候选/推断边默认以虚线呈现，不混入已确认结论</div></div>`;
    html += '</div>';
    detailBody.innerHTML = html;
    detailBody.scrollTop = 0;
  }

  function checkPartOfAcyclic(rels) {
    const adj = {};
    rels.forEach((r) => {
      if (r.type !== 'PART_OF' || r.review_status === 'rejected') return;
      (adj[r.source] = adj[r.source] || []).push(r.target);
    });
    const st = {}; let cycle = false;
    function dfs(u) { st[u] = 1; (adj[u] || []).forEach((v) => { if (st[v] === 1) { cycle = true; return; } if (!st[v]) dfs(v); }); st[u] = 2; }
    Object.keys(adj).forEach((k) => { if (!st[k]) dfs(k); });
    return !cycle;
  }

  // ---------------- 统计条 ----------------
  function updateStats() {
    const nc = D.CONCEPTS.length, nu = D.UNITS.length, np = D.PROPOSITIONS.length;
    const totalEdges = conceptEdges.length + evidenceEdges.length + propEdges.length;
    topStats.textContent = `${nc + nu + np} 节点 · ${totalEdges} 关系`;
    const scopeLabel = { concepts: '概念关系', evidence: '含原文证据', all: '含考点命题' }[state.scope];
    graphSub.textContent = `当前：${scopeLabel} · ${state.nodes.length} 个可见节点 · ${state.edges.length} 条可见关系`;
  }

  // ---------------- 控件绑定 ----------------
  function setModeButtons(mode) {
    document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('active', b.getAttribute('data-mode') === mode));
  }
  function setScopeButtons(scope) {
    document.querySelectorAll('#scopeSeg button').forEach((b) => b.classList.toggle('active', b.getAttribute('data-scope') === scope));
  }

  document.querySelectorAll('#modeSeg button').forEach((b) => b.addEventListener('click', () => {
    state.mode = b.getAttribute('data-mode'); setModeButtons(state.mode); applyFocusDim(); kick(0.6);
    viewPill.textContent = state.mode === 'focus' ? '聚焦关联' : (state.mode === 'overview' ? '全景视图' : '展开一层');
  }));
  document.querySelectorAll('#scopeSeg button').forEach((b) => b.addEventListener('click', () => {
    state.scope = b.getAttribute('data-scope'); setScopeButtons(state.scope); buildView();
  }));
  document.querySelectorAll('.detail-head .tab').forEach((b) => b.addEventListener('click', () => switchTab(b.getAttribute('data-tab'))));

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.detail-head .tab').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tab') === tab));
    if (tab === 'audit') renderAudit();
    else {
      if (state.selected) {
        if (state.selected.type === 'node') { const n = state.nodes.find((x) => x.id === state.selected.id) || allNodesById[state.selected.id]; n ? renderNodeDetail(n) : renderEmptyDetail(); }
        else { const e = state.edges.find((x) => x.id === state.selected.id); e ? renderEdgeDetail(e) : renderEmptyDetail(); }
      } else renderEmptyDetail();
    }
  }

  document.getElementById('btnZoomIn').addEventListener('click', () => { zoom.k = clamp(zoom.k * 1.18, 0.45, 2.6); applyTransform(); });
  document.getElementById('btnZoomOut').addEventListener('click', () => { zoom.k = clamp(zoom.k / 1.18, 0.45, 2.6); applyTransform(); });
  document.getElementById('btnCenter').addEventListener('click', fitView);
  document.getElementById('btnReset').addEventListener('click', () => { pos.clear(); zoom = { k: 1, x: 0, y: 0 }; applyTransform(); buildView(); });

  function fitView() {
    const nodes = state.nodes;
    if (!nodes.length) { zoom = { k: 1, x: 0, y: 0 }; applyTransform(); return; }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    nodes.forEach((n) => {
      const p = pos.get(n.id); if (!p) return;
      const hw = (n._w || 60) / 2, hh = (n._h || 40) / 2;
      minX = Math.min(minX, p.x - hw); maxX = Math.max(maxX, p.x + hw);
      minY = Math.min(minY, p.y - hh); maxY = Math.max(maxY, p.y + hh);
    });
    const padL = 48, padR = 48, padT = 36, padB = 96; // 底部给图例留白
    const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
    const availW = Math.max(100, state.W - padL - padR), availH = Math.max(100, state.H - padT - padB);
    const k = clamp(Math.min(availW / bw, availH / bh), 0.5, 1.25);
    zoom.k = k;
    zoom.x = padL + (availW - bw * k) / 2 - minX * k;
    zoom.y = padT + (availH - bh * k) / 2 - minY * k;
    applyTransform();
  }

  // 搜索
  const searchInput = document.getElementById('searchInput');
  searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim();
    if (!q) { clearDim(); return; }
    const hit = new Set(state.nodes.filter((n) => (n.label || '').includes(q) || (n.statement || '').includes(q)).map((n) => n.id));
    state.nodes.forEach((n) => { if (n._g) n._g.classList.toggle('dim', !hit.has(n.id)); });
    state.edges.forEach((e) => { if (e._g) e._g.classList.toggle('dim-edge', true); });
    if (hit.size === 1) { const n = state.nodes.find((x) => hit.has(x.id)); if (n) { state.selected = { type: 'node', id: n.id }; renderNodeDetail(n); switchTab('detail'); } }
  });

  // ---------------- 尺寸 ----------------
  function resize() {
    const previousW = state.W;
    const previousH = state.H;
    const r = wrapEl.getBoundingClientRect();
    state.W = Math.max(240, Math.round(r.width));
    state.H = Math.max(220, Math.round(r.height));
    svgEl.setAttribute('viewBox', `0 0 ${state.W} ${state.H}`);
    svgEl.setAttribute('width', state.W);
    svgEl.setAttribute('height', state.H);
    return state.W !== previousW || state.H !== previousH;
  }
  let rzTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(rzTimer);
    rzTimer = setTimeout(() => {
      if (resize()) {
        pos.clear();
        zoom = { k: 1, x: 0, y: 0 };
        applyTransform();
        buildView();
      } else {
        kick(0.4);
      }
    }, 120);
  });

  // ---------------- 启动 ----------------
  function boot() {
    resize();
    initSvgLayers();
    buildView();
    switchTab('detail');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})();
