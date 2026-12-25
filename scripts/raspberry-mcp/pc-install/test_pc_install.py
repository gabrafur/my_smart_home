"""Isolated tests with a stand-in for the Raspberry. Nothing is installed."""
import hashlib,io,json,os,subprocess,sys,tarfile,tempfile,types,unittest
from pathlib import Path
from unittest import mock
CODE=Path(__file__).with_name('casa-pc-instalar')
def tar(files,link=False):
    b=io.BytesIO()
    with tarfile.open(fileobj=b,mode='w') as t:
        for n,d in files.items():
            i=tarfile.TarInfo(n);i.size=len(d)
            if link:i.type=tarfile.SYMTYPE;i.linkname='/etc/passwd';i.size=0
            t.addfile(i,io.BytesIO(d))
    return b.getvalue()
class T(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.root=Path(t.name)
        self.m=types.ModuleType('m');exec(compile(CODE.read_bytes(),'m','exec'),vars(self.m))
        self.m.USED=self.root/'used';self.state='applied';self.proof=self.root/'ran'
        self.pkg=tar({'instalar.sh':f'echo ran >> {self.proof}'.encode()})
    def plan(self,pkg,**k):
        sha=hashlib.sha256(pkg).hexdigest()
        p=dict(domain='access',risk='high',scripts={},files=[dict(path=f'/usr/local/lib/pc-install-{sha}.json',before=None,after=['x',384,0,0])],summary='ç')|k
        return p,hashlib.sha256(json.dumps(p,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()[:32]
    def run_(self,pkg,plan,ident):
        def remote(c):
            assert ident in c
            return self.state.encode()+b'\n' if ' status ' in c else json.dumps(plan).encode()
        real=tempfile.TemporaryDirectory
        self.m.remote=remote
        stdin=types.SimpleNamespace(buffer=io.BytesIO(pkg))
        with mock.patch.object(os,'geteuid',lambda:0),mock.patch.object(sys,'stdin',stdin),mock.patch.object(tempfile,'TemporaryDirectory',lambda **k:real()):
            return self.m.main([ident])
    def refuse(self,why,pkg,plan,ident):
        with self.assertRaisesRegex(ValueError,why):self.run_(pkg,plan,ident)
        self.assertFalse(self.proof.exists())
    def test_once(self):
        p,i=self.plan(self.pkg);self.assertEqual(self.run_(self.pkg,p,i),0);self.assertEqual(self.proof.read_text(),'ran\n')
        with self.assertRaisesRegex(ValueError,'already_used'):self.run_(self.pkg,p,i)
        self.assertEqual(self.proof.read_text(),'ran\n')
    def test_refusals(self):
        p,i=self.plan(self.pkg)
        self.refuse('plan_for_something_else',self.pkg+b'\0'*10240,p,i)
        self.refuse('plan_altered',self.pkg,p|{'summary':'other'},i)
        for k in (dict(risk='medium'),dict(domain='maintenance'),dict(scripts={'check':1})):
            q,j=self.plan(self.pkg,**k);self.refuse('plan_for_something_else',self.pkg,q,j)
        for s in ('declined','rolled_back','prepared','uncertain','expired',''):
            self.state=s;self.refuse('not_approved',self.pkg,p,i)
        self.state='applied'
        for bad in (tar({'other':b'x'}),tar({'instalar.sh':b''},link=True)):
            q,j=self.plan(bad);self.refuse('package_content',bad,q,j)
        with self.assertRaises(ValueError):self.m.main(['../x'])
unittest.main()
