# DSH_CostLive 安装说明

本文说明四种受支持的部署拓扑，以及 CI 构建的四个安装包。无论哪种拓扑，
都只有**一个后端进程**和**一份最终数据集**；另一台机器只打开浏览器
（或导出一份可移植快照）。两台机器不等于两个后端、两个数据库。

只想先看页面效果时，按"通用首次运行"里的合成演示数据操作，不会读取真实
DSH 目录。

## 安装包

| 压缩包 | 拓扑 | 后端与数据所在机器 |
|---|---|---|
| `dsh-cost-live-1.2.0-windows-x64.zip` | 仅 Windows | Windows 机器 |
| `dsh-cost-live-1.2.0-linux-x64.tar.gz` | 仅 Linux | Linux 机器 |
| `dsh-cost-live-1.2.0-mode3-windows-host-linux-vm.tar.gz` | Windows 宿主机 + Linux 虚拟机 | Windows 宿主机 |
| `dsh-cost-live-1.2.0-mode4-linux-host-windows-vm.tar.gz` | Windows 宿主机 + Linux 虚拟机 | Linux 虚拟机 |

两个跨平台包都含 `windows/` 和 `linux/` 两个目录，按机器选择其中一个。
Windows 目录与仅 Windows 包内容相同（不再重复一份 `START-HERE`），Linux
目录与仅 Linux 包内容相同。

包内是源代码、启动器、配置示例和说明文档；**不含** Node.js、会话日志、
凭据、账单设置、生成的报告或 `.git` 目录。

## 准备条件

- 每台要运行 Node 的机器安装 **Node.js 22.15 或更新版本**。它是运行时，
  不是 npm 依赖，安装包不捆绑它。用 `node --version` 检查。
- 看面板的机器准备一个现代浏览器。
- 跨机访问时：客户端装 **OpenSSH 客户端**，后端机器装 **OpenSSH 服务端**。
  两者都是前置条件，安装包既不安装也不启用它们。
- 解压工具：`.zip` 用资源管理器或 `Expand-Archive`；`.tar.gz` 用 `tar`
  （Windows 10/11 和 Linux 自带）。
- 面板本身不需要管理员权限。只有你自己决定启用 SSH 服务端或修改防火墙时，
  才需要管理员权限。

面板只读取 DSH 目录下的 `sessions/` 和 `storages/session_projcache/`，
不会写入。Windows 默认目录是 `%USERPROFILE%\.dsh`，Linux 默认是 `~/.dsh`；
`DSH_HOME` 可覆盖，`--home` 优先级最高。启动日志和 `/api/health` 都会显示
实际使用的目录。

## 该选哪种模式

- **模式 1**：只有一台 Windows，没有虚拟机。
- **模式 2**：只有一台 Linux，没有虚拟机。
- **模式 3**：Windows 是常开、存数据、应该跑后端的那台；Linux 虚拟机偶尔
  贡献日志。
- **模式 4**：Linux 虚拟机是常开、存数据、应该跑后端的那台；Windows 贡献
  日志（如果已经配置仓库里的分体部署推送循环，可以自动；否则手动快照）。

"两台机器都能打开页面"始终是同一个办法：后端只监听 loopback，客户端开
SSH 本地转发。不要把面板端口直接暴露到网络：它没有登录，设置接口只接受
loopback 请求。

## 通用首次运行与健康检查

Windows（任意包）：

```bat
start-live.cmd
```

Linux（任意包）：

```sh
./start-live.sh
```

窗口会打印地址，通常是 `http://127.0.0.1:4173/`。4173 被占用时会自动
顺延到下一个端口，请以打印的端口为准。在窗口按 `Ctrl+C` 停止；没有注册
系统服务，重启机器后不会自动运行。

在另一个终端检查存活：

```sh
curl http://127.0.0.1:4173/api/health
```

健康时返回里含 `"ok": true`，同时能看到数据目录、扫描次数和最近错误。

先用合成数据（只写一个可随时删除的 `demo-home`）：

```sh
node tools/make-demo-home.mjs demo-home
./start-live.sh --home demo-home
```

```bat
node tools\make-demo-home.mjs demo-home
start-live.cmd --home demo-home
```

## 模式 1：仅 Windows

1. 把 zip 解压到任意目录，路径带空格也可以；不会写 `Program Files`，也
   不写注册表。
2. 双击 `start-live.cmd`，或在终端运行以便看日志。
3. 打开打印的地址。数据来自 `%USERPROFILE%\.dsh`（或 `%DSH_HOME%`），只读。
4. `Ctrl+C` 停止。

该模式使用默认的单一数据目录即可；只有你明确要合并多个目录时才用
`--source`。

## 模式 2：仅 Linux

