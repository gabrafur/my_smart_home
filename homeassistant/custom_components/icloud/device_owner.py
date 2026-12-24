"""Reviewed Core 2026.10.1, 2026.10.4, 2026.11.0, 2026.11.1, 2026.11.2, 2026.12.0 through 2026.12.3 device-owner adaptation.
Constructor derived from Home Assistant Core; retain LICENSE.upstream on adoption.
No API calls, accounts, credentials or locations are read by this adapter.
"""
from __future__ import annotations
import hashlib
import inspect
import textwrap
from pathlib import Path

EXPECTED_INIT = '69eacf8342e90c7c3f46b775fb60ef324c70835d5a353850be335f2ceed3ed17'

# Every native iCloud file except translations, bound to the pyicloud release
# and file tree reviewed with it: (pyicloud version, pyicloud tree digest).
REVIEWED_NATIVE_SOURCES = {
    # Core 2026.11.2 (also 2026.11.3, byte-identical code).
    '264fcfee7cc8a324fc08f0096ab4e750ec164db821d82ad03adb87b213e2ebef':
        ('2026.10.1', '4bff2f4fcdda0af1644d9a76367e86c6df17c467c21eab3dc300aa93fc6e80d6'),
    # Core 2026.12.0, official PyPI pyicloud 2026.11.1 wheel.
    '06f5a3bdf63c222ca42e932f2b4d31e68e3b9395db02f798ffaaec9f4477c8a7':
        ('2026.11.1', '91e752898770a41538223bf1313084afd877693a6f04cae125935c67bbb7837e'),
    # Core 2026.12.1 and 2026.12.2, same pyicloud 2026.11.1 tree; admitted by digest only.
    '4f553fdba682635f4686c454397a86f3c4c4f4ffc793c4487b51fcdf504c4cf6':
        ('2026.11.1', '91e752898770a41538223bf1313084afd877693a6f04cae125935c67bbb7837e'),
    # Core 2026.12.3 (88cf139e): only media_source album identifiers changed.
    '8fc15a15a885d797c5b8106e5d9d493fbd2d5fc8f2b0a604cb603a7a45012085':
        ('2026.11.1', '91e752898770a41538223bf1313084afd877693a6f04cae125935c67bbb7837e'),
}

def tree_digest(root, skip=()):
    """Order-independent digest of one source tree; None when unreadable."""
    try:
        base = Path(root)
        rows = sorted((path.relative_to(base).as_posix(), path) for path in base.rglob('*')
                      if path.is_file() and path.suffix != '.pyc'
                      and path.relative_to(base).parts[0] not in skip)
        body = ''.join(f'{name}\0{hashlib.sha256(path.read_bytes()).hexdigest()}\n' for name, path in rows)
    except (OSError, ValueError):
        return None
    return hashlib.sha256(body.encode()).hexdigest() if rows else None

def reviewed_pyicloud(core):
    """Pyicloud (version, tree digest) reviewed with this exact native code, else None."""
    origin = getattr(core, '__file__', None)
    if not origin:
        return None
    return REVIEWED_NATIVE_SOURCES.get(tree_digest(Path(origin).parent, ('translations', '__pycache__')))

def native_source_reviewed(core):
    """A new Core version is admitted only with byte-identical reviewed code."""
    return reviewed_pyicloud(core) is not None

def prepare_device_class(core, version):
    if (version not in ('2026.10.1', '2026.10.4', '2026.11.0', '2026.11.1', '2026.11.2', '2026.12.0')
            and not native_source_reviewed(core)):
        raise RuntimeError('unsupported_icloud_core_version')
    original_class = core.IcloudDevice
    if getattr(original_class, '_reviewed_owner_adapter', False):
        return original_class
    source = textwrap.dedent(inspect.getsource(original_class.__init__))
    if hashlib.sha256(source.encode()).hexdigest() != EXPECTED_INIT:
        raise RuntimeError('icloud_constructor_changed')
    ATTR_ACCOUNT_FETCH_INTERVAL = getattr(core, 'ATTR_ACCOUNT_FETCH_INTERVAL')
    ATTR_DEVICE_NAME = getattr(core, 'ATTR_DEVICE_NAME')
    ATTR_DEVICE_STATUS = getattr(core, 'ATTR_DEVICE_STATUS')
    ATTR_OWNER_NAME = getattr(core, 'ATTR_OWNER_NAME')
    DEVICE_CLASS = getattr(core, 'DEVICE_CLASS')
    DEVICE_DISPLAY_NAME = getattr(core, 'DEVICE_DISPLAY_NAME')
    DEVICE_ID = getattr(core, 'DEVICE_ID')
    DEVICE_NAME = getattr(core, 'DEVICE_NAME')
    DEVICE_PERSON_ID = getattr(core, 'DEVICE_PERSON_ID')
    DEVICE_STATUS = getattr(core, 'DEVICE_STATUS')
    class ReviewedOwnerDevice(original_class):
        _reviewed_owner_adapter = True
        def __init__(self, account: IcloudAccount, device: AppleDevice, status) -> None:
            """Initialize the iCloud device."""
            self._account = account

            self._device = device
            self._status = status

            self._name = self._status[DEVICE_NAME]
            self._device_id = self._status[DEVICE_ID]
            self._device_class = self._status[DEVICE_CLASS]
            self._device_model = self._status[DEVICE_DISPLAY_NAME]

            self._battery_level: int | None = None
            self._battery_status = None
            self._location = None

            self._attrs = {
                ATTR_ACCOUNT_FETCH_INTERVAL: self._account.fetch_interval,
                ATTR_DEVICE_NAME: self._device_model,
                ATTR_DEVICE_STATUS: None,
            }
            person_id = self._status.get(DEVICE_PERSON_ID)
            if person_id:
                resolved_owner = account.family_members_fullname.get(person_id)
                if resolved_owner is not None:
                    self._attrs[ATTR_OWNER_NAME] = resolved_owner
            elif DEVICE_PERSON_ID in self._status and account.owner_fullname is not None:
                self._attrs[ATTR_OWNER_NAME] = account.owner_fullname

    return ReviewedOwnerDevice
