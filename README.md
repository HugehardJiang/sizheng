# 布谷思政通 (`sizheng`) — 统一思政课离线优先刷题、心理测量遥测与社区纠错平台

[![CI Quality Gate](https://github.com/HugehardJiang/sizheng/actions/workflows/ci.yml/badge.svg)](https://github.com/HugehardJiang/sizheng/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/HugehardJiang/sizheng?color=zinc)](https://github.com/HugehardJiang/sizheng/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc.svg)](LICENSE)

由 **布谷 (Buugoo)** 出品，将原有的 **马原备考通（`mayuan`）** 与 **习概备考通（`xigai`）** 合并升级为统一的 **单 Go 静态二进制 + Local-First React 19 / BUI 2.0 SPA** 平台。

- **零外部数据库依赖**：单静态 Go 二进制内置嵌入式 **SQLite 3（WAL + 256 MiB `mmap` + 读写池物理分离）**、**RAM 预压缩 Brotli/Gzip + 强 ETag 静态与题库引擎** 及 **64 分片心理测量遥测引擎**，2C4G 服务器即可开箱即用。
- **零登录墙 + 多端 CRDT 增量云同步**：游客保持 100% 本地离线刷题、模考与 6 位码 60 秒阅后即焚跨设备快传；登录账号后自动通过 `/api/v1/sync/delta` 无损可交换合并进度上云，并支持一键导入旧版马原 / 习概 6 位同步码或 `.json` 备份。
- **BUI 2.0 极简黑白建筑美学**：保留原版高对比度 Light / Dark 主题、`⌘K` 全局搜题、24 秒配速与四栏学习流，顶部新增轻量科目胶囊切换器（`马原 | 习概`，快捷键 `Alt+1` / `Alt+2`）。
- **合规级题目讨论 + 一键热补丁**：支持答题门控、`< 20 µs` Aho-Corasick 敏感词过滤、影子待审（Shadow Pending）隔离，以及错题报错 → 管理员 `/admin` 一键发布全网热补丁（`atomic.Pointer` 零锁下发，无需重新构建前端）。
- **动态冲刺资料口令（信封加密 DEK）**：冲刺题库使用独立 64 字节随机 DEK 加密，口令由管理员动态签发、限次、限时或随时吊销，私有密钥永不进入公开仓库或前端静态产物。

---

## 🚀 Linux 服务器一键部署

支持任意主流 Linux 发行版（`amd64` / `arm64`，Ubuntu / Debian / CentOS / Rocky / Alpine / WSL2），**零 Python / Node.js / MySQL / Redis 外部依赖**，仅需 `curl`（或 `wget`）与 `tar`。

### 1. 一键安装

```bash
# 默认监听 17890 端口（放行 17890/tcp 或接入 Caddy / Nginx 反代即可访问）
curl -fsSL https://raw.githubusercontent.com/HugehardJiang/sizheng/main/deploy/install.sh | sudo bash
```

**国内服务器加速（使用 GitHub 镜像前缀）：**

```bash
curl -fsSL https://gh-proxy.com/https://raw.githubusercontent.com/HugehardJiang/sizheng/main/deploy/install.sh | sudo bash -s -- --mirror https://gh-proxy.com/
```

**自定义端口或非 root 用户态安装：**

```bash
curl -fsSL https://raw.githubusercontent.com/HugehardJiang/sizheng/main/deploy/install.sh | bash -s -- --port 8080
```

### 2. 生命周期管理命令（更新 / 回滚 / 改端口 / 卸载）

安装完成后系统会自动注册全局命令 `sizheng`（自动加载 `/opt/sizheng/config.env`）与 systemd 服务 `sizheng.service`：

```bash
sizheng status                    # 查看运行状态、版本与 /healthz 健康检查
sizheng logs -n 100 -f            # 查看服务实时日志
sizheng port 8080                 # 修改监听端口并重启（失败自动恢复原端口）
sizheng update                    # 一键升级（自动 SHA256 校验 + 升级前 SQLite VACUUM INTO 热备份 + 健康检查失败自动连同数据回滚）
sizheng update --mirror https://gh-proxy.com/
sizheng rollback                  # 回滚到上一个保留版本
sizheng backup /root/sizheng.db   # 执行在线一致性热备份 (VACUUM INTO)
sizheng uninstall                 # 卸载程序与服务（默认保留 /opt/sizheng/data 数据库防误删）
sizheng uninstall --purge-data -y # 彻底卸载并永久清除数据库与备份
```

---

## 🔐 管理员与冲刺资料 CLI（零停机热生效）

> **安全边界**：为防止 Web 会话泄露导致权限扩散，Web 端绝不提供「创建管理员」或「用户提权为 admin」接口。所有管理员提权操作均仅限服务器 CLI 执行，并通过本地控制通道实时刷新运行中服务的会话与密钥缓存，**无需重启服务**。

```bash
# 1. 创建管理员账号（或将已有普通账号提升为管理员）
sudo sizheng user create admin --admin
sudo sizheng user role alice admin

# 2. 用户排查、改密与秒级封禁踢下线
sudo sizheng user list --role admin
sudo sizheng user passwd alice
sudo sizheng user ban bob
sudo sizheng user unban bob

# 3. 导入私有冲刺资料 DEK 密钥（可导入至 SQLite vault_keys，或放置于 /opt/sizheng/data/vault_deks.json 持久保留）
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

# 运行容器（持久化 SQLite 数据库与私有 DEK 到宿主机 ./sizheng-data）
docker run -d --name sizheng \
  -p 127.0.0.1:17890:17890 \
  -v "$(pwd)/sizheng-data:/data" \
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

# 2. Go 静态检查、全量测试与主二进制构建
go vet ./...
go test -race -count=1 ./...
go build -o bin/sizheng ./cmd/sizheng

# 3. 部署脚本语法检查
bash -n deploy/install.sh

# 4. 本地一键启动预览
./bin/sizheng serve --host 127.0.0.1 --port 17890 --db ./data/sizheng.db --data-dir ./data/built --web-dir ./web/dist
```

---

## 📄 开源协议

本项目基于 [MIT License](LICENSE) 开源。
