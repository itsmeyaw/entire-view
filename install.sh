#!/bin/sh
#
# entire-view unix installer
#
# One-line install:
#   curl -fsSL https://raw.githubusercontent.com/itsmeyaw/entire-view/main/install.sh | sh
#
# What it does:
#   1. Detects your OS + CPU architecture.
#   2. Resolves the release version (defaults to the latest release; override
#      with the ENTIRE_VIEW_VERSION environment variable).
#   3. Downloads the matching release archive from GitHub and extracts the
#      `entire-view` binary.
#   4. Installs it to ~/.entire-view/bin/entire-view.
#   5. Prints a hint for adding that directory to your PATH.
#
# It does NOT modify any shell rc file or otherwise change your environment.
#
# POSIX sh only -- no bashisms. Tested with `sh -n` and shellcheck.

set -eu

# --- Configuration (kept in sync with the release pipeline) ------------------
REPO="itsmeyaw/entire-view"
# Tool-owned install location. FROZEN: the Windows installer mirrors this.
INSTALL_DIR="${HOME}/.entire-view/bin"
BIN_NAME="entire-view"

# --- Small helpers -----------------------------------------------------------

# All human-facing progress goes to stderr so that piping stdout stays clean.
log() {
	printf '%s\n' "$*" >&2
}

err() {
	printf 'error: %s\n' "$*" >&2
}

# Fail with a clear message and a non-zero exit code.
die() {
	err "$*"
	exit 1
}

# Does a command exist on PATH?
have() {
	command -v "$1" >/dev/null 2>&1
}

# --- Temp dir + cleanup trap -------------------------------------------------
# Created up front so the trap can always reference it. mktemp -d gives us a
# private working directory we remove on any exit (success, failure, signal).
TMP_DIR=""
cleanup() {
	if [ -n "${TMP_DIR}" ] && [ -d "${TMP_DIR}" ]; then
		rm -rf "${TMP_DIR}"
	fi
}
trap cleanup EXIT INT TERM

# --- 1. Detect OS + arch -----------------------------------------------------
# Map uname output to one of the four unix platform names used by the release
# archives: darwin-arm64, darwin-x64, linux-x64, linux-arm64.
detect_platform() {
	uname_s="$(uname -s)"
	uname_m="$(uname -m)"

	case "${uname_s}" in
		Darwin) os="darwin" ;;
		Linux) os="linux" ;;
		*)
			die "unsupported operating system '${uname_s}'. entire-view ships for macOS and Linux only. On Windows, use install.ps1."
			;;
	esac

	case "${uname_m}" in
		arm64 | aarch64) arch="arm64" ;;
		x86_64 | amd64) arch="x64" ;;
		*)
			die "unsupported CPU architecture '${uname_m}'. entire-view ships for x86_64 (x64) and arm64 (aarch64) only."
			;;
	esac

	PLATFORM="${os}-${arch}"
}

# --- 2. Resolve the release version -----------------------------------------
# Produces two values:
#   TAG     -- the git tag used in the download path (e.g. v1.2.3)
#   VERSION -- the numeric version used in the asset filename (e.g. 1.2.3)
#
# Behaviour:
#   * ENTIRE_VIEW_VERSION unset/empty -> use the latest published release.
#   * ENTIRE_VIEW_VERSION set         -> pin to it, accepting "1.2.3" or "v1.2.3".
resolve_version() {
	requested="${ENTIRE_VIEW_VERSION:-latest}"

	if [ "${requested}" = "latest" ]; then
		log "Resolving the latest release of ${REPO}..."
		TAG="$(fetch_latest_tag)"
		[ -n "${TAG}" ] || die "could not determine the latest release tag from GitHub."
	else
		# Normalize a pinned version: ensure exactly one leading "v" for the tag.
		# Strip any leading "v" first, then re-add it.
		TAG="v${requested#v}"
	fi

	# The asset filename uses the version WITHOUT the leading "v".
	VERSION="${TAG#v}"
	[ -n "${VERSION}" ] || die "resolved an empty version."
}

