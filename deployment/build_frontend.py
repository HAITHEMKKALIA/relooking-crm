from pathlib import Path
import shutil

workspace = Path.cwd()
source = workspace / "source" / "relookingcrm-selecteur-couleur"
deployment = workspace / "deployment"
backend_url_file = deployment / "backend-url.txt"
if not backend_url_file.exists():
    raise SystemExit("Le fichier deployment/backend-url.txt est requis après publication du backend.")
backend_url = backend_url_file.read_text(encoding="utf-8").strip().rstrip("/")
if not backend_url.startswith("https://"):
    raise SystemExit("L’URL du backend publié doit être une URL HTTPS.")

dist = deployment / "frontend" / "dist"
if dist.exists():
    shutil.rmtree(dist)
dist.mkdir(parents=True)

files = [
    "index.html", "app.html", "tresorerie.html", "theme.css",
    "manifest.webmanifest", "icon-192.png", "icon-512.png", "sw.js",
    "business-client.js", "invoice-official.js", "crm-workflows.js", "permissions.js", "ui-fixes.js",
    "factures-reglements.js", "fiche-client.js", "client-official.js", "export-kit.js",
    "server-views.js", "client-views.js", "planning-payment.js"
]
for name in files:
    shutil.copy2(source / name, dist / name)
shutil.copy2(source / "public" / "manus-routes.json", dist / "manus-routes.json")
shutil.copy2(deployment / "api-base.js", dist / "api-base.js")

# L’hébergement statique ne résout pas /tresorerie vers /tresorerie/index.html.
# Adapter uniquement la destination technique dans la copie publiée, sans changer l’UI.
for name in ["app.html", "server-views.js"]:
    path = dist / name
    text = path.read_text(encoding="utf-8")
    text = text.replace("'/tresorerie'", "'/tresorerie.html'")
    path.write_text(text, encoding="utf-8")

integration_tag = '<link rel="icon" href="/icon-192.png"><script src="/runtime-config.js"></script><script src="/api-base.js"></script>'
for name in ["index.html", "app.html", "tresorerie.html"]:
    path = dist / name
    html = path.read_text(encoding="utf-8")
    head_end = html.find(">", html.find("<head"))
    if head_end < 0:
        raise RuntimeError(f"Balise head absente dans {name}")
    html = html[:head_end + 1] + integration_tag + html[head_end + 1:]
    path.write_text(html, encoding="utf-8")

# Permet au lien interne /tresorerie de fonctionner sur un hébergement statique.
tresorerie_dir = dist / "tresorerie"
tresorerie_dir.mkdir()
shutil.copy2(dist / "tresorerie.html", tresorerie_dir / "index.html")

(dist / "runtime-config.js").write_text(
    f'window.__RELOOKING_API_BASE__ = "{backend_url}";\n', encoding="utf-8"
)
print(f"Frontend statique préparé : {dist}")
