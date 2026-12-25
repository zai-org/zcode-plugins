import sys

if sys.version_info < (3, 10):
    # The adapters evaluate `str | None` on import, which 3.9 cannot: gate first.
    version = ".".join(str(part) for part in sys.version_info[:3])
    print(
        f"galadon: Python 3.10 or newer is required; this is Python {version} "
        f"at {sys.executable}",
        file=sys.stderr,
    )
    raise SystemExit(69)

try:
    from .cli import main
except ModuleNotFoundError as exc:
    if exc.name != "yaml":
        raise
    print("galadon: PyYAML is required (pip install pyyaml)", file=sys.stderr)
    raise SystemExit(69)

raise SystemExit(main())
