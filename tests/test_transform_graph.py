import json
import tempfile
import unittest
from unittest import mock
from pathlib import Path

from sqlcipher3 import dbapi2 as sqlite

from app import (
    AppError,
    ConflictError,
    DatabaseSession,
    audit_database,
    open_user_interface,
    pick_database_file,
    preserve_collection_field_order,
    save_workflow_edit,
    transform_graph,
    validate_workflow_edit,
    workflow_revision,
)


class TransformGraphTests(unittest.TestCase):
    def test_sdk_output_keeps_stored_position(self) -> None:
        row = {
            "id": 1,
            "name": "position",
            "server_type": 0,
            "merge_node": "",
            "merge_nodes": json.dumps([
                {"id": 1, "func": "first", "input_num": 0, "output_num": 1, "posx": 400, "posy": 0}
            ]),
            "relations": json.dumps([{
                "src_node_id": 1,
                "src_port_id": 0,
                "dst_node_id": 0,
                "dst_port_id": 0,
                "data_type": [25],
                "data_pos": [{"pos_x": 100, "pos_y": -50}],
            }]),
        }

        graph = transform_graph("workflow_group", row)
        sink = next(node for node in graph["nodes"] if node["kind"] == "sink")

        self.assertEqual(sink["x"], 100)
        self.assertEqual(sink["y"], 50)

    def test_same_output_type_is_consolidated_without_losing_edges(self) -> None:
        nodes = [
            {"id": 1, "func": "first", "input_num": 0, "output_num": 1},
            {"id": 2, "func": "second", "input_num": 0, "output_num": 1},
            {"id": 3, "func": "third", "input_num": 0, "output_num": 1},
        ]
        relations = [
            {
                "src_node_id": 1,
                "src_port_id": 0,
                "dst_node_id": 0,
                "dst_port_id": 0,
                "data_type": [26],
            },
            {
                "src_node_id": 2,
                "src_port_id": 0,
                "dst_node_id": 0,
                "dst_port_id": 0,
                "data_type": [26],
            },
            {
                "src_node_id": 3,
                "src_port_id": 0,
                "dst_node_id": 0,
                "dst_port_id": 0,
                "data_type": [25],
            },
        ]
        row = {
            "id": 1,
            "name": "sample",
            "server_type": 0,
            "merge_node": "",
            "merge_nodes": json.dumps(nodes),
            "relations": json.dumps(relations),
        }

        graph = transform_graph("workflow_group", row)
        sinks = [node for node in graph["nodes"] if node["kind"] == "sink"]
        output_edges = [edge for edge in graph["edges"] if edge["target"].startswith("sink:")]

        self.assertEqual(graph["outputNodeCount"], 2)
        self.assertEqual(graph["mergedOutputCount"], 1)
        self.assertEqual(len(output_edges), 3)
        self.assertEqual(sorted(node["inputs"] for node in sinks), [1, 2])
        type_26_target = next(node["key"] for node in sinks if node["raw"]["data_type"] == [26])
        self.assertEqual(
            [edge["targetPort"] for edge in output_edges if edge["target"] == type_26_target],
            [0, 1],
        )

    @mock.patch("app.subprocess.run")
    def test_database_picker_uses_current_database_directory(self, run: mock.Mock) -> None:
        run.return_value = mock.Mock(returncode=0, stdout=r"C:\picked\other.db", stderr="")
        with tempfile.TemporaryDirectory() as temporary_directory:
            current = Path(temporary_directory) / "scan_config.db"
            current.touch()

            selected = pick_database_file(str(current))

            self.assertEqual(selected, r"C:\picked\other.db")
            arguments = run.call_args.args[0]
            self.assertIn("-STA", arguments)
            self.assertEqual(arguments[-1], str(current.parent))

    @mock.patch("app.subprocess.Popen")
    def test_desktop_window_uses_browser_app_mode(self, popen: mock.Mock) -> None:
        open_user_interface("http://127.0.0.1:8765", r"C:\Chrome\chrome.exe")

        arguments = popen.call_args.args[0]
        self.assertEqual(arguments[0], r"C:\Chrome\chrome.exe")
        self.assertIn("--app=http://127.0.0.1:8765", arguments)
        self.assertIn("--start-maximized", arguments)


