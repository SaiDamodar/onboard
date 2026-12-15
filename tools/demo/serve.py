#!/usr/bin/env python3
"""Live demo of the app in a phone frame, for looking and tapping: python3 tools/demo/serve.py [port]. This computer only (127.0.0.1), not shipped.
/ = the frame with situations to jump to; /app/ = the real web app with a stand-in for the phone (mock.js) put in front of its scripts."""
import http.server, pathlib, sys
H = pathlib.Path(__file__).resolve().parent; W = H.parent.parent / "web"
T = {".js": "text/javascript", ".css": "text/css", ".html": "text/html; charset=utf-8", ".txt": "text/plain"}
class S(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        p = self.path.split("?")[0].split("#")[0]
        f = H / "demo.html" if p == "/" else H / "mock.js" if p == "/mock.js" else W / "index.html" if p == "/app/" else (W / p[5:]) if p.startswith("/app/") and "/" not in p[5:] and ".." not in p else None
        if not f or not f.is_file(): self.send_error(404); return
        b = f.read_bytes()
        if p == "/app/": b = b.replace(b'<script src="config.js">', b'<script src="/mock.js"></script><script src="config.js">', 1)
        self.send_response(200); self.send_header("Content-Type", T.get(f.suffix, "application/octet-stream")); self.send_header("Cache-Control", "no-store"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 8137), S).serve_forever()
