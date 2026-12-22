param(
  [Parameter(Mandatory=$true)][string]$InputPath,
  [Parameter(Mandatory=$true)][string]$MimeType
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]

function Await-Action($operation) {
  $method = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object { $_.Name -eq 'AsTask' -and -not $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 } |
    Select-Object -First 1
  $task = $method.Invoke($null, @($operation))
  $task.GetAwaiter().GetResult()
}

function Await-Result($operation, [Type]$resultType) {
  $method = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 } |
    Select-Object -First 1
  $task = $method.MakeGenericMethod($resultType).Invoke($null, @($operation))
  return $task.GetAwaiter().GetResult()
}

try {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if (-not $engine) { throw 'No Windows OCR language pack is available.' }
  $file = Await-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($InputPath)) ([Windows.Storage.StorageFile])
  $text = [System.Text.StringBuilder]::new()
  if ($MimeType -eq 'application/pdf') {
    $document = Await-Result ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
    if ($document.PageCount -lt 1 -or $document.PageCount -gt 60) { throw 'The PDF page count is outside the supported OCR range.' }
    for ($index = 0; $index -lt $document.PageCount; $index++) {
      $page = $document.GetPage($index)
      $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
      $null = Await-Action ($page.RenderToStreamAsync($stream))
      $stream.Seek(0)
      $decoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bitmap = Await-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $result = Await-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
      $previousLine = ''
      foreach ($line in ($result.Lines | Sort-Object { $_.Words[0].BoundingRect.Y }, { $_.Words[0].BoundingRect.X })) {
        $currentLine = $line.Text.Trim()
        if ($previousLine -and ($currentLine -match '^(and|or|of|to|for|with|from|in|on|by|after|before)\b' -or $previousLine -match '\b(and|or|of|to|for|with|from|in|on|by|after|before)$' -or $previousLine -match '\bAllocation$' -and $currentLine -match '^Methods\b')) {
          $previousLine += ' ' + $currentLine
        } else {
          if ($previousLine) { $null = $text.AppendLine($previousLine) }
          $previousLine = $currentLine
        }
      }
      if ($previousLine) { $null = $text.AppendLine($previousLine) }
      $null = $text.AppendLine()
      $bitmap.Dispose()
      $page.Dispose()
      $stream.Dispose()
    }
  } else {
    $stream = Await-Result ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $previousLine = ''
    foreach ($line in ($result.Lines | Sort-Object { $_.Words[0].BoundingRect.Y }, { $_.Words[0].BoundingRect.X })) {
      $currentLine = $line.Text.Trim()
      if ($previousLine -and ($currentLine -match '^(and|or|of|to|for|with|from|in|on|by|after|before)\b' -or $previousLine -match '\b(and|or|of|to|for|with|from|in|on|by|after|before)$')) { $previousLine += ' ' + $currentLine }
      else { if ($previousLine) { $null = $text.AppendLine($previousLine) }; $previousLine = $currentLine }
    }
    if ($previousLine) { $null = $text.AppendLine($previousLine) }
    $bitmap.Dispose()
    $stream.Dispose()
  }
  @{ text = $text.ToString() } | ConvertTo-Json -Compress
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 2
}