1. `tar -xzf dsh-cost-live-1.2.0-linux-x64.tar.gz`
2. `cd dsh-cost-live-1.2.0-linux-x64 && ./start-live.sh`
   如果传输过程中丢了可执行位，用 `sh start-live.sh`。
3. 打开打印的地址。数据来自 `~/.dsh`（或 `$DSH_HOME`），只读。
4. `Ctrl+C` 停止。

无桌面的服务器加 `--no-open`，用 `curl` 查看，或在你的桌面机器上运行
`./tunnel-to-backend.sh <user>@<server>` 把端口转发出来。

## 模式 3：Windows 宿主机 + Linux 虚拟机，后端在 Windows

### 拓扑与数据归属

```text
Windows 宿主机                              Linux 虚拟机
唯一后端，最终数据 %USERPROFILE%\.dsh      没有后端，也不持有数据副本
浏览器 127.0.0.1:4173                       浏览器 127.0.0.1:4173，经 SSH 转发
        ^                                          |
        +------------ SSH 本地转发 ----------------+
```

Windows 是唯一后端和唯一最终数据集。虚拟机不能再起第二个面板。虚拟机
会话日志通过**手动**可移植快照汇集到 Windows；本版本没有实现虚拟机到
Windows 的实时推送。

### Windows 宿主机

1. 解压 `windows/`，双击 `start-live.cmd`。
2. 监听地址保持默认的 `127.0.0.1`。
3. 保持窗口打开。启动时会打印地址和数据目录。

### Linux 虚拟机

1. 解压 `linux/`，安装 Node.js 22.15+ 和 OpenSSH 客户端。
2. 建立转发（替换占位符）：

   ```sh
   ./tunnel-to-backend.sh <windows-user>@<windows-host>
   ```

   等价命令：

   ```sh
   ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4173:127.0.0.1:4173 <windows-user>@<windows-host>
   ```

3. 在虚拟机浏览器打开 `http://127.0.0.1:4173/`。保持隧道窗口，关闭或
   `Ctrl+C` 即停止转发。

如果后端实际端口不是 4173，把它作为第三个参数传入：
`./tunnel-to-backend.sh <windows-user>@<windows-host> 4173 <后端端口>`。

#### Windows 上的 SSH 服务端（管理员、手动）

后端在 Windows，所以 SSH 服务端必须装在 Windows。这是操作系统功能，
安装包不会启用：

- 设置 > 系统 > 可选功能 > 添加功能 > **OpenSSH 服务器**；或在管理员
  PowerShell 执行
  `Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0`。
- 本次会话启动：`Start-Service sshd`。是否设为开机自启
  （`Set-Service -Name sshd -StartupType Automatic`）是单独的管理员决定，
  安装包两个都不做。
- 该功能会创建自己的 TCP 22 入站防火墙规则。请检查并限制到私有网段或
  VPN，不要把 SSH 暴露到公网。
- 把虚拟机的公钥加入
  `C:\Users\<windows-user>\.ssh\authorized_keys`，并保持该文件私有。
  密码登录可用，但密钥登录是更安全的默认。

如果单位策略不允许在 Windows 上开 SSH 服务端，退路是用
`--host <windows局域网IP>` 让面板监听私网地址，虚拟机直接打开
`http://<windows局域网IP>:4173/`。这会把无登录页面和仅 loopback 的设置
接口暴露给局域网，只应在可信网络使用，并由你手动为指定端口和来源开放
防火墙；安装包不会改防火墙。

### 汇集虚拟机会话（手动，不是实时）

在**虚拟机**上执行：

```sh
./export-snapshot.sh --home ~/.dsh --out vm.dshsnap
```

把 `vm.dshsnap` 通过同一条 SSH 连接或可信本地介质复制到 Windows。在
Windows 解压目录里执行：

```bat
import-snapshot.cmd --in vm.dshsnap --home .\vm-mirror
start-live.cmd --source local=~/.dsh --source vm=.\vm-mirror
```

导入器会校验每个文件的 SHA-256，拒绝绝对路径、`..`、反斜杠和符号链接；
本地文件更新时保留本地版本，不覆盖、不删除；并记录压缩包哈希，同一文件
重复导入不会重复写入。可先用 `--dry-run` 查看结果。

只导入虚拟机的目录。面板按路径合并数据源，不按会话 id 去重，所以把
Windows 本机目录也导入镜像、或把同一目录加两次，都会重复计量。快照含
会话元数据（包括工作目录名）：注意保密、经 SSH 传输、导入后删除。没有
实时反向推送，页面只在下一次导入并刷新后显示虚拟机数据。

## 模式 4：Windows 宿主机 + Linux 虚拟机，后端在 Linux 虚拟机

