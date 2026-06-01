# Design: "全部流量" — Little Snitch 接入 + 两源合并 (better-v2rayN)

- 日期: 2026-05-30
- 状态: 待用户评审
- 范围: **方案 1** —— 准确总量 + 大部分 per-app;走 SOCKS 的代理流量作为"汇总桶"(不拆 app)。per-app 代理拆分(方案 2,需改 xray 配置)留作后续增强,**不在本 spec 内**。

---

## 1. 目标

做一个能统计**全部网络流量**的面板:不重复、不漏,覆盖 走代理 / 直连 / 局域网 / 本地 / 入站,并尽量拆到每个 app。补上旧版(纯 Clash 采集)漏掉的两大块流量。

成功标准:
- 任一时间窗内,面板给出的**总量**等于该机实际跨网络的字节(去重后,误差仅来自代理协议开销)。
- 直连 / 局域网 / 本地 / 入站 流量**按 app** 准确显示。
- 代理出口(xray→VPS)以**准确的汇总数**显示,并标注"未按 app 归属"。
- 这些都能用一段已抓取的 `log-traffic` 窗口 + 同窗 `traffic.db` **离线复算验证**通过。

---

## 2. 背景:为什么需要两个源(实测结论)

实测了本机(LS 6.3.1,v2rayN + sing-box TUN + xray)。详见 memory `littlesnitch-integration-findings`。关键事实:

**真实拓扑 = 混合模式(lsof + 实时 Clash API 确认):**
- xray 在 `127.0.0.1:10808` 开本地 SOCKS 代理;**重流量 app(Chrome/Claude/node/…)直接连 10808**,xray 再隧道到 VPS `203.0.113.10:443`(出口源地址 = TUN 接口 `172.18.0.1`)。
- 少量 app(QQ 主进程等)走 **TUN** 直达真实目标。
- sing-box 的路由规则 `process_name=[...xray...sing-box...] => route(direct)` 让 xray 自身出口被判为 `direct`(防回环)。

**重复 = 干净的 2×:** 每条流量 = {真实进程行} + {sing-box(uid 0) TUN 镜像行},字节完全相同。30 分钟样本:naive 求和 360MB,其中 sing-box+xray 占 249MB(69%)是重复。**丢掉全部 sing-box 行 = 0 字节损失(已逐目标验证:100% sing-box 字节在同目标都有非 sing-box 对应行)。** —— 这就是去重规则。

**每类流量能否 per-app(本方案的核心约束):**

| 流量类别 | per-app? | 唯一可靠来源 |
|---|---|---|
| TUN 路由的 app 流量(QQ 直连真实目标) | ✅ | Clash API(`traffic.db`) |
| 局域网 / 本地 / 入站(VNC、mDNS、SSH-in) | ✅ | Little Snitch |
| 走 SOCKS 10808 的代理流量(重流量) | ❌ | 仅汇总 `xray→VPS`(LS 不计回环字节,sing-box 看不到回环) |

**旧版的漏洞:** Clash 采集器排除 `processPath` 在 `v2rayN/bin` 下的(core)连接 → 把 `xray→VPS` 整个丢掉(样本里把 124MB 代理出口算成了 52KB),同时完全看不到局域网(110MB VNC)。所以旧版恰好漏了用户最大的两块流量。

---

## 3. 数据模型与合并规则(零重复)

### 3.1 行分类(对 LS `log-traffic` 的每一行)

先丢弃 `connectingExecutable` 为 sing-box(`/v2rayN/bin/sing_box/sing-box`,通常 uid 0)的行(镜像)。其余按下表归类:

| category | 判定 | per-app | 计入总量 |
|---|---|---|---|
| `proxy_egress` | `connectingExecutable`=xray 且 dest = VPS | 否(汇总) | ✅ |
| `core_direct`  | `connectingExecutable`=xray 且 dest ≠ VPS | 否(汇总) | ✅ |
| `local`        | 非 core,dest ∈ 私网/回环/组播/链路本地,方向 out | 是 | ✅ |
| `inbound`      | 非 core,方向 in | 是 | ✅ |
| `app_public`   | 非 core,dest 为公网,方向 out | 是 | 仅用于**校验/绕过检测**,默认不计入(见下) |

