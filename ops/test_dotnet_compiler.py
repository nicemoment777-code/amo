"""Compiler contract tests use temporary synthetic packages, never a private key."""
import base64
import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from zipfile import ZipFile
import dotnet_compiler as compiler


class MicrosoftCompilerTests(unittest.TestCase):
    def test_inspector_creates_output_directory_in_a_clean_checkout(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            def run(command,**kwargs):
                if any(value.startswith('/out:') for value in command):
                    self.assertTrue((root/'build').is_dir())
                return SimpleNamespace(stdout='{}')
            with patch.object(compiler,'ROOT',root),patch.object(compiler,'toolchain',return_value=(root/'csc.exe',root/'refs')),patch.object(compiler.subprocess,'run',side_effect=run):
                compiler.inspect_assembly(root/'Setup.exe',root/'refs')

    def package(self,folder,entry='tasks/net472/csc.exe',content=b'synthetic-not-executable'):
        output=io.BytesIO()
        with ZipFile(output,'w') as archive: archive.writestr(entry,content)
        value=output.getvalue()
        spec={'id':'synthetic','version':'1.0','size':len(value),'sha512':base64.b64encode(hashlib.sha512(value).digest()).decode()}
        (folder/'synthetic.1.0.nupkg').write_bytes(value)
        return spec

    def test_compiler_never_uses_machine_defaults_or_mono_reference_libraries(self):
        refs=Path('test-net48-refs');csc=Path('test-microsoft-csc.exe')
        command=compiler.compiler_command(csc,refs,[Path('Setup.cs')],Path('Setup.exe'))
        self.assertIn('/noconfig',command);self.assertIn('/nostdlib+',command)
        self.assertNotIn('mcs',command)
        actual=[value.removeprefix('/reference:') for value in command if value.startswith('/reference:')]
        self.assertEqual(actual,[str(refs/(name+'.dll')) for name in compiler.REFERENCE_NAMES])
        self.assertTrue(all(Path(value).parent==refs for value in actual))
        self.assertEqual(compiler.PACKAGES['compiler']['id'],'microsoft.net.compilers.toolset')
        self.assertEqual(compiler.PACKAGES['references']['id'],'microsoft.netframework.referenceassemblies.net48')
        for spec in compiler.PACKAGES.values(): self.assertEqual(len(base64.b64decode(spec['sha512'])),64)

    def test_cached_package_is_verified_and_extracted_compiler_is_restored(self):
        with tempfile.TemporaryDirectory() as folder:
            cache=Path(folder);spec=self.package(cache)
            with patch.object(compiler,'urlopen',side_effect=AssertionError('No network expected')):
                directory=compiler.package_directory(spec,cache)
                target=directory/'tasks'/'net472'/'csc.exe'
                self.assertEqual(target.read_bytes(),b'synthetic-not-executable')
                target.write_bytes(b'tampered')
                self.assertEqual(compiler.package_directory(spec,cache),directory)
                self.assertEqual(target.read_bytes(),b'synthetic-not-executable')
                (cache/'synthetic.1.0.nupkg').write_bytes(b'corrupt')
                with self.assertRaisesRegex(RuntimeError,'SHA512'):
                    compiler.package_directory(spec,cache)

    def test_known_hash_does_not_allow_archive_path_escape(self):
        with tempfile.TemporaryDirectory() as folder:
            cache=Path(folder);spec=self.package(cache,'../escape.exe')
            with self.assertRaisesRegex(RuntimeError,'Unsafe'):
                compiler.package_directory(spec,cache)
            self.assertFalse((cache/'escape.exe').exists())

    def test_public_and_private_entrypoints_use_same_pinned_compiler(self):
        workflow=(compiler.ROOT/'.github'/'workflows'/'private-installer.yml').read_text(encoding='utf-8')
        self.assertNotIn('mcs -',workflow)
        self.assertEqual(workflow.count('python3 ops/dotnet_compiler.py'),4)
        self.assertIn('--verify-pins',workflow)
        self.assertLess(workflow.index('--check-runtime'),workflow.index('PRECONNECTED:'))
        self.assertLess(workflow.index('--check-current-version'),workflow.index('mono extract.exe'))
        for name in ('build-personal-installer.ps1','test-personal-installer.ps1'):
            source=(compiler.ROOT/'ops'/name).read_text(encoding='utf-8-sig')
            self.assertIn('ops/dotnet_compiler.py',source)
            self.assertNotIn('Framework64/v4.0.30319/csc.exe',source)
        source=(compiler.ROOT/'desktop'/'build.py').read_text(encoding='utf-8')
        self.assertIn('from dotnet_compiler import compile_csharp,inspect_assembly',source)
        self.assertNotIn('v4.0.30319',source)
        inspector=(compiler.ROOT/'ops'/'InspectDotNetAssembly.cs').read_text(encoding='utf-8')
        self.assertNotIn('System.Web',inspector)
        self.assertNotIn('JavaScriptSerializer',inspector)

    def test_stale_public_payload_is_rejected_before_private_packaging(self):
        import re
        expected=re.search(r'AssemblyVersion\("([0-9.]+)"\)',(compiler.ROOT/'desktop'/'AppInfo.cs').read_text())[1]
        compiler.check_current_version({'version':expected})
        with self.assertRaisesRegex(RuntimeError,'publish the matching public installer first'):
            compiler.check_current_version({'version':'0.0.0.0'})


if __name__=='__main__': unittest.main()
