#!/usr/bin/env bash
# Reads live OTSUKI databases through consistent SQLite snapshots; does not stop or modify services.
set -Eeuo pipefail
umask 077
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
out=$(mktemp -d "${1:-/var/backups}/otsuki-audit.XXXXXXXX")
echo "Private snapshots directory: $out"
for environment in production preview; do
  project="mahjong-$environment"
  mapfile -t containers < <(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=app)
  if (( ${#containers[@]} != 1 )); then
    echo "$environment: expected exactly one running app, got ${#containers[@]}; stopping audit" >&2
    exit 1
  fi
  cid="${containers[0]}"
  docker inspect --format '{{.Name}} {{json .NetworkSettings.Ports}}{{range .Mounts}}{{if eq .Destination "/app/data"}} DB mount={{.Name}} ({{.Source}}){{end}}{{end}}' "$cid"
  docker exec "$cid" node -e "fetch('http://127.0.0.1:3000/health').then(async r=>{if(!r.ok)process.exit(1);console.log(await r.text())}).catch(()=>process.exit(1))"
  tmp=$(docker exec "$cid" mktemp -d /tmp/otsuki-audit.XXXXXXXX)
  [[ "$tmp" =~ ^/tmp/otsuki-audit\.[A-Za-z0-9]+$ ]]
  docker exec "$cid" node --input-type=module -e 'import {DatabaseSync} from "node:sqlite";
    const db=new DatabaseSync(process.env.DB_PATH??"/app/data/mahjong.db",{readOnly:true});
    db.exec("PRAGMA busy_timeout=5000"); db.prepare("VACUUM INTO ?").run(process.argv[1]); db.close();' "$tmp/snapshot.db"
  docker cp "$cid:$tmp/snapshot.db" "$out/$environment.db"
  chmod 600 "$out/$environment.db"
  docker exec "$cid" rm -f "$tmp/snapshot.db"
  docker exec "$cid" rmdir "$tmp"
done
python3 "$here/compare-databases.py" "$out/production.db" "$out/preview.db" --report "$out/comparison.json"
echo "Snapshots are not simultaneous. For a final merge, first stop all writes and obtain new snapshots."
