# RAG-agent-platform 知识库五项交互修复验收

- 分支：`codex/kb-six-interaction-audit-20261127`
- 验收日期：2026-11-29（Asia/Shanghai）
- 计划：知识库五项交互验收修复计划
- 结论：原审计 12 项差异全部修复；专项 E2E `mismatches.json=[]`，控制台错误为 `[]`。

## 核心结果

| 检查               | 结果                                               |
| ------------------ | -------------------------------------------------- |
| URL 重训练 dry-run | HTTP 200，生成 20 个真实分块，确认上传可用         |
| URL 重训练提交     | HTTP 202，提示“重训练任务已提交”                   |
| 普通分块重复答案   | API 重复答案 0、Data 答案卡 0                      |
| Data 编辑信息架构  | 常规/QA 模式均无“参与检索”“编辑历史”“向量模型”     |
| Data 编辑尺寸      | 800×620，10px 圆角                                 |
| 搜索滚动           | 页面高度 900 = 视口高度 900；结果区独立滚动        |
| 搜索页左上角       | 根目录/知识库与数据集/搜索测试同排，无标题介绍重叠 |
| Markdown 标题      | h1/h2/h3 为 28/24/20px、700 字重                   |
| 测试参数           | 固定显示五项参数及关闭状态                         |
| 搜索结果编辑       | 悬停“编辑数据”直接打开共享 Segment 编辑弹窗        |
| 搜索过滤           | 标签过滤 0 个；滑块 2 个                           |
| 参数边界           | 20001 与 1.01 被字段级错误拦截，弹窗不关闭         |

## 验证门禁

| 门禁                                     | 结果                                   |
| ---------------------------------------- | -------------------------------------- |
| `kb-five-interaction-audit-20261129` E2E | 1/1 通过                               |
| S6 真实处理 + 手动/批量 Segment 集成测试 | 14/14 通过                             |
| Web 单元测试                             | 124/124 通过                           |
| Service 单元测试                         | 206/206 通过                           |
| Contract 测试                            | 27/27 通过                             |
| Typecheck                                | 12/12 workspace 通过                   |
| ESLint                                   | 通过                                   |
| OpenAPI                                  | 102 paths、131 operations、158 schemas |
| Runtime inventory                        | runtime 131、deferred 0                |

相关既有 E2E 中，Data/Import、Search/Info、Detail、单页 URL、QA、六项交互专项均已通过；单页 URL 超过 10 个链接的旧用例已改为断言“下一步禁用”。

## 历史数据修复

修复脚本默认 dry-run，仅命中去除首尾空白后
`question=answer=content` 的分块，不输出正文：

```bash
pnpm repair:ordinary-segment-answers
```

本次 dry-run 总计命中 **5013** 条，分布在工作区、知识库和来源中；
输出 ID 只保留后 6 位。命中中包含大量本地/测试工作区数据，当前尚未执行写入。

确认执行时必须显式设置：

```bash
KB_REPAIR_CONFIRM=REPAIR_ORDINARY_SEGMENT_ANSWERS \
  pnpm repair:ordinary-segment-answers --apply
```

脚本使用版本 CAS 和审计历史，重复执行应得到 0 条命中。

## 文件

- `mismatches.json`：最终差异列表，应为空数组。
- `observations.json`：页面、接口、DOM、尺寸和滚动证据。
- `network.json`：真实 `/v1/knowledge/*` 请求记录。
- `console-errors.json`：浏览器控制台错误。
- `project-*.png`：1440×900 截图。
- `*.metrics.json`：DOM 几何和样式指标。
- `SHA256SUMS.txt`：除自身外全部证据文件校验和。