- **VPS 识别**:配置项 `proxyEndpoints`(默认自动探测 = sing-box 与 xray 都大量连接、且无 hostname 的公网 (ip,port);本机为 `203.0.113.10:443`)。
- **core 进程**:复用现有 `excludeProcesses` 概念(xray / sing-box / `v2rayN/bin/` 路径)。

### 3.2 Clash 侧(现有 `traffic.db`,无需改采集器)

`traffic_minute(ts_min, app, dest, chain∈{proxy,direct}, bytes_*)` 实际含义 = **TUN 路由的 app 流量,按 app + 真实目标,分 proxy/direct**。注意它结构性地**不含** SOCKS app(回环)与 `xray→VPS`(被排除)。

### 3.3 统一总量(在出口/传输层计数,互斥不重复)

```
总量 =  proxy_egress (LS, xray→VPS)              # 真正出代理的字节,汇总
      + core_direct  (LS, xray→其他公网)          # xray 直连出口,汇总
      + local + inbound (LS, 按 app)              # 局域网/本地/入站
      + Clash chain=direct (按 app)               # TUN 直连 app 流量
   （刻意排除 Clash chain=proxy —— 它是 proxy_egress 的明文层,计了会重复）
   （刻意不计 LS app_public —— 已由 Clash chain=direct 覆盖；仅用于绕过检测）
```

互斥性论证(均已用样本数据核对):
- `proxy_egress`/`core_direct` 的 dest 是 VPS/xray 专属公网,Clash 不含(core 被排除)、`local/inbound` 不含(非私网)。
- `Clash chain=direct` = TUN app 公网直连;其字节既不在 `proxy_egress`(它是 direct,不走 xray),也不在 `local/inbound`(它是公网)。
- `LS app_public` 与 `Clash`(direct+proxy)在样本中**逐字节吻合**(QQ/apsd/node/timed),故用 Clash 取代它入账,避免与 `proxy_egress` 的 TUN-proxied 部分重复。

**已知不精确(可接受):** `proxy_egress` 是加密字节(含协议开销),略大于其承载的明文。本方案在传输层计数,故"代理桶"反映真实出口字节,而非明文总和。会在 UI 注明。

### 3.4 per-app 视图

- TUN app:Clash 的 `direct` 字节(按 app)+ `proxy` 字节(按 app,标注"已识别的代理 app,已含在下方代理总量内")。
- 局域网/本地/入站 app:LS 的 `local`/`inbound`(按 app)。
- 代理出口:单独一行 `代理出口(SOCKS,未按 app 归属)` = `proxy_egress`。

### 3.5 绕过检测(轻量)

`LS app_public` 中,目标在同窗 `Clash` 里找不到对应记录的 → 标记为 **bypass(疑似绕过代理)**,计入总量并在 UI 告警。样本中 ≈ 0。

---

## 4. 组件设计

### 4.1 LS 采集器 — `packages/ls-collector`(新)

职责:把 Little Snitch 的 `log-traffic` 变成分钟桶写入 `ls_traffic.db`。复用 `@bv/core` 的 logger / config / drizzle 风格。

- **输入**:
  - 实时:`littlesnitch log-traffic -s`(子进程,流式读 CSV 行)。
  - 回填:启动时若 `ls_traffic.db` 有上次水位 `lastTs`,执行 `log-traffic -b <lastTs> -e <now>` 补齐;首次安装回填最近 N 天(配置)。
