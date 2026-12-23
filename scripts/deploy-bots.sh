#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:-all}"
ACTION="${2:-status}"
MODE="auto"

shift $(( $# > 0 ? 1 : 0 )) || true
shift $(( $# > 0 ? 1 : 0 )) || true

while [ $# -gt 0 ]; do
  case "$1" in
    --mode)
      if [ $# -lt 2 ]; then
        echo "Missing value after --mode (expected auto, docker, or local)." >&2
        exit 2
      fi
      MODE="$2"
      shift 2
      ;;
    --mode=*)
      MODE="${1#--mode=}"
      shift
      ;;
    *)
      echo "Unknown argument: $1" >&2
      echo "Usage: deploy-bots.sh <grokbot|muse|all> <deploy|start|stop|status> [--mode <auto|docker|local>]" >&2
      exit 2
      ;;
  esac
done

case "$TARGET" in
  grokbot|muse|all) ;;
  *) echo "Invalid target '$TARGET'. Expected one of: grokbot, muse, all." >&2; exit 2 ;;
esac

case "$ACTION" in
  deploy|start|stop|status) ;;
  *) echo "Invalid action '$ACTION'. Expected one of: deploy, start, stop, status." >&2; exit 2 ;;
esac

case "$MODE" in
  auto|docker|local) ;;
  *) echo "Invalid mode '$MODE'. Expected one of: auto, docker, local." >&2; exit 2 ;;
esac

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$PROJECT_ROOT/compose.bots.yaml"
PID_DIR="$PROJECT_ROOT/data/chat/bots"

docker_available() {
  command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1
}

bot_port() {
  local bot="$1"
  if [ "$bot" = "grokbot" ]; then
    echo "${GROKBOT_PORT:-18782}"
  else
    echo "${MUSE_PORT:-18783}"
  fi
}

bot_script() {
  local bot="$1"
  echo "$PROJECT_ROOT/services/$bot/server.mjs"
}

probe_health() {
  local port="$1"
  local expected_bot="$2"
  HEALTH_URL="http://127.0.0.1:${port}/health" EXPECTED_BOT="$expected_bot" node -e "
    fetch(process.env.HEALTH_URL, { signal: AbortSignal.timeout(2000), redirect: 'error' })
      .then(r => r.ok ? r.json() : Promise.reject(new Error('http')))
      .then(d => {
        if (!d || d.ok !== true || d.bot !== process.env.EXPECTED_BOT) process.exit(1);
        process.stdout.write(JSON.stringify(d));
      })
      .catch(() => process.exit(1));
  " 2>/dev/null
}

wait_healthy() {
  local bot="$1"
  local port="$2"
  local attempts="${3:-60}"
  local i=0
  while [ "$i" -lt "$attempts" ]; do
    if out="$(probe_health "$port" "$bot")"; then
      echo "$out"
      return 0
    fi
    sleep 0.25
    i=$((i + 1))
  done
  echo "Timed out waiting for $bot health on http://127.0.0.1:${port}/health" >&2
  return 1
}

# The number of an ended process is handed to another one. This bot is only the process that runs this bot's script.
bot_pid() {
  local bot="$1" pid line root
  [ -f "$PID_DIR/${bot}.pid" ] || return 1
  pid="$(tr -d '[:space:]' < "$PID_DIR/${bot}.pid")"
  case "$pid" in ''|*[!0-9]*) return 1 ;; esac
  if [ -r "/proc/$pid/cmdline" ]; then line="$(tr '\0' ' ' < "/proc/$pid/cmdline")"
  else line="$(ps -ww -o args= -p "$pid" 2>/dev/null)" || return 1; fi
  # The same folder as typed, with links resolved, and the way Git Bash hands it to a Windows program.
  for root in "$PROJECT_ROOT" "$(cd -- "$PROJECT_ROOT" && pwd -P)" "$(cygpath -m "$PROJECT_ROOT" 2>/dev/null || true)"; do
    [ -n "$root" ] || continue
    case "$line" in *"$root/services/$bot/server.mjs"*) echo "$pid"; return 0 ;; esac
  done
  return 1
}

stop_local_bot() {
  local bot="$1"
  local pid_file="$PID_DIR/${bot}.pid"
  if [ -f "$pid_file" ]; then
    local pid
    if pid="$(bot_pid "$bot")"; then
      kill -TERM "$pid" 2>/dev/null || true
      local waited=0
      while [ "$waited" -lt 20 ] && kill -0 "$pid" 2>/dev/null; do
        sleep 0.1
        waited=$((waited + 1))
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -KILL "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$pid_file"
  fi
}

