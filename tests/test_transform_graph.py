import json
import unittest
from unittest import mock

from app import open_user_interface, transform_graph


class TransformGraphTests(unittest.TestCase):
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

    @mock.patch("app.subprocess.Popen")
    def test_desktop_window_uses_browser_app_mode(self, popen: mock.Mock) -> None:
        open_user_interface("http://127.0.0.1:8765", r"C:\Chrome\chrome.exe")

        arguments = popen.call_args.args[0]
        self.assertEqual(arguments[0], r"C:\Chrome\chrome.exe")
        self.assertIn("--app=http://127.0.0.1:8765", arguments)
        self.assertIn("--start-maximized", arguments)


if __name__ == "__main__":
    unittest.main()
