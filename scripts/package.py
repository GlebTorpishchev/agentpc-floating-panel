"""Build a local VSIX without a marketplace account or globally installed packaging tools."""
import json
from pathlib import Path
import sys
import zipfile
from xml.sax.saxutils import escape

root = Path(__file__).resolve().parent.parent
package = json.loads((root / 'package.json').read_text(encoding='utf-8'))
output = Path(sys.argv[1]).resolve()
if output.exists():
    raise SystemExit(f'Output already exists: {output.name}')
identity = {k: escape(package[k]) for k in ('name', 'version', 'publisher', 'displayName', 'description')}
manifest = f'''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
 <Metadata><Identity Language="en-US" Id="{identity['name']}" Version="{identity['version']}" Publisher="{identity['publisher']}"/><DisplayName>{identity['displayName']}</DisplayName><Description xml:space="preserve">{identity['description']}</Description><Tags>tts,accessibility,codex,agents</Tags><Categories>Other</Categories><License>extension/LICENSE</License><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.146.0"/><Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui"/><Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true"/></Properties></Metadata>
 <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/>
 <Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true"/></Assets>
</PackageManifest>'''
content_types = '''<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="cjs" ContentType="application/javascript"/><Default Extension="html" ContentType="text/html"/><Default Extension="css" ContentType="text/css"/><Default Extension="md" ContentType="text/markdown"/><Default Extension="vsixmanifest" ContentType="text/xml"/><Default Extension="txt" ContentType="text/plain"/></Types>'''
files = []
content_types = content_types.replace('</Types>', '<Default Extension="exe" ContentType="application/octet-stream"/><Default Extension="cs" ContentType="text/plain"/><Default Extension="py" ContentType="text/plain"/></Types>')
content_types = content_types.replace('</Types>', '<Default Extension="svg" ContentType="image/svg+xml"/><Default Extension="png" ContentType="image/png"/></Types>')
content_types = content_types.replace('</Types>', '<Default Extension="gz" ContentType="application/gzip"/></Types>')
for name in ('src', 'dist', 'media', 'scripts', 'test'):
    files += [p for p in (root / name).rglob('*') if p.is_file() and '__pycache__' not in p.parts]
files += [root / n for n in ('package.json', 'package-lock.json', 'README.md', 'LICENSE', 'LICENSE-ws')]
files += [p for p in (root / 'docs').glob('*') if p.is_file() and p.suffix in {'.md', '.png'}]
with zipfile.ZipFile(output, 'x', zipfile.ZIP_DEFLATED) as archive:
    archive.writestr('extension.vsixmanifest', manifest)
    archive.writestr('[Content_Types].xml', content_types)
    for file in sorted(files):
        archive.write(file, 'extension/' + file.relative_to(root).as_posix())
print(json.dumps({'file': str(output), 'bytes': output.stat().st_size, 'files': len(files)}, ensure_ascii=False))
