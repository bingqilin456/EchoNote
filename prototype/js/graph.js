/* EchoNote 知返 · 交互式知识图谱 SVG 渲染模块
 * 支持：PART_OF / CAUSES / CONTRASTS_WITH 三类主关系、消歧合并别名实时展示、
 * 未确认候选边隔离显示、点击节点/边溯源原文、PART_OF 归属无环校验、复盘状态着色
 */
(function (global) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  const REL_COLORS = {
    PART_OF: '#1B3A63',
    CAUSES: '#B45309',
    CONTRASTS_WITH: '#0F6A5E'
  };

  function el(tag, attrs, text) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => node.setAttribute(k, String(attrs[k])));
    }
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // 检测 PART_OF 归属子图是否存在环（S6 / L15）
  function checkPartOfAcyclic(relations) {
    const adj = {};
    relations.forEach((r) => {
      if (r.type !== 'PART_OF' || r.review_status === 'rejected') return;
      if (!adj[r.source]) adj[r.source] = [];
      adj[r.source].push(r.target);
    });
    const state = {};
    let hasCycle = false;
    function dfs(u) {
      state[u] = 1;
      const nexts = adj[u] || [];
      for (let i = 0; i < nexts.length; i++) {
        const v = nexts[i];
        if (state[v] === 1) {
          hasCycle = true;
          return;
        }
        if (!state[v]) dfs(v);
      }
      state[u] = 2;
    }
    Object.keys(adj).forEach((k) => {
      if (!state[k]) dfs(k);
    });
    return !hasCycle;
  }

  function renderGraph(svgEl, options) {
    const {
      concepts,
      relations,
      filterType = 'ALL',
      showCandidates = true,
      selectedConceptId = null,
      selectedRelationId = null,
      conceptStatusMap = null,
      onSelectConcept,
      onSelectRelation
    } = options;

    while (svgEl.firstChild) svgEl.removeChild(svgEl.firstChild);
    svgEl.setAttribute('viewBox', '0 0 860 490');
    svgEl.setAttribute('role', 'img');
    svgEl.setAttribute('aria-label', '操作系统知识图谱：概念节点与归属、因果、对比关系');

    // Defs: crisp arrowheads
    const defs = el('defs');
    Object.keys(REL_COLORS).forEach((type) => {
      const marker = el('marker', {
        id: `arrow-${type}-${svgEl.id || 'g'}`,
        viewBox: '0 0 10 10',
        refX: '9',
        refY: '5',
        markerWidth: '7',
        markerHeight: '7',
        orient: 'auto-start-reverse'
      });
      marker.appendChild(el('path', {
        d: 'M 0 1.5 L 10 5 L 0 8.5 z',
        fill: REL_COLORS[type]
      }));
      defs.appendChild(marker);
    });
    svgEl.appendChild(defs);

    const conceptById = {};
    concepts.forEach((c) => { conceptById[c.id] = c; });

    // Clean architectural group zones
    const zones = [
      { x: 18, y: 18, w: 386, h: 214, label: '进程与临界区' },
      { x: 426, y: 18, w: 416, h: 168, label: '信号量与管程同步' },
      { x: 18, y: 282, w: 824, h: 190, label: '互斥条件、死锁机制与处理策略' }
    ];
    const zoneLayer = el('g', { class: 'graph-zones' });
    zones.forEach((z) => {
      zoneLayer.appendChild(el('rect', {
        x: z.x, y: z.y, width: z.w, height: z.h, rx: 10,
        fill: '#FFFFFF',
        'fill-opacity': '0.58',
        stroke: '#D8E2EE',
        'stroke-width': '1'
      }));
      zoneLayer.appendChild(el('text', {
        x: z.x + 14, y: z.y + 20,
        fill: '#566880',
        'font-size': '11.5',
        'font-weight': '600'
      }, z.label));
    });
    svgEl.appendChild(zoneLayer);

    // Precompute node geometry and styling so edges anchor cleanly to node borders
    const nodeMetaById = {};
    concepts.forEach((c) => {
      const isSelected = selectedConceptId === c.id;
      const status = conceptStatusMap ? conceptStatusMap[c.id] : null;
      const hasAliases = Array.isArray(c.aliases) && c.aliases.length > 0;

      let fill = '#FFFFFF';
      let stroke = '#1B3A63';
      let textColor = '#111D2E';
      let badgeText = hasAliases ? `${c.unit_id} · ${c.aliases.join('/')}` : c.unit_id;

      if (status === 'incorrect') {
        fill = '#FDECEC';
        stroke = '#A91D22';
        textColor = '#7F1D1D';
        badgeText = '本次错答';
      } else if (status === 'partially_correct') {
        fill = '#FEF3C7';
        stroke = '#B45309';
        textColor = '#78350F';
        badgeText = '部分正确';
      } else if (status === 'correct') {
        fill = '#E4F5F2';
        stroke = '#0F6A5E';
        textColor = '#0F5149';
        badgeText = '本次正确';
      } else if (status === 'unanswerable' || status === 'skipped') {
        fill = '#E7ECF2';
        stroke = '#64748B';
        textColor = '#334155';
        badgeText = status === 'skipped' ? '已跳过' : '无法判定';
      }

      if (isSelected) {
        stroke = '#B45309';
      }

      const w = Math.max(96, c.name.length * 16 + 34, hasAliases ? badgeText.length * 7.5 + 20 : 0);
      const h = 44;
      nodeMetaById[c.id] = { isSelected, status, hasAliases, fill, stroke, textColor, badgeText, w, h };
    });

    function anchorOnRect(cx, cy, hw, hh, ux, uy, gap) {
      const tx = Math.abs(ux) > 1e-6 ? (hw + gap) / Math.abs(ux) : Infinity;
      const ty = Math.abs(uy) > 1e-6 ? (hh + gap) / Math.abs(uy) : Infinity;
      const tBorder = Math.min(tx, ty);
      return {
        x: cx + ux * tBorder,
        y: cy + uy * tBorder
      };
    }

    // Draw relations
    const edgeLayer = el('g', { class: 'graph-edges' });
    relations.forEach((r) => {
      if (r.review_status === 'rejected') return;
      if (!showCandidates && r.review_status !== 'approved') return;
      if (filterType !== 'ALL' && r.type !== filterType) return;

      const s = conceptById[r.source];
      const t = conceptById[r.target];
      if (!s || !t) return;

      const sm = nodeMetaById[s.id];
      const tm = nodeMetaById[t.id];
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;

      const hasOpposite = relations.some((o) =>
        o.review_status !== 'rejected' &&
        (showCandidates || o.review_status === 'approved') &&
        o.source === r.target && o.target === r.source && o.id !== r.id
      );
      const nx = -uy;
      const ny = ux;
      const curveOffset = hasOpposite ? 44 : 0;
      const rawMidX = (s.x + t.x) / 2 + nx * curveOffset;
      const rawMidY = (s.y + t.y) / 2 + ny * curveOffset;

      // Aim endpoints toward the curve control point so curved edges exit cleanly
      const sDirX = hasOpposite ? rawMidX - s.x : dx;
      const sDirY = hasOpposite ? rawMidY - s.y : dy;
      const sLen = Math.hypot(sDirX, sDirY) || 1;
      const tDirX = hasOpposite ? rawMidX - t.x : -dx;
      const tDirY = hasOpposite ? rawMidY - t.y : -dy;
      const tLen = Math.hypot(tDirX, tDirY) || 1;

      const pStart = anchorOnRect(s.x, s.y, sm.w / 2, sm.h / 2, sDirX / sLen, sDirY / sLen, 3);
      const pEnd = anchorOnRect(t.x, t.y, tm.w / 2, tm.h / 2, tDirX / tLen, tDirY / tLen, 5);
      const x1 = pStart.x;
      const y1 = pStart.y;
      const x2 = pEnd.x;
      const y2 = pEnd.y;

      const ctrlX = (x1 + x2) / 2 + nx * curveOffset;
      const ctrlY = (y1 + y2) / 2 + ny * curveOffset;
      // True midpoint on quadratic Bezier (t = 0.5) so label sits directly on the arc
      const labelX = 0.25 * x1 + 0.5 * ctrlX + 0.25 * x2;
      const labelY = 0.25 * y1 + 0.5 * ctrlY + 0.25 * y2;

      const isSelected = selectedRelationId === r.id;
      const isCandidate = r.review_status !== 'approved';
      const strokeColor = isCandidate ? '#64748B' : (REL_COLORS[r.type] || '#475569');

      const gEdge = el('g', {
        style: 'cursor:pointer;',
        tabindex: '0',
        role: 'button',
        'aria-label': `${s.name} ${r.label} ${t.name}`
      });

      const dPath = `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      gEdge.appendChild(el('path', {
        d: dPath,
        fill: 'none',
        stroke: 'transparent',
        'stroke-width': '16'
      }));

      const pathAttrs = {
        d: dPath,
        fill: 'none',
        stroke: strokeColor,
        'stroke-width': isSelected ? '3' : '1.9',
        'stroke-dasharray': isCandidate ? '5 4' : (r.type === 'CONTRASTS_WITH' ? '6 3' : 'none')
      };
      if (!isCandidate && r.type !== 'CONTRASTS_WITH') {
        pathAttrs['marker-end'] = `url(#arrow-${r.type}-${svgEl.id || 'g'})`;
      }
      gEdge.appendChild(el('path', pathAttrs));

      const labelW = Math.max(40, r.label.length * 12 + 16);
      gEdge.appendChild(el('rect', {
        class: 'graph-edge-pill',
        x: (labelX - labelW / 2).toFixed(1),
        y: (labelY - 10.5).toFixed(1),
        width: labelW,
        height: 21,
        rx: 10,
        fill: isSelected ? '#FEF0C7' : '#FFFFFF',
        stroke: isSelected ? '#B45309' : strokeColor,
        'stroke-width': isSelected ? '1.7' : '1'
      }));
      gEdge.appendChild(el('text', {
        x: labelX.toFixed(1),
        y: (labelY + 4).toFixed(1),
        'text-anchor': 'middle',
        fill: isSelected ? '#9A4A06' : strokeColor,
        'font-size': '11',
        'font-weight': '600'
      }, r.label));

      const handler = () => {
        if (onSelectRelation) onSelectRelation(r);
      };
      gEdge.addEventListener('click', handler);
      gEdge.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handler();
        }
      });

      edgeLayer.appendChild(gEdge);
    });
    svgEl.appendChild(edgeLayer);

    // Draw concept nodes
    const nodeLayer = el('g', { class: 'graph-nodes' });
    concepts.forEach((c) => {
      const { isSelected, status, hasAliases, fill, stroke, textColor, badgeText, w, h } = nodeMetaById[c.id];
      const gNode = el('g', {
        transform: `translate(${c.x - w / 2}, ${c.y - h / 2})`,
        style: 'cursor:pointer;',
        tabindex: '0',
        role: 'button',
        'aria-label': `概念 ${c.name}，出自 ${c.unit_id}${hasAliases ? '，已合并别名 ' + c.aliases.join('、') : ''}`
      });

      gNode.appendChild(el('rect', {
        class: 'graph-node-rect',
        x: 0, y: 0, width: w, height: h, rx: 10,
        fill,
        stroke,
        'stroke-width': isSelected ? '2.6' : '1.6'
      }));

      gNode.appendChild(el('text', {
        x: w / 2,
        y: 19,
        'text-anchor': 'middle',
        fill: textColor,
        'font-size': '13',
        'font-weight': '700'
      }, c.name));

      gNode.appendChild(el('text', {
        x: w / 2,
        y: 35,
        'text-anchor': 'middle',
        fill: hasAliases && !status ? '#9A4A06' : '#566880',
        'font-size': '10.5',
        'font-family': 'JetBrains Mono, monospace'
      }, badgeText));

      const handler = () => {
        if (onSelectConcept) onSelectConcept(c);
      };
      gNode.addEventListener('click', handler);
      gNode.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handler();
        }
      });

      nodeLayer.appendChild(gNode);
    });
    svgEl.appendChild(nodeLayer);
  }

  global.ECHONOTE_GRAPH = {
    renderGraph,
    checkPartOfAcyclic
  };
})(window);
