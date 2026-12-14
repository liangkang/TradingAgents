#!/usr/bin/env bash
# Start TradingAgents from source with China market data (akshare) on.
#
#   scripts/dev/cn.sh                     the interactive session (TUI)
#   scripts/dev/cn.sh -p "茅台现价多少？"   one question, headless
#   scripts/dev/cn.sh --model deepseek/deepseek-pro   any of the app's flags
#
# Python: TRADINGAGENTS_PYTHON if set, else ~/.venvs/tradingagents-akshare/bin/python if it exists, else
# python3. It must have akshare, and pypdf to read announcements' text (pip install akshare pypdf). The app
# starts it in the background and reaches
# China's sites directly; set TRADINGAGENTS_AKSHARE_PROXY=keep to send akshare through your proxy too.
# For a proxy on the model's requests only (OpenAI from China), set TRADINGAGENTS_MODEL_PROXY, such as
# http://127.0.0.1:8118; the terminal then needs no global HTTPS_PROXY.
# Jin10 (金十数据: flash news, searches in Chinese, world quotes): its token as "jin10" in
# ~/.tauric/tradingagents/credentials.json, or TRADINGAGENTS_JIN10_TOKEN; without one, Jin10 is off.
# Web search (the web_search tool): DeepSeek's key, the one its models use (DEEPSEEK_API_KEY, or
# "deepseek" in credentials.json); each search is paid; TRADINGAGENTS_WEB_SEARCH=off turns it off.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEFAULT_VENV="$HOME/.venvs/tradingagents-akshare/bin/python"

if [[ -z "${TRADINGAGENTS_PYTHON:-}" ]]; then
  if [[ -x "$DEFAULT_VENV" ]]; then TRADINGAGENTS_PYTHON="$DEFAULT_VENV"; else TRADINGAGENTS_PYTHON="python3"; fi
fi
export TRADINGAGENTS_PYTHON

if ! command -v bun >/dev/null 2>&1; then
  echo "bun is not installed: https://bun.sh (or: npm i -g bun)" >&2
  exit 1
fi

# Say up front whether China data will be on (the app says so too, but later).
if version="$("$TRADINGAGENTS_PYTHON" -I -c 'import akshare; print(akshare.__version__)' 2>/dev/null)"; then
  echo "China market data: akshare $version ($TRADINGAGENTS_PYTHON)" >&2
else
  echo "China market data is off: no akshare in $TRADINGAGENTS_PYTHON." >&2
  echo "  Install it:  uv venv ~/.venvs/tradingagents-akshare && uv pip install -p ~/.venvs/tradingagents-akshare akshare pypdf" >&2
  echo "  Or set TRADINGAGENTS_PYTHON to a Python that has it. Starting without it." >&2
fi
if [[ -n "${TRADINGAGENTS_JIN10_TOKEN:-}" ]] || grep -q '"jin10"' "$HOME/.tauric/tradingagents/credentials.json" 2>/dev/null; then
  echo "Jin10: on" >&2
else
  echo "Jin10 is off: put its token as \"jin10\" in ~/.tauric/tradingagents/credentials.json (from https://mcp.jin10.com/app)." >&2
fi
if [[ "${TRADINGAGENTS_WEB_SEARCH:-}" == "off" ]]; then
  echo "Web search: off (TRADINGAGENTS_WEB_SEARCH=off)" >&2
elif [[ -n "${DEEPSEEK_API_KEY:-}" ]] || grep -q '"deepseek"' "$HOME/.tauric/tradingagents/credentials.json" 2>/dev/null; then
  echo "Web search: on (DeepSeek's, paid per search)" >&2
else
  echo "Web search is off: it uses DeepSeek's key (DEEPSEEK_API_KEY, or \"deepseek\" in ~/.tauric/tradingagents/credentials.json)." >&2
fi

cd "$ROOT"
exec bun src/cli/main.tsx "$@"
