# 布谷思政通 (`sizheng`) — 统一思政课离线优先刷题、心理测量遥测与社区纠错平台

[![CI Quality Gate](https://github.com/HugehardJiang/sizheng/actions/workflows/ci.yml/badge.svg)](https://github.com/HugehardJiang/sizheng/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/HugehardJiang/sizheng?color=zinc)](https://github.com/HugehardJiang/sizheng/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc.svg)](LICENSE)

由 **布谷 (Buugoo)** 出品，将原有的 **马原备考通（`mayuan`）** 与 **习概备考通（`xigai`）** 合并升级为统一的 **单 Go 静态二进制 + Local-First React 19 / BUI 2.0 SPA** 平台。

- **双模存储架构（零依赖 SQLite WAL ↔ 生产级 MySQL 5.7/8.0 + Redis）**：默认单二进制开箱即用，内置嵌入式 **SQLite 3（WAL + 256 MiB `mmap` + 读写池物理分离）** 与内存引擎；配置 `SIZHENG_MYSQL_DSN` / `SIZHENG_REDIS_ADDR` 后自动切换为 **MySQL 5.7/8.0 高并发连接池 + Redis 分布式会话/限流/Lua 6 位码同步/多节点 Pub/Sub 实时热更**，零 CGO 静态编译。
- **Zstd 压缩快照同步引擎（40x 存储压缩）**：按 `(user_id, course_id)` 将单题进度压缩为紧凑 Zstd 二进制快照存储于 `user_course_snapshots`（1,000 题进度仅占 ~8–12 KiB，解压 `< 100 µs`），并自动无感迁移旧版 `v1.0.0` 行表数据；同时内置 **Argon2id 并发信号量防 OOM 保护**（OWASP 2024 `19 MiB` 基线 + 兼容旧 `64 MiB` 哈希）。
- **零登录墙 + 多端 CRDT 增量云同步**：游客保持 100% 本地离线刷题、模考与 6 位码 60 秒阅后即焚跨设备快传；登录账号后自动通过 `/api/v1/sync/delta` 无损可交换合并进度上云，并支持一键导入旧版马原 / 习概 6 位同步码或 `.json` 备份。
- **BUI 2.0 极简黑白建筑美学**：保留原版高对比度 Light / Dark 主题、`⌘K` 全局搜题、24 秒配速与四栏学习流，顶部新增轻量科目胶囊切换器（`马原 | 习概`，快捷键 `Alt+1` / `Alt+2`）。
- **合规级题目讨论 + 一键热补丁**：支持答题门控、`< 20 µs` Aho-Corasick 敏感词过滤、影子待审（Shadow Pending）隔离，以及错题报错 → 管理员 `/admin` 一键发布全网热补丁（`atomic.Pointer` 零锁下发 + Redis Pub/Sub 多节点毫秒级同步，无需重新构建前端）。
- **动态冲刺资料口令（信封加密 DEK）**：冲刺题库使用独立 64 字节随机 DEK 加密，口令由管理员动态签发、限次、限时或随时吊销，私有密钥永不进入公开仓库或前端静态产物。

---

## 🚀 Linux 服务器一键部署

支持任意主流 Linux 发行版（`amd64` / `arm64`，Ubuntu / Debian / CentOS / Rocky / Alpine / WSL2），**零 Python / Node.js 外部依赖**，仅需 `curl`（或 `wget`）与 `tar`。

### 1. 单机零依赖安装 & 首次访问图形化初始化向导（推荐）

```bash
# 默认监听 17890 端口（放行 17890/tcp 或接入 Caddy / Nginx 反代即可访问）
curl -fsSL https://raw.githubusercontent.com/HugehardJiang/sizheng/main/deploy/install.sh | sudo bash
```

**国内服务器加速（使用 GitHub 镜像前缀）：**

```bash
curl -fsSL https://gh-proxy.com/https://raw.githubusercontent.com/HugehardJiang/sizheng/main/deploy/install.sh | sudo bash -s -- --mirror https://gh-proxy.com/
```

安装完成后，**首次打开站点首页 `http://<服务器IP>:17890` 将自动弹出「初始化配置向导」**：
- 支持傻瓜式可视化切换 **SQLite 轻量单机** 或 **MySQL 5.7/8.0 + Redis 生产加速**，实时点击「测试连接」显示延迟；
- 可选一键创建首个管理员账号（若目标数据库已存在管理员则自动跳过，严格守住 Web 端防提权红线）与首批冲刺口令；
- 点击「保存生效并锁定配置入口」后，服务端通过 `atomic.Pointer` **零停机热切换引擎**并自动将所有 `/api/v1/setup/*` 永久锁定为 `404`。
- 如需修改数据库或 Redis 配置，在服务器命令行执行一键热解锁即可再次进入向导（无需重启服务）：

```bash
sudo sizheng setup status   # 查看当前向导锁定状态与生效引擎
sudo sizheng setup reset    # 重新开放图形化向导（保存后再次自动锁定为 404）
sudo sizheng setup lock     # 手动立即锁定向导入口
```

### 2. 高并发生产模式安装（MySQL 5.7/8.0 + Redis）

在万人期末备考或多节点水平扩展场景下，直接传入 MySQL DSN 与 Redis 地址即可自动切换为生产引擎（凭据自动以 `chmod 600` 写入 `/opt/sizheng/config.env`，绝不暴露在命令行进程列表中）：

```bash
curl -fsSL https://raw.githubusercontent.com/HugehardJiang/sizheng/main/deploy/install.sh | sudo bash -s -- \
  --mysql-dsn "sizheng:YOUR_STRONG_PASSWORD@tcp(127.0.0.1:3306)/sizheng" \
  --redis-addr "127.0.0.1:6379" \
  --redis-password "YOUR_REDIS_PASSWORD" \
  --db-max-open 64
```

**验证数据库与 Redis 连通性 / 从单机 SQLite 一键平滑迁移至 MySQL：**

```bash
# 检测数据库与 Redis 延迟及 Schema 版本
sudo sizheng db check

# 将现有单机 SQLite 数据无损迁移至 MySQL 5.7/8.0（自动将旧版做题行表压为 Zstd 快照）
sudo sizheng db migrate-to-mysql \
  --sqlite /opt/sizheng/data/sizheng.db \
  --mysql-dsn "sizheng:YOUR_STRONG_PASSWORD@tcp(127.0.0.1:3306)/sizheng"
```

### 3. 生命周期管理命令（更新 / 回滚 / 改端口 / 卸载）

安装完成后系统会自动注册全局命令 `sizheng`（自动加载 `/opt/sizheng/config.env`）与 systemd 服务 `sizheng.service`：

```bash
sizheng status                    # 查看运行状态、存储/缓存引擎与 /healthz 健康检查
sizheng logs -n 100 -f            # 查看服务实时日志
sizheng port 8080                 # 修改监听端口并重启（失败自动恢复原端口）
sizheng update                    # 一键升级（自动 SHA256 校验 + SQLite 热备份 + 失败自动回滚）
sizheng update --mirror https://gh-proxy.com/
sizheng rollback                  # 回滚到上一个保留版本
sizheng backup /root/sizheng.db   # SQLite 模式在线一致性热备份 (VACUUM INTO)
sizheng uninstall                 # 卸载程序与服务（默认保留 /opt/sizheng/data 数据库防误删）
sizheng uninstall --purge-data -y # 彻底卸载并永久清除数据库与备份
```

---

## 🔐 管理员与冲刺资料 CLI（零停机热生效）

> **安全边界**：为防止 Web 会话泄露导致权限扩散，Web 端绝不提供「创建管理员」或「用户提权为 admin」接口。所有管理员提权操作均仅限服务器 CLI 执行，并通过本地控制通道 + Redis Pub/Sub 实时刷新全部运行中节点的会话与密钥缓存，**无需重启服务**。

```bash
# 1. 创建管理员账号（或将已有普通账号提升为管理员）
sudo sizheng user create admin --admin
sudo sizheng user role alice admin

# 2. 用户排查、改密与秒级封禁踢下线
sudo sizheng user list --role admin
sudo sizheng user passwd alice
sudo sizheng user ban bob
sudo sizheng user unban bob

# 3. 导入私有冲刺资料 DEK 密钥（写入数据库 vault_keys，或置于 /opt/sizheng/data/vault_deks.json 跨升级持久保留）
sudo sizheng vault import-deks /path/to/vault_deks.json

# 4. 动态新增 / 查看 / 吊销冲刺口令（也可登录 /admin 网页后台可视化管理）
sudo sizheng vault add BUGOO2026 --scope all --label "26秋全站通兑" --expires 2027-02-01 --max-uses 500
sudo sizheng vault list
sudo sizheng vault revoke 1
```

---

## 🐳 Docker 与 Caddy 反代部署

项目内置多阶段构建 [deploy/Dockerfile](deploy/Dockerfile)（Node 24 + Go 1.27 → Distroless 非 root 极小静态镜像）与 [deploy/Caddyfile.example](deploy/Caddyfile.example)：

```bash
# 构建镜像
docker build -f deploy/Dockerfile -t sizheng:latest .

# 单机 SQLite 模式运行容器
docker run -d --name sizheng \
  -p 127.0.0.1:17890:17890 \
  -v "$(pwd)/sizheng-data:/data" \
  --restart unless-stopped \
  sizheng:latest

# 生产 MySQL + Redis 模式运行容器
docker run -d --name sizheng \
  -p 127.0.0.1:17890:17890 \
  -e SIZHENG_MYSQL_DSN="sizheng:YOUR_PW@tcp(mysql:3306)/sizheng" \
  -e SIZHENG_REDIS_ADDR="redis:6379" \
  -e SIZHENG_REDIS_PASSWORD="YOUR_REDIS_PW" \
  --restart unless-stopped \
  sizheng:latest

# 验证健康检查
curl -fsS http://127.0.0.1:17890/healthz
```

如需 HTTPS 与 HTTP/2 / HTTP/3 反向代理，参考 [deploy/Caddyfile.example](deploy/Caddyfile.example) 配置域名并重载 Caddy。

---

## 🛠️ 本地开发与质量验证

```bash
# 1. 前端依赖、代码规范、单元测试与构建
cd web
npm ci
npm run lint
npm test
npm run build
cd ..

# 2. Go 静态检查、全量测试（支持 TEST_MYSQL_DSN / TEST_REDIS_ADDR 联调）与主二进制构建
go vet ./...
go test -race -count=1 ./cmd/... ./internal/...
go build -o bin/sizheng ./cmd/sizheng

# 3. 部署脚本语法检查
bash -n deploy/install.sh

# 4. 本地一键启动预览
./bin/sizheng serve --host 127.0.0.1 --port 17890 --db ./data/sizheng.db --data-dir ./data/built --web-dir ./web/dist
```

---

## 📄 开源协议

本项目基于 [MIT License](LICENSE) 开源。
