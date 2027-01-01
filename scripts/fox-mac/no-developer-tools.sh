#!/bin/sh
echo "${0##*/} is not available: Apple's developer tools are not installed on this Mac. To install them, run xcode-select --install in the Terminal app, then open Fox again." >&2
exit 127