### 拓扑与数据归属

```text
Linux 虚拟机                               Windows 宿主机
唯一后端，最终数据 ~/.dsh                  没有后端，也不持有数据副本
浏览器 127.0.0.1:4173                       浏览器 127.0.0.1:4173，经 SSH 转发
        ^                                          |
        +------------ SSH 本地转发 ----------------+
```

虚拟机是唯一后端和唯一最终数据集，Windows 不再起第二个面板。Windows
日志通过快照手动汇集到虚拟机；如果已经运行仓库里的分体部署推送循环，
那条自动路径可以继续用，但本安装包不安装它。

### Linux 虚拟机

1. 解压 `linux/`，运行 `./start-live.sh`，保持默认 loopback 监听。
2. 确认 `curl http://127.0.0.1:4173/api/health` 返回 `"ok": true`。
3. 虚拟机有浏览器时直接打开 `http://127.0.0.1:4173/`。

虚拟机的 SSH 服务端要自行安装并运行（Ubuntu 上是
`sudo apt install openssh-server`）。这是普通管理员操作，安装包不安装、
也不启用它。

### Windows 宿主机

1. 解压 `windows/`，安装 Node.js 22.15+ 和 OpenSSH 客户端。
2. 建立转发（替换占位符）：

   ```bat
   tunnel-to-backend.cmd <vm-user>@<vm-host>
   ```

   等价命令：

   ```bat
   ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4173:127.0.0.1:4173 <vm-user>@<vm-host>
   ```

3. 在 Windows 浏览器打开 `http://127.0.0.1:4173/`。

如果虚拟机后端换了端口，传第三个参数：
`tunnel-to-backend.cmd <vm-user>@<vm-host> 4173 <后端端口>`。

仓库里还有 `tools/vm-dashboard.ps1`，它是一个无窗口守护脚本，把这条转发
和已有的、针对具体部署的宿主机→虚拟机推送循环合在一起。它需要
`config/vm-dashboard.local.json` 和本包之外的推送脚本，因此只应视为
可选的既有部署，不是开箱即用的安装器。

### 汇集 Windows 会话（手动）

在 Windows 上：

```bat
export-snapshot.cmd --home %USERPROFILE%\.dsh --out host.dshsnap
```

把文件复制到虚拟机后导入：

```sh
./import-snapshot.sh --in host.dshsnap --home ~/dsh-host-mirror
./start-live.sh --source local=~/.dsh --source host=~/dsh-host-mirror
```

安全规则相同：只导入 Windows 目录，不要导入虚拟机自己的目录，也不要把
同一目录加两次。快照含敏感信息，导入后可以删除。

### 自动分体部署（可选）

`README.md` 描述了一种 20 秒 SSH 推送：Windows 把日志推到常开的虚拟机，
由虚拟机跑面板。那套布局由部署方自行配置（推送循环、OpenCode 凭据文件、
可选的 cron/看门狗），**不是**这些安装包安装的。如果它已经在运行，本包的
隧道和浏览器步骤仍然适用；如果没有运行，就用上面的手动快照，不要把数据
描述成实时。

## 数据归属与避免重复计量

- 先确定哪台机器持有最终数据集；只有那台机器运行
  `bin/dsh-cost-live.mjs`。
- 另一台机器的数据是镜像目录里的**副本**，不是第二个数据库，也没有独立
  的账单状态。
- 数据源按目录合并，不按会话 id 去重。不要把同一个目录和它的副本同时加
  入，也不要把某台机器自己的目录导入它的镜像。
- 快照导入按路径和压缩包哈希幂等；重复导入同一文件不会增加数据。
- OpenCode 官方用量归档与 DSH 日志是两套数据。如果它只在一台机器上，只有
  那台机器的后端能应用它；复制它是手动步骤，不是面板工作的必要条件。

## 安全默认

- 不传 `--host` 时只监听 `127.0.0.1`。
- 没有登录。浏览器对 `/api/billing` 的写请求只接受 loopback，并校验
  same-origin JSON。
- 跨机访问走 SSH 本地转发，两端都不需要开放面板端口。
- 安装包不会开放防火墙、安装系统服务、创建计划任务、修改 `PATH` 或
  自动提权。
- 如果你主动使用 `--host 0.0.0.0` 或局域网地址，这是显式的、由操作者
  管理的例外。请用系统防火墙限制，并只在可信网络使用；不要暴露到公网。
- 可选 OpenCode 同步所需的凭据在运行时从环境变量或
  `~/.dsh/.credentials.yaml` 读取，不会被打进安装包。

## 路径、空格与非管理员账户

