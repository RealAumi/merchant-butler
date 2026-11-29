# 商户管家

美团餐饮 SaaS 的一个可运行演示：每个商户一个耐久的 AI 管家。它自己巡店，决定要不要打扰老板，要改价、下架、回差评、发券时先出审批卡。

界面是中文。代码和注释是英文。

## 一条命令跑起来

```bash
pnpm install
pnpm dev
```

浏览器打开 [http://127.0.0.1:43117](http://127.0.0.1:43117)。API 在 `http://127.0.0.1:9876`。

`pnpm dev` 会先尝试用 [celld](https://celld.dev) 把 Worker 和 Durable Object 拉起来。健康检查过了就用它。没起来就改用本机回退：同一个 `openMerchant`，SQLite 落在 `.data/merchants/`。两种运行时的巡检、审批和崩溃恢复走同一套接口。

再开一个终端：

```bash
pnpm test          # 判断预算、幂等、审批恢复
pnpm scenario      # 四段场景。有 GEMINI_API_KEY 时再跑一遍真模型
```

## 三家种子店

| 店                | 老板在意什么 | 高峰                         |
| ----------------- | ------------ | ---------------------------- |
| 老王面馆 · 望京   | 差评、库存   | 11:00–13:30，17:00–20:30     |
| 江南小馆 · 国贸   | 出餐、差评   | 11:30–14:00                  |
| 夜猫烧烤 · 三里屯 | 营业额、库存 | 19:00–23:30，营业到凌晨 2 点 |

场景页可以把同一件事灌进三家。差评潮在 11:10：老王要审批，江南收进日报，夜猫保持沉默。

## 架构

```mermaid
flowchart LR
  subgraph channels [渠道]
    Web[网页]
    Daxiang[大象 模拟]
  end
  subgraph cell [一个商户一个 Durable Object]
    L1[L1 规则巡检]
    L2[L2 预算 + 小模型]
    Front[前台管家]
    Worker[后台结论]
  end
  Mock[模拟订单 出餐 评价 库存 营业额]
  Web --> Front
  Daxiang --> Front
  Mock --> L1 --> L2 --> Front
  L2 --> Worker --> Front
```

1. **L1** 不调模型。用规则扫差评、出餐超时、库存、营业额。定时巡检用 `sleepUntil`，注入场景用 signal 提前叫醒。
2. **L2** 先算打断预算：不在职责里就沉默，重复的压掉，同类的并进上一条，非高峰收进日报，高峰只放行 P0。有 Gemini 钥匙时，便宜模型只能把这个上限再调安静，不能把预算加响。
3. **L3** 前台跟老板说话，闸住改价、下架、回评、发券。后台把一句结论写回日报，不把分析过程倒给前台。

审批卡在网页里点。通过或拒绝走 `harness.signal`。副作用工具的幂等键是 `merchantId:taskId:toolCallId`，模拟下游认这个键。

工具只有业务工具，没有 shell，也没有读写文件。

## 这几个库怎么用的

版本都钉死在各包的 `package.json` 里。

| 库                                                  | 版本                  | 用在哪                                                                                        |
| --------------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------- |
| pnpm                                                | 10.33.4               | workspace                                                                                     |
| vite-plus                                           | 1.8.0                 | `vp test` / `vp dev` / `vp build`，根上的 `vite.config.ts`                                    |
| celld                                               | 安装脚本当时的 v0.6.3 | `celld dev packages/worker`，一个商户一个 SQLite Durable Object                               |
| `@earendil-works/pi-durable`                        | 1.7.0                 | 每个商户一个 Harness，SQLite 存储、`sleepUntil`、signal、`beforeTool` 审批、`restartLimit: 4` |
| `effect`                                            | 4.1.7                 | 领域类型、`effect/http-api` 上的接口合同、Schema 校验请求                                     |
| `@effect/ui` `@effect/ui-kit` `@effect/ui-devtools` | pkg.pr.new `77391ee`  | 网页。`tsconfig` 开了 `strict` 和 `exactOptionalPropertyTypes`。开发时右下角有 DevTools       |

Effect UI 还不在 npm 上，三个包必须用同一个提交号。pnpm 会报 peer 对不上，可以忽略，实际用的是这一个快照。

## 接真模型

默认是 `BUTLER_LLM=auto`：

- 环境里有 `GEMINI_API_KEY`：走 Gemini。第二层判断默认 `gemini-decision-1`，前台和后台默认 `gemini-4-hydrogen`。
- 没有钥匙：走内置模拟模型，四段场景不用钥匙也能跑完。

钥匙只从环境变量读。不要写进仓库。`.env.example` 里是空位。

```bash
export GEMINI_API_KEY=你的钥匙
# 可选。不设就用 gemini-decision-1 和 gemini-4-hydrogen。
export GEMINI_JUDGE_MODEL=
export GEMINI_AGENT_MODEL=
pnpm dev
```

有钥匙时会请求 `generativelanguage.googleapis.com/v1beta/models`，请求头是 `x-goog-api-key`，日志里不打印钥匙。你指定了 `GEMINI_JUDGE_MODEL` 或 `GEMINI_AGENT_MODEL` 就用你的。默认不再退回 2.5 系列。

也可以：

- `BUTLER_LLM=faux` 强制模拟
- `BUTLER_LLM=openai` 加 `OPENAI_API_KEY`，默认 `gpt-4.1-mini`
- `BUTLER_LLM=compatible` 加 `OPENAI_COMPAT_BASE_URL`，走 OpenAI 兼容接口

追踪：设置 `OTEL_EXPORTER_OTLP_ENDPOINT`，或 `OPIK_API_KEY` 加 `OPIK_WORKSPACE`。Opik 的 `Authorization` 是钥匙本身，不要加 `Bearer `。没配的时候 span 打到控制台。celld 自己的追踪用 `CELLD_OTEL`。

## 崩溃恢复

网页上的「模拟崩溃」会先把「已恢复」写进商户文档，再让 Durable Object `abort`。下一次请求把对象拉起来，`resume()` 接着跑。还没批的卡片还在。审批恢复有测试：`packages/agent/src/approval.test.ts` 会关掉 Harness，重开同一个 SQLite，再 signal。

本机回退是进程直接退出，`pnpm dev` 再把它拉起来。SQLite 还在 `.data/merchants/`。

## 已知限制

这些库都还在变，版本请按锁文件，不要随手升。

- pi-durable 1.7 里，巡检任务自己 `createTask` 开子任务时，SQLite 会报 `tasks.status` 不能为空，整个 Harness 跟着停。所以后台结论由巡检在同一次提交里写进日报，再 `admit` 给前台。`Analyze` 任务定义还在注册表里，审批用的 signal / `beforeTool` 是测过的。
- 模拟模型按固定稿子说话，不是小模型在自由发挥。有 Gemini 钥匙时，L2 和前台才打真模型。
- 大象只实现了渠道接口，消息加上「【大象】」前缀，没有真的发到大象。
- 订单、出餐、评价、库存、营业额都是进程里的模拟数据。
- Effect UI、celld、pi-durable 的 API 还会改。快照提交号是 `77391ee`。

## 这次实际跑通了什么

- `pnpm test`：判断预算、合并、重复抑制、幂等、审批在重启后续跑，且副作用只落一次。
- `pnpm scenario` 的模拟部分：四段场景的三家店结论和上面的表一致。
- celld v0.6.3 在本机 `celld dev` 上跑通了 Worker + SQLite Durable Object。差评潮在 celld 上的结果是：老王 Approval（有一张审批卡），江南 Digest，夜猫 Silent。
- 网页 `vp dev` 在 43117。

真 Gemini 那一轮要看当时的环境里有没有 `GEMINI_API_KEY`。没有的话场景脚本会写明跳过，不会假装跑过。
