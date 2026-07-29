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
3. 无标签页和地址栏的桌面应用窗口自动打开，在连接窗口输入数据库密码。
4. 使用完毕后关闭启动命令窗口，或在窗口中按 `Ctrl+C`。

如果取消文件选择，工具不会启动。

## 功能

- 浏览、搜索 `workflow_group` 与 `workflow_library`
- 直接按节点中的 `func` 函数名搜索所属工作流
- 按数据库中的 `posx` / `posy` 还原节点布局
- 一键按流程方向分层整理节点，并自动减少交叉连线
- 展示输入/输出端口、节点关系和 `data_type`
- 左侧工作流列表可收起，滚轮缩放、拖拽画布、一键适应视图
- 单击函数名会持续聚焦相邻节点和连线，单击空白不取消；单击其他函数名可切换聚焦，右击空白才取消
- 双击节点才打开右侧详情，查看端口、坐标和完整 JSON 配置；关闭详情不会清除图上的聚焦状态
- 单击函数名可整段选中并复制；连线具有加宽的点击区域，单击高亮、右击取消高亮
- 流程名称固定显示在顶部中央，整个界面使用黑灰深色主题和白色高对比文字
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

首次运行会在项目内创建 `.venv` 并安装 `sqlcipher3-wheels`。之后会优先使用 Chrome 或 Edge 的应用窗口模式打开 <http://127.0.0.1:8765>，不显示标签页和地址栏。

需要临时改回普通浏览器窗口时：

```powershell
.\start.ps1 -Database 'C:\data\scan_config.db' -WindowMode Browser
```

只启动服务、不打开任何窗口时：

```powershell
.\start.ps1 -Database 'C:\data\scan_config.db' -WindowMode None
```

## 数据安全

- 数据库连接使用 `mode=ro` 和 `PRAGMA query_only=ON`。
- 工具没有增删改接口。
- 数据库、密码、虚拟环境和日志不会纳入 Git。

## 节点映射

- 普通节点来自 `merge_nodes` 或 `nodes`。
- `workflow_library.initial_nodes` 显示为绿色输入节点。
- 关系中 `src_node_id = 0` 的端口连接到对应输入节点。
- 关系中 `dst_node_id = 0` 的数据输出显示为橙色输出节点；相同 `data_type` 的最终输出会合并为一个节点，原始连线分别保留在不同输入端口。
- 带 `data_type` 的连线使用橙色；最终输出的类型编号显示在输出节点上。
- 函数/节点 ID 按 1 基编号，输入输出端口按 0 基编号；若节点数组存在可确定的整体编号偏移，界面会校正显示并明确提示，但不会修改数据库。
