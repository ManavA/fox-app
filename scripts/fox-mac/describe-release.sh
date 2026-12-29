#!/bin/bash
# Prints the version, sizes and hashes of finished release files as JSON:
#   describe-release.sh <version> <file>...
set -euo pipefail
version=$1
shift
printf '{\n  "version": "%s",\n  "files": [' "$version"
separator=''
for file; do
  printf '%s\n    { "name": "%s", "size": %d, "sha512": "%s" }' "$separator" "$(basename "$file")" \
    "$(($(wc -c <"$file")))" "$(openssl dgst -sha512 -binary "$file" | openssl base64 -A)"
  separator=,
done
printf '\n  ]\n}\n'
