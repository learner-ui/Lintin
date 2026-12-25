"""Loopback-only real-media fixture for opt-in native transfer tests; no production writes."""
import argparse
import http.server
import json
import pathlib
import re
import socket
import time
import urllib.parse

parser = argparse.ArgumentParser()
parser.add_argument("audio", type=pathlib.Path)
parser.add_argument("--port", type=int, default=5175)
args = parser.parse_args()
payload = args.audio.read_bytes()
requests = []


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/stats":
            data = json.dumps(requests).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if path not in ("/audio", "/slow", "/interrupt"):
            self.send_error(404)
            return
        range_header = self.headers.get("Range", "")
        requests.append({"path": self.path, "range": range_header})
        start, end = 0, len(payload) - 1
        if range_header:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header)
            if not match or not any(match.groups()):
                self.send_error(416)
                return
            first, last = match.groups()
            if first:
                start = int(first)
                end = min(int(last), end) if last else end
            elif int(last) > 0:
                start = max(0, len(payload) - int(last))
            else:
                self.send_error(416)
                return
            if start > end:
                self.send_error(416)
                return
        self.send_response(206 if range_header else 200)
        self.send_header("Content-Type", "audio/mp4")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("ETag", '"lintin-audio-fixture-v1"')
        self.send_header("Last-Modified", "Fri, 25 Sep 2026 00:00:00 GMT")
        if range_header:
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(payload)}")
        self.end_headers()
        try:
            for offset in range(start, end + 1, 8192):
                if path == "/slow":
                    time.sleep(0.05)
                self.wfile.write(payload[offset:min(offset + 8192, end + 1)])
                self.wfile.flush()
                if path == "/interrupt" and start == 0 and offset >= 262144:
                    self.connection.shutdown(socket.SHUT_RDWR)
                    self.close_connection = True
                    return
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *_):
        pass


http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
