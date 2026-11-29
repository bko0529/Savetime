#!/bin/sh
# 매일 DB 백업 (QUR-010). docker compose 의 backup 컨테이너가 실행한다.
# - 켜지자마자 한 번, 그 뒤로 매일 새벽 4시(서울)에 pg_dump(-Fc, 압축)로 ./backups 에 남긴다
# - 7일 지난 파일은 지운다. 복구는 deploy/README.md '백업·복구'
set -eu
dump() {
  f="/backups/savetime-$(date +%Y%m%d-%H%M).dump"
  if pg_dump -h db -U savetime -d savetime -Fc -f "$f.part"; then
    mv "$f.part" "$f"
    echo "백업 완료: $(basename "$f") ($(du -h "$f" | cut -f1))"
  else
    rm -f "$f.part"
    echo "백업 실패" >&2
  fi
  find /backups -name 'savetime-*.dump' -mtime +7 -delete
}
until pg_isready -h db -U savetime >/dev/null 2>&1; do sleep 5; done
dump
while true; do
  # 다음 새벽 4시까지 기다린다
  now=$(date +%s)
  next=$(date -d "tomorrow 04:00" +%s 2>/dev/null || echo $((now + 86400)))
  sleep $((next - now))
  dump
done
