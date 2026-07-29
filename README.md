# Workflow Viewer

用于图形化查看加密 `scan_config.db` 中的 `workflow_group` 和 `workflow_library`。工具完全在本机运行，数据库始终以只读方式打开。

## 最简单的启动方式

双击项目根目录中的：

```text
启动工作流查看器.cmd
```

随后：

1. Windows 文件选择窗口会自动打开。
2. 选择要查看的 `scan_config.db`。
3. 浏览器自动打开，在连接窗口输入数据库密码。
4. 使用完毕后关闭启动命令窗口，或在窗口中按 `Ctrl+C`。

如果取消文件选择，工具不会启动。

## 功能

- 浏览、搜索 `workflow_group` 与 `workflow_library`
- 直接按节点中的 `func` 函数名搜索所属工作流
- 按数据库中的 `posx` / `posy` 还原节点布局
- 展示输入/输出端口、节点关系和 `data_type`
- 滚轮缩放、拖拽画布、一键适应视图
- 点击节点查看插件、端口、坐标和完整 JSON 配置
- SQLCipher 4 密码验证；密码仅保存在进程内存中

## PowerShell 启动方式

需要 Windows 和 Python 3.13（也兼容该依赖提供 wheel 的其他 Python 版本）。

主动弹出数据库选择窗口：

```powershell
cd D:\source\db-workflow-viewer
.\start.ps1 -PickDatabase
```

直接指定数据库：

```powershell
.\start.ps1 -Database 'C:\data\scan_config.db' -Port 9000
```

首次运行会在项目内创建 `.venv` 并安装 `sqlcipher3-wheels`。之后浏览器自动打开 <http://127.0.0.1:8765>。

## 数据安全

- 数据库连接使用 `mode=ro` 和 `PRAGMA query_only=ON`。
- 工具没有增删改接口。
- 数据库、密码、虚拟环境和日志不会纳入 Git。

## 节点映射

- 普通节点来自 `merge_nodes` 或 `nodes`。
- `workflow_library.initial_nodes` 显示为绿色输入节点。
- 关系中 `src_node_id = 0` 的端口连接到对应输入节点。
- 关系中 `dst_node_id = 0` 的数据输出显示为橙色输出节点。
- 带 `data_type` 的连线使用橙色并在连线中部显示类型编号。
- 函数/节点 ID 按 1 基编号，输入输出端口按 0 基编号；若节点数组存在可确定的整体编号偏移，界面会校正显示并明确提示，但不会修改数据库。
