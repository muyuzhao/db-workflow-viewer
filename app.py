from __future__ import annotations

import argparse
import json
import mimetypes
import threading
import webbrowser
from dataclasses import dataclass
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from sqlcipher3 import dbapi2 as sqlite


ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
ALLOWED_TABLES = {"workflow_group", "workflow_library"}


class AppError(Exception):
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

    def open(self) -> sqlite.Connection:
        if not self.connected:
            raise AppError("尚未连接数据库")
        assert self.path is not None and self.password is not None
        uri = f"file:{self.path.as_posix()}?mode=ro"
        connection = sqlite.connect(uri, uri=True, check_same_thread=False)
        escaped_password = self.password.replace("'", "''")
        connection.execute(f"PRAGMA key='{escaped_password}'")
        connection.execute("PRAGMA cipher_compatibility=4")
        connection.execute("PRAGMA query_only=ON")
        connection.row_factory = sqlite.Row
        return connection


SESSION = DatabaseSession()
SESSION_LOCK = threading.RLock()


def parse_json_array(value: Any) -> list[dict[str, Any]]:
    if not value:
        return []
    try:
        parsed = json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return []
    return parsed if isinstance(parsed, list) else []


def number(value: Any, default: float = 0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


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
    sink_offset = 0
    occupied_sink_positions: set[tuple[float, float]] = set()
    for index, relation in enumerate(relations):
        src_id = int(number(relation.get("src_node_id"), 0))
        dst_id = int(number(relation.get("dst_node_id"), 0))
        src_port = max(0, int(number(relation.get("src_port_id"), 0)))
        dst_port = max(0, int(number(relation.get("dst_port_id"), 0)))
        source_key = f"source:{src_port}" if src_id == 0 else f"node:{src_id}"
        target_key = f"node:{dst_id}"

        if dst_id == 0:
            target_key = f"sink:{index}"
            data_types = relation.get("data_type") or []
            type_label = ", ".join(str(item) for item in data_types)
            data_positions = relation.get("data_pos") or []
            raw_position = data_positions[0] if data_positions else {}
            x = number(raw_position.get("pos_x"), max_x + 360)
            y = -number(raw_position.get("pos_y"), sink_offset * -150)
            while (x, y) in occupied_sink_positions:
                y += 110
            occupied_sink_positions.add((x, y))
            sink_offset += 1
            nodes.append(
                {
                    "key": target_key,
                    "nodeId": 0,
                    "kind": "sink",
                    "title": f"输出 {type_label}" if type_label else "外部输出",
                    "subtitle": "data_type" if type_label else "workflow output",
                    "x": x,
                    "y": y,
                    "inputs": 1,
                    "outputs": 0,
                    "raw": relation,
                }
            )
            dst_port = 0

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
        "title": title,
        "table": table,
        "metadata": metadata,
        "warnings": warnings,
        "functionNodeCount": len(regular_nodes),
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
        if route != "/api/connect":
            self.send_error_json("接口不存在", HTTPStatus.NOT_FOUND)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length) or b"{}")
            with SESSION_LOCK:
                result = SESSION.connect(payload.get("path", ""), payload.get("password", ""))
            self.send_json(result)
        except (AppError, json.JSONDecodeError) as error:
            self.send_error_json(str(error))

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
                        "path": str(SESSION.path) if SESSION.path else None,
                        "defaultPath": getattr(self.server, "default_db_path", ""),
                        "counts": counts,
                    }
                )
            return
        if parsed.path == "/api/items":
            self.handle_items(parse_qs(parsed.query))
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
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    SESSION.path = None
    server = ThreadingHTTPServer((args.host, args.port), AppHandler)
    setattr(server, "default_db_path", args.db)
    url = f"http://{args.host}:{args.port}"
    print(f"Workflow Viewer 已启动：{url}")
    print(f"默认数据库：{args.db}")
    if not args.no_browser:
        threading.Timer(0.5, webbrowser.open, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
