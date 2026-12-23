#!/bin/sh
# Installs or updates StitchGram for the current user:
#   curl -fsSL https://github.com/max-listov/stitchgram/releases/latest/download/install.sh | sh
# It writes one file, ~/.local/bin/stitchgram, and never asks for administrator rights.
#
#   --version <X.Y.Z>   install exactly this version instead of the latest one
#   --from <folder>     take the release from a local folder: no network, the same checks
#   --pubkey <file>     check SHA256SUMS.sig with this Ed25519 public key (PEM) instead of the key below
#   --json              print one line of JSON as the last line; everything else goes to stderr
#   --no-install-bun    accepted for callers that install several tools; StitchGram needs no Bun
#
# With --from or --json it asks nothing and does not start the setup. The same version changes nothing and
# an older one is refused. A service that was running continues with the new version, or the old one returns.
# The last line on stderr gives the reason of a failure. Exit codes: 0 done, 1 error, 2 refused by a rule,
# 3 the release did not arrive or does not match its checksums or signature.
# STITCHGRAM_RELEASE selects another release address, for example a mirror.
set -eu

release_key=MCowBQYDK2VwAyEAeirAqQDB6wMVSNGppfd48GZcwYBo/cSD1kdnzIc065c=

say() { printf '%s\n' "$1" >&3; }

fail() { # exit code, reason
  printf '\n  %s\n' "$2" >&2
  exit "$1"
}

platform() {
  system=$(uname -s)
  machine=$(uname -m)
  case "$system" in
    Darwin)
      # A terminal under Rosetta reports an Intel processor.
      if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then machine=arm64; fi
      system=darwin ;;
    Linux)
      if [ -f /etc/alpine-release ] || { command -v ldd >/dev/null && ldd --version 2>&1 | grep -qi musl; }; then
        fail 2 "StitchGram needs a Linux system with glibc, such as Debian, Ubuntu or Fedora."
      fi
      system=linux ;;
    *) fail 2 "StitchGram runs on macOS and Linux, not on $system." ;;
  esac
  case "$machine" in
    arm64 | aarch64) machine=arm64 ;;
    x86_64 | amd64) machine=x64 ;;
    *) fail 2 "There is no StitchGram build for $machine." ;;
  esac
  printf '%s-%s' "$system" "$machine"
}

checksum() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

obtain() { # name of a release file, curl options
  file=$1
  shift
  if [ -n "$from" ]; then
    cp "$from/$file" "$work/$file" 2>/dev/null || fail 3 "The folder $from has no readable $file. Nothing was installed."
    return
  fi
  curl --fail --location --proto "$protocols" --retry 3 --connect-timeout 20 "$@" --output "$work/$file" "$release/$file" ||
    fail 3 "The download failed: $release/$file. Check the connection and run the same command again."
}

verify() { # name of a release file, where it is
  expected=$(awk -v name="$1" '$2 == name || $2 == "*" name { print $1 }' "$work/SHA256SUMS")
  [ -n "$expected" ] || fail 3 "SHA256SUMS does not list $1. Nothing was installed."
  [ "$(checksum "${2:-$work/$1}")" = "$expected" ] ||
    fail 3 "$1 does not match its checksum. Nothing was installed."
}

# A folder is a whole release, so every file of it must be intact. A download takes only what it needs.
# The programs for other computers may be left out of the folder. Every file in it must be intact.
verify_folder() {
  while read -r _ file || [ -n "$file" ]; do
    file=${file#\*}
    case "$file" in "$name") ;; stitchgram-*) [ -e "$from/$file" ] || continue ;; esac
    [ -r "$from/$file" ] || fail 3 "The folder $from has no readable $file. Nothing was installed."
    verify "$file" "$from/$file"
  done <"$work/SHA256SUMS"
}

