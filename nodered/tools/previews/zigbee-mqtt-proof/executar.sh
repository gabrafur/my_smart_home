#!/usr/bin/env bash
set -euo pipefail

umask 077
source_dir=$(cd -- "$(dirname -- "$0")" && pwd)
fixture_dir=$(mktemp -d "${TMPDIR:-/tmp}/zigbee-mqtt-proof.XXXXXX")
broker="zigbee-preview-broker-$$"
runner="zigbee-preview-nodered-$$"
cleanup() {
  docker rm -f "$runner" "$broker" >/dev/null 2>&1 || true
  rm -rf -- "$fixture_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cp -- "$source_dir"/{acl,mosquitto.conf,testar.cjs} "$fixture_dir/"
node "$source_dir/montar.cjs" >"$fixture_dir/flows.json"
node -e 'const {randomUUID} = require("node:crypto");
  for (const user of ["bridge", "collector", "other"]) console.log(user, randomUUID());' \
  >"$fixture_dir/fixture-accounts"

docker run --detach --pull never --no-healthcheck --name "$broker" \
  --network none --cpus 0.25 --memory 64m --pids-limit 32 \
  --read-only --tmpfs /tmp:rw,size=16m --tmpfs /mosquitto/data --tmpfs /mosquitto/log \
  --mount "type=bind,source=$fixture_dir,target=/preview,readonly" \
  --entrypoint /bin/sh sha256:fa12172a051310efe5bcb7a6a11b77bd5faacb82cbacd7742aa758bf024fd8e4 -ec '
    mkdir -p /tmp/zigbee-lab
    cp /preview/mosquitto.conf /preview/acl /tmp/zigbee-lab/
    chmod 644 /tmp/zigbee-lab/acl
    touch /tmp/zigbee-lab/passwords
    while read -r user password; do
      mosquitto_passwd -b /tmp/zigbee-lab/passwords "$user" "$password"
    done </preview/fixture-accounts
    chown mosquitto /tmp/zigbee-lab/passwords
    chmod 600 /tmp/zigbee-lab/passwords
    exec mosquitto -c /tmp/zigbee-lab/mosquitto.conf
  ' >/dev/null

ready=
read -r bridge_user bridge_password <"$fixture_dir/fixture-accounts"
for _ in {1..25}; do
  if docker exec "$broker" mosquitto_pub -h 127.0.0.1 -p 18884 \
       -u "$bridge_user" -P "$bridge_password" -t zigbee2mqtt/bridge/state -n >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.2
done
if [[ -z "$ready" ]]; then
  docker logs "$broker" >&2
  exit 1
fi

timeout 50s docker run --rm --pull never --no-healthcheck --name "$runner" \
  --network "container:$broker" --cpus 0.75 --memory 300m --pids-limit 48 \
  --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges \
  --read-only --tmpfs /tmp:rw,size=64m --env HOME=/tmp \
  --mount "type=bind,source=$fixture_dir,target=/preview,readonly" \
  --entrypoint node sha256:2ccd38b4066648bd5e17430c50a2f8102c566a82fd4f2fc5c342e61664d6896f /preview/testar.cjs
