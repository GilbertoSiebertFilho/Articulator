# Instala o Articulador Digital no Windows: cria os atalhos na area de trabalho
# e no menu Iniciar. O app e um unico HTML local; funciona sem internet.
$ErrorActionPreference = 'Stop'
$app = Join-Path $PSScriptRoot 'app\index.html'
$ico = Join-Path $PSScriptRoot 'app\articulador.ico'
$browser = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browser) { throw 'Chrome ou Edge nao encontrado.' }
$url = ([Uri]$app).AbsoluteUri
$shell = New-Object -ComObject WScript.Shell
foreach ($dir in [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) {
  $lnk = $shell.CreateShortcut((Join-Path $dir 'Articulador Digital.lnk'))
  $lnk.TargetPath = $browser
  $lnk.Arguments = "--app=`"$url`""
  $lnk.IconLocation = "$ico,0"
  $lnk.WorkingDirectory = $PSScriptRoot
  $lnk.Description = 'Articulador semiajustavel virtual'
  $lnk.Save()
  Write-Host "Atalho criado: $($lnk.FullName)"
}