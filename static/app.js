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
  editing: false,
  dirty: false,
  originalGraph: null,
  baseDigest: "",
  undoStack: [],
  redoStack: [],
  nodeDrag: null,
  connectionDrag: null,
  nodeDialogMode: "new",
  nodeDialogKey: null,
  newNodePosition: null,
  outputDialogMode: "new",
  outputDialogKey: null,
  newOutputPosition: null,
  insertEdgeKey: null,
  audit: null,
  dbSessions: [],
  activeSessionId: null,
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
  dbSwitcher: document.querySelector("#db-switcher"),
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
  editButton: document.querySelector("#edit-button"),
  newNodeButton: document.querySelector("#new-node-button"),
  newOutputButton: document.querySelector("#new-output-button"),
  duplicateNodeButton: document.querySelector("#duplicate-node-button"),
  insertNodeButton: document.querySelector("#insert-node-button"),
  undoButton: document.querySelector("#undo-button"),
  redoButton: document.querySelector("#redo-button"),
  deleteSelectionButton: document.querySelector("#delete-selection-button"),
  discardButton: document.querySelector("#discard-button"),
  saveButton: document.querySelector("#save-button"),
  connectButton: document.querySelector("#connect-button"),
  nodeDialog: document.querySelector("#node-dialog"),
  nodeForm: document.querySelector("#node-form"),
  nodeDialogTitle: document.querySelector("#node-dialog-title"),
  nodeFunc: document.querySelector("#node-func"),
  nodePlugin: document.querySelector("#node-plugin"),
  nodeInputs: document.querySelector("#node-inputs"),
  nodeOutputs: document.querySelector("#node-outputs"),
  nodeFormError: document.querySelector("#node-form-error"),
  submitNode: document.querySelector("#submit-node"),
  nodeTemplateLabel: document.querySelector("#node-template-label"),
  nodeTemplate: document.querySelector("#node-template"),
  outputDialog: document.querySelector("#output-dialog"),
  outputForm: document.querySelector("#output-form"),
  outputDialogTitle: document.querySelector("#output-dialog-title"),
  outputDataTypes: document.querySelector("#output-data-types"),
  outputFormError: document.querySelector("#output-form-error"),
  submitOutput: document.querySelector("#submit-output"),
  savePreviewDialog: document.querySelector("#save-preview-dialog"),
  savePreviewForm: document.querySelector("#save-preview-form"),
  savePreviewSummary: document.querySelector("#save-preview-summary"),
  savePreviewWarnings: document.querySelector("#save-preview-warnings"),
  auditSummary: document.querySelector("#audit-summary"),
  originalJsonPreview: document.querySelector("#original-json-preview"),
  savedJsonPreview: document.querySelector("#saved-json-preview"),
  confirmSave: document.querySelector("#confirm-save"),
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
const clone = (value) => JSON.parse(JSON.stringify(value));
const escapeHtml = (value) => escapeText(value).replace(
  /[&<>"']/g,
  (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character],
);

function showConnectDialog() {
  elements.connectError.textContent = "";
  if (!elements.dialog.open) elements.dialog.showModal();
  setTimeout(() => elements.dbPassword.focus(), 50);
}

async function pickDatabase() {
  if (elements.dbSwitcher.disabled) return;
  try {
    const result = await request("/api/database/pick", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!result.path || !confirmLeaveEditing()) return;
    elements.dbPath.value = result.path;
    showConnectDialog();
  } catch (error) {
    showCopyToast(error.message);
  }
}

function updateCounts(counts = {}) {
  document.querySelector("#group-count").textContent = counts.workflow_group ?? 0;
  document.querySelector("#library-count").textContent = counts.workflow_library ?? 0;
}

function renderSessionSwitcher(pathFallback = "") {
  const sessions = state.dbSessions || [];
  elements.dbSwitcher.replaceChildren();
  if (!sessions.length) {
    elements.dbSwitcher.hidden = true;
    elements.connectionLabel.hidden = false;
    elements.connectionLabel.textContent = pathFallback || "Waiting for database";
    return;
  }
  sessions.forEach((session) => {
    const option = document.createElement("option");
    option.value = session.id;
    option.textContent = session.path;
    option.title = session.path;
    option.selected = session.id === state.activeSessionId;
    elements.dbSwitcher.append(option);
  });
  elements.dbSwitcher.hidden = false;
  elements.connectionLabel.hidden = true;
  elements.dbSwitcher.title = sessions.find((session) => session.id === state.activeSessionId)?.path || "";
}

function updateSessionState(payload) {
  state.dbSessions = payload.sessions || state.dbSessions || [];
  state.activeSessionId = payload.activeId || state.activeSessionId;
  updateCounts(payload.counts || {});
  renderSessionSwitcher(payload.path || "");
}

async function switchDatabase() {
  const nextId = elements.dbSwitcher.value;
  if (!nextId || nextId === state.activeSessionId) return;
  if (!confirmLeaveEditing()) {
    renderSessionSwitcher();
    return;
  }
  elements.dbSwitcher.disabled = true;
  try {
    const result = await request("/api/session/switch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: nextId }),
    });
    updateSessionState(result);
    state.audit = null;
    elements.search.value = "";
    await loadItems();
  } catch (error) {
    showCopyToast(error.message);
    renderSessionSwitcher();
  } finally {
    elements.dbSwitcher.disabled = false;
  }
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
    updateSessionState(result);
    state.audit = null;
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
    button.addEventListener("click", () => selectWorkflow(item.id));
    elements.list.append(button);
  });
}

async function selectWorkflow(id) {
  if (id === state.selectedId) return;
  if (!confirmLeaveEditing()) return;
  await loadGraph(id);
}

async function loadGraph(id) {
  try {
    state.selectedId = id;
    renderList();
    const graph = await request(`/api/graph?table=${state.table}&id=${encodeURIComponent(id)}`);
    state.graph = graph;
    state.originalGraph = null;
    state.editing = false;
    state.dirty = false;
    document.body.classList.remove("editing");
    elements.editButton.disabled = false;
    updateEditorButtons();
    elements.title.textContent = graph.title;
    elements.tableLabel.textContent = state.table.replace("_", " ").toUpperCase();
    const warning = graph.warnings?.[0]?.message || "";
    elements.graphWarning.textContent = warning;
    elements.graphWarning.classList.toggle("visible", Boolean(warning));
    updateGraphStats();
    renderGraph();
    closeDetails();
    requestAnimationFrame(fitGraph);
  } catch (error) {
    elements.empty.classList.remove("hidden");
    elements.empty.querySelector("h3").textContent = "无法读取工作流";
    elements.empty.querySelector("p").textContent = error.message;
  }
}

