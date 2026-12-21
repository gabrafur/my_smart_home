"""Bundle the fixed WSL client in a Windows launcher, without secrets."""
from pathlib import Path
import hashlib
import base64
import sys
import zlib

here = Path(__file__).resolve().parent
body = (here / 'link.py').read_bytes()
pin = hashlib.sha256(body).hexdigest()
code = f'PIN={pin!r}\nPAYLOAD={body!r}\n' + (here / 'install_pc.py').read_text()
compile(code, 'install', 'exec')
encoded = base64.b64encode(zlib.compress(code.encode(),9)).decode()
launcher = r'''@echo off
setlocal DisableDelayedExpansion
echo Conectar os revisores do Ubuntu ao Raspberry.
echo A conexao sera reaberta ao entrar no Windows. Nenhum deploy sera iniciado.
set "WSL=%SystemRoot%\System32\wsl.exe"
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
set "ARGS=-d Ubuntu-24.04 -u root --exec /usr/bin/python3 -ISB /usr/local/lib/nr-review-link/link.py pc"
"%WSL%" -d Ubuntu-24.04 -u root --exec /usr/bin/python3 -ISB -c "import zlib,base64;exec(zlib.decompress(base64.b64decode('@BODY@')))" || goto failed
"%PS%" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $path=Join-Path ([Environment]::GetFolderPath('Startup')) 'NR-Review-Link.lnk'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($path); if ((Test-Path -LiteralPath $path) -and ($s.TargetPath -ne $env:WSL -or $s.Arguments -ne $env:ARGS)) {throw 'Atalho existente diferente'}; $s.TargetPath=$env:WSL; $s.Arguments=$env:ARGS; $s.WorkingDirectory=$env:SystemRoot; $s.WindowStyle=7; $s.Save(); Start-Process -FilePath $env:WSL -ArgumentList $env:ARGS -WorkingDirectory $env:SystemRoot -WindowStyle Hidden; Start-Sleep -Seconds 5" || goto failed
"%SystemRoot%\System32\OpenSSH\ssh.exe" -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes raspberry-codex ".local/bin/nr-review status" || goto pending
echo Canal conectado. Nenhuma revisao foi iniciada.
pause
exit /b 0
:pending
echo Instalado. Conexao ainda nao confirmada. Confira nr-review status no Raspberry.
pause
exit /b 2
:failed
echo Instalacao interrompida. Confira as mensagens acima.
pause
exit /b 1
'''.replace('@BODY@',encoded)
assert max(map(len,launcher.splitlines())) < 7900
Path(sys.argv[1]).write_bytes(launcher.replace('\n','\r\n').encode('ascii'))
