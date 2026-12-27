"""Check the distributed package against the runtime sources, offline."""
from hashlib import sha256
from pathlib import Path
import tarfile

root = Path(__file__).resolve().parents[1]
pkg = root / 'dist/usb-diagnostics-any.rpkg'
expected = {'manifest.json', 'web/index.html', 'web/style.css',
            'web/app.js', 'web/host.js', 'web/archive.js'}
digest = sha256(pkg.read_bytes()).hexdigest()
if (pkg.parent / 'SHA256SUMS').read_text().strip() != f'{digest}  {pkg.name}':
    raise SystemExit('SHA-256 mismatch')
with tarfile.open(pkg, 'r:gz') as contents:
    for entry in contents:
        if entry.name not in expected or not entry.isfile():
            raise SystemExit(f'Unexpected package entry: {entry.name}')
        expected.remove(entry.name)
        source = (root / 'plugin' / entry.name).read_bytes()
        if entry.size != len(source) or contents.extractfile(entry).read() != source:
            raise SystemExit(f'Source mismatch: {entry.name}')
if expected:
    raise SystemExit(f'Missing files: {expected}')
print(f'OK  {pkg.name}  {pkg.stat().st_size} bytes  {digest}')