function updateGraphStats() {
  if (!state.graph) {
    elements.stats.replaceChildren();
    return;
  }
  elements.stats.innerHTML = [
    [state.graph.nodes.filter((node) => node.kind === "node").length, "函数节点"],
    [state.graph.nodes.filter((node) => node.kind === "sink").length, "最终输出"],
    [state.graph.edges.length, "连线"],
  ].map(([value, label]) => `<div class="stat"><strong>${value}</strong><span>${label}</span></div>`).join("");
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
  if (!state.editing) {
    state.selectedEdgeKey = null;
    state.focusedNodeKey = null;
  }
  elements.nodes.replaceChildren();
  elements.edges.replaceChildren();
  updateGraphStats();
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
      class: `edge${edge.dataTypes.length ? " typed" : ""}${state.selectedEdgeKey === edge.key ? " selected" : ""}`,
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
    [
      ["source", x1, y1],
      ["target", x2, y2],
    ].forEach(([endpoint, x, y]) => {
      const handle = svg("circle", {
        class: `edge-endpoint${state.selectedEdgeKey === edge.key ? " visible" : ""}`,
        cx: x,
        cy: y,
        r: 7,
        "data-edge-key": edge.key,
        "data-endpoint": endpoint,
      });
      handle.addEventListener("pointerdown", (event) => beginReconnect(event, edge, endpoint));
      elements.edges.append(handle);
    });
    if (edge.dataTypes.length && target.kind !== "sink") {
      const label = svg("text", { class: "edge-label", x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 6, "text-anchor": "middle", "data-edge-key": edge.key });
      label.textContent = edge.dataTypes.join(",");
      elements.edges.append(label);
    }
  });

  state.graph.nodes.forEach((node) => {
    const { width, height } = nodeDimensions(node);
    const group = svg("g", { class: `node ${node.kind}${state.focusedNodeKey === node.key ? " selected" : ""}`, transform: `translate(${node.x} ${node.y})`, tabindex: "0", "data-node-key": node.key });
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
      if (state.editing) focusNode(group, node);
      else selectFunctionName(title, node, group);
    });

    Array.from({ length: node.inputs }).forEach((_, port) => {
      const y = portY(node, port, node.inputs);
      const portCircle = svg("circle", {
        class: "port input",
        cx: 0,
        cy: y,
        r: 5,
        "data-node-key": node.key,
        "data-port": port,
        "data-port-direction": "input",
      });
      portCircle.addEventListener("pointerdown", (event) => beginConnection(event, node, port, "input"));
      group.append(portCircle);
      const label = svg("text", { class: "port-label", x: 10, y: y + 3 });
      label.textContent = `in ${port}`;
      group.append(label);
    });
    Array.from({ length: node.outputs }).forEach((_, port) => {
      const y = portY(node, port, node.outputs);
      const portCircle = svg("circle", {
        class: "port output",
        cx: width,
        cy: y,
        r: 5,
        "data-node-key": node.key,
        "data-port": port,
        "data-port-direction": "output",
      });
      portCircle.addEventListener("pointerdown", (event) => beginConnection(event, node, port, "output"));
      group.append(portCircle);
      const label = svg("text", { class: "port-label", x: width - 10, y: y + 3, "text-anchor": "end" });
      label.textContent = `out ${node.kind === "source" ? node.raw.port ?? port : port}`;
      group.append(label);
    });
    group.addEventListener("click", (event) => {
      event.stopPropagation();
      if (state.editing) focusNode(group, node);
    });
    group.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      if (state.editing && node.kind === "node") openNodeDialog("edit", node);
      else if (state.editing && node.kind === "sink") openOutputDialog("edit", node);
      else showNodeDetails(group, node);
    });
    group.addEventListener("pointerdown", (event) => beginNodeDrag(event, node, group));
    group.addEventListener("keydown", (event) => {
      if (event.key === "Enter") showNodeDetails(group, node);
      if (event.key === " ") focusNode(group, node);
    });
    elements.nodes.append(group);
  });
  updateEditorButtons();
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
  elements.edges.querySelectorAll(".edge-endpoint.visible").forEach((item) => item.classList.remove("visible"));
  updateEditorButtons();
}

function selectEdge(edgeKey) {
  hideDetails();
  clearNodeFocus();
  clearEdgeSelection();
  state.selectedEdgeKey = edgeKey;
  elements.edges.querySelectorAll(".edge").forEach((item) => {
    item.classList.toggle("selected", item.dataset.edgeKey === edgeKey);
  });
  elements.edges.querySelectorAll(".edge-endpoint").forEach((item) => {
    item.classList.toggle("visible", item.dataset.edgeKey === edgeKey);
  });
  updateEditorButtons();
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
  updateEditorButtons();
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
  updateEditorButtons();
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
  if (state.editing) showCopyToast("已整理当前显示，节点坐标不会写入数据库");
}

function editableData(graph = state.graph) {
  if (!graph) return { nodes: [], relations: [] };
  return {
    nodes: graph.nodes.filter((node) => node.kind === "node").map((node) => node.raw),
    relations: graph.edges.map((edge) => edge.raw),
    draftOutputs: graph.nodes
      .filter((node) => node.kind === "sink" && node.raw.draft)
      .map((node) => ({ key: node.key, data_type: node.raw.data_type, x: node.x, y: node.y })),
  };
}

function editableDigest(graph = state.graph) {
  return JSON.stringify(editableData(graph));
}

function updateEditorButtons() {
  if (!elements.editButton) return;
  const selectedNode = state.graph?.nodes.find((node) => node.key === state.focusedNodeKey && node.kind === "node");
  const selectedDeletableNode = state.graph?.nodes.find((node) =>
    node.key === state.focusedNodeKey && ["node", "sink"].includes(node.kind)
  );
  elements.editButton.disabled = !state.graph;
  elements.duplicateNodeButton.disabled = !state.editing || !selectedNode;
  elements.insertNodeButton.disabled = !state.editing || !state.selectedEdgeKey;
  elements.deleteSelectionButton.disabled = !state.editing || (!state.selectedEdgeKey && !selectedDeletableNode);
  elements.undoButton.disabled = !state.editing || !state.undoStack.length;
  elements.redoButton.disabled = !state.editing || !state.redoStack.length;
  elements.saveButton.disabled = !state.editing || !state.dirty;
  elements.saveButton.textContent = state.dirty ? "保存修改" : "已保存";
  elements.connectButton.disabled = state.editing;
}

function populateTemplateOptions() {
  const templates = state.audit?.templates || [];
  const currentValue = elements.nodeTemplate.value;
  elements.nodeTemplate.innerHTML = '<option value="">空白标准模板</option>';
  templates.forEach((template, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `${template.plugin || "未标注插件"} · ${template.func} (${template.input_num}→${template.output_num})`;
    elements.nodeTemplate.append(option);
  });
  if ([...elements.nodeTemplate.options].some((option) => option.value === currentValue)) {
    elements.nodeTemplate.value = currentValue;
  }
}

async function loadAudit() {
  if (state.audit) return state.audit;
  state.audit = await request("/api/audit");
  populateTemplateOptions();
  return state.audit;
}

function syncNodePosition(node) {
  if (!node) return;
  if (node.kind === "node") {
    node.raw.posx = Math.round(node.x);
    node.raw.posy = -Math.round(node.y);
  } else if (node.kind === "sink") {
    state.graph.edges.filter((edge) => edge.target === node.key).forEach((edge) => {
      edge.raw.data_pos = [{ pos_x: Math.round(node.x), pos_y: -Math.round(node.y) }];
    });
  }
}

