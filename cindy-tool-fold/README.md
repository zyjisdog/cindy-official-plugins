# cindy-tool-fold

将历史工具调用与结果折叠成批记录和精确读回指针。插件在 `will-model-request` 的 `payload` 阶段处理供应商请求，不执行工具，也不修改引擎历史。

## 支持范围

- Anthropic Messages、OpenAI Chat Completions、OpenAI Responses、Gemini；
- Pi、Claude Code、Codex 由 #14204 的请求接缝接入；
- SSH、设备托管、ACP 等不支持该接缝的场景透明跳过。

Pi 内部 `toolCall` / `toolResult` 不是产品输入。Pi 桥接在请求接缝处已经转换成供应商格式。

## 读回

`cindy_toolfold_read` 接受 `batch` 或 `call_id`，以及可选的 `part`、`offset`、`limit`。默认返回参数与结果；`part: "result"` 只返回结果。每页最多 20,000 字符。普通原文来自最近一次请求，宿主外置的原文通过 `lifecycle/original` 读取。

## 生效与失败

清单声明 `subscribe.defaultOn: true`，依赖宿主 #14352 的默认生效规则：安装并启用后对本机所有任务生效，无需逐任务选择。该插件只应使用 `skip-optimization` 失败动作；任何解析、规划或宿主读回异常都不阻塞原请求。

## 实现

`src/core.ts` 是与格式无关的区间规划内核；`src/wire.ts` 负责四种供应商格式的读取与写回；`src/planner.ts` 负责归一化往返视图；`src/main.ts` 注册接缝和读回工具。提交的 `main.js` 由 `npm run build` 生成。

测试使用 Node 内置测试器：`node --test .tests/*.test.mjs`。
