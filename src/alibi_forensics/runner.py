"""Python child process. Preserve the program's argv, return code and stdio."""

import os
import runpy
import sys
from pathlib import Path

from .integrations import install
from .recorder import span


def main():
    args = sys.argv[1:]
    module = args[0] == "-m"
    if module:
        args = args[1:]
    target = args[0]
    sys.argv = args
    sys.path[0] = str(Path.cwd() if module else Path(target).resolve().parent)
    with span(Path(target).name, role="process"):
        install(os.environ["ALIBI_INTEGRATIONS"].split())
        if module:
            runpy.run_module(target, run_name="__main__", alter_sys=True)
        else:
            runpy.run_path(target, run_name="__main__")


if __name__ == "__main__":
    main()
