"""Bounded, read-only evidence. Payloads are projected, never regex-redacted verbatim."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import stat
import subprocess
import time
import maintenance_diagnostics as d

ROOT=Path('/mnt/data/docker')
STAGES=('offsite-backup','dietpi','home-assistant-core','containers','codex-cli')
REASONS={'none','maintenance_busy','validation_busy','unknown_failure','remote_diverged',
 'network_unavailable','authentication_or_access','validation_node_red_layout','validation_failed',
 'remote_operation_failed','security_scan_failed','git_operation_in_progress','backup_release_hold_drift','completed','daily-offsite-backup-not-active',
 'metadata_coordination_unconfirmed','house_restored_metadata_disabled','backup_receipt_missing_after_failure'}
OFFSITE_STAGES = {
    'not_started', 'readiness', 'preflight_services', 'capture_with_services_stopped',
    'stage_bundle_in_home_assistant', 'home_assistant_backup_generation', 'remote_verification',
    'retention', 'rollback_continuation', 'completed',
}
OFFSITE_ERRORS = {
    'unclassified_error', 'eacces', 'eperm', 'enoent', 'enospc', 'erofs', 'timeout',
    'connection_refused', 'connection_reset', 'mqtt_metadata_backup_unconfirmed',
    'mqtt_metadata_backup_rescued', 'offsite_backup_receipt_missing_after_failure',
    'services_not_running_before', 'mqtt_metadata_contract', 'capture_unverified',
    'service_outage_exceeded', 'service_readiness_timeout', 'staging_already_exists',
    'home_assistant_backup_request_failed', 'backup_manager_not_ready', 'backup_job_missing',
    'backup_inventory_incomplete', 'external_backup_incomplete', 'external_backup_receipt_invalid',
    'external_upload_incomplete', 'remote_verification_timeout', 'backup_agent_changed',
    'retention_registry_missing',
}
STATUS={'success','failed','deferred','running'}

def timestamp(value, *, allow_offset=False):
    offset = r'(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)' if allow_offset else r'(?:Z|\+00:00)'
    if not isinstance(value, str) or not re.fullmatch(
            r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?' + offset, value):
        return None
    try:return dt.datetime.fromisoformat(value.replace('Z','+00:00')).timestamp()
    except ValueError:return None

def cause(error):
    if isinstance(error,FileNotFoundError):return 'source_missing'
    if isinstance(error,PermissionError):return 'source_permission_denied'
    if isinstance(error,subprocess.TimeoutExpired):return 'collection_timeout'
    return 'source_invalid_or_unavailable'

def bounded_command(argv, limit=262144, timeout=6):
    process=subprocess.Popen(argv,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=d.ENV)
    selector=selectors.DefaultSelector();chunks=[];size=0;end=time.monotonic()+timeout
    try:
        for stream in (process.stdout,process.stderr):
            os.set_blocking(stream.fileno(),False);selector.register(stream,selectors.EVENT_READ)
        while selector.get_map():
            if time.monotonic()>end:raise subprocess.TimeoutExpired('fixed_collector',timeout)
            for key,_ in selector.select(min(.1,max(0,end-time.monotonic()))):
                data=os.read(key.fd,8192)
                if not data:selector.unregister(key.fileobj);continue
                size+=len(data)
                if size>limit:raise ValueError('collection_size_limit')
                chunks.append(data)
        if process.wait(timeout=1)!=0:raise ValueError('collector_failed')
        return b''.join(chunks).decode('utf8',errors='replace')
    finally:
        selector.close()
        if process.poll() is None:process.kill()
        process.wait()
        process.stdout.close();process.stderr.close()

def fixed_tail(path,limit=131072):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        info=os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):raise ValueError('unsupported_source')
        start=max(0,info.st_size-limit);os.lseek(fd,start,os.SEEK_SET)
        text=os.read(fd,limit).decode('utf8',errors='replace')
        return text.split('\n',1)[-1] if start else text
    finally:os.close(fd)

# Use each producer's cadence. The monthly offsite test is due after 28 days;
# match the Home Assistant status producer's four-day tolerance.
DAILY_FRESHNESS = (26 * 3600, 'daily_cycle_plus_tolerance')
FRESHNESS = {
    'git_backup.result': DAILY_FRESHNESS,
    'git_backup.bounded_log': DAILY_FRESHNESS,
    'offsite.stage_result': DAILY_FRESHNESS,
    'offsite.last_success': DAILY_FRESHNESS,
    'offsite.last_restore_test': (32 * 86400, 'restore_cycle_plus_tolerance'),
}

def freshness(source):
    limit, basis = FRESHNESS.get(source, (3600, 'generic_window'))
    return limit, {'policy': 'producer_cadence_v1', 'max_age_seconds': limit, 'basis': basis}

def result_file(path, source, now=None):
    now=time.time() if now is None else now
    try:
        raw=d.read_fixed(path,8192)
        fields=dict(re.findall(r'\b([a-z_]+)=([^\s]+)',raw))
        status=fields.get('status') if fields.get('status') in STATUS else 'unknown'
        finished=timestamp(fields.get('finished_at'));started=timestamp(fields.get('started_at'))
        observed=finished or started
        row={'status':status,'reason':fields.get('reason') if fields.get('reason') in REASONS else 'not_reported_or_not_allowlisted',
             'finished_at':d.utc(finished) if finished else None,'started_at':d.utc(started) if started else None,
             'exit_code':int(fields['exit_code']) if re.fullmatch(r'\d{1,3}',fields.get('exit_code','')) else None,
             'operation_id':hashlib.sha256(fields['request_id'].encode()).hexdigest()[:32] if fields.get('request_id') else None}
        if source.startswith('offsite.'):
            for key, allowed in (('failed_stage', OFFSITE_STAGES), ('error_class', OFFSITE_ERRORS),
                                 ('success_receipt_error', OFFSITE_ERRORS)):
                row[key] = fields[key] if fields.get(key) in allowed else None
            backup_at = timestamp(fields.get('backup_timestamp'), allow_offset=True)
            row['backup_timestamp'] = d.utc(backup_at) if backup_at is not None else None
        for key in ('capture_verified','remote_verified','protected'):
            row[key]=fields.get(key)=='true' if fields.get(key) in ('true','false') else None
        row['components']=int(fields['components']) if re.fullmatch(r'\d{1,4}',fields.get('components','')) else None
        ttl,policy=freshness(source)
        value=d.evidence(source,row, 'failed' if status=='failed' else 'unknown',
                          error=None if observed else 'producer_timestamp_missing',observed=observed or now,now=now,
                          coverage=['latest_producer_result_only','success_not_proof_of_restoration'],ttl=ttl)
        value['freshness']=policy
        return value
    except (OSError,ValueError,UnicodeError) as error:
        return d.evidence(source,{'status':'unknown','reason':cause(error)},error=cause(error),now=now,
                          coverage=['latest_producer_result_unavailable'])

def queue(path,source,now=None):
    now=time.time() if now is None else now
    try:
        info=path.lstat()
        if not stat.S_ISREG(info.st_mode):raise ValueError('unsupported_source')
        raw=d.read_fixed(path,256).strip()
        # Never expose request contents. mtime is not a claimed creation time.
        row={'present':True,'mtime':d.utc(info.st_mtime),'age_seconds':max(0,now-info.st_mtime),
             'operation_id':hashlib.sha256(raw.encode()).hexdigest()[:32]}
        return d.evidence(source,row,coverage=['file_metadata','mtime_not_creation'],now=now)
    except FileNotFoundError:
        return d.evidence(source,{'present':False},coverage=['file_metadata'],now=now)
    except (OSError,ValueError,UnicodeError) as error:
        return d.evidence(source,None,error=cause(error),coverage=['file_metadata'],now=now)

def lock_counts(active,info):
    holders=waiters=0
    for line in active.splitlines():
        match=re.search(r'\b([0-9a-f]+):([0-9a-f]+):(\d+)\b',line)
        if not match:continue
        if tuple(int(v,16 if i<2 else 10) for i,v in enumerate(match.groups()))!=(os.major(info.st_dev),os.minor(info.st_dev),info.st_ino):continue
        if '->' in line.split():waiters+=1
        else:holders+=1
    return holders,waiters

def locks(root=ROOT):
    rows=[]
    try:active=d.read_fixed('/proc/locks',131072)
    except (OSError,ValueError):active=None
    for name,path in [('maintenance',root/'.daily-maintenance.lock'),('git_backup',root/'.git-backup.lock'),
                       ('public_validation',Path('/tmp/my-smart-home-public-validation.lock'))]:
        try:
            info=path.lstat()
            if not stat.S_ISREG(info.st_mode):raise ValueError('unsupported_source')
            holders,waiters=lock_counts(active,info) if active is not None else (None,None)
            rows.append(d.evidence('proc.locks.'+name,{'lock':name,'held':holders>0 if holders is not None else None,
                          'holder_count':holders,'waiter_count':waiters},
                          error=None if active is not None else 'lock_table_unavailable',coverage=['instantaneous','owner_not_exposed','waiters_are_not_holders','private_tmp_may_hide_host_validation_lock','free_now_does_not_disprove_prior_contention']))
        except (OSError,ValueError) as error:
            rows.append(d.evidence('proc.locks.'+name,{'lock':name,'held':None},error=cause(error),coverage=['instantaneous','absence_does_not_prove_unlocked']))
    return rows

def git_last_success(root=ROOT):
    try:
        text=fixed_tail(root/'.git-backup.log')
        matches=re.findall(r'^\[(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d))\] backup finished: (no changes|pushed [a-f0-9]{7,40})$',text,re.M)
        if matches:
            when=dt.datetime.fromisoformat(matches[-1][0].replace('Z','+00:00')).timestamp()
            ttl,policy=freshness('git_backup.bounded_log')
            value=d.evidence('git_backup.bounded_log',{'finished_at':d.utc(when),'kind':'no_changes' if matches[-1][1]=='no changes' else 'pushed'},observed=when,coverage=['last_success_in_bounded_log','not_restore_evidence'],ttl=ttl)
            value['freshness']=policy
            return value
        return d.evidence('git_backup.bounded_log',None,coverage=['no_success_in_last_128KiB','older_history_not_searched'])
    except (OSError,ValueError) as error:return d.evidence('git_backup.bounded_log',None,error=cause(error),coverage=['bounded_log_unavailable'])

GIT_LINE = re.compile(r'^\[(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d))\] (.*)$')
DEMO_DIGEST_TEST = re.compile(r'^\s*not ok \d+ - demo images are the digests pinned for the real stack\s*$')
VALIDATION_TARGET = re.compile(r'^make(?:\[\d+\])?: \*\*\* \[Makefile:\d+: (validate-[a-z-]+)\] Error \d+$')
PUBLIC_CHECKS = {'validate-scripts', 'validate-public', 'validate-node-red', 'validate-homeassistant',
                 'validate-docs', 'validate-commit-message'}


def validation_receipts(log):
    started = None
    receipts = []
    for line in log.splitlines():
        match = GIT_LINE.fullmatch(line)
        message = match[2] if match else None
        if message == 'backup started':
            started, exit_code, test, target = match[1], None, None, None
        elif started is None:
            continue
        elif message and (marker := re.fullmatch(r'backup validation receipt: stage=git_push exit_code=(\d{1,3})', message)):
            exit_code = int(marker[1])
        elif DEMO_DIGEST_TEST.fullmatch(line):
            test = 'demo_stack_image_digest_alignment'
        elif (failure := VALIDATION_TARGET.fullmatch(line)) and target is None and failure[1] in PUBLIC_CHECKS:
            target = failure[1]
        elif message and message.startswith(('backup failed:', 'backup finished:', 'backup deferred:')):
            failure = re.search(r' reason=(validation_failed|validation_node_red_layout)$', message)
            if failure or exit_code == 0:
                when = dt.datetime.fromisoformat(match[1]).astimezone(dt.timezone.utc).isoformat()
                cycle = hashlib.sha256(f'git-backup:{started}:{when}'.encode()).hexdigest()[:32]
                receipts.append({'cycle_id': cycle, 'stage': 'git_pre_push_validation',
                                 'status': 'failed' if failure else 'passed', 'finished_at': when,
                                 'test': test, 'check_target': target, 'exit_code': exit_code,
                                 'exit_code_scope': 'git_push' if exit_code is not None else None})
            started = None
    return receipts[-8:]


GIT_EXTERNAL_VALIDATION_RECEIPT = re.compile(
    r'^\[([^\]]+)\] backup deferral receipt: cause=external_validation_required '
    r'request_id=(\d{8}T\d{6}Z-\d{1,20})$', re.M)


def git_deferral(root, result):
    source = 'git_backup.bounded_log.deferral_receipt'
    coverage = ['exact_worker_request_only', 'no_external_runner_or_publication_proof']
    row = result['data']
    if (result.get('collection_error') or row.get('status') != 'deferred'
            or row.get('reason') != 'validation_busy' or row.get('exit_code') != 75
            or not row.get('operation_id')):
        return d.evidence(source, None, coverage=coverage)
    finished = timestamp(row.get('finished_at'))
    if finished is None or finished > time.time() + 1:
        return d.evidence(source, None, coverage=coverage)
    try:
        observations = []
        for match in GIT_EXTERNAL_VALIDATION_RECEIPT.finditer(fixed_tail(root / '.git-backup.log')):
            operation_id = hashlib.sha256(match[2].encode()).hexdigest()[:32]
            when = timestamp(match[1], allow_offset=True)
            if operation_id == row['operation_id'] and when is not None and 0 <= finished - when <= 5:
                observations.append(when)
        if len(observations) == 1:
            return d.evidence(source, {'cause': 'external_validation_required'}, state='observed',
                              observed=observations[0], coverage=coverage, ttl=DAILY_FRESHNESS[0])
        return d.evidence(source, None, coverage=coverage)
    except (OSError, ValueError) as error:
        return d.evidence(source, None, error=cause(error), coverage=coverage)


def git_validations(root):
    source = 'git_backup.bounded_log.validation_receipts'
    coverage = ['last_128_kib_of_log_up_to_eight_completed_validation_cycles',
                'allowlisted_test_ids_only', 'exit_code_is_git_push_when_recorded']
    try:
        rows = validation_receipts(fixed_tail(root / '.git-backup.log'))
        return d.evidence(source, rows, coverage=coverage)
    except (OSError, ValueError) as error:
        return d.evidence(source, None, error=cause(error), coverage=coverage)


STORAGE_KINDS = {'sd_card', 'usb', 'nvme', 'other'}
STORAGE_ERRORS = {'root_mount_unreadable', 'root_mount_not_found', 'root_block_device_unresolved',
                  'diskstats_device_missing'}


def resolve_system_disk(proc_root=Path('/proc'), sys_root=Path('/sys')):
    """(device, kind, usb_port, error) of the disk holding the running root filesystem.

    10/12/2026: the system moved from the SD card to a USB SSD and a rollback boots the SD card
    again, so the device is resolved on every call instead of being fixed to mmcblk0."""
    unresolved = lambda error: (None, None, None, error)
    try:
        text = (proc_root / 'self' / 'mountinfo').read_text(encoding='utf-8', errors='replace')
    except OSError:
        return unresolved('root_mount_unreadable')
    major_minor = None
    for line in text.splitlines():
        fields = line.split(' ')
        if len(fields) >= 10 and fields[4] == '/' and re.fullmatch(r'\d+:\d+', fields[2]):
            major_minor = fields[2]
    if major_minor is None:
        return unresolved('root_mount_not_found')
    try:
        real = (sys_root / 'dev' / 'block' / major_minor).resolve(strict=True)
    except (OSError, RuntimeError):
        return unresolved('root_block_device_unresolved')
    disk = real.parent if (real / 'partition').exists() else real
    device = disk.name
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,32}', device):
        return unresolved('root_block_device_unresolved')
    if re.fullmatch(r'mmcblk\d+', device):
        kind = 'sd_card'
    elif re.fullmatch(r'nvme\d+n\d+', device):
        kind = 'nvme'
    elif re.search(r'/usb\d+/', str(disk)):
        kind = 'usb'
    else:
        kind = 'other'
    port = None
    if kind == 'usb':
        port = next((parent.name for parent in disk.parents if (parent / 'idVendor').exists()), None)
        port = port if port and re.fullmatch(r'\d+-[\d.]+', port) else None
    return device, kind, port, None


def guardian_disk_fields(fields):
    device = fields.get('storage_device', '')
    kind = fields.get('storage_kind', '')
    error = fields.get('storage_error', '')
    return {'device': device if re.fullmatch(r'[A-Za-z0-9_-]{1,32}', device) and device != 'unknown' else None,
            'kind': kind if kind in STORAGE_KINDS else None,
            'storage_error': error if error in STORAGE_ERRORS else None}


def sd_latency(path):
    """Latency of the system disk measured by the guardian; the sd_* names are kept for consumers."""
    source = 'host_memory_guardian.system_disk_diskstats_history'
    coverage = ['last_120_samples_in_retained_guardian_history', 'interval_mean_completed_io_ms',
                'gaps_and_unknown_metrics_are_not_zero', 'no_storage_benchmark',
                'sd_fields_measure_the_disk_of_the_running_root',
                'device_null_on_samples_before_2026_12_10_which_measured_the_sd_card']
    now = time.time()
    try:
        rows = []
        for line in fixed_tail(path).splitlines():
            if not line.startswith('host-memory-guardian '):
                continue
            fields = dict(re.findall(r'\b([a-z_]+)=([^\s]+)', line))
            at = timestamp(fields.get('checked_at'))
            if at is None or at > now + 5:
                continue
            row = {'at': d.utc(at)}
            for key, upper in (('sd_read_ms', 900000), ('sd_write_ms', 900000), ('sd_busy_percent', 100)):
                value = fields.get(key, '')
                row[key] = int(value) if re.fullmatch(r'\d{1,6}', value) and int(value) <= upper else None
            row.update(guardian_disk_fields(fields))
            rows.append(row)
        rows.sort(key=lambda row: row['at'])
        return d.evidence(source, rows[-120:], error=None if rows else 'no_retained_samples',
                          observed=timestamp(rows[-1]['at']) if rows else None, now=now, coverage=coverage)
    except (OSError, ValueError) as error:
        return d.evidence(source, None, error=cause(error), coverage=coverage)


def system_disk(latency, disk):
    """Disk of the running root as this broker resolves it, beside the guardian's latest sample."""
    source = 'proc_self_mountinfo_and_sysfs_block'
    coverage = ['running_root_filesystem_only', 'device_name_and_media_kind_only',
                'no_serials_or_partition_ids', 'guardian_fields_from_latest_retained_sample']
    device, kind, _port, error = disk
    rows = latency.get('data') or []
    latest = rows[-1] if rows else {}
    data = {'device': device, 'kind': kind,
            'guardian_device': latest.get('device'), 'guardian_kind': latest.get('kind'),
            'guardian_storage_error': latest.get('storage_error'), 'guardian_sample_at': latest.get('at'),
            'agrees_with_guardian': (device == latest.get('device')) if device and latest.get('device') else None}
    return d.evidence(source, data, error=error, coverage=coverage)


