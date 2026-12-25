"""Opt-in simulator RSS fixture. No media bytes, provider calls, or product backdoor."""
import argparse
import http.server
import json
import threading
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--report', required=True, type=Path)
parser.add_argument('--port', type=int, default=0)
args = parser.parse_args()
requests = []
items = ''.join(
    f'<item><guid>p2-feed-ui-{n}</guid><title>P2 RSS fixture {n}</title>'
    f'<pubDate>{n + 1:02d} Oct 2026 12:00:00 GMT</pubDate>'
    f'<enclosure url="https://example.com/p2-test-{n}.mp3" type="audio/mpeg"/>'
    '</item>' for n in range(25)
)
body = (
    '<rss version="2.0"><channel><title>P2 RSS fixture</title>' + items + '</channel></rss>'
).encode()


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != '/feed.xml':
            self.send_error(404)
            return
        status = 503 if not requests else 200
        requests.append({'path': self.path, 'status': status})
        args.report.write_text(json.dumps({'port': self.server.server_port, 'requests': requests}))
        self.send_response(status)
        self.send_header('Content-Type', 'application/rss+xml')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


server = http.server.HTTPServer(('127.0.0.1', args.port), Handler)
args.report.write_text(json.dumps({'port': server.server_port, 'requests': requests}))
print(f'http://127.0.0.1:{server.server_port}/feed.xml', flush=True)
# Bound abandoned test lifetime without altering any production server.
timer = threading.Timer(900, server.shutdown)
timer.daemon = True
timer.start()
try:
    server.serve_forever()
finally:
    server.server_close()
    timer.cancel()
