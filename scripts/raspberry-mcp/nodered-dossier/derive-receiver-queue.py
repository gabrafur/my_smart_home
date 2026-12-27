"""Apply the audited queue integration to the exact installed receiver baseline."""
from hashlib import sha256
from pathlib import Path
import sys


BASELINE_SHA256 = 'be044b0bd9a10c9f3b624f03f145a13e45d9ae632e869141b29acfaccf35ab43'
EDITS = (
    (1, 2, (
        'import base64,contextlib,fcntl,hashlib,hmac,json,os,re,sys,subprocess,time,types,stat\n'
    )),
    (174, 175, (
        'def read_plan(co,ready,key,ch,operation=None):\n'
    )),
    (181, 182, (
        '            return locked_plan(co,ready,key,ch,operation)\n'
    )),
    (188, 189, (
        'def locked_plan(co,ready,key,ch,operation=None):\n'
    )),
    (203, 203, (
        '        if prior is not None:\n'
        "            need(operation is None or operation==prior['operation'])\n"
        "            operation=prior['operation']\n"
        "        paths=(r.STATE/'operations').iterdir()\n"
        '        if operation is not None:\n'
        '            checkid(operation,32)\n'
        "            exact=r.STATE/'operations'/operation\n"
        '            paths=(exact,) if present_or_fail(exact) else ()\n'
    )),
    (204, 210, (
        '        for folder in paths:\n'
        "            if not re.fullmatch('[a-f0-9]{32}',folder.name) or folder.stat().st_mtime*1000<start-2000:\n"
        '                continue\n'
        "            if {item.name for item in folder.iterdir()}!={'plan.json'}:\n"
        '                continue\n'
        "            path=folder/'plan.json'\n"
        "            created=read(path)['created_at']\n"
        '            if start<=created*1000<=start+300000:\n'
        '                candidates.append(((created,path.stat().st_mtime_ns),folder.name))\n'
    )),
    (211, 212, (
        '        selected=None\n'
        '        for order,candidate in sorted(candidates):\n'
        '            if selected is not None and order!=selected[0]:\n'
        '                break\n'
        '            try:\n'
        '                _,plan=r.inspect(key,candidate)\n'
        '            except ValueError:\n'
        '                if operation is not None:\n'
        '                    raise\n'
        '                continue\n'
        '            if selected is not None:\n'
        "                raise ValueError('legacy_plan_creation_order_unconfirmed')\n"
        '            selected=(order,plan)\n'
        "        if selected is None and prior is None:return {'pending':True,'reason':'await_plan'}\n"
        '        need(selected is not None and not co.revoked())\n'
        '        p=selected[1]\n'
    )),
    (222, 223, (
        'def pending_marker_sha256():\n'
        '    try:\n'
        '        folder=os.open(LINK,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)\n'
        '        try:\n'
        '            info=os.fstat(folder)\n'
        '            if info.st_uid!=1002 or stat.S_IMODE(info.st_mode)!=0o700:return None\n'
        "            fd=os.open('pending',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=folder)\n"
        '            try:\n'
        '                start=os.fstat(fd)\n'
        '                if not (stat.S_ISREG(start.st_mode) and start.st_uid==1002 and start.st_nlink==1\n'
        '                        and start.st_size==32):return None\n'
        '                value=os.read(fd,33)\n'
        "                after=os.stat('pending',dir_fd=folder,follow_symlinks=False)\n"
        '                before=(start.st_dev,start.st_ino,start.st_size,start.st_ctime_ns,start.st_mtime_ns)\n'
        '                if not (after.st_uid==1002 and after.st_nlink==1 and stat.S_ISREG(after.st_mode)):return None\n'
        '                if before!=(after.st_dev,after.st_ino,after.st_size,after.st_ctime_ns,after.st_mtime_ns):return None\n'
        "                if re.fullmatch(rb'[a-f0-9]{32}',value):return sha(value)\n"
        '            finally:os.close(fd)\n'
        '        finally:os.close(folder)\n'
        '    except OSError:return None\n'
        '    return None\n'
        '\n'
        '\n'
        'def main(action,req,write_ready=None,round_guard=None,queue_export=None):\n'
    )),
    (249, 250, (
        "        key=read(STORE/'selected.json')['profile']\n"
        '        job=queue_export(None,key) if queue_export is not None else None\n'
        '        manifest,bundle=profile(key)\n'
        '        if queue_export is not None:\n'
        '            delegation=queue_export(manifest,key,job)\n'
        "            if delegation is not None:bundle['queue_ready']=delegation\n"
        '        return bundle\n'
    )),
    (263, 263, (
        '        need(round_guard is not None)\n'
        '        operation=round_guard(m,req)\n'
        '        if operation is not None:\n'
        "            reservation['operation_id']=operation\n"
    )),
    (268, 269, (
        "        return {'ready':True, **({'operation_id': operation} if operation is not None else {})}\n"
    )),
    (273, 274, (
        "    operation=saved.get('operation_id')\n"
        "    if action=='plan':return read_plan(co,ready,key,ch,operation)\n"
        '    if operation is not None:\n'
        "        need(req['evidence']['plan']['operation']==operation)\n"
    )),
    (276, 276, (
        "    action=''\n"
        '    no_round_started=False\n'
        '    pending_sha=None\n'
        '    queue_state={}\n'
    )),
    (284, 285, (
        '            admin=None\n'
        "            if action in ('export','ready','plan','submitVerified'):\n"
    )),
    (288, 289, (
        '                try:\n'
        '                    stack.enter_context(admin.exclusive(time.time()))\n'
        '                except ValueError as error:\n'
        "                    if action != 'plan' or str(error) != 'channel_busy':\n"
        '                        raise\n'
        '                    print(\'{"pending":true,"reason":"administrative_busy"}\')\n'
        '                    sys.exit(0)\n'
    )),
    (290, 295, (
        "                if action=='ready':write_ready=admin.write_new\n"
    )),
    (301, 302, (
        "            if action in ('export','ready','plan','submitVerified'):\n"
        "                stage='deployment_queue'\n"
        '                queue=stack.enter_context(admin.deployment_queue(issuer_locked=True))\n'
        '                queue.refresh()\n'
        "            if action=='ready':\n"
        "                challenge=request['record']['challenge']\n"
        '                checkid(challenge,64)\n'
        "                no_round_started=(not any(present_or_fail(STORE/(kind+'-'+challenge))\n"
        "                                          for kind in ('ready','inspected','used'))\n"
        "                    and not any(row.get('challenge')==challenge for row in queue.active()))\n"
        '                if no_round_started:pending_sha=pending_marker_sha256()\n'
        '                conflict=admin.dossier_selection_conflict()\n'
        '                if conflict:\n'
        "                    stage='administrative_decision'\n"
        "                    queue_state={k:v for k,v in conflict.items() if k not in ('operation_id','plan_id')}\n"
        "                    raise ValueError(conflict['reason'])\n"
        "                credentials=request.pop('queue_ready',None)\n"
        '                def round_guard(manifest,ready):\n'
        '                    global no_round_started\n'
        '                    operation=admin.reserve_nodered_round(queue,manifest,ready,credentials)\n'
        '                    no_round_started=False\n'
        '                    return operation\n'
        '                try:\n'
        '                    result=main(action,request,write_ready,round_guard)\n'
        '                except admin.QueueBlocked as pending:\n'
        '                    queue_state=pending.receipt\n'
        '                    raise\n'
        "            elif action=='export':\n"
        "                credentials=request.pop('queue_delegation',None)\n"
        "                selected=read(STORE/'selected.json')['profile']\n"
        '                if credentials is not None:\n'
        "                    existing=queue.lookup('id',credentials.get('id'))\n"
        "                    token=credentials.get('token')\n"
        "                    no_round_started=bool(existing and type(token) is str and existing.get('ready_delegation')\n"
        "                        and hmac.compare_digest(existing['ready_delegation'],sha(token.encode()))\n"
        "                        and existing['state'] in ('booked','waiting','offered','claimed','selected'))\n"
        '                else:\n'
        "                    no_round_started=not any(row['state']=='round' and row.get('profile')==selected\n"
        '                                             for row in queue.active())\n'
        '                if no_round_started:pending_sha=pending_marker_sha256()\n'
        '                conflict=admin.dossier_selection_conflict()\n'
        '                if conflict:\n'
        "                    stage='administrative_decision'\n"
        "                    queue_state={k:v for k,v in conflict.items() if k not in ('operation_id','plan_id')}\n"
        "                    raise ValueError(conflict['reason'])\n"
        '                export_job=None\n'
        '                def queue_export(manifest,key,job=None):\n'
        '                    global export_job\n'
        '                    if manifest is None:\n'
        '                        export_job=admin.reserve_nodered_export(queue,key,credentials)\n'
        '                        return export_job\n'
        '                    return admin.export_nodered_delegation(queue,manifest,key,credentials,job)\n'
        '                try:\n'
        '                    result=main(action,request,write_ready,queue_export=queue_export)\n'
        '                except admin.QueueBlocked as pending:\n'
        '                    queue_state=pending.receipt\n'
        "                    if pending.receipt.get('no_round_started') is False:no_round_started=False\n"
        '                    raise\n'
        '                except Exception:\n'
        "                    if no_round_started and export_job and export_job['auth'] is None:\n"
        '                        queue.cancel(export_job)\n'
        "                        queue.refuse(export_job,'profile_export_refused','not_started')\n"
        '                        queue_state=queue.public(export_job)\n'
        '                    raise\n'
        "            elif action in ('plan','submitVerified'):\n"
        "                challenge=request['challenge'] if action=='plan' else request['evidence']['record']['challenge']\n"
        "                admin.check_nodered_round(queue,request['key'],challenge)\n"
        '                result=main(action,request,write_ready)\n'
        '            else:\n'
        '                result=main(action,request,write_ready)\n'
    )),
    (303, 305, (
        '    except Exception as error:\n'
        '        response=dict(verified=False,blocked=True,stage=stage)\n'
        "        if action=='plan' and isinstance(error,ValueError) and str(error)=='legacy_plan_creation_order_unconfirmed':\n"
        "            response['reason']='legacy_plan_creation_order_unconfirmed'\n"
        "        if action in ('export','ready'):\n"
        "            reason=str(error) if isinstance(error,ValueError) and re.fullmatch('[a-z_]{1,64}',str(error)) else stage\n"
        '            response.update(queue_state)\n'
        "            response.update(reason=queue_state.get('reason',reason),\n"
        "                            state=queue_state.get('state','refused'),no_round_started=no_round_started)\n"
        "            if no_round_started and pending_sha is not None:response['pending_sha256']=pending_sha\n"
        '        print(json.dumps(response));sys.exit(1)\n'
    )),
)


def derive(body):
    if sha256(body).hexdigest() != BASELINE_SHA256:
        raise ValueError('receiver_baseline_changed')
    lines = body.decode().splitlines(keepends=True)
    for before, after, replacement in reversed(EDITS):
        lines[before:after] = replacement.splitlines(keepends=True)
    candidate = ''.join(lines)
    compile(candidate, '<receiver candidate>', 'exec')
    return candidate.encode()


if __name__ == '__main__':
    source, destination = map(Path, sys.argv[1:])
    with destination.open('xb') as output:
        output.write(derive(source.read_bytes()))
