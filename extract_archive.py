from pathlib import Path
from zipfile import ZipFile

root = Path.cwd()
archive = root / "application-relooking-crm-corrige.zip"
destination = root / "source"
destination.mkdir(exist_ok=True)

with ZipFile(archive) as zip_file:
    for member in zip_file.infolist():
        target = (destination / member.filename).resolve()
        if destination.resolve() not in target.parents and target != destination.resolve():
            raise RuntimeError(f"Chemin d'archive non sûr : {member.filename}")
    zip_file.extractall(destination)

print(f"Archive extraite dans : {destination}")
print(f"Nombre d'éléments : {len(zip_file.infolist())}")
