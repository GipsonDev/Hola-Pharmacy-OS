#!/usr/bin/env bash
# After an edit, typecheck only the package that contains the file, so Claude
# sees type errors immediately. Exit code 2 feeds the errors back to Claude.
set -uo pipefail
file=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).tool_input?.file_path??"")}catch{console.log("")}})')
file=${file//\\//} # Windows gives C:\a\b paths: use / like guard-migrations.sh does
case "$file" in
  *.ts|*.tsx) ;;
  *) exit 0 ;;
esac
dir=$(dirname "$file")
while [ "$dir" != "/" ] && [ ! -f "$dir/package.json" ]; do dir=$(dirname "$dir"); done
[ -f "$dir/package.json" ] || exit 0
grep -q '"typecheck"' "$dir/package.json" || exit 0
if ! out=$(cd "$dir" && pnpm -s typecheck 2>&1); then
  echo "Typecheck failed in $dir:" >&2
  echo "$out" | tail -30 >&2
  exit 2
fi
exit 0