# macOS has LibreSSL, which cannot check Ed25519, but its Perl has all that the check needs.
signed_by_key() { # file with one signature
  if openssl pkeyutl -help 2>&1 | grep -q rawin; then
    openssl pkeyutl -verify -pubin -inkey "$pubkey" -rawin -in "$work/SHA256SUMS" -sigfile "$1" >/dev/null 2>&1
    return
  fi
  perl -MMath::BigInt -MDigest::SHA -MMIME::Base64 -e 1 >/dev/null 2>&1 ||
    fail 3 "The signature cannot be checked: this computer has neither OpenSSL 3 nor a complete Perl. Nothing was installed."
  perl - "$pubkey" "$work/SHA256SUMS" "$1" <<'ED25519'
use strict;
use warnings;
use Digest::SHA qw(sha512);
use MIME::Base64 qw(decode_base64);
use Math::BigInt;

sub big { return Math::BigInt->new($_[0]) }
sub little { return Math::BigInt->from_hex(unpack('H*', scalar reverse $_[0])) }
sub slurp {
  open(my $fh, '<:raw', $_[0]) or exit 1;
  local $/;
  my $bytes = <$fh>;
  close $fh;
  return $bytes;
}

my $p = big(2)->bpow(255)->bsub(19);
my $L = big(2)->bpow(252)->badd(big('27742317777372353535851937790883648493'));
sub inverse { return $_[0]->copy->bmodpow($p - 2, $p) }
my $d = (big(-121665) * inverse(big(121666))) % $p;
my $I = big(2)->bmodpow(($p - 1) / 4, $p);

sub decode_point {
  my $y = little($_[0]);
  my $half = big(2)->bpow(255);
  my $sign = $y >= $half ? 1 : 0;
  $y -= $half if $sign;
  return undef if $y >= $p;
  my $u = ($y * $y - 1) % $p;
  my $v = ($d * $y * $y + 1) % $p;
  my $v3 = ($v * $v * $v) % $p;
  my $root = (($u * $v3 % $p) * $v3 * $v) % $p;
  my $x = ($u * $v3 * $root->bmodpow(($p - 5) / 8, $p)) % $p;
  my $check = ($v * $x * $x) % $p;
  if ($check == (-$u) % $p) { $x = ($x * $I) % $p }
  elsif ($check != $u) { return undef }
  return undef if $x == 0 && $sign;
  $x = $p - $x if ($x % 2) != $sign;
  return [$x, $y, big(1), ($x * $y) % $p];
}

sub add {
  my ($P, $Q) = @_;
  my $A = (($P->[1] - $P->[0]) * ($Q->[1] - $Q->[0])) % $p;
  my $B = (($P->[1] + $P->[0]) * ($Q->[1] + $Q->[0])) % $p;
  my $C = (2 * $P->[3] * $Q->[3] % $p) * $d % $p;
  my $D = (2 * $P->[2] * $Q->[2]) % $p;
  my ($E, $F, $G, $H) = ($B - $A, $D - $C, $D + $C, $B + $A);
  return [($E * $F) % $p, ($G * $H) % $p, ($F * $G) % $p, ($E * $H) % $p];
}

sub mul {
  my ($s, $P) = @_;
  my $R = [big(0), big(1), big(1), big(0)];
  (my $bits = $s->as_bin) =~ s/^0b//;
  for my $bit (split //, $bits) {
    $R = add($R, $R);
    $R = add($R, $P) if $bit;
  }
  return $R;
}

my $pem = join '', grep { !/^-----/ } split /\r?\n/, slurp($ARGV[0]);
my $der = decode_base64($pem);
exit 1 if length($der) != 44 || substr($der, 0, 12) ne pack('H*', '302a300506032b6570032100');
my $key = substr($der, 12);
my $message = slurp($ARGV[1]);
my $signature = slurp($ARGV[2]);
exit 1 if length($signature) != 64;
my $S = little(substr($signature, 32));
exit 1 if $S >= $L;
my $base = decode_point(scalar reverse pack('H*', ((4 * inverse(big(5))) % $p)->as_hex =~ s/^0x//r));
my $A = decode_point($key);
my $R = decode_point(substr($signature, 0, 32));
exit 1 if !$base || !$A || !$R;
my $h = little(sha512(substr($signature, 0, 32) . $key . $message)) % $L;
my ($left, $right) = (mul($S, $base), add($R, mul($h, $A)));
my $same_x = ($left->[0] * $right->[2] - $right->[0] * $left->[2]) % $p;
my $same_y = ($left->[1] * $right->[2] - $right->[1] * $left->[2]) % $p;
exit($same_x == 0 && $same_y == 0 ? 0 : 1);
ED25519
}

verify_signature() {
  if [ -z "$pubkey" ]; then
    pubkey="$work/key.pem"
    printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$release_key" >"$pubkey"
  fi
  obtain SHA256SUMS.sig --silent --show-error
  # A release has one signature of 64 bytes, or two while the key changes. One of them must match.
  case "$(wc -c <"$work/SHA256SUMS.sig" | tr -d ' ')" in
    64 | 128) ;;
    *) fail 3 "SHA256SUMS.sig is not a signature that this installer can read. Nothing was installed." ;;
  esac
  for end in head tail; do
    "$end" -c 64 "$work/SHA256SUMS.sig" >"$work/signature"
    if signed_by_key "$work/signature"; then return 0; fi
  done
  fail 3 "The signature of the release does not match the key. Nothing was installed."
}

