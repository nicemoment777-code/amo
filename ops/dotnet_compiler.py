"""Pinned Microsoft Roslyn + Windows .NET 4.8 references for every installer.

Mono may host csc.exe on Linux; Mono mcs and Mono reference assemblies are never
used to compile the Windows program. NuGet SHA512 values were read from the
official registration/catalog API on 2026-12-11. No customer payload is logged.
"""
import argparse
import base64
import hashlib
import gzip
import json
import os
import re
from pathlib import Path, PurePosixPath
import subprocess
import sys
from urllib.request import urlopen
import uuid
from zipfile import ZipFile

ROOT=Path(__file__).resolve().parent.parent
PACKAGES={
    'compiler':{
        'id':'microsoft.net.compilers.toolset','version':'4.8.0',
        'sha512':'eIFAj8rybLqYjomTkx7VLlMGXt2sz+zQ7EZ/VNRVWfEg9l5SQhvAlo07lcQMYN/bINs/B3tV7b0oKxDXSOk3pg==',
        'size':21868065,
    },
    'references':{
        'id':'microsoft.netframework.referenceassemblies.net48','version':'1.0.3',
        'sha512':'XWKgyeNadNcTQaIVvQB8BrdCNrEar6fo/de1OdQRZ9HFy0jcBSaM8IV5q64ZampsSnC8AlTsACaGZUuoFw41RA==',
        'size':20997929,
    },
}
REFERENCE_NAMES=('mscorlib','System','System.Core','System.Drawing','System.Windows.Forms',
    'System.Security','System.Web.Extensions','System.IO.Compression','System.IO.Compression.FileSystem','Microsoft.CSharp')


def package_url(spec):
    return f"https://api.nuget.org/v3-flatcontainer/{spec['id']}/{spec['version']}/{spec['id']}.{spec['version']}.nupkg"


def package_valid(path,spec):
    if path.stat().st_size!=spec['size']: return False
    with path.open('rb') as stream:
        digest=hashlib.file_digest(stream,'sha512').digest()
    return base64.b64encode(digest).decode('ascii')==spec['sha512']


def verify_pins():
    """Read only official metadata, useful when deliberately changing a pin."""
    for spec in PACKAGES.values():
        url=f"https://api.nuget.org/v3/registration5-gz-semver2/{spec['id']}/{spec['version']}.json"
        registration=read_api_json(url)
        catalog_url=registration['catalogEntry']
        if not catalog_url.startswith('https://api.nuget.org/v3/catalog0/data/'):
            raise RuntimeError('Unexpected official NuGet catalog location')
        catalog=read_api_json(catalog_url)
        if (catalog.get('packageHashAlgorithm'),catalog.get('packageHash'),catalog.get('packageSize'))!=('SHA512',spec['sha512'],spec['size']):
            raise RuntimeError('Pinned NuGet package does not match official catalog SHA512')


def read_api_json(url):
    with urlopen(url,timeout=60) as response: value=response.read(1024*1024)
    if value.startswith(b'\x1f\x8b'): value=gzip.decompress(value)
    return json.loads(value)


def package_directory(spec,cache):
    cache.mkdir(parents=True,exist_ok=True)
    name=f"{spec['id']}.{spec['version']}"
    package=cache/(name+'.nupkg')
    if not package.exists():
        temporary=cache/(name+'.'+uuid.uuid4().hex+'.tmp')
        try:
            with urlopen(package_url(spec),timeout=90) as source,temporary.open('xb') as output:
                length=0
                while True:
                    block=source.read(1024*1024)
                    if not block: break
                    length+=len(block)
                    if length>spec['size']: raise RuntimeError('NuGet package exceeds pinned size')
                    output.write(block)
            if not package_valid(temporary,spec): raise RuntimeError('NuGet package SHA512 validation failed')
            os.replace(temporary,package)
        finally:
            temporary.unlink(missing_ok=True)
    if not package_valid(package,spec):
        raise RuntimeError('Cached NuGet package SHA512 validation failed; no compiler was run')
    directory=cache/name
    directory.mkdir(parents=True,exist_ok=True)
    # Re-extract from the authenticated package on every preparation. A stale or
    # altered extracted compiler/reference DLL can never replace the pinned one.
    with ZipFile(package) as archive:
        for info in archive.infolist():
            relative=PurePosixPath(info.filename)
            if relative.is_absolute() or '..' in relative.parts or '\\' in info.filename:
                raise RuntimeError('Unsafe NuGet archive entry')
            target=directory.joinpath(*relative.parts)
            if info.is_dir(): target.mkdir(parents=True,exist_ok=True);continue
            target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(archive.read(info))
    return directory


