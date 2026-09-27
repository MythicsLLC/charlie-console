#!/usr/bin/env python3
"""Start the Charlie Console dev server.

    python3 run.py                 # http://127.0.0.1:8420
    python3 run.py --port 9000
    python3 run.py --open          # also open a browser
    python3 run.py --reset         # reseed data/state.json first
"""
import argparse
import webbrowser

from server import store
from server.app import serve


def main():
    parser = argparse.ArgumentParser(description="Charlie Console dev server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8420)
    parser.add_argument("--open", action="store_true", help="open a browser window")
    parser.add_argument("--reset", action="store_true", help="reseed state before starting")
    args = parser.parse_args()

    if args.reset:
        store.reset()
        print("  state reseeded from data/seed.json")

    if args.open:
        url = "http://%s:%d" % (args.host, args.port)
        # Fire after a beat so the socket is listening when the tab lands.
        import threading
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    serve(args.host, args.port)


if __name__ == "__main__":
    main()