function markDirty() {
  state.dirty = state.editing && editableDigest() !== state.baseDigest;
  document.body.classList.toggle("has-unsaved-changes", state.dirty);
  updateEditorButtons();
}

function recordHistory(snapshot = clone(state.graph)) {
  if (!state.editing || !snapshot) return;
  state.undoStack.push(snapshot);
  if (state.undoStack.length > 100) state.undoStack.shift();
  state.redoStack = [];
  updateEditorButtons();
}

function restoreSnapshot(snapshot) {
  state.graph = clone(snapshot);
  state.selectedEdgeKey = null;
  state.focusedNodeKey = null;
  markDirty();
  renderGraph();
}

function undoEdit() {
  if (!state.editing || !state.undoStack.length) return;
  state.redoStack.push(clone(state.graph));
  restoreSnapshot(state.undoStack.pop());
}

function redoEdit() {
  if (!state.editing || !state.redoStack.length) return;
  state.undoStack.push(clone(state.graph));
  restoreSnapshot(state.redoStack.pop());
}

async function enterEditing() {
  if (!state.graph || state.editing) return;
  closeDetails();
  clearEdgeSelection();
  state.originalGraph = clone(state.graph);
  state.graph.nodes.filter((node) => node.kind === "node").forEach((node, index) => {
    node.editorOriginalIndex = index;
    node.editorOriginalId = Number(node.raw.id ?? node.nodeId);
    node.raw.id = node.nodeId;
  });
  state.editing = true;
  state.undoStack = [];
  state.redoStack = [];
  state.baseDigest = editableDigest();
  state.dirty = false;
  document.body.classList.add("editing");
  document.body.classList.remove("has-unsaved-changes");
  renderGraph();
  try {
    await loadAudit();
    showCopyToast(`已进入编辑模式，读取到 ${state.audit.templates.length} 个函数模板`);
  } catch (error) {
    showCopyToast(`已进入编辑模式；结构审计失败：${error.message}`);
  }
}

function leaveEditing({ restore = false } = {}) {
  if (restore && state.originalGraph) state.graph = clone(state.originalGraph);
  state.editing = false;
  state.dirty = false;
  state.originalGraph = null;
  state.baseDigest = "";
  state.undoStack = [];
  state.redoStack = [];
  state.nodeDrag = null;
  cancelConnection();
  state.selectedEdgeKey = null;
  state.focusedNodeKey = null;
  document.body.classList.remove("editing", "has-unsaved-changes");
  updateEditorButtons();
  if (state.graph) renderGraph();
}

function confirmLeaveEditing() {
  if (!state.editing) return true;
  if (state.dirty && !window.confirm("当前工作流有未保存修改，确定放弃吗？")) return false;
  leaveEditing({ restore: true });
  return true;
}

function discardEdits() {
  if (state.dirty && !window.confirm("确定放弃当前工作流的全部修改吗？")) return;
  leaveEditing({ restore: true });
  showCopyToast("已放弃修改");
}

function graphPoint(clientX, clientY) {
  const rect = elements.canvas.getBoundingClientRect();
  return {
    x: (clientX - rect.left - state.transform.x) / state.transform.scale,
    y: (clientY - rect.top - state.transform.y) / state.transform.scale,
  };
}

function centeredNewNodePosition() {
  const rect = elements.canvas.getBoundingClientRect();
  const point = graphPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return { x: Math.round(point.x - 115), y: Math.round(point.y - 46) };
}

function suggestedOutputPosition() {
  const processingNodes = state.graph.nodes.filter((node) => node.kind === "node");
  if (!processingNodes.length) return centeredNewNodePosition();
  const existingOutputs = state.graph.nodes.filter((node) => node.kind === "sink");
  const maxX = Math.max(...processingNodes.map((node) => node.x));
  const averageY = processingNodes.reduce((sum, node) => sum + node.y, 0) / processingNodes.length;
  return {
    x: Math.round(maxX + 360),
    y: Math.round(averageY + existingOutputs.length * 130),
  };
}

function openNodeDialog(mode, node = null, position = null) {
  if (!state.editing) return;
  if (mode !== "insert") state.insertEdgeKey = null;
  state.nodeDialogMode = mode;
  state.nodeDialogKey = node?.key ?? null;
  state.newNodePosition = position || centeredNewNodePosition();
  elements.nodeFormError.textContent = "";
  elements.nodeTemplateLabel.hidden = mode === "edit";
  elements.nodeTemplate.value = "";
  if (mode === "edit" && node) {
    elements.nodeDialogTitle.textContent = "编辑节点";
    elements.submitNode.textContent = "应用修改";
    elements.nodeFunc.value = node.raw.func ?? "";
    elements.nodePlugin.value = node.raw.plugin ?? "";
    elements.nodeInputs.value = node.inputs;
    elements.nodeOutputs.value = node.outputs;
  } else {
    elements.nodeDialogTitle.textContent = mode === "insert" ? "在线上插入节点" : "新建节点";
    elements.submitNode.textContent = mode === "insert" ? "插入并自动连接" : "创建节点";
    elements.nodeFunc.value = "";
    elements.nodePlugin.value = "";
    elements.nodeInputs.value = "1";
    elements.nodeOutputs.value = "1";
  }
  if (!elements.nodeDialog.open) elements.nodeDialog.showModal();
  setTimeout(() => elements.nodeFunc.focus(), 30);
}

function selectedNodeTemplate() {
  if (elements.nodeTemplate.value === "") return null;
  return state.audit?.templates?.[Number(elements.nodeTemplate.value)] || null;
}

function applySelectedTemplate() {
  const template = selectedNodeTemplate();
  if (!template) return;
  elements.nodeFunc.value = template.func;
  elements.nodePlugin.value = template.plugin;
  elements.nodeInputs.value = template.input_num;
  elements.nodeOutputs.value = template.output_num;
}

function openInsertNodeDialog() {
  if (!state.editing || !state.selectedEdgeKey) return;
  const edge = state.graph.edges.find((item) => item.key === state.selectedEdgeKey);
  if (!edge) return;
  const source = state.graph.nodes.find((node) => node.key === edge.source);
  const target = state.graph.nodes.find((node) => node.key === edge.target);
  if (!source || !target) return;
  const sourcePoint = portGraphPoint(source, edge.sourcePort, "output");
  const targetPoint = portGraphPoint(target, edge.targetPort, "input");
  state.insertEdgeKey = edge.key;
  openNodeDialog("insert", null, {
    x: Math.round((sourcePoint.x + targetPoint.x) / 2 - 115),
    y: Math.round((sourcePoint.y + targetPoint.y) / 2 - 46),
  });
}

function nextNodeId() {
  const currentIds = state.graph.nodes
    .filter((node) => node.kind === "node")
    .map((node) => Number(node.nodeId) || 0);
  const originalIds = state.originalGraph?.nodes
    .filter((node) => node.kind === "node")
    .map((node) => Number(node.nodeId ?? node.raw?.id) || 0) || [];
  return Math.max(0, ...currentIds, ...originalIds) + 1;
}

function resizeParameterArray(value, size) {
  const items = Array.isArray(value) ? clone(value.slice(0, size)) : [];
  while (items.length < size) items.push({});
  return items;
}

