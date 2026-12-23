#!/bin/sh
# Reads the version of the program. A tag must name the same version.
# A run by hand reads it too, so a version that this script cannot read is found before a tag exists.
set -eu

version=$(sed -nE "s/^export const stitchGramVersion = ['\"]([0-9]+\.[0-9]+\.[0-9]+)['\"];\$/\1/p" packages/core/src/core/version.ts)
if [ -z "$version" ]; then
  echo "::error::packages/core/src/core/version.ts has no version that this script can read"
  exit 1
fi
if [ "${GITHUB_REF_TYPE:-}" = tag ] && [ "$GITHUB_REF_NAME" != "v$version" ]; then
  echo "::error::The tag is $GITHUB_REF_NAME, and the program is $version"
  exit 1
fi
echo "StitchGram $version"