def sd_kernel_errors(run=bounded_command, disk=None):
    """Recognized kernel errors of the system disk (name kept for consumers)."""
    source = 'kernel_ring_buffer.system_disk'
    coverage = ['retained_current_boot_kernel_ring_only', 'fixed_system_disk_and_error_patterns',
                'usb_link_lines_of_the_disk_port_when_usb', 'empty_samples_do_not_exclude_rotated_messages']
    device, kind, port, error = resolve_system_disk() if disk is None else disk
    if error:
        return d.evidence(source, None, error=error, coverage=coverage)
    patterns = [r'\b' + re.escape(device) + r'(?:p?\d+)?\b']
    if kind == 'sd_card':
        patterns.append(r'\bmmc' + device[len('mmcblk'):] + r':')
    if port:
        patterns.append(r'\busb ' + re.escape(port) + r':')
    matcher = re.compile('|'.join(patterns))
    events = []
    try:
        raw = run(['/usr/bin/dmesg', '--kernel', '--level=emerg,alert,crit,err,warn',
                   '--time-format=iso'], limit=131072, timeout=2)
        for line in raw.splitlines():
            match = re.fullmatch(r'(\S+)\s+(.*)', line)
            if match is None or not matcher.search(match[2]):
                continue
            reason = next((code for pattern, code in (
                (r'I/O error|error -5\b|uncorrectable', 'io_error'),
                (r'time[ -]?out|timed out|error -110\b', 'timeout'),
                (r'\bCRC\b|error -84\b', 'crc_error'),
                (r'\breset\b.*\bUSB device\b|uas_eh', 'usb_reset'),
                (r'\boffline\b', 'device_offline'),
            ) if re.search(pattern, match[2], re.I)), None)
            if reason:
                stamp = dt.datetime.fromisoformat(match[1])
                if stamp.tzinfo is not None:
                    events.append({'at': stamp.astimezone(dt.timezone.utc).isoformat(), 'error': reason,
                                   'device': device})
        return d.evidence(source, events[-32:], coverage=coverage)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        return d.evidence(source, None, error=cause(error), coverage=coverage)


