#!/usr/bin/env bash
# Blocks edits to SQL migrations that are already committed: they may have been
# applied somewhere. Exit code 2 tells Claude Code to stop and shows the message.
set -euo pipefail
file=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).tool_input?.file_path??"")}catch{console.log("")}})')
file=${file//\\//} # Windows gives C:\a\b paths: use / so the pattern below matches
case "$file" in
  */packages/db/migrations/*.sql)
    if git ls-files --error-unmatch "$file" >/dev/null 2>&1; then
      echo "Blocked: $file is a committed migration. Add a new migration file instead of editing it." >&2
      exit 2
    fi
    ;;
esac
exit 0