class WorkflowEditTests(unittest.TestCase):
    def test_new_relation_uses_destination_first_field_order(self) -> None:
        relation = {
            "src_node_id": 23,
            "src_port_id": 1,
            "dst_node_id": 12,
            "dst_port_id": 0,
        }

        ordered = preserve_collection_field_order(
            [relation],
            [],
            ("src_node_id", "src_port_id", "dst_node_id", "dst_port_id"),
            ("dst_node_id", "dst_port_id", "src_node_id", "src_port_id"),
        )

        self.assertEqual(
            list(ordered[0]),
            ["dst_node_id", "dst_port_id", "src_node_id", "src_port_id"],
        )

    def test_validation_rejects_relation_outside_port_range(self) -> None:
        nodes = [{"id": 1, "func": "sample", "input_num": 1, "output_num": 1}]
        relations = [{
            "src_node_id": 1,
            "src_port_id": 2,
            "dst_node_id": 0,
            "dst_port_id": 0,
            "data_type": [],
        }]

        with self.assertRaisesRegex(AppError, "输出端口范围"):
            validate_workflow_edit(nodes, relations)

    def test_validation_keeps_sdk_fields_only_for_final_output(self) -> None:
        nodes = [
            {"id": 1, "func": "first", "input_num": 1, "output_num": 1},
            {"id": 2, "func": "second", "input_num": 1, "output_num": 1},
        ]
        internal = {
            "src_node_id": 1,
            "src_port_id": 0,
            "dst_node_id": 2,
            "dst_port_id": 0,
            "data_type": [],
            "data_pos": [{"pos_x": 10, "pos_y": 20}],
        }
        sdk_output = {
            "src_node_id": 2,
            "src_port_id": 0,
            "dst_node_id": 0,
            "dst_port_id": 0,
            "data_type": [25],
            "data_pos": [{"pos_x": 100, "pos_y": -200}],
        }

        _, validated = validate_workflow_edit(nodes, [internal, sdk_output])

        self.assertNotIn("data_type", validated[0])
        self.assertNotIn("data_pos", validated[0])
        self.assertEqual(validated[1]["data_type"], [25])
        self.assertEqual(validated[1]["data_pos"], [{"pos_x": 100, "pos_y": -200}])

    def test_save_updates_only_selected_fields_and_creates_encrypted_backup(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            path = Path(temporary_directory) / "scan_config.db"
            password = "test-password"
            connection = sqlite.connect(str(path))
            connection.execute(f"PRAGMA key='{password}'")
            connection.execute("PRAGMA cipher_compatibility=4")
            connection.execute(
                "CREATE TABLE workflow_group ("
                "id INTEGER PRIMARY KEY, name TEXT, server_type INTEGER, merge_node TEXT, "
                "merge_nodes TEXT, relations TEXT)"
            )
            connection.execute(
                "CREATE TABLE workflow_library ("
                "id INTEGER PRIMARY KEY, name TEXT, note TEXT, nodes TEXT, "
                "initial_nodes TEXT, relations TEXT, config TEXT)"
            )
            original_nodes = [{"id": 1, "func": "old", "input_num": 1, "output_num": 1}]
            connection.execute(
                "INSERT INTO workflow_group VALUES (?, ?, ?, ?, ?, ?)",
                (1, "keep-name", 7, "keep-merge", json.dumps(original_nodes), "[]"),
            )
            connection.commit()
            connection.close()

            session = DatabaseSession(path=path, password=password)
            with session.open() as read_connection:
                row = read_connection.execute("SELECT * FROM workflow_group WHERE id = 1").fetchone()
                revision = workflow_revision("workflow_group", row)

            audit = audit_database(session)
            self.assertEqual(audit["summary"]["workflowCount"], 1)
            self.assertEqual(audit["summary"]["nodeCount"], 1)
            self.assertEqual(audit["templates"][0]["func"], "old")

            edited_nodes = [{"id": 1, "func": "new", "input_num": 1, "output_num": 1}]
            result = save_workflow_edit(session, "workflow_group", 1, revision, edited_nodes, [])

            self.assertEqual(result["graph"]["nodes"][0]["title"], "new")
            backup_path = Path(result["backupPath"])
            self.assertTrue(backup_path.is_file())
            with session.open() as read_connection:
                saved = read_connection.execute(
                    "SELECT name, server_type, merge_node, merge_nodes FROM workflow_group WHERE id = 1"
                ).fetchone()
            self.assertEqual(saved["name"], "keep-name")
            self.assertEqual(saved["server_type"], 7)
            self.assertEqual(saved["merge_node"], "keep-merge")
            self.assertEqual(json.loads(saved["merge_nodes"])[0]["func"], "new")

            backup = sqlite.connect(str(backup_path))
            backup.execute(f"PRAGMA key='{password}'")
            backup.execute("PRAGMA cipher_compatibility=4")
            backed_up_nodes = backup.execute(
                "SELECT merge_nodes FROM workflow_group WHERE id = 1"
            ).fetchone()[0]
            backup.close()
            self.assertEqual(json.loads(backed_up_nodes)[0]["func"], "old")

            with self.assertRaises(ConflictError):
                save_workflow_edit(session, "workflow_group", 1, revision, edited_nodes, [])

    def test_save_preserves_original_json_field_order(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            path = Path(temporary_directory) / "scan_config.db"
            password = "test-password"
            original_nodes = [{
                "func": "old",
                "output_num": 1,
                "id": 1,
                "input_param": [{"10": "ten", "2": "two", "mode": "keep"}],
                "input_num": 1,
            }]
            original_relations = [{
                "data_pos": [{"pos_y": 20, "pos_x": 10}],
                "dst_port_id": 0,
                "src_node_id": 1,
                "data_type": [25],
                "dst_node_id": 0,
                "src_port_id": 0,
            }]
            connection = sqlite.connect(str(path))
            connection.execute(f"PRAGMA key='{password}'")
            connection.execute("PRAGMA cipher_compatibility=4")
            connection.execute(
                "CREATE TABLE workflow_group ("
                "id INTEGER PRIMARY KEY, name TEXT, server_type INTEGER, merge_node TEXT, "
                "merge_nodes TEXT, relations TEXT)"
            )
            connection.execute(
                "INSERT INTO workflow_group VALUES (?, ?, ?, ?, ?, ?)",
                (1, "order", 0, "", json.dumps(original_nodes), json.dumps(original_relations)),
            )
            connection.commit()
            connection.close()

            session = DatabaseSession(path=path, password=password)
            with session.open() as read_connection:
                row = read_connection.execute("SELECT * FROM workflow_group WHERE id = 1").fetchone()
                revision = workflow_revision("workflow_group", row)

            browser_ordered_nodes = [{
                "id": 1,
                "input_num": 1,
                "output_num": 1,
                "func": "new",
                "input_param": [{"2": "two", "10": "ten", "mode": "changed"}],
            }]
            browser_ordered_relations = [{
                "src_node_id": 1,
                "src_port_id": 0,
                "dst_node_id": 0,
                "dst_port_id": 0,
                "data_type": [25],
                "data_pos": [{"pos_x": 11, "pos_y": 21}],
            }]
            save_workflow_edit(
                session,
                "workflow_group",
                1,
                revision,
                browser_ordered_nodes,
                browser_ordered_relations,
            )

            with session.open() as read_connection:
                saved = read_connection.execute(
                    "SELECT merge_nodes, relations FROM workflow_group WHERE id = 1"
                ).fetchone()
            saved_nodes = json.loads(saved["merge_nodes"])
            saved_relations = json.loads(saved["relations"])
            self.assertEqual(list(saved_nodes[0]), list(original_nodes[0]))
            self.assertEqual(
                list(saved_nodes[0]["input_param"][0]),
                list(original_nodes[0]["input_param"][0]),
            )
            self.assertEqual(list(saved_relations[0]), list(original_relations[0]))
            self.assertEqual(
                list(saved_relations[0]["data_pos"][0]),
                list(original_relations[0]["data_pos"][0]),
            )
            self.assertEqual(saved_nodes[0]["func"], "new")
            self.assertEqual(saved_nodes[0]["input_param"][0]["mode"], "changed")

if __name__ == "__main__":
    unittest.main()
