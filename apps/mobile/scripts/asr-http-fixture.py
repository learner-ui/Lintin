"""Local-only HTTP protocol fixture; no provider access and no credential logging."""
import argparse
import contextlib
import http.server
import json
import time

parser = argparse.ArgumentParser()
parser.add_argument("--port", type=int, default=5176)
args = parser.parse_args()
paths = []


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        paths.append(self.path)
        if self.path == "/stats":
            body = json.dumps(paths).encode()
        elif self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{args.port}/unexpected-target")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        elif self.path == "/large-header":
            self.send_response(200)
            self.send_header("Content-Length", str(33 * 1024 * 1024))
            self.end_headers()
            self.wfile.write(b"x" * 65536)
            self.wfile.flush()
            # Let the client reject the header before this deliberately short body closes.
            time.sleep(0.3)
            return
        elif self.path == "/unbounded":
            body = b"x" * 2048
        else:
            body = json.dumps({"cookieReceived": self.headers.get("Cookie") is not None}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Set-Cookie", "fixture=1; Path=/")
        if self.path != "/unbounded":
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.path == "/slow":
            time.sleep(2)
        with contextlib.suppress(BrokenPipeError, ConnectionResetError):
            self.wfile.write(body)

    def log_message(self, *_):
        pass


http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
