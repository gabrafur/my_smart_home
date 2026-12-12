# Moni Mobile / Intelbras integration

[Português (primary)](INTEGRACAO_MONI_MOBILE_INTELBRAS.md) · [English](INTEGRACAO_MONI_MOBILE_INTELBRAS.en.md)

Today the alarm panel at `alarmsystem.dyndns.biz:7000` accepts a TCP
connection but did not answer HTTP or TLS. This suggests the Moni Mobile app
uses its own TCP protocol.

To integrate with Home Assistant with real control of zones, arming and
disarming, the confirmed path is mapping the app's proprietary TCP protocol.

## Credentials

Keep the credentials in `homeassistant/secrets.yaml`. That file already stays
out of Git in this repository.

Use these names:

```yaml
moni_mobile_host: alarmsystem.dyndns.biz
moni_mobile_port: 7000
moni_mobile_username: "SEU_USUARIO_DO_MONI_MOBILE"
moni_mobile_app_password: "SUA_SENHA_DO_APLICATIVO"
moni_mobile_alarm_code: "SENHA_PARA_ARMAR_DESARMAR_A_CENTRAL"
```

Do not put these passwords in `configuration.yaml`, `packages/*.yaml`,
`docker-compose.yml` or in this document.

## Capturing the protocol

1. Find the local IP of the server where this Docker runs.
2. Start the proxy:

   ```bash
   python3 tools/moni_mobile_proxy/moni_proxy.py --listen-port 17000
   ```

3. In Moni Mobile, temporarily change the panel address to the server's local IP
   and the port to `17000`.
4. Use the app in this order:

   - log in with user and password;
   - open the zones screen;
   - arm;
   - disarm.

5. Stop the proxy with `Ctrl+C`.

The logs go to `.local-secrets/moni-captures/`. They may contain the user,
password and panel events, so that folder stays out of Git.

## Capture keeping the original address

If the app shows `Nao comunicado` (not communicated) when the address is changed
to the local IP, test keeping the app set to `alarmsystem.dyndns.biz:7000` and
using local DNS to point that name at the proxy.

In one terminal, start the proxy on the original port:

```bash
python3 tools/moni_mobile_proxy/moni_proxy.py --listen-port 7000
```

In another terminal, start the temporary DNS:

```bash
python3 tools/moni_mobile_proxy/moni_dns_override.py --ip IP_DO_HOST
```

On the iPhone, on the current Wi-Fi network:

1. Open the Wi-Fi network details.
2. Under DNS, choose manual configuration.
3. Temporarily remove the existing servers.
4. Add `IP_DO_HOST`.
5. In Moni Mobile, keep the address as `alarmsystem.dyndns.biz` and the port as
   `7000`.

When the test is over, set the iPhone DNS back to automatic.

## Confirmed capture

On 2026-07-05, the capture with local DNS worked. The iPhone connected to the
proxy using the original address `alarmsystem.dyndns.biz:7000`.

Observed patterns:

- periodic query/update: `A16 C16 A32 C16 A16 C208 A16`;
- events confirmed by the user:
  - `00:48:24` UTC: arm command;
  - `00:48:30` UTC: state update after arming;
  - `00:48:44` UTC: disarm command;
  - `00:48:49` UTC: state update after disarming.

The packet content changes each session and looks encrypted/dynamic. So copying
a captured packet and resending it from Home Assistant is not enough.

## Technical findings

- The public port `7000` accepts Moni Mobile's proprietary TCP.
- HTTP/HTTPS did not answer on the tested ports, so Moni's modern REST API does
  not seem exposed at this address.
- The official Moni executables were extracted for local analysis into
  `.local-secrets/moni-extract/`.
- The Moni .NET package has endpoints such as `api/auth`, `api/alarm-centrals`
  and `api/integration-commands`, but they depend on a port/API that is not
  available on the current public host.
- The internal GPRS protocol uses AES-ECB with a fixed key, but that key does not
  decrypt the Moni Mobile app traffic.
- The Delphi app/server has a `TMBConnection`/`TCMClient` layer with a token,
  message size and commands such as `TCACommandSendArm` and
  `TCACommandSendDisarm`.
- The DLL `GenerateAuthData.dll` was analyzed and discarded for this flow: it
  generates push/Firebase authentication, not the arm/disarm TCP packet.
- The app's Moni Mobile protocol also uses AES-ECB with PKCS7, but with the
  fixed key of the `TMBConnection` class.
- The handshake uses a 2-byte token returned by the server. Each command must
  build the authenticated packet with that current token.
- The periodic query `00c9` returns the zones/partitions summary. The observed
  partition bytes use `2` for disarmed and `3` for armed.

## Integration in Home Assistant

The integration code is kept in the HACS repository
[`gabrafur/moni_mobile_home_assistant`](https://github.com/gabrafur/moni_mobile_home_assistant)
and installed in `/config/custom_components/moni_mobile/`. This monorepo keeps
only the residential configuration and tools:

- `homeassistant/packages/moni_mobile_alarm.yaml`
- `homeassistant/tools/moni_mobile_alarm.py`

In HACS, add the repository above as a custom repository of type
**Integration** and install a release. The installed directory is ignored by
this monorepo's Git so there is a single canonical source of the code.

This creates the `moni_mobile` `alarm_control_panel` platform, loaded by the
package with the data from `secrets.yaml`; the migration keeps the YAML schema
and the entity identifier.

The arm/disarm commands and the state read were implemented in the TCP client.

The TCP connectivity test through the helper worked:

```bash
PYTHONPATH=/tmp/codex-moni-deps python3 homeassistant/tools/moni_mobile_alarm.py probe --timeout 5
```

Validated results:

- `state`: returned `disarmed`;
- `disarm`: command accepted and final state `disarmed`;
- controlled sequence `arm_away -> state -> disarm`: `arm_away` confirmed
  `armed_away`, `disarm` was accepted, and the following read went back to
  `disarmed`.

## Operation and limitations

1. The entity may stay `unknown` for a few seconds right after a command, while
   the server updates the summary. This is expected in this integration
   (periodic poll + proprietary TCP protocol). The exterior lighting does not
   read this entity and does not receive Moni Mobile events.
2. For safety, do not log decrypted payloads, as they may contain names, events
   and zones.
3. If the arm/disarm password has leading zeros, keep it in quotes in
   `secrets.yaml`; the integration also tries to keep the raw value of the file
   to avoid losing those zeros.