# Query the GitHub API for the latest release tag and parse tag_name out of it.
# We avoid a hard jq dependency by parsing the JSON with sed.
fetch_latest_tag() {
	api_url="https://api.github.com/repos/${REPO}/releases/latest"
	# grep the first "tag_name": "..." occurrence and pull out the value.
	http_get "${api_url}" \
		| grep -m1 '"tag_name"' \
		| sed -e 's/.*"tag_name"[[:space:]]*:[[:space:]]*"//' -e 's/".*//'
}

# --- 3. Download helpers -----------------------------------------------------
# Prefer curl, fall back to wget. Both write the fetched body to stdout.
http_get() {
	url="$1"
	if [ "${DOWNLOADER}" = "curl" ]; then
		curl -fsSL "${url}"
	else
		wget -qO- "${url}"
	fi
}

# Download a URL to a destination file path.
http_download() {
	url="$1"
	dest="$2"
	if [ "${DOWNLOADER}" = "curl" ]; then
		curl -fsSL -o "${dest}" "${url}"
	else
		wget -qO "${dest}" "${url}"
	fi
}

# --- Preflight: required tools ----------------------------------------------
check_tools() {
	if have curl; then
		DOWNLOADER="curl"
	elif have wget; then
		DOWNLOADER="wget"
	else
		die "need either 'curl' or 'wget' to download, but neither was found."
	fi

	have tar || die "need 'tar' to extract the archive, but it was not found."
	have mktemp || die "need 'mktemp' to create a temp directory, but it was not found."
}

# --- Main --------------------------------------------------------------------
main() {
	check_tools
	detect_platform
	resolve_version

	archive_name="entire-view-${VERSION}-${PLATFORM}.tar.gz"
	download_url="https://github.com/${REPO}/releases/download/${TAG}/${archive_name}"

	log "Installing entire-view"
	log "  platform: ${PLATFORM}"
	log "  version:  ${VERSION} (tag ${TAG})"
	log "  source:   ${download_url}"

	TMP_DIR="$(mktemp -d)"
	archive_path="${TMP_DIR}/${archive_name}"

	log "Downloading..."
	http_download "${download_url}" "${archive_path}" \
		|| die "download failed for ${download_url} -- check that the release and platform asset exist."

	log "Extracting..."
	tar -xzf "${archive_path}" -C "${TMP_DIR}" \
		|| die "failed to extract ${archive_name}."

	extracted_bin="${TMP_DIR}/${BIN_NAME}"
	[ -f "${extracted_bin}" ] || die "archive did not contain the expected '${BIN_NAME}' binary."

	log "Installing to ${INSTALL_DIR}/${BIN_NAME}..."
	mkdir -p "${INSTALL_DIR}"
	# Move into place, then ensure it is executable.
	mv "${extracted_bin}" "${INSTALL_DIR}/${BIN_NAME}"
	chmod +x "${INSTALL_DIR}/${BIN_NAME}"

	# --- 5. Success + PATH hint ----------------------------------------------
	log ""
	log "entire-view ${VERSION} installed successfully!"
	log "  -> ${INSTALL_DIR}/${BIN_NAME}"
	log ""

	if have "${BIN_NAME}" && [ "$(command -v "${BIN_NAME}")" = "${INSTALL_DIR}/${BIN_NAME}" ]; then
		# Already on PATH and pointing at what we just installed.
		log "You can run it now:"
		log "  ${BIN_NAME}"
	else
		log "Add ${INSTALL_DIR} to your PATH to run 'entire-view' from anywhere."
		log "Add this line to your shell profile (e.g. ~/.profile, ~/.bashrc, or ~/.zshrc):"
		log ""
		log "  export PATH=\"${INSTALL_DIR}:\$PATH\""
		log ""
		log "Then restart your shell, or run entire-view directly:"
		log "  ${INSTALL_DIR}/${BIN_NAME}"
	fi
}

main "$@"
