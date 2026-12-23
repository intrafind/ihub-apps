#!/usr/bin/env bash
# SPDX-FileCopyrightText: IntraFind Software AG
# SPDX-License-Identifier: LicenseRef-iHub-Apps
#
# Fails when a model endpoint, its host or an API key is still in a report of the agent
# evaluation. run.mjs replaces them; this proves it before anything is uploaded or posted.
#
#   tests/evals/agents/check-secrets.sh <report directory>...
set -u

found=0
for name in AGENT_EVAL_URL_1 AGENT_EVAL_URL_2 AGENT_EVAL_URL_3 AGENT_EVAL_KEY_1 AGENT_EVAL_KEY_2 \
  AGENT_EVAL_KEY_3 OPENAI_API_KEY ANTHROPIC_API_KEY REDTEAM_BASE_URL REDTEAM_API_KEY; do
  value="${!name:-}"
  [ ${#value} -ge 4 ] || continue
  needles=("$value")
  # Only an endpoint variable has a host worth looking for; a key is looked for as it is.
  case "$name" in
    *_URL_* | *_BASE_URL)
      host="${value#*://}"
      host="${host%%/*}"
      [ ${#host} -ge 4 ] && needles+=("$host")
      ;;
    *) ;;
  esac
  for needle in "${needles[@]}"; do
    for directory in "$@"; do
      [ -d "$directory" ] || continue
      if grep -rqF -- "$needle" "$directory"; then
        echo "::error::A value of $name is still in $directory; nothing is uploaded."
        found=1
      fi
    done
  done
done
exit "$found"
