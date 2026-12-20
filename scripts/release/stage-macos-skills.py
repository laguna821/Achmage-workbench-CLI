"""Stage bundled skills with stable names before Tauri seals the macOS app.

The DMG uses HFS+, which decomposes Hangul filenames. APFS preserves their input
spelling. Signing NFC paths on APFS and then copying them to HFS+ invalidates
CodeResources even when all file contents are unchanged.
"""
from pathlib import Path
import shutil
import sys
import unicodedata


def stage(source: Path, destination: Path) -> None:
    destination.mkdir()
    for item in source.iterdir():
        target = destination / unicodedata.normalize("NFD", item.name)
        if item.is_symlink() or target.exists():
            raise ValueError(f"Unexpected link or duplicate macOS resource: {item}")
        if item.is_dir():
            stage(item, target)
        elif item.is_file():
            shutil.copy2(item, target)
            if item.read_bytes() != target.read_bytes():
                raise ValueError(f"Resource contents changed: {item}")
        else:
            raise ValueError(f"Unsupported resource: {item}")
    if set(p.name for p in destination.iterdir()) != {
        unicodedata.normalize("NFD", p.name) for p in source.iterdir()
    }:
        raise ValueError(f"Unexpected macOS resource names in {destination}")


if __name__ == "__main__":
    stage(Path(sys.argv[1]), Path(sys.argv[2]))
