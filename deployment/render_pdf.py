import sys
from pathlib import Path
import pypdfium2 as pdfium

source = Path(sys.argv[1])
target = Path(sys.argv[2])
target.parent.mkdir(parents=True, exist_ok=True)
document = pdfium.PdfDocument(str(source))
if len(document) != 1:
    raise RuntimeError(f'Une seule page attendue, obtenu : {len(document)}')
image = document[0].render(scale=1.67).to_pil()
image.save(target, optimize=True)
print(f'{target}\t{target.stat().st_size}\t{image.width}x{image.height}')