def toolchain(cache=None):
    cache=Path(cache) if cache else ROOT/'data'/'build-tools'/'dotnet'
    compiler=package_directory(PACKAGES['compiler'],cache)/'tasks'/'net472'/'csc.exe'
    references=package_directory(PACKAGES['references'],cache)/'build'/'.NETFramework'/'v4.8'
    if not compiler.is_file() or any(not (references/(name+'.dll')).is_file() for name in REFERENCE_NAMES):
        raise RuntimeError('Pinned Microsoft compiler/reference layout is incomplete')
    return compiler,references


def compiler_command(compiler,references,sources,output,*,target='exe',platform='anycpu',resources=(),icon=None,manifest=None):
    launcher=[str(compiler)] if os.name=='nt' else ['mono',str(compiler)]
    command=launcher+['/nologo','/noconfig','/nostdlib+','/deterministic+','/optimize+','/langversion:7.3','/codepage:65001',
        '/target:'+target,'/platform:'+platform]
    command+=['/reference:'+str(references/(name+'.dll')) for name in REFERENCE_NAMES]
    if icon: command+=['/win32icon:'+str(icon)]
    if manifest: command+=['/win32manifest:'+str(manifest)]
    command+=['/resource:'+str(path)+','+name for path,name in resources]
    command+=['/out:'+str(output)]+[str(source) for source in sources]
    return command


def compile_csharp(sources,output,**options):
    output=Path(output);output.parent.mkdir(parents=True,exist_ok=True)
    compiler,references=toolchain()
    subprocess.run(compiler_command(compiler,references,sources,output,**options),check=True)
    return references


def inspect_assembly(assembly,references,report=None):
    inspector=ROOT/'build'/'InspectDotNetAssembly.exe'
    inspector.parent.mkdir(parents=True,exist_ok=True)
    compiler,_=toolchain()
    subprocess.run(compiler_command(compiler,references,[ROOT/'ops'/'InspectDotNetAssembly.cs'],inspector),check=True)
    command=([str(inspector)] if os.name=='nt' else ['mono',str(inspector)])+[str(Path(assembly).resolve()),str(references)]
    result=subprocess.run(command,check=True,capture_output=True,text=True)
    value=json.loads(result.stdout)
    if report:
        Path(report).parent.mkdir(parents=True,exist_ok=True)
        Path(report).write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')
    return value


def check_current_version(metadata):
    source=(ROOT/'desktop'/'AppInfo.cs').read_text(encoding='utf-8-sig')
    match=re.search(r'\[assembly:\s*AssemblyVersion\("([0-9.]+)"\)\]',source)
    if not match or metadata.get('version')!=match[1]:
        raise RuntimeError('Public installer payload version does not match current AppInfo.cs; publish the matching public installer first')


def check_runtime():
    compiler,_=toolchain()
    command=([str(compiler)] if os.name=='nt' else ['mono',str(compiler)])+['/nologo','/version']
    subprocess.run(command,check=True)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--verify-pins',action='store_true')
    parser.add_argument('--kind',choices=('installer','extractor'))
    parser.add_argument('--payload');parser.add_argument('--token-file');parser.add_argument('--output')
    parser.add_argument('--inspect');parser.add_argument('--report')
    parser.add_argument('--check-current-version',action='store_true')
    parser.add_argument('--check-runtime',action='store_true')
    args=parser.parse_args()
    if args.verify_pins: verify_pins()
    if args.check_runtime: check_runtime()
    if args.check_current_version and not args.inspect: parser.error('--check-current-version requires --inspect')
    if args.inspect:
        _,references=toolchain();metadata=inspect_assembly(args.inspect,references,args.report)
        if args.check_current_version: check_current_version(metadata)
    if not args.kind: return
    if not args.output: parser.error('--output is required')
    if args.kind=='extractor':
        refs=compile_csharp([ROOT/'ops'/'ExtractInstallerPayload.cs',ROOT/'desktop'/'AppInfo.cs'],args.output)
    else:
        if not args.payload: parser.error('--payload is required for installer')
        resources=[(Path(args.payload),'payload.zip')]
        if args.token_file: resources.append((Path(args.token_file),'preconnected.token'))
        refs=compile_csharp([ROOT/'desktop'/'Setup.cs',ROOT/'desktop'/'AppInfo.cs'],args.output,
            target='winexe',resources=resources,icon=ROOT/'desktop'/'assets'/'snowbrick-printer.ico',manifest=ROOT/'desktop'/'windows.manifest')
    inspect_assembly(args.output,refs,args.report)


if __name__=='__main__': main()
