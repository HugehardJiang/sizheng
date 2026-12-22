#!/usr/bin/env bash
set -euo pipefail

if ((BASH_VERSINFO[0] < 4)); then
  echo "Error: Bash 4.0 or newer is required (found ${BASH_VERSION})." >&2
  exit 1
fi

APP_NAME="sizheng"
REPO_DEFAULT="${SIZHENG_REPO:-HugehardJiang/sizheng}"
DEFAULT_PORT="17890"
DEFAULT_HOST="0.0.0.0"
SYSTEMD_UNIT="/etc/systemd/system/${APP_NAME}.service"

COMMAND="install"
CLI_PORT=""
CLI_HOST=""
CLI_VERSION=""
CLI_DIR=""
CLI_MIRROR=""
CLI_LOCAL_BIN=""
CLI_LOCAL_TARBALL=""
CLI_MYSQL_DSN=""
CLI_REDIS_ADDR=""
CLI_REDIS_PASSWORD=""
CLI_REDIS_DB=""
CLI_DB_MAX_OPEN=""
FORCE=0
ASSUME_YES=0
PURGE_DATA=0
LOG_LINES=100
LOG_FOLLOW=0
ARG_PORT_POS=""

TMP_DIR=""

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

log_info() {
  printf '[INFO] %s\n' "$*"
}

log_warn() {
  printf '[WARN] %s\n' "$*" >&2
}

log_err() {
  printf '[ERROR] %s\n' "$*" >&2
}

die() {
  log_err "$*"
  exit 1
}

usage() {
  cat <<'EOF'
布谷思政通 (sizheng) 单静态二进制 Linux 一键部署与管理工具

用法:
  install.sh [command] [options]
  sizheng-ops <command> [options]

命令:
  install             安装服务 (默认命令)
  update              平滑更新 (升级前自动 SQLite 热备份, 失败自动连同数据回滚)
  rollback            回滚到上一个保留版本
  status              查看运行状态、版本与健康检查
  logs                查看服务日志 (-n/--lines <N>, -f/--follow)
  restart             重启服务
  port <PORT>         修改监听端口并重启服务 (失败自动恢复原端口)
  setup-status        查看首次访问图形化初始化向导状态
  setup-reset         重置并重新开放图形化初始化向导 (无需重启服务)
  version             查看当前已安装版本
  uninstall           卸载服务 (默认保留 data/ 数据库; 添加 --purge-data 彻底删除)
  help                显示本帮助信息

选项:
  --port <N>          监听端口 (默认: 17890, 环境变量: SIZHENG_PORT)
  --host <ADDR>       监听地址 (默认: 0.0.0.0, 环境变量: SIZHENG_HOST)
  --version <VER>     指定发布版本 (如 v1.0.0 或 latest)
  --dir <DIR>         自定义安装目录 (环境变量: SIZHENG_DIR)
  --mirror <PREFIX>   GitHub 加速镜像前缀 (如 https://gh-proxy.com/, 环境变量: GH_PROXY)
  --local-tarball <P> 使用本地离线发布包 .tar.gz 安装/更新
  --local-bin <P>     直接使用本地编译好的 sizheng 二进制安装/更新
  --mysql-dsn <DSN>   启用 MySQL 5.7/8.0 引擎 (例: user:pass@tcp(127.0.0.1:3306)/sizheng)
  --redis-addr <ADDR> 启用 Redis 分布式会话/限流/同步引擎 (例: 127.0.0.1:6379)
  --redis-password <P> Redis 访问密码 (存入 0600 config.env)
  --redis-db <N>      Redis 数据库编号 (默认: 0)
  --db-max-open <N>   MySQL 最大连接池数 (默认: 64)
  --purge-data        仅用于 uninstall: 彻底删除数据库与备份文件
  --force             强制覆盖安装
  -y, --yes           跳过交互确认
  -n, --lines <N>     logs 显示行数 (默认: 100)
  -f, --follow        logs 持续跟踪输出
  -h, --help          显示帮助

示例:
  curl -fsSL https://raw.githubusercontent.com/HugehardJiang/sizheng/main/deploy/install.sh | sudo bash
  curl -fsSL https://gh-proxy.com/https://raw.githubusercontent.com/HugehardJiang/sizheng/main/deploy/install.sh | sudo bash -s -- --mirror https://gh-proxy.com/
  sizheng user create admin --admin
  sizheng vault add BUGOO2026 --scope all
  sizheng update --mirror https://gh-proxy.com/
  sizheng rollback
  sizheng uninstall             # 保留数据目录
  sizheng uninstall --purge-data -y
EOF
}

resolve_realpath() {
  local target="$1"
  if command -v readlink >/dev/null 2>&1 && readlink -f "$target" >/dev/null 2>&1; then
    readlink -f "$target"
  else
    printf '%s\n' "$target"
  fi
}

is_root_systemd() {
  [[ "$(id -u)" -eq 0 ]] && command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]
}

detect_arch() {
  local raw
  raw="$(uname -m)"
  case "$raw" in
    x86_64|amd64) printf 'amd64' ;;
    aarch64|arm64) printf 'arm64' ;;
    *) die "不支持的 CPU 架构: ${raw} (仅支持 amd64/arm64)" ;;
  esac
}

normalize_mirror() {
  local raw="${1:-}"
  if [[ -z "$raw" ]]; then
    printf ''
    return
  fi
  while [[ "$raw" == */ ]]; do
    raw="${raw%/}"
  done
  printf '%s/' "$raw"
}

normalize_version() {
  local raw="${1:-}"
  if [[ -z "$raw" || "$raw" == "latest" ]]; then
    printf '%s' "$raw"
    return
  fi
  if [[ "$raw" == v* ]]; then
    printf '%s' "$raw"
  else
    printf 'v%s' "$raw"
  fi
}