manifest_field() { # name of a field at the top level
  tr -d ' \t\r\n' <"$work/manifest.json" | sed 's/\[[^]]*\]//g' | sed -n "s/.*\"$1\":\"\\([^\"]*\\)\".*/\\1/p"
}

is_version() { printf '%s\n' "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; }

older() { # whether the first version is older than the second one
  printf '%s %s\n' "$1" "$2" | awk '{
    split($1, a, "."); split($2, b, ".")
    for (i = 1; i <= 3; i++) if (a[i] + 0 != b[i] + 0) exit !(a[i] + 0 < b[i] + 0)
    exit 1
  }'
}

lock_is_held() {
  owner=$(readlink "$lock") && [ -n "$owner" ] && kill -0 "$owner" 2>/dev/null
}

# One installation at a time. The link names its owner and appears in one step. Only one run removes the
# lock of an ended one, and it looks once more: another run may have replaced that lock in the meantime.
lock() {
  tries=0
  while ! ln -s "$$" "$lock" 2>/dev/null; do
    [ -w "$folder" ] || fail 1 "The folder $folder is not writable. Nothing was installed."
    if lock_is_held; then fail 2 "Another installation of StitchGram is running."; fi
    tries=$((tries + 1))
    [ "$tries" -le 10 ] || fail 2 "The lock $lock cannot be taken. If no installation runs, remove it and $lock.takeover."
    if ln -s "$$" "$lock.takeover" 2>/dev/null; then
      takeover=yes
      lock_is_held || rm -f "$lock"
      rm -f "$lock.takeover"
      takeover=''
    else
      sleep 1
    fi
  done
  locked=yes
}

cleanup() {
  [ -z "$work" ] || rm -rf "$work"
  [ -z "$takeover" ] || rm -f "$lock.takeover"
  [ -z "$locked" ] || rm -f "$lock"
  work='' takeover='' locked=''
}

report() { # action, previous version
  [ -n "$json" ] || return 0
  if [ -n "$2" ]; then previous="\"$2\""; else previous=null; fi
  printf '{"tool":"stitchgram","action":"%s","fromVersion":%s,"toVersion":"%s"}\n' "$1" "$previous" "$version"
}

# The old process keeps running after its file is replaced, so the new program can ask about it.
restart_service() {
  state=$("$target" status --brief --json 2>/dev/null) || return 0
  case "$state" in *'"ownInstallation":false'*) return 0 ;; esac
  case "$state" in *'"daemonState":"running"'*) ;; *) return 0 ;; esac
  say "  Restarting the service"
  if "$target" service start >/dev/null 2>"$work/errors"; then return 0; fi
  cat "$work/errors" >&2
  case "$state" in
    *'"daemonVersion":null'*)
      printf '  The service was not ready before the update either. Repair it with: %s setup\n' "$target" >&2
      return 0 ;;
  esac
  [ -f "$work/previous" ] || fail 1 "The service does not start with StitchGram $version."
  mv -f "$work/previous" "$target"
  "$target" service start >/dev/null 2>&1 || fail 1 "The service does not start with StitchGram $version. The previous version is back, but its service does not start either."
  fail 1 "The service does not start with StitchGram $version. The previous version is back and runs."
}

update_app() {
  state=$("$target" app status --json 2>/dev/null | tr -d ' \n') || return 0
  case "$state" in *'"installed":true'*) ;; *) return 0 ;; esac
  case "$state" in *'"running":true'*) open=true ;; *) open=false ;; esac
  say "  Updating the app"
  "$target" app install --open "$open" >/dev/null 2>"$work/errors" || {
    cat "$work/errors" >&2
    printf '  The app was not updated. Try again with: %s app install\n' "$target" >&2
  }
}

path_hint() {
  case ":${PATH:-}:" in *":$folder:"*) return 0 ;; esac
  say ""
  say "  Add it to your PATH, so that a new terminal finds \"stitchgram\":"
  case "${SHELL:-}" in
    */fish) say "    fish_add_path ~/.local/bin" ;;
    */bash) say "    echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.bashrc" ;;
    *) say "    echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.zshrc" ;;
  esac
}

next_step() {
  [ -z "$json" ] || return 0
  # The script itself arrives on stdin, so the questions need the terminal. macOS cannot wait for input
  # on /dev/tty, so this opens the terminal by its own name.
  if [ -z "$from" ] && terminal=$(tty <&2) && [ -r "$terminal" ]; then
    "$target" setup <"$terminal"
  else
    say ""
    say "  Next, in a terminal: $target setup"
    say ""
  fi
}

