# Put a Garage System shortcut on the Desktop.
$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root "Garage System.exe"
$desktop = [Environment]::GetFolderPath("Desktop")
$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut((Join-Path $desktop "Garage System.lnk"))
$sc.TargetPath = $exe
$sc.WorkingDirectory = $root
$sc.Description = "Garage records"
$sc.Save()
Write-Host "Shortcut made on the Desktop for $exe"