validate_port() {
  local port="$1"
  [[ "$port" =~ ^[0-9]+$ ]] || die "无效端口号: $port"
  ((port >= 1 && port <= 65535)) || die "端口号必须在 1-65535 之间: $port"
}

parse_args() {
  if (($# > 0)) && [[ "$1" != -* ]]; then
    case "$1" in
      install|update|uninstall|rollback|status|logs|restart|port|setup-status|setup-reset|version|help)
        COMMAND="$1"
        shift
        ;;
      *)
        die "未知命令: $1 (运行 help 查看用法)"
        ;;
    esac
  fi

  while (($# > 0)); do
    case "$1" in
      --port)
        (($# >= 2)) || die "--port 需要参数"
        CLI_PORT="$2"
        shift 2
        ;;
      --host)
        (($# >= 2)) || die "--host 需要参数"
        CLI_HOST="$2"
        shift 2
        ;;
      --version)
        (($# >= 2)) || die "--version 需要参数"
        CLI_VERSION="$2"
        shift 2
        ;;
      --dir)
        (($# >= 2)) || die "--dir 需要参数"
        CLI_DIR="$2"
        shift 2
        ;;
      --mirror)
        (($# >= 2)) || die "--mirror 需要参数"
        CLI_MIRROR="$2"
        shift 2
        ;;
      --local-tarball)
        (($# >= 2)) || die "--local-tarball 需要参数"
        CLI_LOCAL_TARBALL="$2"
        shift 2
        ;;
      --local-bin)
        (($# >= 2)) || die "--local-bin 需要参数"
        CLI_LOCAL_BIN="$2"
        shift 2
        ;;
      --mysql-dsn)
        (($# >= 2)) || die "--mysql-dsn 需要参数"
        CLI_MYSQL_DSN="$2"
        shift 2
        ;;
      --redis-addr)
        (($# >= 2)) || die "--redis-addr 需要参数"
        CLI_REDIS_ADDR="$2"
        shift 2
        ;;
      --redis-password)
        (($# >= 2)) || die "--redis-password 需要参数"
        CLI_REDIS_PASSWORD="$2"
        shift 2
        ;;
      --redis-db)
        (($# >= 2)) || die "--redis-db 需要参数"
        CLI_REDIS_DB="$2"
        shift 2
        ;;
      --db-max-open)
        (($# >= 2)) || die "--db-max-open 需要参数"
        CLI_DB_MAX_OPEN="$2"
        shift 2
        ;;
      --purge-data)
        PURGE_DATA=1
        shift
        ;;
      --force)
        FORCE=1
        shift
        ;;
      -y|--yes)
        ASSUME_YES=1
        shift
        ;;
      -n|--lines)
        (($# >= 2)) || die "--lines 需要参数"
        LOG_LINES="$2"
        shift 2
        ;;
      -f|--follow)
        LOG_FOLLOW=1
        shift
        ;;
      -h|--help)
        COMMAND="help"
        shift
        ;;
      *)
        if [[ "$COMMAND" == "port" && -z "$ARG_PORT_POS" && "$1" != -* ]]; then
          ARG_PORT_POS="$1"
          shift
        else
          die "未知参数: $1 (运行 help 查看用法)"
        fi
        ;;
    esac
  done
}

detect_layout() {
  if is_root_systemd; then
    USE_SYSTEMD=1
  else
    USE_SYSTEMD=0
  fi

  if [[ -n "$CLI_DIR" ]]; then
    INSTALL_DIR="${CLI_DIR%/}"
  elif [[ -n "${SIZHENG_DIR:-}" ]]; then
    INSTALL_DIR="${SIZHENG_DIR%/}"
  elif ((USE_SYSTEMD == 1)); then
    INSTALL_DIR="/opt/${APP_NAME}"
  else
    INSTALL_DIR="${HOME}/.local/share/${APP_NAME}"
  fi

  if ((USE_SYSTEMD == 1)); then
    CLI_LINK="/usr/local/bin/sizheng"
    OPS_LINK="/usr/local/bin/sizheng-ops"
    ADMIN_SOCK="/run/${APP_NAME}/admin.sock"
  else
    CLI_LINK="${HOME}/.local/bin/sizheng"
    OPS_LINK="${HOME}/.local/bin/sizheng-ops"
    ADMIN_SOCK="${INSTALL_DIR}/run/admin.sock"
  fi

  CONFIG_FILE="${INSTALL_DIR}/config.env"
  DATA_DIR="${INSTALL_DIR}/data"
  DB_PATH="${DATA_DIR}/sizheng.db"
  BACKUPS_DIR="${DATA_DIR}/backups"
  CURRENT_LINK="${INSTALL_DIR}/current"
  RELEASES_DIR="${INSTALL_DIR}/releases"
  OPS_SCRIPT="${INSTALL_DIR}/bin/sizheng-ops"
  PID_FILE="${INSTALL_DIR}/run/${APP_NAME}.pid"
  LOG_FILE="${INSTALL_DIR}/logs/${APP_NAME}.log"
}

sh_quote() {
  local v="${1:-}"
  v="${v//\'/\'\\\'\'}"
  printf "'%s'" "$v"
}

load_config() {
  CFG_PORT=""
  CFG_HOST=""
  CFG_REPO=""
  CFG_GH_PROXY=""
  CFG_MYSQL_DSN=""
  CFG_REDIS_ADDR=""
  CFG_REDIS_PASSWORD=""
  CFG_REDIS_DB=""
  CFG_DB_MAX_OPEN=""
  CFG_SETUP_LOCKED=""
  CFG_SETUP_TOKEN=""
  CFG_ALLOWED_ORIGINS=""

  if [[ -f "$CONFIG_FILE" ]]; then
    while IFS='=' read -r key val; do
      key="${key#"${key%%[![:space:]]*}"}"
      [[ -z "$key" || "$key" == \#* ]] && continue
      val="${val%$'\r'}"
      if [[ "$val" == \'*\' && ${#val} -ge 2 ]]; then
        val="${val#\'}"
        val="${val%\'}"
        val="${val//\'\\\'\'/\'}"
      elif [[ "$val" == \"*\" && ${#val} -ge 2 ]]; then
        val="${val#\"}"
        val="${val%\"}"
      fi
      case "$key" in
        PORT) CFG_PORT="$val" ;;
        HOST) CFG_HOST="$val" ;;
        REPO) CFG_REPO="$val" ;;
        GH_PROXY) CFG_GH_PROXY="$val" ;;
        SIZHENG_MYSQL_DSN) CFG_MYSQL_DSN="$val" ;;
        SIZHENG_REDIS_ADDR) CFG_REDIS_ADDR="$val" ;;
        SIZHENG_REDIS_PASSWORD) CFG_REDIS_PASSWORD="$val" ;;
        SIZHENG_REDIS_DB) CFG_REDIS_DB="$val" ;;
        SIZHENG_DB_MAX_OPEN) CFG_DB_MAX_OPEN="$val" ;;
        SIZHENG_SETUP_LOCKED) CFG_SETUP_LOCKED="$val" ;;
        SIZHENG_SETUP_TOKEN) CFG_SETUP_TOKEN="$val" ;;
        SIZHENG_ALLOWED_ORIGINS) CFG_ALLOWED_ORIGINS="$val" ;;
      esac
    done < "$CONFIG_FILE"
  fi

  if [[ "$COMMAND" == "install" ]]; then
    PORT="${CLI_PORT:-${SIZHENG_PORT:-${CFG_PORT:-$DEFAULT_PORT}}}"
    HOST="${CLI_HOST:-${SIZHENG_HOST:-${CFG_HOST:-$DEFAULT_HOST}}}"
    REPO="${CFG_REPO:-$REPO_DEFAULT}"
    GH_PROXY="$(normalize_mirror "${CLI_MIRROR:-${GH_PROXY:-${CFG_GH_PROXY:-}}}")"
    MYSQL_DSN="${CLI_MYSQL_DSN:-${SIZHENG_MYSQL_DSN:-${CFG_MYSQL_DSN:-}}}"
    REDIS_ADDR="${CLI_REDIS_ADDR:-${SIZHENG_REDIS_ADDR:-${CFG_REDIS_ADDR:-}}}"
    REDIS_PASSWORD="${CLI_REDIS_PASSWORD:-${SIZHENG_REDIS_PASSWORD:-${CFG_REDIS_PASSWORD:-}}}"
    REDIS_DB="${CLI_REDIS_DB:-${SIZHENG_REDIS_DB:-${CFG_REDIS_DB:-0}}}"
    DB_MAX_OPEN="${CLI_DB_MAX_OPEN:-${SIZHENG_DB_MAX_OPEN:-${CFG_DB_MAX_OPEN:-64}}}"
    ALLOWED_ORIGINS="${SIZHENG_ALLOWED_ORIGINS:-${CFG_ALLOWED_ORIGINS:-}}"
    if [[ -n "$CFG_SETUP_LOCKED" ]]; then
      SETUP_LOCKED="$CFG_SETUP_LOCKED"
    elif [[ -n "$MYSQL_DSN" ]]; then
      SETUP_LOCKED="1"
    else
      SETUP_LOCKED="0"
    fi
    SETUP_TOKEN="${SIZHENG_SETUP_TOKEN:-${CFG_SETUP_TOKEN:-}}"
    if [[ "$SETUP_LOCKED" == "0" && -z "$SETUP_TOKEN" ]]; then
      if command -v openssl >/dev/null 2>&1; then
        SETUP_TOKEN="$(openssl rand -hex 8 | tr '[:lower:]' '[:upper:]')"
      elif [[ -r /dev/urandom ]]; then
        SETUP_TOKEN="$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n' | tr '[:lower:]' '[:upper:]')"
      fi
    fi
  else
    PORT="${CLI_PORT:-${CFG_PORT:-${SIZHENG_PORT:-$DEFAULT_PORT}}}"
    HOST="${CLI_HOST:-${CFG_HOST:-${SIZHENG_HOST:-$DEFAULT_HOST}}}"
    REPO="${CFG_REPO:-$REPO_DEFAULT}"
    GH_PROXY="$(normalize_mirror "${CLI_MIRROR:-${CFG_GH_PROXY:-${GH_PROXY:-}}}")"
    MYSQL_DSN="${CLI_MYSQL_DSN:-${CFG_MYSQL_DSN:-${SIZHENG_MYSQL_DSN:-}}}"
    REDIS_ADDR="${CLI_REDIS_ADDR:-${CFG_REDIS_ADDR:-${SIZHENG_REDIS_ADDR:-}}}"
    REDIS_PASSWORD="${CLI_REDIS_PASSWORD:-${CFG_REDIS_PASSWORD:-${SIZHENG_REDIS_PASSWORD:-}}}"
    REDIS_DB="${CLI_REDIS_DB:-${CFG_REDIS_DB:-${SIZHENG_REDIS_DB:-0}}}"
    DB_MAX_OPEN="${CLI_DB_MAX_OPEN:-${CFG_DB_MAX_OPEN:-${SIZHENG_DB_MAX_OPEN:-64}}}"
    ALLOWED_ORIGINS="${CFG_ALLOWED_ORIGINS:-${SIZHENG_ALLOWED_ORIGINS:-}}"
    SETUP_LOCKED="${CFG_SETUP_LOCKED:-1}"
    SETUP_TOKEN="${CFG_SETUP_TOKEN:-${SIZHENG_SETUP_TOKEN:-}}"
  fi

  validate_port "$PORT"
}

save_config() {
  mkdir -p "$INSTALL_DIR" "$DATA_DIR" "$BACKUPS_DIR"
  local tmp_cfg="${CONFIG_FILE}.tmp.$$"
  (
    umask 077
    cat > "$tmp_cfg" <<EOF
PORT=${PORT}
HOST=${HOST}
REPO=${REPO}
GH_PROXY=$(sh_quote "$GH_PROXY")
SIZHENG_DIR=$(sh_quote "$INSTALL_DIR")
SIZHENG_CONFIG_FILE=$(sh_quote "$CONFIG_FILE")
SIZHENG_DB=$(sh_quote "$DB_PATH")
SIZHENG_DATA_DIR=$(sh_quote "${CURRENT_LINK}/built")
SIZHENG_WEB_DIR=$(sh_quote "${CURRENT_LINK}/web")
SIZHENG_ADMIN_SOCK=$(sh_quote "$ADMIN_SOCK")
SIZHENG_MYSQL_DSN=$(sh_quote "$MYSQL_DSN")
SIZHENG_REDIS_ADDR=$(sh_quote "$REDIS_ADDR")
SIZHENG_REDIS_PASSWORD=$(sh_quote "$REDIS_PASSWORD")
SIZHENG_REDIS_DB=${REDIS_DB}
SIZHENG_DB_MAX_OPEN=${DB_MAX_OPEN}
SIZHENG_ALLOWED_ORIGINS=$(sh_quote "$ALLOWED_ORIGINS")
SIZHENG_SETUP_LOCKED=${SETUP_LOCKED}
SIZHENG_SETUP_TOKEN=$(sh_quote "${SETUP_TOKEN:-}")
EOF
  )
  chmod 600 "$tmp_cfg"
  mv -f "$tmp_cfg" "$CONFIG_FILE"
}

http_download() {
  local url="$1"
  local dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --connect-timeout 15 -o "$dest" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    die "需要 curl 或 wget 以下载发布包。"
  fi
}

resolve_latest_version() {
  local latest_url="${GH_PROXY}https://github.com/${REPO}/releases/latest"
  local effective=""
  local tag=""

  if command -v curl >/dev/null 2>&1; then
    effective="$(curl -fsSLI --connect-timeout 15 -o /dev/null -w '%{url_effective}' "$latest_url" 2>/dev/null || true)"
    if [[ "$effective" == */releases/tag/* ]]; then
      tag="${effective##*/releases/tag/}"
      tag="${tag%%\?*}"
    fi
  fi

  if [[ -z "$tag" ]]; then
    local api_url="https://api.github.com/repos/${REPO}/releases/latest"
    local json_tmp="${TMP_DIR}/latest.json"
    if http_download "$api_url" "$json_tmp" 2>/dev/null; then
      tag="$(sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$json_tmp" | head -n 1 || true)"
    fi
  fi

  [[ -n "$tag" ]] || die "无法获取 ${REPO} 最新版本号，请检查网络或使用 --version / --mirror 指定。"
  normalize_version "$tag"
}

sha256_verify() {
  local file_path="$1"
  local expected_hex="$2"
  local actual_hex=""

  if command -v sha256sum >/dev/null 2>&1; then
    actual_hex="$(sha256sum "$file_path" | awk '{print $1}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual_hex="$(shasum -a 256 "$file_path" | awk '{print $1}')"
  else
    die "缺少 sha256sum 或 shasum，无法校验文件完整性。"
  fi

  [[ "${actual_hex,,}" == "${expected_hex,,}" ]]
}

check_healthz() {
  local check_port="$1"
  local url="http://127.0.0.1:${check_port}/healthz"
  local body=""

  if command -v curl >/dev/null 2>&1; then
    body="$(curl -fsS --max-time 2 "$url" 2>/dev/null || true)"
  elif command -v wget >/dev/null 2>&1; then
    body="$(wget -qO- --timeout=2 "$url" 2>/dev/null || true)"
  fi

  [[ "$body" == *'"status"'*'"ok"'* ]]
}

is_daemon_running() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid=""
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  if [[ -r "/proc/${pid}/cmdline" ]]; then
    tr '\0' ' ' < "/proc/${pid}/cmdline" 2>/dev/null | grep -q "sizheng" || return 1
  fi
  return 0
}

stop_daemon() {
  [[ -f "$PID_FILE" ]] || return 0
  local pid=""
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid" 2>/dev/null || true
    local i=0
    while kill -0 "$pid" 2>/dev/null && ((i < 30)); do
      sleep 0.2
      ((i += 1))
    done
    if kill -0 "$pid" 2>/dev/null; then
      kill -KILL "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$PID_FILE"
}

write_systemd_unit() {
  cat > "$SYSTEMD_UNIT" <<EOF
[Unit]
Description=Buugoo SiZheng Exam Prep Unified Service
After=network.target

[Service]
Type=simple
EnvironmentFile=${CONFIG_FILE}
WorkingDirectory=${INSTALL_DIR}
RuntimeDirectory=${APP_NAME}
RuntimeDirectoryMode=0750
ExecStart=${CURRENT_LINK}/sizheng serve --host \${HOST} --port \${PORT} --db \${SIZHENG_DB} --data-dir ${CURRENT_LINK}/built --web-dir ${CURRENT_LINK}/web --admin-sock \${SIZHENG_ADMIN_SOCK} --config ${CONFIG_FILE}
LimitNOFILE=65536
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
  chmod 644 "$SYSTEMD_UNIT"
  systemctl daemon-reload
  systemctl enable "${APP_NAME}.service" >/dev/null 2>&1 || true
}

start_or_restart_service() {
  mkdir -p "$DATA_DIR" "$BACKUPS_DIR" "${INSTALL_DIR}/run" "${INSTALL_DIR}/logs"
  if ((USE_SYSTEMD == 1)); then
    write_systemd_unit
    systemctl restart "${APP_NAME}.service"
  else
    stop_daemon
    (
      set -a
      # shellcheck disable=SC1090
      [[ -f "$CONFIG_FILE" ]] && source "$CONFIG_FILE"
      set +a
      nohup "${CURRENT_LINK}/sizheng" serve \
        --host "$HOST" \
        --port "$PORT" \
        --db "$DB_PATH" \
        --data-dir "${CURRENT_LINK}/built" \
        --web-dir "${CURRENT_LINK}/web" \
        --admin-sock "$ADMIN_SOCK" \
        --config "$CONFIG_FILE" \
        </dev/null >>"$LOG_FILE" 2>&1 &
      printf '%s\n' "$!" > "$PID_FILE"
    )
  fi
}

wait_for_healthy() {
  local attempts=60
  local i=0
  while ((i < attempts)); do
    if ((USE_SYSTEMD == 0)) && ! is_daemon_running; then
      return 1
    fi
    if check_healthz "$PORT"; then
      return 0
    fi
    sleep 0.5
    ((i += 1))
  done
  return 1
}

flip_current_symlink() {
  local target_dir="$1"
  ln -sfn "$target_dir" "${CURRENT_LINK}.tmp"
  mv -Tf "${CURRENT_LINK}.tmp" "$CURRENT_LINK"
}

snapshot_database() {
  local label="$1"
  if [[ -n "${MYSQL_DSN:-}" ]]; then
    log_info "当前使用 MySQL 外部数据库，跳过本地 SQLite VACUUM INTO 快照（请使用 mysqldump 定期备份）。" >&2
    printf ''
    return 0
  fi
  if [[ ! -f "$DB_PATH" ]]; then
    printf ''
    return 0
  fi
  local db_size=0
  db_size="$(stat -c%s "$DB_PATH" 2>/dev/null || wc -c < "$DB_PATH" 2>/dev/null || echo 0)"
  if ((db_size > 2147483648)); then
    log_warn "SQLite 数据库体积超过 2 GiB (${db_size} B)，为避免升级长时间阻塞已跳过自动 VACUUM INTO 快照；建议迁移至 MySQL 或手动备份。" >&2
    printf ''
    return 0
  fi
  mkdir -p "$BACKUPS_DIR"
  local snap_path="${BACKUPS_DIR}/pre-${label}-$(date +%Y%m%d%H%M%S).db"
  if [[ -x "${CURRENT_LINK}/sizheng" ]]; then
    if "${CURRENT_LINK}/sizheng" backup "$snap_path" --db "$DB_PATH" >/dev/null 2>&1; then
      printf '%s' "$snap_path"
      return 0
    fi
  fi
  cp -f "$DB_PATH" "$snap_path"
  printf '%s' "$snap_path"
}

restore_database_snapshot() {
  local snap_path="$1"
  [[ -n "$snap_path" && -f "$snap_path" ]] || return 0
  log_warn "正在恢复升级前数据库快照: ${snap_path}"
  if ((USE_SYSTEMD == 1)); then
    systemctl stop "${APP_NAME}.service" 2>/dev/null || true
  else
    stop_daemon
  fi
  rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"
  cp -f "$snap_path" "$DB_PATH"
}

prune_old_releases() {
  local keep_a="${1:-}"
  local keep_b="${2:-}"
  local -a dirs=()
  while IFS= read -r d; do
    [[ -n "$d" ]] && dirs+=("$d")
  done < <(ls -1dt "${RELEASES_DIR}"/*/ 2>/dev/null | sed 's:/*$::' || true)

  local kept=0
  local d=""
  for d in "${dirs[@]}"; do
    if [[ "$d" == "$keep_a" || "$d" == "$keep_b" ]]; then
      ((kept += 1))
      continue
    fi
    if ((kept < 2)); then
      ((kept += 1))
      continue
    fi
    rm -rf "$d"
  done
}

installed_version() {
  if [[ -f "${CURRENT_LINK}/VERSION" ]]; then
    tr -d '[:space:]' < "${CURRENT_LINK}/VERSION"
  else
    printf 'unknown'
  fi
}

install_cli_links() {
  mkdir -p "${INSTALL_DIR}/bin"
  local source_script=""
  if [[ -f "${CURRENT_LINK}/deploy/install.sh" ]]; then
    source_script="${CURRENT_LINK}/deploy/install.sh"
  elif [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
    source_script="${BASH_SOURCE[0]}"
  fi
  if [[ -n "$source_script" ]]; then
    local real_src real_dst
    real_src="$(resolve_realpath "$source_script")"
    real_dst="$(resolve_realpath "$OPS_SCRIPT")"
    if [[ "$real_src" != "$real_dst" ]]; then
      cp -f "$source_script" "${OPS_SCRIPT}.tmp.$$"
      chmod 755 "${OPS_SCRIPT}.tmp.$$"
      mv -f "${OPS_SCRIPT}.tmp.$$" "$OPS_SCRIPT"
    fi
  fi
  [[ -f "$OPS_SCRIPT" ]] && chmod 755 "$OPS_SCRIPT"

  # Install thin CLI wrapper so `sizheng user/vault/backup` automatically loads config.env (SIZHENG_DB, SIZHENG_ADMIN_SOCK).
  local wrapper_script="${INSTALL_DIR}/bin/sizheng"
  local tmp_wrap="${wrapper_script}.tmp.$$"
  cat > "$tmp_wrap" <<EOF
#!/usr/bin/env bash
set -euo pipefail
if [[ -f "${CONFIG_FILE}" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "${CONFIG_FILE}"
  set +a
fi
exec "${CURRENT_LINK}/sizheng" "\$@"
EOF
  chmod 755 "$tmp_wrap"
  mv -f "$tmp_wrap" "$wrapper_script"

  if [[ -n "$CLI_LINK" ]]; then
    mkdir -p "$(dirname "$CLI_LINK")"
    ln -sfn "$wrapper_script" "$CLI_LINK"
  fi
  if [[ -n "$OPS_LINK" && -f "$OPS_SCRIPT" ]]; then
    mkdir -p "$(dirname "$OPS_LINK")"
    ln -sfn "$OPS_SCRIPT" "$OPS_LINK"
  fi
}

print_success_summary() {
  local action_label="$1"
  local ver=""
  ver="$(installed_version)"

  echo ""
  echo "=========================================="
  echo "  布谷思政通 (sizheng) ${action_label}成功 (${ver})"
  echo "=========================================="
  echo "安装目录: ${INSTALL_DIR}"
  echo "数据目录: ${DATA_DIR}"
  if ((USE_SYSTEMD == 1)); then
    echo "运行模式: systemd (${APP_NAME}.service)"
  else
    echo "运行模式: 用户态后台进程 (PID: $(cat "$PID_FILE" 2>/dev/null || echo '-'))"
  fi
  echo "健康检查: http://127.0.0.1:${PORT}/healthz"
  if [[ "${SETUP_LOCKED:-1}" == "0" ]]; then
    echo ""
    echo "首次访问 http://<服务器IP>:${PORT} 将自动弹出图形化初始化向导，保存后自动锁定；"
    if [[ -n "${SETUP_TOKEN:-}" ]]; then
      echo "一次性初始化凭证 (Setup Token): ${SETUP_TOKEN}"
    fi
    echo "后续可执行 sizheng setup status 查看状态，或 sizheng setup reset 重新开放向导。"
  fi
  echo ""
  echo "常用管理命令:"
  echo "  sizheng setup reset                   重新开放图形化初始化向导 (零停机热生效)"
  echo "  sizheng user create <name> --admin    创建管理员账号 (仅 CLI 可提权)"
  echo "  sizheng vault add <code> --scope all  添加冲刺资料口令"
  echo "  sizheng backup /path/to/backup.db     在线热备份 SQLite 数据库"
  echo "  sizheng status | logs | port <N>      运维状态与端口管理"
  echo "  sizheng update | rollback | uninstall 升级、回滚与卸载"
  echo "=========================================="
}

locate_payload_root() {
  local extract_dir="$1"
  if [[ -f "${extract_dir}/sizheng" ]]; then
    printf '%s' "$extract_dir"
    return
  fi
  local sub=""
  local count=0
  for entry in "$extract_dir"/*; do
    [[ -d "$entry" ]] || continue
    ((count += 1))
    sub="$entry"
  done
  if ((count == 1)) && [[ -f "${sub}/sizheng" ]]; then
    printf '%s' "$sub"
    return
  fi
  die "安装包结构无效: 未找到 sizheng 二进制文件"
}

deploy_release() {
  local mode="$1" # install | update
  TMP_DIR="$(mktemp -d)"
  local extract_dir="${TMP_DIR}/extract"
  mkdir -p "$extract_dir"

  local target_ver=""
  local payload_root=""

  if [[ -n "$CLI_LOCAL_BIN" ]]; then
    [[ -f "$CLI_LOCAL_BIN" ]] || die "本地二进制不存在: $CLI_LOCAL_BIN"
    cp -f "$CLI_LOCAL_BIN" "${extract_dir}/sizheng"
    chmod 755 "${extract_dir}/sizheng"
    payload_root="$extract_dir"
    target_ver="${CLI_VERSION:-vlocal-$(date +%Y%m%d%H%M%S)}"
    target_ver="$(normalize_version "$target_ver")"
  elif [[ -n "$CLI_LOCAL_TARBALL" ]]; then
    [[ -f "$CLI_LOCAL_TARBALL" ]] || die "本地离线包不存在: $CLI_LOCAL_TARBALL"
    tar -xzf "$CLI_LOCAL_TARBALL" -C "$extract_dir"
    payload_root="$(locate_payload_root "$extract_dir")"
    if [[ -n "$CLI_VERSION" && "$CLI_VERSION" != "latest" ]]; then
      target_ver="$(normalize_version "$CLI_VERSION")"
    elif [[ -f "${payload_root}/VERSION" ]]; then
      target_ver="$(normalize_version "$(tr -d '[:space:]' < "${payload_root}/VERSION")")"
    else
      target_ver="vlocal-$(date +%Y%m%d%H%M%S)"
    fi
  else
    local arch
    arch="$(detect_arch)"
    if [[ -z "$CLI_VERSION" || "$CLI_VERSION" == "latest" ]]; then
      log_info "正在查询最新版本 (${REPO})..."
      target_ver="$(resolve_latest_version)"
    else
      target_ver="$(normalize_version "$CLI_VERSION")"
    fi

    local asset_name="${APP_NAME}-linux-${arch}-${target_ver}.tar.gz"
    local base_dl="${GH_PROXY}https://github.com/${REPO}/releases/download/${target_ver}"
    local tarball_path="${TMP_DIR}/${asset_name}"
    local sums_path="${TMP_DIR}/SHA256SUMS.txt"

    log_info "正在下载 ${asset_name}..."
    http_download "${base_dl}/${asset_name}" "$tarball_path"
    log_info "正在下载 SHA256SUMS.txt 校验完整性..."
    http_download "${base_dl}/SHA256SUMS.txt" "$sums_path"

    local expected_sha=""
    expected_sha="$(awk -v f="$asset_name" '$2 == f || $2 == ("*" f) {print $1; exit}' "$sums_path")"
    [[ -n "$expected_sha" ]] || die "SHA256SUMS.txt 中未找到 ${asset_name} 的校验记录"
    sha256_verify "$tarball_path" "$expected_sha" || die "SHA256 校验失败，已中止安装！"
    log_info "SHA256 校验通过。"

    tar -xzf "$tarball_path" -C "$extract_dir"
    payload_root="$(locate_payload_root "$extract_dir")"
  fi

  mkdir -p "$RELEASES_DIR" "$DATA_DIR" "$BACKUPS_DIR" "${INSTALL_DIR}/bin" "${INSTALL_DIR}/logs" "${INSTALL_DIR}/run"

  local prev_target=""
  if [[ -L "$CURRENT_LINK" || -d "$CURRENT_LINK" ]]; then
    prev_target="$(resolve_realpath "$CURRENT_LINK")"
  fi

  local db_snapshot=""
  if [[ "$mode" == "update" ]]; then
    db_snapshot="$(snapshot_database "update")"
    if [[ -n "$db_snapshot" ]]; then
      log_info "已创建升级前数据库热快照: ${db_snapshot}"
    fi
  fi

  local release_dir="${RELEASES_DIR}/${target_ver}"
  if [[ -e "$release_dir" ]]; then
    if [[ "$release_dir" == "$prev_target" ]]; then
      release_dir="${RELEASES_DIR}/${target_ver}-$(date +%Y%m%d%H%M%S)"
    else
      rm -rf "$release_dir"
    fi
  fi

  mkdir -p "$release_dir"
  cp -a "${payload_root}/." "$release_dir/"
  chmod 755 "${release_dir}/sizheng"
  if [[ ! -f "${release_dir}/VERSION" ]]; then
    printf '%s\n' "$target_ver" > "${release_dir}/VERSION"
  fi

  save_config
  flip_current_symlink "$release_dir"
  install_cli_links

  log_info "正在启动服务 (端口: ${PORT})..."
  start_or_restart_service

  if wait_for_healthy; then
    prune_old_releases "$release_dir" "$prev_target"
    if [[ "$mode" == "update" ]]; then
      print_success_summary "更新"
    else
      print_success_summary "安装"
    fi
    return 0
  fi

  log_err "健康检查失败: http://127.0.0.1:${PORT}/healthz 未在预期时间内返回 200 OK。"
  if ((USE_SYSTEMD == 1)); then
    journalctl -u "${APP_NAME}.service" -n 20 --no-pager >&2 || true
  elif [[ -f "$LOG_FILE" ]]; then
    tail -n 20 "$LOG_FILE" >&2 || true
  fi

  if [[ -n "$prev_target" && -d "$prev_target" ]]; then
    log_warn "正在自动回滚到上一版本 (${prev_target})..."
    flip_current_symlink "$prev_target"
    if [[ -n "$db_snapshot" ]]; then
      restore_database_snapshot "$db_snapshot"
    fi
    start_or_restart_service
    if wait_for_healthy; then
      log_warn "已成功自动回滚至上一版本并恢复数据库快照。"
    else
      log_err "自动回滚后服务仍未就绪，请检查日志。"
    fi
    rm -rf "$release_dir"
  fi
  exit 1
}

cmd_install() {
  if [[ -L "$CURRENT_LINK" && -d "$CURRENT_LINK" && "$FORCE" -eq 0 ]]; then
    die "检测到已安装在 ${INSTALL_DIR} (当前版本: $(installed_version))。如需更新请运行 update，或添加 --force 覆盖安装。"
  fi
  deploy_release "install"
}

cmd_update() {
  [[ -L "$CURRENT_LINK" && -d "$CURRENT_LINK" ]] || die "未检测到现有安装 (${INSTALL_DIR})，请先执行 install。"
  deploy_release "update"
}

cmd_rollback() {
  [[ -L "$CURRENT_LINK" && -d "$CURRENT_LINK" ]] || die "未检测到现有安装 (${INSTALL_DIR})。"
  local cur_target=""
  cur_target="$(resolve_realpath "$CURRENT_LINK")"

  local prev_candidate=""
  local d=""
  while IFS= read -r d; do
    [[ -n "$d" && "$d" != "$cur_target" && -x "${d}/sizheng" ]] || continue
    prev_candidate="$d"
    break
  done < <(ls -1dt "${RELEASES_DIR}"/*/ 2>/dev/null | sed 's:/*$::' || true)

  [[ -n "$prev_candidate" ]] || die "没有可回滚的历史版本 (仅保留最近 2 个版本)。"

  log_info "正在回滚: ${cur_target##*/} -> ${prev_candidate##*/}"
  flip_current_symlink "$prev_candidate"
  start_or_restart_service

  if wait_for_healthy; then
    print_success_summary "回滚"
  else
    log_err "回滚版本健康检查失败，恢复原版本..."
    flip_current_symlink "$cur_target"
    start_or_restart_service
    exit 1
  fi
}

cmd_status() {
  if [[ ! -L "$CURRENT_LINK" || ! -d "$CURRENT_LINK" ]]; then
    echo "状态: 未安装 (${INSTALL_DIR})"
    return 1
  fi
  echo "应用名称: ${APP_NAME}"
  echo "安装目录: ${INSTALL_DIR}"
  echo "数据目录: ${DATA_DIR}"
  echo "当前版本: $(installed_version)"
  echo "监听地址: ${HOST}:${PORT}"
  if [[ -n "${MYSQL_DSN:-}" ]]; then
    echo "存储引擎: MySQL (DSN 已隐藏)"
  else
    echo "存储引擎: SQLite WAL (${DB_PATH})"
  fi
  if [[ -n "${REDIS_ADDR:-}" ]]; then
    echo "缓存引擎: Redis (${REDIS_ADDR}, db=${REDIS_DB:-0})"
  else
    echo "缓存引擎: In-Memory"
  fi
  if ((USE_SYSTEMD == 1)); then
    echo "运行模式: systemd ($(systemctl is-active "${APP_NAME}.service" 2>/dev/null || true))"
  elif is_daemon_running; then
    echo "运行模式: user-daemon (running, PID=$(cat "$PID_FILE"))"
  else
    echo "运行模式: user-daemon (stopped)"
  fi
  if check_healthz "$PORT"; then
    echo "健康检查: OK (http://127.0.0.1:${PORT}/healthz)"
  else
    echo "健康检查: FAILED (http://127.0.0.1:${PORT}/healthz)"
    return 1
  fi
}

cmd_logs() {
  if ((USE_SYSTEMD == 1)); then
    if ((LOG_FOLLOW == 1)); then
      journalctl -u "${APP_NAME}.service" -n "$LOG_LINES" -f
    else
      journalctl -u "${APP_NAME}.service" -n "$LOG_LINES" --no-pager
    fi
  else
    [[ -f "$LOG_FILE" ]] || die "日志文件不存在: $LOG_FILE"
    if ((LOG_FOLLOW == 1)); then
      tail -n "$LOG_LINES" -f "$LOG_FILE"
    else
      tail -n "$LOG_LINES" "$LOG_FILE"
    fi
  fi
}

cmd_restart() {
  [[ -L "$CURRENT_LINK" && -d "$CURRENT_LINK" ]] || die "未检测到现有安装 (${INSTALL_DIR})。"
  start_or_restart_service
  wait_for_healthy || die "重启后健康检查失败。"
  log_info "服务重启成功 (http://127.0.0.1:${PORT}/healthz)。"
}

cmd_port() {
  [[ -L "$CURRENT_LINK" && -d "$CURRENT_LINK" ]] || die "未检测到现有安装 (${INSTALL_DIR})。"
  local new_port="${ARG_PORT_POS:-${CLI_PORT:-}}"
  [[ -n "$new_port" ]] || die "请指定端口号，例如: sizheng port 8080"
  validate_port "$new_port"

  local old_port="$PORT"
  PORT="$new_port"
  save_config
  log_info "端口已修改: ${old_port} -> ${PORT}，正在重启服务..."
  start_or_restart_service

  if wait_for_healthy; then
    print_success_summary "端口修改"
  else
    log_err "新端口 ${PORT} 健康检查失败，正在恢复原端口 ${old_port}..."
    PORT="$old_port"
    save_config
    start_or_restart_service
    wait_for_healthy || true
    exit 1
  fi
}

cmd_version() {
  if [[ -L "$CURRENT_LINK" && -d "$CURRENT_LINK" ]]; then
    installed_version
    echo ""
  else
    echo "not installed"
    return 1
  fi
}

cmd_setup_status() {
  [[ -x "${CURRENT_LINK}/sizheng" ]] || die "未检测到现有安装 (${INSTALL_DIR})。"
  "${CURRENT_LINK}/sizheng" setup status --config "$CONFIG_FILE"
}

cmd_setup_reset() {
  [[ -x "${CURRENT_LINK}/sizheng" ]] || die "未检测到现有安装 (${INSTALL_DIR})。"
  "${CURRENT_LINK}/sizheng" setup reset --config "$CONFIG_FILE" --admin-sock "$ADMIN_SOCK" -y
}

cmd_uninstall() {
  local warn_msg="将保留数据目录 ${DATA_DIR}"
  if ((PURGE_DATA == 1)); then
    warn_msg="警告: --purge-data 已启用，将永久删除数据库与备份 (${DATA_DIR})！"
  fi
  if ((PURGE_DATA == 1)) && ((ASSUME_YES == 0)) && [[ ! -t 0 ]]; then
    die "非交互模式下使用 --purge-data 必须同时显式传入 -y/--yes 确认，防止误删数据库！"
  fi
  if ((ASSUME_YES == 0)) && [[ -t 0 ]]; then
    printf '确认卸载 %s (%s) 吗？(%s) [y/N]: ' "$APP_NAME" "$INSTALL_DIR" "$warn_msg"
    local reply=""
    read -r reply
    case "$reply" in
      y|Y|yes|YES) ;;
      *)
        echo "已取消卸载。"
        return 0
        ;;
    esac
  fi

  if ((USE_SYSTEMD == 1)); then
    systemctl stop "${APP_NAME}.service" 2>/dev/null || true
    systemctl disable "${APP_NAME}.service" 2>/dev/null || true
    if [[ -f "$SYSTEMD_UNIT" ]]; then
      rm -f "$SYSTEMD_UNIT"
      systemctl daemon-reload 2>/dev/null || true
    fi
  else
    stop_daemon
  fi

  [[ -n "$CLI_LINK" && -L "$CLI_LINK" ]] && rm -f "$CLI_LINK"
  [[ -n "$OPS_LINK" && -L "$OPS_LINK" ]] && rm -f "$OPS_LINK"

  if ((PURGE_DATA == 1)); then
    rm -rf "$INSTALL_DIR"
    echo "已彻底卸载 ${APP_NAME} 并清除所有数据 (${INSTALL_DIR})。"
  else
    rm -rf "$RELEASES_DIR" "$CURRENT_LINK" "${INSTALL_DIR}/bin" "${INSTALL_DIR}/run" "${INSTALL_DIR}/logs" "$CONFIG_FILE"
    echo "已卸载 ${APP_NAME} 程序与服务；用户数据已安全保留于 ${DATA_DIR}。"
    echo "如需连同数据一起删除，请使用 --purge-data 或手动删除 ${DATA_DIR}。"
  fi
}

main() {
  parse_args "$@"
  if [[ "$COMMAND" == "help" ]]; then
    usage
    return 0
  fi

  detect_layout
  load_config

  case "$COMMAND" in
    install) cmd_install ;;
    update) cmd_update ;;
    rollback) cmd_rollback ;;
    status) cmd_status ;;
    logs) cmd_logs ;;
    restart) cmd_restart ;;
    port) cmd_port ;;
    setup-status) cmd_setup_status ;;
    setup-reset) cmd_setup_reset ;;
    version) cmd_version ;;
    uninstall) cmd_uninstall ;;
    *) die "未知命令: $COMMAND" ;;
  esac
}

{
  main "$@"
  exit $?
}