main() {
  from='' json='' pubkey='' wanted='' work='' takeover='' locked=''
  exec 3>&1
  while [ $# -gt 0 ]; do
    case "$1" in
      --version | --from | --pubkey)
        [ $# -ge 2 ] && [ -n "$2" ] || fail 1 "$1 needs a value."
        case "$1" in --version) wanted=$2 ;; --from) from=$2 ;; --pubkey) pubkey=$2 ;; esac
        shift ;;
      --json) json=yes; exec 3>&2 ;;
      --no-install-bun) ;;
      *) fail 1 "Unknown option: $1. Known: --version, --from, --pubkey, --json, --no-install-bun." ;;
    esac
    shift
  done
  [ -n "${HOME:-}" ] || fail 1 "HOME is not set."
  [ -z "$wanted" ] || is_version "$wanted" || fail 1 "--version needs a version such as 1.2.3, not $wanted."
  [ -z "$pubkey" ] || [ -r "$pubkey" ] || fail 1 "The key file $pubkey is not readable."
  if [ -z "$from" ]; then
    default=https://github.com/max-listov/stitchgram/releases/latest/download
    [ -z "$wanted" ] || default="https://github.com/max-listov/stitchgram/releases/download/v$wanted"
    release=${STITCHGRAM_RELEASE:-$default}
    case "$release" in
      https://*) protocols='=https' ;;
      http://127.0.0.1:* | http://localhost:*) protocols='=http' ;;
      *) fail 2 "The release address must start with https://." ;;
    esac
    command -v curl >/dev/null || fail 1 "This installer needs curl."
  fi

  name="stitchgram-$(platform)"
  folder="$HOME/.local/bin"
  target="$folder/stitchgram"
  lock="$folder/.stitchgram-install.lock"
  mkdir -p "$folder"
  trap cleanup EXIT
  trap 'exit 130' INT TERM HUP
  lock
  # Beside the target, so the last step is one atomic rename.
  work=$(mktemp -d "$folder/.stitchgram-install.XXXXXX")

  obtain SHA256SUMS --silent --show-error
  verify_signature
  obtain manifest.json --silent --show-error
  verify manifest.json
  [ -z "$from" ] || verify_folder
  version=$(manifest_field version)
  if [ "$(manifest_field schema)" != stitch-release/1 ] || [ "$(manifest_field tool)" != stitchgram ] || ! is_version "$version"; then
    fail 3 "This is not a release of StitchGram that this installer can read. Nothing was installed."
  fi
  [ -z "$wanted" ] || [ "$wanted" = "$version" ] || fail 3 "The release is version $version, not $wanted. Nothing was installed."

  current=''
  if [ -x "$target" ]; then
    current=$("$target" --version 2>/dev/null) || current=''
    current=${current##* }
    is_version "$current" || current=''
  fi
  if [ "$current" = "$version" ]; then
    say "  StitchGram $version is already installed."
    report noop "$current"
    cleanup
    next_step
    return
  fi
  if [ -n "$current" ] && older "$version" "$current"; then
    fail 2 "StitchGram $current is installed. It is not replaced with the older version $version."
  fi

  grep -q "[ *]$name\$" "$work/SHA256SUMS" || fail 2 "This release has no build for this computer: $name."
  say ""
  if [ -n "$from" ]; then
    say "  Reading StitchGram $version from $from"
    obtain "$name"
  else
    say "  Downloading StitchGram $version"
    if [ -t 2 ]; then obtain "$name" --progress-bar; else obtain "$name" --silent --show-error; fi
  fi
  verify "$name"
  chmod 755 "$work/$name"
  started=$("$work/$name" --version) || fail 1 "The program does not start on this computer. Nothing was installed."
  [ "${started##* }" = "$version" ] || fail 3 "The program says that it is $started, not $version. Nothing was installed."

  # From here a signal waits: the program, its service and the app change together.
  trap '' INT TERM HUP
  [ -z "$current" ] || cp -p "$target" "$work/previous"
  mv -f "$work/$name" "$target"
  restart_service
  [ -z "$current" ] || update_app
  trap 'exit 130' INT TERM HUP
  say "  Installed stitchgram $version to $target"
  if [ -n "$current" ]; then report updated "$current"; else report installed ""; fi
  cleanup
  [ -n "$json" ] || path_hint
  next_step
}

# The last line starts the work, so an interrupted download of this script does nothing.
main "$@"
