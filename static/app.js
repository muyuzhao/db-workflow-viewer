const state = {
  table: "workflow_group",
  items: [],
  selectedId: null,
  graph: null,
  transform: { x: 0, y: 0, scale: 1 },
  pointer: null,
  sidebarCollapsed: false,
  selectedEdgeKey: null,
  focusedNodeKey: null,
};

const elements = {
  canvas: document.querySelector("#graph-canvas"),
  viewport: document.querySelector("#viewport"),
  edges: document.querySelector("#edges-layer"),
  nodes: document.querySelector("#nodes-layer"),
  empty: document.querySelector("#empty-state"),
  list: document.querySelector("#workflow-list"),
  search: document.querySelector("#search-input"),
  title: document.querySelector("#graph-title"),
  tableLabel: document.querySelector("#table-label"),
  stats: document.querySelector("#graph-stats"),
  connectionLabel: document.querySelector("#connection-label"),
  dialog: document.querySelector("#connect-dialog"),
  form: document.querySelector("#connect-form"),
  dbPath: document.querySelector("#db-path"),
  dbPassword: document.querySelector("#db-password"),
  connectError: document.querySelector("#connect-error"),
  submitConnect: document.querySelector("#submit-connect"),
  detail: document.querySelector("#detail-panel"),
  detailTitle: document.querySelector("#detail-title"),
  detailSummary: document.querySelector("#detail-summary"),
  detailJson: document.querySelector("#detail-json"),
  graphWarning: document.querySelector("#graph-warning"),
  zoomLabel: document.querySelector("#zoom-label"),
  sidebar: document.querySelector(".sidebar"),
  sidebarToggle: document.querySelector("#sidebar-toggle"),
  copyToast: document.querySelector("#copy-toast"),
};

let copyToastTimer = null;

const svg = (tag, attributes = {}) => {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
  return element;
};

const request = async (url, options) => {
  const response = await fetch(url, options);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "请求失败");
  return payload;
};

const escapeText = (value) => String(value ?? "");
const escapeHtml = (value) => escapeText(value).replace(
  /[&<>"']/g,
  (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character],
);

function showConnectDialog() {
  elements.connectError.textContent = "";
  if (!elements.dialog.open) elements.dialog.showModal();
  setTimeout(() => elements.dbPassword.focus(), 50);
}

async function connectDatabase(event) {
  event.preventDefault();
  elements.submitConnect.disabled = true;
  elements.submitConnect.textContent = "正在打开…";
  elements.connectError.textContent = "";
  try {
    const result = await request("/api/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: elements.dbPath.value.trim(), password: elements.dbPassword.value }),
    });
    elements.connectionLabel.textContent = result.path;
    document.querySelector("#group-count").textContent = result.counts.workflow_group;
    document.querySelector("#library-count").textContent = result.counts.workflow_library;
    elements.dbPassword.value = "";
    elements.dialog.close();
    await loadItems();
  } catch (error) {
    elements.connectError.textContent = error.message;
  } finally {
    elements.submitConnect.disabled = false;
    elements.submitConnect.textContent = "打开数据库";
  }
}

async function loadItems() {
  elements.list.innerHTML = '<div class="workflow-empty">正在读取…</div>';
  try {
    const data = await request(`/api/items?table=${state.table}`);
    state.items = data.items;
    state.selectedId = null;
    renderList();
    if (state.items.length) await loadGraph(state.items[0].id);
  } catch (error) {
    elements.list.innerHTML = `<div class="workflow-empty">${escapeHtml(error.message)}<br>请重新连接数据库</div>`;
    showConnectDialog();
  }
}

