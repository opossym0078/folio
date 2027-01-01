#!/usr/bin/env python3
"""Zero-dependency static deployment & Android OtaConfig builder for Folio Reader.

Copies `web/` into `_site/`, validates all relative POSIX paths, computes:
- `contentHash`: deterministic SHA-256 over pre-stamp static files (stamped into
  `js/config.js` & `sw.js` so non-web commits don't cause false hash updates)
- `bundleHash`: exact cryptographic SHA-256 over post-stamp `final_files` matching
  every entry in `ota-manifest.json["files"]` byte-for-byte (verified by Android OTA)

Also supports generating `OtaConfig.kt` cleanly via `--write-ota-config`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path

VALID_REL_PATH_RE = re.compile(r"^[A-Za-z0-9._/-]+$")
EXCLUDED_FROM_BUNDLE = {"sw.js", "version.json", "ota-manifest.json", ".nojekyll"}
FORBIDDEN_NAMES = {"Thumbs.db", "Desktop.ini", ".DS_Store"}


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _validate_rel_posix(rel_posix: str) -> None:
    if not rel_posix or rel_posix.startswith("/") or rel_posix.endswith("/"):
        raise ValueError(f"Invalid relative path: {rel_posix!r}")
    parts = rel_posix.split("/")
    for part in parts:
        if not part or part in (".", ".."):
            raise ValueError(f"Path traversal or empty segment in: {rel_posix!r}")
        if part.startswith("."):
            raise ValueError(f"Dotfile/dotdir not allowed in web bundle: {rel_posix!r}")
        if part in FORBIDDEN_NAMES:
            raise ValueError(f"Forbidden OS artifact in web bundle: {rel_posix!r}")
    if not VALID_REL_PATH_RE.match(rel_posix):
        raise ValueError(
            f"Path contains disallowed characters (expected ^[A-Za-z0-9._/-]+$): {rel_posix!r}"
        )


def _collect_and_hash_files(root: Path) -> dict[str, dict[str, int | str]]:
    """Return sorted {rel_posix: {sha256, size}} for all bundle files under root."""
    entries: dict[str, dict[str, int | str]] = {}
    all_paths = sorted(p for p in root.rglob("*") if p.is_file())
    for file_path in all_paths:
        rel_posix = file_path.relative_to(root).as_posix()
        if rel_posix in EXCLUDED_FROM_BUNDLE:
            continue
        _validate_rel_posix(rel_posix)
        raw = file_path.read_bytes()
        entries[rel_posix] = {
            "sha256": _sha256_bytes(raw),
            "size": len(raw),
        }
    return entries


def _compute_manifest_hash(files_map: dict[str, dict[str, int | str]]) -> str:
    lines = "\n".join(f"{rel}:{files_map[rel]['sha256']}" for rel in sorted(files_map)) + "\n"
    return _sha256_bytes(lines.encode("utf-8"))


def _replace_once(content: str, pattern: str, replacement: str, label: str) -> str:
    new_content, count = re.subn(pattern, replacement, content, count=1, flags=re.MULTILINE)
    if count != 1:
        raise RuntimeError(f"Failed to stamp {label}: expected 1 match for {pattern!r}, got {count}")
    return new_content


def write_ota_config_kt(
    dest: Path,
    *,
    build_number: int,
    native_version: int,
    repo: str,
) -> None:
    if "/" not in repo:
        raise ValueError(f"Expected --repo in 'owner/name' format, got: {repo!r}")
    owner, repo_name = repo.split("/", 1)
    base_url = f"https://{owner}.github.io/{repo_name}/"
    releases_url = f"https://github.com/{owner}/{repo_name}/releases/latest"
    kt_source = (
        "package io.github.opossym0078.folio\n\n"
        "object OtaConfig {\n"
        f'    const val BASE_URL = "{base_url}"\n'
        f'    const val APK_RELEASES_URL = "{releases_url}"\n'
        f"    const val BUILD_NUMBER = {build_number}\n"
        f"    const val NATIVE_VERSION = {native_version}\n"
        "}\n"
    )
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(kt_source, encoding="utf-8", newline="\n")


def build_deploy(
    src_dir: Path,
    out_dir: Path,
    build_number: int,
    commit: str,
    native_version: int = 1,
) -> dict:
    src_dir = src_dir.resolve()
    out_dir = out_dir.resolve()

    if not src_dir.is_dir():
        raise FileNotFoundError(f"Source directory does not exist: {src_dir}")
    if build_number < 0:
        raise ValueError("build_number must be non-negative")
    if native_version < 1:
        raise ValueError("native_version must be >= 1")

    # 1. Clean output directory and copy web/ cleanly with strict path validation
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    for item in sorted(src_dir.rglob("*")):
        if not item.is_file():
            continue
        rel_posix = item.relative_to(src_dir).as_posix()
        _validate_rel_posix(rel_posix)
        dest = out_dir / rel_posix
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(item, dest)

    # 2. Compute deterministic pre-stamp contentHash over source static files
    pre_files = _collect_and_hash_files(out_dir)
    if "index.html" not in pre_files:
        raise RuntimeError("Source web directory is missing index.html")

    content_hash = _compute_manifest_hash(pre_files)
    short_content_hash = content_hash[:10]
    app_version = f"1.0.{build_number}"
    shell_version = f"folio-shell-b{build_number}-{short_content_hash}"
    sw_version = f"{app_version}-{short_content_hash}"
    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    # 3. Stamp _site/js/config.js (BUNDLE_HASH stores content_hash so non-web commits match cleanly)
    config_path = out_dir / "js" / "config.js"
    if not config_path.is_file():
        raise RuntimeError("Missing js/config.js in output bundle")
    cfg = config_path.read_text(encoding="utf-8")
    cfg = _replace_once(
        cfg,
        r"^export const APP_VERSION = ['\"][^'\"]*['\"];",
        f"export const APP_VERSION = '{app_version}';",
        "APP_VERSION in js/config.js",
    )
    cfg = _replace_once(
        cfg,
        r"^export const BUILD_NUMBER = \d+;",
        f"export const BUILD_NUMBER = {build_number};",
        "BUILD_NUMBER in js/config.js",
    )
    cfg = _replace_once(
        cfg,
        r"^export const BUNDLE_HASH = ['\"][^'\"]*['\"];",
        f"export const BUNDLE_HASH = '{content_hash}';",
        "BUNDLE_HASH in js/config.js",
    )
    config_path.write_text(cfg, encoding="utf-8", newline="\n")

    # 4. Stamp _site/sw.js
    sw_path = out_dir / "sw.js"
    if not sw_path.is_file():
        raise RuntimeError("Missing sw.js in output bundle")
    sw = sw_path.read_text(encoding="utf-8")
    sw = _replace_once(
        sw,
        r"^const CACHE_NAME = ['\"][^'\"]*['\"];",
        f"const CACHE_NAME = '{shell_version}';",
        "CACHE_NAME in sw.js",
    )
    sw = _replace_once(
        sw,
        r"^const SW_VERSION = ['\"][^'\"]*['\"];",
        f"const SW_VERSION = '{sw_version}';",
        "SW_VERSION in sw.js",
    )
    sw_path.write_text(sw, encoding="utf-8", newline="\n")

    # 5. Re-hash deployed bundle files AFTER stamping js/config.js and compute exact bundleHash
    #    over final_files so Android OTA verification matches every deployed file byte-for-byte.
    final_files = _collect_and_hash_files(out_dir)
    bundle_hash = _compute_manifest_hash(final_files)
    short_hash = bundle_hash[:10]

    # 6. Write _site/version.json
    version_payload = {
        "version": app_version,
        "buildNumber": build_number,
        "nativeVersion": native_version,
        "bundleHash": bundle_hash,
        "contentHash": content_hash,
        "shortHash": short_hash,
        "commit": commit,
        "generatedAt": generated_at,
    }
    (out_dir / "version.json").write_text(
        json.dumps(version_payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
        newline="\n",
    )

    # 7. Write _site/ota-manifest.json (schema 1)
    ota_manifest = {
        "schema": 1,
        "bundleHash": bundle_hash,
        "contentHash": content_hash,
        "buildNumber": build_number,
        "nativeVersion": native_version,
        "shellVersion": shell_version,
        "commit": commit,
        "generatedAt": generated_at,
        "fileCount": len(final_files),
        "files": final_files,
    }
    (out_dir / "ota-manifest.json").write_text(
        json.dumps(ota_manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
        newline="\n",
    )

    # 8. Write _site/.nojekyll so GitHub Pages serves static assets verbatim
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")

    return version_payload


def main() -> None:
    parser = argparse.ArgumentParser(description="Build stamped static deploy bundle & OtaConfig.kt for Folio.")
    parser.add_argument("--src", default="web", help="Source web directory (default: web)")
    parser.add_argument("--out", default="_site", help="Output deploy directory (default: _site)")
    parser.add_argument("--build-number", type=int, default=1, help="Monotonic build number (default: 1)")
    parser.add_argument("--native-version", type=int, default=1, help="Native APK schema version (default: 1)")
    parser.add_argument("--commit", default="local", help="Git commit SHA (default: local)")
    parser.add_argument("--repo", default="opossym0078/folio", help="GitHub repo owner/name")
    parser.add_argument(
        "--write-ota-config",
        default="",
        help="Optional path to generate Kotlin OtaConfig.kt (skips web build when --only-ota-config is set)",
    )
    parser.add_argument(
        "--only-ota-config",
        action="store_true",
        help="Only generate OtaConfig.kt without rebuilding _site/",
    )
    args = parser.parse_args()

    if args.write_ota_config:
        write_ota_config_kt(
            Path(args.write_ota_config),
            build_number=args.build_number,
            native_version=args.native_version,
            repo=args.repo,
        )
        print(
            f"Wrote OtaConfig.kt (build #{args.build_number}, nativeVersion={args.native_version}) "
            f"-> {args.write_ota_config}"
        )
        if args.only_ota_config:
            return

    summary = build_deploy(
        src_dir=Path(args.src),
        out_dir=Path(args.out),
        build_number=args.build_number,
        commit=args.commit,
        native_version=args.native_version,
    )
    print(
        f"Built Folio {summary['version']} (build #{summary['buildNumber']}, "
        f"bundleHash {summary['shortHash']}, contentHash {summary['contentHash'][:10]}) -> {args.out}"
    )


if __name__ == "__main__":
    main()