- Windows 启动器用 `%~dp0` 和 `cd /d`；Linux 启动器用
  `CDPATH= cd -- "$(dirname -- "$0")"` 定位自身。安装包放在带空格的路径
  下也能工作。
- 自己写命令时给路径加引号，尤其是 `--home`、`--out` 和 `--sources`。
- 普通用户账户即可完成全部操作。本文中只有明确标注"管理员"的步骤
  （安装/启用 SSH 服务端、修改防火墙）需要提权，安装包从不代为执行。

## 故障排查

| 现象 | 检查什么 |
|---|---|
| `http://127.0.0.1:4173` 连不上 | 服务窗口还开着吗？看启动打印的地址：4173 被占用时会换端口。运行 `curl http://127.0.0.1:<端口>/api/health`。 |
| 本机能开，客户端连不上 | 隧道在运行吗？`ssh -v` 能看到转发。两边端口是否和后端实际端口一致？ |
| `ssh: connect to host ... port 22: Connection refused` | 后端机器没开 SSH 服务端，或主机名写错。Windows 上检查 OpenSSH 服务器功能和 `Get-Service sshd`。 |
| `bind: Address already in use` | 端口被别的进程占用。停掉它，或传 `--port`，并在隧道第三个参数里用同一个端口。 |
| 页面能开但提示数据源不可用 | 配置的目录在那台机器上不存在。看 `/api/health` 里的 `home` 和 `lastError`。 |
| 数字和 DSH 自己显示的不一样 | 面板按本地日志计价；OpenCode 官方用量是可选叠加。镜像不重新导入就会按设计保持旧数据。 |
| Node 报 `zstd` 或未知选项 | Node 低于 22.15。用 `node --version` 检查并安装当前版本。 |
| PowerShell 提示脚本被禁用 | 提供的启动器直接调用 Node，不受影响。可选的同步脚本按文档在单次命令里用 `-ExecutionPolicy Bypass`；不要为本工具改整机策略。 |
| 虚拟机浏览器打开是自己的面板或空白 | 没有隧道时，虚拟机上的 `127.0.0.1` 就是虚拟机自己。先启动转发。 |

日志输出在运行服务的终端。需要文件时，自己在启动命令里重定向 stdout 和
stderr；安装包默认不创建日志文件。

## 升级

1. 停止面板和隧道（`Ctrl+C`）。
2. 把新包解压到新目录，旧目录先保留到新版本验证通过。
3. 按需复制本地设置和镜像：`config/*.local.*`、`vm-mirror` 之类的镜像
   目录、还没导入的快照。DSH 目录本身从来不在安装包内。
4. 用新目录的启动器启动，检查 `/api/health`。
5. 确认无误后删除旧目录。不需要数据迁移，面板原地读取 DSH 目录。

## 卸载

1. 停止服务和隧道。
2. 删除解压出来的目录。
3. 可选：删除你创建的镜像目录和 `.dshsnap` 文件。
4. DSH 目录（`~/.dsh` / `%USERPROFILE%\.dsh`）按设计不受影响；只有你想
   清除 DSH 数据本身时才删除它。

如果你自己启用了 SSH 服务端或防火墙规则，请用操作系统工具单独撤销；
安装包从未创建它们。

## 构建安装包与获取 CI 产物

在装有 Node.js 22.15+ 的检出目录里：

```sh
npm test
npm run check:readme
npm run check:i18n
node tools/build-packages.mjs --all
```

压缩包写到 `dist/`。构建器使用允许清单，把 `.cmd` 统一成 CRLF、`.sh`
统一成 LF，拒绝被禁止的路径，并扫描暂存的文本是否含 token、私钥和真实
本地路径；它从不复制会话数据。

CI 工作流 `.github/workflows/packages.yml` 在 Ubuntu 上构建同样四个包，
并作为四个 artifact 上传（`dsh-cost-live-windows-x64`、
`dsh-cost-live-linux-x64`、`dsh-cost-live-mode3-windows-host-linux-vm`、
`dsh-cost-live-mode4-linux-host-windows-vm`）。Windows 和 Linux 验证 job
会下载它们，解压到带空格的路径，运行本机启动器，做快照往返测试，并用
合成数据做一次有上限的 loopback 冒烟测试。在 Actions 运行页的
**Artifacts** 区域下载。本工作流不发布 GitHub Release。

## 验证状态

安装包构建、启动器、快照工具和 loopback 冒烟测试在 CI 的 Windows 和
Linux 原生 runner 上运行。SSH 转发和真实的虚拟机到宿主机（或反向）端到端
运行需要两台机器和凭据，**不在** CI 覆盖范围内，准备本包时也没有执行。
隧道命令应按"参数级验证过的文档操作"对待，并在你自己的环境里实测。

## License

MIT，见 `LICENSE`。
