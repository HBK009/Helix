$os = Get-CimInstance Win32_OperatingSystem
"FreeGB  : {0}" -f [math]::Round($os.FreePhysicalMemory/1MB,2)
"TotalGB : {0}" -f [math]::Round($os.TotalVisibleMemorySize/1MB,2)
""
"--- top 10 by working set ---"
Get-Process | Sort-Object WS -Descending | Select-Object -First 10 Name, @{n='WS_MB';e={[math]::Round($_.WS/1MB)}} | Format-Table -AutoSize
"--- node/electron/whisper/kokoro processes ---"
Get-Process | Where-Object { $_.Name -match 'node|electron|whisper|koko|llama' } | Select-Object Name, Id, @{n='WS_MB';e={[math]::Round($_.WS/1MB)}} | Format-Table -AutoSize