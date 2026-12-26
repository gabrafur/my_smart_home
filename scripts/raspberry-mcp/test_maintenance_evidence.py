import datetime as dt
import json
from pathlib import Path
import tempfile
import time
import unittest
import sys
from unittest.mock import patch
import maintenance_evidence as e

class EvidenceTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
  self.root=Path(self.temp.name)
  (self.root/'homeassistant/.git-backup-trigger').mkdir(parents=True)
  (self.root/'homeassistant/.daily-update-trigger').mkdir()
  self.now=e.timestamp('2026-10-19T14:00:00Z')
 def test_backup_reason_is_projected(self):
  path=self.root/'result';path.write_text('status=deferred\nreason=maintenance_busy\nfinished_at=2026-10-19T13:59:00Z\nsecret=PRIVATE\nrequest_id=private-request\n')
  row=e.result_file(path,'fixture',self.now)
  self.assertEqual(row['data']['reason'],'maintenance_busy');self.assertEqual(row['age_seconds'],60)
  self.assertNotIn('PRIVATE',json.dumps(row));self.assertNotIn('private-request',json.dumps(row))
 def test_external_validation_requires_a_matching_current_deferral_receipt(self):
  request = '20261019T135800Z-123'
  result = self.root / 'result'
  result.write_text(f'request_id={request}\nstatus=deferred\nexit_code=75\n'
                    'reason=validation_busy\nfinished_at=2026-10-19T13:59:00Z\n')
  receipt = e.result_file(result, 'git_backup.result', self.now)
  log = self.root / '.git-backup.log'
  marker = ('[2026-10-19T13:58:59+00:00] backup deferral receipt: '
            f'cause=external_validation_required request_id={request}\n')
  log.write_text(marker)
  evidence = e.git_deferral(self.root, receipt)
  self.assertEqual(evidence['data'], {'cause': 'external_validation_required'})
  self.assertNotIn(request, json.dumps(evidence))
  for invalid in (marker * 2, marker.replace('-123', '-456'),
                  marker.replace('13:58:59', '13:58:50'), marker.replace('13:58:59', '13:59:01'),
                  marker.replace('external_validation_required', 'other_guard'), ''):
   with self.subTest(log=invalid):
    log.write_text(invalid)
    self.assertIsNone(e.git_deferral(self.root, receipt)['data'])
  log.write_text(marker)
  receipt['data']['exit_code'] = 1
  self.assertIsNone(e.git_deferral(self.root, receipt)['data'])

 def test_validation_receipts_keep_completed_cycles_and_project_public_test_ids(self):
  raw = """[2026-10-19T13:00:00+00:00] backup started
not ok 91 - demo images are the digests pinned for the real stack
not ok 92 - PRIVATE
make[1]: *** [Makefile:254: validate-scripts] Error 1
[2026-10-19T13:10:00+00:00] backup validation receipt: stage=git_push exit_code=1
[2026-10-19T13:10:01+00:00] backup failed: could not push origin/main reason=validation_failed
[2026-10-19T13:15:00+00:00] backup started
[2026-10-19T13:17:00+00:00] backup validation receipt: stage=git_push exit_code=0
[2026-10-19T13:17:01+00:00] backup finished: pushed 1234567
[2026-10-19T13:20:00+00:00] backup started
"""
  failed, passed = e.validation_receipts(raw)
  self.assertEqual(failed['test'], 'demo_stack_image_digest_alignment')
  self.assertEqual((failed['check_target'], failed['exit_code'], failed['exit_code_scope']),
                   ('validate-scripts', 1, 'git_push'))
  self.assertEqual(passed['status'], 'passed')
  self.assertNotEqual(passed['cycle_id'], failed['cycle_id'])
  self.assertNotIn('PRIVATE', json.dumps([failed, passed]))

 def test_sd_sources_project_unknown_latency_and_only_fixed_device_errors(self):
  path = self.root / 'result-history.log'
  path.write_text('host-memory-guardian checked_at=2026-10-19T13:59:00Z '
                  'sd_read_ms=0 sd_write_ms=unknown sd_busy_percent=105 request_id=PRIVATE\n')
  with patch.object(e.time, 'time', return_value=self.now):
   rows = e.sd_latency(path)['data']
  self.assertEqual(rows, [{'at': '2026-10-19T13:59:00+00:00', 'sd_read_ms': 0,
                          'sd_write_ms': None, 'sd_busy_percent': None,
                          'device': None, 'kind': None, 'storage_error': None}])
  sample = ('2026-10-19T13:59:00+00:00 I/O error on dev mmcblk0p2 PRIVATE\n'
            '2026-10-19T13:59:01+00:00 mmc1: timeout on different device\n')
  sd = ('mmcblk0', 'sd_card', None, None)
  self.assertEqual(e.sd_kernel_errors(run=lambda *_args, **_kwargs: sample, disk=sd)['data'],
                   [{'at': '2026-10-19T13:59:00+00:00', 'error': 'io_error', 'device': 'mmcblk0'}])
  def refused(*args, **kwargs):
   raise PermissionError()
  unavailable = e.sd_kernel_errors(run=refused, disk=sd)
  self.assertIsNone(unavailable['data'])
  self.assertEqual(unavailable['collection_error'], 'source_permission_denied')

 def fake_disk(self, target, mountinfo='22 1 8:2 / / rw,noatime shared:1 - ext4 /dev/root rw\n', partition=True):
  proc=self.root/'proc';sys_root=self.root/'sys'
  (proc/'self').mkdir(parents=True,exist_ok=True)
  if mountinfo is not None:(proc/'self'/'mountinfo').write_text(mountinfo)
  (sys_root/'dev'/'block').mkdir(parents=True,exist_ok=True)
  if target:
   real=sys_root/target;real.mkdir(parents=True)
   if partition:(real/'partition').write_text('2\n')
   (sys_root/'dev'/'block'/'8:2').symlink_to(real)
  return proc,sys_root
 def test_system_disk_follows_the_running_root_on_the_usb_ssd(self):
  usb='devices/platform/axi/1f00200000.usb/xhci-hcd.0/usb2/2-1/2-1:1.0/host0/target0:0:0/0:0:0:0/block/sda/sda2'
  proc,sys_root=self.fake_disk(usb)
  (sys_root/'devices/platform/axi/1f00200000.usb/xhci-hcd.0/usb2/2-1/idVendor').write_text('0bda\n')
  disk=e.resolve_system_disk(proc,sys_root)
  self.assertEqual(disk,('sda','usb','2-1',None))
  sample=('2026-10-19T13:59:00+00:00 usb 2-1: reset SuperSpeed USB device number 2 using xhci-hcd\n'
          '2026-10-19T13:59:01+00:00 sd 0:0:0:0: [sda] tag#3 uas_eh_abort_handler 0 uas-tag 1 inflight: CMD\n'
          '2026-10-19T13:59:02+00:00 I/O error, dev sda, sector 2048 op 0x1:(WRITE)\n'
          '2026-10-19T13:59:03+00:00 usb 4-1: reset SuperSpeed USB device number 2 using xhci-hcd\n'
          '2026-10-19T13:59:04+00:00 I/O error, dev mmcblk0, sector 8 rollback card no longer the system disk\n')
  rows=e.sd_kernel_errors(run=lambda *_a,**_k:sample,disk=disk)
  self.assertEqual(rows['source'],'kernel_ring_buffer.system_disk')
  self.assertEqual([(r['error'],r['device']) for r in rows['data']],
                   [('usb_reset','sda'),('usb_reset','sda'),('io_error','sda')])
  history=self.root/'history.log'
  history.write_text('host-memory-guardian checked_at=2026-10-19T13:59:00Z sd_read_ms=1 sd_write_ms=4 '
                     'sd_busy_percent=2 blocked_tasks=0 storage_device=sda storage_kind=usb request_id=x\n')
  with patch.object(e.time,'time',return_value=self.now):
   latency=e.sd_latency(history)
  self.assertEqual((latency['data'][-1]['device'],latency['data'][-1]['kind']),('sda','usb'))
  view=e.system_disk(latency,disk)
  self.assertIsNone(view['collection_error'])
  self.assertEqual(view['data']['device'],'sda');self.assertTrue(view['data']['agrees_with_guardian'])
 def test_unidentified_system_disk_reports_the_cause(self):
  proc,sys_root=self.fake_disk(None)
  disk=e.resolve_system_disk(proc,sys_root)
  self.assertEqual(disk,(None,None,None,'root_block_device_unresolved'))
  errors=e.sd_kernel_errors(run=lambda *_a,**_k:self.fail('dmesg must not run'),disk=disk)
  self.assertIsNone(errors['data']);self.assertEqual(errors['collection_error'],'root_block_device_unresolved')
  self.assertEqual(e.resolve_system_disk(self.root/'missing',sys_root)[3],'root_mount_unreadable')
  (proc/'self'/'mountinfo').write_text('23 22 0:21 / /proc rw - proc proc rw\n')
  self.assertEqual(e.resolve_system_disk(proc,sys_root)[3],'root_mount_not_found')
  history=self.root/'history.log'
  history.write_text('host-memory-guardian checked_at=2026-10-19T13:59:00Z sd_write_ms=unknown storage_device=unknown '
                     'storage_kind=unknown storage_error=root_block_device_unresolved request_id=x\n'
                     'host-memory-guardian checked_at=2026-10-19T13:59:30Z storage_device=../x storage_error=PRIVATE\n')
  with patch.object(e.time,'time',return_value=self.now):
   latency=e.sd_latency(history)
  self.assertEqual(latency['data'][0]['storage_error'],'root_block_device_unresolved')
  self.assertEqual((latency['data'][1]['device'],latency['data'][1]['storage_error']),(None,None))
  view=e.system_disk(latency,disk)
  self.assertEqual(view['collection_error'],'root_block_device_unresolved');self.assertIsNone(view['data']['agrees_with_guardian'])
 def test_local_icloud_guard_has_closed_diagnostic(self):
  raw=('2026-10-19T13:59:00Z custom_components.icloud.native_bridge.ManualActionRequired: waiting_for_user\n')
  rows=e.summarize_logs('homeassistant',raw,self.now-3600,self.now)['events']
  self.assertEqual(rows[0]['category'],'icloud_manual_action_required')
  self.assertIn('necessidade de código não comprovada',rows[0]['message'])
 def test_local_icloud_guard_does_not_export_or_accept_extra_payload(self):
  for suffix in [' PRIVATE_ACCOUNT', ' https://example.invalid/PRIVATE_TOKEN', '_PRIVATE_VALUE']:
   raw='2026-10-19T13:59:00Z custom_components.icloud.native_bridge.ManualActionRequired: waiting_for_user'+suffix+'\n'
   rows=e.summarize_logs('homeassistant',raw,self.now-3600,self.now)['events']
   self.assertFalse(any(row['category']=='icloud_manual_action_required'for row in rows))
   self.assertNotIn('PRIVATE',json.dumps(rows))
 def test_stale_failure_remains_reported(self):
  path=self.root/'result';path.write_text('status=failed finished_at=2026-10-15T04:08:13Z exit_code=1')
  row=e.result_file(path,'fixture',self.now)
  self.assertEqual(row['state'],'stale');self.assertEqual(row['data']['status'],'failed')
 def test_daily_result_is_current_for_one_cycle(self):
  path=self.root/'result'
  finished=dt.datetime.fromtimestamp(self.now-20*3600,dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
  path.write_text('status=success finished_at='+finished)
  row=e.result_file(path,'offsite.stage_result',self.now)
  self.assertEqual(row['state'],'unknown');self.assertEqual(row['freshness']['max_age_seconds'],26*3600)
  old=dt.datetime.fromtimestamp(self.now-27*3600,dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
  path.write_text('status=success finished_at='+old)
  self.assertEqual(e.result_file(path,'git_backup.result',self.now)['state'],'stale')
 def test_restore_result_uses_monthly_cadence_plus_tolerance(self):
  path = self.root / 'result'
  limit = 32 * 86400
  for age, expected_state in ((4 * 86400, 'unknown'), (limit, 'unknown'), (limit + 1, 'stale')):
   with self.subTest(age=age):
    path.write_text(f'status=success components=13 finished_at={e.d.utc(self.now - age)}')
    row = e.result_file(path, 'offsite.last_restore_test', self.now)
    self.assertEqual(row['state'], expected_state)
    self.assertEqual(row['data']['status'], 'success')
    self.assertEqual(row['age_seconds'], age)
    self.assertEqual(row['freshness'], {'policy': 'producer_cadence_v1', 'max_age_seconds': limit,
                                       'basis': 'restore_cycle_plus_tolerance'})
 def test_vehicle_and_nodered_templates_omit_payload(self):
  raw=('2026-10-19T13:59:00Z WARNING (SyncWorker_1) [custom_components.kia_uvo.coordinator] MODELX_DATA_ANOMALY future_vehicle_timestamp_corrected\n'
       '2026-10-19T13:59:01Z WARNING (SyncWorker_2) [custom_components.kia_uvo.coordinator] MODELX_REFRESH_RECHECK_EXHAUSTED no fresh semantic timestamp\n')
  rows=e.summarize_logs('homeassistant',raw,self.now-3600,self.now)
  self.assertEqual(rows['unclassified_lines'],0)
  self.assertEqual({r['category'] for r in rows['events']},{'vehicle_future_timestamp_corrected','vehicle_refresh_recheck_exhausted'})
  self.assertNotIn('MODELX',json.dumps(rows))
  raw=('2026-10-19T13:59:00Z [warn] [function:AUDITAR] HOST_MEMORY_GUARDIAN_RECLAIMED terminated=2 candidate_mib=310\n'
       '2026-10-19T13:59:01Z [warn] [function:Cache] contexto: snapshot people rejeitado: out_of_order; incoming_at=1; cached_at=2\n'
       '2026-10-19T13:59:02Z [warn] [function:Validar] iluminacao_seguranca: chegada pendente cancelada (arrival_recovery_expired)\n')
  rows=e.summarize_logs('nodered',raw,self.now-3600,self.now)
  self.assertEqual(rows['unclassified_lines'],0);self.assertNotIn('310',json.dumps(rows));self.assertNotIn('arrival_recovery',json.dumps(rows))
 def test_missing_is_not_failure(self):
  row=e.result_file(self.root/'missing','fixture')
  self.assertEqual(row['data']['status'],'unknown');self.assertEqual(row['collection_error'],'source_missing')
 def test_unknown_reason_never_leaks(self):
  path=self.root/'result';path.write_text('status=failed reason=private_person_name')
  self.assertNotIn('private_person',json.dumps(e.result_file(path,'fixture')))
 def test_integrity_not_invented(self):
  row=e.backups(self.root)['data']['offsite']
  self.assertIsNone(row['integrity']['verified']);self.assertIsNone(row['restoration']['verified'])
 def test_backup_receipts_separate_latest_failure_copy_and_restore(self):
  update=self.root/'homeassistant/.daily-update-trigger'
  update.mkdir(parents=True, exist_ok=True)
  (update/'offsite-backup-result').write_text(
   'status=failed reason=authentication_or_access failed_stage=retention error_class=eacces '
   'request_id=opaque-private-request finished_at=2026-11-29T05:13:21Z')
  (update/'offsite-backup-last-success').write_text(
   'status=success finished_at=2026-11-29T05:12:00Z backup_timestamp=2026-11-29T02:10:00.125-03:00 '
   'components=13 capture_verified=true remote_verified=true protected=true')
  (update/'offsite-restore-test-last').write_text(
   'status=failed finished_at=2026-11-28T05:10:00Z error_class=PRIVATE_HOUSE_CODE')
  row=e.backups(self.root)['data']['offsite']
  self.assertEqual(row['failed_stage'],'retention')
  self.assertEqual(row['error_class'],'eacces')
  self.assertTrue(row['last_success']['data']['remote_verified'])
  self.assertIsNone(row['last_success']['collection_error'])
  expected = dt.datetime(2026, 11, 29, 5, 10, 0, 125000, tzinfo=dt.timezone.utc)
  self.assertEqual(row['last_success']['data']['backup_timestamp'], expected.isoformat())
  self.assertFalse(row['restoration']['verified'])
  self.assertEqual(row['restoration']['scope'],'isolated_file_restore_test')
  self.assertNotIn('opaque-private-request',json.dumps(row))
  self.assertNotIn('PRIVATE_HOUSE_CODE',json.dumps(row))
 def test_offsite_receipt_rejects_unzoned_or_invalid_offsets(self):
  path = self.root / 'receipt'
  for malformed in ('2026-10-19T10:59:00', '2026-10-19T10:59:00-03:60'):
   with self.subTest(backup_timestamp=malformed):
    path.write_text('status=success finished_at=2026-10-19T14:00:00Z '
                    f'backup_timestamp={malformed} '
                    'components=13 capture_verified=true remote_verified=true protected=true')
    receipt = e.result_file(path, 'offsite.last_success', self.now)
    self.assertIsNone(receipt['data']['backup_timestamp'])
    self.assertFalse(e.verified_offsite_copy(receipt))
 def test_queue_presence_and_age(self):
  path=self.root/'request';path.write_text('private-id')
  row=e.queue(path,'fixture')['data'];self.assertTrue(row['present']);self.assertNotIn('private-id',json.dumps(row))
 def test_queue_symlink_rejected(self):
  path=self.root/'request';path.symlink_to('/etc/passwd')
  row=e.queue(path,'fixture');self.assertIsNone(row['data'])
 def test_last_success_exact_signature_only(self):
  synthetic_time='2026-10-18T10:00:00-03:00'
  (self.root/'.git-backup.log').write_text('['+synthetic_time+'] backup finished: pushed abcdef123\nSECRET\n')
  row=e.git_last_success(self.root)
  self.assertEqual(row['data']['kind'],'pushed');self.assertNotIn('abcdef123',json.dumps(row))
 def test_no_success_means_unknown(self):
  (self.root/'.git-backup.log').write_text('success not a proof')
  self.assertIsNone(e.git_last_success(self.root)['data'])
 def test_lock_is_metadata_only(self):
  (self.root/'.daily-maintenance.lock').touch()
  row=e.locks(self.root)[0];self.assertEqual(row['data']['lock'],'maintenance')
 def test_waiters_are_not_holders(self):
  import os
  path=self.root/'lock';path.touch();st=path.stat()
  key=f'{os.major(st.st_dev):02x}:{os.minor(st.st_dev):02x}:{st.st_ino}'
  self.assertEqual(e.lock_counts(f'1: -> FLOCK ADVISORY WRITE 123 {key} 0 EOF',st),(0,1))
  self.assertEqual(e.lock_counts(f'1: FLOCK ADVISORY WRITE 123 {key} 0 EOF\n1: -> FLOCK ADVISORY WRITE 456 {key} 0 EOF',st),(1,1))
 def test_lock_other_inode_ignored(self):
  path=self.root/'lock';path.touch()
  self.assertEqual(e.lock_counts('1: FLOCK ADVISORY WRITE 123 00:00:0 0 EOF',path.stat()),(0,0))
 def trace(self,key='PRIVATE_PERSON_ID',extra=''):
  lines=['Traceback (most recent call last):',
   '  File "/usr/src/homeassistant/homeassistant/components/icloud/account.py", line 214, in update_devices',
   '  File "/usr/src/homeassistant/homeassistant/components/icloud/account.py", line 413, in __init__',
   extra,f"KeyError: '{key}'"]
  return '\n'.join('2026-10-19T13:59:00Z '+line for line in lines)
 def test_icloud_stack_explains_error_without_private_key(self):
  raw=self.trace(extra='secret=PRIVATE_VALUE location=PRIVATE_LOCATION')
  row=e.summarize_logs('homeassistant',raw,self.now-3600,self.now)['events'][0]
  self.assertEqual(row['category'],'icloud_device_update_missing_key')
  self.assertEqual(len(row['representative_stack']),2)
  self.assertNotIn('PRIVATE',json.dumps(row));self.assertNotIn('secret=',json.dumps(row))
 def test_unreviewed_stack_location_omitted(self):
  row=e.summarize_logs('homeassistant',self.trace(extra='  File "/private/PRIVATE.py", line 3, in PRIVATE'),self.now-3600,self.now)
  self.assertNotIn('PRIVATE',json.dumps(row))
 def test_missing_traceback_does_not_reuse_previous_stack(self):
  raw=self.trace()+'\n2026-10-19T13:59:01Z KeyError: PRIVATE\n'
  events=e.summarize_logs('homeassistant',raw,self.now-3600,self.now)['events']
  self.assertEqual(len(events),2)
  self.assertNotIn('representative_stack',next(x for x in events if x['category']=='missing_field'))
 def test_stack_expires(self):
  raw=self.trace(extra='\n'.join('2026-10-19T13:59:00Z neutral' for _ in range(110)))
  row=e.summarize_logs('homeassistant',raw,self.now-3600,self.now)['events'][0]
  self.assertEqual(row['category'],'missing_field');self.assertNotIn('representative_stack',row)
 def test_sensitive_log_payload_never_copied(self):
  raw='2026-10-19T13:59:00Z ERROR [homeassistant.components.websocket_api.http.connection] Unexpected exception PERSON token=SECRET calendar=PRIVATE\n2026-10-19T13:59:01Z KeyError: \'PRIVATE_EVENT\'\n'
  row=e.summarize_logs('homeassistant',raw,self.now-3600,self.now)
  text=json.dumps(row)
  for forbidden in ('PERSON','SECRET','PRIVATE','EVENT'):self.assertNotIn(forbidden,text)
  self.assertEqual(row['events'][1]['message'],'KeyError: [chave omitida]')
 def test_ipp_error_template(self):
  synthetic_address='192.168.0.3'  # PRIVACY_TEST_FIXTURE: synthetic address; no network call
  raw='2026-10-19T13:59:00Z ERROR [homeassistant.components.ipp.coordinator] Error fetching PERSONAL_PRINTER data: Invalid response: Timeout connecting to '+synthetic_address+'\n'
  row=e.summarize_logs('homeassistant',raw,self.now-3600,self.now)
  self.assertEqual(row['events'][0]['category'],'ipp_timeout')
  self.assertNotIn('192.168',json.dumps(row));self.assertNotIn('PERSONAL',json.dumps(row))
 def test_unrecognized_message_omitted(self):
  row=e.summarize_logs('nodered','2026-10-19T13:59:00Z [warn] private family calendar\n',self.now-3600,self.now)
  self.assertEqual(row['unclassified_lines'],1);self.assertNotIn('family',json.dumps(row))
 def test_timestamps_and_recurrence(self):
  raw='2026-10-19T13:59:00Z KeyError: secret\n2026-10-19T13:59:01Z KeyError: secret2\n'
  row=e.summarize_logs('homeassistant',raw,self.now-3600,self.now)
  self.assertEqual(row['events'][0]['occurrences'],2)
 def test_outside_window_omitted(self):
  row=e.summarize_logs('nodered','2026-10-18T13:59:00Z ERROR secret\n',self.now-3600,self.now)
  self.assertEqual(row['sampled_lines'],0)
 def test_wrong_host_and_paths_rejected(self):
  for args in ({'host':'other'},{'host':'raspberry','path':'/etc/passwd'}):
   with self.assertRaises(ValueError):e.handle('backup_results',args)
 def test_pagination_requires_anchor(self):
  with self.assertRaises(ValueError):e.logs({'service':'nodered','offset':5},now=self.now)
 def test_rotation_detected(self):
  with self.assertRaisesRegex(ValueError,'log_window_changed'):
   synthetic_time='2026-10-19T14:00:00Z'
   e.logs({'service':'nodered','offset':5,'window_end':synthetic_time,'expected_digest':'a'*64},run=lambda _: '',now=self.now)
 def test_logs_command_bounded(self):
  with self.assertRaisesRegex(ValueError,'collection_size_limit'):
   e.bounded_command([sys.executable,'-c','print("x"*1000)'],limit=100)
 def test_logs_timeout_kills_child(self):
  import subprocess
  with self.assertRaises(subprocess.TimeoutExpired):e.bounded_command([sys.executable,'-c','import time;time.sleep(5)'],timeout=.1)
 def test_host_does_not_escalate(self):
  with patch.object(e.d,'host_diagnostics',return_value={'throttling':{'collection_error':'unavailable_or_invalid','coverage':[]}}):
   self.assertEqual(e.host()['evidence']['throttling']['collection_error'],'device_unavailable_to_unprivileged_private_devices_broker')

if __name__=='__main__':unittest.main()
