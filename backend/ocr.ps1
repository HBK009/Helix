# Helix - local text recognition through the OCR engine Windows already ships.
# Driven by backend/ocr.js, which is the only caller. Always exits 0 and reports
# success or failure inside one JSON object, so the caller has a single parse path
# and a missing engine is data rather than a crash.
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$Language
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Write-Result($ok, $payload) {
  $payload.ok = $ok
  $payload | ConvertTo-Json -Compress -Depth 4
  exit 0
}

if (-not (Test-Path -LiteralPath $Path)) {
  Write-Result $false @{ error = "image not found: $Path" }
}

try {
  # WinRT async operations must be turned into .NET tasks before they can be awaited.
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
  }

  [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
  [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null

  # An explicit language is a request, not a requirement: if it is not installed,
  # fall back to whatever the user profile has rather than failing the whole read.
  $engine = $null
  if ($Language) {
    try {
      $lang = New-Object Windows.Globalization.Language $Language
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
    } catch { $engine = $null }
  }
  if (-not $engine) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  }
  if (-not $engine) {
    Write-Result $false @{ error = 'no OCR language pack is installed' }
  }

  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

  $lines = New-Object System.Collections.ArrayList
  foreach ($line in $result.Lines) { [void]$lines.Add($line.Text) }

  Write-Result $true @{
    engine = $engine.RecognizerLanguage.DisplayName
    text   = $result.Text
    lines  = @($lines)
  }
} catch {
  Write-Result $false @{ error = $_.Exception.Message }
}
