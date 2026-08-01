# 项目说明

## 定位与边界

- 本项目是本地 SQLCipher 工作流可视化与编辑工具，用于查看和编辑 `workflow_group` 和 `workflow_library`。
- 当前目标是准确展示节点、端口、连线和原始节点配置，并支持普通节点及关系的受控编辑；不提供整库编辑或导出功能。
- 默认读取用户桌面的 `scan_config.db`，数据库文件和密码不得进入 Git。

## 技术栈与目录

- Python 3.13、`sqlcipher3-wheels`、标准库 HTTP 服务。
- `app.py`：默认只读数据库访问、受控保存 API 和静态文件服务。
- `static/`：无构建步骤的 HTML/CSS/JavaScript 节点图界面。
- `start.ps1`：Windows 启动入口，首次运行自动创建 `.venv`，默认使用 Chrome/Edge 应用窗口模式以隐藏标签页和地址栏。

## 启动与验证

- 启动：`powershell -ExecutionPolicy Bypass -File .\start.ps1`
- 双击启动：运行项目根目录的 `启动工作流查看器.cmd`，在系统窗口中选择数据库。
- 自定义数据库：`powershell -ExecutionPolicy Bypass -File .\start.ps1 -Database 'C:\path\scan_config.db'`
- 语法检查：`.\.venv\Scripts\python.exe -m py_compile .\app.py`
- API 冒烟测试：`.\start.ps1 -NoBrowser`，连接真实只读数据库后检查两个列表和图数据接口。

## 数据与凭据

- 浏览时数据库通过 URI `mode=ro` 和 `PRAGMA query_only=ON` 打开；只有明确保存时使用短生命周期的 `mode=rw` 连接。
- 保存前必须创建同密码的加密备份，校验记录版本、节点、端口和关系引用，并在单个事务中写入。
- 密码仅保存在当前 Python 进程内存中，不写入文件、日志或浏览器存储。
- `.db`、`.env`、虚拟环境、日志和缓存均由 `.gitignore` 排除。