function renderList() {
  const query = elements.search.value.trim().toLowerCase();
  const filtered = state.items.filter((item) =>
    [item.id, item.name, item.note, item.server_type, ...(item.functions || [])].some((value) =>
      escapeText(value).toLowerCase().includes(query),
    ),
  );
  elements.list.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement("div");
    empty.className = "workflow-empty";
    empty.textContent = state.items.length ? "没有匹配的工作流" : "该表没有数据";
    elements.list.append(empty);
    return;
  }
  filtered.forEach((item) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `workflow-item${item.id === state.selectedId ? " active" : ""}`;
    const name = document.createElement("span");
    name.className = "workflow-name";
    name.textContent = item.name || `Workflow #${item.id}`;
    const note = document.createElement("span");
    note.className = "workflow-note";
    note.textContent = item.note || "";
    const meta = document.createElement("span");
    meta.className = "workflow-meta";
    meta.innerHTML = `<span>ID ${item.id}</span><span>${item.node_count} FUNCS</span><span>${state.table === "workflow_group" ? `SERVER ${item.server_type}` : "LIBRARY"}</span>`;
    button.append(name);
    if (item.note) button.append(note);
    button.append(meta);
    button.addEventListener("click", () => loadGraph(item.id));
    elements.list.append(button);
  });
}

async function loadGraph(id) {
  try {
    state.selectedId = id;
    renderList();
    const graph = await request(`/api/graph?table=${state.table}&id=${encodeURIComponent(id)}`);
    state.graph = graph;
    elements.title.textContent = graph.title;
    elements.tableLabel.textContent = state.table.replace("_", " ").toUpperCase();
    const warning = graph.warnings?.[0]?.message || "";
    elements.graphWarning.textContent = warning;
    elements.graphWarning.classList.toggle("visible", Boolean(warning));
    elements.stats.innerHTML = [
      [graph.functionNodeCount, "函数节点"],
      [graph.outputNodeCount ?? graph.nodes.filter((node) => node.kind === "sink").length, "最终输出"],
      [graph.edges.length, "连线"],
    ].map(([value, label]) => `<div class="stat"><strong>${value}</strong><span>${label}</span></div>`).join("");
    renderGraph();
    closeDetails();
    requestAnimationFrame(fitGraph);
  } catch (error) {
    elements.empty.classList.remove("hidden");
    elements.empty.querySelector("h3").textContent = "无法读取工作流";
    elements.empty.querySelector("p").textContent = error.message;
  }
}

function nodeDimensions(node) {
  return { width: 230, height: Math.max(92, 58 + Math.max(node.inputs, node.outputs) * 22) };
}

function portY(node, port, count) {
  const { height } = nodeDimensions(node);
  if (count <= 0) return height / 2;
  return 58 + ((port + 0.5) * (height - 58)) / count;
}