def verified_offsite_copy(receipt):
    row = receipt['data']
    finished, backup = timestamp(row.get('finished_at')), timestamp(row.get('backup_timestamp'))
    return (row.get('status') == 'success' and backup is not None and finished is not None
            and backup <= finished and bool(row.get('components'))
            and all(row.get(key) is True for key in ('capture_verified', 'remote_verified', 'protected')))


def offsite_last_success(update, latest):
    receipt = result_file(update / 'offsite-backup-last-success', 'offsite.last_success')
    if verified_offsite_copy(receipt):
        return receipt
    if receipt['collection_error'] == 'source_missing' and verified_offsite_copy(latest):
        return latest
    if receipt['collection_error'] is None:
        receipt['collection_error'] = 'verified_copy_receipt_invalid'
    return receipt


def offsite_last_restore_test(update):
    receipt = result_file(update / 'offsite-restore-test-last', 'offsite.last_restore_test')
    row = receipt['data']
    status = row.get('status')
    verified = None
    if row.get('finished_at') is not None:
        if status == 'success' and row.get('components'):
            verified = True
        elif status == 'failed':
            verified = False
    return {'verified': verified, 'scope': 'isolated_file_restore_test', 'evidence': receipt}


def backups(root=ROOT):
    gitdir=root/'homeassistant/.git-backup-trigger';update=root/'homeassistant/.daily-update-trigger'
    git=result_file(gitdir/'result','git_backup.result');offsite=result_file(update/'offsite-backup-result','offsite.stage_result')
    gitdata=dict(git['data']);offdata=dict(offsite['data'])
    gitdata.update(evidence=git,requested=queue(gitdir/'requested','git_backup.requested'),processing=queue(gitdir/'processing','git_backup.processing'),
      locks=locks(root),last_success=git_last_success(root),validation_receipts=git_validations(root),
      validation_deferral=git_deferral(root, git),
      next_retry={'at':None,'reason':'worker_documented_minutely_schedule_not_verified'})
    offdata.update(evidence=offsite,
      requested=queue(update/'offsite-backup-requested','offsite.requested'),processing=queue(update/'offsite-backup-processing','offsite.processing'),
      last_success=offsite_last_success(update, offsite),
      integrity={'verified':offsite['data'].get('capture_verified'),'scope':'producer_report_only_no_bundle_read'},
      remote_copy={'verified':offsite['data'].get('remote_verified'),'scope':'producer_report_only_no_remote_access'},
      restoration=offsite_last_restore_test(update))
    return {'host':'raspberry','schema_version':'1.1.1','observed_at':d.utc(),'source':'fixed_backup_producer_files','age_seconds':0,
      'collection_error':None,'coverage':['git_and_offsite_latest_results','individual_errors_in_evidence','no_backup_execution','no_private_manifests'],
      'data':{'git':gitdata,'offsite':offdata}}

