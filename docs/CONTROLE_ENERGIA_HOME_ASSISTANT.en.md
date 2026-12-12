# Power control from Home Assistant

[Português (primary)](CONTROLE_ENERGIA_HOME_ASSISTANT.md) · [English](CONTROLE_ENERGIA_HOME_ASSISTANT.en.md)

## Created entities

- `script.raspberry_reiniciar`
- `script.raspberry_desligar`
- `script.pc_reiniciar`
- `script.pc_desligar`

## Raspberry

The Raspberry uses the host D-Bus, through `org.freedesktop.systemd1`, to call:

- `Reboot()`
- `PowerOff()`

This path depends on the Home Assistant Container having access to the host's
`/run/dbus`. The same access is also needed for local Bluetooth in the Home
Assistant Container.

Test without switching anything off:

```bash
docker exec homeassistant python3 /config/tools/power_control.py raspberry reboot --dry-run
docker exec homeassistant python3 /config/tools/power_control.py raspberry reboot --check-only
```

## Windows PC

Home Assistant uses SSH to send the commands:

- restart: `shutdown /r /t 0`
- shut down: `shutdown /s /t 0`

Secrets used in `homeassistant/secrets.yaml`:

- `pc_power_host`
- `pc_power_user`
- `pc_power_port`
- `pc_power_os`
- `pc_power_ssh_key`

The public key that must be authorized on Windows is in:

```text
homeassistant/.ssh/ha_power_ed25519.pub
```

On Windows, enable OpenSSH Server and authorize this key for the user set in
`pc_power_user`. In this installation, the PC is configured as
`USUARIO_WINDOWS@IP_DO_PC:22`. Then validate from the Raspberry:

```bash
docker exec homeassistant ssh -i /config/.ssh/ha_power_ed25519 -p 22 -o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new USUARIO_WINDOWS@IP_DO_PC hostname
```

When this test answers, the scripts `script.pc_reiniciar` and
`script.pc_desligar` are ready to use.