function renderGraph() {
  state.selectedEdgeKey = null;
  state.focusedNodeKey = null;
  elements.nodes.replaceChildren();
  elements.edges.replaceChildren();
  if (!state.graph?.nodes.length) {
    elements.empty.classList.remove("hidden");
    elements.empty.querySelector("h3").textContent = "这个工作流没有节点";
    elements.empty.querySelector("p").textContent = "数据库记录存在，但 nodes 字段为空。";
    return;
  }
  elements.empty.classList.add("hidden");

  const nodeMap = new Map(state.graph.nodes.map((node) => [node.key, node]));
  state.graph.edges.forEach((edge) => {
    const source = nodeMap.get(edge.source);
    const target = nodeMap.get(edge.target);
    if (!source || !target) return;
    const sourceSize = nodeDimensions(source);
    const targetSize = nodeDimensions(target);
    const x1 = source.x + sourceSize.width;
    const y1 = source.y + portY(source, Math.min(edge.sourcePort, Math.max(0, source.outputs - 1)), source.outputs);
    const x2 = target.x;
    const y2 = target.y + portY(target, Math.min(edge.targetPort, Math.max(0, target.inputs - 1)), target.inputs);
    const bend = Math.max(70, Math.abs(x2 - x1) * 0.45);
    const pathData = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
    const path = svg("path", {
      class: `edge${edge.dataTypes.length ? " typed" : ""}`,
      d: pathData,
      "data-edge-key": edge.key,
      "data-source": edge.source,
      "data-target": edge.target,
    });
    const title = svg("title");
    title.textContent = `端口 ${edge.sourcePort} → ${edge.targetPort}${edge.dataTypes.length ? ` · data_type ${edge.dataTypes.join(", ")}` : ""}`;
    path.append(title);
    elements.edges.append(path);
    const hitPath = svg("path", {
      class: "edge-hit",
      d: pathData,
      "data-edge-key": edge.key,
    });
    hitPath.addEventListener("pointerdown", (event) => event.stopPropagation());
    hitPath.addEventListener("pointerenter", () => path.classList.add("hovered"));
    hitPath.addEventListener("pointerleave", () => path.classList.remove("hovered"));
    hitPath.addEventListener("click", (event) => {
      event.stopPropagation();
      selectEdge(edge.key);
    });
    hitPath.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      clearEdgeSelection();
    });
    elements.edges.append(hitPath);
    if (edge.dataTypes.length && target.kind !== "sink") {
      const label = svg("text", { class: "edge-label", x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 6, "text-anchor": "middle", "data-edge-key": edge.key });
      label.textContent = edge.dataTypes.join(",");
      elements.edges.append(label);
    }
  });

  state.graph.nodes.forEach((node) => {
    const { width, height } = nodeDimensions(node);
    const group = svg("g", { class: `node ${node.kind}`, transform: `translate(${node.x} ${node.y})`, tabindex: "0", "data-node-key": node.key });
    const card = svg("rect", { class: "node-card", width, height, rx: 11 });
    const divider = svg("line", { class: "node-divider", x1: 0, x2: width, y1: 50, y2: 50 });
    const title = svg("text", { class: "node-title", x: 14, y: 22 });
    title.textContent = truncate(node.title, 29);
    const subtitle = svg("text", { class: "node-subtitle", x: 14, y: 39 });
    subtitle.textContent = truncate(node.subtitle, 36);
    const id = svg("text", { class: "node-id", x: width - 12, y: 20, "text-anchor": "end" });
    id.textContent = node.kind === "node" ? `#${node.nodeId}` : node.kind.toUpperCase();
    group.append(card, divider, title, subtitle, id);
    title.addEventListener("pointerdown", (event) => event.stopPropagation());
    title.addEventListener("click", (event) => {
      event.stopPropagation();
      selectFunctionName(title, node, group);
    });

    Array.from({ length: node.inputs }).forEach((_, port) => {
      const y = portY(node, port, node.inputs);
      group.append(svg("circle", { class: "port input", cx: 0, cy: y, r: 5 }));
      const label = svg("text", { class: "port-label", x: 10, y: y + 3 });
      label.textContent = `in ${port}`;
      group.append(label);
    });
    Array.from({ length: node.outputs }).forEach((_, port) => {
      const y = portY(node, port, node.outputs);
      group.append(svg("circle", { class: "port output", cx: width, cy: y, r: 5 }));
      const label = svg("text", { class: "port-label", x: width - 10, y: y + 3, "text-anchor": "end" });
      label.textContent = `out ${node.kind === "source" ? node.raw.port ?? port : port}`;
      group.append(label);
    });
    group.addEventListener("click", (event) => {
      event.stopPropagation();
    });
    group.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      showNodeDetails(group, node);
    });
    group.addEventListener("keydown", (event) => {
      if (event.key === "Enter") showNodeDetails(group, node);
      if (event.key === " ") focusNode(group, node);
    });
    elements.nodes.append(group);
  });
}

function showCopyToast(message) {
  elements.copyToast.textContent = message;
  elements.copyToast.classList.add("visible");
  clearTimeout(copyToastTimer);
  copyToastTimer = setTimeout(() => elements.copyToast.classList.remove("visible"), 1600);
}

function selectFunctionName(titleElement, node, group) {
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(titleElement);
  selection.removeAllRanges();
  selection.addRange(range);
  focusNode(group, node);
  titleElement.classList.add("copied");
  setTimeout(() => titleElement.classList.remove("copied"), 900);

  const fallbackCopy = () => {
    try { document.execCommand("copy"); } catch {}
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(node.title).catch(fallbackCopy);
  } else {
    fallbackCopy();
  }
  showCopyToast(`已选中并复制：${node.title}`);
}

function clearEdgeSelection() {
  state.selectedEdgeKey = null;
  elements.edges.querySelectorAll(".edge.selected").forEach((item) => item.classList.remove("selected"));
}

function selectEdge(edgeKey) {
  hideDetails();
  clearEdgeSelection();
  state.selectedEdgeKey = edgeKey;
  elements.edges.querySelectorAll(".edge").forEach((item) => {
    item.classList.toggle("selected", item.dataset.edgeKey === edgeKey);
  });
}

