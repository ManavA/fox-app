#!/usr/bin/env bash
# Runs `xcrun clang` on the Mac with the files named in the arguments, for a host without Apple tools.
# Cargo uses it as compiler and linker. Needs FOX_MAC_HOST (ssh) and FOX_MAC_DIR (a folder there).
set -euo pipefail

files=() args=() output=
while (($#)); do
  case $1 in
    -o) output=$(realpath -m "$2"); args+=(-o out); shift ;;
    -isysroot) shift ;; # the Mac's own SDK applies
    -L)
      directory=$(realpath "$2")
      args+=(-L "${directory#/}")
      for library in "$directory"/lib*.a; do [[ -f $library ]] && files+=("${library#/}"); done
      shift
      ;;
    *)
      if [[ -f $1 ]]; then
        file=$(realpath "$1")
        files+=("${file#/}")
        args+=("${file#/}")
      else
        args+=("$1")
      fi
      ;;
  esac
  shift
done

ssh=(ssh -o BatchMode=yes "$FOX_MAC_HOST")
list=$(mktemp)
trap 'rm -f "$list"' EXIT
printf '%s\0' "${args[@]}" >"$list"
work=$("${ssh[@]}" "mkdir -p '$FOX_MAC_DIR' && mktemp -d '$FOX_MAC_DIR/clang.XXXXXX'")
trap 'rm -f "$list"; "${ssh[@]}" "rm -rf \"$work\""' EXIT
tar -cf - --transform="s|^${list#/}\$|args|" -C / "${list#/}" "${files[@]}" | "${ssh[@]}" "tar -xf - -C '$work'"
"${ssh[@]}" "cd '$work' && xargs -0 xcrun clang <args"
if [[ -n $output && $output != /dev/null ]]; then
  "${ssh[@]}" "cat '$work/out'" >"$output"
  chmod +x "$output"
fi
