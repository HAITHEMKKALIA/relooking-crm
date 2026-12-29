from pathlib import Path
import zipfile

root = Path(__file__).parent / 'frontend' / 'dist'
out = Path(__file__).parent / 'relooking-frontend-20261225-suppression-client.zip'
files = sorted(file for file in root.rglob('*') if file.is_file())
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as archive:
    for file in files:
        archive.write(file, file.relative_to(root).as_posix())
with zipfile.ZipFile(out) as archive:
    names = archive.namelist()
    print('index racine :', 'index.html' in names)
    print('séparateurs valides :', all('\\' not in name for name in names))
    print('fichiers :', len(names))
print('taille :', out.stat().st_size)
