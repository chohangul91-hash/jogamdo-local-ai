#!/bin/zsh
# 맥 보조 바이너리(server/imgocr·pdftext·pdfredact)를 universal(x86_64+arm64), 최소 macOS 13 으로 다시 빌드한다.
# 인텔 맥과 macOS 13~15 에서도 돌게 하려는 것이며, 기본 swiftc 대상(현재 macOS·arm64)으로 빌드하면 preflight [1/8] 이 막는다.
# 사용: ./scripts/build_mac_helpers.sh   (Xcode 또는 Command Line Tools 의 swiftc 필요)
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
for b in imgocr pdftext pdfredact; do
  for a in arm64 x86_64; do
    swiftc -O -target "$a-apple-macos13" "$ROOT/server/$b.swift" -o "$T/$b-$a"
  done
  lipo -create "$T/$b-arm64" "$T/$b-x86_64" -o "$ROOT/server/$b"
  codesign -s - -f "$ROOT/server/$b"
  echo "  $b: $(lipo -archs "$ROOT/server/$b"), minos $(vtool -show-build "$ROOT/server/$b" | awk '/minos/{print $2; exit}')"
done