# Output messages are approved templates. Arbitrary payloads (calendar details,
# names, addresses, IDs, paths, URLs and exception keys) are never copied.
PATTERNS=[
 ('icloud_manual_action_required',r'\bcustom_components\.icloud\.native_bridge\.ManualActionRequired:\s*waiting_for_user\s*(?:\x1b\[[0-9;]*m)*$', 'iCloud: guard local aguardando autenticação manual; necessidade de código não comprovada'),
 ('missing_field',r'\bKeyError\s*:', 'KeyError: [chave omitida]'),
 ('ipp_timeout',r'Error fetching .*Invalid response.*Timeout', 'Error fetching [alvo omitido]: Invalid response; Timeout'),
 ('unexpected_exception',r'Unexpected exception', 'Unexpected exception'),
 ('connection_refused',r'Connection refused', 'Connection refused [destino omitido]'),
 ('connection_reset',r'Connection reset', 'Connection reset [destino omitido]'),
 ('authentication',r'not authori[sz]ed|unauthori[sz]ed|authentication failed', 'Authentication failed / not authorized [identificadores omitidos]'),
 ('timeout',r'\bTimeoutError\b|\btimed out\b', 'Timeout [destino omitido]'),
 ('disk_full',r'No space left on device', 'No space left on device [caminho omitido]'),
 ('database_lock',r'database is locked', 'database is locked'),
 ('permission',r'Permission denied|PermissionError', 'Permission denied [alvo omitido]'),
 ('invalid_enum',r'Found invalid .*value', 'Found invalid enum value [valor e entidade omitidos]'),
 ('unclean_recorder',r'system could not validate.*shutdown|Ended unfinished session', 'Recorder: unclean shutdown or unfinished session'),
 ('custom_integration_warning',r'found a custom integration.*not been tested', 'Custom integration has not been tested by Home Assistant'),
 # B7 (02/12/2026): recurring kia_uvo and Node-RED messages. The vehicle model prefix and every value are omitted.
 ('vehicle_future_timestamp_corrected',r'\b[A-Z0-9]{1,24}_DATA_ANOMALY future_vehicle_timestamp_corrected\b', 'Veículo: timestamp futuro do provedor corrigido pela integração'),
 ('vehicle_refresh_recheck_exhausted',r'\b[A-Z0-9]{1,24}_REFRESH_RECHECK_EXHAUSTED\b', 'Veículo: atualização sem timestamp novo após as rechecagens'),
 ('nodered_memory_guardian_reclaimed',r'\bHOST_MEMORY_GUARDIAN_RECLAIMED\b', 'Guardião de memória do host recuperou memória [valores omitidos]'),
 ('nodered_out_of_order_discarded',r'rejeitado: out_of_order|fora de ordem ou futura; descartada', 'Leitura ou snapshot fora de ordem descartado pelo cache monotônico'),
 ('nodered_legacy_deadline_removed',r'deadline legado de refresh removido', 'Iluminação: deadline legado de refresh removido do lifecycle persistido'),
 ('nodered_arrival_pending_cancelled',r'chegada pendente cancelada', 'Iluminação: chegada pendente cancelada [motivo omitido]'),
]
COMPONENTS={'homeassistant.components.ipp.coordinator','homeassistant.components.websocket_api.http.connection',
 'homeassistant.components.recorder.util','homeassistant.loader','homeassistant.setup','homeassistant.components.sensor',
 'homeassistant.components.google.calendar','custom_components.kia_uvo.coordinator'}