function removedConfiguredParameters(value, size) {
  if (!Array.isArray(value) || value.length <= size) return false;
  return value.slice(size).some((item) => item && typeof item === "object" && Object.keys(item).length > 0);
}

function submitNodeForm(event) {
  event.preventDefault();
  const func = elements.nodeFunc.value.trim();
  const plugin = elements.nodePlugin.value.trim();
  const inputs = Number(elements.nodeInputs.value);
  const outputs = Number(elements.nodeOutputs.value);
  if (!func) {
    elements.nodeFormError.textContent = "函数名称不能为空";
    return;
  }
  if (!Number.isInteger(inputs) || inputs < 0 || inputs > 1000 || !Number.isInteger(outputs) || outputs < 0 || outputs > 1000) {
    elements.nodeFormError.textContent = "端口数必须是 0 到 1000 之间的整数";
    return;
  }
  if (state.nodeDialogMode === "insert" && (inputs < 1 || outputs < 1)) {
    elements.nodeFormError.textContent = "在线上插入的节点至少需要 1 个输入端口和 1 个输出端口";
    return;
  }

  if (state.nodeDialogMode === "edit") {
    const node = state.graph.nodes.find((item) => item.key === state.nodeDialogKey && item.kind === "node");
    if (!node) return;
    if (
      (removedConfiguredParameters(node.raw.input_param, inputs) || removedConfiguredParameters(node.raw.output_param, outputs)) &&
      !window.confirm("减少端口会删除对应的非空参数配置，确定继续吗？")
    ) return;
    recordHistory();
    node.raw.func = func;
    node.raw.plugin = plugin;
    node.raw.input_num = inputs;
    node.raw.output_num = outputs;
    node.raw.input_param = resizeParameterArray(node.raw.input_param, inputs);
    node.raw.output_param = resizeParameterArray(node.raw.output_param, outputs);
    node.title = func;
    node.subtitle = plugin || "未标注插件";
    node.inputs = inputs;
    node.outputs = outputs;
    const beforeCount = state.graph.edges.length;
    state.graph.edges = state.graph.edges.filter((edge) => {
      if (edge.source === node.key && edge.sourcePort >= outputs) return false;
      if (edge.target === node.key && edge.targetPort >= inputs) return false;
      return true;
    });
    reindexEdges();
    const removed = beforeCount - state.graph.edges.length;
    if (removed) showCopyToast(`端口减少，已移除 ${removed} 条无效连线`);
  } else {
    const insertEdge = state.nodeDialogMode === "insert"
      ? state.graph.edges.find((edge) => edge.key === state.insertEdgeKey)
      : null;
    if (state.nodeDialogMode === "insert" && !insertEdge) {
      elements.nodeFormError.textContent = "原连线已经发生变化，请重新选择连线";
      return;
    }
    const nodeId = nextNodeId();
    const position = state.newNodePosition || centeredNewNodePosition();
    const template = selectedNodeTemplate();
    const raw = {
      concurrent_num: 1,
      flag: 0,
      id: nodeId,
      input_num: inputs,
      limit_num: 10,
      output_num: outputs,
      plugin,
      func,
      posx: position.x,
      posy: -position.y,
      input_param: Array.from({ length: inputs }, () => ({})),
      output_param: Array.from({ length: outputs }, () => ({})),
      ...(template ? clone(template.raw) : {}),
    };
    Object.assign(raw, {
      id: nodeId,
      input_num: inputs,
      output_num: outputs,
      plugin,
      func,
      posx: position.x,
      posy: -position.y,
      input_param: resizeParameterArray(raw.input_param, inputs),
      output_param: resizeParameterArray(raw.output_param, outputs),
    });
    const newNode = {
      key: `node:${nodeId}`,
      nodeId,
      storedNodeId: nodeId,
      kind: "node",
      title: func,
      subtitle: plugin || "未标注插件",
      x: position.x,
      y: position.y,
      inputs,
      outputs,
      raw,
    };
    recordHistory();
    state.graph.nodes.push(newNode);
    state.graph.functionNodeCount += 1;
    state.focusedNodeKey = newNode.key;
    if (insertEdge) {
      const source = { nodeKey: insertEdge.source, port: insertEdge.sourcePort, direction: "output" };
      const target = { nodeKey: insertEdge.target, port: insertEdge.targetPort, direction: "input" };
      const input = { nodeKey: newNode.key, port: 0, direction: "input" };
      const output = { nodeKey: newNode.key, port: 0, direction: "output" };
      state.graph.edges = state.graph.edges.filter((edge) => edge.key !== insertEdge.key);
      const upstream = {
        key: "",
        source: "",
        target: "",
        sourcePort: 0,
        targetPort: 0,
        dataTypes: [],
        raw: clone(insertEdge.raw),
      };
      const downstream = {
        key: "",
        source: "",
        target: "",
        sourcePort: 0,
        targetPort: 0,
        dataTypes: [],
        raw: clone(insertEdge.raw),
      };
      applyEdgeEndpoints(upstream, source, input);
      applyEdgeEndpoints(downstream, output, target);
      state.graph.edges.push(upstream, downstream);
      state.selectedEdgeKey = null;
      state.insertEdgeKey = null;
      reindexEdges();
    }
  }
  elements.nodeDialog.close();
  markDirty();
  renderGraph();
}

function parseDataTypes(value) {
  const text = value.trim();
  if (!text) throw new Error("请输入至少一个 data_type 编号");
  let values;
  if (text.startsWith("[")) {
    try { values = JSON.parse(text); }
    catch { throw new Error("data_type JSON 数组格式不正确"); }
  } else {
    values = text.split(/[,，\s]+/).filter(Boolean).map(Number);
  }
  if (!Array.isArray(values) || !values.length || values.some((item) => !Number.isInteger(item) || item < 0)) {
    throw new Error("data_type 必须是一个或多个非负整数");
  }
  return values;
}

function outputTitle(dataTypes) {
  return `输出 ${dataTypes.join(", ")}`;
}

function openOutputDialog(mode, node = null, position = null) {
  if (!state.editing) return;
  state.outputDialogMode = mode;
  state.outputDialogKey = node?.key ?? null;
  state.newOutputPosition = position || suggestedOutputPosition();
  elements.outputFormError.textContent = "";
  if (mode === "edit" && node) {
    elements.outputDialogTitle.textContent = "编辑 SDK 输出";
    elements.submitOutput.textContent = "应用修改";
    elements.outputDataTypes.value = (node.raw.data_type || []).join(", ");
  } else {
    elements.outputDialogTitle.textContent = "新建 SDK 输出";
    elements.submitOutput.textContent = "创建输出";
    elements.outputDataTypes.value = "";
  }
  if (!elements.outputDialog.open) elements.outputDialog.showModal();
  setTimeout(() => elements.outputDataTypes.focus(), 30);
}