function truncate(value, length) {
  const text = escapeText(value);
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

function focusNode(group, node) {
  hideDetails();
  clearNodeFocus();
  clearEdgeSelection();
  state.focusedNodeKey = node.key;
  elements.nodes.querySelectorAll(".node").forEach((item) => item.classList.remove("selected", "related", "muted"));
  elements.edges.querySelectorAll(".edge, .edge-label").forEach((item) => item.classList.remove("related", "muted"));
  group.classList.add("selected");
  const relatedEdges = new Set(
    state.graph.edges
      .filter((edge) => edge.source === node.key || edge.target === node.key)
      .map((edge) => edge.key),
  );
  const relatedNodes = new Set([node.key]);
  state.graph.edges.forEach((edge) => {
    if (!relatedEdges.has(edge.key)) return;
    relatedNodes.add(edge.source);
    relatedNodes.add(edge.target);
  });
  elements.nodes.querySelectorAll(".node").forEach((item) => {
    if (item === group) return;
    item.classList.add(relatedNodes.has(item.dataset.nodeKey) ? "related" : "muted");
  });
  elements.edges.querySelectorAll(".edge, .edge-label").forEach((item) => {
    item.classList.add(relatedEdges.has(item.dataset.edgeKey) ? "related" : "muted");
  });
}

function showNodeDetails(group, node) {
  focusNode(group, node);
  elements.detail.classList.add("open");
  elements.detailTitle.textContent = node.title;
  const details = [
    ["类型", node.kind === "node" ? "处理节点" : node.kind === "source" ? "输入节点" : "输出节点"],
    ["节点 ID", node.nodeId],
    ["输入端口", node.inputs],
    ["输出端口", node.outputs],
    ["插件", node.subtitle],
    ["坐标", `${node.x}, ${node.y}`],
  ];
  if (node.storedNodeId !== undefined && node.storedNodeId !== node.nodeId) {
    details.splice(2, 0, ["数据库原始 ID", node.storedNodeId]);
  }
  elements.detailSummary.innerHTML = details.map(([label, value]) =>
    `<div class="detail-chip"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`
  ).join("");
  elements.detailJson.textContent = JSON.stringify(node.raw, null, 2);
}

function closeDetails() {
  hideDetails();
  clearNodeFocus();
}

function hideDetails() {
  elements.detail.classList.remove("open");
}

function clearNodeFocus() {
  state.focusedNodeKey = null;
  elements.nodes.querySelectorAll(".node").forEach((item) => item.classList.remove("selected", "related", "muted"));
  elements.edges.querySelectorAll(".edge, .edge-label").forEach((item) => item.classList.remove("related", "muted"));
}

function organizeGraph() {
  if (!state.graph?.nodes.length) return;
  closeDetails();

  const nodes = state.graph.nodes;
  const nodeMap = new Map(nodes.map((node) => [node.key, node]));
  const incoming = new Map(nodes.map((node) => [node.key, []]));
  const outgoing = new Map(nodes.map((node) => [node.key, []]));
  state.graph.edges.forEach((edge) => {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target) || edge.source === edge.target) return;
    outgoing.get(edge.source).push(edge.target);
    incoming.get(edge.target).push(edge.source);
  });

  const originalOrder = new Map(
    [...nodes]
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .map((node, index) => [node.key, index]),
  );
  const indegree = new Map(nodes.map((node) => [node.key, incoming.get(node.key).length]));
  const layerByKey = new Map(nodes.map((node) => [node.key, 0]));
  const queue = nodes
    .filter((node) => indegree.get(node.key) === 0)
    .sort((a, b) => originalOrder.get(a.key) - originalOrder.get(b.key));
  const processed = new Set();

  while (queue.length) {
    const node = queue.shift();
    if (processed.has(node.key)) continue;
    processed.add(node.key);
    outgoing.get(node.key).forEach((targetKey) => {
      layerByKey.set(targetKey, Math.max(layerByKey.get(targetKey), layerByKey.get(node.key) + 1));
      indegree.set(targetKey, indegree.get(targetKey) - 1);
      if (indegree.get(targetKey) === 0) {
        queue.push(nodeMap.get(targetKey));
        queue.sort((a, b) => originalOrder.get(a.key) - originalOrder.get(b.key));
      }
    });
  }

  // 环内节点无法进入拓扑队列；保留其原始横向顺序，仍能得到稳定、可用的布局。
  const unresolved = nodes.filter((node) => !processed.has(node.key)).sort((a, b) => a.x - b.x || a.y - b.y);
  unresolved.forEach((node, index) => {
    const knownPredecessorLayers = incoming.get(node.key)
      .filter((key) => processed.has(key))
      .map((key) => layerByKey.get(key) + 1);
    layerByKey.set(node.key, Math.max(knownPredecessorLayers.length ? Math.max(...knownPredecessorLayers) : 0, index));
  });

  const maxLayer = Math.max(...layerByKey.values());
  const layers = Array.from({ length: maxLayer + 1 }, () => []);
  nodes.forEach((node) => layers[layerByKey.get(node.key)].push(node));
  layers.forEach((layer) => layer.sort((a, b) => originalOrder.get(a.key) - originalOrder.get(b.key)));

  const reorderLayer = (layerIndex, neighborMap) => {
    const layer = layers[layerIndex];
    const positions = new Map(layers.flatMap((items) => items.map((node, index) => [node.key, index])));
    const previous = new Map(layer.map((node, index) => [node.key, index]));
    const barycenter = (node) => {
      const values = neighborMap.get(node.key).map((key) => positions.get(key)).filter(Number.isFinite);
      return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : previous.get(node.key);
    };
    layer.sort((a, b) => barycenter(a) - barycenter(b) || previous.get(a.key) - previous.get(b.key));
  };

  for (let pass = 0; pass < 4; pass += 1) {
    for (let layer = 1; layer < layers.length; layer += 1) reorderLayer(layer, incoming);
    for (let layer = layers.length - 2; layer >= 0; layer -= 1) reorderLayer(layer, outgoing);
  }

  const horizontalGap = 145;
  const verticalGap = 42;
  const layerHeights = layers.map((layer) =>
    layer.reduce((total, node) => total + nodeDimensions(node).height, 0) + Math.max(0, layer.length - 1) * verticalGap
  );
  const graphHeight = Math.max(...layerHeights);
  layers.forEach((layer, layerIndex) => {
    let y = (graphHeight - layerHeights[layerIndex]) / 2;
    layer.forEach((node) => {
      node.x = layerIndex * (nodeDimensions(node).width + horizontalGap);
      node.y = Math.round(y);
      y += nodeDimensions(node).height + verticalGap;
    });
  });

  renderGraph();
  requestAnimationFrame(fitGraph);
}