# Only reviewed public core locations are projected. Exception keys, source
# excerpts, locals, arguments and device/account identifiers are never returned.
STACK_FRAMES={
 'homeassistant/core.py':{'async_call','_execute_service'},
 'homeassistant/components/icloud/services.py':{'update_account'},
 'homeassistant/components/icloud/account.py':{'keep_alive','update_devices','__init__'},
}

def safe_frame(body):
    match=re.search(r'File "/usr/src/homeassistant/(homeassistant/[a-zA-Z0-9_/]+\.py)", line ([0-9]{1,6}), in ([a-zA-Z0-9_]+)',body)
    if match and match[3] in STACK_FRAMES.get(match[1],set()):
        return {'source':match[1],'line':int(match[2]),'function':match[3]}
    return None

def summarize_logs(service,text,start,end):
    groups={};sampled=0;errors=0;warnings=0;unclassified=0;frames=[];trace_budget=0
    for line in text.splitlines():
        stamp,_,body=line.partition(' ');epoch=timestamp(stamp)
        if epoch is None or not start<=epoch<=end:continue
        sampled+=1;body=re.sub(r'\x1b\[[0-9;]*[A-Za-z]','',body)
        if 'Traceback (most recent call last):' in body:frames=[];trace_budget=100
        elif trace_budget:trace_budget-=1
        if trace_budget:
            frame=safe_frame(body)
            if frame:frames=(frames+[frame])[-8:]
        is_error=bool(re.search(r'\b(error|fatal|exception|KeyError|TimeoutError)\b',body,re.I))
        is_warning=bool(re.search(r'\bwarn(?:ing)?\b',body,re.I));errors+=is_error;warnings+=is_warning
        match=next(((category,message) for category,pattern,message in PATTERNS if re.search(pattern,body,re.I)),None)
        if not match:
            if not (is_error or is_warning):continue
            match=('unclassified','Mensagem omitida: padrão de sanitização ainda não aprovado');unclassified+=1
        category,message=match
        representative=[]
        if category=='missing_field':
            representative=list(frames) if trace_budget else []
            if service=='homeassistant' and any(f['source']=='homeassistant/components/icloud/account.py' and f['function']=='update_devices' for f in representative):
                category='icloud_device_update_missing_key'
                message='iCloud: KeyError durante atualização de dispositivos [chave e dados pessoais omitidos]'
            frames=[];trace_budget=0
        elif is_error and 'Traceback' not in body:
            frames=[];trace_budget=0
        logger=re.search(r'\[((?:homeassistant|custom_components)\.[a-z_.]+)\]',body)
        component=logger[1] if logger and logger[1] in COMPONENTS else 'not_allowlisted_or_absent'
        key=(category,component,json.dumps(representative,sort_keys=True))
        row=groups.setdefault(key,{'category':category,'component':component,'message':message,'occurrences':0,
          'first_seen':d.utc(epoch),'last_seen':d.utc(epoch),'message_mode':'allowlisted_template_payload_omitted'})
        if representative:
            row['representative_stack']=representative
            row['stack_coverage']=['reviewed_core_locations_only','max_8_frames','exception_key_and_locals_omitted','stack_not_full_root_cause']
        row['occurrences']+=1;row['first_seen']=min(row['first_seen'],d.utc(epoch));row['last_seen']=max(row['last_seen'],d.utc(epoch))
    warning_categories={'custom_integration_warning','unclean_recorder','invalid_enum'}
    rows=sorted(groups.values(),key=lambda row:(2 if row['category']=='unclassified' else 1 if row['category'] in warning_categories else 0,row['first_seen'],row['category'],row['component']))
    return {'service':service,'status':'sampled','sampled_lines':sampled,'error_lines':errors,'warning_lines':warnings,
      'unclassified_lines':unclassified,'events':rows,'counts_overlap':True,'recurrence_scope':'lines_in_window_not_unique_incidents'}

