#!/usr/bin/env bash
# Starts the AI assistant (aider) using the Groq key that is already in .env.
set -e
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"

if [ ! -f .env ]; then
  echo "Missing .env file. Copy .env.example to .env and add your key."
  exit 1
fi

# Load .env inside this script only, so nothing leaks into your terminal session.
set -a
. ./.env
set +a

if [ -z "$LLM_API_KEY" ]; then
  echo "LLM_API_KEY is empty in .env. Add your Groq key there."
  exit 1
fi

# aider looks for a key called GROQ_API_KEY, so copy yours across automatically.
export GROQ_API_KEY="$LLM_API_KEY"

if ! command -v aider >/dev/null 2>&1; then
  echo "Installing the assistant (one time, takes a few minutes)..."
  python3 -m pip install --quiet uv || python3 -m pip install --quiet --user uv
  python3 -m uv tool install --python 3.12 --force aider-chat
fi

exec aider \
  --model "groq/${LLM_MODEL:-openai/gpt-oss-120b}" \
  --no-auto-commits \
  --no-gitignore \
  --no-check-update \
  --analytics-disable \
  --map-tokens 0 \
  src/checks.ts evals/cases.json prompts/builder.md AGENTS.md \
  "$@"
