from pathlib import Path
import re

root = Path(__file__).resolve().parent / 'frontend'
local = (root / 'dist' / 'app.html').read_text(encoding='utf-8')
public = (root / '.published-app.html').read_text(encoding='utf-8')
local_lines = local.splitlines()
public_lines = public.splitlines()
print('lineCounts', len(local_lines), len(public_lines))
print('localTail', list(map(repr, local_lines[-4:])))
print('publicTail', list(map(repr, public_lines[-4:])))
for index, (left, right) in enumerate(zip(local_lines[4:], public_lines[4:]), start=5):
    if left != right:
        print('firstDifferenceAfterHeader', index, repr(left[:500]), repr(right[:500]))
        break
else:
    print('allSharedLinesAfterHeaderIdentical', True)
for marker in ['load:loadServerInvoices', '/client-official.js?v=1', '/runtime-config.js']:
    print(marker, {'local': marker in local, 'public': marker in public})
