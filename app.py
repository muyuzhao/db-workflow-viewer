from __future__ import annotations

import argparse
import hashlib
import json
import math
import mimetypes
import subprocess
import threading
import webbrowser
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import parse_qs, unquote, urlparse

from sqlcipher3 import dbapi2 as sqlite


ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
ALLOWED_TABLES = {"workflow_group", "workflow_library"}


class AppError(Exception):
    pass


class ConflictError(AppError):
    pass


@dataclass
class DatabaseSession:
    path: Path | None = None
    password: str | None = None

    @property
    def connected(self) -> bool:
        return self.path is not None and self.password is not None

    def connect(self, path_value: str, password: str) -> dict[str, Any]:
        path = Path(path_value).expanduser().resolve()
        if not path.is_file():
            raise AppError(f"数据库文件不存在：{path}")
        if not password:
            raise AppError("请输入数据库密码")

        previous = (self.path, self.password)
        self.path, self.password = path, password
        try:
            with self.open() as connection:
                tables = {
                    row[0]
                    for row in connection.execute(
                        "SELECT name FROM sqlite_master WHERE type='table'"
                    ).fetchall()
                }
                missing = ALLOWED_TABLES - tables
                if missing:
                    raise AppError(f"数据库缺少表：{', '.join(sorted(missing))}")
                counts = {
                    table: connection.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0]
                    for table in sorted(ALLOWED_TABLES)
                }
        except AppError:
            self.path, self.password = previous
            raise
        except sqlite.DatabaseError as error:
            self.path, self.password = previous
            raise AppError("无法打开数据库，请检查文件和密码") from error

        return {"path": str(path), "counts": counts}

    @contextmanager
    def open(self, *, writable: bool = False) -> Iterator[sqlite.Connection]:
        if not self.connected:
            raise AppError("尚未连接数据库")
        assert self.path is not None and self.password is not None
        mode = "rw" if writable else "ro"
        uri = f"file:{self.path.as_posix()}?mode={mode}"
        connection = sqlite.connect(uri, uri=True, check_same_thread=False)
        try:
            escaped_password = self.password.replace("'", "''")
            connection.execute(f"PRAGMA key='{escaped_password}'")
            connection.execute("PRAGMA cipher_compatibility=4")
            if not writable:
                connection.execute("PRAGMA query_only=ON")
            connection.row_factory = sqlite.Row
            yield connection
        finally:
            connection.close()


SESSION = DatabaseSession()
SESSIONS: dict[str, DatabaseSession] = {}
ACTIVE_SESSION_ID: str | None = None
SESSION_LOCK = threading.RLock()


def session_id_for_path(path: Path) -> str:
    return str(path)


def session_label(path: Path) -> str:
    parent = path.parent.name
    return f"{parent}\\{path.name}" if parent else path.name


def table_counts(session: DatabaseSession) -> dict[str, int]:
    with session.open() as connection:
        return {
            table: connection.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0]
            for table in sorted(ALLOWED_TABLES)
        }


def session_summaries() -> list[dict[str, str]]:
    return [
        {"id": session_id, "path": str(session.path), "label": session_label(session.path)}
        for session_id, session in SESSIONS.items()
        if session.path is not None
    ]


def activate_session(session_id: str) -> dict[str, Any]:
    global SESSION, ACTIVE_SESSION_ID
    if session_id not in SESSIONS:
        raise AppError("Database session not found")
    SESSION = SESSIONS[session_id]
    ACTIVE_SESSION_ID = session_id
    counts = table_counts(SESSION)
    assert SESSION.path is not None
    return {
        "connected": True,
        "activeId": ACTIVE_SESSION_ID,
        "path": str(SESSION.path),
        "counts": counts,
        "sessions": session_summaries(),
    }


def connect_database(path_value: str, password: str) -> dict[str, Any]:
    global SESSION, ACTIVE_SESSION_ID
    session = DatabaseSession()
    result = session.connect(path_value, password)
    assert session.path is not None
    session_id = session_id_for_path(session.path)
    SESSIONS[session_id] = session
    SESSION = session
    ACTIVE_SESSION_ID = session_id
    result.update({
        "connected": True,
        "activeId": ACTIVE_SESSION_ID,
        "sessions": session_summaries(),
    })
    return result


