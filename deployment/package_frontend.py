from pathlib import Path
import zipfile

root = Path(__file__).resolve().parents[1]
dist = root / 'deployment' / 'frontend' / 'dist'
out = root / 'deployment' / 'frontend' / 'relooking-client-sync.zip'
files = sorted(p for p in dist.rglob('*') if p.is_file())
assert (dist / 'index.html').is_file(), 'index.html absent à la racine'
assert not any(p.name.startswith('.env') for p in files), 'Fichier de secrets détecté'
app = (dist / 'app.html').read_text(encoding='utf-8')
assert "location.href='/tresorerie.html'" in app, 'Correction Trésorerie absente'
assert '/runtime-config.js' in app and '/api-base.js' in app, 'Configuration backend absente'
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as archive:
    for file in files:
        archive.write(file, file.relative_to(dist).as_posix())
with zipfile.ZipFile(out) as archive:
    names = archive.namelist()
    assert 'index.html' in names and 'app.html' in names and 'tresorerie.html' in names
    assert not any(name.startswith('dist/') for name in names)
print({'files': len(files), 'uncompressedBytes': sum(p.stat().st_size for p in files), 'zipBytes': out.stat().st_size, 'zip': str(out)})
assert out.stat().st_size < 64 * 1024 * 1024, 'Archive supérieure à 64 Mio'
