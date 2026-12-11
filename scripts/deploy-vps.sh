#!/usr/bin/env bash
# Deploy origin/main on the VPS: backup, migrate, build, restart, health check, and -- while the verified bot brain is
# on -- the eval, which switches back to legacy when it does not pass. Run: bash scripts/deploy-vps.sh
set -eo pipefail
export PATH="$(ls -d /root/.nvm/versions/node/v22*/bin | tail -1):$PATH"
cd /var/www/wa-inbox
set +e; set -a; . ./.env >/dev/null 2>&1; set +a; set -e
DB="${DATABASE_URL%%\?*}"
sql() { psql "$DB" -At -c "$1"; }

backup="/root/wa-inbox-backup-$(date +%Y%m%d-%H%M).sql.gz"
pg_dump "$DB" | gzip > "$backup"
echo "backup: $backup"

git fetch -q --all
git merge --ff-only -q origin/main
git log --oneline -1
npm ci --no-audit --no-fund | tail -3
npx --no-install prisma generate >/dev/null
npx --no-install prisma migrate deploy | tail -8
npm run build | tail -6
pm2 restart wa-inbox --update-env >/dev/null
sleep 12
curl -sI https://inbox.jvto.me/login | head -1 | grep -q " 200" || { echo "HEALTH CHECK FAILED"; exit 1; }

if [ "$(sql 'select "botBrain" from "Settings" where id=1')" = verified ]; then
  npm run eval -- --brain verified --runs 3 --record || { sql "update \"Settings\" set \"botBrain\"='legacy' where id=1"; echo "EVAL FAILED: botBrain back to legacy"; exit 1; }
fi
echo DEPLOY-DONE