def pick_database_file(initial_path: str = "") -> str:
    initial = Path(initial_path).expanduser() if initial_path else ROOT
    initial_directory = initial.parent if initial.suffix else initial
    if not initial_directory.is_dir():
        initial_directory = Path.home()
    powershell_script = r"""
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = 'Select workflow database'
$dialog.Filter = 'Database files (*.db)|*.db|All files (*.*)|*.*'
$dialog.InitialDirectory = $args[0]
$dialog.CheckFileExists = $true
$dialog.Multiselect = $false
try {
    if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        [Console]::Out.Write($dialog.FileName)
    }
} finally {
    $dialog.Dispose()
}
"""
    try:
        result = subprocess.run(
            [
                "powershell.exe",
                "-NoProfile",
                "-STA",
                "-Command",
                powershell_script,
                str(initial_directory),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            timeout=600,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise AppError("\u65e0\u6cd5\u6253\u5f00\u6570\u636e\u5e93\u6587\u4ef6\u9009\u62e9\u7a97\u53e3") from error
    if result.returncode != 0:
        raise AppError("\u65e0\u6cd5\u6253\u5f00\u6570\u636e\u5e93\u6587\u4ef6\u9009\u62e9\u7a97\u53e3")
    return result.stdout.strip()

def parse_json_array(value: Any) -> list[dict[str, Any]]:
    if not value:
        return []
    try:
        parsed = json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return []
    return parsed if isinstance(parsed, list) else []


def preserve_json_field_order(value: Any, original: Any) -> Any:
    """Restore object key order from stored JSON while keeping edited values."""
    if isinstance(value, dict):
        ordered: dict[str, Any] = {}
        original_object = original if isinstance(original, dict) else {}
        for key, original_value in original_object.items():
            if key in value:
                ordered[key] = preserve_json_field_order(value[key], original_value)
        for key, current_value in value.items():
            if key not in ordered:
                ordered[key] = preserve_json_field_order(current_value, None)
        return ordered
    if isinstance(value, list):
        original_items = original if isinstance(original, list) else []
        return [
            preserve_json_field_order(
                item,
                original_items[index] if index < len(original_items) else None,
            )
            for index, item in enumerate(value)
        ]
    return value


def preserve_collection_field_order(
    values: list[dict[str, Any]],
    originals: list[dict[str, Any]],
    identity_fields: tuple[str, ...],
    new_field_order: tuple[str, ...] = (),
) -> list[dict[str, Any]]:
    """Match existing records before restoring their recursive object key order."""
    unused_originals = set(range(len(originals)))
    same_length = len(values) == len(originals)
    result: list[dict[str, Any]] = []
    for index, value in enumerate(values):
        match_index = next(
            (
                candidate_index
                for candidate_index in unused_originals
                if all(
                    value.get(field) == originals[candidate_index].get(field)
                    for field in identity_fields
                )
            ),
            None,
        )
        if match_index is None and same_length and index in unused_originals:
            match_index = index
        original = originals[match_index] if match_index is not None else None
        if original is None and new_field_order:
            original = {field: None for field in new_field_order if field in value}
        if match_index is not None:
            unused_originals.remove(match_index)
        result.append(preserve_json_field_order(value, original))
    return result

def number(value: Any, default: float = 0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def workflow_revision(table: str, row: sqlite.Row | dict[str, Any]) -> str:
    node_field = "merge_nodes" if table == "workflow_group" else "nodes"
    digest = hashlib.sha256()
    for field in (node_field, "relations"):
        value = row[field] or ""
        digest.update(str(value).encode("utf-8"))
        digest.update(b"\0")
    return digest.hexdigest()


def integer_field(value: Any, label: str, *, minimum: int = 0) -> int:
    if isinstance(value, bool):
        raise AppError(f"{label} 必须是整数")
    try:
        result = int(value)
    except (TypeError, ValueError) as error:
        raise AppError(f"{label} 必须是整数") from error
    if result < minimum:
        raise AppError(f"{label} 不能小于 {minimum}")
    return result


def validate_workflow_edit(
    nodes_value: Any, relations_value: Any
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if not isinstance(nodes_value, list) or len(nodes_value) > 10_000:
        raise AppError("节点数据必须是数组，且不能超过 10000 个节点")
    if not isinstance(relations_value, list) or len(relations_value) > 100_000:
        raise AppError("连线数据必须是数组，且不能超过 100000 条")

    nodes: list[dict[str, Any]] = []
    node_ports: dict[int, tuple[int, int]] = {}
    for index, raw in enumerate(nodes_value):
        if not isinstance(raw, dict):
            raise AppError(f"第 {index + 1} 个节点不是对象")
        node = dict(raw)
        node_id = integer_field(node.get("id"), f"第 {index + 1} 个节点 ID", minimum=1)
        if node_id in node_ports:
            raise AppError(f"节点 ID {node_id} 重复")
        func = node.get("func")
        if not isinstance(func, str) or not func.strip():
            raise AppError(f"节点 {node_id} 的函数名称不能为空")
        inputs = integer_field(node.get("input_num", 0), f"节点 {node_id} 输入端口数")
        outputs = integer_field(node.get("output_num", 0), f"节点 {node_id} 输出端口数")
        if inputs > 1000 or outputs > 1000:
            raise AppError(f"节点 {node_id} 的端口数不能超过 1000")
        for coordinate in ("posx", "posy"):
            try:
                coordinate_value = float(node.get(coordinate, 0))
            except (TypeError, ValueError) as error:
                raise AppError(f"节点 {node_id} 的 {coordinate} 不是有效数字") from error
            if not math.isfinite(coordinate_value):
                raise AppError(f"节点 {node_id} 的 {coordinate} 不是有限数字")
        node["id"] = node_id
        node["input_num"] = inputs
        node["output_num"] = outputs
        node_ports[node_id] = (inputs, outputs)
        nodes.append(node)

    relations: list[dict[str, Any]] = []
    for index, raw in enumerate(relations_value):
        if not isinstance(raw, dict):
            raise AppError(f"第 {index + 1} 条连线不是对象")
        relation = dict(raw)
        src_id = integer_field(relation.get("src_node_id", 0), f"连线 {index + 1} 起点 ID")
        dst_id = integer_field(relation.get("dst_node_id", 0), f"连线 {index + 1} 终点 ID")
        src_port = integer_field(relation.get("src_port_id", 0), f"连线 {index + 1} 起点端口")
        dst_port = integer_field(relation.get("dst_port_id", 0), f"连线 {index + 1} 终点端口")
        if src_id == 0 and dst_id == 0:
            raise AppError(f"连线 {index + 1} 不能同时连接两个外部边界")
        if src_id and src_id not in node_ports:
            raise AppError(f"连线 {index + 1} 引用了不存在的起点节点 {src_id}")
        if dst_id and dst_id not in node_ports:
            raise AppError(f"连线 {index + 1} 引用了不存在的终点节点 {dst_id}")
        if src_id and src_port >= node_ports[src_id][1]:
            raise AppError(f"连线 {index + 1} 超出节点 {src_id} 的输出端口范围")
        if dst_id and dst_port >= node_ports[dst_id][0]:
            raise AppError(f"连线 {index + 1} 超出节点 {dst_id} 的输入端口范围")
        if dst_id == 0:
            data_type = relation.get("data_type") or []
            if not isinstance(data_type, list):
                raise AppError(f"连线 {index + 1} 的 data_type 必须是数组")
            data_pos = relation.get("data_pos") or []
            if not isinstance(data_pos, list):
                raise AppError(f"连线 {index + 1} 的 data_pos 必须是数组")
            relation["data_type"] = data_type
            relation["data_pos"] = data_pos
        else:
            # data_type / data_pos 是 SDK 最终输出关系的专用字段。普通节点关系
            # 必须保持原数据库的简洁结构，避免编辑器制造空 data_type。
            relation.pop("data_type", None)
            relation.pop("data_pos", None)
        relation.update(
            {
                "src_node_id": src_id,
                "dst_node_id": dst_id,
                "src_port_id": src_port,
                "dst_port_id": dst_port,
            }
        )
        relations.append(relation)

    try:
        json.dumps(nodes, ensure_ascii=False, allow_nan=False)
        json.dumps(relations, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as error:
        raise AppError("节点或连线包含无法保存的 JSON 数据") from error
    return nodes, relations


def create_encrypted_backup(session: DatabaseSession, source: sqlite.Connection) -> Path:
    assert session.path is not None and session.password is not None
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    backup_path = session.path.with_name(f"{session.path.stem}.backup-{stamp}{session.path.suffix}")
    target = sqlite.connect(str(backup_path))
    try:
        escaped_password = session.password.replace("'", "''")
        target.execute(f"PRAGMA key='{escaped_password}'")
        target.execute("PRAGMA cipher_compatibility=4")
        source.backup(target)
    except Exception:
        target.close()
        backup_path.unlink(missing_ok=True)
        raise
    else:
        target.close()
    return backup_path


def save_workflow_edit(
    session: DatabaseSession,
    table: str,
    row_id: int,
    expected_revision: str,
    nodes_value: Any,
    relations_value: Any,
) -> dict[str, Any]:
    if table not in ALLOWED_TABLES:
        raise AppError("不支持的数据表")
    nodes, relations = validate_workflow_edit(nodes_value, relations_value)
    node_field = "merge_nodes" if table == "workflow_group" else "nodes"
    with session.open(writable=True) as connection:
        row = connection.execute(
            f'SELECT * FROM "{table}" WHERE id = ?', (row_id,)
        ).fetchone()
        if row is None:
            raise AppError("找不到该工作流")
        if workflow_revision(table, row) != expected_revision:
            raise ConflictError("该工作流已被其他程序修改，请重新载入后再编辑")

        try:
            backup_path = create_encrypted_backup(session, connection)
        except (OSError, sqlite.DatabaseError) as error:
            raise AppError(f"创建数据库备份失败：{error}") from error

        try:
            connection.execute("BEGIN IMMEDIATE")
            latest = connection.execute(
                f'SELECT * FROM "{table}" WHERE id = ?', (row_id,)
            ).fetchone()
            if latest is None or workflow_revision(table, latest) != expected_revision:
                raise ConflictError("该工作流已被其他程序修改，请重新载入后再编辑")
            nodes = preserve_collection_field_order(
                nodes,
                parse_json_array(latest[node_field]),
                ("id",),
            )
            relations = preserve_collection_field_order(
                relations,
                parse_json_array(latest["relations"]),
                ("src_node_id", "src_port_id", "dst_node_id", "dst_port_id"),
                ("dst_node_id", "dst_port_id", "src_node_id", "src_port_id"),
            )
            connection.execute(
                f'UPDATE "{table}" SET "{node_field}" = ?, relations = ? WHERE id = ?',
                (
                    json.dumps(nodes, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
                    json.dumps(relations, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
                    row_id,
                ),
            )
            saved = connection.execute(
                f'SELECT * FROM "{table}" WHERE id = ?', (row_id,)
            ).fetchone()
            connection.commit()
        except Exception:
            connection.rollback()
            raise

    assert saved is not None
    graph = transform_graph(table, saved)
    return {"graph": graph, "backupPath": str(backup_path)}


def audit_database(session: DatabaseSession) -> dict[str, Any]:
    summary = {
        "workflowCount": 0,
        "nodeCount": 0,
        "relationCount": 0,
        "sdkOutputRelationCount": 0,
        "internalDataTypeCount": 0,
        "internalDataPosCount": 0,
        "nodeIdIssueCount": 0,
        "parameterLengthIssueCount": 0,
        "missingStandardFieldCount": 0,
    }
    standard_fields = {
        "concurrent_num",
        "flag",
        "id",
        "input_num",
        "limit_num",
        "output_num",
        "plugin",
        "func",
        "posx",
        "posy",
        "input_param",
        "output_param",
    }
    templates_by_identity: dict[str, dict[str, Any]] = {}
    with session.open() as connection:
        for table, node_field in (
            ("workflow_group", "merge_nodes"),
            ("workflow_library", "nodes"),
        ):
            rows = connection.execute(
                f'SELECT id, "{node_field}", relations FROM "{table}"'
            ).fetchall()
            summary["workflowCount"] += len(rows)
            for row in rows:
                nodes = parse_json_array(row[node_field])
                relations = parse_json_array(row["relations"])
                summary["nodeCount"] += len(nodes)
                summary["relationCount"] += len(relations)
                stored_ids = [int(number(node.get("id"), index + 1)) for index, node in enumerate(nodes)]
                if stored_ids != list(range(1, len(nodes) + 1)):
                    summary["nodeIdIssueCount"] += 1
                for node in nodes:
                    inputs = max(0, int(number(node.get("input_num"), 0)))
                    outputs = max(0, int(number(node.get("output_num"), 0)))
                    input_params = node.get("input_param")
                    output_params = node.get("output_param")
                    if not isinstance(input_params, list) or len(input_params) != inputs:
                        summary["parameterLengthIssueCount"] += 1
                    if not isinstance(output_params, list) or len(output_params) != outputs:
                        summary["parameterLengthIssueCount"] += 1
                    if not standard_fields.issubset(node):
                        summary["missingStandardFieldCount"] += 1
                    plugin = str(node.get("plugin") or "")
                    func = str(node.get("func") or "")
                    if not func:
                        continue
                    identity = json.dumps(
                        [plugin, func, inputs, outputs], ensure_ascii=False
                    )
                    templates_by_identity.setdefault(
                        identity,
                        {
                            "plugin": plugin,
                            "func": func,
                            "input_num": inputs,
                            "output_num": outputs,
                            "sourceTable": table,
                            "sourceWorkflowId": row["id"],
                            "raw": node,
                        },
                    )
                for relation in relations:
                    dst_id = int(number(relation.get("dst_node_id"), 0))
                    if dst_id == 0:
                        summary["sdkOutputRelationCount"] += 1
                    else:
                        if "data_type" in relation:
                            summary["internalDataTypeCount"] += 1
                        if "data_pos" in relation:
                            summary["internalDataPosCount"] += 1

    templates = sorted(
        templates_by_identity.values(),
        key=lambda item: (item["plugin"].lower(), item["func"].lower(), item["input_num"], item["output_num"]),
    )
    return {"summary": summary, "templates": templates}


def transform_graph(table: str, row: sqlite.Row) -> dict[str, Any]:
    node_field = "merge_nodes" if table == "workflow_group" else "nodes"
    regular_nodes = parse_json_array(row[node_field])
    initial_nodes = (
        parse_json_array(row["initial_nodes"]) if table == "workflow_library" else []
    )
    relations = parse_json_array(row["relations"])

    nodes: list[dict[str, Any]] = []
    positions: list[tuple[float, float]] = []
    expected_ids = list(range(1, len(regular_nodes) + 1))
    stored_ids = [
        int(number(raw.get("id"), index + 1))
        for index, raw in enumerate(regular_nodes)
    ]
    referenced_ids = {
        int(number(relation.get(field), 0))
        for relation in relations
        for field in ("src_node_id", "dst_node_id")
        if int(number(relation.get(field), 0)) != 0
    }
    normalize_ids = (
        stored_ids != expected_ids
        and referenced_ids.issubset(set(expected_ids))
        and not referenced_ids.issubset(set(stored_ids))
    )
    warnings: list[dict[str, Any]] = []
    if normalize_ids:
        warnings.append(
            {
                "type": "normalized-node-ids",
                "message": (
                    f"节点 JSON 中的 ID {stored_ids} 与关系引用不一致；"
                    f"按函数 1 基编号显示为 {expected_ids}，数据库未修改。"
                ),
            }
        )

    for index, raw in enumerate(regular_nodes):
        stored_node_id = stored_ids[index]
        node_id = expected_ids[index] if normalize_ids else stored_node_id
        x = number(raw.get("posx"), index * 360)
        y = -number(raw.get("posy"), 0)
        positions.append((x, y))
        nodes.append(
            {
                "key": f"node:{node_id}",
                "nodeId": node_id,
                "storedNodeId": stored_node_id,
                "kind": "node",
                "title": raw.get("func") or f"Node {node_id}",
                "subtitle": raw.get("plugin") or "未标注插件",
                "x": x,
                "y": y,
                "inputs": max(0, int(number(raw.get("input_num"), 0))),
                "outputs": max(0, int(number(raw.get("output_num"), 0))),
                "raw": raw,
            }
        )

    min_x = min((point[0] for point in positions), default=0)
    max_x = max((point[0] for point in positions), default=0)
    source_ports = sorted(
        {
            int(number(relation.get("src_port_id"), 0))
            for relation in relations
            if int(number(relation.get("src_node_id"), -1)) == 0
        }
    )
    initial_by_port = {
        int(number(initial.get("port"), index)): initial
        for index, initial in enumerate(initial_nodes)
    }
    for index, port in enumerate(sorted(set(source_ports) | set(initial_by_port))):
        raw = initial_by_port.get(port, {"port": port})
        x = number(raw.get("posx"), min_x - 360)
        y = -number(raw.get("posy"), index * -150)
        nodes.append(
            {
                "key": f"source:{port}",
                "nodeId": 0,
                "kind": "source",
                "title": raw.get("func") or f"入口 {port}",
                "subtitle": raw.get("plugin") or "外部输入",
                "x": x,
                "y": y,
                "inputs": 0,
                "outputs": 1,
                "raw": raw,
            }
        )

    edges: list[dict[str, Any]] = []
    sink_groups: dict[str, dict[str, Any]] = {}
    for index, relation in enumerate(relations):
        if int(number(relation.get("dst_node_id"), 0)) != 0:
            continue
        data_types = relation.get("data_type") or []
        # data_type 是工作流最终输出的稳定身份。相同类型的关系表示多条路径
        # 汇入同一个外部输出，不应在图上重复创建同名终点。
        identity = json.dumps(data_types, ensure_ascii=False, sort_keys=True)
        group = sink_groups.setdefault(
            identity,
            {
                "key": f"sink:{len(sink_groups)}",
                "data_types": data_types,
                "relations": [],
                "positions": [],
            },
        )
        group["relations"].append((index, relation))
        data_positions = relation.get("data_pos") or []
        if data_positions:
            raw_position = data_positions[0]
            group["positions"].append(
                (
                    number(raw_position.get("pos_x"), max_x + 360),
                    -number(raw_position.get("pos_y"), 0),
                )
            )

    occupied_sink_positions: set[tuple[float, float]] = set()
    for sink_index, group in enumerate(sink_groups.values()):
        positions_for_group = group["positions"]
        x = (
            sum(point[0] for point in positions_for_group) / len(positions_for_group)
            if positions_for_group
            else max_x + 360
        )
        y = (
            sum(point[1] for point in positions_for_group) / len(positions_for_group)
            if positions_for_group
            else sink_index * 150
        )
        while any(
            abs(x - used_x) < 240 and abs(y - used_y) < 120
            for used_x, used_y in occupied_sink_positions
        ):
            y += 130
        occupied_sink_positions.add((x, y))
        data_types = group["data_types"]
        type_label = ", ".join(str(item) for item in data_types)
        relation_count = len(group["relations"])
        nodes.append(
            {
                "key": group["key"],
                "nodeId": 0,
                "kind": "sink",
                "title": f"输出 {type_label}" if type_label else "外部输出",
                "subtitle": (
                    f"{relation_count} 条最终输出合并"
                    if relation_count > 1
                    else ("data_type" if type_label else "workflow output")
                ),
                "x": x,
                "y": y,
                "inputs": relation_count,
                "outputs": 0,
                "raw": {
                    "data_type": data_types,
                    "merged_relation_count": relation_count,
                    "relations": [relation for _, relation in group["relations"]],
                },
            }
        )

    sink_input_ports = {
        relation_index: (group["key"], port)
        for group in sink_groups.values()
        for port, (relation_index, _) in enumerate(group["relations"])
    }
    for index, relation in enumerate(relations):
        src_id = int(number(relation.get("src_node_id"), 0))
        dst_id = int(number(relation.get("dst_node_id"), 0))
        src_port = max(0, int(number(relation.get("src_port_id"), 0)))
        dst_port = max(0, int(number(relation.get("dst_port_id"), 0)))
        source_key = f"source:{src_port}" if src_id == 0 else f"node:{src_id}"
        target_key = f"node:{dst_id}"

        if dst_id == 0:
            target_key, dst_port = sink_input_ports[index]

        edges.append(
            {
                "key": f"edge:{index}",
                "source": source_key,
                "target": target_key,
                "sourcePort": 0 if src_id == 0 else src_port,
                "targetPort": dst_port,
                "dataTypes": relation.get("data_type") or [],
                "raw": relation,
            }
        )

    title = row["name"] or f"Workflow #{row['id']}"
    metadata: dict[str, Any] = {"id": row["id"], "table": table}
    if table == "workflow_group":
        metadata.update({"server_type": row["server_type"], "merge_node": row["merge_node"]})
    else:
        metadata.update({"note": row["note"], "config": parse_json_array(row["config"])})

    return {
        "id": row["id"],
        "revision": workflow_revision(table, row),
        "title": title,
        "table": table,
        "metadata": metadata,
        "warnings": warnings,
        "functionNodeCount": len(regular_nodes),
        "outputNodeCount": len(sink_groups),
        "mergedOutputCount": sum(
            max(0, len(group["relations"]) - 1) for group in sink_groups.values()
        ),
        "boundaryNodeCount": len(nodes) - len(regular_nodes),
        "nodes": nodes,
        "edges": edges,
    }


class AppHandler(BaseHTTPRequestHandler):
    server_version = "WorkflowViewer/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        print(f"[{self.log_date_time_string()}] {format % args}")

    def send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def send_error_json(self, message: str, status: int = HTTPStatus.BAD_REQUEST) -> None:
        self.send_json({"error": message}, status)

    def do_POST(self) -> None:
        route = urlparse(self.path).path
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > 20 * 1024 * 1024:
                raise AppError("请求内容不能超过 20 MB")
            payload = json.loads(self.rfile.read(length) or b"{}")
            if route == "/api/database/pick":
                initial_path = str(SESSION.path) if SESSION.path else ""
                result = {"path": pick_database_file(initial_path)}
            elif route == "/api/connect":
                with SESSION_LOCK:
                    result = connect_database(payload.get("path", ""), payload.get("password", ""))
            elif route == "/api/session/switch":
                with SESSION_LOCK:
                    result = activate_session(str(payload.get("id", "")))
            elif route == "/api/workflow/save":
                table = payload.get("table", "")
                row_id = integer_field(payload.get("id"), "工作流 ID", minimum=1)
                revision = payload.get("revision", "")
                if not isinstance(revision, str) or not revision:
                    raise AppError("缺少原始数据版本")
                with SESSION_LOCK:
                    result = save_workflow_edit(
                        SESSION,
                        table,
                        row_id,
                        revision,
                        payload.get("nodes"),
                        payload.get("relations"),
                    )
            else:
                self.send_error_json("接口不存在", HTTPStatus.NOT_FOUND)
                return
            self.send_json(result)
        except ConflictError as error:
            self.send_error_json(str(error), HTTPStatus.CONFLICT)
        except (AppError, json.JSONDecodeError) as error:
            self.send_error_json(str(error))
        except sqlite.DatabaseError as error:
            self.send_error_json(f"数据库写入失败：{error}")

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/status":
            with SESSION_LOCK:
                counts: dict[str, int] = {}
                if SESSION.connected:
                    try:
                        with SESSION.open() as connection:
                            counts = {
                                table: connection.execute(
                                    f'SELECT count(*) FROM "{table}"'
                                ).fetchone()[0]
                                for table in sorted(ALLOWED_TABLES)
                            }
                    except sqlite.DatabaseError:
                        counts = {}
                self.send_json(
                    {
                        "connected": SESSION.connected,
                        "activeId": ACTIVE_SESSION_ID,
                        "path": str(SESSION.path) if SESSION.path else None,
                        "defaultPath": getattr(self.server, "default_db_path", ""),
                        "counts": counts,
                        "sessions": session_summaries(),
                    }
                )
            return
        if parsed.path == "/api/items":
            self.handle_items(parse_qs(parsed.query))
            return
        if parsed.path == "/api/audit":
            try:
                with SESSION_LOCK:
                    self.send_json(audit_database(SESSION))
            except (AppError, sqlite.DatabaseError) as error:
                self.send_error_json(str(error))
            return
        if parsed.path == "/api/graph":
            self.handle_graph(parse_qs(parsed.query))
            return
        self.serve_static(parsed.path)

    def checked_table(self, query: dict[str, list[str]]) -> str:
        table = query.get("table", [""])[0]
        if table not in ALLOWED_TABLES:
            raise AppError("不支持的数据表")
        return table

    def handle_items(self, query: dict[str, list[str]]) -> None:
        try:
            table = self.checked_table(query)
            with SESSION_LOCK, SESSION.open() as connection:
                if table == "workflow_group":
                    rows = connection.execute(
                        "SELECT id, name, server_type, merge_node, merge_nodes "
                        "FROM workflow_group ORDER BY name, id"
                    ).fetchall()
                    items = []
                    for row in rows:
                        nodes = parse_json_array(row["merge_nodes"])
                        items.append(
                            {
                                "id": row["id"],
                                "name": row["name"],
                                "server_type": row["server_type"],
                                "merge_node": row["merge_node"],
                                "node_count": len(nodes),
                                "functions": [node.get("func", "") for node in nodes],
                            }
                        )
                else:
                    rows = connection.execute(
                        "SELECT id, name, note, nodes FROM workflow_library ORDER BY id"
                    ).fetchall()
                    items = []
                    for row in rows:
                        nodes = parse_json_array(row["nodes"])
                        items.append(
                            {
                                "id": row["id"],
                                "name": row["name"] or f"Workflow #{row['id']}",
                                "note": row["note"],
                                "node_count": len(nodes),
                                "functions": [node.get("func", "") for node in nodes],
                            }
                        )
            self.send_json({"table": table, "items": items})
        except (AppError, sqlite.DatabaseError) as error:
            self.send_error_json(str(error))

    def handle_graph(self, query: dict[str, list[str]]) -> None:
        try:
            table = self.checked_table(query)
            row_id = int(query.get("id", [""])[0])
            with SESSION_LOCK, SESSION.open() as connection:
                row = connection.execute(
                    f'SELECT * FROM "{table}" WHERE id = ?', (row_id,)
                ).fetchone()
            if row is None:
                raise AppError("找不到该工作流")
            self.send_json(transform_graph(table, row))
        except (AppError, sqlite.DatabaseError, ValueError) as error:
            self.send_error_json(str(error))

    def serve_static(self, url_path: str) -> None:
        relative = "index.html" if url_path in ("", "/") else unquote(url_path.lstrip("/"))
        target = (STATIC_DIR / relative).resolve()
        if STATIC_DIR not in target.parents and target != STATIC_DIR:
            self.send_error_json("文件不存在", HTTPStatus.NOT_FOUND)
            return
        if not target.is_file():
            self.send_error_json("文件不存在", HTTPStatus.NOT_FOUND)
            return
        body = target.read_bytes()
        content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="SQLCipher workflow graph viewer")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--db", default=str(Path.home() / "Desktop" / "scan_config.db"))
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument(
        "--app-browser",
        help="Chrome or Edge executable used to open a chromeless desktop app window",
    )
    return parser.parse_args()


def open_user_interface(url: str, app_browser: str | None = None) -> None:
    if app_browser:
        subprocess.Popen(
            [app_browser, f"--app={url}", "--start-maximized"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return
    webbrowser.open(url)


def main() -> None:
    args = parse_args()
    SESSION.path = None
    server = ThreadingHTTPServer((args.host, args.port), AppHandler)
    setattr(server, "default_db_path", args.db)
    url = f"http://{args.host}:{args.port}"
    print(f"Workflow Viewer 已启动：{url}")
    print(f"默认数据库：{args.db}")
    if not args.no_browser:
        threading.Timer(
            0.5,
            open_user_interface,
            args=(url, args.app_browser),
        ).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