function setSidebarCollapsed(collapsed, fitAfterTransition = true) {
  state.sidebarCollapsed = collapsed;
  document.body.classList.toggle("sidebar-collapsed", collapsed);
  elements.sidebarToggle.setAttribute("aria-expanded", String(!collapsed));
  elements.sidebarToggle.setAttribute("aria-label", collapsed ? "展开左侧栏" : "收起左侧栏");
  elements.sidebarToggle.title = collapsed ? "展开左侧栏" : "收起左侧栏";
  try { localStorage.setItem("workflow-viewer-sidebar-collapsed", String(collapsed)); } catch {}
  if (fitAfterTransition && state.graph) setTimeout(fitGraph, 220);
}

function applyTransform() {
  const { x, y, scale } = state.transform;
  elements.viewport.setAttribute("transform", `translate(${x} ${y}) scale(${scale})`);
  elements.zoomLabel.textContent = `${Math.round(scale * 100)}%`;
}

function graphBounds() {
  if (!state.graph?.nodes.length) return null;
  const padding = 50;
  const left = Math.min(...state.graph.nodes.map((node) => node.x)) - padding;
  const top = Math.min(...state.graph.nodes.map((node) => node.y)) - padding;
  const right = Math.max(...state.graph.nodes.map((node) => node.x + nodeDimensions(node).width)) + padding;
  const bottom = Math.max(...state.graph.nodes.map((node) => node.y + nodeDimensions(node).height)) + padding;
  return { left, top, width: right - left, height: bottom - top };
}

