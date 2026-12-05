"""Regenerate release.json with the SHA-256 of every installed source file."""
import hashlib
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
FILES = ('vault_broker.py', 'bw_cli.py', 'cdp_browser.py', 'mcp_stdio.py', 'vault_admin.py', 'install.py',
         'health-publisher.mjs', 'ha-bridge.mjs', 'update-root.py', 'local_tools.py', 'vault_edge.py', 'vault_edge_admin.py',
         '../raspberry-mcp/remote-edge/edge.py', 'systemd/raspberry-vault-broker.service',
         'systemd/raspberry-vault-tunnel.service', 'systemd/raspberry-vault-ha-bridge.service',
         'systemd/raspberry-vault-edge.service')
release = {'schema_version': 1, 'bitwarden_cli': '2026.11.1', 'node': 'v22.23.5-linux-arm64',
           'node_tarball_sha256': '2babb9eb5264860d540849f4b064a6fbdebcdc323657d9d382ce23d313fd5e09',
           'files': {f: hashlib.sha256((HERE / f).read_bytes()).hexdigest() for f in FILES}}
(HERE / 'release.json').write_text(json.dumps(release, indent=2) + '\n')
print(json.dumps(release['files'], indent=1))
