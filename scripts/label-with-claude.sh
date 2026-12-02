#!/bin/sh
# Labels the queue with Claude Code, unattended, using your Claude subscription
# (no API key). Allowed: the queue commands, and reading/writing .label-work/ only.
#
# Run it by hand:  ./scripts/label-with-claude.sh
# Or on a schedule (macOS crontab -e), 45 minutes after each collection run:
#   45 */6 * * * /path/to/campaign-listening/scripts/label-with-claude.sh >> /tmp/label-queue.log 2>&1
cd "$(dirname "$0")/.." || exit 1
date
exec claude -p "/label-queue" \
  --allowedTools \
    "Bash(npm run queue:status)" \
    "Bash(npm run queue:next*)" \
    "Bash(npm run queue:save*)" \
    "Bash(npm run queue:release*)" \
    "Read(./.label-work/**)" \
    "Edit(./.label-work/**)"
