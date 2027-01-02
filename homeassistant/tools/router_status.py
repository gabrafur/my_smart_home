"""Home Assistant command_line reader of the household router status file (router_status_v1).

The Root-side router broker writes /config/.router-status/snapshot.json every 5 minutes (and after each
action). This reader never talks to the router: it only reshapes one view for one sensor.
Usage: router_status.py internet|wifi_2g|wifi_5g|clients|guest|ports|actions
"""
import datetime
import json
import sys
from pathlib import Path

STATUS = Path('/config/.router-status/snapshot.json')
STALE_SECONDS = 900


def age(observed):
    try:
        then = datetime.datetime.fromisoformat(observed)
    except (TypeError, ValueError):
        return None
    if then.utcoffset() is None:
        return None
    seconds = (datetime.datetime.now(datetime.timezone.utc) - then).total_seconds()
    return seconds if seconds >= 0 else None


def render(view, data):
    observed = data.get('observed_at')
    seconds = age(observed)
    fresh = data.get('available') is True and seconds is not None and seconds < STALE_SECONDS
    base = {'observed_at': observed, 'age_seconds': round(seconds) if seconds is not None else None,
            'available': fresh}
    wan = data.get('wan')
    if not isinstance(wan, dict) or not wan:
        return dict(base, state='unavailable', available=False)
    if view == 'internet':
        connected = wan.get('connected')
        state = 'unavailable'
        if fresh and type(connected) is bool:
            state = 'conectada' if connected else 'desconectada'
        base['available'] = state != 'unavailable'
        return dict(base, state=state, link_type=wan.get('link_type'), uptime_seconds=wan.get('uptime_seconds'),
                    pppoe_failed_dials=wan.get('pppoe_failed_dials'), firmware=data.get('firmware'))
    if view in ('wifi_2g', 'wifi_5g'):
        radio = data['radios'].get(view[-2:], {})
        state = radio.get('channel_in_use') if fresh and radio.get('channel_in_use') else 'unavailable'
        return dict(base, state=state, channel_configured=radio.get('channel_configured'), width_configured=radio.get('width_configured'),
                    power=radio.get('power'), enabled=radio.get('enabled'))
    if view == 'clients':
        clients = data.get('clients') or []
        online = [c for c in clients if c.get('online')]
        by_band = {}
        for c in online:
            by_band[c.get('band') or 'unknown'] = by_band.get(c.get('band') or 'unknown', 0) + 1
        wifi = [c for c in online if c.get('signal') is not None]
        weakest = min(wifi, key=lambda c: c['signal']) if wifi else None
        rows = sorted(online, key=lambda c: (c.get('band') or '', (c.get('name') or '').casefold()))[:40]
        return dict(base, state=len(online) if fresh else 'unavailable', by_band=by_band,
                    new_24h=sum(1 for c in clients if c.get('status') == 'new'), blocked=sum(1 for c in clients if c.get('blocked')),
                    weakest_name=weakest and weakest.get('name'), weakest_signal=weakest and weakest['signal'],
                    # Per-client signal stays out (it moves every collection); Eva reads it with router_read.
                    clients=[{'name': c.get('name'), 'client_id': c.get('client_id'), 'band': c.get('band'), 'status': c.get('status')}
                             for c in rows],
                    known=[{'name': c.get('name'), 'client_id': c.get('client_id'), 'online': c.get('online'), 'blocked': c.get('blocked')}
                           for c in sorted(clients, key=lambda c: (c.get('name') or '').casefold())][:80])
    if view == 'guest':
        bands = {band: (data.get('radios') or {}).get(band, {}).get('guest_enabled') for band in ('2g', '5g')}
        state = 'unavailable'
        if fresh and any(value is True for value in bands.values()):
            state = 'on'
        elif fresh and all(value is False for value in bands.values()):
            state = 'off'
        base['available'] = state != 'unavailable'
        guests = [c for c in data.get('clients') or [] if c.get('online') and c.get('band') in ('guest_2g', 'guest_5g')]
        return dict(base, state=state, band_2g=bands['2g'], band_5g=bands['5g'], until=data.get('guest_until'), count=len(guests),
                    guests=[{'name': c.get('name'), 'band': c['band'], 'status': c.get('status')}
                            for c in sorted(guests, key=lambda c: (c.get('name') or '~').casefold())][:40])
    if view == 'ports':
        rows = data.get('ports') or []
        ports = {}
        for row in rows:
            if row.get('link') is True:
                label = '%s Mbps %s' % (row['speed_mbps'], row['duplex']) if row.get('speed_mbps') else 'link'
            else:
                label = 'sem link' if row.get('link') is False else 'desconhecido'
            ports[row['port']] = label
        coverage = data.get('ports_coverage', {})
        state = sum(row.get('link') is True for row in rows)
        if not fresh:
            state = 'unavailable'
        elif coverage.get('state') in ('unknown', 'partial') or not rows or any(row.get('link') is None for row in rows):
            state = 'unknown'
        return dict(base, state=state, **ports)
    if view == 'actions':
        recent = data.get('recent_actions') or []
        last = recent[0] if recent else None
        return dict(base, state=last['outcome'] if last else 'nenhuma', last_action=last and last.get('action'),
                    last_origin=last and last.get('origin'), last_at=last and last.get('at_iso'), last_note=last and last.get('note'),
                    budgets=data.get('budgets'))
    return dict(base, state='unavailable')


def main(argv):
    view = argv[1] if len(argv) == 2 else ''
    try:
        data = json.loads(STATUS.read_text())
    except (OSError, ValueError):
        data = {}
    print(json.dumps(render(view, data), ensure_ascii=False))


if __name__ == '__main__':
    main(sys.argv)