start_local_bot() {
  local bot="$1"
  local port
  port="$(bot_port "$bot")"
  if out="$(probe_health "$port" "$bot")"; then
    echo "$out"
    return 0
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "Node.js 22+ is required for local bot fallback mode." >&2
    return 1
  fi
  mkdir -p "$PID_DIR"
  local script_path
  script_path="$(bot_script "$bot")"
  local pid_file="$PID_DIR/${bot}.pid"
  local out_log="$PID_DIR/${bot}.out.log"
  local err_log="$PID_DIR/${bot}.err.log"
  nohup node "$script_path" >"$out_log" 2>"$err_log" </dev/null &
  local pid=$!
  echo "$pid" > "$pid_file"
  if ! out="$(wait_healthy "$bot" "$port" 60)"; then
    # The server says in one sentence why it did not start.
    tail -n 5 "$err_log" >&2 || true
    stop_local_bot "$bot"
    return 1
  fi
  echo "$out"
}

USE_DOCKER=0
if [ "$MODE" = "docker" ]; then
  if ! docker_available; then
    echo "Docker daemon is not reachable. Start Docker or pass --mode local." >&2
    exit 1
  fi
  USE_DOCKER=1
elif [ "$MODE" = "auto" ]; then
  if docker_available; then
    USE_DOCKER=1
  fi
fi

if [ "$TARGET" = "all" ]; then
  BOTS=("grokbot" "muse")
else
  BOTS=("$TARGET")
fi

for bot in "${BOTS[@]}"; do
  port="$(bot_port "$bot")"
  case "$ACTION" in
    deploy|start)
      if [ "$USE_DOCKER" -eq 1 ]; then
        if [ "$ACTION" = "deploy" ]; then
          docker compose -f "$COMPOSE_FILE" --profile "$bot" up -d --build
        else
          docker compose -f "$COMPOSE_FILE" --profile "$bot" up -d
        fi
        health="$(wait_healthy "$bot" "$port" 120)"
        printf '{"bot":"%s","mode":"docker","endpoint":"http://127.0.0.1:%s","healthy":true,"health":%s}\n' "$bot" "$port" "$health"
      else
        health="$(start_local_bot "$bot")"
        pid=""
        if [ -f "$PID_DIR/${bot}.pid" ]; then
          pid="$(tr -d '[:space:]' < "$PID_DIR/${bot}.pid")"
        fi
        printf '{"bot":"%s","mode":"local","pid":%s,"endpoint":"http://127.0.0.1:%s","healthy":true,"health":%s}\n' "$bot" "${pid:-null}" "$port" "$health"
      fi
      ;;
    stop)
      stop_local_bot "$bot"
      if [ "$USE_DOCKER" -eq 1 ]; then
        docker compose -f "$COMPOSE_FILE" --profile "$bot" stop "$bot"
      fi
      if probe_health "$port" "$bot" >/dev/null; then
        echo "$bot still answers on 127.0.0.1:${port}. This folder has no record of starting it, so it was left running." >&2
        printf '{"bot":"%s","mode":"external","endpoint":"http://127.0.0.1:%s","healthy":true}\n' "$bot" "$port"
      else
        printf '{"bot":"%s","mode":"stopped","endpoint":"http://127.0.0.1:%s","healthy":false}\n' "$bot" "$port"
      fi
      ;;
    status)
      pid="null"
      pid_alive=0
      if raw_pid="$(bot_pid "$bot")"; then
        pid="$raw_pid"
        pid_alive=1
      fi
      if health="$(probe_health "$port" "$bot")"; then
        detected="external"
        if [ "$pid_alive" -eq 1 ]; then
          detected="local"
        elif [ "$USE_DOCKER" -eq 1 ]; then
          detected="docker"
        fi
        printf '{"bot":"%s","mode":"%s","pid":%s,"endpoint":"http://127.0.0.1:%s","healthy":true,"health":%s}\n' "$bot" "$detected" "$pid" "$port" "$health"
      else
        printf '{"bot":"%s","mode":"stopped","pid":%s,"endpoint":"http://127.0.0.1:%s","healthy":false,"health":null}\n' "$bot" "$pid" "$port"
      fi
      ;;
  esac
done
