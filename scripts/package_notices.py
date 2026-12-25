"""Keep attribution intact when the package contains only part of the repository."""
import io
from pathlib import Path
import re
import shutil
import zipfile

ROOT = Path(__file__).resolve().parents[1]
NOTICES = 'THIRD_PARTY_NOTICES.md'


def render(spec, included, *, module=None):
    """Resolve links relative to the notice, which lives in META-INF in a JAR."""
    base = spec['repository'].removesuffix('.git') + '/blob/' + spec['version'] + '/'
    resources = f'native/android/{module}/src/main/resources/META-INF/' if module else None

    def link(match):
        path, fragment = match.groups()
        target = (ROOT / path).resolve()
        if not target.is_relative_to(ROOT) or not target.is_file():
            raise ValueError(f'Missing third-party notice target: {path}')
        local = path.removeprefix(resources) if resources else path
        if local not in included:
            local = base + path
        return '](' + local + (fragment or '') + ')'

    text = (ROOT / NOTICES).read_text(encoding='utf-8')
    return re.sub(r'\]\((?!#|\w+:)([^)#]+)(#[^)]*)?\)', link, text).encode()


def check_jar(data, module, spec):
    """Check the new JAR against its own module's licenses before freezing it."""
    resources = ROOT / 'native/android' / module / 'src/main/resources/META-INF'
    files = {name: ROOT / name for name in ('LICENSE', 'NOTICE')}
    files.update({p.relative_to(resources).as_posix(): p for p in resources.rglob('*') if p.is_file()})
    with zipfile.ZipFile(io.BytesIO(data)) as jar:
        for name, path in files.items():
            if jar.read('META-INF/' + name) != path.read_bytes():
                raise ValueError(f'Packaged attribution differs in {module}: {name}')
        if jar.read('META-INF/' + NOTICES) != render(spec, files, module=module):
            raise ValueError(f'Incorrect third-party notices in {module}')


def write_adapter_notices(output, spec):
    """Adapter packages carry the shared licenses directory alongside the notice."""
    for name in ('LICENSE', 'NOTICE'):
        shutil.copyfile(ROOT / name, output / name)
    shutil.copytree(ROOT / 'licenses', output / 'licenses')
    included = {p.relative_to(output).as_posix() for p in (output / 'licenses').rglob('*') if p.is_file()}
    included.update(('LICENSE', 'NOTICE'))
    (output / NOTICES).write_bytes(render(spec, included))