function submitOutputForm(event) {
  event.preventDefault();
  let dataTypes;
  try {
    dataTypes = parseDataTypes(elements.outputDataTypes.value);
  } catch (error) {
    elements.outputFormError.textContent = error.message;
    return;
  }
  const duplicate = state.graph.nodes.find((node) =>
    node.kind === "sink" && node.key !== state.outputDialogKey &&
    JSON.stringify(node.raw.data_type || []) === JSON.stringify(dataTypes)
  );
  if (duplicate) {
    elements.outputFormError.textContent = `SDK 输出 ${dataTypes.join(", ")} 已经存在`;
    return;
  }

  const editingNode = state.outputDialogMode === "edit"
    ? state.graph.nodes.find((item) => item.key === state.outputDialogKey && item.kind === "sink")
    : null;
  if (state.outputDialogMode === "edit" && !editingNode) return;
  recordHistory();
  if (state.outputDialogMode === "edit") {
    const node = editingNode;
    node.raw.data_type = clone(dataTypes);
    node.title = outputTitle(dataTypes);
    state.graph.edges.filter((edge) => edge.target === node.key).forEach((edge) => {
      edge.raw.data_type = clone(dataTypes);
      edge.dataTypes = clone(dataTypes);
    });
  } else {
    const position = state.newOutputPosition || suggestedOutputPosition();
    const key = `sink:draft-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    state.graph.nodes.push({
      key,
      nodeId: 0,
      kind: "sink",
      title: outputTitle(dataTypes),
      subtitle: "SDK output · 待连接",
      x: position.x,
      y: position.y,
      inputs: 1,
      outputs: 0,
      raw: { data_type: clone(dataTypes), draft: true },
    });
    state.focusedNodeKey = key;
  }
  elements.outputDialog.close();
  markDirty();
  renderGraph();
}

function duplicateSelectedNode() {
  if (!state.editing) return;
  const source = state.graph.nodes.find((node) => node.key === state.focusedNodeKey && node.kind === "node");
  if (!source) return;
  recordHistory();
  const nodeId = nextNodeId();
  const raw = clone(source.raw);
  raw.id = nodeId;
  raw.posx = Math.round(source.x + 40);
  raw.posy = -Math.round(source.y + 40);
  const duplicate = {
    ...clone(source),
    key: `node:${nodeId}`,
    nodeId,
    storedNodeId: nodeId,
    x: source.x + 40,
    y: source.y + 40,
    raw,
  };
  delete duplicate.editorOriginalIndex;
  delete duplicate.editorOriginalId;
  state.graph.nodes.push(duplicate);
  state.graph.functionNodeCount += 1;
  state.focusedNodeKey = duplicate.key;
  markDirty();
  renderGraph();
  showCopyToast(`已复制节点：${source.title}`);
}

function reindexEdges() {
  state.graph.edges.forEach((edge, index) => { edge.key = `edge:${index}`; });
  const sinkEdges = new Map();
  state.graph.edges.forEach((edge) => {
    if (!edge.target.startsWith("sink:")) return;
    const items = sinkEdges.get(edge.target) || [];
    edge.targetPort = items.length;
    items.push(edge);
    sinkEdges.set(edge.target, items);
  });
  state.graph.nodes.filter((node) => node.kind === "sink").forEach((node) => {
    const edgeCount = (sinkEdges.get(node.key) || []).length;
    node.inputs = state.editing ? Math.max(1, edgeCount) : edgeCount;
    node.subtitle = edgeCount ? (edgeCount > 1 ? `${edgeCount} 条最终输出合并` : "data_type") : "SDK output · 待连接";
  });
}

function deleteSelection() {
  if (!state.editing) return;
  if (state.selectedEdgeKey) {
    const edge = state.graph.edges.find((item) => item.key === state.selectedEdgeKey);
    if (!edge) return;
    recordHistory();
    state.graph.edges = state.graph.edges.filter((item) => item.key !== edge.key);
    state.selectedEdgeKey = null;
    reindexEdges();
    markDirty();
    renderGraph();
    return;
  }
  const node = state.graph.nodes.find((item) => item.key === state.focusedNodeKey);
  if (!node || !["node", "sink"].includes(node.kind)) return;
  const incidentCount = state.graph.edges.filter((edge) => edge.source === node.key || edge.target === node.key).length;
  const suffix = incidentCount ? `，并同时移除 ${incidentCount} 条相关连线` : "";
  const nodeLabel = node.kind === "sink" ? "SDK 输出" : "节点";
  if (!window.confirm(`确定删除${nodeLabel}“${node.title}”${suffix}吗？`)) return;
  recordHistory();
  state.graph.nodes = state.graph.nodes.filter((item) => item.key !== node.key);
  state.graph.edges = state.graph.edges.filter((edge) => edge.source !== node.key && edge.target !== node.key);
  if (node.kind === "node") state.graph.functionNodeCount = Math.max(0, state.graph.functionNodeCount - 1);
  state.focusedNodeKey = null;
  reindexEdges();
  markDirty();
  renderGraph();
}

function beginNodeDrag(event, node, group) {
  if (!state.editing || !["node", "sink"].includes(node.kind) || event.button !== 0 || event.target.matches?.(".port")) return;
  event.preventDefault();
  event.stopPropagation();
  state.nodeDrag = {
    key: node.key,
    startX: event.clientX,
    startY: event.clientY,
    nodeX: node.x,
    nodeY: node.y,
    before: clone(state.graph),
    moved: false,
    group,
  };
  group.classList.add("dragging-node");
}

function moveNodeDrag(event) {
  const drag = state.nodeDrag;
  if (!drag) return false;
  const node = state.graph.nodes.find((item) => item.key === drag.key);
  if (!node) return false;
  const dx = (event.clientX - drag.startX) / state.transform.scale;
  const dy = (event.clientY - drag.startY) / state.transform.scale;
  if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
  node.x = Math.round(drag.nodeX + dx);
  node.y = Math.round(drag.nodeY + dy);
  drag.group.setAttribute("transform", `translate(${node.x} ${node.y})`);
  return true;
}

function finishNodeDrag() {
  const drag = state.nodeDrag;
  if (!drag) return false;
  drag.group.classList.remove("dragging-node");
  state.nodeDrag = null;
  if (!drag.moved) return true;
  recordHistory(drag.before);
  syncNodePosition(state.graph.nodes.find((node) => node.key === drag.key));
  markDirty();
  renderGraph();
  return true;
}

function portGraphPoint(node, port, direction) {
  const size = nodeDimensions(node);
  return {
    x: node.x + (direction === "output" ? size.width : 0),
    y: node.y + portY(node, port, direction === "output" ? node.outputs : node.inputs),
  };
}

function beginConnection(event, node, port, direction) {
  if (!state.editing || event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  if ((direction === "output" && node.kind === "sink") || (direction === "input" && node.kind === "source")) return;
  state.connectionDrag = {
    mode: "new",
    fixed: { nodeKey: node.key, port: Number(port), direction },
    pointer: graphPoint(event.clientX, event.clientY),
  };
  drawConnectionPreview();
}

function beginReconnect(event, edge, endpoint) {
  if (!state.editing || event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const fixed = endpoint === "source"
    ? { nodeKey: edge.target, port: edge.targetPort, direction: "input" }
    : { nodeKey: edge.source, port: edge.sourcePort, direction: "output" };
  state.connectionDrag = {
    mode: "reconnect",
    edgeKey: edge.key,
    movingEndpoint: endpoint,
    fixed,
    pointer: graphPoint(event.clientX, event.clientY),
  };
  drawConnectionPreview();
}

function drawConnectionPreview() {
  elements.edges.querySelectorAll(".wire-preview").forEach((item) => item.remove());
  const drag = state.connectionDrag;
  if (!drag) return;
  const fixedNode = state.graph.nodes.find((node) => node.key === drag.fixed.nodeKey);
  if (!fixedNode) return;
  const fixedPoint = portGraphPoint(fixedNode, drag.fixed.port, drag.fixed.direction);
  const source = drag.fixed.direction === "output" ? fixedPoint : drag.pointer;
  const target = drag.fixed.direction === "input" ? fixedPoint : drag.pointer;
  const bend = Math.max(70, Math.abs(target.x - source.x) * 0.45);
  const preview = svg("path", {
    class: "wire-preview",
    d: `M ${source.x} ${source.y} C ${source.x + bend} ${source.y}, ${target.x - bend} ${target.y}, ${target.x} ${target.y}`,
  });
  elements.edges.append(preview);
}

function moveConnection(event) {
  if (!state.connectionDrag) return false;
  state.connectionDrag.pointer = graphPoint(event.clientX, event.clientY);
  elements.nodes.querySelectorAll(".port.drop-target").forEach((item) => item.classList.remove("drop-target"));
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest?.(".port[data-port-direction]");
  if (target) target.classList.add("drop-target");
  drawConnectionPreview();
  return true;
}

function portEndpoint(element) {
  return {
    nodeKey: element.dataset.nodeKey,
    port: Number(element.dataset.port),
    direction: element.dataset.portDirection,
  };
}

function edgeEndpointsFromRaw(source, target) {
  const sourceNode = state.graph.nodes.find((node) => node.key === source.nodeKey);
  const targetNode = state.graph.nodes.find((node) => node.key === target.nodeKey);
  if (!sourceNode || !targetNode) return null;
  return { sourceNode, targetNode };
}

function sinkDataPosition(node) {
  const existingEdge = state.graph.edges.find((edge) =>
    edge.target === node.key && Array.isArray(edge.raw?.data_pos) && edge.raw.data_pos.length
  );
  if (existingEdge) return clone(existingEdge.raw.data_pos);
  return [{ pos_x: Math.round(node.x), pos_y: -Math.round(node.y) }];
}

function applyEdgeEndpoints(edge, source, target) {
  const nodes = edgeEndpointsFromRaw(source, target);
  if (!nodes) return false;
  const { sourceNode, targetNode } = nodes;
  edge.source = source.nodeKey;
  edge.target = target.nodeKey;
  edge.sourcePort = sourceNode.kind === "source" ? 0 : source.port;
  edge.targetPort = targetNode.kind === "sink" ? 0 : target.port;
  edge.raw.dst_node_id = targetNode.kind === "node" ? targetNode.nodeId : 0;
  edge.raw.dst_port_id = targetNode.kind === "sink" ? 0 : target.port;
  edge.raw.src_node_id = sourceNode.kind === "node" ? sourceNode.nodeId : 0;
  edge.raw.src_port_id = sourceNode.kind === "source" ? Number(sourceNode.raw.port ?? source.port) : source.port;
  if (targetNode.kind === "sink") {
    edge.raw.data_type = clone(targetNode.raw.data_type || []);
    edge.raw.data_pos = sinkDataPosition(targetNode);
  } else {
    delete edge.raw.data_type;
    delete edge.raw.data_pos;
  }
  edge.dataTypes = clone(edge.raw.data_type || []);
  return true;
}

function connectionExists(source, target, exceptKey = null) {
  return state.graph.edges.some((edge) =>
    edge.key !== exceptKey && edge.source === source.nodeKey && edge.sourcePort === source.port &&
    edge.target === target.nodeKey && edge.targetPort === target.port
  );
}

function completeConnection(event) {
  const drag = state.connectionDrag;
  if (!drag) return false;
  const targetElement = document.elementFromPoint(event.clientX, event.clientY)?.closest?.(".port[data-port-direction]");
  elements.nodes.querySelectorAll(".port.drop-target").forEach((item) => item.classList.remove("drop-target"));
  if (!targetElement) {
    cancelConnection();
    return true;
  }
  const dropped = portEndpoint(targetElement);
  if (dropped.direction === drag.fixed.direction) {
    showCopyToast("连线必须从输出端口连接到输入端口");
    cancelConnection();
    return true;
  }
  const source = drag.fixed.direction === "output" ? drag.fixed : dropped;
  const target = drag.fixed.direction === "input" ? drag.fixed : dropped;
  const nodes = edgeEndpointsFromRaw(source, target);
  if (!nodes || nodes.sourceNode.kind === "sink" || nodes.targetNode.kind === "source") {
    cancelConnection();
    return true;
  }
  const edge = drag.mode === "reconnect" ? state.graph.edges.find((item) => item.key === drag.edgeKey) : null;
  if (connectionExists(source, target, edge?.key)) {
    showCopyToast("这两个端口已经连接");
    cancelConnection();
    return true;
  }
  recordHistory();
  if (edge) {
    applyEdgeEndpoints(edge, source, target);
  } else {
    const raw = { dst_node_id: 0, dst_port_id: 0, src_node_id: 0, src_port_id: 0 };
    const newEdge = { key: `edge:${state.graph.edges.length}`, source: "", target: "", sourcePort: 0, targetPort: 0, dataTypes: [], raw };
    applyEdgeEndpoints(newEdge, source, target);
    state.graph.edges.push(newEdge);
  }
  reindexEdges();
  state.selectedEdgeKey = edge?.key ?? state.graph.edges.at(-1)?.key ?? null;
  cancelConnection();
  markDirty();
  renderGraph();
  return true;
}

function cancelConnection() {
  state.connectionDrag = null;
  elements.edges?.querySelectorAll(".wire-preview").forEach((item) => item.remove());
  elements.nodes?.querySelectorAll(".port.drop-target").forEach((item) => item.classList.remove("drop-target"));
}

function normalizedRelation(raw) {
  const relation = clone(raw);
  if (Number(relation.dst_node_id) === 0) {
    relation.data_type = Array.isArray(relation.data_type) ? relation.data_type : [];
    relation.data_pos = Array.isArray(relation.data_pos) ? relation.data_pos : [];
  } else {
    delete relation.data_type;
    delete relation.data_pos;
  }
  return relation;
}

function normalizedNode(raw) {
  const node = clone(raw);
  node.id = Number(node.id);
  node.input_num = Number(node.input_num || 0);
  node.output_num = Number(node.output_num || 0);
  return node;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function signature(value) {
  return JSON.stringify(stableValue(value));
}

function differenceCount(left, right) {
  const counts = new Map();
  right.forEach((item) => counts.set(signature(item), (counts.get(signature(item)) || 0) + 1));
  let difference = 0;
  left.forEach((item) => {
    const key = signature(item);
    const count = counts.get(key) || 0;
    if (count) counts.set(key, count - 1);
    else difference += 1;
  });
  return difference;
}

function multisetDifference(left, right) {
  const counts = new Map();
  right.forEach((item) => counts.set(signature(item), (counts.get(signature(item)) || 0) + 1));
  return left.filter((item) => {
    const key = signature(item);
    const count = counts.get(key) || 0;
    if (!count) return true;
    counts.set(key, count - 1);
    return false;
  });
}

function affectedNodeFields(before, after) {
  const beforeFields = { id: before.id };
  const afterFields = { id: after.id };
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  keys.delete("id");
  keys.forEach((key) => {
    if (signature(before[key]) === signature(after[key])) return;
    if (Object.hasOwn(before, key)) beforeFields[key] = before[key];
    if (Object.hasOwn(after, key)) afterFields[key] = after[key];
  });
  return { before: beforeFields, after: afterFields };
}

function compactAffectedJson() {
  const originalData = editableData(state.originalGraph);
  const currentData = editableData();
  const currentNodes = state.graph.nodes.filter((node) => node.kind === "node");
  const retainedIndexes = new Set();
  const deletedNodes = [];
  const addedNodes = [];
  const modifiedBefore = [];
  const modifiedAfter = [];

  currentNodes.forEach((node) => {
    const after = normalizedNode(node.raw);
    if (node.editorOriginalIndex === undefined) {
      addedNodes.push(after);
      return;
    }
    retainedIndexes.add(node.editorOriginalIndex);
    const before = originalData.nodes[node.editorOriginalIndex];
    if (!before || signature(before) === signature(after)) return;
    const affected = affectedNodeFields(before, after);
    modifiedBefore.push(affected.before);
    modifiedAfter.push(affected.after);
  });
  originalData.nodes.forEach((node, index) => {
    if (!retainedIndexes.has(index)) deletedNodes.push(node);
  });

  const savedRelations = currentData.relations.map(normalizedRelation);
  const deletedRelations = multisetDifference(originalData.relations, savedRelations);
  const addedRelations = multisetDifference(savedRelations, originalData.relations);
  const beforeJson = {};
  const afterJson = {};
  if (deletedNodes.length) beforeJson.deleted_nodes = deletedNodes;
  if (modifiedBefore.length) beforeJson.modified_nodes = modifiedBefore;
  if (deletedRelations.length) beforeJson.deleted_relations = deletedRelations;
  if (addedNodes.length) afterJson.added_nodes = addedNodes;
  if (modifiedAfter.length) afterJson.modified_nodes = modifiedAfter;
  if (addedRelations.length) afterJson.added_relations = addedRelations;
  return { beforeJson, afterJson };
}

function buildSavePreview() {
  const original = editableData(state.originalGraph);
  const current = editableData();
  const originalRelations = original.relations.map(normalizedRelation);
  const currentRelations = current.relations.map(normalizedRelation);
  let changedNodes = 0;
  let changedIds = 0;
  state.graph.nodes.filter((node) => node.kind === "node" && node.editorOriginalIndex !== undefined).forEach((node) => {
    const originalNode = original.nodes[node.editorOriginalIndex];
    if (originalNode && signature(originalNode) !== signature(node.raw)) changedNodes += 1;
    if (Number(node.editorOriginalId) !== Number(node.nodeId)) changedIds += 1;
  });
  const addedNodes = state.graph.nodes.filter((node) =>
    node.kind === "node" && node.editorOriginalIndex === undefined
  ).length;
  const addedRelations = differenceCount(currentRelations, originalRelations);
  const removedRelations = differenceCount(originalRelations, currentRelations);
  const retainedOriginalIndexes = new Set(
    state.graph.nodes
      .filter((node) => node.kind === "node" && node.editorOriginalIndex !== undefined)
      .map((node) => node.editorOriginalIndex)
  );
  const removedNodeIds = original.nodes
    .filter((_, index) => !retainedOriginalIndexes.has(index))
    .map((node) => Number(node.id));
  const removedNodes = removedNodeIds.length;
  const cleanedInternalFields = current.relations.filter((relation) =>
    Number(relation.dst_node_id) !== 0 && ("data_type" in relation || "data_pos" in relation)
  ).length;
  const knownPairs = new Set((state.audit?.templates || []).map((template) => `${template.plugin}\0${template.func}`));
  const unknownNodes = current.nodes.filter((node) => !knownPairs.has(`${node.plugin || ""}\0${node.func || ""}`));
  const parameterIssues = current.nodes.filter((node) =>
    !Array.isArray(node.input_param) || node.input_param.length !== Number(node.input_num) ||
    !Array.isArray(node.output_param) || node.output_param.length !== Number(node.output_num)
  );
  const terminalNodes = state.graph.nodes.filter((node) =>
    node.kind === "node" && !state.graph.edges.some((edge) => edge.source === node.key)
  );
  return {
    addedNodes,
    removedNodes,
    changedNodes,
    changedIds,
    addedRelations,
    removedRelations,
    removedNodeIds,
    cleanedInternalFields,
    unknownNodes,
    parameterIssues,
    terminalNodes,
  };
}

function renderSavePreview() {
  const preview = buildSavePreview();
  const metrics = [
    [preview.addedNodes, "新增函数节点"],
    [preview.removedNodes, "删除函数节点"],
    [preview.changedNodes, "修改现有节点"],
    [preview.addedRelations, "新增或改变连线"],
    [preview.removedRelations, "删除或改变连线"],
    [state.graph.nodes.filter((node) => node.kind === "sink").length, "保存后的 SDK 输出"],
  ];
  elements.savePreviewSummary.innerHTML = metrics.map(([value, label]) =>
    `<div class="preview-item"><strong>${value}</strong><span>${label}</span></div>`
  ).join("");

  const warnings = [];
  if (preview.changedIds) warnings.push(`${preview.changedIds} 个现有节点的 ID 将改变；请确认其他配置没有在 relations 之外引用这些 ID。`);
  if (preview.removedNodeIds.length) warnings.push(`将删除节点 ID ${preview.removedNodeIds.join("、")}；其他节点 ID 保持不变，编号空洞会被保留。`);
  if (preview.cleanedInternalFields) warnings.push(`${preview.cleanedInternalFields} 条普通连线上的 data_type / data_pos 将被清理。`);
  if (preview.unknownNodes.length) warnings.push(`以下 plugin / func 组合未在当前数据库模板中出现：${preview.unknownNodes.slice(0, 8).map((node) => `${node.plugin || "?"} / ${node.func}`).join("、")}`);
  if (preview.parameterIssues.length) warnings.push(`${preview.parameterIssues.length} 个节点的端口数量和参数数组长度不一致，保存会被服务端拒绝。`);
  if (preview.terminalNodes.length) warnings.push(`以下函数没有后续连线，请确认是有意结束：${preview.terminalNodes.slice(0, 10).map((node) => node.title).join("、")}`);
  elements.savePreviewWarnings.innerHTML = warnings.length
    ? warnings.map((warning) => `<div class="preview-warning">${escapeHtml(warning)}</div>`).join("")
    : '<div class="preview-safe">未发现需要额外确认的结构风险。</div>';

  const audit = state.audit?.summary || {};
  const auditRows = [
    ["工作流", audit.workflowCount ?? "—"],
    ["函数节点", audit.nodeCount ?? "—"],
    ["关系", audit.relationCount ?? "—"],
    ["函数模板", state.audit?.templates?.length ?? "—"],
    ["内部线含 data_type", audit.internalDataTypeCount ?? "—"],
    ["节点 ID 非连续工作流", audit.nodeIdIssueCount ?? "—"],
    ["参数数组长度异常", audit.parameterLengthIssueCount ?? "—"],
    ["缺少标准字段节点", audit.missingStandardFieldCount ?? "—"],
  ];
  elements.auditSummary.innerHTML = auditRows.map(([label, value]) =>
    `<span><em>${escapeHtml(label)}</em><strong>${escapeHtml(value)}</strong></span>`
  ).join("");

  const affectedJson = compactAffectedJson();
  elements.originalJsonPreview.textContent = JSON.stringify(affectedJson.beforeJson, null, 2);
  elements.savedJsonPreview.textContent = JSON.stringify(affectedJson.afterJson, null, 2);
}

async function saveEdits() {
  if (!state.editing || !state.dirty) return;
  const unconnectedOutput = state.graph.nodes.find((node) =>
    node.kind === "sink" && !state.graph.edges.some((edge) => edge.target === node.key)
  );
  if (unconnectedOutput) {
    showCopyToast(`请先连接或删除未连接的 ${unconnectedOutput.title}`);
    return;
  }
  try { await loadAudit(); } catch {}
  renderSavePreview();
  if (!elements.savePreviewDialog.open) elements.savePreviewDialog.showModal();
}

async function performSaveEdits(event) {
  event?.preventDefault();
  if (!state.editing || !state.dirty) return;
  elements.savePreviewDialog.close();
  const data = editableData();
  elements.saveButton.disabled = true;
  elements.saveButton.textContent = "正在保存…";
  elements.confirmSave.disabled = true;
  try {
    const result = await request("/api/workflow/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        table: state.table,
        id: state.graph.id,
        revision: state.graph.revision,
        nodes: data.nodes,
        relations: data.relations,
      }),
    });
    state.graph = result.graph;
    state.originalGraph = null;
    leaveEditing();
    const listResult = await request(`/api/items?table=${state.table}`);
    state.items = listResult.items;
    state.selectedId = result.graph.id;
    renderList();
    const backupName = result.backupPath.split(/[\\/]/).pop();
    showCopyToast(`保存成功，已备份为 ${backupName}`);
  } catch (error) {
    elements.saveButton.disabled = false;
    elements.saveButton.textContent = "保存修改";
    showCopyToast(error.message);
  } finally {
    elements.confirmSave.disabled = false;
  }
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
    if (tab.dataset.table === state.table || !confirmLeaveEditing()) return;
    document.querySelectorAll(".tab").forEach((item) => item.classList.remove("active"));
    tab.classList.add("active");
    state.table = tab.dataset.table;
    elements.search.value = "";
    await loadItems();
  });
});

elements.search.addEventListener("input", renderList);
elements.dbSwitcher.addEventListener("change", switchDatabase);
elements.dbSwitcher.addEventListener("dblclick", (event) => {
  event.preventDefault();
  pickDatabase();
});
elements.form.addEventListener("submit", connectDatabase);
document.querySelector("#connect-button").addEventListener("click", showConnectDialog);
document.querySelector("#cancel-connect").addEventListener("click", () => elements.dialog.close());
document.querySelector("#fit-button").addEventListener("click", fitGraph);
document.querySelector("#organize-button").addEventListener("click", organizeGraph);
document.querySelector("#help-button").addEventListener("click", () => document.querySelector("#help-dialog").showModal());
elements.editButton.addEventListener("click", enterEditing);
elements.newNodeButton.addEventListener("click", () => openNodeDialog("new"));
elements.newOutputButton.addEventListener("click", () => openOutputDialog("new"));
elements.duplicateNodeButton.addEventListener("click", duplicateSelectedNode);
elements.insertNodeButton.addEventListener("click", openInsertNodeDialog);
elements.deleteSelectionButton.addEventListener("click", deleteSelection);
elements.undoButton.addEventListener("click", undoEdit);
elements.redoButton.addEventListener("click", redoEdit);
elements.discardButton.addEventListener("click", discardEdits);
elements.saveButton.addEventListener("click", saveEdits);
elements.savePreviewForm.addEventListener("submit", performSaveEdits);
document.querySelector("#cancel-save-preview").addEventListener("click", () => {
  elements.savePreviewDialog.close();
});
elements.nodeForm.addEventListener("submit", submitNodeForm);
elements.nodeTemplate.addEventListener("change", applySelectedTemplate);
document.querySelector("#cancel-node").addEventListener("click", () => {
  state.insertEdgeKey = null;
  elements.nodeDialog.close();
});
elements.outputForm.addEventListener("submit", submitOutputForm);
document.querySelector("#cancel-output").addEventListener("click", () => elements.outputDialog.close());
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
  elements.canvas.classList.add(state.editing ? "panning" : "dragging");
});
elements.canvas.addEventListener("pointermove", (event) => {
  if (!state.pointer) return;
  state.transform.x = state.pointer.tx + event.clientX - state.pointer.x;
  state.transform.y = state.pointer.ty + event.clientY - state.pointer.y;
  applyTransform();
});
elements.canvas.addEventListener("pointerup", () => {
  state.pointer = null;
  elements.canvas.classList.remove("dragging", "panning");
});
elements.canvas.addEventListener("contextmenu", (event) => {
  if (event.target !== elements.canvas) return;
  event.preventDefault();
  if (state.editing) {
    if (state.focusedNodeKey || state.selectedEdgeKey) {
      closeDetails();
      clearEdgeSelection();
      window.getSelection()?.removeAllRanges();
      return;
    }
    const point = graphPoint(event.clientX, event.clientY);
    openNodeDialog("new", null, { x: Math.round(point.x - 115), y: Math.round(point.y - 46) });
    return;
  }
  closeDetails();
  clearEdgeSelection();
  window.getSelection()?.removeAllRanges();
});

window.addEventListener("pointermove", (event) => {
  if (moveNodeDrag(event)) return;
  moveConnection(event);
});

window.addEventListener("pointerup", (event) => {
  if (finishNodeDrag()) return;
  completeConnection(event);
});

window.addEventListener("keydown", (event) => {
  const typing = event.target.matches?.("input, textarea, select") || event.target.closest?.("dialog[open]");
  if (typing) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    saveEdits();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) redoEdit();
    else undoEdit();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
    event.preventDefault();
    redoEdit();
    return;
  }
  if (event.key === "Delete") deleteSelection();
  if (event.key === "Escape") cancelConnection();
});

window.addEventListener("beforeunload", (event) => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = "";
});

window.addEventListener("resize", () => state.graph && fitGraph());

try {
  setSidebarCollapsed(localStorage.getItem("workflow-viewer-sidebar-collapsed") === "true", false);
} catch {
  setSidebarCollapsed(false, false);
}

updateEditorButtons();

(async function bootstrap() {
  try {
    const status = await request("/api/status");
    elements.dbPath.value = status.defaultPath || elements.dbPath.value;
    if (status.connected) {
      updateSessionState(status);
      await loadItems();
    } else {
      showConnectDialog();
    }
  } catch {
    showConnectDialog();
  }
})();
