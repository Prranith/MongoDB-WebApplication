"""Local development server: the API and the browser app from one process.

    python run.py                 # http://127.0.0.1:8000, reloads on code changes
    python run.py --port 9000

Without MONGO_URI the services use an in-memory database, so nothing persists
between restarts. Set CODELEAF_SERVICES (comma-separated) to run a subset.
"""

import argparse

import uvicorn


def main() -> None:
    parser = argparse.ArgumentParser(description="Run CodeLeaf locally")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--no-reload", action="store_true", help="disable auto-reload")
    args = parser.parse_args()
    print(f"CodeLeaf dev server -> http://{args.host}:{args.port}")
    uvicorn.run("codeleaf.app:create_app", factory=True, host=args.host, port=args.port,
                reload=not args.no_reload, reload_dirs=["codeleaf"])


if __name__ == "__main__":
    main()
