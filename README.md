# 商户智能管家

面向美团餐饮商家的数字员工工作台。每一位员工都是稳定的对象：自己的记忆、例行、职责和打扰偏好，和老板在一条连续对话里共事，需要改价、回评、发券时先出审批卡。产品形态对标 Grok Bot 的「数字员工」，业务场景落在美团餐饮门店——订单、出餐、评价、库存和营业额目前都是模拟数据。

界面是中文。代码和注释是英文。界面交互参考了 DuskBot 的一些模式（侧栏员工、连续对话、审批卡），没有复制其代码。

本仓库未附加许可证，默认保留所有权利（All rights reserved）。

## 演示

演示片（约 2 分 05 秒，1920×1200）见 GitHub Release [`v0.1-demo`](https://github.com/RealAumi/merchant-butler/releases/tag/v0.1-demo)，也可直接下载 [Release 附件](https://github.com/RealAumi/merchant-butler/releases/download/v0.1-demo/merchant-butler-final.mp4)，或打开仓库内的拷贝 [docs/merchant-butler-final.mp4](https://raw.githubusercontent.com/RealAumi/merchant-butler/main/docs/merchant-butler-final.mp4)。完整走查步骤见 [DEMO.md](./DEMO.md)。

本地对照脚本：先起 `pnpm dev`，再跑：

```bash
pnpm e2e:live
```

默认打 `http://127.0.0.1:43117`。需要已安装的 Chrome / Playwright。

## 一条命令跑起来

需要 Node.js ≥ 22.19 和 pnpm 10.33.4。

```bash
pnpm install
```

把你自己的 Google AI Studio 钥匙写进 Worker 目录下的 `.dev.vars`（已在 `.gitignore` 里，不要提交）：

```bash
# packages/worker/.dev.vars
GEMINI_API_KEY=你的钥匙
```

也可以 `export GEMINI_API_KEY=你的钥匙`。没有钥匙时走内置模拟模型，页面和场景脚本仍能跑完，只是对话不会打到 Gemini。

```bash
pnpm dev
```

浏览器打开 [http://127.0.0.1:43117](http://127.0.0.1:43117)。API 在 `http://127.0.0.1:9876`。

`pnpm dev` 会先尝试用 [celld](https://celld.dev) 把 Worker 和 Durable Object 拉起来。健康检查过了就用它。没起来就改用本机回退：同一个 `openMerchant`，SQLite 落在 `.data/merchants/`。两种运行时的巡检、审批和崩溃恢复走同一套接口。celld 运行时的本地状态在 `packages/worker/.celld/`，同样已被忽略。

再开一个终端：

```bash
pnpm test          # 判断预算、幂等、审批恢复
pnpm scenario      # 四段场景。有 GEMINI_API_KEY 时再跑一遍真模型
pnpm e2e:live      # 对着正在跑的开发服走一遍活更新
```

可选环境变量也可以写在仓库根的 `.env.local`（模板见 `.env.example`），不要提交真实钥匙。

## 数字员工、员工市场、活看板

- 左侧是在岗的数字员工，默认只有 **店长助理**。中间是和他的连续对话，没有会话列表。每位员工点开资料，可以看到记忆、例行、监控和打扰偏好；员工之间用「【交接】」把事情递过去。
- **员工市场**可以一键安装专职员工（例如差评管家）。演示里通过模拟的美团支付完成「购买」，不会真实扣款。
- **今日简报**是一张有类型约束的活看板：数字来自商户数据，经 SSE 约每 200ms 推一次。营业额对比的是平时**同时段**，不是昨日全天。老板可以口头改看板结构，例如加上外卖渠道占比。

演示门店和操作步骤写在 [DEMO.md](./DEMO.md)。欢迎页可选：老王面馆 · 望京、江南小馆 · 国贸、夜猫烧烤 · 三里屯。

## 主动介入：L1 / L2 / L3

1. **L1 规则巡检**不调模型。用规则扫差评、出餐超时、库存、营业额。定时巡检用 `sleepUntil`，注入场景用 signal 提前叫醒。
2. **L2 决策判官**先算打断预算：不在职责里就沉默，重复的压掉，同类的并进上一条，非高峰收进日报，高峰只放行 P0。有 Gemini 钥匙时，判官模型是 `gemini-decision-1`，只能把这个上限再调安静，不能把预算加响。出口是沉默 / 收进日报 / 打断 / 拉起审批。
3. **L3** 每个商户一个耐久的前台智能体：跟老板说话，闸住改价、下架、回评、发券。后台把一句结论写回日报，不把分析过程倒给前台。

审批卡在网页里点。通过或拒绝走 `harness.signal`。副作用工具的幂等键是 `merchantId:taskId:toolCallId`，模拟下游认这个键。工具只有业务工具，没有 shell，也没有读写文件。

```mermaid
flowchart LR
  subgraph channels [渠道]
    Web[网页]
    Daxiang[大象 模拟]
  end
  subgraph cell [一个商户一个 Durable Object]
    L1[L1 规则巡检]
    L2[L2 预算 + 判官]
    Front[前台管家]
    Worker[后台结论]
  end
  Mock[模拟订单 出餐 评价 库存 营业额]
  Web --> Front
  Daxiang --> Front
  Mock --> L1 --> L2 --> Front
  L2 --> Worker --> Front
```

## 技术栈

版本钉死在各包的 `package.json` 里。

| 库 | 版本 | 用在哪 |
| --- | --- | --- |
| pnpm | 10.33.4 | workspace |
| vite-plus | 1.8.0 | `vp test` / `vp dev` / `vp build`，根上的 `vite.config.ts` |
| celld | 安装时的 v0.6.3 | `celld dev packages/worker`，一个商户一个 SQLite Durable Object |
| `@earendil-works/pi-durable` | 1.7.0 | 每个商户一个 Harness，SQLite 存储、`sleepUntil`、signal、`beforeTool` 审批、`restartLimit: 4` |
| `effect` | 4.1.7 | 领域类型、`effect/http-api` 上的接口合同、Schema 校验请求 |
| `@effect/ui` `@effect/ui-kit` `@effect/ui-devtools` | pkg.pr.new `77391ee` | 网页。`tsconfig` 开了 `strict` 和 `exactOptionalPropertyTypes`。开发时右下角有 DevTools |

Effect UI 还不在 npm 上，三个包必须用同一个提交号。pnpm 会报 peer 对不上，可以忽略，实际用的是这一个快照。

默认 `BUTLER_LLM=auto`：有 `GEMINI_API_KEY` 时，主对话和洞察走 `gemini-4-hydrogen`，L2 判官走 `gemini-decision-1`；没有钥匙走内置模拟模型。也可以 `BUTLER_LLM=faux`、`openai` 或 `compatible`。模型名可用 `GEMINI_JUDGE_MODEL` / `GEMINI_AGENT_MODEL` 覆盖。钥匙只从环境或 `.dev.vars` 读，日志里不打印钥匙。

## 崩溃恢复

网页上的「模拟崩溃」会先把「已恢复」写进商户文档，再让 Durable Object `abort`。下一次请求把对象拉起来，`resume()` 接着跑。还没批的卡片还在。审批恢复有测试：`packages/agent/src/approval.test.ts` 会关掉 Harness，重开同一个 SQLite，再 signal。

本机回退是进程直接退出，`pnpm dev` 再把它拉起来。SQLite 还在 `.data/merchants/`。这套恢复依赖 pi-durable 和 celld 的耐久运行时，而不是前端本地缓存。

## 哪些是真的，哪些是模拟的

- **模拟**：餐饮订单、出餐、评价、库存、营业额；员工市场的美团支付（演示不扣款）；大象渠道只在消息前加「【大象】」前缀，不会发到真的大象。
- **真的（如果你提供了钥匙）**：Gemini 主模型与判官、审批卡与人机回路、celld / pi-durable 上的崩溃恢复、SSE 活看板更新。
- 没有钥匙时，四段场景和页面仍用内置模拟模型跑完，脚本会写明跳过真模型，不会假装打过 Gemini。

## 已知限制

这些库都还在变，版本请按锁文件，不要随手升。

- pi-durable 1.7 里，巡检任务自己 `createTask` 开子任务时，SQLite 会报 `tasks.status` 不能为空，整个 Harness 跟着停。所以后台结论由巡检在同一次提交里写进日报，再 `admit` 给前台。`Analyze` 任务定义还在注册表里，审批用的 signal / `beforeTool` 是测过的。
- 模拟模型按固定稿子说话，不是小模型在自由发挥。
- Effect UI、celld、pi-durable 的 API 还会改。快照提交号是 `77391ee`。
