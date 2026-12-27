"""Build the reviewed receiver change from the exact read-only installed baseline."""
import hashlib
from pathlib import Path
import sys

BASELINE_SHA256 = 'f69756f9ee9200a6c36b886fb99a91612f0673148e330429f5a38c19879fb363'


def replace_once(source, before, after):
    if source.count(before) != 1:
        raise ValueError('receiver_context_changed')
    return source.replace(before, after)


def derive(body):
    if hashlib.sha256(body).hexdigest() != BASELINE_SHA256:
        raise ValueError('receiver_baseline_changed')
    source = body.decode()
    source = replace_once(source, 'import base64,fcntl,hashlib,', 'import base64,contextlib,fcntl,hashlib,')
    source = replace_once(source, "BASE=Path('/usr/local/lib/raspberry-nodered-review/pc')",
                          "BASE=Path('/usr/local/lib/raspberry-nodered-review/pc')\n"
                          "ADMIN=Path('/usr/local/lib/raspberry-admin-approval/admin_approval.py')")
    source = replace_once(source, "def main(action,req):", "def main(action,req,write_ready=None):")
    source = replace_once(source,
        """        payload=json.dumps(req,ensure_ascii=False,allow_nan=False,separators=(',',':')).encode()
        r.write_new(marker,dict(payload=b64(payload),digest=sha(payload)))
        return {'ready':True}
""",
        """        assigned=req['record']['assignedAt']
        need(type(assigned) is int and assigned<=time.time()*1000<assigned+300000)
        payload=json.dumps(req,ensure_ascii=False,allow_nan=False,separators=(',',':')).encode()
        reservation=dict(payload=b64(payload),digest=sha(payload))
        if present_or_fail(marker):
            need(read(marker)==reservation)
        else:
            need(write_ready is not None)
            write_ready(marker,r.raw(reservation)+b'\\n')
        return {'ready':True}
""")
    start = source.index("        with open(STORE/'issuer.lock','a') as lock:\n", source.index("if __name__=='__main__':"))
    end = source.index("        print(json.dumps(result,separators=(',',':')))\n", start)
    source = source[:start] + """        action=sys.argv[1]
        request=r.load(data)
        with contextlib.ExitStack() as stack:
            write_ready=None
            if action=='ready':
                stage='administrative_lock'
                pin=sha(r.read(ADMIN))
                admin=module(ADMIN,pin)
                stack.enter_context(admin.exclusive(time.time()))
                need(sha(r.read(ADMIN))==pin)
                conflict=admin.dossier_selection_conflict()
                if conflict:
                    print(json.dumps(dict(verified=False,blocked=True,stage=stage,**conflict)))
                    sys.exit(1)
                write_ready=admin.write_new
            lock=stack.enter_context(open(STORE/'issuer.lock','a'))
            stage='issuer_lock'
            try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:
                if action!='plan':raise
                print('{"pending":true,"reason":"issuer_busy"}');sys.exit(0)
            result=main(action,request,write_ready)
""" + source[end:]
    compile(source, '<candidate-receiver>', 'exec')
    return source.encode()


if __name__ == '__main__':
    baseline, output = map(Path, sys.argv[1:])
    body = derive(baseline.read_bytes())
    with output.open('xb') as target:
        target.write(body)
    print(hashlib.sha256(body).hexdigest())
