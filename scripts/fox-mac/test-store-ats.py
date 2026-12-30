"""Serve one response on this Mac's LAN address to the disposable Store probe."""

import http.server
import ipaddress
import subprocess
import sys
import threading


class Probe(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"FoxApp ATS")


address = ipaddress.IPv4Address(sys.argv[2])
if not any(address in ipaddress.ip_network(cidr) for cidr in (
    "192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12", "100.64.0.0/10"
)):
    sys.exit("Provide this Mac's private LAN IPv4 address")

with http.server.HTTPServer((str(address), 0), Probe) as server:
    threading.Thread(target=server.handle_request, daemon=True).start()
    url = "http://%s:%d/" % server.server_address
    subprocess.run([sys.argv[1], url], timeout=12, check=True)