- **解析**:CSV 列 `date,direction,uid,ipAddress,remoteHostname,protocol,port,connectCount,denyCount,byteCountIn,byteCountOut,connectingExecutable,parentAppExecutable`。健壮处理引号字段、空 hostname、IPv6。`byteCountIn/Out` 视为**区间增量**(同 (proc,dest) 在不同时间戳多行累加 = 总量;实现期需对流式模式再确认一次,见 §6 风险)。
- **去重 + 分类**:按 §3.1。
- **聚合**:折叠到分钟桶 `(ts_min, app, dest, category, dir)`,累加 down/up。`app` 用与现有 `normalizeAppName` 一致的规则(macOS `.app` stem / basename)。
- **落库**:写 `ls_traffic.db`(见 §4.3)。分钟→小时 rollup、保留期裁剪,沿用现有 collector 的做法。
- **健康**:记录 `last_poll_ts`、流进程存活、回填进度;暴露给 server 的健康端点。
- **纯函数**:分类/折叠逻辑放纯函数(`classifyRow`, `foldLsBuckets`),便于用抓取样本做单测。

### 4.2 Root LaunchDaemon(新)

`log-traffic` 需 root。采集器以 **root LaunchDaemon** 常驻。

- `scripts/install-ls-collector.sh`(需 `sudo`):写 `/Library/LaunchDaemons/com.bv.ls-collector.plist`,`RunAtLoad=true`、`KeepAlive=true`,以 root 运行 node 采集器;`launchctl bootstrap`。
- `scripts/uninstall-ls-collector.sh`:`bootout` + 删 plist。
- 守护进程把 `ls_traffic.db` 写到约定路径(默认 `data/ls_traffic.db`),并 `chmod 0644`(或 chown 给用户),保证以用户身份运行的 server 能**只读**打开。
- 日志落 `data/ls-collector.log`。
- plist/脚本用模板,路径在安装时注入(node 可执行、采集器入口、项目目录)。

### 4.3 存储 — `ls_traffic.db`(独立 SQLite,新)

为什么独立库:写入者是 **root** 守护进程,而 Clash 采集器与 server 以**用户**身份运行;独立库避免跨 uid 的 WAL 写冲突与权限问题。server 端只读挂载、查询期合并。

Schema(`@bv/core` 扩展):
```sql
CREATE TABLE ls_traffic_minute (
  ts_min     INTEGER NOT NULL,
  app        TEXT    NOT NULL,   -- 'xray' / 真实 app / '(proxy)' 占位
  dest       TEXT    NOT NULL,   -- 真实目标 / VPS / 私网IP；汇总类可为占位
  category   TEXT    NOT NULL,   -- proxy_egress | core_direct | local | inbound | app_public
  dir        TEXT    NOT NULL,   -- out | in
  bytes_down INTEGER NOT NULL DEFAULT 0,
  bytes_up   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ts_min, app, dest, category, dir)
);
-- + ls_traffic_hour 同构;+ ts/app 索引;+ ls_collector_state(水位/健康)
```

### 4.4 Server(`packages/server` 改造)

- 启动时**只读**打开 `ls_traffic.db`(若不存在则降级:仅 Clash 数据 + 提示未安装 LS 采集器)。
- 新增/扩展端点,按 §3 合并两库,输出统一"全部流量"模型。倾向新增独立端点,避免破坏现有:
  - `GET /api/total/summary?from&to` → `{ total, byCategory:{proxy_egress, core_direct, direct(app), local, inbound, bypass}, sources:{clash, ls}, overheadNote }`
  - `GET /api/total/apps?from&to&sort` → 每 app:`{ app, direct, proxiedIdentified, local, inbound, total, isSocksProxiedHint }`,外加一行 `代理出口(未归属)` 汇总。
  - `GET /api/total/dests?from&to` → 合并目标视图(LS 私网/入站 + Clash 公网)。
  - `GET /api/total/health` → LS 守护状态(已安装?常驻?水位新鲜度)+ bypass 计数 + 代理桶占比。
- 现有 7 个 `/api/*` 保持不变(向后兼容)。

### 4.5 Frontend(`web/src/local` 改造)

遵循"production-grade / UX 超预期"。沿用现有 MUI/Cloudreve 风格、骨架屏、暗色、响应式。

