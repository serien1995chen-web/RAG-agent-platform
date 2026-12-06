# Knowledge API 合同

## 固定规模

| 项目                 | 数量 |
| -------------------- | ---: |
| paths                |  103 |
| operations           |  132 |
| component schemas    |  161 |
| component parameters |    8 |
| runtime operations   |  132 |
| deferred operations  |    0 |

完整合同是唯一目标合同；运行时只注册当前阶段批准的 operation。Deferred
operation 不得用占位路由、骨架占位码、200 空对象或其他假成功实现。

## 公共合同

| 项目      | 规则                                                                            |
| --------- | ------------------------------------------------------------------------------- |
| Base path | `/v1/knowledge`                                                                 |
| 健康检查  | `/healthz`、`/readyz`                                                           |
| 认证      | JWT 或 scoped API Key                                                           |
| 租户      | `X-Workspace-Id` 必填                                                           |
| trace     | `traceparent`、`traceId`、`X-Request-Id`                                        |
| 幂等      | 写操作需要 `Idempotency-Key`                                                    |
| 分页      | `cursor` + `limit`，1–200，默认 50                                              |
| 成功响应  | `{ success, data, traceId, requestId }`                                         |
| 错误响应  | `{ success:false, error:{code,message,retryable,details}, traceId, requestId }` |
| 错误码    | 只允许 `KNOWLEDGE_*`                                                            |

## Runtime 132

完整目标合同当前全部注册为 runtime。唯一 machine-readable 清单为
`packages/contracts/src/openapi/runtime-registry.data.json`；聊天 RAG
集成使用 `API-SEARCH-CHAT-RETRIEVAL`。

## Deferred

当前 deferred manifest 为 0。runtime registry 与 deferred manifest 必须无交集，
并集恰为 132。
