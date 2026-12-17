# DSH_CostLive

[English](README.en.md) | 简体中文

> 给 DeepSeek Harness（DSH）会话做的**费用实时面板**：
> 每 20 秒重新扫描会话日志，按模型、按 token 桶（未缓存输入 / 输出 / 缓存写 / 缓存读）计价，
> 在浏览器里显示人民币花费、缓存命中、运行中会话与历史明细。
> 既可以本机单跑，也可以把统计与官网同步放进虚拟机/小主机、宿主机只推送会话与凭据。

[![Node](https://img.shields.io/badge/node-%E2%89%A522.15-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![tests](https://github.com/4478sc/DSH_CostLive/actions/workflows/test.yml/badge.svg)](https://github.com/4478sc/DSH_CostLive/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![dependencies](https://img.shields.io/badge/dependencies-0-success)](#项目结构)

![实时费用面板（演示数据）](assets/preview.png)

截图由仓库自带的合成数据生成（`tools/make-demo-home.mjs`），不含任何真实会话内容。

---

## 这是什么

DSH 会把每个会话的完整事件流写进 `~/.dsh/sessions/` 下的 zstd 日志，但界面只显示 token 总量，
不显示金额，也没有跨会话汇总。本项目补上这一块：

- **零依赖**：只用 Node.js 标准库（`node:zlib` 的 zstd、`node:http`），没有 `npm install` 步骤。
- **只读**：只读取会话日志与投影缓存，不写入 DSH 数据或配置；计费设置只写 CostLive 自己的本地文件。
- **本地**：默认只监听 `127.0.0.1`，页面无鉴权，也不会把数据发到任何外部服务。
- **可核对**：`--verify` 能与 DSH 自己的 `tokenUsage` 投影逐会话对账；计价按事件重算，
  同一步骤的流式样本会被最终样本替换，重试算独立计费样本。

它同时包含一个命令行工具（`dsh-cost`）和一个本地网页（`dsh-cost-live`），网页复用报告的同一套
采集 / 计价 / 渲染代码，所以页面数字与 CLI 完全一致。

---

## 功能

| 能力 | 说明 |
|---|---|
| 20 秒实时刷新 | 浏览器轮询 `/api/fragment`，只替换报表主体，滚动位置与展开行不丢 |
| 多数据源 | 同时扫描多个 DSH home（本机 + 另一台机器推送来的镜像），合并统计并标注来源 |
| 四档时间范围 | `All time` / `Last 30 days` / `Last 7 days` / `Today`，卡片、模型表、明细同步重算，选择持久化 |
| 按天费用视图 | 「按会话 / 按天」切换；按采样时间切日，跨天会话拆到两天，严格回答「今天花了多少」 |
| 运行中优先 | 运行中主会话 → 运行中子代理 → 已完成（费用降序）；运行中行高亮 + 脉冲标签；一个 step 超过 2 小时没有更新即视为中断（DSH 被强杀后会留下 openStep） |
| 主/子角色与父会话名 | 会话明细与按天明细都标出「主会话 / 子代理」；子代理显示其**直接父会话的标题**，父会话被时间范围/筛选/分页挡掉或不在当天也照样解析（按同一数据源的全量会话），父会话缺失或无标题时显示「父会话名称不可用」，绝不用 sessionID 冒充名字 |
| 前 5 行折叠 | 首屏只显示 5 条，其余折叠；「显示更多（还有 N 个）」**每点一次多显示 5 条**，展开后可随时点「收起」一键回到第一页（全部展开时按钮也变成「收起」），状态在刷新与筛选间保持 |
| 分模型汇总 | 每个 provider/model 的四桶 token、费用、**Token均价**、占比、会话数；未定价模型单独标注；两档价模型（DeepSeek）按峰值/谷值拆成两行 |
| 峰谷两档价 | `deepseek-v4.1-flash` 按**每条采样自己的时间戳**判定工作日峰时/谷时，跨时段会话分段计价；汇总、会话明细、按天明细里都显示为「（峰值）/（谷值）」两行 |
| 缓存与均价 | 缓存命中率、缓存读取量；「Token均价」按有价 token 折算（CNY/USD 分开、未定价模型不计） |
| 三种模式 | 本地 HTTP 服务（推荐）、`file:///` + 后台重建、一次性静态快照 |
| 只读 API | `/api/fragment`、`/api/report`、`/api/health`，方便脚本或其他面板复用 |
| 报告导出 | HTML / JSON / CSV；终端表格视图；单会话按轮次、按步骤明细 |

---

## 真实价格（逐笔订阅摊销）

在实时页打开「计费设置」，为 OpenCode 和 Codex 各填写订阅/续费记录：**每条记录是一笔单期实付**（USD）及其生效日，保存后可用设置上方的「当前计费方式 / 真实价格」按钮一键切换，切换不会保存尚未提交的编辑。每个提供方至少一条记录；没有订阅请填 0，空白不代表 0。可补录任意有效日（含月中），同价续费照常录入；已有记录不会被自动复制或续写。

- **一条记录 = 一个有效期**：按 `[生效日, 次月同日)` 计费——生效日（含）到**到期日前一天（含）**是最后计费日，到期日（不含）当天不计费；该有效期天数就是摊销分母。次月没有同号日就用月末作到期日，到期日同样不计费：`1/31` 起算到 `2/27`（含）、`2/28` 到期不含（闰年 `2/29` 到期不含）；`3/31` 起算到 `4/29`（含）、`4/30` 到期不含。
- **到期日当天续费**：同一提供方再录一笔同一天生效的记录，旧期本来就在到期日前一天结束，该日只算新期；新期从该日算到再下月同日（不含）。
- **到期日之后才续费**：旧期到到期日前一天为止，到期日与新记录生效日之间的空档日不计费。
- **不续费**：到期日当天起就不产生费用，**不会隐式续期**。
- **到期日之前续费**：为避免同一提供方重复计费，旧期截到新期生效日前一天，旧费仍全额摊到它实际覆盖的那些天（日均因此变高），新期从自身生效日算起；只用同一提供方的记录截断，不会用另一提供方的记录。
- 日额 = 该笔实付 ÷ 该期实际覆盖的完整天数，**不随筛选区间或「今天」缩短分母**；今天计完整一天，未来日期不计。微美元按累计日份额四舍五入求差，整期合计精确等于实付金额，UI 的显示舍入不决定总额。
- 统一按 **Asia/Shanghai** 采样日期统计 Today / 7 天 / 30 天 / All time；不沿用会话创建日期。即使某天无 token，也收取订阅日额并显示闲置费用。
- 宿主机与 VM 数据先按提供方合并，每份订阅只计一次。OpenCode/Codex 的原官网/价表费用被替换，而非叠加；使用原生日志 token，不依赖官网归档及时到达。
- 真实模式按天费用首屏显示最近 7 天，每点一次「显示更多」增加 7 天，展开后可一键「收起」；实时刷新保留展开页数，折叠不影响费用总计。
- 真实模式只显示提供方总费用、按天费用和每百万 token 均价，**不向模型或会话分摊**。整体 USD 均价含闲置订阅费，分母是对应已配置 USD 范围的四桶 token；无 token 显示「—」。CNY/USD 不折算。
- 生效日期以前的用量会标为费用不完整，不按当前价格回填；空档日不属于任何有效期，既不计费也不报「不完整」；无有效采样日期的 token 单独提示且不进入按日费用/均价。
- 配置保存在后端 git 忽略的 config/billing.local.json 中。VM部署使用同一个后端：宿主机 localhost:4173 经SSH转发到VM，虚拟机入口与它共用设置；宿主机用量由既有SSH推送循环自动上传，无需手工搬运配置。部署时不得覆盖该文件。
- 语义已从「月费一直生效」变为「逐笔订阅/续费」：旧配置的日期与金额按原样读取，不会自动复制成续费链，也不会改写真实配置。要暂停订阅，到期后不再添加记录即可；需要占位时可录入 0 美元记录（该期费用为 0）。
- 模式保存在服务端，网页、CLI、JSON/CSV 使用同一计算函数。原参考金额位于 JSON 的 referenceUsage 中，不计入真实总费用；真实模式顶层 sessions 为空，明确不提供会话费用。
- 打开设置编辑器时后台片段不会覆盖未保存的表单；关闭后恢复。静态 HTML 仅查看，不能保存配置，需要在实时服务修改或重新生成。

CLI 两个入口都支持 --billing <file> 和 --billing-mode usage|real；真实模式的 --since/--until 是上海自然日（YYYY-MM-DD，ISO 时间必须带时区），不支持 model/workspace/top/priced-only 等局部范围过滤，避免将全额订阅除以部分用量。网页不提供订阅设置导入/导出或当前视图导出按钮；CLI 与 GET /api/report、/api/report.csv 仍支持报表输出。

设置写入仅接受**回环连接**上的同源 JSON PUT /api/billing，并要求 X-CostLive-Settings: 1；局域网只读，不把 CSRF 检查误当作认证。远程管理请使用 SSH 本地端口转发后访问 localhost；不要把未鉴权的报告服务暴露到公网。该接口只改 CostLive 本地设置，不写 DSH 日志/凭据。

示例配置见 [billing.example.json](config/billing.example.json)：opencode 的 `2026-11-01` 与 `2026-12-01` 两笔同价 20 美元演示「到期日当天续费」（分别覆盖 11/01–11/30、12/01–12/31，12/01 到期日只算新期），codex 只有 `2026-11-15` 一笔 100 美元演示「不续费」（覆盖 11/15–12/14 含，12/15 到期不含，之后不再计费）。VM前端模式：复制 config/vm-dashboard.example.json 为被忽略的 config/vm-dashboard.local.json，填写SSH目标、密钥路径与既有宿主机push-loop脚本路径。双击 dsh-cost-live.cmd 会启动可重连的SSH转发及上传循环，不启动第二个计费后端；已有 ensure-host-sync 看门狗也复用此模式。若4173端口被其他服务占用会报冲突，不会擅自终止进程。示例金额不代表你的真实订阅费。

---

## 快速开始

要求 **Node.js ≥ 22.15**（需要 `node:zlib` 的 zstd 支持）。无需安装依赖。

```powershell
git clone https://github.com/4478sc/DSH_CostLive.git
cd DSH_CostLive

# 1) 想先看效果：生成 11 个虚构会话（写进 demo-home/，可随时删除）
node tools/make-demo-home.mjs
node bin/dsh-cost-live.mjs --home demo-home

# 2) 看自己的真实数据：默认读 $DSH_HOME，其次 ~/.dsh
node bin/dsh-cost-live.mjs
```

浏览器打开控制台打印的地址（默认 <http://127.0.0.1:4173/>），`Ctrl+C` 停止。

Windows 上也可以直接双击：

| 文件 | 作用 |
|---|---|
| `dsh-cost-live.cmd` | 本地 HTTP 服务（推荐，页面原地刷新）；读取 `config\sources.json`，默认合并主机 + VM，并通过 `tools\ensure-host-sync.ps1` 拉起 / 复用两个同步循环 |
| `dsh-cost-vm-sync.cmd` | 每 20 秒把 VM 的 `~/.dsh` 增量同步到 `.dsh-vm/`，保持窗口打开；目标 VM 依次取参数、`config\vm-sync.local.cmd`（已 git 忽略，参考同名 `.example`）、环境变量 `DSH_COST_VM_HOST` / `DSH_COST_VM_USER` / `DSH_COST_VM_KEY` |
| `dsh-cost-live-watch.cmd` | 后台每 20 秒重建独立 HTML，供 `file:///` 打开 |

> macOS / Linux：命令相同，`.cmd` 换成 `node bin/dsh-cost-live.mjs` 即可。

## 安装包与四种部署方式

不想从源码启动时，CI 会构建四个安装包：Windows 单机、Linux 单机，以及两个跨平台包（Windows 宿主机 + Linux 虚拟机，分别以 Windows 或 Linux 虚拟机作为唯一后端）。每包都带启动器、示例和安装说明；Node.js 22.15+ 仍需自行安装，安装包不会改动防火墙、系统服务或计划任务。四种拓扑的数据归属、跨机 SSH 隧道、手动快照汇集与排障见 [docs/INSTALL.zh.md](docs/INSTALL.zh.md)（English: [docs/INSTALL.md](docs/INSTALL.md)）。

---

## 三种运行模式

| 模式 | 命令 | 行为 | 适合 |
|---|---|---|---|
| **本地 HTTP 服务（推荐）** | `node bin/dsh-cost-live.mjs` | 页面每 20 秒拉 `/api/fragment` 原地更新，不丢滚动/展开状态 | 长期开着看 |
| **file:/// + 后台重建** | `node bin/dsh-cost-live.mjs --watch` | 每 20 秒原子重写 `out/dsh-cost-live.html`，页面自动重载 | 只能/只想用 `file:///` |
| **一次性快照** | `node bin/dsh-cost-live.mjs --once --out out/snapshot.html` | 生成一份静态页面后退出 | 归档、发给别人 |

常用参数：

```powershell
node bin/dsh-cost-live.mjs --port 8080 --interval 10      # 换端口、10 秒刷新
node bin/dsh-cost-live.mjs --model deepseek --no-open     # 只看 DeepSeek 会话
node bin/dsh-cost-live.mjs --top 10 --all                 # 费用最高的 10 个（含无用量会话）
node bin/dsh-cost-live.mjs --host 0.0.0.0                 # 局域网访问（无鉴权，谨慎）
```

端口被占用会自动 +1；`--interval` 最小 5 秒。完整选项见 [`LIVE.md`](LIVE.md#命令行选项)。

---

## 分体部署：统计在虚拟机，宿主机只推送

面板不必和 DSH 跑在同一台机器上。把「统计 + 官网同步」放进一台常开的虚拟机（或小主机），
宿主机只负责推送，两台机器各用自己的地址看同一个页面：

```text
宿主机                                        虚拟机 / 小主机
~/.dsh/sessions + storages/session_projcache ──20 s 增量 SSH 推送──▶ ~/.dsh-host   ┐
~/.dsh/.credentials.yaml ──只取 OPENCODE_GO_API_KEY──▶ ~/.dsh-push/credentials.yaml  │
官方用量归档（仅在首次迁移时 seed 一次）─────────────────▶ ~/.opencode-usage        ├─▶ 扫描 / 计价 / 渲染
虚拟机自己的 ~/.dsh ─────────────────────────────────────────────────────────────────┘   HTTP 0.0.0.0:4173
opencode.ai 控制台 ──虚拟机每 60 s 拉取──▶ ~/.opencode-usage/requests.jsonl（官方 USD 覆盖）
```

- 虚拟机侧跑两件事：`node bin/dsh-cost-live.mjs --sources config/sources.json --host 0.0.0.0 --port 4173`
  与 `node tools/opencode-sync.mjs --config config/official.json --loop`。`sources.json` 指向两个 home：
  `{"label": "host", "home": "~/.dsh-host"}` 和 `{"label": "vm", "home": "~/.dsh"}`。
- 宿主机侧只做推送：会话日志（Windows `tar` + `scp`，20 秒增量，只发 mtime 变化的文件）、
  只含 `OPENCODE_GO_API_KEY` 的最小凭据文件（0600）、首次迁移时的归档 seed。宿主机不读日志、不计价、不同步官网。
- 访问地址：虚拟机内 `http://127.0.0.1:4173/`，宿主机 `http://<vm-ip>:4173/`（仅在私有网段可达）。
- 自启与自愈：虚拟机用 cron（`@reboot` + 每 2 分钟看护）——`/api/health` 不通就重启服务，
  归档 `lastSyncAt` 超过 15 分钟就强制重启同步循环；宿主机把推送循环注册成登录任务（或手动双击启动器）。
- 宿主机侧全程无窗口：计划任务动作写成 `wscript.exe //nologo //B "<repo>\tools\launch-hidden.vbs" "<repo>\tools\ensure-host-sync.ps1"`，
  脚本内部再起控制台子进程一律走 `tools\hidden-launch.ps1` 的 CREATE_NO_WINDOW 启动器。根因、回滚与回归测试见
  [docs/host-sync-windowless.md](docs/host-sync-windowless.md)。
- 同步循环的 `fetch` 带 30 秒超时，锁文件用 `/proc/<pid>/cmdline` 确认持有者真的是同步进程，
  避免「进程还在但不干活」和「重启后 pid 复用把循环挡住」两种假死。
- 宿主机侧的每次上传都有上界：推送循环用 `-TimeoutSeconds` 等它，超时按失败退避，并把整棵子进程树
  （`ssh.exe` / `scp.exe`）一起收掉，而不是只结束直接子进程——挂住的那条连接正是靠互斥量把看护骗过去的。
- 心跳看护：上传循环每一轮写一行心跳（带自己的 pid 与启动时间），`tools/vm-dashboard.ps1` 在等 SSH 转发的
  空隙里按心跳判活——心跳新鲜就不动；超过「上传上界 + 间隔 + 余量」且互斥量仍被持有，才先核对 pid、启动时间与
  命令行，确认还是同一个上传进程，再结束整棵树并重启。刚启动或刚重启过的窗口内不动作，避免连锁重启。
  阈值由 `Get-HeartbeatPolicy` 推导，永远高于上传上界。时间线、接法与回滚见
  [docs/host-sync-watchdog.md](docs/host-sync-watchdog.md)。

> 旧的主机侧拉取模式（`tools/sync-vm-dsh.ps1` + `.dsh-vm/`）仍然保留，适合只想在一台机器上看两边数据的情况。

---

## 旧模式：把虚拟机的日志拉到宿主机（可选）

主机和 Ubuntu VM 各跑一个 DSH 时，面板可以同时读两边，不需要把日志传到外部服务：

1. **启动面板**（启动器会顺带拉起 VM 同步循环，已有循环则复用，不会开第二个窗口）：

   ```powershell
   dsh-cost-live.cmd
   # 或：node bin\dsh-cost-live.mjs --sources config\sources.json
   ```

   会多出一个同步窗口，每 20 秒增量拉取 VM 的 `~/.dsh`；同步窗口独立于面板窗口，关掉面板不影响它，需要时也可以单独重开：

   ```powershell
   dsh-cost-vm-sync.cmd
   # 单次：powershell -ExecutionPolicy Bypass -File tools\sync-vm-dsh.ps1
   ```

`config/sources.json` 定义数据源，`home` 支持 `~` 与相对路径（相对该 JSON 文件）：

![主机 + VM 合并](assets/preview-multi.png)

```json
{
  "sources": [
    { "label": "主机", "home": "~/.dsh" },
    { "label": "VM", "home": "../../.dsh-vm" }
  ]
}
```

- 同步只复制 VM 的 `sessions/` 与 `storages/session_projcache/`，增量传输；镜像默认写到 `.dsh-vm/`，已在 `.gitignore` 中。
- VM 关机时同步脚本跳过并每 60 秒重试；面板仍显示主机数据，并在顶部提示「数据源不可用」。
- 会话行会带「主机 / VM」标签；卡片、模型汇总、会话数、按天视图都是两边合并后的结果。
- CLI 同样支持：`node bin\dsh-cost.mjs --sources config\sources.json`，或用 `--source 主机=~/.dsh --source VM=F:\...\.dsh-vm` 临时指定。
- VM 地址、用户、私钥与远端 DSH 目录都是 `tools/sync-vm-dsh.ps1` 的参数（`-VmHost` 必填，其余有默认值）。

---

## 官方用量：OpenCode 控制台日志（opencode-go）

用 `opencode-go` 跑 DSH 时，本地日志只能推算 token，真实账单在 OpenCode 控制台
（`opencode.ai/console`）。面板默认优先采用控制台的官方数据，本地只做归档备份：

- **官方接口**：`GET https://opencode.ai/console/api/request-logs?category=inference`，每行带
  `sessionID`（即上游 `x-opencode-session`）、`inputTokens / outputTokens / cacheReadTokens / cacheWriteTokens`
  和 `cost`（USD），因此能按会话精确对上 DSH 会话。
- **上游只留 30 天**：响应里的 `retentionDays` 就是保留期。`tools/opencode-sync.mjs` 每 60 秒增量拉一次，
  追加到 `.opencode-usage/requests.jsonl`（append-only，按请求 `id` 去重），过期后本地仍有全量备份。
- **严格官方计费**：`opencode` / `opencode-go` 会话**只用 OpenCode 控制台账单**，
  `config/pricing.json` 的 CNY 价表对它们完全不参与（判断在 `src/pricing.mjs` 的 `OFFICIAL_PROVIDERS`）。
  有官方记录时整单替换为 USD（`priceKey = opencode-official`，费用 = 官方 `cost`，不折算）；
  归档里还没有该会话的请求时显示「待官网」，费用记 0，**不会**退回去用 CNY 单价估算；
  同步补齐后自动变成 `$` 金额。混用其它供应商的会话保持本地 CNY 口径，不会被半截覆盖。
- **opencode 与 opencode-go 视为同一服务**：DSH 写的是请求实际走的路由，但两者模型与账单相同，
  所以模型汇总、会话明细、按天明细统一归到 `opencode` 一行（`src/pricing.mjs` 的 `canonicalProvider`）。
- **页面提示**：顶部「官方用量：N 个会话…」统计已覆盖的会话；另一行「待官网：N 个会话…」列出暂无归档记录的
  opencode 会话。CLI 的 COST 列与模型明细同样显示 `待官网`。
- **两套货币，互不折算**：官方费用保留 USD（`costMicroUsd`），本地价表仍是 CNY；会话、模型、每日、总计都同时带两列，显示成 `￥N1+$N2`，合计也只相加同币种。仅排序时用一个固定常数把两者放在同一队列（`SORT_USD_TO_CNY`，不参与任何求和）。
- **官网口径对照**：同步时顺带记录控制台的 `/usage/cost-by-day`（按 UTC 日），页面会显示「官网口径（UTC 日）：今天 / 7 天 / 30 天」。面板自身按**本机时区**切日，与官网窗口相差 8 小时，7 天这种短窗口差额最明显——对照这两行数字就能解释差异。
- **官方缓存节省按 USD 计**：`config/official.json` 的 `usdRates`（每 1M token 的 USD 单价，用官方账单拟合）只用来算“缓存省了多少”：`cacheReadTokens × (input − cacheRead)`。缺该模型就记 0，不会拿 CNY 价表去套官方会话。
- **凭据被拒时说明原因**：同步把 401 / 403 / 429 / 5xx 分开处理，并把最近一次失败写进归档目录的 `state.json`（`lastError`）；
  归档过期时页面直接显示「凭据缺少读取权限（检查 scope 与工作区）」，而不是笼统的「同步循环可能已停止」；循环对 401/403
  退避到 5 分钟，不每分钟重试。403 表示这个 key 的权限或作用域不够读取用量（也与它绑定的工作区有关）：
  **权限足够的 key 可以正常读取**，先用 `--check-auth` 复核再决定是否更换，不要假定所有 key 都无法读取。
  服务端看护脚本也可以读同一个 `lastError`：401/403 的 30 分钟内跳过重启被拒的同步循环（`vm/ensure.sh` 就是这样做的），
  避免每 2 分钟重启一次。
- **配置** `config/official.json`：`store`（归档目录）、`providers`、
  `credentials`（默认读 `~/.dsh/.credentials.yaml` 的 `OPENCODE_GO_API_KEY`，同名环境变量优先）。

```powershell
node tools\opencode-sync.mjs --stats     # 归档概况：条数、会话数、时间范围、USD 合计
node tools\opencode-sync.mjs             # 增量同步一次
node tools\opencode-sync.mjs --loop      # 每 60 秒同步；dsh-cost-live.cmd 会自动拉起
node tools\opencode-sync.mjs --check-auth # 只问控制台一句：这个 key 能不能读用量（不写归档）
node bin\dsh-cost.mjs --no-official      # 临时不看官方归档（opencode 会话仍待官网，不回退 CNY）
```

`dsh-cost-live.cmd` 会调用 `tools\ensure-host-sync.ps1` 同时拉起两个后台循环：VM 镜像同步与 OpenCode 日志同步；
已在运行的不重复启动（锁文件 `out\vm-sync.pid` / `out\opencode-sync.pid`）。

`tools\ensure-host-sync.ps1` 是幂等的，可以单独运行，也可以挂到计划任务里自愈（循环挂掉后最多等一个周期就回来；
归档超过 10 分钟没更新时会在 `out\ensure-sync.log` 写一条 WARN）：

```bat
schtasks /Create /TN DSH_CostLive_SyncKeepAlive /SC MINUTE /MO 5 /F ^
  /TR "wscript.exe //nologo //B ""<repo>\tools\launch-hidden.vbs"" ""<repo>\tools\ensure-host-sync.ps1"""
```

计划任务**不要**直接运行 `powershell.exe -WindowStyle Hidden`：那仍会创建控制台，在 Windows Terminal 作为默认终端时
就是用户看到的弹窗。任务动作统一经 `launch-hidden.vbs`（wscript 宿主）进入，脚本内部再起子进程一律走仓库自带的
`tools\hidden-launch.ps1` 启动器，部署目录里不需要额外放这些文件。部署、回滚与回归测试见
[docs/host-sync-windowless.md](docs/host-sync-windowless.md)。

---

## 页面怎么用

- **时间范围**：顶部四档按钮。切档时重算四张卡片与模型汇总，并对**筛选后的**明细重新分页；
  缺少 `createdAt` 的历史会话永不隐藏（宁可多显示，不能藏真实花费）。
- **按会话 / 按天**：顶部视图切换。按会话按 `createdAt` 筛选整单费用；按天按**采样时间**切日，
  同一会话跨天会拆成两天，卡片与模型表改为采样口径——想回答「今天实际花了多少」时用它。
  按天视图的 Today / 7 天 / 30 天按自然日计算（含今天），边界跟随本机时区。
- **英文界面**：页面右上角「English」切换，或给地址加 `?lang=en`；服务端也会读取浏览器的 `Accept-Language`。界面文字全部来自 `src/i18n.mjs`，中英两份字典必须一致（`npm run check:i18n`）。
- **按天折叠**：按天费用默认只显示最近 7 天，更早的日期折叠在「显示更多（还有 N 天）」按钮后面，**每点一次多显示 7 天**，展开后可随时点「收起」一键回到最近 7 天；状态在刷新与切换视图之间保持。
- **会话明细**：默认 5 条。点击任意行展开该会话的模型明细、按轮次小计与每个计费采样。
- **右下角浮窗**：连接状态、数据生成时间、下次刷新倒计时、总费用 / 会话数 / 总 Token；
  按钮「刷新 / 暂停」，快捷键 **R** 刷新、**P** 暂停。标签页在后台时倒计时暂停。
- **状态含义**：绿色「实时」、灰色「已暂停」、红色「连接中断」、琥珀色「快照未更新」。
- 浏览器宽度 ≤ 820px 时隐藏时间范围条；≤ 640px 时浮窗改为通栏。

---

## 数据与计价

### 数据来源

```text
~/.dsh/sessions/<编码后的工作区>/<session-id>/session.v4.jsonl.zstd
        │  多 frame zstd（每次追加一帧）→ 逐帧解压 → JSONL 事件流
        ▼
session 头 / session/title / request.header / assistant.message / llm.retry-started ...
        │  fold：同一步骤后到的样本替换流式样本，重试独立计费
        ▼
四桶用量 + 逐样本 provider/model/time → 按模型价表计价（micro-CNY 取整）
```

- DSH 数据目录优先级：`--sources` / `--source` → `--home` → `$DSH_HOME` → `~/.dsh`；多数据源时每个会话带来源标签。
- 子代理是独立会话（独立日志、独立计价），面板会打「子代理」标签并排在主会话之后，主会话标「主会话」。
- 子代理还会显示**直接父会话的标题**（不是根会话、也不是 sessionID）。父会话可能落在当前时间范围、`--model`/`--workspace`/`--top` 或分页之外，名称仍从**同一数据源**的完整会话集合解析，不会串到别的 home；父会话不存在或其标题为空时显示「父会话名称不可用」。
- 投影缓存 `~/.dsh/storages/session_projcache/sessions/<id>.json` 只用于运行状态、标题与
  `--verify` 对账；金额始终由日志重算。

### 按天费用视图

HTML 报告与实时页都提供「按会话 / 按天」切换（存于 `localStorage["dsh-cost-view"]`）：

![按天费用视图（演示数据，Today）](assets/preview-daily.png)

- **按会话**（默认）：按会话 `createdAt` 落入时间范围，每行显示整单费用；运行中优先排序。
- **按天**：把每个计费采样按**自己的 `event.time`** 落到本地日历日，同一会话跨午夜会出现在两天，
  每天只带当天那部分 token/费用；卡片的「总费用 / 总 Token / 缓存读取 / Token均价」与模型汇总
  都改为该范围内的采样合计，所以 `Today` 是真正的「今天花了多少」。
- 时间范围在按天视图下按自然日计算：Today = 今天，7 天 = 含今天共 7 个自然日，30 天同理；
  边界使用本机时区。没有时间戳的采样只出现在 All time 的「未知日期」行，不会被静默丢掉。
- 所有日桶之和严格等于会话总计：拆分不改变总额，也不会重复计费。
- 展开某天后，每个会话行同样标「主会话 / 子代理」；子代理显示直接父会话名，父会话即使落在别的日期（或已被时间范围过滤）也能解析。

### 价格表

主面板不再内联价目表：价格区改为**每个提供方一个链接**，点开在新标签打开同站独立价格页
（`target="_blank" rel="noopener noreferrer"`；链接只带提供方 id，不含会话 id、标题或工作区）。
实时页每 20 秒整块替换正文片段，链接随片段重建，不会失效；`--once` / `--watch` 与 `dsh-cost report --format html`
会在报告旁写出 `pricing-<id>.html` 配套页，链接自动改成相对路径：

| 提供方 | 价格页 | 计价口径 |
|---|---|---|
| `aicodemirror1` | `/pricing/aicodemirror1` | 四组 USD 报价 × 固定倍率 → 人民币 |
| `codex`（含 `openai` / `host-codex`） | `/pricing/codex` | OpenAI USD 列表价，见下一节 |
| `opencode`（含 `opencode-go`） | `/pricing/opencode` | 控制台账单 USD，无固定价目 |
| `deepseek-account`（旧 `deepseek` 链接 302 过来） | `/pricing/deepseek-account` | 官方人民币价目，峰/谷两档，页内直接取自当前生效价表 |

**AICodeMirror（`aicodemirror1`）** 的价目在 [`config/aicodemirror-pricing.json`](config/aicodemirror-pricing.json)，
报价为 **USD / 1,000,000 tokens**，记账人民币：`CNY = USD × 组倍率`，逐 bucket 折算并四舍五入到 6 位小数。

| 组 | 倍率 | 已公布档位 |
|---|---:|---|
| ClaudeCode | 1.15 | 标准 ≤272K（`claude-haiku-5-5` 为 ≤100K）；`claude-haiku-5-5` 长档 >100K |
| Codex | 0.50 | 标准 ≤272K / 长档 >272K |
| Gemini | 0.94 | 单一档位（未公布缓存创建列） |
| Grok | 0.43 | 标准 ≤200K / 长档 >200K |

- 共 **30 个模型 / 43 个档位**（其中 13 个长档）：13 Claude + 8 Codex + 5 Gemini + 4 Grok。
- 档位按**单请求上下文**（未缓存输入 + 缓存写 + 缓存读）选择，不是会话 token 总量；阈值严格大于才进长档。
  只有单一档位且请求超出其上限时，仍按该档计价，但行会标记为「估算」，不会把未知写成免费。
- `claude-haiku-5-5` 按**用户确认的口径**以 100K 分档：**≤100K 标准、>100K 长档**。公开接口
  `https://www.aicodemirror.ai/api/model-pricing` 仍写 standard「≤272K」、long「>100K」，用户已确认 272K 是错的，
  卡片按用户校正执行（接口文案视为过时）；因此该模型不再重叠，也不会再出现「档位重叠」提示。
- 通用保护仍在：任何真正重叠的档位都不会被猜价，仍按未定价/待确认处理（费用 0 + 告警）并在价格页并列两档。
- Gemini / Grok 没有缓存创建列：页面显示 `—`，计费用该组输入价兜底，并在真正用到该桶时把行标为「估算」。
- 只有 `aicodemirror1` 走这张卡；同一模型 id 在别的提供方仍按各自价表计价，不会被连带改价。
- DeepSeek 的本地计价与官方同步都没变；主面板仍不打印单价，它的**当前**人民币单价只在 `/pricing/deepseek-account` 展示。

下面的回退表仍然生效（DeepSeek、未列型号，以及没有专属价卡的提供方）；主面板不内联这些数字，只有 DeepSeek 的两档价会在它自己的价格页按当前生效配置展开。
默认价表在 [`config/pricing.json`](config/pricing.json)，单位 **CNY / 1,000,000 tokens**。
该表只给**非** opencode 且没有专属价卡的提供方估算 CNY；
`opencode` / `opencode-go` 一律按控制台账单计 USD，见上一节：

| 模型 | 输入（未缓存） | 输出 | 缓存写 | 缓存读 |
|---|---:|---:|---:|---:|
| `claude-sonnet-5-5` | 2.3 | 11.5 | 2.875 | 0.23 |
| `deepseek-v4.1-flash`（谷值） | 1 | 4 | 1 | 0.02 |
| `deepseek-v4.1-flash`（峰值） | 2 | 8 | 2 | 0.04 |

DeepSeek 两档价取自官方人民币价目（<https://api-docs.deepseek.com/zh-cn/quick_start/pricing/>，2026-11-27 读取）：
谷值 缓存命中 0.02 / 缓存未命中 1 / 输出 4，峰值恰为其两倍。此前这张人民币表误填了同一价目
英文页的美元数值（0.003 / 0.15 / 0.6），只按实际价的 3/20 计费，低估约 6.7 倍。官方口径里工作日
峰时不含中国法定节假日，本地表只认 `peakHours.holidays` 里列出的日期（默认空数组），
所以默认只按工作日时段与周末判档。

`/pricing/deepseek-account` 用同一份配置渲染这两档：每百万 token 谷值 缓存未命中 1 / 缓存命中 0.02 / 输出 4，
峰值 2 / 0.04 / 8，缓存写入按未命中输入价计并明确标注；页面同时给出官网来源，并说明本地 `peakHours`
的实际覆盖范围（默认 `holidays` 为空，不会自动识别节假日）。主面板仍只给提供方链接。

```text
cost = (未缓存输入 × input + 输出 × output + 缓存写 × cacheWrite + 缓存读 × cacheRead) / 1e6
```

- 两档价按**每条采样自己的时间戳**选档，跨峰谷的会话两段分别计价；没有时间戳按谷值（不会虚高）。
- 默认峰时：`Asia/Shanghai` 周一至周五 `[09:00,12:00)`、`[14:00,18:00)`（左闭右开），
  周末与 `peakHours.holidays` 中的日期按谷值。
- `cacheWrite` 价对 DeepSeek 等于 `input`（若上报缓存写，按未命中输入计）；但 `deepseek-v4.1-flash`
  等模型**没有缓存写**，`cacheWriteTokens` 恒为 0，该项价格乘 0，**不会与 `input` 重复计入总价**。
- 未定价模型仍统计 token，费用记 0，并在页面顶部与 JSON 的 `unpricedModels` 中列出。
- 费用是**按配置单价的估算**，不含批处理折扣、阶梯价、退款，不是账单凭证。

自定义价表：编辑 `config/pricing.json`，或 `--pricing my-pricing.json`。模型匹配依次为
精确 id → 去 provider 前缀 → 去日期后缀 → 别名 → `*` 最长前缀通配。加模型只需在 `models`
里加条目，无需改代码。

### 美元价表（codex 等按美元计费的提供方）

有些提供方按 OpenAI 官方 API 价目计费（美元），例如 `codex`。它们在
[`config/usd-pricing.json`](config/usd-pricing.json) 里配置，单位 **USD / 1,000,000 tokens**：

| 模型 | 输入（未缓存） | 输出 | 缓存写 | 缓存读 |
|---|---:|---:|---:|---:|
| `gpt-6.1-sol` | 2 | 10 | 2.5 | 0.1 |
| `gpt-6.2-sol` | 2 | 10 | 2.5 | 0.1 |
| `gpt-6.2-astra` | 8 | 40 | 10 | 0.4 |
| `gpt-6.3-astra` | 8 | 40 | 10 | 0.4 |
| `gpt-6-luna` | 0.1 | 0.5 | 0.125 | 0.01 |

- `providers` 列出哪些提供方走这张表；命中的行只记美元（`costMicroCny` 保持 0），
  `priceKey` 为 `usd-<模型>`，与 CNY 行一样参与「Token均价」的美元侧。
- 同一服务的多条路由合并成一行：`codex` / `openai` / `host-codex` → `codex`，
  `opencode` / `opencode-go` → `opencode`（`src/pricing.mjs` 的 `canonicalProvider`）。
- 官方价目里的长上下文加价（>272k prompt tokens 的 2× 输入 / 1.5× 输出）未建模；
  `gpt-6.2` 两行只取 ≤272K 的标准档，其 >272K 档（`gpt-6.2-sol` 4 / 15 / 5 / 0.2、
  `gpt-6.2-astra` 16 / 60 / 20 / 0.8）不并入单一行，超长请求会按标准档少算。
- 出处：OpenRouter 模型目录（2026-11-11）；`gpt-6.2` 两行于 2026-11-19 用 OpenRouter 的 OpenAI
  标准端点与 AICodeMirror 公开 `model-pricing` API 双向核对，逐个字段一致。
- `gpt-6.3-astra` 的四项费率由仓库所有者指定与 `gpt-6.2-astra` 同价（8 / 40 / 10 / 0.4），
  只取标准档、不设长档；这一行属于用户指定同价，没有独立核对官方价目，不要当作公开列表价引用。
- 自定义：`--usd my-usd-pricing.json`；文件不存在时视为「没有美元价表」，不会报错。

---
## API

服务模式提供三个只读接口：

| 路径 | 内容 |
|---|---|
| `GET /api/fragment` | 最新报表 HTML 片段 + `generatedAt` / `summary` / `intervalMs` / `stale` |
| `GET /api/report` | 与 `dsh-cost report --format json` 相同的完整 JSON |
| `GET /api/health` | 存活状态、扫描次数、耗时、最近错误、当前汇总 |

```powershell
Invoke-RestMethod http://127.0.0.1:4173/api/health | Format-List
(Invoke-RestMethod http://127.0.0.1:4173/api/report).summary
```

---

## 命令行（同一套内核）

```powershell
node bin/dsh-cost.mjs                              # 会话总览
node bin/dsh-cost.mjs models                       # 打印价表（含峰时与别名）
node bin/dsh-cost.mjs session <id|前缀> --steps    # 单会话明细
node bin/dsh-cost.mjs --model deepseek             # 按模型过滤
node bin/dsh-cost.mjs --since 2026-10-01 --priced-only
node bin/dsh-cost.mjs report --format html --out out/report.html
node bin/dsh-cost.mjs report --format csv  --out out/report.csv
node bin/dsh-cost.mjs --json                       # 机器可读
node bin/dsh-cost.mjs --verify                     # 与 DSH tokenUsage 投影对账
```

| 选项 | 说明 |
|---|---|
| `--home <dir>` / `--pricing <file>` | 单一数据目录 / 自定义价表 |
| `--source <label=dir>` / `--sources <file>` | 追加数据源（可重复）/ 从 JSON 读取多个数据源 |
| `--workspace <text>` / `--model <text>` | 按工作区目录名 / 模型子串过滤 |
| `--since` / `--until` | 会话创建时间范围（`YYYY-MM-DD` 或 ISO） |
| `--top <n>` / `--priced-only` / `--all` | 费用 Top N / 仅计费会话 / 含无用量会话 |
| `--format table\|json\|csv\|html` / `--out` | 输出格式与文件 |
| `--verify` / `--verbose` | 投影校验 / stderr 警告 |

退出码：`0` 成功，`1` 无数据或运行失败，`2` 参数错误。

---

## 项目结构

```text
DSH_CostLive/
├─ bin/
│  ├─ dsh-cost.mjs            # CLI 入口
│  └─ dsh-cost-live.mjs       # 实时面板入口（server / --watch / --once）
├─ config/pricing.json        # 回退价表（谷/峰/别名）
├─ config/aicodemirror-pricing.json # aicodemirror1 四组 USD 报价 + 倍率 + 档位
├─ config/sources.json        # 数据源：主机 ~/.dsh + VM 镜像 .dsh-vm
├─ src/
│  ├─ pricing.mjs             # 价表归一、模型匹配、峰谷判定、micro-CNY 计价
│  ├─ provider-pricing.mjs    # 提供方价卡：归一、档位选择、CNY=USD×倍率
│  ├─ pricing-pages.mjs       # 提供方价格页（同站 /pricing/<id> 与静态配套页）
│  ├─ engine.mjs              # 事件流 fold → 计费采样与四桶聚合
│  ├─ sessions.mjs            # 会话发现、日志读取、投影缓存
│  ├─ sources.mjs             # 主机/VM 多数据源解析与标签
│  ├─ zstd.mjs                # 多 frame zstd 解压（Node 只解第一帧）
│  ├─ activity.mjs            # 运行中/子代理判定与排序
│  ├─ lineage.mjs             # 父会话名解析（session- 前缀归一、按数据源隔离）
│  ├─ time-range.mjs          # 四档筛选 + 按天视图运行时（Node 与页面共用）
│  ├─ report-data.mjs         # 会话记录、按天聚合、数据集、CSV
│  ├─ report-text.mjs         # 终端表格 / 明细 / 价格表
│  ├─ report-html.mjs         # 自包含 HTML 报告（CSS/JS 内联）
│  ├─ live.mjs                # 实时页文档 / 片段 / 原子写入
│  ├─ live-server.mjs         # 本地 HTTP 服务：页面、API 与 /pricing/<id>
│  └─ live-client.js          # 浏览器端：轮询、折叠、范围、滚动恢复
├─ test/                      # node:test 17 个文件 175 项 + Windows 回归测试
├─ tools/make-demo-home.mjs   # 合成演示数据生成器
├─ tools/sync-vm-dsh.ps1      # 从 VMware VM 增量同步 ~/.dsh 到 .dsh-vm
├─ tools/vm-sync-snapshot.sh  # VM 端增量打包脚本
├─ tools/hidden-launch.ps1    # 无窗口启动器（CREATE_NO_WINDOW）、mutex 探测、退避计算
├─ tools/launch-hidden.vbs    # 计划任务用的无控制台入口（wscript）
├─ docs/                      # 架构、DSH token 口径调研、开发笔记
├─ assets/preview*.png        # 截图（会话视图 / 按天视图，演示数据）
├─ LIVE.md                    # 实时面板完整使用说明
├─ tools/start-sync.ps1       # 面板启动器调用的同步守护（pid 锁 + 心跳去重）
├─ dsh-cost-live.cmd          # Windows 启动器：HTTP 服务（主机 + VM），并拉起同步
├─ dsh-cost-vm-sync.cmd       # Windows 启动器：持续同步 VM 数据
└─ dsh-cost-live-watch.cmd    # Windows 启动器：后台重建 HTML
```

没有运行时依赖，所以没有 `package-lock.json` / `node_modules`。

---

## 测试

```powershell
npm test
```

| 文件 | 项数 | 覆盖 |
|---|---:|---|
| `pricing.test.mjs` | 12 | 价格归一、别名、通配、峰谷判定、micro-CNY 精度、内置表一致性 |
| `engine.test.mjs` | 15 | 流式样本替换、重试、四桶归并、零用量、模型切换、opencode 待官网 |
| `compaction-usage.test.mjs` | 7 | 压缩摘要独立计费、同 turn/step 两次摘要各计一次、摘要路由取事件自带 provider/model、溢出 attempt 保留、流式样本仍被自身结算替换、零用量不出行 |
| `activity.test.mjs` | 8 | `openStep` 权威性、`turnBoundary` 回退、子代理双通道识别、三桶稳定排序 |
| `time-range.test.mjs` | 22 | 四档边界、缺失日期、聚合算术、浏览器运行时、DOM 事件、存储容错、HTML 集成 |
| `daily.test.mjs` | 11 | 跨午夜拆分、未知时间桶、自然日边界、按天聚合去重、按天视图 DOM/存储 |
| `billing.test.mjs` | 16 | 逐笔订阅有效期与到期日、当日/提前/延迟续费与空档、月末与闰年截断、跨年、日筛选与总额、时区、旧配置兼容、设置 UI 与 API |
| `live.test.mjs` | 6 | 采集/过滤、模板拆分、原子写入、HTTP API |
| `opencode-usage.test.mjs` | 17 | 官方行归一、去重、会话覆盖、窗口合计、缓存节省、401/403 分类与页面提示、`--check-auth` |
| `i18n.test.mjs` | 5 | 语言标签解析、占位符替换、中英键集与占位符一致 |
| `sources.test.mjs` | 3 | 多数据源解析、主机+VM 合并、缺失数据源降级 |
| `sessions.test.mjs` | 2 | 会话发现与读取 |
| `zstd.test.mjs` | 2 | 多 frame 解压、非压缩 JSONL 兜底 |
| `parent-session.test.mjs` | 10 | 父会话 id 归一、按数据源解析、筛选外父名、嵌套父代理、缺失/无标题兜底、两视图角色标记、HTML 转义、数据集字段 |
| `provider-pricing.test.mjs` | 22 | AICodeMirror 30 模型 / 43 档位全量核对、四组倍率、提供方隔离、272K/200K 与缓存桶边界、重叠待确认、不重复记账、价格页/链接/静态配套页/转义 |
| `deepseek-tariff.test.mjs` | 8 | 官方 CNY 两档价、别名归一、峰谷边界与节假日、缓存读写计费、opencode 官方口径不被覆盖 |
| `deepseek-page.test.mjs` | 9 | 唯一 DeepSeek 价格页（`/pricing/deepseek-account`）、旧 `deepseek` 302 保留 `lang`、页内数字与计费同源、官方来源与 holidays 实际覆盖、静态配套页与转发桩、中英渲染 |
| `snapshot.test.mjs` | 5 | 快照导出/导入往返、较新文件不被覆盖、路径穿越拒绝、dry-run、输出文件保护 |
| `packaging.test.mjs` | 4 | 安装包允许清单、启动器行尾、令牌/本地路径扫描、会话与凭据排除 |
| **合计（`npm test`）** | **184** | |

`npm run test:ps` 另有 45 项 Windows 定向回归测试：无窗口启动（GUI 宿主 + CREATE_NO_WINDOW）、含空格/引号参数的
引号化、单实例 mutex、离线退避序列、VBS 入口与错误文案，见 [docs/host-sync-windowless.md](docs/host-sync-windowless.md)。

CI 会在 Node 22 与 Node 24 上跑同一套测试，并在 `windows-latest` 上跑 PowerShell 回归测试（`.github/workflows/test.yml`）。
Node 22 的测试进程隔离开关仍叫 `--experimental-test-isolation`，所以那边执行 `npm run test:node22`。

---

## 开发与维护

- 改 README：`npm run check:readme` 会校验 `README.md` 与 `README.en.md` 的章节、代码块、表格、图片数量是否一致（CI 同样会跑）。
- 改价格：只动 `config/pricing.json`；改峰时窗口同理，改完跑 `npm test`。
- 加时间档 / 改边界语义：只改 `src/time-range.mjs`，Node 测试与浏览器共用同一份源码，
  不会出现「服务端一套、前端另一套」。
- 改页面样式：`src/report-html.mjs`（报告）与 `src/live.mjs` 里的 `LIVE_CSS` / `live-client.js`（浮窗）。
- 两条硬约束：**先筛选、后分页**；**逐采样判峰谷**。
- 更细的模块职责、数据流与扩展点见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)；
  DSH token 统计口径见 [`docs/DSH-TOKEN-ACCOUNTING.md`](docs/DSH-TOKEN-ACCOUNTING.md)；
  踩坑记录与调试命令见 [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)。

---

## 隐私与安全

- 只读本地文件；服务默认绑定 `127.0.0.1`，只提供页面与 JSON，不执行请求里的命令。
- 页面会显示会话标题与工作区路径。使用 `--host 0.0.0.0` 时页面**没有鉴权**，仅限可信网络。
- `demo-home/` 与 `out/` 都是生成物，已在 `.gitignore` 中；不要把真实会话日志或报告提交到仓库。
- VM 镜像只复制 `sessions/` 与 `storages/session_projcache/`，不含 `.credentials.yaml` 等凭据文件；`.dsh-vm/` 同样在 `.gitignore` 中。

---

## 常见问题

| 现象 | 处理 |
|---|---|
| 双击后窗口一闪而过 / 提示 Node not found | 安装 Node.js ≥ 22.15，确认 `node -v` 可用 |
| 页面「连接中断」 | 服务已停止；重新启动，再刷新页面 |
| 页面「已暂停 / 快照未更新」 | 后台重建任务没在跑；启动 `dsh-cost-live-watch.cmd` 或在浮窗点「继续」 |
| 0 个会话 | 检查 `--home` / `$DSH_HOME` / `~/.dsh/sessions` 是否有 `session.v4.jsonl.zstd` |
| 金额和 DSH 对不上 | 运行 `node bin/dsh-cost.mjs --verify`；运行中的会话投影可能滞后，稍后重跑 |
| 峰时价格没生效 | 用 `--since` 检查采样时间是否落在工作日峰时窗口；12:00 / 18:00 整已是谷值 |
| 官方用量显示「被控制台拒绝（HTTP 403）」 | 先跑 `node tools\opencode-sync.mjs --check-auth` 复核；再在 Console 的 Account › Personal API keys 检查该 key 的 scope 与工作区。权限足够的 key 可以正常读取；归档保持最后一次成功的快照，重试不会自愈 |

更多排障见 [`LIVE.md#故障排查`](LIVE.md#故障排查)。

---

## 文档索引

| 文档 | 内容 |
|---|---|
| [`LIVE.md`](LIVE.md) | 实时面板：三种模式、页面行为、API、全部参数、排障、安全 |
| [`docs/INSTALL.zh.md`](docs/INSTALL.zh.md) | 四种安装包与拓扑：安装、数据归属、SSH 隧道、快照汇集、升级/卸载、排障 |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | 数据流、模块职责、关键不变量、扩展点 |
| [`docs/DSH-TOKEN-ACCOUNTING.md`](docs/DSH-TOKEN-ACCOUNTING.md) | DSH 如何统计 token（事件、投影、替换/重试规则） |
| [`docs/compaction-usage.md`](docs/compaction-usage.md) | 压缩（compaction）用量为何单独计费、折叠规则、与官方投影的差额、避免重复计数 |
| [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) | 开发笔记：坑位、调试命令、验收清单、后续想法 |
| [`docs/host-sync-windowless.md`](docs/host-sync-windowless.md) | 主机→VM 同步链无窗口化：根因、调用链、计划任务接法、回滚、回归测试与实测证据 |
| [`docs/host-sync-watchdog.md`](docs/host-sync-watchdog.md) | 主机→VM 上传的超时上界、进程树收尾、心跳看护：故障时间线、接法与配置、回滚、回归测试 |

---

## License

[MIT](LICENSE) © 2026 4478sc