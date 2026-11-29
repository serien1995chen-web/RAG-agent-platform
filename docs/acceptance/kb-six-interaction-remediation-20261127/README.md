# FastGPT 知识库六项交互修复验收

- 验收日期：2026-11-27（Asia/Shanghai）
- 分支：`codex/kb-six-interaction-audit-20261127`
- 修复前基线：`9db31c2d3da37045484ba96b87edaf6446f35f57`
- 结论：F1–F8 全部通过；专项 `mismatches.json` 为 `[]`，浏览器控制台错误为 `[]`。

## 修复结果

| 问题                | 结果                                                        |
| ------------------- | ----------------------------------------------------------- |
| F1 URL 输入信息架构 | 使用“网络链接 / 选择器 / 使用教程 / 10 行 / 最多 10 个链接” |
| F2 URL 数据预览     | 与本地文件和重训练共用左右双栏真实预览                      |
| F3 URL 确认上传     | 统一为来源名 / 状态 / 操作三列表格                          |
| F4 重训练预览       | 删除重训练横幅、摘要卡和中部空白                            |
| F5 训练状态         | 服务端训练投影，按真实模式生成条件阶段链和计数              |
| F6 训练异常列表     | 服务端分页，展示分块号、阶段、用户错误文案和真实操作        |
| F7 标签设置         | 标签管理移入名称下拉，移除底部重复入口                      |
| F8 定时同步         | 仅保留标题和开关，说明文字仅供辅助技术读取                  |

## 接口与后端

- `GET /v1/knowledge/sources/{sourceId}/training-detail`
- `GET /v1/knowledge/sources/{sourceId}/training-errors`
- `GET /v1/knowledge/spaces/{spaceId}/training-errors`
- `POST /v1/knowledge/sources/{sourceId}/training-errors/retry`

训练投影直接读取 canonical Source、Segment、Job 数据，没有新增集合、迁移或前端 mock。重试复用真实索引 Job 和失败 Job 重入队流程。

URL 专项使用 `https://doc.fastgpt.cn/` 的真实 dry-run 请求，不再通过 `page.route` 注入预览数据。

## 验证

| 门禁                                           | 结果                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| 六项专项 E2E                                   | 1/1 通过                                                                            |
| 相关 E2E 回归                                  | 6 个文件、18 个用例通过；1 个外部公开 fixture 用例按配置跳过                        |
| 合同测试                                       | 197/197 通过                                                                        |
| Service unit + integration（本地真实基础设施） | 590/590 通过                                                                        |
| Tenant                                         | 59/59 通过                                                                          |
| Concurrency                                    | 61/61 通过                                                                          |
| Fault                                          | 94/94 通过                                                                          |
| Web unit                                       | 124/124 通过                                                                        |
| 全量 E2E                                       | 228/228 可执行用例通过；38 个依赖外部环境的用例跳过（最终单条动画时序用例重跑通过） |
| Typecheck                                      | 12/12 workspace 通过                                                                |
| Lint / format / architecture / forbidden files | 全部通过                                                                            |
| OpenAPI / inventory / runtime                  | 102 paths、131 operations、158 schemas、runtime 131                                 |

`pnpm test` 的整仓原始命令仍会因当前 shell 未提供 `KB_TEST_MONGO_URI`、`KB_TEST_PG_URL` 和真实 AIPROXY 凭证而失败；本报告中的 Service、Tenant、Concurrency、Fault、E2E 使用本地测试基础设施变量补跑，真实外部 Provider 凭证缺失不属于本次代码回归。

## 文件

- `mismatches.json`：最终差异列表，空数组。
- `console-errors.json`：最终浏览器控制台错误，空数组。
- `observations.json`：页面文本、DOM 几何与合同观察。
- `network.json`：真实 `/v1/knowledge/*` 请求记录。
- `project-*.png`：修复后截图。
- `project-*.metrics.json`：尺寸、间距、滚动与布局度量。
- `SHA256SUMS.txt`：截图校验和。
