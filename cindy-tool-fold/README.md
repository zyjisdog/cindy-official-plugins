# cindy-tool-fold

将历史工具调用与结果折叠成批记录和精确读回指针。插件在 `will-model-request` 的 `payload` 阶段处理供应商请求，不执行工具，也不修改引擎历史。

## 支持范围

- Anthropic Messages、OpenAI Chat Completions、OpenAI Responses、Gemini；
- Pi、Claude Code、Codex 由 #14204 的请求接缝接入；
- SSH、设备托管、ACP 等不支持该接缝的场景透明跳过。

Pi 内部 `toolCall` / `toolResult` 不是产品输入。Pi 桥接在请求接缝处已经转换成供应商格式。

## 读回

`cindy_toolfold_read` 接受 `batch` 或 `call_id`，以及可选的 `part`、`offset`、`limit`。默认返回参数与结果；`part: "result"` 只返回结果。每页最多 20,000 字符，宿主原文按目标页定位读取，不从头重读。普通原文来自最近一次索引，宿主外置的原文通过 `lifecycle/original` 读取。

读回依赖清单声明的 `sessionContext: true`：宿主在每次工具调用中注入带签名的会话上下文。插件不会用全局默认会话替代缺失上下文；宿主拒绝或原文不可用时返回明确错误/不可用标记，不冒充空结果。插件只保存已折叠调用与锚点，会话数和索引字符数均有上限；不承诺跨任务清理后的持久读回。

## 生效与失败

清单声明 `subscribe.defaultOn: true`，依赖宿主 #14352 的默认生效规则：安装并启用后对本机所有任务生效，无需逐任务选择。该插件只应使用 `skip-optimization` 失败动作；任何解析、规划或宿主读回异常都不阻塞原请求。

## 实现

`src/core.ts` 是与格式无关的区间规划内核；`src/wire.ts` 负责四种供应商格式的读取与写回；`src/planner.ts` 负责归一化往返视图；`src/main.ts` 注册接缝和读回工具。提交的 `main.js` 由 `npm run build` 生成。

测试使用 Node 内置测试器。完整回归：`node --test ../.tests/cindy-tool-fold.test.mjs`（从源码现编内核用例）；插件入口验收：`node --test .tests/*.test.mjs`。

## 已知边界

- 单成员批次何时折叠是产品阈值决策，当前仍沿用 36,000 字符门槛。
- 供应商对历史工具参数 schema、Chat 额外 assistant 字段、Gemini 自由 Struct 的校验，尚未完成真实端点验证。
- 未声明 Node 能力；原文索引在插件逻辑页内，不随 owner 切换主动清理。