def logs(args,run=bounded_command,now=None):
    now=time.time() if now is None else now
    if args.get('service') not in d.SERVICES or set(args)-{'host','service','window_minutes','window_end','offset','expected_digest'}:raise ValueError('invalid_parameters')
    minutes=args.get('window_minutes',60);offset=args.get('offset',0)
    if type(minutes) is not int or minutes not in (15,60,240) or type(offset) is not int or not 0<=offset<=1000:raise ValueError('invalid_parameters')
    end=timestamp(args['window_end']) if 'window_end' in args else now
    if end is None or not now-86400<=end<=now+2:raise ValueError('invalid_parameters')
    if offset and ('window_end' not in args or not re.fullmatch(r'[a-f0-9]{64}',args.get('expected_digest',''))):raise ValueError('page_anchor_required')
    start=end-minutes*60
    try:
        text=run(['/usr/bin/docker','logs','--timestamps','--since',d.utc(start),'--until',d.utc(end),'--tail','1000',args['service']])
        data=summarize_logs(args['service'],text,start,end)
        digest=hashlib.sha256(json.dumps(data,sort_keys=True).encode()).hexdigest()
        if args.get('expected_digest',digest)!=digest:raise ValueError('log_window_changed_restart_pagination')
        total=len(data['events']);data['events']=data['events'][offset:offset+5]
        data.update(total_groups=total,next_offset=offset+5 if offset+5<total else None,digest=digest,
          window_start=d.utc(start),window_end=d.utc(end),truncated=data['sampled_lines']>=1000,
          pagination_note='reuse_window_end_and_digest; rotation can invalidate cursor')
        error=None
    except (OSError,ValueError,subprocess.SubprocessError) as ex:
        if isinstance(ex,ValueError) and str(ex)=='log_window_changed_restart_pagination':raise
        data={'service':args['service'],'status':'unavailable','events':[],'sampled_lines':None,'error_lines':None,'warning_lines':None};error=cause(ex)
    return {'host':'raspberry','schema_version':'1.1.1','observed_at':d.utc(now),'age_seconds':0,'source':'docker.logs.allowlisted_templates',
            'collection_error':error,'coverage':['single_service','max_1000_lines_256KiB','no_raw_messages','no_private_payloads','unsupported_patterns_omitted'],
            'data':data}

def host():
    result=d.host_diagnostics()
    disk = resolve_system_disk()
    result['sd_latency'] = sd_latency(ROOT / '.local-state/host-memory-guardian/result-history.log')
    result['system_disk'] = system_disk(result['sd_latency'], disk)
    result['sd_kernel_errors'] = sd_kernel_errors(disk=disk)
    if result['throttling']['collection_error']:
        result['throttling']['collection_error']='device_unavailable_to_unprivileged_private_devices_broker'
        result['throttling']['coverage']+=['vcio_gencmd_requires_device_access','no_permission_escalation_attempted']
    return {'host':'raspberry','schema_version':'1.2.0','observed_at':d.utc(),'age_seconds':0,'source':'fixed_host_collectors',
            'collection_error':None,'coverage':['per_measurement_errors_in_evidence'],'evidence':result}

def handle(name,args):
    if not isinstance(args,dict) or args.get('host')!='raspberry':raise ValueError('invalid_parameters')
    if name=='log_summary':return logs(args)
    if set(args)!={'host'}:raise ValueError('invalid_parameters')
    if name=='backup_results':return backups()
    if name=='host_diagnostics':return host()
    raise ValueError('invalid_parameters')
