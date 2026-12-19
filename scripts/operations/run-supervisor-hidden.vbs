' Run the NEXORA watcher supervisor with no console window.
' Task Scheduler calls wscript.exe (GUI subsystem), so no console flashes.
Set shell = CreateObject("WScript.Shell")
shell.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""F:\NEXORA\nexora-platform-p0-stabilization-20261212\SUPERVISOR-WATCHER.ps1""", 0, False