- **新增"全部流量"为默认总览**(或升级现有 Overview):
  - 顶部总量大数 + 类别拆分环图/堆叠条:`代理出口 / xray直连 / TUN直连(app) / 局域网 / 本地 / 入站 / 绕过`。
  - 明确标注 `代理出口(SOCKS)：未按 app 归属`,带 tooltip 解释原因(回环不可见)。
  - 数据源健康条:LS 守护(已装/常驻/水位)、Clash 可达、bypass 告警。
- **Apps 页**:每 app 显示 direct + 已识别代理 + 局域网/本地/入站 合计;对"走 SOCKS 的 app"给提示徽标(从 lsof/连接快照可选增强,本方案可先不做)。底部固定 `代理出口(未归属)` 行。
- **Destinations 页**:合并公网(Clash)+ 私网/入站(LS)。
- 时间范围控件、表格排序复用现有组件。

---

## 5. 构建顺序(供后续 writing-plans 细化)

1. `@bv/core`:`ls_traffic.db` schema(drizzle)+ 纯函数 `classifyRow` / `foldLsBuckets` / `pickProxyEndpoints` + 配置项(`proxyEndpoints`、保留期、回填天数、LS CLI 路径)。
2. `packages/ls-collector`:CSV 解析 + 流式/回填 + 落库 + rollup/裁剪 + 健康。**先用抓取样本做单测**(把 `ls_sample.txt` 纳入 fixtures)。
3. `scripts/`:install/uninstall LaunchDaemon + 权限处理;手动联调。
4. `packages/server`:只读挂载 `ls_traffic.db` + `/api/total/*` 合并查询 + 降级逻辑。
5. `web`:全部流量总览 + Apps/Destinations 合并视图 + 健康/告警。
6. **离线复算验证**:用一段同窗 `log-traffic` + `traffic.db` 跑断言(总量、各类别、与 Clash per-app 吻合、sing-box 丢弃 0 损失)。

---

## 6. 测试与验证

- **单测(纯函数)**:`classifyRow`(各类别 + IPv6 + 空 host + core 路径)、`foldLsBuckets`(增量累加)、合并总量公式(用样本断言"丢 sing-box=0 损失""LS app_public≈Clash")。
- **集成**:LS 采集器跑一段样本回填 → `ls_traffic.db` → server `/api/total/*` 返回预期。
- **端到端校验脚本**:复刻本次调查的对账(随包提供 `scripts/reconcile.ts`)。
- **降级**:未装 LS 守护时,面板正常显示 Clash-only 并提示。

---

## 7. 风险与待评审决策

**风险**
- `log-traffic -s` 流式模式的字节语义(增量 vs 累计)需在实现初期用真实流再确认一次;若为累计需改为差分。
- VPS 自动探测在多节点/切换节点时要稳健 → 提供配置兜底。
- root 守护写库 + 用户读:用独立库 + chmod 规避;需在不同 macOS 权限设置下验证。
- "代理桶"是加密字节(含开销),与明文不完全可加 —— 已在 UI 注明;可接受。
- 本机当前还充当对 `192.168.0.113` 的入站服务端(VNC 110MB / SSH),这类入站会计入"入站"类;确认用户希望统计入站(默认:是)。

**待你拍板的小决策**
1. UI:**升级现有 Overview** 为"全部流量"(推荐)还是**单开一页**?
2. "入站流量"(VNC/SSH 等别人连进来的)要不要计入总量?(推荐:计入,单列一类)
3. bypass(疑似绕过代理)要不要在 UI 告警?(推荐:要,样本里=0,几乎零成本)
4. `ls_traffic.db` 路径与保留期默认值(建议同 `traffic.db`:分钟 14 天、小时 365 天)。

---

## 8. 明确不做(YAGNI / 后续)

- **方案 2:走 SOCKS 的代理流量按 app 拆分** —— 需改 xray 配置(每 app/分组不同出站 tag 或 SOCKS 端口)+ 接 xray stats API,动到代理设置,属另一量级,后续单独立项。
- pcap / `capture-traffic` 深度抓包。
- 修改现有 Clash 采集器行为(本方案纯增量、向后兼容)。