function fitGraph() {
  const bounds = graphBounds();
  if (!bounds) return;
  const rect = elements.canvas.getBoundingClientRect();
  const scale = Math.min(1.15, Math.max(0.08, Math.min(rect.width / bounds.width, rect.height / bounds.height) * 0.92));
  state.transform = {
    scale,
    x: (rect.width - bounds.width * scale) / 2 - bounds.left * scale,
    y: (rect.height - bounds.height * scale) / 2 - bounds.top * scale,
  };
  applyTransform();
}

function zoomAt(factor, clientX, clientY) {
  const rect = elements.canvas.getBoundingClientRect();
  const pointX = clientX - rect.left;
  const pointY = clientY - rect.top;
  const old = state.transform.scale;
  const next = Math.min(2.5, Math.max(0.05, old * factor));
  state.transform.x = pointX - ((pointX - state.transform.x) / old) * next;
  state.transform.y = pointY - ((pointY - state.transform.y) / old) * next;
  state.transform.scale = next;
  applyTransform();
}

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", async () => {
    document.querySelectorAll(".tab").forEach((item) => item.classList.remove("active"));
    tab.classList.add("active");
    state.table = tab.dataset.table;
    elements.search.value = "";
    await loadItems();
  });
});

elements.search.addEventListener("input", renderList);
elements.form.addEventListener("submit", connectDatabase);
document.querySelector("#connect-button").addEventListener("click", showConnectDialog);
document.querySelector("#cancel-connect").addEventListener("click", () => elements.dialog.close());
document.querySelector("#fit-button").addEventListener("click", fitGraph);
document.querySelector("#organize-button").addEventListener("click", organizeGraph);
elements.sidebarToggle.addEventListener("click", () => setSidebarCollapsed(!state.sidebarCollapsed));
document.querySelector("#detail-close").addEventListener("click", hideDetails);
document.querySelector("#zoom-in").addEventListener("click", () => {
  const rect = elements.canvas.getBoundingClientRect();
  zoomAt(1.2, rect.left + rect.width / 2, rect.top + rect.height / 2);
});
document.querySelector("#zoom-out").addEventListener("click", () => {
  const rect = elements.canvas.getBoundingClientRect();
  zoomAt(1 / 1.2, rect.left + rect.width / 2, rect.top + rect.height / 2);
});

elements.canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  zoomAt(event.deltaY < 0 ? 1.1 : 1 / 1.1, event.clientX, event.clientY);
}, { passive: false });
elements.canvas.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  state.pointer = { x: event.clientX, y: event.clientY, tx: state.transform.x, ty: state.transform.y };
  elements.canvas.setPointerCapture(event.pointerId);
  elements.canvas.classList.add("dragging");
});
elements.canvas.addEventListener("pointermove", (event) => {
  if (!state.pointer) return;
  state.transform.x = state.pointer.tx + event.clientX - state.pointer.x;
  state.transform.y = state.pointer.ty + event.clientY - state.pointer.y;
  applyTransform();
});
elements.canvas.addEventListener("pointerup", () => {
  state.pointer = null;
  elements.canvas.classList.remove("dragging");
});
elements.canvas.addEventListener("contextmenu", (event) => {
  if (event.target !== elements.canvas) return;
  event.preventDefault();
  closeDetails();
  clearEdgeSelection();
  window.getSelection()?.removeAllRanges();
});

window.addEventListener("resize", () => state.graph && fitGraph());

try {
  setSidebarCollapsed(localStorage.getItem("workflow-viewer-sidebar-collapsed") === "true", false);
} catch {
  setSidebarCollapsed(false, false);
}

(async function bootstrap() {
  try {
    const status = await request("/api/status");
    elements.dbPath.value = status.defaultPath || elements.dbPath.value;
    if (status.connected) {
      elements.connectionLabel.textContent = status.path;
      document.querySelector("#group-count").textContent = status.counts?.workflow_group ?? 0;
      document.querySelector("#library-count").textContent = status.counts?.workflow_library ?? 0;
      await loadItems();
    } else {
      showConnectDialog();
    }
  } catch {
    showConnectDialog();
  }
})();
